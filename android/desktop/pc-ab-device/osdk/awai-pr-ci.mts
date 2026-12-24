#!/usr/bin/env node
// Awai VM PR CI Execution Plane (AWAI-4352 / codex:awai-ci-execution-plane).
//
// Runs owned-org PR head checks (osdk-check) on the owned Awai network execution plane
// (bare-metal KVM `gad`, rootless-equivalent docker sandbox `--network=none`) instead of
// GitHub-hosted Actions runners, and records the result on the PR head as a GitHub commit
// status (`awai-vm/osdk-check`) bound to a deterministic OSDK receipt digest.
//
// 21mbp is a thin client: GitHub auth (`gh`) never leaves 21mbp (ADR-0093). The PR head is
// streamed to gad `/dev/shm` as a tarball over SSH stdin (zero Mac-local worktrees), executed
// offline against the shared gad OSDK toolchain, then destroyed.
//
// Commands (VALIDATE_ONLY by default; `--execute` => VALIDATE_AND_EXECUTE):
//   node awai-pr-ci.mts plan   --pr <org/repo#N>
//   node awai-pr-ci.mts run    --pr <org/repo#N> [--execute] [--publish]
//   node awai-pr-ci.mts strip-workflow --pr <org/repo#N> [--execute]
//   node awai-pr-ci.mts merge  --pr <org/repo#N> [--execute]
//   node awai-pr-ci.mts cycle  --pr <org/repo#N> [--execute] [--merge]   (strip -> run -> publish -> merge gate)
//   node awai-pr-ci.mts batch  --prs-file <file.json> [--execute] [--merge]
//   node awai-pr-ci.mts migrate-main  --repo <org/repo> [--execute] [--merge]
//   node awai-pr-ci.mts migrate-batch --repos-file <{repos:[]}> [--execute] [--merge] [--min-rate 600]
//                       [--ledger <file.jsonl>] [--skip-ledger <file.jsonl>]... [--passes 1] [--admit-retries 30]
//   node awai-pr-ci.mts migrate-detach --repos-file <file> --ledger <file.jsonl> [same flags]
//     (migrate-batch in its own session; NOT enough under Orca: the relay kills the worker's whole process tree)
//   node awai-pr-ci.mts migrate-launchd --label <lane> --repos-file <file> --ledger <file.jsonl> [same flags]
//     (migrate-batch as a launchd user agent, KeepAlive off: launchd is its parent, so no worker teardown reaches it;
//      resumes from --ledger; remove with launchctl bootout gui/<uid>/network.awai.ci-migrate.<lane>)
//   node awai-pr-ci.mts list-bot-prs [--org cloud-itonami]
//
// Zero .sh / .mjs. Never touches port 8788, *.gftd.*, mithril-lang, or non-owned orgs.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  evaluateCiExecutionPlane,
  classifyCheckRunFailure,
  type CiExecutionPlaneDecision,
} from "./pipeline-functions.mts";
import { abiOf, evaluateRunnerDevice, loadOwnerGates, type DeviceInventory, type OwnerGateResult, type OwnerGates } from "./owner-gates-runtime.mts";

export const AWAI_PR_CI_SCHEMA = "awai-pr-ci-receipt.v1" as const;
export const AWAI_PR_CI_STATUS_CONTEXT = "awai-vm/osdk-check" as const;
export const OWNED_ORGS: ReadonlySet<string> = new Set([
  "cloud-itonami",
  "network-awai",
  "kotoba-lang",
  "com-junkawasaki",
]);
export const EXCLUDED_REPOS: ReadonlySet<string> = new Set(["kotoba-lang/hikari-baito-ludo"]);
export const BOT_BRANCH = "bot/ontologic-osdk" as const;
export const BOT_WORKFLOW_PATH = ".github/workflows/osdk-ci.yml" as const;
/** Default-branch migration branch: removes the generator workflow from already-merged repos. */
export const MIGRATE_BRANCH = "bot/awai-ci-plane" as const;
export const AWAI_BOT_BRANCHES: ReadonlySet<string> = new Set([BOT_BRANCH, MIGRATE_BRANCH]);
export const MIGRATION_LEDGER = "/home/gad/.local/state/itonami-vm/awai-ci-migration-ledger.jsonl" as const;

export const GAD_HOST = {
  hostId: "host:gad",
  ssh: "gad@100.82.98.110",
  executionPlane: "gad-baremetal-kvm",
  ciRoot: "/dev/shm/awai-pr-ci",
  toolchainNodeModules: "/dev/shm/itonami-ontologic-bot/toolchain/node_modules",
  nodeDir: "/opt/itonami-node-v22.23.3",
  image: "awai-local-noble:9a04f13b",
  /** Unprivileged gad uid:gid; the sandbox never runs as root. */
  user: "1000:1000",
  ledger: "/home/gad/.local/state/itonami-vm/awai-pr-ci-ledger.jsonl",
  ontologicLedger: "/home/gad/.local/state/itonami-vm/ontologic-fleet-ledger.jsonl",
  /** Inventory (棚卸し) record of gad itself; on gad only, never committed (it holds the serial hash). */
  inventory: "/home/gad/.local/state/itonami-vm/device-inventory.json",
  /** The Lab LAN prefix (fleet-ops FLEET_SUBNETS 10.10.10.0/24). */
  labLanPrefix: "10.10.10.",
} as const;

export const SANDBOX_LIMITS = {
  memoryMb: 1536,
  cpus: 2,
  pidsLimit: 256,
  maxConcurrentRuns: 2,
  /** ADR-0011 Splash/TOC floor: reclaimable RAM after allocation. */
  minReclaimableGiBAfterAlloc: 1.0,
  /** Murakumo Qwen4 headroom reserved on gad (never consumed by CI). */
  murakumoReserveGiB: 8.0,
  minShmFreeGiB: 8.0,
  minRootFreeGiB: 30.0,
} as const;

const SECRET_RE =
  /(?:\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b|\bsk-[A-Za-z0-9_-]{16,}\b|\blin_api_[A-Za-z0-9_]{16,}\b|\bAKIA[0-9A-Z]{16}\b|-----BEGIN (?:RSA |EC |ED25519 |OPENSSH )?PRIVATE KEY-----)/g;

// ---------------------------------------------------------------------------
// Pure, deterministic helpers (unit tested)
// ---------------------------------------------------------------------------

export interface PrRef {
  org: string;
  repo: string;
  slug: string;
  number: number;
}

export function parsePrRef(raw: string): PrRef {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(raw.trim());
  if (!m) throw new Error(`Invalid PR ref '${raw}' (expected org/repo#N)`);
  return { org: m[1]!, repo: m[2]!, slug: `${m[1]}/${m[2]}`, number: Number(m[3]) };
}

export function evaluateRepoScope(ref: PrRef): { ok: boolean; reason: string } {
  if (!OWNED_ORGS.has(ref.org)) return { ok: false, reason: `non-owned org '${ref.org}' (fail-closed)` };
  if (EXCLUDED_REPOS.has(ref.slug)) return { ok: false, reason: `excluded repo '${ref.slug}'` };
  if (/mithril/i.test(ref.slug) || /gftd/i.test(ref.slug)) return { ok: false, reason: "mithril/gftd excluded" };
  return { ok: true, reason: "owned-org" };
}

export interface GadProbe {
  reachable: boolean;
  memAvailableGiB: number;
  shmFreeGiB: number;
  rootFreeGiB: number;
  activeCiRuns: number;
  dockerOk: boolean;
  toolchainOk: boolean;
  murakumoHealthy: boolean;
  /** Content id of GAD_HOST.image on gad (`sha256:<hex>`), "" when absent. */
  imageId: string;
  /** sha256 of gad's /etc/machine-id, computed on gad (the raw id never leaves it). */
  serialSha256: string;
  /** `uname -m` on gad. */
  machine: string;
  /** gad has an address inside FLEET_SUBNETS (the Lab LAN). */
  onLabLan: boolean;
  /** gad's inventory record (GAD_HOST.inventory), null when absent or unreadable. */
  inventory: DeviceInventory | null;
}

