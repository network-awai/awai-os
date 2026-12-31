// sign-publish.mts: the Actions and Functions of the awai-sign-publish ontology (sign-publish-ontology.mts).
//
// Owner request 2026-12-19 (codex:osdk-sign-publish, Orca item 1336): Ontology SDK use at 95% or more. Every step
// of the signing and pilot OTA publish path is one of SIGN_PUBLISH_ACTIONS, run VALIDATE_ONLY first and
// VALIDATE_AND_EXECUTE only with the receipt digest the validate run returned, within 30 minutes, on unchanged
// facts. Reads are the Functions. The implementation scripts stay as they are and are reached only from here:
//
//   sign-build / delegated-sign   android/release-signing/delegated/delegated-sign.py (ledger, STOP file, limits unchanged)
//   make-ota-manifest             android/release-signing/manifest.mts make-ota
//   sign-ota-manifest             release-2026-12 Ed25519 key from the 21mbp Keychain (owner decision 2026-12-19, item 1329)
//   sign-efi                      android/desktop/pc-ab-device/uefi-keys/sign-efi.py (owner approves the 1Password prompt)
//   upload-release-asset          gh release create / upload, prerelease, network-awai/awai-os only
//   publish-index                 deploy/ota-feed/scripts/publish-index.py (pilot feed files only); an offer needs a fleet
//                                 BootObservation (AWAI_FLEET_HISTORY) of its target-files with bootCompleted (AWAI-4332)
//   feed-pr                       the pilot index PR, squash merge
//   deploy-feed-worker            wrangler deploy of awai-ota-feed from merged main, then live readback
//
// Key material never passes through arguments, files, logs, receipts or the audit: delegated keys are read by
// delegated-sign.py from 1Password, the UEFI key by sign-efi.py after the owner's 1Password approval, and the
// release-2026-12 key is read from the Keychain into this process for one signature and never written anywhere.
// Every publish Action refuses anything outside the pilot feed, but publish-common-release (its own file, owner approval).
//
//   node sign-publish.mts validate --action NAME [--run-id ID] [--issue KEY] [--PARAM VALUE ...]   VALIDATE_ONLY, prints the receipt
//   node sign-publish.mts execute --run RUN_ID --receipt DIGEST [--approval REF]                   VALIDATE_AND_EXECUTE
//   node sign-publish.mts function NAME [--PARAM VALUE ...]                                        read-only
//   node sign-publish.mts show --run RUN_ID
// Audit: --audit DIR or AWAI_SIGN_PUBLISH_AUDIT (default ~/github/workspaces/claude/awai-sign-publish-audit); a
// hash-chained runs.jsonl of record-sign-publish-run / complete-sign-publish-run / record-signed-artifact actions.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, randomBytes, createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pilot143 } from "../../../agent-home/design/session-versions.mts";
import { publishers } from "../../../agent-home/design/session-publishers.mts";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { guardBinding, guardEnv } from "./run-guard.mts";
import { SCRIPT_SPECS, SECRET_MARKERS, fixedFlags, flagsFromHelp, parseArgs, programArgv, refValue, specById, type ParsedArgs, type ScriptSpec } from "./script-actions.mts";
import { loadShipProfile, offerable, rank } from "./ship-os.mts";

export const SIGN_PUBLISH_POLICY = {
  scope: "codex:osdk-sign-publish",
  /** .2: the rehearsal stream and the publish refusal of rehearsal artifacts (codex:rehearsal-signing, item 1341). */
  version: "2026-12-19.2",
  source: "android/desktop/pc-ab-device/osdk/sign-publish.mts (item 1336)",
} as const;
export const MAX_RECEIPT_AGE_MS = 30 * 60_000;

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "../../../..");
export const PATHS = {
  delegatedSign: "android/release-signing/delegated/delegated-sign.py",
  manifest: "android/release-signing/manifest.mts",
  releasePub: "android/release-signing/keys/release-2026-12.pub",
  signEfi: "android/desktop/pc-ab-device/uefi-keys/sign-efi.py",
  efiCerts: "android/desktop/pc-ab-device/uefi-keys/certs",
  publishIndex: "deploy/ota-feed/scripts/publish-index.py",
  /** publish-index.py imports this module (verify_ota, validate_stream_ranges, make_index); the recipe pins it. */
  updaterFeed: "android/desktop/pc-ab-device/updater-feed.py",
  wrangler: "deploy/ota-feed/wrangler.jsonc",
  feedTests: "deploy/ota-feed/test",
} as const;

/** The pilot feed: the only feed the publish Actions write to directly. */
export const PILOT = {
  repo: "network-awai/awai-os",
  devices: ["Generic_x86_64"],
  feedBase: "https://ota.awai.network/v1/pc/pilot/",
  files: ["deploy/ota-feed/indexes/indexes.json", "deploy/ota-feed/src/indexes.js"],
  /** awai-meiji-7735hs-1796450140-os-ota */
  tag: /^awai-meiji-[a-z0-9]+-(\d{10})-os-ota$/,
  worker: "awai-ota-feed",
  route: "ota.awai.network",
  /** cloud-kotoba (deploy/ota-feed/README.md deploy record). */
  cloudflareAccount: "4da88288dc30d9ee257f319d3c33ecf0",
} as const;
/** The customer feed: strictly isolated from pilot; deploying changes requires customerChange=true and owner approval. */
export const CUSTOMER = {
  devices: ["Generic_x86_64"],
  feedBase: "https://ota.awai.network/v1/pc/",
  files: ["deploy/ota-feed/indexes/customer-indexes.json", "deploy/ota-feed/src/customer-indexes.js"],
  shipProfile: "android/desktop/pc-ab-device/osdk/ship-os-7735hs.json", shipCommon: "android/desktop/pc-ab-device/osdk/ship-common.json",
} as const;
export const ASSET_MAX_BYTES = 2 * 1024 ** 3 - 1;

/** The delegated keys and their uses, as delegated-sign.py KEYS (a test compares this with `delegated-sign.py check`). */
export const DELEGATED_KEYS: Record<string, readonly string[]> = {
  "ota-release": ["ota-payload", "ota-whole-file"],
  "avb-release": ["vbmeta"],
  "agent-access-apk": ["apk"],
  "platform-apk": ["apk"],
  "releasekey-apk": ["apk"],
  "home-apk": ["apk"],
  "kagitaba-apk": ["apk"],
  "burauza-apk": ["apk"],
  "inference-broker-apk": ["apk"],
};
export const OTA_POLICY_KEYS = ["minimumBuild", "deadline", "mandatory", "deferHours"] as const;
const POLICY_DEADLINE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Validate an OTA policy JSON file before signing (AWAI-4294 / AWAI-4295). */
export function validateOtaPolicy(policyPath: string, targetBuild?: string): { reasons: string[]; policy: Record<string, unknown> | null } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(policyPath, "utf8"));
  } catch {
    return { reasons: ["policy-not-json"], policy: null };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { reasons: ["policy-not-object"], policy: null };
  }
  const policy = raw as Record<string, unknown>;
  const keys = Object.keys(policy);
  if (keys.length === 0) {
    return { reasons: ["policy-empty"], policy: null };
  }
  const reasons: string[] = [];
  for (const key of keys) {
    if (!(OTA_POLICY_KEYS as readonly string[]).includes(key)) reasons.push(`policy-unknown-field:${key}`);
  }
  if ("minimumBuild" in policy) {
    if (typeof policy.minimumBuild !== "string" || !/^[0-9]{1,20}$/.test(policy.minimumBuild)) {
      reasons.push("policy-minimum-build-invalid");
    } else if (targetBuild && /^[0-9]{1,20}$/.test(targetBuild) && BigInt(policy.minimumBuild) > BigInt(targetBuild)) {
      reasons.push(`policy-minimum-build-above-target:${policy.minimumBuild}>${targetBuild}`);
    }
  }
  if ("deadline" in policy) {
    if (
      typeof policy.deadline !== "string" ||
      !POLICY_DEADLINE_RE.test(policy.deadline) ||
      Number.isNaN(Date.parse(policy.deadline)) ||
      new Date(policy.deadline).toISOString().replace(".000Z", "Z") !== policy.deadline
    ) {
      reasons.push("policy-deadline-invalid");
    }
  }
  if ("mandatory" in policy && typeof policy.mandatory !== "boolean") {
    reasons.push("policy-mandatory-invalid");
  }
  if ("deferHours" in policy) {
    if (typeof policy.deferHours !== "number" || !Number.isInteger(policy.deferHours) || policy.deferHours < 1 || policy.deferHours > 720) {
      reasons.push("policy-defer-hours-invalid");
    }
  }
  return { reasons, policy };
}
/**
 * Owner decision 2026-12-19 (codex:rehearsal-signing, item 1341): rehearsal builds are signed with the production AVB
 * key in their own ledger stream, numbered in this reserved range (delegated-sign.py REHEARSAL_BUILDS). The production
 * stream never signs a build in it, a rehearsal signature never moves the production counter, the rehearsal vbmeta
 * keeps the rollback index at the production value, and no publish Action puts a rehearsal artifact on a feed.
 */
export const REHEARSAL = { builds: [1796450900, 1796450999] as const, uses: { "avb-release": ["vbmeta-image"] } as Record<string, readonly string[]> };
export const isRehearsalBuild = (b: string | number) => { const n = Number(b); return Number.isInteger(n) && n >= REHEARSAL.builds[0] && n <= REHEARSAL.builds[1]; };
export const STREAMS = ["production", "rehearsal"] as const;
export const DEFAULT_LEDGER_STATE = join(homedir(), "github/workspaces/claude/awai-signing-ledger");
/** The release-2026-12 manifest key in the 21mbp login Keychain (service, account); only the reference is recorded. */
export const MANIFEST_KEY = { keyId: "release-2026-12", service: "awai-ota-release-2026-12", account: "manifest-ed25519-pem-b64" } as const;
export const EFI_KEYS = { v2: "7735hs-db-v2.pem" } as const;

import { factoryAction, factoryKeyStatus } from "./factory-evaluation.mts";
import { commonReleaseAction, commonReleaseAgreement } from "./publish-common-release.mts";

export const SIGN_PUBLISH_ACTIONS = [
  "sign-factory-evaluation", "publish-factory-evaluation", "publish-common-release",
  "sign-build", "delegated-sign", "make-ota-manifest", "sign-ota-manifest", "sign-efi",
  "upload-release-asset", "publish-index", "feed-pr", "deploy-feed-worker", "script", "sign-manifest-owner",
] as const;
export type ActionName = (typeof SIGN_PUBLISH_ACTIONS)[number];
export const SIGN_PUBLISH_FUNCTIONS = ["factory-key-status", "ledger-status", "manifest-verify", "release-asset-readback", "feed-readback", "customer-feed-readback", "manifest-key-present", "common-release-agreement", "script"] as const;

/** A pilot index key: <device>/<incr> or iso:<device>, device in PILOT.devices. */
export const isPilotKey = (k: string) => PILOT.devices.some((d) => k.startsWith(`${d}/`) || k === `iso:${d}`);
/** A customer index key: <device>/<incr>, device in CUSTOMER.devices. */
export const isCustomerKey = (k: string) => CUSTOMER.devices.some((d) => k.startsWith(`${d}/`) && RE.build.test(k.slice(d.length + 1)));
const RE = {
  id: /^[a-z0-9][a-z0-9._-]{0,119}$/, issue: /^[A-Z]+-\d+$/, sha256: /^[0-9a-f]{64}$/, rev: /^[0-9a-f]{40}$/,
  build: /^\d{1,12}$/, text: /^[^\n\r]{1,300}$/, branch: /^[a-z0-9][a-z0-9._/-]{0,99}$/,
};
export const sha256 = (v: unknown) => createHash("sha256").update(typeof v === "string" || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest("hex");

export class SignPublishError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(`${code}: ${message}`); this.code = code; }
}

// --------------------------------------------------------------------------------------------- system port

export type RunResult = { status: number; stdout: string; stderr: string };
/** Every process and network call goes through this port (fixed argv, no shell). Tests pass a fake. */
export type Sys = {
  run(cmd: string, args: string[], opts?: { cwd?: string; input?: string | Buffer; env?: Record<string, string>; timeoutMs?: number }): RunResult;
  fetch(url: string): Promise<{ status: number; headers: Record<string, string>; body: string }>;
  now(): string;
  /** The release-2026-12 private key PEM from the Keychain. Only sign-ota-manifest execute calls it. */
  readManifestKey(): string;
};