export interface AdmissionGate {
  id: string;
  passed: boolean;
  detail: string;
}

export interface AdmissionResult {
  admitted: boolean;
  gates: AdmissionGate[];
  digest: string;
}

/** Stop conditions of every run: resource caps and per-gate timeouts are set, and teardown always runs. */
export const STOP_CONDITIONS_DEFINED: boolean =
  SANDBOX_LIMITS.memoryMb > 0 && SANDBOX_LIMITS.cpus > 0 && SANDBOX_LIMITS.pidsLimit > 0 && SANDBOX_LIMITS.maxConcurrentRuns > 0;

/**
 * Owner-gates evaluators (west-manifest owner-gates-policy.mts), loaded and pin-checked before main runs.
 * null when the checkout is missing or differs from the pin: every run then stays VALIDATE_ONLY.
 */
let ownerGates: OwnerGates | null = null;
let ownerGatesError = "owner-gates evaluators not loaded";

export async function initOwnerGates(load: () => Promise<OwnerGates> = () => loadOwnerGates()): Promise<boolean> {
  try {
    ownerGates = await load();
    return true;
  } catch (e) {
    ownerGates = null;
    ownerGatesError = e instanceof Error ? e.message : String(e);
    return false;
  }
}

/** The standing owned-device approval (owner decision 2026-12-16) for running on gad, as decided by the evaluator. */
export function gadDeviceDecision(probe: GadProbe, og: OwnerGates | null = ownerGates, now: Date = new Date()): OwnerGateResult | { decision: "fail-closed-block"; requiresOwner: false; reasons: string[]; digest: null } {
  if (!og) return { decision: "fail-closed-block", requiresOwner: false, reasons: [ownerGatesError], digest: null };
  return evaluateRunnerDevice(og, {
    operation: "runtime-verification",
    deviceRegistryId: "gad",
    imageTag: GAD_HOST.image,
    imageId: probe.imageId,
    toolchainOk: probe.reachable && probe.dockerOk && probe.toolchainOk,
    stopConditionsDefined: STOP_CONDITIONS_DEFINED,
    onLabLan: probe.onLabLan,
    inventory: probe.inventory,
    observed: { serialSha256: probe.serialSha256, abi: abiOf(probe.machine) },
    observedAt: now.toISOString(),
  }, now);
}

export type DeviceDecision = ReturnType<typeof gadDeviceDecision>;

/**
 * 7-gate execution admission (scope, host, memory/Murakumo headroom, storage, concurrency, egress/secrets,
 * owned-device verification by the owner-gates evaluator).
 */
export function evaluateAdmission(ref: PrRef, probe: GadProbe, hostId: string = GAD_HOST.hostId, device: DeviceDecision | null = null): AdmissionResult {
  const scope = evaluateRepoScope(ref);
  const needGiB =
    SANDBOX_LIMITS.memoryMb / 1024 + SANDBOX_LIMITS.minReclaimableGiBAfterAlloc + SANDBOX_LIMITS.murakumoReserveGiB;
  const gates: AdmissionGate[] = [
    { id: "g1-owned-scope", passed: scope.ok, detail: scope.reason },
    {
      id: "g2-host-allowlist",
      passed: hostId === GAD_HOST.hostId && probe.reachable && probe.dockerOk && probe.toolchainOk,
      detail: `${hostId} reachable=${probe.reachable} docker=${probe.dockerOk} toolchain=${probe.toolchainOk} (never host:21mbp / github-hosted)`,
    },
    {
      id: "g3-memory-murakumo-headroom",
      passed: probe.memAvailableGiB >= needGiB,
      detail: `available=${probe.memAvailableGiB.toFixed(1)}GiB need>=${needGiB.toFixed(1)}GiB (sandbox+floor+Murakumo reserve)`,
    },
    {
      id: "g4-storage",
      passed: probe.shmFreeGiB >= SANDBOX_LIMITS.minShmFreeGiB && probe.rootFreeGiB >= SANDBOX_LIMITS.minRootFreeGiB,
      detail: `shm=${probe.shmFreeGiB.toFixed(1)}GiB root=${probe.rootFreeGiB.toFixed(1)}GiB`,
    },
    {
      id: "g5-concurrency",
      passed: probe.activeCiRuns < SANDBOX_LIMITS.maxConcurrentRuns,
      detail: `active=${probe.activeCiRuns} max=${SANDBOX_LIMITS.maxConcurrentRuns}`,
    },
    {
      id: "g6-egress-off-zero-secrets",
      passed: true,
      detail: "docker --network=none, zero env secrets, hostMountsCount(mac)=0, macosWorktreesCreated=0",
    },
    {
      id: "g7-owned-device-verification",
      passed: device?.decision === "agent-autonomous-execute",
      detail: device
        ? `owner-gates ${device.decision}${device.digest ? ` ${device.digest.slice(0, 16)}` : ""}${device.reasons.length && device.decision !== "agent-autonomous-execute" ? `: ${device.reasons.join("; ")}` : ""}`
        : "owner-gates device decision missing",
    },
  ];
  const admitted = gates.every((g) => g.passed);
  return { admitted, gates, digest: sha256(stableStringify({ ref: ref.slug, n: ref.number, hostId, gates })) };
}

export const OSDK_CHECK_GATES: ReadonlyArray<{ id: string; argv: string[] }> = [
  {
    id: "build-sdk",
    argv: [
      "node_modules/.bin/tsc",
      "--module", "NodeNext", "--moduleResolution", "NodeNext", "--target", "ES2022", "--strict",
      "--skipLibCheck", "--declaration", "--outDir", "sdk/dist", "sdk/index.ts",
    ],
  },
  { id: "verify-sdk", argv: ["/opt/node/bin/node", "--experimental-strip-types", "--no-warnings", "generate-sdk.mts", "--check"] },
  { id: "typecheck", argv: ["node_modules/.bin/tsc", "--noEmit", "-p", "tsconfig.json"] },
  { id: "test", argv: ["/opt/node/bin/node", "--experimental-strip-types", "--no-warnings", "--test", "osdk.test.mts"] },
  { id: "validate", argv: ["/opt/node/bin/node", "--experimental-strip-types", "--no-warnings", "cli.mts", "validate"] },
];

export function buildSandboxRunArgs(containerName: string, workDir: string): string[] {
  return [
    "run", "--detach", "--init",
    "--name", containerName,
    "--user", GAD_HOST.user,
    "--label", "awai.pr-ci=1",
    "--label", "awai.network_policy=egress-off",
    "--network", "none",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--memory", `${SANDBOX_LIMITS.memoryMb}m`,
    "--cpus", String(SANDBOX_LIMITS.cpus),
    "--pids-limit", String(SANDBOX_LIMITS.pidsLimit),
    "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,size=256m",
    "--env", "HOME=/tmp",
    "--env", "PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin",
    "--volume", `${workDir}:/w:rw`,
    "--volume", `${GAD_HOST.toolchainNodeModules}:/w/osdk/node_modules:ro`,
    "--volume", `${GAD_HOST.nodeDir}:/opt/node:ro`,
    "--workdir", "/w/osdk",
    GAD_HOST.image,
    "sleep", "1800",
  ];
}

export interface GateResult {
  id: string;
  passed: boolean;
  exitCode: number;
  durationMs: number;
  tail: string;
}

export function redact(text: string): string {
  return text.replace(SECRET_RE, "[REDACTED]");
}

export interface PrCiReceipt {
  schema: typeof AWAI_PR_CI_SCHEMA;
  runId: string;
  repo: string;
  prNumber: number;
  headSha: string;
  context: typeof AWAI_PR_CI_STATUS_CONTEXT;
  state: "success" | "failure" | "error";
  executionPlane: string;
  hostId: string;
  planeDecision: CiExecutionPlaneDecision["decision"];
  admissionDigest: string;
  gates: Array<Omit<GateResult, "tail">>;
  gatesPassed: number;
  gatesTotal: number;
  durationMs: number;
  networkPolicy: "egress-off";
  macosWorktreesCreated: 0;
  recordedAt: string;
  receiptDigest: string;
}

export function buildReceipt(input: Omit<PrCiReceipt, "schema" | "receiptDigest" | "context" | "gatesPassed" | "gatesTotal" | "state" | "planeDecision" | "networkPolicy" | "macosWorktreesCreated"> & { gates: GateResult[]; error?: string }): PrCiReceipt {
  const plane = evaluateCiExecutionPlane({ executionPlane: input.executionPlane, phase: "ci", repo: input.repo });
  const gatesPassed = input.gates.filter((g) => g.passed).length;
  const state: PrCiReceipt["state"] =
    plane.decision !== "canonical" || input.error ? "error" : gatesPassed === input.gates.length && input.gates.length > 0 ? "success" : "failure";
  const base = {
    schema: AWAI_PR_CI_SCHEMA,
    runId: input.runId,
    repo: input.repo,
    prNumber: input.prNumber,
    headSha: input.headSha,
    context: AWAI_PR_CI_STATUS_CONTEXT,
    state,
    executionPlane: input.executionPlane,
    hostId: input.hostId,
    planeDecision: plane.decision,
    admissionDigest: input.admissionDigest,
    gates: input.gates.map(({ tail: _t, ...g }) => g),
    gatesPassed,
    gatesTotal: input.gates.length,
    durationMs: input.durationMs,
    networkPolicy: "egress-off" as const,
    macosWorktreesCreated: 0 as const,
    recordedAt: input.recordedAt,
  };
  return { ...base, receiptDigest: sha256(stableStringify(base)) };
}

export function buildStatusPayload(receipt: PrCiReceipt): { state: string; context: string; description: string } {
  const head = `${receipt.gatesPassed}/${receipt.gatesTotal} gates`;
  const description = `${receipt.state === "success" ? "PASS" : receipt.state.toUpperCase()} ${head} on ${receipt.hostId} egress-off; receipt ${receipt.receiptDigest.slice(0, 16)}`;
  return { state: receipt.state, context: receipt.context, description: description.slice(0, 140) };
}

export interface CheckRunView {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  annotationsText: string;
}

export interface CommitStatusView {
  context: string;
  state: string;
  description: string | null;
}

export interface MergeEligibility {
  eligible: boolean;
  reasons: string[];
}

/**
 * Merge gate (fail-closed): requires a successful Awai VM receipt status on the current head.
 * GitHub-hosted check-runs are non-canonical: a failure is tolerated ONLY when classified as
 * `github-billing-not-started` (job never started); any other failure/pending blocks.
 */
export function evaluateMergeEligibility(input: {
  mergeable: boolean | null;
  mergeableState?: string;
  statuses: CommitStatusView[];
  checkRuns: CheckRunView[];
}): MergeEligibility {
  const reasons: string[] = [];
  const awai = input.statuses.find((s) => s.context === AWAI_PR_CI_STATUS_CONTEXT);
  if (!awai) reasons.push("missing awai-vm/osdk-check status");
  else if (awai.state !== "success") reasons.push(`awai-vm/osdk-check=${awai.state}`);
  else if (!/receipt [0-9a-f]{16}/.test(awai.description ?? "")) reasons.push("awai status lacks receipt digest");
  for (const s of input.statuses) {
    if (s.context !== AWAI_PR_CI_STATUS_CONTEXT && s.state !== "success") reasons.push(`status ${s.context}=${s.state}`);
  }
  for (const c of input.checkRuns) {
    if (c.status !== "completed") {
      reasons.push(`check-run ${c.name} pending`);
      continue;
    }
    if (c.conclusion === "success" || c.conclusion === "skipped" || c.conclusion === "neutral") continue;
    if (classifyCheckRunFailure(c.annotationsText) === "github-billing-not-started") continue;
    reasons.push(`check-run ${c.name}=${c.conclusion}`);
  }
  if (input.mergeable !== true) reasons.push(`mergeable=${input.mergeable}`);
  if (input.mergeableState === "dirty") reasons.push("merge conflict");
  return { eligible: reasons.length === 0, reasons };
}