export const realSys: Sys = {
  run(cmd, args, opts = {}) {
    const r = spawnSync(cmd, args, {
      cwd: opts.cwd, input: opts.input, env: opts.env ? { ...process.env, ...opts.env } : process.env,
      timeout: opts.timeoutMs ?? 600_000, maxBuffer: 256 * 1024 * 1024, encoding: "utf8",
    });
    return { status: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? "", stderr: (r.stderr ?? "") + (r.error ? String(r.error.message) : "") };
  },
  async fetch(url) {
    const r = await fetch(url, { cache: "no-store", redirect: "manual" });
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    return { status: r.status, headers, body: await r.text() };
  },
  now: () => new Date().toISOString(),
  readManifestKey() {
    const b64 = execFileSync("/usr/bin/security", ["find-generic-password", "-s", MANIFEST_KEY.service, "-a", MANIFEST_KEY.account, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return Buffer.from(b64, "base64").toString("utf8");
  },
};

// ------------------------------------------------------------------------------------------------- helpers

export function fileSha256(path: string): string {
  const h = createHash("sha256"), fd = openSync(path, "r"), buf = Buffer.alloc(1 << 22);
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest("hex");
}

/** delegated-sign.py whole_file_digest: SHA-256 of the ZIP without its 2-byte comment length (hex). */
export function wholeFileDigest(path: string): string {
  const size = statSync(path).size, fd = openSync(path, "r"), end = Buffer.alloc(22);
  try {
    readSync(fd, end, 0, 22, size - 22);
    if (end.readUInt32LE(0) !== 0x06054b50 || end.readUInt16LE(20) !== 0) throw new SignPublishError("ZIP", "expected a ZIP with an empty archive comment");
    const h = createHash("sha256"), buf = Buffer.alloc(1 << 22);
    let pos = 0, left = size - 2;
    while (left > 0) { const n = readSync(fd, buf, 0, Math.min(buf.length, left), pos); h.update(buf.subarray(0, n)); pos += n; left -= n; }
    return h.digest("hex");
  } finally { closeSync(fd); }
}

/** SHA-256 of a PEM certificate's DER, or of the file when it holds no certificate (an AVB public key). */
export function pemSha256(path: string): string {
  const text = readFileSync(path, "utf8");
  const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(text);
  return m ? sha256(Buffer.from(m[1].replace(/\s+/g, ""), "base64")) : sha256(readFileSync(path));
}

const git = (sys: Sys, cwd: string, ...args: string[]) => sys.run("git", args, { cwd, timeoutMs: 120_000 });
const gitOut = (sys: Sys, cwd: string, ...args: string[]) => { const r = git(sys, cwd, ...args); return r.status === 0 ? r.stdout.trim() : ""; };
const isAncestor = (sys: Sys, cwd: string, rev: string, of: string) => git(sys, cwd, "merge-base", "--is-ancestor", rev, of).status === 0;
/**
 * Changes since the last deploy that would reach the Worker and are not the pilot index. Only the Worker bundle
 * counts: wrangler builds `deploy/ota-feed/src/` with `wrangler.jsonc`; README, scripts, tests and the audit JSON
 * (`indexes/indexes.json`, which a Worker test compares with `src/indexes.js`) are not deployed.
 */
export function bundleChangesOutsidePilotIndex(changed: readonly string[]): string[] {
  const inBundle = (f: string) => f.startsWith("deploy/ota-feed/src/") || f === PATHS.wrangler;
  return changed.filter((f) => inBundle(f) && !(PILOT.files as readonly string[]).includes(f));
}
/** How long deploy-feed-worker reads back a new version before it counts as failed (and, for a code change, rolls back). */
export const PROBE_WAIT_MS = 90_000;
const PROBE_INTERVAL_MS = 5_000;
/**
 * Live probes of Worker routes that a merged Worker code change adds (deploy-feed-worker with workerChange=true).
 * Each is a GET that writes nothing; the expected status and headers prove the new code serves the route.
 * AWAI-4332: the boot report endpoint takes only POST, so a GET must get 405 with allow: POST.
 */
export const WORKER_PROBES: readonly { path: string; status: number; headers: Record<string, string> }[] = [
  { path: "/v1/report", status: 405, headers: { allow: "POST", "cache-control": "no-store" } },
];
/** Negative probes verifying unknown customer paths fail closed with 404. */
export const CUSTOMER_NEGATIVE_PROBES: readonly { path: string; status: number; headers: Record<string, string> }[] = [
  { path: "/v1/pc/unknown_device/1796450143/builds.json", status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } },
];
const CUSTOMER_PILOT_HEALTH_KEYS = ["Generic_x86_64/1796450143", "Generic_x86_64/1796450144", "Generic_x86_64/1796450145"] as const;
export async function workerProbe(ctx: Ctx, probe: (typeof WORKER_PROBES)[number]) {
  const url = `https://${PILOT.route}${probe.path}`;
  const r = await ctx.sys.fetch(url);
  const matches = r.status === probe.status && Object.entries(probe.headers).every(([k, v]) => (r.headers[k] ?? "").includes(v));
  return { url, status: r.status, bodySha256: sha256(r.body), matches };
}
/** Paths git reports as changed or untracked (porcelain v1). */
export function dirtyPaths(sys: Sys, cwd: string): string[] {
  // Untrimmed: each porcelain line starts with a two-column status (" M path"); trimming the output would cut the
  // first path's first character.
  const r = git(sys, cwd, "status", "--porcelain", "--untracked-files=all");
  return (r.status === 0 ? r.stdout : "").split("\n").filter((l) => l.trim()).map((l) => l.slice(3).replace(/^.* -> /, ""));
}
const str = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
const abs = (p: string, base = process.cwd()) => (p ? resolve(base, p) : "");

// --------------------------------------------------------------------------------------------- ledger (read only)

export type LedgerEntry = {
  n: number; previous: string; key: string; kind: string; build: number; issue: string; digest: string; time: string; package?: string; artifact_sha256?: string | null; signature_sha256?: string;
  /** Absent on production lines (every line before item 1341). */
  stream?: "rehearsal"; rollback_index?: number; reference_digest?: string; output_sha256?: string;
};
export const streamOf = (e: LedgerEntry) => e.stream ?? "production";
export type LedgerStatus = {
  state: string; entries: number; chainOk: boolean; chainError?: string; tipSha256: string; stopped: boolean;
  signedInLast24h: number; effectiveLimit: number; hardCeiling: number; newestBuild: Record<string, number | null>;
  /** The rehearsal stream's own counter (item 1341); newestBuild counts the production stream only. */
  newestRehearsalBuild: Record<string, number | null>;
};
export const DAILY_LIMIT = 100, HARD_CEILING = 100;

/** The ledger as delegated-sign.py read_ledger sees it: each line must chain to the one before it. */
export function readLedger(state: string): { entries: LedgerEntry[]; chainOk: boolean; chainError?: string; tipSha256: string } {
  const path = join(state, "ledger.jsonl");
  if (!existsSync(path)) return { entries: [], chainOk: true, tipSha256: "0".repeat(64) };
  const raw = readFileSync(path);
  const lines: Buffer[] = [];
  for (let start = 0, i = raw.indexOf(10); start < raw.length; i = raw.indexOf(10, start)) {
    const end = i < 0 ? raw.length : i;
    lines.push(raw.subarray(start, end));
    start = end + 1;
  }
  const entries: LedgerEntry[] = [];
  let previous = "0".repeat(64);
  for (const [i, line] of lines.entries()) {
    let e: LedgerEntry;
    try { e = JSON.parse(line.toString("utf8")); } catch { return { entries, chainOk: false, chainError: `line ${i + 1} is not JSON`, tipSha256: previous }; }
    if (e.previous !== previous || e.n !== i + 1) return { entries, chainOk: false, chainError: `broken at line ${i + 1}`, tipSha256: previous };
    entries.push(e);
    previous = sha256(line);
  }
  return { entries, chainOk: true, tipSha256: previous };
}

/** delegated-sign.py effective_limit: DAILY_LIMIT, or a valid OSDK signer-limit (never above HARD_CEILING). */
export function effectiveLimit(state: string, now: string): number {
  try {
    const d = JSON.parse(readFileSync(join(state, "limit.json"), "utf8"));
    const limit = Number.parseInt(d.limit, 10), exp = Date.parse(d.expires), n = Date.parse(now);
    if (d.policy !== "signer-limit" || !Number.isFinite(limit) || !(exp > n) || exp > n + 24 * 3600e3) return DAILY_LIMIT;
    return Math.max(DAILY_LIMIT, Math.min(limit, HARD_CEILING));
  } catch { return DAILY_LIMIT; }
}

/** Function ledger-status. */
export function ledgerStatus(state: string, now: string): LedgerStatus & { ledger: LedgerEntry[] } {
  const l = readLedger(state);
  const dayAgo = Date.parse(now) - 24 * 3600e3;
  const newestBuild: Record<string, number | null> = {};
  for (const k of Object.keys(DELEGATED_KEYS)) {
    const b = l.entries.filter((e) => e.key === k && streamOf(e) === "production").map((e) => e.build);
    newestBuild[k] = b.length ? Math.max(...b) : null;
  }
  const newestRehearsalBuild: Record<string, number | null> = {};
  for (const k of Object.keys(REHEARSAL.uses)) {
    const b = l.entries.filter((e) => e.key === k && streamOf(e) === "rehearsal").map((e) => e.build);
    newestRehearsalBuild[k] = b.length ? Math.max(...b) : null;
  }
  return {
    state, entries: l.entries.length, chainOk: l.chainOk, chainError: l.chainError, tipSha256: l.tipSha256,
    stopped: existsSync(join(state, "STOP")), signedInLast24h: l.entries.filter((e) => Date.parse(e.time) > dayAgo).length,
    effectiveLimit: effectiveLimit(state, now), hardCeiling: HARD_CEILING, newestBuild, newestRehearsalBuild, ledger: l.entries,
  };
}

/** delegated-sign.py parse_vbmeta: the AVB header facts of a SHA256_RSA4096 vbmeta image and its signed digest. */
export function parseVbmeta(data: Buffer): { digest: string; rollbackIndex: number; rollbackLocation: number; publicKeySha256: string } | { error: string } {
  if (data.length < 256 || data.subarray(0, 4).toString("latin1") !== "AVB0") return { error: "not-a-vbmeta-image" };
  const u64 = (o: number) => Number(data.readBigUInt64BE(o));
  const auth = u64(12), aux = u64(20), alg = data.readUInt32BE(28);
  const [hashOff, hashSize, sigOff, sigSize, keyOff, keySize] = [32, 40, 48, 56, 64, 72].map(u64);
  if (alg !== 2 || hashSize !== 32 || sigSize !== 512) return { error: "vbmeta-not-sha256-rsa4096" };
  if (256 + auth + aux > data.length || hashOff + hashSize > auth || sigOff + sigSize > auth) return { error: "vbmeta-blocks-do-not-fit" };
  const auxBlock = data.subarray(256 + auth, 256 + auth + aux);
  if (!keySize || keyOff + keySize > aux) return { error: "vbmeta-no-public-key" };
  return {
    digest: sha256(Buffer.concat([data.subarray(0, 256), auxBlock])), rollbackIndex: u64(112), rollbackLocation: data.readUInt32BE(124),
    publicKeySha256: sha256(auxBlock.subarray(keyOff, keyOff + keySize)),
  };
}

/** delegated-sign.py check_rehearsal_rollback, plus the rest of the rehearsal rules, from the files themselves. */
export function rehearsalReasons(s: LedgerStatus & { ledger: LedgerEntry[] }, p: Record<string, string>): { reasons: string[]; facts: Record<string, unknown> } {
  const reasons: string[] = [];
  if (!REHEARSAL.uses[p.key]?.includes(p.kind)) reasons.push(`not-a-rehearsal-use:${p.key}/${p.kind}`);
  if (!isRehearsalBuild(p.build)) reasons.push(`rehearsal-build-out-of-range:${REHEARSAL.builds.join("-")}`);
  if ((s.newestRehearsalBuild[p.key] ?? 0) > Number(p.build)) reasons.push(`build-older:${s.newestRehearsalBuild[p.key]}>${p.build}`);
  if (!p.artifact || p.digest || !p.reference) { reasons.push("rehearsal-takes-artifact-and-reference"); return { reasons, facts: {} }; }
  if (!existsSync(p.artifact) || !existsSync(p.reference)) { reasons.push("input-missing"); return { reasons, facts: {} }; }
  const image = parseVbmeta(readFileSync(p.artifact)), ref = parseVbmeta(readFileSync(p.reference));
  if ("error" in image) { reasons.push(`artifact:${image.error}`); return { reasons, facts: {} }; }
  if ("error" in ref) { reasons.push(`reference:${ref.error}`); return { reasons, facts: {} }; }
  const production = s.ledger.filter((e) => streamOf(e) === "production" && e.key === "avb-release" && e.kind === "vbmeta");
  const refEntry = production.find((e) => e.digest === ref.digest);
  if (!refEntry) reasons.push("reference-not-signed-by-production-stream");
  if (image.rollbackLocation !== 0 || ref.rollbackLocation !== 0) reasons.push("rollback-location-not-0");
  if (image.rollbackIndex > ref.rollbackIndex) reasons.push(`rollback-index-above-production:${image.rollbackIndex}>${ref.rollbackIndex}`);
  if (image.publicKeySha256 !== ref.publicKeySha256) reasons.push("public-key-differs-from-reference");
  if (s.ledger.some((e) => e.key === p.key && e.digest === image.digest)) reasons.push("digest-already-signed");
  return {
    reasons,
    facts: { requestDigest: image.digest, rollbackIndex: image.rollbackIndex, referenceDigest: ref.digest, referenceRollbackIndex: ref.rollbackIndex, referenceBuild: refEntry?.build ?? null },
  };
}

/**
 * The publish refusal (item 1341): a build in the rehearsal range, a manifest marked "rehearsal", or bytes the audit
 * recorded as a rehearsal artifact never go on a feed, pilot or customer.
 */
export function publishRehearsalReasons(ctx: Ctx, opts: { builds?: string[]; sha256s?: string[]; manifests?: string[]; indexKeys?: string[] }): string[] {
  const out: string[] = [];
  for (const b of opts.builds ?? []) if (b && isRehearsalBuild(b)) out.push(`rehearsal-build-never-published:${b}`);
  for (const k of opts.indexKeys ?? []) { const incr = k.split("/")[1]; if (incr && isRehearsalBuild(incr)) out.push(`rehearsal-index-key:${k}`); }
  const marked = new Set(ctx.audit.lines().filter((l) => l.action === "record-signed-artifact" && l.object.rehearsal === true).map((l) => String(l.object.sha256)));
  for (const h of opts.sha256s ?? []) if (h && marked.has(h)) out.push(`rehearsal-artifact-never-published:${h.slice(0, 12)}`);
  for (const m of opts.manifests ?? []) {
    if (!m || !existsSync(m)) continue;
    try { if (JSON.parse(readFileSync(m, "utf8")).rehearsal !== undefined) out.push("manifest-marked-rehearsal"); } catch { /* not JSON: other checks refuse it */ }
  }
  return out;
}

function ledgerReasons(s: LedgerStatus, slots: number): string[] {
  const out: string[] = [];
  if (!s.chainOk) out.push(`ledger-chain-broken:${s.chainError}`);
  if (s.stopped) out.push("ledger-stopped");
  if (s.signedInLast24h + slots > s.effectiveLimit) out.push(`limit:${s.signedInLast24h}+${slots}>${s.effectiveLimit}`);
  return out;
}
/** The bound part of the ledger facts: what a later signature would change. The 24 h count is re-checked live. */
const ledgerBound = (s: LedgerStatus) => ({ entries: s.entries, tipSha256: s.tipSha256, chainOk: s.chainOk, stopped: s.stopped, effectiveLimit: s.effectiveLimit });

// --------------------------------------------------------------------------------------------- audit (OSDK action log)

export type RunRow = {
  runId: string; actionName: ActionName; build: string; mode: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";
  decision: "allow-validate-only" | "allow-execute" | "fail-closed-block"; reasons: string[]; params: Record<string, string>;
  facts: Record<string, unknown>; validateReceiptDigest: string; parentRunId?: string;
  state: "validated" | "executing" | "done" | "failed" | "refused"; resultSummary?: string; result?: unknown; evidenceSha256?: string;
  policyVersion: string; issueKey?: string; requiresOwner: boolean; approvalRef?: string; humanSteps?: HumanStep[]; at: string; updatedAt: string;
};
export type HumanStep = { stepId: string; instruction: string; precondition: string; completionSignal: { kind: "file-appears"; match: string }; doNotUntil?: { doNot: string; until: string } };
export type ArtifactRow = { sha256: string; name: string; size: number; kind: string; build: string; keyRole?: string; ledgerLine?: number; url?: string; producedByRunId: string; pilotOnly: true; at: string; rehearsal?: true };

/** Append-only, hash-chained like the signing ledger; each line is one ontology Action applied to one object. */
export class Audit {
  readonly file: string;
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; this.file = join(dir, "runs.jsonl"); }
  lines(): { n: number; previous: string; action: string; object: Record<string, unknown> }[] {
    if (!existsSync(this.file)) return [];
    const out = [];
    let previous = "0".repeat(64);
    for (const [i, raw] of readFileSync(this.file, "utf8").split("\n").filter(Boolean).entries()) {
      const l = JSON.parse(raw);
      if (l.previous !== previous || l.n !== i + 1) throw new SignPublishError("AUDIT_BROKEN", `${this.file} line ${i + 1}`);
      out.push(l);
      previous = sha256(raw);
    }
    return out;
  }
  append(action: "record-sign-publish-run" | "complete-sign-publish-run" | "record-signed-artifact", object: Record<string, unknown>): number {
    mkdirSync(this.dir, { recursive: true });
    const lines = this.lines();
    const previous = lines.length ? sha256(readFileSync(this.file, "utf8").split("\n").filter(Boolean).at(-1)!) : "0".repeat(64);
    const n = lines.length + 1;
    const line = JSON.stringify({ n, previous, action, object });
    const fd = openSync(this.file, "a");
    try { appendFileSync(fd, line + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
    return n;
  }
  run(runId: string): RunRow | undefined {
    let row: RunRow | undefined;
    for (const l of this.lines()) {
      if (l.object.runId !== runId) continue;
      if (l.action === "record-sign-publish-run") row = l.object as unknown as RunRow;
      else if (l.action === "complete-sign-publish-run" && row) row = { ...row, ...(l.object as Partial<RunRow>) };
    }
    return row;
  }
  runs(): RunRow[] {
    const ids = [...new Set(this.lines().filter((l) => l.action === "record-sign-publish-run").map((l) => String(l.object.runId)))];
    return ids.map((id) => this.run(id)!);
  }
}
export const defaultAuditDir = () => process.env.AWAI_SIGN_PUBLISH_AUDIT || join(homedir(), "github/workspaces/claude/awai-sign-publish-audit");

// --------------------------------------------------------------------------------------------- actions

export type Ctx = {
  sys: Sys; audit: Audit; repo: string;
  /** BootObservation rows of the fleet journal (AWAI_FLEET_HISTORY); publish-index needs one for the offered build. */
  bootObservations?: Record<string, unknown>[];
};

/** The BootObservation rows of a fleet-ops journal (record-boot-observation lines of actions.jsonl), folded by id. */
export function fleetBootObservations(historyDir: string): Record<string, unknown>[] {
  const file = join(historyDir, "actions.jsonl");
  if (!existsSync(file)) return [];
  const rows = new Map<string, Record<string, unknown>>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as { action?: string; params?: Record<string, unknown> };
    if (row.action !== "record-boot-observation" || !row.params) continue;
    const id = String(row.params.observationId);
    rows.set(id, { ...(rows.get(id) ?? {}), ...row.params });
  }
  return [...rows.values()];
}

/**
 * The boot gate (AWAI-4332): an OTA offer needs a VM boot of the same target-files that reached sys.boot_completed.
 * Builds 1796450140 to 1796450142 passed every other check and never finished booting on the unit.
 */
export function bootGateReasons(ctx: Ctx, targetSha256: string): { reasons: string[]; observationId?: string } {
  if (!ctx.bootObservations) return { reasons: ["boot-test-history-unavailable"] };
  const passed = ctx.bootObservations.filter((o) => o.subject === "vm" && o.targetFilesSha256 === targetSha256 && o.bootCompleted === true);
  if (!passed.length) return { reasons: ["no-vm-boot-completed-for-target-files"] };
  return { reasons: [], observationId: String(passed.at(-1)?.observationId) };
}
/**
 * Builds that must never get a release manifest, a release asset or a feed offer again (AWAI-4332, coordinator
 * decision 2026-12-19 / 2026-12-21): 1796450140-1796450142 request SCHEDULE_EXACT_ALARM without a privapp allowlist
 * entry (system_server crash-loop), and 1796450144 sets defaultToDeviceProtectedStorage + directBootAware on
 * InitializationProvider so Updater crashes on every start with "Cannot initialize WorkManager in direct boot mode".
 * Their signatures stay in the chained ledger (ledger lines are never edited); this list is the record that they are
 * unshippable. They may still be an OTA source or be withdrawn.
 */
export const UNSHIPPABLE: Record<string, string> = {
  "1796450140": "privapp boot loop (AWAI-4332)",
  "1796450141": "privapp boot loop (AWAI-4332)",
  "1796450142": "privapp boot loop (AWAI-4332)",
  "1796450144": "Updater WorkManager direct-boot crash (AWAI-4332, AWAI-4296)",
};
export const unshippableReasons = (build: string | undefined) => (build && UNSHIPPABLE[build] ? [`build-unshippable:${build}`] : []);
/** The arguments publish-index.py gets after its path; the guard binding and the run use the same list. */
function publishIndexArgs(p: Record<string, string>): string[] {
  const args: string[] = [];
  const iso = p.iso === "true";
  if (p.withdraw === "true") args.push(...(iso ? ["--iso"] : []), "--withdraw", "--device", p.device, ...(iso ? [] : ["--incr", p.incr]));
  else if (iso) args.push(p.asset, "--iso", "--device", p.device, "--artifact-url", p.artifactUrl, "--sha256", p.sha256, "--manifest", p.manifest, "--manifest-signature", p.manifestSignature);
  else {
    args.push(p.asset, "--artifact-url", p.artifactUrl, "--sha256", p.sha256, "--manifest", p.manifest, "--manifest-signature", p.manifestSignature,
      "--ota-certificate", p.otaCertificate, "--ota-certificate-sha256", p.otaCertificateSha256, "--target-files", p.targetFiles, "--target-sha256", p.targetSha256,
      "--source-target-files", p.sourceTargetFiles, "--source-sha256", p.sourceSha256, "--device", p.device, "--incr", p.incr,
      "--release-type", p.releaseType, "--version", p.version, ...(p.checker ? ["--checker", p.checker] : []), ...(p.sourceBuild ? ["--source-build", p.sourceBuild] : []));
  }
  return args;
}

type Gathered = { bound: Record<string, unknown>; live: Record<string, unknown>; reasons: string[]; humanSteps?: HumanStep[]; build: string };
type Executed = { ok: boolean; summary: string; result: unknown; artifacts?: Omit<ArtifactRow, "producedByRunId" | "pilotOnly" | "at">[] };
export type Spec = {
  requiresOwner: boolean;
  /** Per-run owner gate (the script Action takes it from the script spec). */
  ownerFor?(p: Record<string, string>): boolean;
  required: string[];
  gather(ctx: Ctx, p: Record<string, string>): Gathered | Promise<Gathered>;
  execute(ctx: Ctx, p: Record<string, string>, g: Gathered, run: RunRow): Executed | Promise<Executed>;
};

const need = (p: Record<string, string>, k: string[]) => k.filter((x) => !p[x]).map((x) => `missing-param:${x}`);

/** Pilot release asset URL: https://github.com/network-awai/awai-os/releases/download/<pilot tag>/<sha256>.zip */
export function pilotAssetUrl(url: string): { tag: string; name: string } | undefined {
  const m = /^https:\/\/github\.com\/network-awai\/awai-os\/releases\/download\/([^/?#]+)\/([0-9a-f]{64}\.(?:zip|iso))$/.exec(url);
  return m && PILOT.tag.test(m[1]) ? { tag: m[1], name: m[2] } : undefined;
}

function delegatedArgs(p: Record<string, string>): string[] {
  return [
    "-I", join(REPO_ROOT, PATHS.delegatedSign), "sign", "--state", p.state, "--key", p.key, "--kind", p.kind, "--build", p.build,
    "--issue", p.issue, "--cert", p.cert, ...(p.digest ? ["--digest", p.digest] : []), ...(p.artifact ? ["--artifact", p.artifact] : []),
    "--out", p.out, "--session", p.session || "sign-publish",
    ...(p.stream === "rehearsal" ? ["--stream", "rehearsal", "--reference", p.reference] : []),
  ];
}

export const SPECS: Record<ActionName, Spec> = {
  "sign-factory-evaluation": factoryAction(false),
  "publish-factory-evaluation": factoryAction(true), "publish-common-release": commonReleaseAction(),
  // ---- admission of one build's delegated signatures (vbmeta, payload digests, whole file, APKs)
  "sign-build": {
    requiresOwner: false,
    required: ["build", "issue"],
    gather(ctx, p) {
      const s = ledgerStatus(p.state || DEFAULT_LEDGER_STATE, ctx.sys.now());
      const stream = p.stream || "production", rehearsal = stream === "rehearsal";
      const slots = Number(p.slots || (rehearsal ? 1 : 4)), keys = (p.keys || (rehearsal ? "avb-release" : "avb-release,ota-release")).split(",");
      const reasons = [...ledgerReasons(s, slots)];
      if (!(STREAMS as readonly string[]).includes(stream)) reasons.push(`stream:${stream}`);
      if (!RE.build.test(p.build)) reasons.push("build");
      if (rehearsal !== isRehearsalBuild(p.build)) reasons.push(rehearsal ? `rehearsal-build-out-of-range:${REHEARSAL.builds.join("-")}` : "production-build-in-rehearsal-range");
      if (!Number.isInteger(slots) || slots < 1 || slots > 8) reasons.push("slots:1-8");
      const newest = rehearsal ? s.newestRehearsalBuild : s.newestBuild;
      for (const k of keys) {
        if (!DELEGATED_KEYS[k] || (rehearsal && !REHEARSAL.uses[k])) reasons.push(`not-delegated:${k}${rehearsal ? ":rehearsal" : ""}`);
        else if ((newest[k] ?? 0) >= Number(p.build)) reasons.push(`build-not-new:${k}:${newest[k]}>=${p.build}`);
      }
      return { build: p.build, reasons, bound: { ledger: ledgerBound(s), slots, keys, stream }, live: { signedInLast24h: s.signedInLast24h } };
    },
    execute(_ctx, p, g) {
      // An admission: each signature then runs as its own delegated-sign Action with --parent-run-id this run.
      return { ok: true, summary: `admitted ${g.bound.slots} delegated signatures for build ${p.build}`, result: { admitted: g.bound } };
    },
  },

  // ---- one delegated signature through delegated-sign.py
  "delegated-sign": {
    requiresOwner: false,
    required: ["key", "kind", "build", "issue", "cert", "out"],
    gather(ctx, p) {
      const state = p.state || DEFAULT_LEDGER_STATE;
      const s = ledgerStatus(state, ctx.sys.now());
      const reasons = [...ledgerReasons(s, 1)];
      if (p.stream === "rehearsal") {
        // item 1341: the rehearsal stream signs only a whole vbmeta image, in its own range and counter.
        const r = rehearsalReasons(s, p);
        reasons.push(...r.reasons);
        if (!RE.build.test(p.build)) reasons.push("build");
        if (existsSync(p.out)) reasons.push("out-exists");
        if (!existsSync(p.cert)) reasons.push("cert-missing");
        if (p.parentRunId) {
          const parent = ctx.audit.run(p.parentRunId);
          if (!parent || parent.actionName !== "sign-build" || parent.state !== "done" || parent.build !== p.build || parent.params.stream !== "rehearsal") reasons.push("parent-sign-build-not-admitted");
        }
        return {
          build: p.build, reasons,
          bound: { ledger: ledgerBound(s), stream: "rehearsal", ...r.facts, inputSha256: p.artifact && existsSync(p.artifact) ? fileSha256(p.artifact) : "", referenceSha256: p.reference && existsSync(p.reference) ? fileSha256(p.reference) : "", certSha256: existsSync(p.cert) ? pemSha256(p.cert) : "" },
          live: { signedInLast24h: s.signedInLast24h },
        };
      }
      if (p.stream && p.stream !== "production") reasons.push(`stream:${p.stream}`);
      if (p.kind !== "apk" && isRehearsalBuild(p.build)) reasons.push("production-build-in-rehearsal-range");
      if (!DELEGATED_KEYS[p.key]?.includes(p.kind)) reasons.push(`not-delegated:${p.key}/${p.kind}`);
      if (!RE.build.test(p.build)) reasons.push("build");
      if (existsSync(p.out)) reasons.push("out-exists");
      if (!existsSync(p.cert)) reasons.push("cert-missing");
      const usesArtifact = p.kind === "ota-whole-file" || p.kind === "apk";
      if (usesArtifact ? !p.artifact || p.digest : !p.digest || p.artifact) reasons.push(usesArtifact ? "takes-artifact" : "takes-digest");
      let requestDigest = "", inputSha256 = "";
      const input = usesArtifact ? p.artifact : p.digest;
      if (input && existsSync(input)) {
        inputSha256 = fileSha256(input);
        if (p.kind === "ota-whole-file") requestDigest = wholeFileDigest(input);
        else if (p.kind === "apk") requestDigest = inputSha256;
        else { const d = readFileSync(input); if (d.length !== 32) reasons.push("digest-not-32-bytes"); requestDigest = d.toString("hex"); }
      } else if (input) reasons.push("input-missing");
      // APK builds are versionCodes counted per package (delegated-sign.py checks that from the APK itself).
      if (p.kind !== "apk" && (s.newestBuild[p.key] ?? 0) > Number(p.build)) reasons.push(`build-older:${s.newestBuild[p.key]}>${p.build}`);
      if (requestDigest && s.ledger.some((e) => e.key === p.key && e.kind === p.kind && e.digest === requestDigest)) reasons.push("digest-already-signed");
      if (p.parentRunId) {
        const parent = ctx.audit.run(p.parentRunId);
        if (!parent || parent.actionName !== "sign-build" || parent.state !== "done" || parent.build !== p.build || (parent.params.stream || "production") !== "production") reasons.push("parent-sign-build-not-admitted");
      }
      return {
        build: p.build, reasons,
        bound: { ledger: ledgerBound(s), requestDigest, inputSha256, certSha256: existsSync(p.cert) ? pemSha256(p.cert) : "" },
        live: { signedInLast24h: s.signedInLast24h },
      };
    },
    execute(ctx, p, g) {
      const before = readLedger(p.state || DEFAULT_LEDGER_STATE).entries.length;
      const r = ctx.sys.run("python3", delegatedArgs({ ...p, state: p.state || DEFAULT_LEDGER_STATE }), { cwd: REPO_ROOT });
      const after = readLedger(p.state || DEFAULT_LEDGER_STATE);
      const line = after.entries[before];
      const rehearsal = p.stream === "rehearsal";
      const ok = r.status === 0 && after.chainOk && after.entries.length === before + 1 && line?.digest === g.bound.requestDigest && existsSync(p.out)
        && (rehearsal ? line?.stream === "rehearsal" && line?.rollback_index === g.bound.rollbackIndex : line?.stream === undefined);
      const outSha256 = existsSync(p.out) ? fileSha256(p.out) : "";
      if (rehearsal) {
        return {
          ok, summary: ok ? `signed ledger #${line.n} rehearsal ${p.key} vbmeta-image build ${p.build} rollback ${line.rollback_index}` : `delegated-sign failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`,
          result: { ledgerLine: line?.n, stream: "rehearsal", rollbackIndex: line?.rollback_index, signatureSha256: line?.signature_sha256, outSha256, exit: r.status },
          artifacts: ok ? [{ sha256: outSha256, name: basename(p.out), size: statSync(p.out).size, kind: "vbmeta-image", build: p.build, keyRole: p.key, ledgerLine: line.n, rehearsal: true as const }] : [],
        };
      }
      return {
        ok, summary: ok ? `signed ledger #${line.n} ${p.key} ${p.kind} build ${p.build}` : `delegated-sign failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`,
        result: { ledgerLine: line?.n, signatureSha256: line?.signature_sha256, outSha256, exit: r.status },
        artifacts: ok ? [{ sha256: outSha256, name: basename(p.out), size: statSync(p.out).size, kind: p.kind === "apk" ? "apk" : p.kind === "vbmeta" ? "vbmeta-sig" : p.kind === "ota-payload" ? "payload-sig" : "whole-file-sig", build: p.build, keyRole: p.key, ledgerLine: line.n }] : [],
      };
    },
  },

  // ---- the release manifest (unsigned) for a staged OTA asset
  "make-ota-manifest": {
    requiresOwner: false,
    required: ["asset", "revision", "out", "build"],
    gather(ctx, p) {
      const reasons: string[] = [];
      const exists = existsSync(p.asset);
      const assetSha256 = exists ? fileSha256(p.asset) : "", size = exists ? statSync(p.asset).size : 0;
      if (!exists) reasons.push("asset-missing");
      else if (basename(p.asset) !== `${assetSha256}.zip`) reasons.push("asset-name-not-sha256.zip");
      if (size > ASSET_MAX_BYTES) reasons.push("asset-over-2GiB");
      reasons.push(...unshippableReasons(p.build));
      if (!RE.rev.test(p.revision)) reasons.push("revision-not-40-hex");
      else if (!isAncestor(ctx.sys, ctx.repo, p.revision, "origin/main")) reasons.push("revision-not-on-origin-main");
      if (existsSync(p.out)) reasons.push("out-exists");
      let policy: Record<string, unknown> | null = null;
      if (p.policy) {
        if (!existsSync(p.policy)) reasons.push("policy-missing");
        else {
          const pv = validateOtaPolicy(p.policy, p.build);
          reasons.push(...pv.reasons);
          policy = pv.policy;
        }
      }
      // item 1341: a rehearsal build's manifest is always marked, and only a rehearsal build's is.
      const rehearsal = isRehearsalBuild(p.build) || p.rehearsal === "true";
      if (rehearsal && !isRehearsalBuild(p.build)) reasons.push("rehearsal-build-out-of-range");
      return { build: p.build, reasons, bound: { assetSha256, size, rehearsal, policySha256: p.policy && existsSync(p.policy) ? fileSha256(p.policy) : "", policy }, live: {} };
    },
    execute(ctx, p, g) {
      const rehearsal = g.bound.rehearsal === true;
      const r = ctx.sys.run(process.execPath, [join(REPO_ROOT, PATHS.manifest), rehearsal ? "make-ota-rehearsal" : "make-ota", p.asset, p.revision, p.out, ...(p.policy ? [p.policy] : [])], { cwd: REPO_ROOT });
      let ok = r.status === 0 && existsSync(p.out), manifestSha256 = "";
      let manifestPolicy: Record<string, unknown> | null = null;
      if (ok) {
        const m = JSON.parse(readFileSync(p.out, "utf8"));
        const f = m.files?.[basename(p.asset)];
        manifestPolicy = m.policy && typeof m.policy === "object" && !Array.isArray(m.policy) ? (m.policy as Record<string, unknown>) : null;
        const deferHoursOk = Boolean(manifestPolicy && Number.isInteger(manifestPolicy.deferHours) && (manifestPolicy.deferHours as number) >= 1 && (manifestPolicy.deferHours as number) <= 720);
        ok = m.kind === "pc-ab-ota" && m.keyId === MANIFEST_KEY.keyId && m.sourceRevision === p.revision && f?.sha256 === g.bound.assetSha256 && f?.bytes === g.bound.size
          && deferHoursOk && (rehearsal ? m.rehearsal === true : m.rehearsal === undefined);
        manifestSha256 = fileSha256(p.out);
      }
      return {
        ok, summary: ok ? `manifest ${manifestSha256.slice(0, 16)} for ${basename(p.asset)}` : `make-ota failed: ${(r.stderr || "manifest content").trim().slice(0, 300)}`,
        result: { manifestSha256, rehearsal, policy: manifestPolicy }, artifacts: ok ? [{ sha256: manifestSha256, name: basename(p.out), size: statSync(p.out).size, kind: "ota-manifest", build: p.build, ...(rehearsal ? { rehearsal: true as const } : {}) }] : [],
      };
    },
  },

  // ---- Ed25519 signature of the manifest with release-2026-12 from the Keychain
  "sign-ota-manifest": {
    requiresOwner: false,
    required: ["manifest", "build"],
    gather(ctx, p) {
      const reasons: string[] = [];
      const sig = `${p.manifest}.sig`, pub = join(REPO_ROOT, PATHS.releasePub);
      reasons.push(...unshippableReasons(p.build));
      let manifestSha256 = "";
      if (!existsSync(p.manifest)) reasons.push("manifest-missing");
      else {
        manifestSha256 = fileSha256(p.manifest);
        try {
          const m = JSON.parse(readFileSync(p.manifest, "utf8"));
          if (m.kind !== "pc-ab-ota") reasons.push(`manifest-kind:${m.kind}`);
          if (m.keyId !== MANIFEST_KEY.keyId) reasons.push(`manifest-key-id:${m.keyId}`);
          const files = Object.keys(m.files ?? {});
          if (files.length !== 1 || !/^[0-9a-f]{64}\.zip$/.test(files[0])) reasons.push("manifest-files");
        } catch { reasons.push("manifest-not-json"); }
      }
      if (existsSync(sig)) reasons.push("signature-exists");
      const present = manifestKeyPresent(ctx.sys);
      if (!present) reasons.push("manifest-key-not-in-keychain");
      return { build: p.build, reasons, bound: { manifestSha256, publicKey: readFileSync(pub, "utf8").trim(), keychain: { service: MANIFEST_KEY.service, account: MANIFEST_KEY.account } }, live: { keyPresent: present } };
    },
    execute(ctx, p, g) {
      const sigPath = `${p.manifest}.sig`;
      const data = readFileSync(p.manifest);
      if (fileSha256(p.manifest) !== g.bound.manifestSha256) return { ok: false, summary: "manifest changed after validation", result: {} };
      let pem = ctx.sys.readManifestKey();
      const key = createPrivateKey(pem);
      pem = "";
      const raw = createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
      if (raw !== g.bound.publicKey) return { ok: false, summary: "Keychain key does not match release-2026-12.pub; nothing signed", result: {} };
      const sig = edSign(null, data, key).toString("base64");
      if (!edVerify(null, data, createPublicKey(key), Buffer.from(sig, "base64"))) return { ok: false, summary: "self-verify failed", result: {} };
      writeFileSync(sigPath, sig + "\n", { flag: "wx" });
      const v = manifestVerify(ctx.sys, p.manifest, sigPath);
      const sigSha256 = fileSha256(sigPath);
      return {
        ok: v.ok, summary: v.ok ? `manifest signed with ${MANIFEST_KEY.keyId}; verify-ota ok` : `verify-ota failed: ${v.detail}`,
        result: { signatureSha256: sigSha256, verify: v.ok },
        artifacts: v.ok ? [{ sha256: sigSha256, name: basename(sigPath), size: statSync(sigPath).size, kind: "ota-manifest-sig", build: p.build, keyRole: MANIFEST_KEY.keyId }] : [],
      };
    },
  },

  // ---- EFI image signed with the owner's UEFI db key: the agent prepares and records, the owner approves in 1Password
  "sign-efi": {
    requiresOwner: true,
    required: ["osslsigncode", "input", "inputSha256", "out", "build"],
    gather(_ctx, p) {
      const version = (p.keyVersion || "v2") as keyof typeof EFI_KEYS;
      const reasons: string[] = [];
      if (!EFI_KEYS[version]) reasons.push(`efi-key-version:${version}`);
      if (!existsSync(p.osslsigncode)) reasons.push("osslsigncode-missing");
      const actual = existsSync(p.input) ? fileSha256(p.input) : "";
      if (!actual) reasons.push("input-missing");
      else if (actual !== p.inputSha256) reasons.push("input-sha256-mismatch");
      if (existsSync(p.out) || existsSync(p.out.replace(/\.[^.]*$/, ".part"))) reasons.push("out-exists");
      const cert = join(REPO_ROOT, PATHS.efiCerts, EFI_KEYS[version] ?? "");
      const humanSteps: HumanStep[] = [{
        stepId: "approve-1password",
        instruction: `Approve the 1Password prompt for "Awai OS 7735HS UEFI Secure Boot db ${version}" to sign ${basename(p.input)} (SHA-256 ${p.inputSha256.slice(0, 16)}…).`,
        precondition: "The agent started this run's VALIDATE_AND_EXECUTE with your approval reference.",
        completionSignal: { kind: "file-appears", match: p.out },
        doNotUntil: { doNot: "approve any other 1Password prompt", until: "file-appears" },
      }];
      return { build: p.build, reasons, humanSteps, bound: { inputSha256: actual, keyVersion: version, certSha256: existsSync(cert) ? pemSha256(cert) : "" }, live: {} };
    },
    execute(ctx, p) {
      const r = ctx.sys.run("python3", ["-I", join(REPO_ROOT, PATHS.signEfi), "--key", p.keyVersion || "v2", p.osslsigncode, p.input, p.inputSha256, p.out], { cwd: REPO_ROOT, timeoutMs: 900_000 });
      const ok = r.status === 0 && existsSync(p.out);
      const outSha256 = ok ? fileSha256(p.out) : "";
      return {
        ok, summary: ok ? `EFI signed: ${p.inputSha256.slice(0, 8)} -> ${outSha256.slice(0, 8)}` : `sign-efi failed: ${(r.stderr || r.stdout).replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, "[redacted]").trim().slice(0, 300)}`,
        result: { outSha256, exit: r.status },
        artifacts: ok ? [{ sha256: outSha256, name: basename(p.out), size: statSync(p.out).size, kind: "efi", build: p.build, keyRole: `uefi-db-${p.keyVersion || "v2"}` }] : [],
      };
    },
  },

  // ---- public prerelease asset on network-awai/awai-os
  "upload-release-asset": {
    requiresOwner: false,
    required: ["tag", "asset", "build"],
    gather(ctx, p) {
      const reasons: string[] = [];
      const m = PILOT.tag.exec(p.tag);
      if (!m) reasons.push("tag-not-pilot-os-ota");
      else if (m[1] !== p.build) reasons.push("tag-build-mismatch");
      const exists = existsSync(p.asset), size = exists ? statSync(p.asset).size : 0, assetSha256 = exists ? fileSha256(p.asset) : "";
      if (!exists) reasons.push("asset-missing");
      const name = basename(p.asset);
      if (exists && !(name === `${assetSha256}.zip` || name === "ota-manifest.json" || name === "ota-manifest.json.sig")) reasons.push("asset-name");
      if (size > ASSET_MAX_BYTES) reasons.push("asset-over-2GiB");
      reasons.push(...unshippableReasons(p.build), ...unshippableReasons(m?.[1]));
      reasons.push(...publishRehearsalReasons(ctx, { builds: [p.build, m?.[1] ?? ""], sha256s: [assetSha256], manifests: name === "ota-manifest.json" ? [p.asset] : [] }));
      const release = releaseView(ctx.sys, p.tag);
      if (release.exists) {
        if (!release.isPrerelease) reasons.push("release-not-prerelease");
        const same = release.assets.find((a) => a.name === name);
        if (same && same.size !== size) reasons.push("asset-name-exists-with-other-bytes");
        if (same && same.digest && same.digest !== `sha256:${assetSha256}`) reasons.push("asset-name-exists-with-other-digest");
      } else {
        if (!p.target || !RE.rev.test(p.target)) reasons.push("new-release-needs-target-40-hex");
        else if (!isAncestor(ctx.sys, ctx.repo, p.target, "origin/main")) reasons.push("target-not-on-origin-main");
        if (!p.title || !RE.text.test(p.title)) reasons.push("new-release-needs-title");
        if (!p.notesFile || !existsSync(p.notesFile)) reasons.push("new-release-needs-notes-file");
      }
      return {
        build: p.build, reasons,
        bound: { assetSha256, size, name, releaseExists: release.exists, alreadyUploaded: release.assets.some((a) => a.name === name && a.size === size) },
        live: {},
      };
    },
    execute(ctx, p, g) {
      const r: RunResult = g.bound.alreadyUploaded ? { status: 0, stdout: "already uploaded", stderr: "" }
        : g.bound.releaseExists ? ghRelease(ctx.sys, "upload", p.tag, p.asset)
        : ghRelease(ctx.sys, "create", p.tag, "--prerelease", "--target", p.target, "--title", p.title, "--notes-file", p.notesFile, p.asset);
      const back = releaseAssetReadback(ctx.sys, p.tag, String(g.bound.name));
      const ok = r.status === 0 && back.found && back.size === g.bound.size && back.isPrerelease && (!back.digest || back.digest === `sha256:${g.bound.assetSha256}`);
      const url = `https://github.com/${PILOT.repo}/releases/download/${p.tag}/${g.bound.name}`;
      return {
        ok, summary: ok ? `${g.bound.name} on ${p.tag} (${g.bound.size} B, prerelease)` : `upload/readback failed: ${(r.stderr || JSON.stringify(back)).trim().slice(0, 300)}`,
        result: { url, readback: back },
        artifacts: ok && String(g.bound.name).endsWith(".zip") ? [{ sha256: String(g.bound.assetSha256), name: String(g.bound.name), size: Number(g.bound.size), kind: "ota-zip", build: p.build, url }] : [],
      };
    },
  },

  // ---- pilot index files through publish-index.py
  "publish-index": {
    requiresOwner: false,
    required: ["device", "build"],
    gather(ctx, p) {
      const reasons: string[] = [];
      const withdraw = p.withdraw === "true", iso = p.iso === "true";
      if (!(PILOT.devices as readonly string[]).includes(p.device)) reasons.push(`device-not-pilot:${p.device}`);
      if (iso ? p.incr : !RE.build.test(p.incr || "")) reasons.push(iso ? "iso-takes-no-incr" : "incr");
      const dirty = dirtyPaths(ctx.sys, ctx.repo);
      if (dirty.length) reasons.push(`worktree-dirty:${dirty.slice(0, 5).join(",")}`);
      const bound: Record<string, unknown> = { withdraw, head: gitOut(ctx.sys, ctx.repo, "rev-parse", "HEAD"), indexSha256: fileSha256(join(ctx.repo, PILOT.files[0])),
        // The programs this run executes: publish-index.py and the updater-feed.py module it loads.
        programs: Object.fromEntries([PATHS.publishIndex, PATHS.updaterFeed, PATHS.manifest].map((f) => [f, existsSync(join(ctx.repo, f)) ? fileSha256(join(ctx.repo, f)) : "missing"])) };
      for (const f of [PATHS.publishIndex, PATHS.updaterFeed]) if (!existsSync(join(ctx.repo, f))) reasons.push(`program-missing:${basename(f)}`);
      if (!withdraw) {
        const ext = iso ? "iso" : "zip";
        reasons.push(...unshippableReasons(p.build));
        reasons.push(...need(p, iso ? ["asset", "artifactUrl", "sha256", "manifest", "manifestSignature"]
          : ["asset", "artifactUrl", "sha256", "manifest", "manifestSignature", "otaCertificate", "otaCertificateSha256", "targetFiles", "targetSha256", "sourceTargetFiles", "sourceSha256", "releaseType", "version"]));
        const u = pilotAssetUrl(p.artifactUrl || "");
        if (!u) reasons.push("artifact-url-not-pilot-release-asset");
        else if (u.name !== `${p.sha256}.${ext}`) reasons.push("artifact-url-name-not-sha256");
        if (p.asset && basename(p.asset) !== `${p.sha256}.${ext}`) reasons.push("asset-name-not-sha256");
        if (iso) { if (!existsSync(p.manifest || "") || !existsSync(p.manifestSignature || "")) reasons.push("manifest-or-signature-missing"); }
        else if (p.manifest && p.manifestSignature && existsSync(p.manifest) && existsSync(p.manifestSignature)) {
          const v = manifestVerify(ctx.sys, p.manifest, p.manifestSignature);
          if (!v.ok) reasons.push("manifest-signature-does-not-verify");
          bound.manifestSha256 = fileSha256(p.manifest);
          bound.policy = v.policy ?? null;
          if (v.ok && v.policy && typeof v.policy.minimumBuild === "string" && /^\d{1,20}$/.test(v.policy.minimumBuild)) {
            if (/^\d{1,20}$/.test(p.build) && BigInt(v.policy.minimumBuild) > BigInt(p.build)) {
              reasons.push(`policy-minimum-build-above-target:${v.policy.minimumBuild}>${p.build}`);
            }
            if (/^\d{1,20}$/.test(p.incr || "")) {
              bound.enforcesMinimumBuild = BigInt(p.incr) < BigInt(v.policy.minimumBuild);
            }
          }
        } else reasons.push("manifest-or-signature-missing");
        for (const [f, h] of [["targetFiles", "targetSha256"], ["sourceTargetFiles", "sourceSha256"]] as const) {
          if (p[f] && !existsSync(p[f])) reasons.push(`${f}-missing`);
          else if (p[f] && p.verifyInputs !== "false" && fileSha256(p[f]) !== p[h]) reasons.push(`${f}-sha256-mismatch`);
        }
        if (!iso) {
          const boot = bootGateReasons(ctx, p.targetSha256 || "");
          reasons.push(...boot.reasons);
          bound.bootObservationId = boot.observationId ?? null;
        }
      }
      bound.key = iso ? `iso:${p.device}` : `${p.device}/${p.incr}`;
      reasons.push(...publishRehearsalReasons(ctx, { builds: [p.build, p.incr, p.sourceBuild], sha256s: [p.sha256, p.targetSha256, p.sourceSha256], manifests: [p.manifest] }));
      if (existsSync(join(ctx.repo, PATHS.publishIndex))) bound.guard = guardBinding(PATHS.publishIndex, publishIndexArgs(p), ctx.repo);
      return { build: p.build, reasons, bound, live: {} };
    },
    execute(ctx, p, g, run) {
      const args = [join(ctx.repo, PATHS.publishIndex), ...publishIndexArgs(p)];
      // publish-index.py checks this run's guard binding itself (run-guard.mts) and exits 64 outside it.
      const env: Record<string, string> = guardEnv(run.validateReceiptDigest, ctx.audit.file);
      if (p.toolsDir) { env.PATH = `${p.toolsDir}/bin:${process.env.PATH}`; env.LD_LIBRARY_PATH = `${p.toolsDir}/lib64`; }
      const r = ctx.sys.run(p.python || "python3.11", args, { cwd: ctx.repo, env, timeoutMs: 3_600_000 });
      const changed = dirtyPaths(ctx.sys, ctx.repo);
      const outside = changed.filter((f) => !(PILOT.files as readonly string[]).includes(f));
      const keys = changedIndexKeys(ctx.sys, ctx.repo);
      const offKey = keys.filter((k) => k !== g.bound.key);
      const ok = r.status === 0 && outside.length === 0 && offKey.length === 0 && keys.includes(String(g.bound.key));
      if (!ok && (outside.length || offKey.length)) git(ctx.sys, ctx.repo, "checkout", "--", ...PILOT.files);
      const indexSha256 = fileSha256(join(ctx.repo, PILOT.files[0]));
      return {
        ok, summary: ok ? `index ${g.bound.withdraw ? "withdrawn" : "offer"} ${g.bound.key}` : `publish-index failed: ${(r.stderr || `outside=${outside} offKey=${offKey}`).trim().slice(-300)}`,
        result: { changedFiles: changed, changedKeys: keys, indexSha256 },
        artifacts: ok ? [{ sha256: indexSha256, name: "indexes.json", size: statSync(join(ctx.repo, PILOT.files[0])).size, kind: "feed-index", build: p.build }] : [],
      };
    },
  },

  // ---- the pilot index PR (squash merge)
  "feed-pr": {
    requiresOwner: false,
    required: ["build", "incr", "branch", "title", "issue"],
    gather(ctx, p) {
      const reasons: string[] = [];
      if (!RE.branch.test(p.branch)) reasons.push("branch");
      if (!RE.text.test(p.title)) reasons.push("title");
      git(ctx.sys, ctx.repo, "fetch", "-q", "origin", "main");
      const head = gitOut(ctx.sys, ctx.repo, "rev-parse", "HEAD"), main = gitOut(ctx.sys, ctx.repo, "rev-parse", "origin/main");
      if (head !== main) reasons.push("head-not-origin-main");
      const changed = dirtyPaths(ctx.sys, ctx.repo);
      if (!changed.length) reasons.push("no-index-change");
      const outside = changed.filter((f) => !(PILOT.files as readonly string[]).includes(f));
      if (outside.length) reasons.push(`changes-outside-pilot-index:${outside.slice(0, 5).join(",")}`);
      const keys = changedIndexKeys(ctx.sys, ctx.repo);
      const off = keys.filter((k) => !isPilotKey(k));
      if (off.length) reasons.push(`index-keys-not-pilot:${off.join(",")}`);
      reasons.push(...publishRehearsalReasons(ctx, { builds: [p.build, p.incr], indexKeys: keys, sha256s: indexSha256s(join(ctx.repo, PILOT.files[0]), keys) }));
      if (gitOut(ctx.sys, ctx.repo, "ls-remote", "--heads", "origin", p.branch)) reasons.push("branch-exists-on-origin");
      return { build: p.build, reasons, bound: { head, changed, keys, indexSha256: fileSha256(join(ctx.repo, PILOT.files[0])) }, live: {} };
    },
    execute(ctx, p, g) {
      const step = (cmd: string, args: string[]) => { const r = ctx.sys.run(cmd, args, { cwd: ctx.repo }); if (r.status !== 0) throw new SignPublishError("FEED_PR", `${cmd} ${args[0]}: ${(r.stderr || r.stdout).trim().slice(0, 200)}`); return r.stdout.trim(); };
      const body = `Pilot feed index for build ${p.build} (incr ${p.incr}), ${p.issue}. Changed keys: ${(g.bound.keys as string[]).join(", ")}. Pilot feed only.\n\nMade by sign-publish.mts feed-pr (codex:osdk-sign-publish).\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`;
      step("git", ["switch", "-c", p.branch]);
      step("git", ["add", "--", ...PILOT.files]);
      step("git", ["commit", "-q", "-m", `${p.title}\n\n${p.issue}. Pilot feed only.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`]);
      step("git", ["push", "-q", "-u", "origin", p.branch]);
      const url = step("gh", ["pr", "create", "--repo", PILOT.repo, "--base", "main", "--head", p.branch, "--title", p.title, "--body", body]);
      const merge = ctx.sys.run("gh", ["pr", "merge", url, "--repo", PILOT.repo, "--squash", "--delete-branch", "--auto"], { cwd: ctx.repo });
      return { ok: true, summary: `PR ${url} (squash, auto-merge ${merge.status === 0 ? "set" : "not set"})`, result: { url, autoMerge: merge.status === 0 } };
    },
  },

  // ---- wrangler deploy of awai-ota-feed from merged main, then live readback of the pilot (and owner-gated customer) keys
  "deploy-feed-worker": {
    requiresOwner: false,
    ownerFor: (p) => p.customerChange === "true",
    required: ["build"],
    async gather(ctx, p) {
      const reasons: string[] = [];
      const workerChange = p.workerChange === "true";
      const customerChange = p.customerChange === "true";
      if (p.workerChange && !workerChange) reasons.push("worker-change-takes-true");
      if (p.customerChange && !customerChange) reasons.push("customer-change-takes-true");
      git(ctx.sys, ctx.repo, "fetch", "-q", "origin", "main");
      const head = gitOut(ctx.sys, ctx.repo, "rev-parse", "HEAD"), main = gitOut(ctx.sys, ctx.repo, "rev-parse", "origin/main");
      if (!head || head !== main) reasons.push("head-not-merged-origin-main");
      const dirty = dirtyPaths(ctx.sys, ctx.repo);
      if (dirty.length) reasons.push("worktree-dirty");
      const lastDeploy = ctx.audit.runs().filter((r) => r.actionName === "deploy-feed-worker" && r.state === "done").at(-1);
      const since = p.since || str((lastDeploy?.facts as { head?: string } | undefined)?.head);
      let changed: string[] = [];
      let customerChangedFiles: string[] = [];
      let changedCustomerKeys: string[] = [];
      if (!since || !RE.rev.test(since)) reasons.push("since-unknown:pass --since <commit of the last deploy>");
      else {
        changed = gitOut(ctx.sys, ctx.repo, "diff", "--name-only", `${since}..${head}`, "--", "deploy/ota-feed").split("\n").filter(Boolean);
        customerChangedFiles = changed.filter((f) => (CUSTOMER.files as readonly string[]).includes(f));
        changedCustomerKeys = customerKeysBetween(ctx.sys, ctx.repo, since, head);
        const outside = bundleChangesOutsidePilotIndex(changed);
        const outsideNonCustomer = outside.filter((f) => !(CUSTOMER.files as readonly string[]).includes(f));
        // A merged Worker code change ships only when asked for by name, with the full feed test suite and the
        // live probes of WORKER_PROBES after the deploy (rolled back automatically when one fails).
        if (outsideNonCustomer.length && !workerChange) reasons.push(`deploy-changes-outside-pilot-index:${outsideNonCustomer.slice(0, 5).join(",")}`);
        else if (outside.length && !workerChange && !customerChange) reasons.push(`deploy-changes-outside-pilot-index:${outside.slice(0, 5).join(",")}`);
        if (workerChange && !outsideNonCustomer.length) reasons.push("worker-change-without-worker-code-change");
        if ((customerChangedFiles.length || changedCustomerKeys.length) && !customerChange) {
          reasons.push("customer-feed-change-requires-customer-change-and-owner-approval");
        }
        if (customerChange && !customerChangedFiles.length && !changedCustomerKeys.length) {
          reasons.push("customer-change-without-customer-index-change");
        }
      }
      const cfg = readFileSync(join(ctx.repo, PATHS.wrangler), "utf8");
      if (!new RegExp(`"name":\\s*"${PILOT.worker}"`).test(cfg) || !cfg.includes(`"pattern": "${PILOT.route}"`)) reasons.push("wrangler-config");
      const account = p.account || process.env.CLOUDFLARE_ACCOUNT_ID || PILOT.cloudflareAccount;
      if (account !== PILOT.cloudflareAccount) reasons.push("cloudflare-account-not-owned-feed-account");
      const syntax = ctx.sys.run(process.execPath, ["--check", "deploy/ota-feed/src/worker.js"], { cwd: ctx.repo });
      const suite = workerChange || customerChange
        ? readdirSync(join(ctx.repo, "deploy/ota-feed/test")).filter((f) => f.endsWith(".test.js")).sort().map((f) => `deploy/ota-feed/test/${f}`)
        : ["deploy/ota-feed/test/worker.test.js", "deploy/ota-feed/test/fdroid.test.js"];
      const tests = ctx.sys.run(process.execPath, ["--test", ...suite], { cwd: ctx.repo, timeoutMs: 300_000 });
      if (syntax.status !== 0) reasons.push("deploy-gate:worker-syntax");
      if (tests.status !== 0) reasons.push("deploy-gate:worker-tests");
      const keys = pilotKeysBetween(ctx.sys, ctx.repo, since, head);
      if (since && !keys.length && !customerChange) reasons.push("no-pilot-index-change-since-last-deploy");
      const off = keys.filter((k) => !isPilotKey(k));
      if (off.length) reasons.push(`index-keys-not-pilot:${off.join(",")}`);
      let customerKeys: string[] = [];
      let customerIndexSha256 = "";
      if (customerChange) {
        const cv = validateCustomerIndex(ctx.repo);
        reasons.push(...cv.reasons);
        customerKeys = cv.keys;
        if (existsSync(join(ctx.repo, CUSTOMER.files[0]))) customerIndexSha256 = fileSha256(join(ctx.repo, CUSTOMER.files[0]));
        reasons.push(...publishRehearsalReasons(ctx, { builds: cv.offeredBuilds, indexKeys: cv.keys, sha256s: cv.sha256s }));
      }
      reasons.push(...publishRehearsalReasons(ctx, { builds: [p.build], indexKeys: keys, sha256s: indexSha256s(join(ctx.repo, PILOT.files[0]), keys) }));
      return {
        build: p.build, reasons,
        bound: {
          head, since, changed, account, keys, workerChange, suite,
          ...(customerChange ? { customerChange, customerKeys, changedCustomerKeys, customerIndexSha256 } : {}),
        },
        live: {},
      };
    },
    async execute(ctx, _p, g) {
      const env = { CLOUDFLARE_ACCOUNT_ID: String(g.bound.account) };
      const wr = (args: string[]) => ctx.sys.run(process.env.AWAI_WRANGLER || "wrangler", args, { cwd: ctx.repo, env, timeoutMs: 600_000 });
      const before = wr(["deployments", "status", "--name", PILOT.worker]);
      const rollbackVersion = /Version\(s\):[\s\S]*?\(100%\)\s+([0-9a-f-]{36})/.exec(before.stdout)?.[1] ?? /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(before.stdout)?.[1] ?? "";
      if (!rollbackVersion) return { ok: false, summary: "no current version to roll back to; deploy refused", result: { before: before.stderr.slice(0, 200) } };
      const d = wr(["deploy", "-c", PATHS.wrangler]);
      const version = /Current Version ID:\s*([0-9a-f-]{36})/.exec(d.stdout)?.[1] ?? "";
      const customerChange = g.bound.customerChange === true;
      const pilotProbeKeys = customerChange
        ? [...new Set([...(g.bound.keys as string[]), ...CUSTOMER_PILOT_HEALTH_KEYS])]
        : (g.bound.keys as string[]);
      // A new version takes a few seconds to reach the edge: read back until every probe matches or PROBE_WAIT_MS ends.
      let probes: Awaited<ReturnType<typeof feedReadback>>[] = [];
      let customerProbes: Awaited<ReturnType<typeof customerFeedReadback>>[] = [];
      let routeProbes: Awaited<ReturnType<typeof workerProbe>>[] = [];
      let attempts = 0;
      const deadline = Date.now() + (d.status === 0 && version ? PROBE_WAIT_MS : 0);
      do {
        if (attempts++) await new Promise((r) => setTimeout(r, PROBE_INTERVAL_MS));
        probes = [];
        for (const key of pilotProbeKeys) probes.push(key.startsWith("iso:") ? await feedReadback(ctx, key.slice(4), "iso") : await feedReadback(ctx, key.split("/")[0], key.split("/")[1]));
        customerProbes = [];
        if (customerChange) {
          for (const key of g.bound.customerKeys as string[]) {
            const [device, incr] = key.split("/");
            customerProbes.push(await customerFeedReadback(ctx, device, incr));
          }
        }
        routeProbes = [];
        if (g.bound.workerChange === true) for (const probe of WORKER_PROBES) routeProbes.push(await workerProbe(ctx, probe));
        if (customerChange) for (const probe of CUSTOMER_NEGATIVE_PROBES) routeProbes.push(await workerProbe(ctx, probe));
      } while (![...probes, ...customerProbes, ...routeProbes].every((x) => x.matches) && Date.now() < deadline);
      const ok = d.status === 0 && Boolean(version) && probes.every((x) => x.matches) && customerProbes.every((x) => x.matches) && routeProbes.every((x) => x.matches);
      let rolledBack: boolean | undefined;
      if (!ok && version && (g.bound.workerChange === true || customerChange)) {
        // A Worker code or customer feed change that fails its probes does not stay live.
        const rb = wr(["rollback", "--name", PILOT.worker, rollbackVersion, "--message", "deploy-feed-worker probe failed", "-y"]);
        rolledBack = rb.status === 0;
      }
      return {
        ok,
        summary: ok
          ? customerChange
            ? `deployed ${PILOT.worker} version ${version}; ${probes.length} pilot keys, ${customerProbes.length} customer keys and ${routeProbes.length} routes read back`
            : `deployed ${PILOT.worker} version ${version}; ${probes.length} pilot keys and ${routeProbes.length} routes read back`
          : rolledBack === true ? `deploy or readback failed; rolled back to ${rollbackVersion}`
          : `deploy or readback failed (rollback: wrangler rollback --name ${PILOT.worker} ${rollbackVersion})`,
        result: { version, rollbackVersion, probes, ...(customerChange ? { customerProbes } : {}), routeProbes, probeAttempts: attempts, ...(rolledBack === undefined ? {} : { rolledBack }) },
      };
    },
  },
  // ---- a release manifest signed with a key in the owner's vault: `op read` (owner approves) piped to the signer
  "sign-manifest-owner": {
    requiresOwner: true,
    required: ["manifest", "signer", "keyRefEnv", "publicKey", "build"],
    gather(_ctx, p) {
      const reasons: string[] = [];
      if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(p.keyRefEnv)) reasons.push("key-ref-env-name");
      else if (!/^op:\/\//.test(process.env[p.keyRefEnv] ?? "")) reasons.push("key-ref-env-not-set-to-a-1password-reference");
      if (!existsSync(p.signer)) reasons.push("signer-missing");
      if (!existsSync(p.publicKey)) reasons.push("public-key-missing");
      if (!existsSync(p.manifest)) reasons.push("manifest-missing");
      if (existsSync(`${p.manifest}.sig`)) reasons.push("signature-exists");
      return {
        build: p.build, reasons,
        humanSteps: [{ stepId: "approve-1password", instruction: `Approve the 1Password prompt to sign ${basename(p.manifest)} with the release key.`, precondition: "The agent started this run's VALIDATE_AND_EXECUTE with your approval reference.", completionSignal: { kind: "file-appears", match: `${p.manifest}.sig` } }],
        // the reference itself is never recorded: only its SHA-256
        bound: { manifestSha256: existsSync(p.manifest) ? fileSha256(p.manifest) : "", signerSha256: existsSync(p.signer) ? fileSha256(p.signer) : "", keyRefSha256: sha256(process.env[p.keyRefEnv] ?? ""), publicKey: existsSync(p.publicKey) ? readFileSync(p.publicKey, "utf8").trim() : "" },
        live: {},
      };
    },
    execute(ctx, p) {
      const key = ctx.sys.run("op", ["read", process.env[p.keyRefEnv] ?? ""], { timeoutMs: 300_000 });
      if (key.status !== 0 || !key.stdout) return { ok: false, summary: "1Password did not return the key (not approved or not signed in)", result: { exit: key.status } };
      const sig = ctx.sys.run(p.signer, ["sign", p.manifest], { input: key.stdout });
      if (sig.status !== 0) return { ok: false, summary: `signer failed: ${sig.stderr.trim().slice(0, 200)}`, result: { exit: sig.status } };
      const sigPath = `${p.manifest}.sig`;
      writeFileSync(sigPath, sig.stdout, { flag: "wx" });
      const v = ctx.sys.run(p.signer, ["verify", p.publicKey, p.manifest, sigPath]);
      const ok = v.status === 0 && /signatureVerified: true/.test(v.stdout);
      const sigSha256 = fileSha256(sigPath);
      return {
        ok, summary: ok ? "manifest signed with the owner's release key; signature verifies" : "signature does not verify against the public key",
        result: { signatureSha256: sigSha256 },
        artifacts: ok ? [{ sha256: sigSha256, name: basename(sigPath), size: statSync(sigPath).size, kind: "ota-manifest-sig", build: p.build, keyRole: "release-owner-vault" }] : [],
      };
    },
  },

  // ---- one script of SCRIPT_SPECS (script-actions.mts): fixed program, allowed flags, hashes, new outputs, owner gate
  script: {
    requiresOwner: false,
    ownerFor: (p) => Boolean(specById(p.spec)?.requiresOwner),
    required: ["spec"],
    gather(ctx, p) { return gatherScript(ctx, p, "action"); },
    execute(ctx, p, g, run) { const { stdout: _s, ...out } = runScript(ctx, p, g, run); return out; },
  },
};

// --------------------------------------------------------------------------------------------- script specs

type ScriptPlan = { spec: ScriptSpec; args: string[]; env: Record<string, string>; parsed: ParsedArgs; cmd: string; argv: string[]; cwd: string };

/** The signed Stores that an update may start from: the pilot's, and the one each product image ships. */
const storeBases = (repo: string): { sha256: string; versionCode: number }[] => [pilot143.packages.store, ...["7735hs", "vm-arm64"].flatMap((n) =>
  JSON.parse(readFileSync(join(repo, `android/desktop/mainline-standard-apps/lock-${n}.json`), "utf8")).apps.filter((a: { package: string }) => a.package === "network.awai.store"))];

function scriptPlan(ctx: Ctx, p: Record<string, string>): { plan?: ScriptPlan; reasons: string[] } {
  let spec = specById(p.spec);
  if (!spec) return { reasons: [`unknown-script-spec:${p.spec}`] };
  const reasons: string[] = [];
  let args: string[] = [], env: Record<string, string> = {};
  try { args = JSON.parse(p.args || "[]"); env = JSON.parse(p.env || "{}"); } catch { return { reasons: ["args-or-env-not-json"] }; }
  // The guard on build.py covers --help too. For the documented pilot update
  // fix the entire flag set here, keeping the existing receipt and hash checks.
  const base = storeBases(ctx.repo).find(b => Array.isArray(args) && (args.includes(b.sha256) || args.includes("--store-base-sha256=" + b.sha256)));
  const pilotUpdate = base && spec.id === "store.build" &&
    args.some(a => a === "--unsigned-store-update" || String(a).startsWith("--unsigned-store-update="));
  if (pilotUpdate) {
    const required = ["--version", "--out", "--unsigned-store-update", "--store-base-sha256", "--store-base-signer-sha256"];
    spec = { ...spec, flags: [...required.map(f => f + "="), "--skip-cljs", "--refresh-catalog-keychain"], require: required,
      positional: [0, 0], outputs: ["--out"], values: {
        "--version": /^[1-9][0-9]{0,8}$/, "--out": /^\/[^\r\n\0]+$/, "--unsigned-store-update": /^\/[^\r\n\0]+\.apk$/,
        "--store-base-sha256": new RegExp("^" + base.sha256 + "$"),
        "--store-base-signer-sha256": new RegExp("^" + publishers.store[2] + "$"),
      } };
  }
  const prog = programArgv(spec, ctx.repo, p.binary);
  if (spec.run === "exec" && !spec.program) {
    if (!p.binary || !existsSync(p.binary) || basename(p.binary) !== "AwaiVM") reasons.push("binary:AwaiVM");
  }
  let allowed: Map<string, number>;
  if (spec.flags === "help") {
    const h = ctx.sys.run(prog.cmd, [...prog.args, "--help"], { cwd: prog.cwd, timeoutMs: 60_000 });
    allowed = flagsFromHelp(h.stdout + "\n" + h.stderr);
    allowed.delete("--help");
    if (h.status !== 0 || !/usage:/i.test(h.stdout + h.stderr)) reasons.push("script-help-unreadable");
  } else allowed = fixedFlags(spec.flags);
  const parsed = parseArgs(args, allowed);
  if (pilotUpdate) {
    // refValue sees the first occurrence while argparse uses the last.
    for (const [flag, values] of parsed.flags) if (values.length !== 1) reasons.push("duplicate-flag:" + flag);
    if (Number(refValue("--version", parsed, env)) <= base.versionCode) reasons.push("store-version-not-newer");
    if (refValue("--skip-cljs", parsed, env)) reasons.push("unexpected-value:--skip-cljs");
    if (refValue("--refresh-catalog-keychain", parsed, env)) reasons.push("unexpected-value:--refresh-catalog-keychain");
  }
  for (const u of parsed.unknown) reasons.push(`flag-not-declared:${u}`);
  for (const f of spec.forbid ?? []) if (parsed.flags.has(f)) reasons.push(`flag-forbidden:${f}`);
  for (const f of spec.require ?? []) if (!parsed.flags.has(f)) reasons.push(`flag-required:${f}`);
  if (spec.positional) {
    const [lo, hi] = spec.positional;
    if (parsed.positional.length < lo || parsed.positional.length > hi) reasons.push(`positional:${parsed.positional.length} not ${lo}-${hi}`);
  }
  for (const name of Object.keys(env)) if (!(spec.env ?? []).includes(name)) reasons.push(`env-not-allowed:${name}`);
  for (const v of [...args, ...Object.values(env)]) if (SECRET_MARKERS.some((re) => re.test(v))) reasons.push("key-material-or-vault-reference-in-argument");
  for (const [ref, re] of Object.entries(spec.values ?? {})) {
    const vals = ref.startsWith("--") ? parsed.flags.get(ref) ?? [] : [refValue(ref, parsed, env)].filter((x): x is string => x !== undefined);
    for (const v of vals) if (!re.test(v)) reasons.push(`value-not-allowed:${ref}`);
  }
  for (const ref of spec.inputs ?? []) { const v = refValue(ref, parsed, env); if (v !== undefined && !existsSync(v)) reasons.push(`input-missing:${ref}`); }
  for (const ref of spec.outputs ?? []) { const v = refValue(ref, parsed, env); if (v !== undefined && existsSync(v)) reasons.push(`output-exists:${ref}`); }
  if (p.stdout) { if (!spec.stdout) reasons.push("stdout-not-allowed"); else if (existsSync(p.stdout)) reasons.push("stdout-exists"); }
  if (spec.id === "gen-db-key") {
    const v = parsed.positional[0];
    if (v && existsSync(join(ctx.repo, "android/desktop/pc-ab-device/uefi-keys/certs", `7735hs-db-${v}.pem`))) reasons.push("db-certificate-exists");
  }
  return { plan: { spec, args, env, parsed, cmd: prog.cmd, argv: [...prog.args, ...args], cwd: prog.cwd }, reasons };
}

function gatherScript(ctx: Ctx, p: Record<string, string>, want: "action" | "function"): Gathered {
  const { plan, reasons } = scriptPlan(ctx, p);
  if (!plan) return { build: p.build || "", reasons, bound: {}, live: {} };
  if (plan.spec.effect !== want) reasons.push(want === "action" ? "spec-is-a-function:use function script" : "spec-is-an-action:use validate --action script");
  const hashed: Record<string, string> = {};
  for (const [fileRef, shaRef] of plan.spec.hashes ?? []) {
    const f = refValue(fileRef, plan.parsed, plan.env), h = refValue(shaRef, plan.parsed, plan.env);
    if (f === undefined && h === undefined) continue;
    if (!f || !h || !RE.sha256.test(h)) { reasons.push(`hash-pair-incomplete:${fileRef}`); continue; }
    if (!existsSync(f) || statSync(f).isDirectory()) { reasons.push(`hash-input-missing:${fileRef}`); continue; }
    const actual = fileSha256(f);
    if (actual !== h) reasons.push(`sha256-mismatch:${fileRef}`);
    hashed[fileRef] = actual;
  }
  const inputs: Record<string, unknown> = {};
  for (const ref of plan.spec.inputs ?? []) {
    const v = refValue(ref, plan.parsed, plan.env);
    if (v && existsSync(v)) { const st = statSync(v); inputs[ref] = { size: st.size, mtimeMs: st.mtimeMs }; }
  }
  return {
    build: p.build || "", reasons,
    humanSteps: plan.spec.requiresOwner ? [{
      stepId: "approve-1password", instruction: `Approve the 1Password prompt that ${basename(plan.spec.script)} opens (${plan.spec.note}).`,
      precondition: "The agent started this run's VALIDATE_AND_EXECUTE with your approval reference.",
      completionSignal: { kind: "file-appears", match: refValue((plan.spec.outputs ?? [])[0] ?? "", plan.parsed, plan.env) ?? `${plan.spec.id} exit` },
    }] : [],
    bound: {
      spec: plan.spec.id, script: plan.spec.script, argv: plan.argv, env: plan.env, hashed, inputs, stdout: p.stdout || "",
      // A guarded program checks this binding itself (run-guard.mts) and exits 64 outside this run.
      ...(plan.spec.guarded ? { guard: guardBinding(plan.spec.script, [...(plan.spec.sub ?? []), ...plan.args], ctx.repo) } : {}),
      ...(plan.spec.runs ? { runs: Object.fromEntries(plan.spec.runs.map((f) => [f, existsSync(join(ctx.repo, f)) ? fileSha256(join(ctx.repo, f)) : "missing"])) } : {}),
    },
    live: {},
  };
}

function runScript(ctx: Ctx, p: Record<string, string>, g: Gathered, run?: RunRow): Executed & { stdout?: string } {
  const { plan } = scriptPlan(ctx, p);
  if (!plan) return { ok: false, summary: "script spec vanished", result: {} };
  const env = plan.spec.guarded && run ? { ...plan.env, ...guardEnv(run.validateReceiptDigest, ctx.audit.file) } : plan.env;
  const r = ctx.sys.run(plan.cmd, plan.argv, { cwd: plan.cwd, env, timeoutMs: 6 * 3_600_000 });
  if (p.stdout) writeFileSync(p.stdout, r.stdout, { flag: "wx" });
  const outputs: Record<string, string> = {};
  for (const ref of plan.spec.outputs ?? []) {
    const v = refValue(ref, plan.parsed, plan.env);
    if (v && existsSync(v) && statSync(v).isFile()) outputs[ref] = fileSha256(v);
  }
  const ok = r.status === 0;
  const redact = (t: string) => t.replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, "[redacted]");
  return {
    ok, stdout: p.stdout ? undefined : r.stdout, summary: ok ? `${plan.spec.id} ok` : `${plan.spec.id} exit ${r.status}: ${redact(r.stderr || r.stdout).trim().slice(-300)}`,
    result: { spec: plan.spec.id, exit: r.status, stdoutSha256: sha256(r.stdout), stdoutFile: p.stdout || undefined, outputs, stderrTail: redact(r.stderr).trim().slice(-300), bound: g.bound.spec },
    artifacts: Object.entries(outputs).map(([ref, h]) => ({ sha256: h, name: basename(refValue(ref, plan.parsed, plan.env)!), size: statSync(refValue(ref, plan.parsed, plan.env)!).size, kind: `script:${plan.spec.id}`, build: p.build || "" })),
  };
}

/** Function script: the same checks as the Action, then the read-only script runs once and its output is returned. */
export function scriptFunction(ctx: Ctx, p: Record<string, string>) {
  const g = gatherScript(ctx, p, "function");
  if (g.reasons.length) return { ok: false, reasons: g.reasons };
  const out = runScript(ctx, p, g);
  return { ok: out.ok, summary: out.summary, result: out.result, stdout: out.stdout };
}

// --------------------------------------------------------------------------------------------- functions

/** Function manifest-key-present: whether the release-2026-12 Keychain item exists (attributes only, never the value). */
export function manifestKeyPresent(sys: Sys): boolean {
  return sys.run("/usr/bin/security", ["find-generic-password", "-s", MANIFEST_KEY.service, "-a", MANIFEST_KEY.account]).status === 0;
}

/** Whether the owner stored the delegated service-account token (delegated-sign.py token_present; attributes only). */
export function delegatedTokenPresent(sys: Sys): boolean {
  return sys.run("/usr/bin/security", ["find-generic-password", "-s", "awai-release-signing", "-a", "op-service-account"]).status === 0;
}

/** Function manifest-verify: manifest.mts verify-ota against release-2026-12.pub. */
export function manifestVerify(sys: Sys, manifest: string, signature: string): { ok: boolean; detail: string; policy: Record<string, unknown> | null; rehearsal: boolean } {
  const r = sys.run(process.execPath, [join(REPO_ROOT, PATHS.manifest), "verify-ota", manifest, signature, join(REPO_ROOT, PATHS.releasePub)], { cwd: REPO_ROOT });
  // verify-ota exits 0 and prints the verified files, the manifest and the signature as JSON; it exits non-zero otherwise.
  let files: string[] = [];
  let policy: Record<string, unknown> | null = null;
  let rehearsal = false;
  try {
    const j = JSON.parse(r.stdout);
    if (j.signature && j.files) {
      files = Object.keys(j.files);
      policy = j.policy && typeof j.policy === "object" && !Array.isArray(j.policy) ? (j.policy as Record<string, unknown>) : null;
      rehearsal = j.rehearsal === true;
    }
  } catch { /* not verified */ }
  return { ok: r.status === 0 && files.length > 0, detail: r.status === 0 ? `verified: ${files.join(",")}` : r.stderr.trim().slice(0, 200), policy, rehearsal };
}

/** gh release create, upload or edit; always on PILOT.repo. */
export const ghRelease = (sys: Sys, verb: "create" | "upload" | "edit", tag: string, ...args: string[]) =>
  sys.run("gh", ["release", verb, tag, "--repo", PILOT.repo, ...args], { timeoutMs: 3_600_000 });
type Release = { exists: boolean; isPrerelease: boolean; assets: { name: string; size: number; digest?: string }[] };
function releaseView(sys: Sys, tag: string): Release {
  const r = sys.run("gh", ["release", "view", tag, "--repo", PILOT.repo, "--json", "isPrerelease,assets"]);
  if (r.status !== 0) return { exists: false, isPrerelease: false, assets: [] };
  const j = JSON.parse(r.stdout);
  return { exists: true, isPrerelease: Boolean(j.isPrerelease), assets: (j.assets ?? []).map((a: { name: string; size: number; digest?: string }) => ({ name: a.name, size: a.size, digest: a.digest || undefined })) };
}

/** Function release-asset-readback. */
export function releaseAssetReadback(sys: Sys, tag: string, name: string) {
  const v = releaseView(sys, tag);
  const a = v.assets.find((x) => x.name === name);
  return { tag, name, found: Boolean(a), size: a?.size ?? 0, digest: a?.digest, isPrerelease: v.isPrerelease };
}

/** The index keys whose entries differ between the working tree and HEAD. */
export function changedIndexKeys(sys: Sys, repo: string): string[] {
  const head = gitOut(sys, repo, "show", `HEAD:${PILOT.files[0]}`);
  const now = readFileSync(join(repo, PILOT.files[0]), "utf8");
  return diffKeys(head ? JSON.parse(head) : {}, JSON.parse(now));
}
function pilotKeysBetween(sys: Sys, repo: string, since: string, head: string): string[] {
  if (!since || !head) return [];
  const a = gitOut(sys, repo, "show", `${since}:${PILOT.files[0]}`), b = gitOut(sys, repo, "show", `${head}:${PILOT.files[0]}`);
  return b ? diffKeys(a ? JSON.parse(a) : {}, JSON.parse(b)) : [];
}
function customerKeysBetween(sys: Sys, repo: string, since: string, head: string): string[] {
  if (!since || !head) return [];
  const a = gitOut(sys, repo, "show", `${since}:${CUSTOMER.files[0]}`), b = gitOut(sys, repo, "show", `${head}:${CUSTOMER.files[0]}`);
  return b ? diffKeys(a ? JSON.parse(a) : {}, JSON.parse(b)) : [];
}
/**
 * Fail-closed validator for the customer OTA index: verifies JSON/JS parity and guarantees every offered build is
 * 8/8 ship in ship-os-7735hs.json (offerable), not UNSHIPPABLE, not rehearsal, and signed by release-2026-12.
 */
export function validateCustomerIndex(repo: string): { reasons: string[]; keys: string[]; offeredBuilds: string[]; sha256s: string[] } {
  const reasons: string[] = [];
  const auditPath = join(repo, CUSTOMER.files[0]);
  const jsPath = join(repo, CUSTOMER.files[1]);
  const profilePath = join(repo, CUSTOMER.shipProfile);
  const pubPath = join(repo, PATHS.releasePub);
  if (!existsSync(auditPath)) return { reasons: ["customer-index-json-missing"], keys: [], offeredBuilds: [], sha256s: [] };
  if (!existsSync(jsPath)) return { reasons: ["customer-index-js-missing"], keys: [], offeredBuilds: [], sha256s: [] };
  if (!existsSync(profilePath)) return { reasons: ["ship-profile-missing"], keys: [], offeredBuilds: [], sha256s: [] };
  if (!existsSync(pubPath)) return { reasons: ["release-public-key-missing"], keys: [], offeredBuilds: [], sha256s: [] };

  let idx: Record<string, unknown>;
  try {
    const parsed = JSON.parse(readFileSync(auditPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { reasons: ["customer-index-not-object"], keys: [], offeredBuilds: [], sha256s: [] };
    idx = parsed as Record<string, unknown>;
  } catch {
    return { reasons: ["customer-index-not-json"], keys: [], offeredBuilds: [], sha256s: [] };
  }
  try {
    const m = /export\s+const\s+CUSTOMER_INDEXES\s*=\s*(\{[\s\S]*\})\s*;\s*$/.exec(readFileSync(jsPath, "utf8"));
    if (!m) reasons.push("customer-index-js-export-missing");
    else if (!isDeepStrictEqual(JSON.parse(m[1]), idx)) reasons.push("customer-index-js-drift");
  } catch {
    reasons.push("customer-index-js-unparseable");
  }

  let shipByBuild: Map<string, ReturnType<typeof rank>[number]>;
  try {
    shipByBuild = new Map(rank(loadShipProfile(profilePath)).map((a) => [a.build, a]));
  } catch {
    return { reasons: [...reasons, "ship-profile-invalid"], keys: [], offeredBuilds: [], sha256s: [] };
  }

  const pubRaw = Buffer.from(readFileSync(pubPath, "utf8").trim(), "base64");
  if (pubRaw.length !== 32) return { reasons: [...reasons, "release-public-key-invalid"], keys: [], offeredBuilds: [], sha256s: [] };
  const pubKey = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pubRaw]),
    format: "der",
    type: "spki",
  });

  const keys = Object.keys(idx).sort();
  const offeredBuilds: string[] = [];
  const sha256s: string[] = [];
  for (const key of keys) {
    if (!isCustomerKey(key)) reasons.push(`customer-key-invalid:${key}`);
    const incr = key.split("/")[1] ?? "";
    if (incr && isRehearsalBuild(incr)) reasons.push(`customer-source-rehearsal:${key}`);
    const offers = idx[key];
    if (!Array.isArray(offers)) { reasons.push(`customer-offers-not-array:${key}`); continue; }
    for (const rawOffer of offers) {
      if (!rawOffer || typeof rawOffer !== "object" || Array.isArray(rawOffer)) { reasons.push(`customer-offer-not-object:${key}`); continue; }
      const offer = rawOffer as Record<string, unknown>;
      const build = String(offer.datetime ?? "");
      offeredBuilds.push(build);
      reasons.push(...unshippableReasons(build));
      if (isRehearsalBuild(build)) reasons.push(`rehearsal-build-never-published:${build}`);
      const assessment = shipByBuild.get(build);
      if (!offerable(assessment)) {
        reasons.push(`customer-build-not-ship:${build}:${assessment?.verdict ?? "missing"}`);
      }
      const files = Array.isArray(offer.files) ? offer.files : [];
      if (files.length !== 1 || !files[0] || typeof files[0] !== "object") {
        reasons.push(`customer-offer-files-invalid:${key}`);
        continue;
      }
      const f = files[0] as Record<string, unknown>;
      const filename = str(f.filename), digest = str(f.sha256), size = Number(f.size);
      if (!RE.sha256.test(digest) || filename !== `${digest}.zip` || !Number.isSafeInteger(size) || size <= 0 || size > ASSET_MAX_BYTES) {
        reasons.push(`customer-file-pin-invalid:${key}`);
      } else {
        sha256s.push(digest);
      }
      const u = pilotAssetUrl(str(f.url));
      const tagBuild = u ? PILOT.tag.exec(u.tag)?.[1] : undefined;
      if (!u || u.name !== filename || tagBuild !== build) reasons.push(`customer-asset-url-invalid:${key}`);
      if (typeof offer.awai_manifest !== "string" || typeof offer.awai_manifest_signature !== "string") {
        reasons.push(`customer-manifest-missing:${key}`);
        continue;
      }
      const manifestBytes = Buffer.from(offer.awai_manifest, "base64");
      const sigBytes = Buffer.from(offer.awai_manifest_signature, "base64");
      let sigOk = false;
      try { sigOk = edVerify(null, manifestBytes, pubKey, sigBytes); } catch { sigOk = false; }
      if (!sigOk) { reasons.push(`customer-manifest-signature-invalid:${key}`); continue; }
      let manifest: Record<string, unknown>;
      try { manifest = JSON.parse(manifestBytes.toString("utf8")) as Record<string, unknown>; } catch { reasons.push(`customer-manifest-not-json:${key}`); continue; }
      if (manifest.rehearsal !== undefined) reasons.push("manifest-marked-rehearsal");
      if (manifest.schema !== "awai.os.release-manifest.v1" || manifest.kind !== "pc-ab-ota" || manifest.target !== "pc-x86_64" || manifest.keyId !== MANIFEST_KEY.keyId) {
        reasons.push(`customer-manifest-metadata-invalid:${key}`);
      }
      const mFiles = manifest.files && typeof manifest.files === "object" && !Array.isArray(manifest.files)
        ? manifest.files as Record<string, { bytes?: unknown; sha256?: unknown }>
        : {};
      const mKeys = Object.keys(mFiles);
      if (mKeys.length !== 1 || mKeys[0] !== filename || mFiles[filename]?.bytes !== size || mFiles[filename]?.sha256 !== digest) {
        reasons.push(`customer-manifest-file-mismatch:${key}`);
      }
    }
  }
  return { reasons, keys, offeredBuilds: [...new Set(offeredBuilds)].sort(), sha256s: [...new Set(sha256s)].sort() };
}
/** Every 64-hex value under the given keys of an index file (the offered ZIP and target pins). */
export function indexSha256s(file: string, keys: string[]): string[] {
  if (!existsSync(file)) return [];
  const idx = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  return keys.flatMap((k) => JSON.stringify(idx[k] ?? null).match(/[0-9a-f]{64}/g) ?? []);
}
export function diffKeys(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !isDeepStrictEqual(a[k], b[k])).sort();
}

/** Function feed-readback: the live pilot index for device/incr (or device/iso) against the repository's index. */
export async function feedReadback(ctx: Ctx, device: string, incr: string) {
  const iso = incr === "iso";
  if (!(PILOT.devices as readonly string[]).includes(device) || !(iso || RE.build.test(incr))) throw new SignPublishError("NOT_PILOT", `${device}/${incr}`);
  const url = iso ? `${PILOT.feedBase}${device}/iso.json` : `${PILOT.feedBase}${device}/${incr}/builds.json`;
  const r = await ctx.sys.fetch(url);
  const idx = JSON.parse(readFileSync(join(ctx.repo, PILOT.files[0]), "utf8"));
  const expected = idx[iso ? `iso:${device}` : `${device}/${incr}`] ?? [];
  let live: unknown = null;
  try { live = JSON.parse(r.body); } catch { /* not JSON */ }
  return {
    url, status: r.status, cacheControl: r.headers["cache-control"] ?? "", bodySha256: sha256(r.body),
    matches: r.status === 200 && (r.headers["cache-control"] ?? "").includes("no-store") && JSON.stringify(live) === JSON.stringify(expected),
  };
}

/** Function customer-feed-readback: the live customer index for device/incr against customer-indexes.json. */
export async function customerFeedReadback(ctx: Ctx, device: string, incr: string) {
  const key = `${device}/${incr}`;
  if (!isCustomerKey(key)) throw new SignPublishError("NOT_CUSTOMER", key);
  const url = `${CUSTOMER.feedBase}${device}/${incr}/builds.json`;
  const r = await ctx.sys.fetch(url);
  const idx = JSON.parse(readFileSync(join(ctx.repo, CUSTOMER.files[0]), "utf8")) as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(idx, key)) throw new SignPublishError("NOT_CUSTOMER_KEY", key);
  const expected = idx[key];
  let live: unknown = null;
  try { live = JSON.parse(r.body); } catch { /* not JSON */ }
  return {
    url, status: r.status, cacheControl: r.headers["cache-control"] ?? "", contentTypeOptions: r.headers["x-content-type-options"] ?? "", bodySha256: sha256(r.body),
    matches: r.status === 200
      && (r.headers["cache-control"] ?? "").includes("no-store")
      && (r.headers["x-content-type-options"] ?? "").includes("nosniff")
      && JSON.stringify(live) === JSON.stringify(expected),
  };
}