export function isGeneratorWorkflow(content: string): boolean {
  return content.includes("name: OSDK & OaC Verification") && /runs-on:\s*ubuntu-latest/.test(content) && content.includes("pnpm --dir osdk run check");
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(",")}}`;
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

// ---------------------------------------------------------------------------
// Side-effecting runtime (21mbp thin client -> gad)
// ---------------------------------------------------------------------------

export function sh(cmd: string, args: string[], opts: { input?: Buffer | string; timeoutMs?: number } = {}) {
  const r = spawnSync(cmd, args, {
    input: opts.input,
    timeout: opts.timeoutMs ?? 120_000,
    maxBuffer: 512 * 1024 * 1024,
  });
  return {
    status: r.status ?? -1,
    stdout: r.stdout ?? Buffer.alloc(0),
    stderr: (r.stderr ?? Buffer.alloc(0)).toString("utf8"),
  };
}

/**
 * One connection to gad for all calls of this process: a new one takes 1.7 to 2.2 s on the busy Mac, a call over an open one
 * 0.4 s (2026-12-25), and a CI job makes one call per step. The socket has the process id in its name, so runs do not share
 * it, and it closes a minute after the last call. Without the folder each call connects by itself, as before.
 */
export function sharedConnection(dir = `/tmp/awai-ci-ssh-${process.getuid?.() ?? 0}`): string[] {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0) return [];
  } catch {
    return [];
  }
  return ["-o", "ControlMaster=auto", "-o", `ControlPath=${dir}/${process.pid}`, "-o", "ControlPersist=60", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=8"];
}

export function gad(script: string, input?: Buffer, timeoutMs = 120_000) {
  return sh("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ...sharedConnection(), GAD_HOST.ssh, script], { input, timeoutMs });
}

export function gh<T>(args: string[]): T {
  const r = sh("gh", ["api", ...args], { timeoutMs: 60_000 });
  if (r.status !== 0) throw new Error(`gh api ${args.join(" ")} failed: ${r.stderr.trim()}`);
  const text = r.stdout.toString("utf8");
  return (text.trim() ? JSON.parse(text) : {}) as T;
}

export function q(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function parseInventory(b64: string | undefined): DeviceInventory | null {
  if (!b64) return null;
  try {
    const v = JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as DeviceInventory;
    return typeof v === "object" && v !== null && typeof v.inventoryId === "string" ? v : null;
  } catch {
    return null;
  }
}

/** The inventory record of gad as observed now (written once by `inventory-gad --execute`). */
export function inventoryFromProbe(probe: GadProbe, now: Date = new Date()): DeviceInventory {
  return {
    inventoryId: "gad",
    accessChannel: "lab-lan",
    serialSha256: probe.serialSha256,
    abi: abiOf(probe.machine),
    imageSha256: probe.imageId.startsWith("sha256:") ? probe.imageId.slice("sha256:".length) : "",
    inventoriedAt: now.toISOString(),
  };
}

export function probeGad(): GadProbe {
  const script = [
    "awk '/MemAvailable/{printf \"mem=%.2f\\n\", $2/1048576}' /proc/meminfo",
    "df -k /dev/shm | awk 'NR==2{printf \"shm=%.2f\\n\", $4/1048576}'",
    "df -k / | awk 'NR==2{printf \"root=%.2f\\n\", $4/1048576}'",
    "echo active=$(docker ps -q --filter label=awai.pr-ci=1 2>/dev/null | wc -l)",
    `docker image inspect ${q(GAD_HOST.image)} >/dev/null 2>&1 && echo docker=1 || echo docker=0`,
    `echo image=$(docker image inspect --format '{{.Id}}' ${q(GAD_HOST.image)} 2>/dev/null)`,
    "echo serial=$(sha256sum /etc/machine-id 2>/dev/null | cut -d' ' -f1)",
    "echo machine=$(uname -m)",
    `ip -4 -o addr show 2>/dev/null | grep -q ${q(` ${GAD_HOST.labLanPrefix}`)} && echo lablan=1 || echo lablan=0`,
    `echo inventory=$(base64 -w0 ${q(GAD_HOST.inventory)} 2>/dev/null)`,
    `test -x ${q(GAD_HOST.toolchainNodeModules)}/.bin/tsc && test -x ${q(GAD_HOST.nodeDir)}/bin/node && echo toolchain=1 || echo toolchain=0`,
    "curl -s -m 2 http://127.0.0.1:18236/health | grep -q '\"ok\":true' && echo murakumo=1 || echo murakumo=0",
  ].join("; ");
  const r = gad(script, undefined, 30_000);
  const kv = Object.fromEntries(
    r.stdout
      .toString("utf8")
      .split("\n")
      .map((l) => {
        const t = l.trim();
        const i = t.indexOf("=");
        return i > 0 ? [t.slice(0, i), t.slice(i + 1)] : [];
      })
      .filter((p) => p.length === 2),
  ) as Record<string, string>;
  return {
    reachable: r.status === 0,
    memAvailableGiB: Number(kv.mem ?? 0),
    shmFreeGiB: Number(kv.shm ?? 0),
    rootFreeGiB: Number(kv.root ?? 0),
    activeCiRuns: Number(kv.active ?? 99),
    dockerOk: kv.docker === "1",
    toolchainOk: kv.toolchain === "1",
    murakumoHealthy: kv.murakumo === "1",
    imageId: kv.image ?? "",
    serialSha256: kv.serial ?? "",
    machine: kv.machine ?? "",
    onLabLan: kv.lablan === "1",
    inventory: parseInventory(kv.inventory),
  };
}

export interface PrView {
  state: string;
  merged: boolean;
  mergeable: boolean | null;
  mergeable_state?: string;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  html_url: string;
}

export function getPr(ref: PrRef): PrView {
  return gh<PrView>([`repos/${ref.slug}/pulls/${ref.number}`]);
}

export function runPrCi(ref: PrRef, opts: { execute: boolean; publish: boolean }) {
  const scope = evaluateRepoScope(ref);
  if (!scope.ok) return { ok: false, phase: "VALIDATE_ONLY", code: "SCOPE_REJECTED", reason: scope.reason };
  const pr = getPr(ref);
  if (pr.state !== "open") return { ok: false, phase: "VALIDATE_ONLY", code: "PR_NOT_OPEN", state: pr.state };
  if (pr.head.repo?.full_name !== ref.slug) return { ok: false, phase: "VALIDATE_ONLY", code: "FORK_HEAD_REJECTED" };
  const probe = probeGad();
  const device = gadDeviceDecision(probe);
  const admission = evaluateAdmission(ref, probe, GAD_HOST.hostId, device);
  const plane = evaluateCiExecutionPlane({ executionPlane: GAD_HOST.executionPlane, phase: "ci", repo: ref.slug });
  if (!opts.execute || !admission.admitted || plane.decision !== "canonical") {
    return {
      ok: admission.admitted && plane.decision === "canonical",
      phase: "VALIDATE_ONLY",
      pr: `${ref.slug}#${ref.number}`,
      headSha: pr.head.sha,
      plane,
      probe,
      device,
      admission,
    };
  }

  const started = Date.now();
  const runId = `prci-${pr.head.sha.slice(0, 12)}-${started.toString(36)}`;
  const workDir = `${GAD_HOST.ciRoot}/${runId}`;
  const gates: GateResult[] = [];
  let error: string | undefined;
  try {
    const tar = sh("gh", ["api", `repos/${ref.slug}/tarball/${pr.head.sha}`], { timeoutMs: 180_000 });
    if (tar.status !== 0 || tar.stdout.length < 100) throw new Error(`tarball fetch failed: ${tar.stderr.trim()}`);
    const up = gad(`mkdir -p ${q(workDir)} && tar -xz -C ${q(workDir)} --strip-components=1 && test -f ${q(workDir)}/osdk/package.json && rm -rf ${q(workDir)}/osdk/node_modules && mkdir -p ${q(workDir)}/osdk/node_modules`, tar.stdout, 180_000);
    if (up.status !== 0) throw new Error(`stage to gad failed (status ${up.status}; 1 = no osdk/package.json, -1 = timeout): ${up.stderr.trim()}`);
    const runArgs = buildSandboxRunArgs(runId, workDir).map(q).join(" ");
    const start = gad(`docker ${runArgs}`, undefined, 60_000);
    if (start.status !== 0) throw new Error(`sandbox start failed: ${start.stderr.trim()}`);
    for (const g of OSDK_CHECK_GATES) {
      const t0 = Date.now();
      const r = gad(`docker exec ${q(runId)} ${g.argv.map(q).join(" ")} 2>&1 | tail -c 1500; exit \${PIPESTATUS[0]}`, undefined, 300_000);
      const passed = r.status === 0;
      gates.push({ id: g.id, passed, exitCode: r.status, durationMs: Date.now() - t0, tail: redact(r.stdout.toString("utf8")) });
      if (!passed) break;
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  } finally {
    gad(`docker rm -f ${q(runId)} >/dev/null 2>&1; rm -rf ${q(workDir)} 2>/dev/null; true`, undefined, 60_000);
  }

  const receipt = buildReceipt({
    runId,
    repo: ref.slug,
    prNumber: ref.number,
    headSha: pr.head.sha,
    executionPlane: GAD_HOST.executionPlane,
    hostId: GAD_HOST.hostId,
    admissionDigest: admission.digest,
    gates,
    durationMs: Date.now() - started,
    recordedAt: new Date().toISOString(),
    error,
  });

  const line = JSON.stringify(receipt);
  const append = gad(`mkdir -p "$(dirname ${q(GAD_HOST.ledger)})" && cat >> ${q(GAD_HOST.ledger)} && grep -c ${q(receipt.receiptDigest)} ${q(GAD_HOST.ledger)}`, Buffer.from(`${line}\n`), 30_000);
  const readbackVerified = append.status === 0 && Number(append.stdout.toString("utf8").trim()) >= 1;

  let published = false;
  let publishError: string | undefined;
  if (opts.publish && readbackVerified) {
    const p = buildStatusPayload(receipt);
    const r = sh("gh", ["api", "-X", "POST", `repos/${ref.slug}/statuses/${pr.head.sha}`, "-f", `state=${p.state}`, "-f", `context=${p.context}`, "-f", `description=${p.description}`], { timeoutMs: 30_000 });
    published = r.status === 0;
    if (!published) publishError = r.stderr.trim();
  }

  return {
    ok: receipt.state === "success" && readbackVerified && (!opts.publish || published),
    phase: "VALIDATE_AND_EXECUTE",
    pr: `${ref.slug}#${ref.number}`,
    receipt,
    failedGateTail: gates.find((g) => !g.passed)?.tail ?? null,
    error: error ?? null,
    readbackVerified,
    published,
    publishError: publishError ?? null,
  };
}