// --------------------------------------------------------------------------------------------- validate / execute

export function receiptDigest(action: string, runId: string, params: Record<string, string>, bound: Record<string, unknown>, humanSteps: HumanStep[] = []): string {
  return sha256({ policy: SIGN_PUBLISH_POLICY, action, runId, params, bound, humanSteps });
}

function normalize(action: ActionName, raw: Record<string, string>): Record<string, string> {
  const p: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) p[k] = str(v);
  if (action === "script" && p.args) p.args = JSON.stringify(resolveArgPaths(JSON.parse(p.args)));
  for (const k of ["signer", "publicKey", "state", "cert", "digest", "artifact", "reference", "out", "asset", "policy", "manifest", "manifestSignature", "otaCertificate", "targetFiles", "sourceTargetFiles", "notesFile", "osslsigncode", "input", "toolsDir", "dir", "checker", "stdout", "binary"]) {
    if (p[k] && !(k === "checker" && !p[k].includes("/"))) p[k] = abs(p[k]);
  }
  if (action === "delegated-sign" || action === "sign-build") p.state = p.state || DEFAULT_LEDGER_STATE;
  return p;
}

/** Relative paths among script arguments become absolute (the script may run in another directory). */
export function resolveArgPaths(args: string[], cwd = process.cwd()): string[] {
  return args.map((a) => {
    if (a.startsWith("-") && !a.includes("=")) return a;
    const [pre, v] = a.startsWith("--") ? [a.slice(0, a.indexOf("=") + 1), a.slice(a.indexOf("=") + 1)] : ["", a];
    if (!v || v.startsWith("/") || /\s/.test(v) || /^[a-z]+:\/\//i.test(v)) return a;
    const r = resolve(cwd, v);
    return existsSync(r) || (v.includes("/") && existsSync(dirname(r))) ? pre + r : a;
  });
}

export type Validation = { runId: string; action: ActionName; decision: RunRow["decision"]; reasons: string[]; receipt: string; requiresOwner: boolean; humanSteps: HumanStep[]; policyVersion: string; facts: Record<string, unknown> };

/** VALIDATE_ONLY: records the run (validated or refused) and returns its receipt. */
export async function validate(ctx: Ctx, action: string, rawParams: Record<string, string>, opts: { runId?: string; issueKey?: string } = {}): Promise<Validation> {
  const now = ctx.sys.now();
  if (!(SIGN_PUBLISH_ACTIONS as readonly string[]).includes(action)) throw new SignPublishError("UNKNOWN_ACTION", action);
  const a = action as ActionName, spec = SPECS[a];
  const params = normalize(a, { ...rawParams, ...(opts.issueKey ? { issue: opts.issueKey } : {}) });
  const runId = opts.runId ?? `${a}.${params.build || "x"}.${now.replace(/[^0-9]/g, "").slice(0, 14)}.${randomBytes(3).toString("hex")}`;
  if (!RE.id.test(runId)) throw new SignPublishError("INVALID_ARGUMENT", "--run-id");
  if (ctx.audit.run(runId)) throw new SignPublishError("RUN_EXISTS", runId);
  const missing = need(params, spec.required);
  const issue = params.issue;
  if (issue && !RE.issue.test(issue)) missing.push("issue-key");
  let g: Gathered;
  if (missing.length) g = { build: params.build || "", reasons: [], bound: {}, live: {} };
  else g = await spec.gather(ctx, params);
  const reasons = [...missing, ...g.reasons];
  const humanSteps = g.humanSteps ?? [];
  const receipt = receiptDigest(a, runId, params, g.bound, humanSteps);
  const decision = reasons.length ? "fail-closed-block" : "allow-validate-only";
  const owner = spec.ownerFor ? spec.ownerFor(params) : spec.requiresOwner;
  const row: RunRow = {
    runId, actionName: a, build: g.build, mode: "VALIDATE_ONLY", decision, reasons, params, facts: { ...g.bound, live: g.live }, validateReceiptDigest: receipt,
    parentRunId: params.parentRunId || undefined, state: decision === "fail-closed-block" ? "refused" : "validated", policyVersion: SIGN_PUBLISH_POLICY.version,
    issueKey: issue || undefined, requiresOwner: owner, humanSteps, at: now, updatedAt: now,
  };
  ctx.audit.append("record-sign-publish-run", row as unknown as Record<string, unknown>);
  return { runId, action: a, decision, reasons, receipt, requiresOwner: owner, humanSteps, policyVersion: SIGN_PUBLISH_POLICY.version, facts: row.facts };
}

/** VALIDATE_AND_EXECUTE: re-gathers the facts, requires the same receipt within 30 minutes, then runs the Action once. */
export async function execute(ctx: Ctx, runId: string, receipt: string, approvalRef?: string) {
  const now = ctx.sys.now();
  const run = ctx.audit.run(runId);
  if (!run) throw new SignPublishError("NOT_FOUND", runId);
  if (run.state !== "validated" || run.mode !== "VALIDATE_ONLY") throw new SignPublishError("NOT_VALIDATED", `${runId} is ${run.state}`);
  if (!RE.sha256.test(receipt)) throw new SignPublishError("INVALID_ARGUMENT", "--receipt");
  const spec = SPECS[run.actionName];
  const complete = (fields: Partial<RunRow>) => ctx.audit.append("complete-sign-publish-run", { runId, updatedAt: ctx.sys.now(), ...fields });
  const reasons: string[] = [];
  if (Date.parse(now) - Date.parse(run.at) > MAX_RECEIPT_AGE_MS) reasons.push("receipt-older-than-30-minutes");
  if (run.requiresOwner && !(approvalRef && RE.text.test(approvalRef))) reasons.push("owner-approval-ref-required");
  if (approvalRef && !RE.text.test(approvalRef)) reasons.push("approval-ref");
  const g = await spec.gather(ctx, run.params);
  reasons.push(...g.reasons);
  const digest = receiptDigest(run.actionName, runId, run.params, g.bound, g.humanSteps ?? []);
  if (receipt !== run.validateReceiptDigest || digest !== receipt) reasons.push("validate-receipt-missing-or-stale");
  if (reasons.length) {
    complete({ mode: "VALIDATE_AND_EXECUTE", decision: "fail-closed-block", reasons, state: "refused" });
    throw new SignPublishError("ACTION_REFUSED", reasons.join(", "));
  }
  complete({ mode: "VALIDATE_AND_EXECUTE", decision: "allow-execute", state: "executing", approvalRef });
  let out: Executed;
  try { out = await spec.execute(ctx, run.params, g, run); } catch (e) { out = { ok: false, summary: (e as Error).message.slice(0, 300), result: { error: (e as Error).message.slice(0, 300) } }; }
  for (const a of out.artifacts ?? []) ctx.audit.append("record-signed-artifact", { ...a, producedByRunId: runId, pilotOnly: true, at: ctx.sys.now() });
  complete({ state: out.ok ? "done" : "failed", resultSummary: out.summary.slice(0, 1000), result: out.result, evidenceSha256: sha256(out.result ?? {}) });
  return { runId, state: out.ok ? "done" : "failed", summary: out.summary, result: out.result };
}

// ------------------------------------------------------------------------------------------------- CLI

export function parseFlags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const dd = argv.indexOf("--");
  if (dd >= 0) { out.args = JSON.stringify(argv.slice(dd + 1)); argv = argv.slice(0, dd); }
  const env: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--env" && argv[i + 1]?.includes("=")) { const kv = argv[++i]; env[kv.slice(0, kv.indexOf("="))] = kv.slice(kv.indexOf("=") + 1); continue; }
    if (!a.startsWith("--")) continue;
    const k = a.slice(2).replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
    const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    out[k] = v;
  }
  if (Object.keys(env).length) out.env = JSON.stringify(env);
  return out;
}