export function stripGeneratorWorkflow(ref: PrRef, execute: boolean) {
  const scope = evaluateRepoScope(ref);
  if (!scope.ok) return { ok: false, code: "SCOPE_REJECTED", reason: scope.reason };
  const pr = getPr(ref);
  if (pr.state !== "open" || pr.head.ref !== BOT_BRANCH || pr.head.repo?.full_name !== ref.slug) {
    return { ok: false, code: "NOT_BOT_PR", headRef: pr.head.ref, state: pr.state };
  }
  const r = sh("gh", ["api", `repos/${ref.slug}/contents/${BOT_WORKFLOW_PATH}?ref=${encodeURIComponent(BOT_BRANCH)}`], { timeoutMs: 30_000 });
  if (r.status !== 0) return { ok: true, code: "ABSENT", headSha: pr.head.sha };
  const file = JSON.parse(r.stdout.toString("utf8")) as { sha: string; content: string };
  const content = Buffer.from(file.content, "base64").toString("utf8");
  if (!isGeneratorWorkflow(content)) return { ok: false, code: "NOT_GENERATOR_WORKFLOW" };
  if (!execute) return { ok: true, phase: "VALIDATE_ONLY", code: "WOULD_DELETE", blobSha: file.sha, headSha: pr.head.sha };
  const del = gh<{ commit?: { sha: string } }>([
    "-X", "DELETE", `repos/${ref.slug}/contents/${BOT_WORKFLOW_PATH}`,
    "-f", "message=AWAI-4352: run osdk-check on Awai VM CI plane (drop GitHub-hosted osdk-ci.yml)",
    "-f", `sha=${file.sha}`,
    "-f", `branch=${BOT_BRANCH}`,
  ]);
  return { ok: Boolean(del.commit?.sha), phase: "VALIDATE_AND_EXECUTE", code: "DELETED", newHeadSha: del.commit?.sha ?? null };
}

function getMergeInputs(ref: PrRef, pr: PrView) {
  const statuses = gh<{ statuses: CommitStatusView[] }>([`repos/${ref.slug}/commits/${pr.head.sha}/status`]).statuses ?? [];
  const runs = gh<{ check_runs: Array<{ id: number; name: string; status: string; conclusion: string | null }> }>([
    `repos/${ref.slug}/commits/${pr.head.sha}/check-runs?per_page=100`,
  ]).check_runs ?? [];
  const checkRuns: CheckRunView[] = runs.map((c) => {
    let annotationsText = "";
    if (c.status === "completed" && c.conclusion && !["success", "skipped", "neutral"].includes(c.conclusion)) {
      const ann = gh<Array<{ message: string }>>([`repos/${ref.slug}/check-runs/${c.id}/annotations`]);
      annotationsText = ann.map((a) => a.message).join("\n");
    }
    return { ...c, annotationsText };
  });
  return { statuses, checkRuns };
}

export function mergePr(ref: PrRef, execute: boolean) {
  const scope = evaluateRepoScope(ref);
  if (!scope.ok) return { ok: false, code: "SCOPE_REJECTED", reason: scope.reason };
  const pr = getPr(ref);
  if (pr.merged) return { ok: true, code: "ALREADY_MERGED" };
  if (pr.state !== "open" || !AWAI_BOT_BRANCHES.has(pr.head.ref)) return { ok: false, code: "NOT_OPEN_BOT_PR" };
  const { statuses, checkRuns } = getMergeInputs(ref, pr);
  const elig = evaluateMergeEligibility({ mergeable: pr.mergeable, mergeableState: pr.mergeable_state, statuses, checkRuns });
  if (!elig.eligible || !execute) return { ok: elig.eligible, phase: "VALIDATE_ONLY", headSha: pr.head.sha, ...elig };
  const m = gh<{ merged?: boolean; sha?: string }>([
    "-X", "PUT", `repos/${ref.slug}/pulls/${ref.number}/merge`, "-f", "merge_method=squash", "-f", `sha=${pr.head.sha}`,
  ]);
  if (m.merged && pr.head.ref === MIGRATE_BRANCH) {
    sh("gh", ["api", "-X", "DELETE", `repos/${ref.slug}/git/refs/heads/${MIGRATE_BRANCH}`], { timeoutMs: 15_000 });
  } else if (m.merged) {
    sh("gh", ["api", "-X", "DELETE", `repos/${ref.slug}/git/refs/heads/${BOT_BRANCH}`], { timeoutMs: 15_000 });
    const rec = { id: ref.slug, org: ref.org, repo: ref.repo, ts: new Date().toISOString(), status: "merged", prNumber: ref.number, mergeCommitSha: m.sha, prUrl: pr.html_url, branch: BOT_BRANCH, mergedVia: "awai-pr-ci" };
    gad(`cat >> ${q(GAD_HOST.ontologicLedger)}`, Buffer.from(`${JSON.stringify(rec)}\n`), 30_000);
  }
  return { ok: Boolean(m.merged), phase: "VALIDATE_AND_EXECUTE", mergeCommitSha: m.sha ?? null };
}

export function migrationPrBody(repo: string): string {
  return [
    "## Summary",
    `Moves \`osdk-check\` for \`${repo}\` from GitHub-hosted Actions to the Awai VM CI execution plane (AWAI-4352 / \`codex:awai-ci-execution-plane\`).`,
    "",
    "- Removes the generator-emitted `.github/workflows/osdk-ci.yml`. It ran on `ubuntu-latest`, which depends on GitHub billing and availability, so it is not a canonical CI path.",
    "- `osdk-check` runs on gad (`docker --network=none`) through `network-awai/awai-os` `awai-pr-ci.mts`, and the result is recorded as commit status `awai-vm/osdk-check` with an OSDK receipt digest.",
    "",
    "Normal commit, no force push. Merges only when the Awai receipt is green (fail-closed).",
  ].join("\n");
}

function ghOk(args: string[]) {
  const r = sh("gh", ["api", ...args], { timeoutMs: 60_000 });
  return { ok: r.status === 0, json: r.status === 0 && r.stdout.length ? JSON.parse(r.stdout.toString("utf8")) : null, err: r.stderr.trim() };
}

export function rateRemaining(): number {
  return rateStatus()?.remaining ?? 0;
}

export type RateStatus = { remaining: number; resetEpochSec: number };

/** GitHub core rate limit, null when it could not be read (never reported as "0 remaining"). */
export function rateStatus(): RateStatus | null {
  const r = sh("gh", ["api", "rate_limit", "-q", '.resources.core | "\\(.remaining) \\(.reset)"'], { timeoutMs: 30_000 });
  if (r.status !== 0) return null;
  const [rem, reset] = r.stdout.toString("utf8").trim().split(/\s+/).map(Number);
  return Number.isFinite(rem) && Number.isFinite(reset) ? { remaining: rem!, resetEpochSec: reset! } : null;
}

/**
 * How long a migrate-batch lane waits before its next repo: 0 with headroom, otherwise until the
 * core window resets (plus 5 s), clamped to [30 s, 1 h]; 60 s when the rate limit could not be read.
 */
export function throttleWaitMs(rate: RateStatus | null, minRate: number, nowMs: number): number {
  if (!rate) return 60_000;
  if (rate.remaining >= minRate) return 0;
  return Math.min(3_600_000, Math.max(30_000, rate.resetEpochSec * 1000 - nowMs + 5_000));
}

/** migrateMain outcomes that need no further pass (besides a merged PR). */
export const TERMINAL_MIGRATION_CODES: ReadonlySet<string> = new Set(["ABSENT", "ARCHIVED_SKIP", "NOT_GENERATOR_WORKFLOW_SKIP", "SCOPE_REJECTED"]);

/** repo -> outcome ("MIGRATED" or a terminal code) for every repo a migrate-batch ledger shows as done. */
export function doneReposFromLedger(text: string): Map<string, string> {
  const done = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof r.repo !== "string") continue;
    if (r.merged === true) done.set(r.repo, "MIGRATED");
    else if (typeof r.code === "string" && TERMINAL_MIGRATION_CODES.has(r.code) && !done.has(r.repo)) done.set(r.repo, r.code);
  }
  return done;
}

/** Default-branch migration: open a normal-commit PR deleting the generator osdk-ci.yml, run Awai CI, merge on green. */
/** True when the only failed admission gate is g5 concurrency (a transient, wait-and-retry refusal). */
export function onlyConcurrencyRefused(run: Record<string, unknown>): boolean {
  const adm = run.admission as { admitted?: boolean; gates?: Array<{ id: string; passed: boolean }> } | undefined;
  if (!adm || adm.admitted !== false || !Array.isArray(adm.gates)) return false;
  const failed = adm.gates.filter((g) => !g.passed).map((g) => g.id);
  return failed.length === 1 && failed[0] === "g5-concurrency";
}

/** runPrCi that waits out g5 concurrency refusals (shared gad slots) instead of leaving the PR held. */
let admitRetries = 30;
function runPrCiWhenAdmitted(ref: PrRef, retries = admitRetries): Record<string, unknown> {
  let run = runPrCi(ref, { execute: true, publish: true }) as Record<string, unknown>;
  for (let i = 0; i < retries && onlyConcurrencyRefused(run); i++) {
    spawnSync("sleep", ["60"]);
    run = runPrCi(ref, { execute: true, publish: true }) as Record<string, unknown>;
  }
  return run;
}

/**
 * PR ref under the repo's canonical (post-rename) full_name. Only a rename inside the same org is followed;
 * a transfer or a malformed name falls back to the requested slug, so the fork-head guard still fails closed.
 */
export function canonicalPrRef(requested: string, fullName: unknown, number: number): PrRef {
  const ok = typeof fullName === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(fullName) && fullName.split("/")[0] === requested.split("/")[0];
  const slug = ok ? (fullName as string) : requested;
  const [org, repo] = slug.split("/");
  return { org: org!, repo: repo!, slug, number };
}

export function migrateMain(repo: string, opts: { execute: boolean; merge: boolean }) {
  const [org, name] = repo.split("/");
  const scope = evaluateRepoScope({ org: org ?? "", repo: name ?? "", slug: repo, number: 0 });
  if (!scope.ok) return { ok: false, code: "SCOPE_REJECTED", reason: scope.reason };
  const meta = ghOk([`repos/${repo}`]);
  if (!meta.ok) return { ok: false, code: "REPO_UNREADABLE", err: meta.err };
  if (meta.json.archived) return { ok: true, code: "ARCHIVED_SKIP" };
  const base: string = meta.json.default_branch;
  const file = ghOk([`repos/${repo}/contents/${BOT_WORKFLOW_PATH}?ref=${encodeURIComponent(base)}`]);
  if (!file.ok) return { ok: true, code: "ABSENT" };
  const content = Buffer.from(file.json.content, "base64").toString("utf8");
  if (!isGeneratorWorkflow(content)) return { ok: true, code: "NOT_GENERATOR_WORKFLOW_SKIP" };
  const existing = sh("gh", ["pr", "list", "-R", repo, "--head", MIGRATE_BRANCH, "--state", "open", "--json", "number", "-q", ".[0].number"], { timeoutMs: 30_000 });
  let prNumber = Number(existing.stdout.toString("utf8").trim() || 0);
  if (!opts.execute) return { ok: true, phase: "VALIDATE_ONLY", code: prNumber ? "PR_EXISTS" : "WOULD_MIGRATE", base };
  if (!prNumber) {
    const head = ghOk([`repos/${repo}/git/ref/heads/${encodeURIComponent(base)}`]);
    if (!head.ok) return { ok: false, code: "BASE_REF_UNREADABLE", err: head.err };
    const mk = ghOk(["-X", "POST", `repos/${repo}/git/refs`, "-f", `ref=refs/heads/${MIGRATE_BRANCH}`, "-f", `sha=${head.json.object.sha}`]);
    if (!mk.ok && !/Reference already exists/.test(mk.err)) return { ok: false, code: "BRANCH_CREATE_FAILED", err: mk.err };
    const onBranch = ghOk([`repos/${repo}/contents/${BOT_WORKFLOW_PATH}?ref=${encodeURIComponent(MIGRATE_BRANCH)}`]);
    if (onBranch.ok) {
      const del = ghOk(["-X", "DELETE", `repos/${repo}/contents/${BOT_WORKFLOW_PATH}`, "-f", "message=AWAI-4352: run osdk-check on Awai VM CI plane (drop GitHub-hosted osdk-ci.yml)", "-f", `sha=${onBranch.json.sha}`, "-f", `branch=${MIGRATE_BRANCH}`]);
      if (!del.ok) return { ok: false, code: "DELETE_FAILED", err: del.err };
    }
    const pr = ghOk(["-X", "POST", `repos/${repo}/pulls`, "-f", "title=AWAI-4352: move osdk-check to Awai VM CI plane (drop GitHub-hosted osdk-ci.yml)", "-f", `head=${MIGRATE_BRANCH}`, "-f", `base=${base}`, "-f", `body=${migrationPrBody(repo)}`]);
    if (!pr.ok) return { ok: false, code: "PR_CREATE_FAILED", err: pr.err };
    prNumber = pr.json.number;
  }
  // A renamed repo answers under its new full_name; the fork-head guard compares against it, so use it.
  const ref = canonicalPrRef(repo, meta.json.full_name, prNumber);
  let run: Record<string, unknown> = { ok: true, code: "NO_OSDK_DIR" };
  const hasOsdk = ghOk([`repos/${repo}/contents/osdk/package.json?ref=${encodeURIComponent(MIGRATE_BRANCH)}`]).ok;
  if (hasOsdk) run = runPrCiWhenAdmitted(ref);
  const merge = run.ok && opts.merge ? (mergePr(ref, true) as Record<string, unknown>) : { ok: false, code: run.ok ? "MERGE_NOT_REQUESTED" : "AWAI_CI_NOT_GREEN" };
  const receipt = run.receipt as PrCiReceipt | undefined;
  const rec = { schema: "awai-ci-migration.v1", repo, prNumber, base, receiptDigest: receipt?.receiptDigest ?? null, awaiState: receipt?.state ?? (hasOsdk ? "error" : "no-osdk"), merged: Boolean(merge.ok), at: new Date().toISOString() };
  gad(`mkdir -p "$(dirname ${q(MIGRATION_LEDGER)})" && cat >> ${q(MIGRATION_LEDGER)}`, Buffer.from(`${JSON.stringify(rec)}\n`), 30_000);
  return { ok: Boolean(run.ok) && (!opts.merge || Boolean(merge.ok)), phase: "VALIDATE_AND_EXECUTE", ...rec, run: run.ok ? undefined : run, merge };
}

function listBotPrs(orgs: string[]) {
  const out: string[] = [];
  for (const org of orgs) {
    const r = sh("gh", ["search", "prs", "--owner", org, "--state", "open", "--limit", "200", "AWAI-4352 in:title", "--json", "repository,number,title"], { timeoutMs: 60_000 });
    if (r.status !== 0) throw new Error(r.stderr);
    for (const p of JSON.parse(r.stdout.toString("utf8")) as Array<{ repository: { nameWithOwner: string }; number: number; title: string }>) {
      if (p.title.startsWith("AWAI-4352: Palantir OSDK + Kotoba OaC")) out.push(`${p.repository.nameWithOwner}#${p.number}`);
    }
  }
  return out.sort();
}