export async function main(argv: string[], sys: Sys = realSys) {
  const [cmd, ...rest] = argv;
  const f = parseFlags(rest);
  const audit = new Audit(f.audit || defaultAuditDir());
  const fleetHistory = process.env.AWAI_FLEET_HISTORY;
  const ctx: Ctx = { sys, audit, repo: f.repo ? resolve(f.repo) : REPO_ROOT,
    ...(fleetHistory && /^\/.+/.test(fleetHistory) ? { bootObservations: fleetBootObservations(fleetHistory) } : {}) };
  const { audit: _a, repo: _r, action, runId, issue, run, receipt, approval, ...params } = f;
  const print = (v: unknown) => console.log(JSON.stringify(v, null, 2));
  switch (cmd) {
    case "validate": {
      if (!action) throw new SignPublishError("USAGE", "validate --action NAME");
      const v = await validate(ctx, action, params, { runId, issueKey: issue });
      print(v);
      process.exitCode = v.decision === "fail-closed-block" ? 1 : 0;
      return v;
    }
    case "execute": {
      if (!run || !receipt) throw new SignPublishError("USAGE", "execute --run RUN_ID --receipt DIGEST [--approval REF]");
      const r = await execute(ctx, run, receipt, approval);
      print(r);
      process.exitCode = r.state === "done" ? 0 : 1;
      return r;
    }
    case "function": {
      const name = rest[0];
      const now = sys.now();
      const r = name === "factory-key-status" ? factoryKeyStatus(ctx)
        : name === "ledger-status" ? { ...(({ ledger: _l, ...s }) => s)(ledgerStatus(params.state ? abs(params.state) : DEFAULT_LEDGER_STATE, now)), tokenInKeychain: delegatedTokenPresent(sys) }
        : name === "manifest-verify" ? manifestVerify(sys, abs(params.manifest), abs(params.signature || `${params.manifest}.sig`))
        : name === "release-asset-readback" ? releaseAssetReadback(sys, params.tag, params.name)
        : name === "feed-readback" ? await feedReadback(ctx, params.device, params.incr)
        : name === "customer-feed-readback" ? await customerFeedReadback(ctx, params.device, params.incr)
        : name === "manifest-key-present" ? { keyId: MANIFEST_KEY.keyId, present: manifestKeyPresent(sys) }
        : name === "common-release-agreement" ? commonReleaseAgreement(ctx)
        : name === "script" ? scriptFunction(ctx, normalize("script", params))
        : undefined;
      if (r === undefined) throw new SignPublishError("USAGE", `function ${SIGN_PUBLISH_FUNCTIONS.join(" | ")}`);
      if (name === "script") {
        const o = r as { ok: boolean; stdout?: string };
        if (o.stdout) process.stdout.write(o.stdout);
        console.error(JSON.stringify({ ...o, stdout: undefined }));
        process.exitCode = o.ok ? 0 : 1;
        return r;
      }
      print(r);
      return r;
    }
    case "show": {
      const r = audit.run(run ?? "");
      if (!r) throw new SignPublishError("NOT_FOUND", String(run));
      print(r);
      return r;
    }
    default:
      console.error("usage: sign-publish.mts validate --action NAME ... | execute --run ID --receipt DIGEST [--approval REF] | function NAME ... | show --run ID");
      process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((e) => { console.error((e as Error).message); process.exitCode = 1; });
}