function waitForHead(ref: PrRef, expectedSha: string, timeoutMs = 60_000): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getPr(ref).head.sha === expectedSha) return true;
    spawnSync("sleep", ["3"]);
  }
  return false;
}

/** strip-workflow -> wait for new head -> run on gad -> publish status -> merge gate (merge only with --merge). */
export function cyclePr(ref: PrRef, opts: { execute: boolean; merge: boolean }) {
  const strip = stripGeneratorWorkflow(ref, opts.execute) as Record<string, unknown>;
  if (!strip.ok) return { ok: false, stage: "strip-workflow", strip };
  if (opts.execute && typeof strip.newHeadSha === "string" && !waitForHead(ref, strip.newHeadSha)) {
    return { ok: false, stage: "wait-head", strip };
  }
  const run = runPrCi(ref, { execute: opts.execute, publish: opts.execute }) as Record<string, unknown>;
  if (!run.ok || !opts.execute) return { ok: Boolean(run.ok), stage: "run", strip: strip.code, run };
  const merge = mergePr(ref, opts.merge) as Record<string, unknown>;
  const receipt = run.receipt as PrCiReceipt;
  return {
    ok: Boolean(merge.ok),
    stage: "merge",
    strip: strip.code,
    headSha: receipt.headSha,
    receiptDigest: receipt.receiptDigest,
    gates: `${receipt.gatesPassed}/${receipt.gatesTotal}`,
    merge,
  };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function flags(args: string[], name: string): string[] {
  return args.flatMap((a, i) => (a === name && args[i + 1] !== undefined ? [args[i + 1]!] : []));
}

/**
 * Resumable migrate-batch lane. Every record (result, throttle, wake, signal, summary) goes to stdout and,
 * with --ledger, is appended to the ledger at once. Repos the ledger or a --skip-ledger shows as done are
 * skipped, so a restart continues where the lane stopped. SIGHUP is logged and ignored; SIGTERM/SIGINT are
 * logged before exit, so a lane never stops without a last line.
 */
async function migrateBatch(repos: string[], args: string[]): Promise<number> {
  const execute = args.includes("--execute");
  const merge = args.includes("--merge");
  const minRate = Number(flag(args, "--min-rate") ?? 600);
  const passes = Math.max(1, Number(flag(args, "--passes") ?? 1));
  admitRetries = Math.max(0, Number(flag(args, "--admit-retries") ?? admitRetries));
  const ledger = flag(args, "--ledger");
  const record = (o: Record<string, unknown>) => {
    const line = JSON.stringify(o);
    console.log(line);
    if (ledger) appendFileSync(ledger, `${line}\n`);
  };
  const done = new Map<string, string>();
  for (const f of [...(ledger ? [ledger] : []), ...flags(args, "--skip-ledger")]) {
    if (existsSync(f)) for (const [k, v] of doneReposFromLedger(readFileSync(f, "utf8"))) done.set(k, v);
  }
  process.on("SIGHUP", () => record({ signal: "SIGHUP", ignored: true, at: new Date().toISOString() }));
  for (const [sig, n] of [["SIGTERM", 15], ["SIGINT", 2]] as const) {
    process.on(sig, () => {
      record({ signal: sig, exiting: true, at: new Date().toISOString() });
      process.exit(128 + n);
    });
  }
  const unique = [...new Set(repos)];
  const summary = { total: unique.length, alreadyDone: unique.filter((r) => done.has(r)).length, ok: 0, failed: [] as string[], codes: {} as Record<string, number> };
  record({ start: true, pid: process.pid, total: summary.total, alreadyDone: summary.alreadyDone, passes, minRate, admitRetries, at: new Date().toISOString() });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  for (let pass = 1; pass <= passes; pass++) {
    const pending = unique.filter((r) => !done.has(r));
    summary.ok = 0;
    summary.failed = [];
    summary.codes = {};
    for (const repo of pending) {
      if (execute) {
        for (;;) {
          const rate = rateStatus();
          const wait = throttleWaitMs(rate, minRate, Date.now());
          if (wait === 0) break;
          record({ throttle: true, remaining: rate?.remaining ?? null, rateReadable: rate !== null, waitMs: wait, at: new Date().toISOString() });
          await sleep(wait);
          record({ throttleWake: true, at: new Date().toISOString() });
        }
      }
      let r: Record<string, unknown>;
      try {
        r = migrateMain(repo, { execute, merge });
      } catch (e) {
        r = { ok: false, code: "EXCEPTION", error: e instanceof Error ? e.message : String(e) };
      }
      const code = String(r.code ?? (r.merged ? "MIGRATED" : "HELD"));
      summary.codes[code] = (summary.codes[code] ?? 0) + 1;
      if (r.ok) summary.ok++;
      else summary.failed.push(repo);
      if (r.merged === true) done.set(repo, "MIGRATED");
      else if (TERMINAL_MIGRATION_CODES.has(code)) done.set(repo, code);
      record({ repo, pass, ...r, at: (r.at as string | undefined) ?? new Date().toISOString() });
      await sleep(0);
    }
    record({ passEnd: pass, pending: pending.length, ok: summary.ok, failed: summary.failed.length, codes: summary.codes, at: new Date().toISOString() });
  }
  record({ summary: { ...summary, done: unique.filter((r) => done.has(r)).length }, at: new Date().toISOString() });
  return summary.failed.length === 0 ? 0 : 1;
}

/** Start migrate-batch in a new session (setsid) with stdio on files. Survives SIGHUP, but not an Orca relay teardown, which SIGKILLs the whole worker tree (use migrate-launchd there). */
function migrateDetach(args: string[]): void {
  const ledger = flag(args, "--ledger");
  if (!ledger || !flag(args, "--repos-file")) {
    console.error("--repos-file <file> and --ledger <file.jsonl> required");
    process.exit(2);
  }
  const out = openSync(`${ledger}.out`, "a");
  const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "migrate-batch", ...args.slice(1)], {
    detached: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  closeSync(out);
  writeFileSync(`${ledger}.pid`, `${child.pid}\n`);
  console.log(JSON.stringify({ detached: true, pid: child.pid, ledger, out: `${ledger}.out` }));
}

export const LAUNCHD_LABEL_PREFIX = "network.awai.ci-migrate." as const;

const xmlEscape = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * launchd user-agent plist for one migrate-batch lane: RunAtLoad, KeepAlive off (a lane that ends stays ended;
 * the ledger, not launchd, makes a restart resume), stdout/stderr on <ledger>.out, and an explicit minimal
 * environment, so no Orca session variable or secret is copied into the agent.
 */
export function buildLaunchdPlist(o: { lane: string; programArguments: string[]; workingDirectory: string; out: string; home: string; path: string }): string {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(o.lane)) throw new Error(`lane label must match [a-z0-9-]{1,32}: ${o.lane}`);
  const str = (v: string) => `<string>${xmlEscape(v)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `  <key>Label</key>${str(LAUNCHD_LABEL_PREFIX + o.lane)}`,
    `  <key>ProgramArguments</key><array>${o.programArguments.map(str).join("")}</array>`,
    `  <key>WorkingDirectory</key>${str(o.workingDirectory)}`,
    `  <key>EnvironmentVariables</key><dict><key>HOME</key>${str(o.home)}<key>PATH</key>${str(o.path)}</dict>`,
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key><false/>",
    // SIGTERM handlers run only between synchronous gh/ssh steps; give the current step time to end and log.
    "  <key>ExitTimeOut</key><integer>600</integer>",
    "  <key>ProcessType</key><string>Standard</string>",
    `  <key>StandardOutPath</key>${str(o.out)}`,
    `  <key>StandardErrorPath</key>${str(o.out)}`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** Install the lane as ~/Library/LaunchAgents/network.awai.ci-migrate.<lane>.plist and bootstrap it in gui/<uid>. */
function migrateLaunchd(args: string[]): void {
  const lane = flag(args, "--label");
  const ledgerArg = flag(args, "--ledger");
  const reposArg = flag(args, "--repos-file");
  if (!lane || !ledgerArg || !reposArg) {
    console.error("--label <lane> --repos-file <file> --ledger <file.jsonl> required");
    process.exit(2);
  }
  const ledger = resolve(ledgerArg);
  const rest = args.slice(1).filter((_, i, a) => a[i] !== "--label" && a[i - 1] !== "--label");
  const abs = rest.map((a, i) => (["--ledger", "--repos-file", "--skip-ledger"].includes(rest[i - 1] ?? "") ? resolve(a) : a));
  const script = realpathSync(fileURLToPath(import.meta.url));
  const label = LAUNCHD_LABEL_PREFIX + lane;
  const plist = buildLaunchdPlist({
    lane,
    programArguments: [process.execPath, ...process.execArgv, script, "migrate-batch", ...abs],
    workingDirectory: dirname(script),
    out: `${ledger}.out`,
    home: homedir(),
    path: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  });
  const file = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
  const domain = `gui/${process.getuid?.() ?? 501}`;
  // bootout returns before a running lane has exited; bootstrapping then fails with EIO, so wait it out.
  spawnSync("launchctl", ["bootout", `${domain}/${label}`]);
  for (let i = 0; i < 660 && spawnSync("launchctl", ["print", `${domain}/${label}`]).status === 0; i++) spawnSync("sleep", ["1"]);
  writeFileSync(file, plist);
  const boot = spawnSync("launchctl", ["bootstrap", domain, file], { encoding: "utf8" });
  const info = spawnSync("launchctl", ["print", `${domain}/${label}`], { encoding: "utf8" });
  const pid = Number(/\bpid = (\d+)/.exec(info.stdout ?? "")?.[1] ?? 0) || null;
  if (pid) writeFileSync(`${ledger}.pid`, `${pid}\n`);
  console.log(JSON.stringify({ ok: boot.status === 0, launchd: label, plist: file, pid, ledger, out: `${ledger}.out`, err: boot.stderr?.trim() || undefined }));
  if (boot.status !== 0) process.exit(1);
}

function main(): void {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "plan";
  const execute = args.includes("--execute");
  if (cmd === "inventory-gad") {
    // 棚卸し: record gad's identity (serial sha256, ABI, CI image hash) on gad itself.
    const probe = probeGad();
    const inv = inventoryFromProbe(probe);
    const valid = /^[0-9a-f]{64}$/.test(inv.serialSha256) && /^[0-9a-f]{64}$/.test(inv.imageSha256) && probe.onLabLan;
    let written = false;
    if (execute && valid) {
      const w = gad(`mkdir -p "$(dirname ${q(GAD_HOST.inventory)})" && cat > ${q(GAD_HOST.inventory)} && chmod 600 ${q(GAD_HOST.inventory)}`, Buffer.from(`${JSON.stringify(inv)}\n`), 30_000);
      written = w.status === 0;
    }
    console.log(JSON.stringify({ ok: valid && (!execute || written), phase: execute ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY", written, inventory: { ...inv, serialSha256: `${inv.serialSha256.slice(0, 12)}…` }, previous: probe.inventory ? { inventoryId: probe.inventory.inventoryId, inventoriedAt: probe.inventory.inventoriedAt } : null }, null, 2));
    process.exit(valid ? 0 : 1);
  }
  if (cmd === "device-decision") {
    const probe = probeGad();
    const device = gadDeviceDecision(probe);
    console.log(JSON.stringify({ ok: device.decision === "agent-autonomous-execute", device }, null, 2));
    process.exit(device.decision === "agent-autonomous-execute" ? 0 : 1);
  }
  if (cmd === "list-bot-prs") {
    const orgs = flag(args, "--org") ? [flag(args, "--org")!] : ["cloud-itonami", "network-awai"];
    const prs = listBotPrs(orgs);
    console.log(JSON.stringify({ count: prs.length, prs }, null, 2));
    return;
  }
  if (cmd === "batch") {
    const file = flag(args, "--prs-file");
    if (!file) {
      console.error("--prs-file <json with prs[]> required");
      process.exit(2);
    }
    const prs = (JSON.parse(readFileSync(file, "utf8")) as { prs: string[] }).prs;
    const summary = { total: prs.length, ok: 0, failed: [] as string[] };
    for (const p of prs) {
      let r: Record<string, unknown>;
      try {
        r = cyclePr(parsePrRef(p), { execute, merge: args.includes("--merge") });
      } catch (e) {
        r = { ok: false, stage: "exception", error: e instanceof Error ? e.message : String(e) };
      }
      if (r.ok) summary.ok++;
      else summary.failed.push(p);
      console.log(JSON.stringify({ pr: p, ...r, at: new Date().toISOString() }));
    }
    console.log(JSON.stringify({ summary }));
    process.exit(summary.failed.length === 0 ? 0 : 1);
  }
  if (cmd === "migrate-launchd") {
    migrateLaunchd(args);
    return;
  }
  if (cmd === "migrate-detach") {
    migrateDetach(args);
    return;
  }
  if (cmd === "migrate-batch") {
    const repos = (JSON.parse(readFileSync(flag(args, "--repos-file") ?? "", "utf8")) as { repos: string[] }).repos;
    void migrateBatch(repos, args).then((code) => process.exit(code));
    return;
  }
  if (cmd === "migrate-main") {
    const repos = [flag(args, "--repo") ?? ""];
    const minRate = Number(flag(args, "--min-rate") ?? 600);
    const summary = { total: repos.length, ok: 0, failed: [] as string[], codes: {} as Record<string, number> };
    for (const repo of repos) {
      if (execute) {
        let rem = rateRemaining();
        while (rem < minRate) {
          console.log(JSON.stringify({ throttle: true, remaining: rem, at: new Date().toISOString() }));
          spawnSync("sleep", ["300"]);
          rem = rateRemaining();
        }
      }
      let r: Record<string, unknown>;
      try {
        r = migrateMain(repo, { execute, merge: args.includes("--merge") });
      } catch (e) {
        r = { ok: false, code: "EXCEPTION", error: e instanceof Error ? e.message : String(e) };
      }
      const code = String(r.code ?? (r.merged ? "MIGRATED" : "HELD"));
      summary.codes[code] = (summary.codes[code] ?? 0) + 1;
      if (r.ok) summary.ok++;
      else summary.failed.push(repo);
      console.log(JSON.stringify({ repo, ...r }));
    }
    console.log(JSON.stringify({ summary }));
    process.exit(summary.failed.length === 0 ? 0 : 1);
  }
  const prRaw = flag(args, "--pr");
  if (!prRaw) {
    console.error("--pr <org/repo#N> required");
    process.exit(2);
  }
  const ref = parsePrRef(prRaw);
  let result: { ok: boolean } & Record<string, unknown>;
  if (cmd === "plan") result = runPrCi(ref, { execute: false, publish: false });
  else if (cmd === "run") result = runPrCi(ref, { execute, publish: args.includes("--publish") });
  else if (cmd === "strip-workflow") result = stripGeneratorWorkflow(ref, execute);
  else if (cmd === "merge") result = mergePr(ref, execute);
  else if (cmd === "cycle") result = cyclePr(ref, { execute, merge: args.includes("--merge") });
  else {
    console.error(`unknown command ${cmd}`);
    process.exit(2);
  }
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

function isDirect(): boolean {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirect()) {
  await initOwnerGates();
  main();
}
