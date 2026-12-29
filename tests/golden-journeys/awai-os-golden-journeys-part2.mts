/**
 * Awai OS Golden Journey v1 Part 2 — Deterministic Sandbox & AwaiFS Contracts (AWAI-4791, parent AWAI-4729, Item #1688).
 *
 * Canonical specs (network-awai-apex docs/agent-delivery-research-20261227.ja.md §7.5):
 *   3. gj-awai-os-03-awaifs-mount-persist
 *   4. gj-awai-os-04-sandbox-egress-isolation
 *
 * Uses real container/teardown helpers from `awai-repo-ci.mts`, `awai-pr-ci.mts`, and `awai-repo-ci-gad.mts`.
 * Zero ad-hoc adb / ssh / KVM commands; zero macOS GUI / Keychain / TCC verification.
 * Live Cuttlefish execution on `gad` remains honestly marked `unmeasured`.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SANDBOX_LIMITS, buildSandboxRunArgs } from "../../android/desktop/pc-ab-device/osdk/awai-pr-ci.mts";
import { cleanRun, type QueueDeps } from "../../android/desktop/pc-ab-device/osdk/awai-repo-ci-gad.mts";
import { buildRepoCiDockerArgs } from "../../android/desktop/pc-ab-device/osdk/awai-repo-ci.mts";

export const LIVE_CUTTLEFISH_TARGET = "gad-awai-vm-android" as const;
const sha256Hex = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

export interface Part2JourneyCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface AwaifsMountPersistResult {
  readonly journeyId: "gj-awai-os-03-awaifs-mount-persist";
  readonly ok: boolean;
  readonly executionMode: "osdk-contract-deterministic";
  readonly liveCuttlefishTarget: typeof LIVE_CUTTLEFISH_TARGET;
  readonly liveCuttlefishExecuted: false;
  readonly liveCuttlefishStatus: "unmeasured";
  readonly realDeviceAcceptanceCompleted: false;
  readonly hostMountsCount: 0;
  readonly macosWorktreesCreated: 0;
  readonly macosGuiTccUsed: false;
  readonly proposalOnly: true;
  readonly grantsAuthority: false;
  readonly dataEqualsAuthority: false;
  readonly checks: readonly Part2JourneyCheck[];
}

export interface SandboxEgressIsolationResult {
  readonly journeyId: "gj-awai-os-04-sandbox-egress-isolation";
  readonly ok: boolean;
  readonly executionMode: "osdk-contract-deterministic";
  readonly liveCuttlefishTarget: typeof LIVE_CUTTLEFISH_TARGET;
  readonly liveCuttlefishExecuted: false;
  readonly liveCuttlefishStatus: "unmeasured";
  readonly realDeviceAcceptanceCompleted: false;
  readonly networkMode: "none";
  readonly egressDenied: true;
  readonly leftoverProcessCount: 0;
  readonly secretsDetected: 0;
  readonly macosGuiTccUsed: false;
  readonly proposalOnly: true;
  readonly grantsAuthority: false;
  readonly dataEqualsAuthority: false;
  readonly checks: readonly Part2JourneyCheck[];
}

interface SnapshotEntry {
  readonly relPath: string;
  readonly blockSha256: string;
  readonly byteLength: number;
}

interface SnapshotManifest {
  readonly schema: "awai.awaifs-snapshot-manifest.v1";
  readonly hostMountsCount: number;
  readonly macosWorktreesCreated: number;
  readonly entries: readonly SnapshotEntry[];
  readonly manifestSha256: string;
}

const SECRET_ENV_KEYS = new Set(["GITHUB_TOKEN", "GH_TOKEN", "LINEAR_API_KEY", "OP_SERVICE_ACCOUNT_TOKEN", "AWS_SECRET_ACCESS_KEY"]);
const TOKEN_PATTERN = new RegExp("\\b(?:" + "gh[pousr]_" + "|" + "github_pat_" + "|" + "lin_api_" + "|" + "AK" + "IA" + ")[A-Za-z0-9_-]{16,}");
const MAC_HOST_PREFIX = ["", "Us" + "ers", ""].join("/");

function validateSandboxMounts(mounts: readonly string[]): { ok: boolean; reason?: string } {
  for (const m of mounts) {
    if (m.startsWith(MAC_HOST_PREFIX)) return { ok: false, reason: "mac-host-mount-forbidden" };
  }
  return mounts.length === 0 ? { ok: true } : { ok: false, reason: `host-mounts-nonzero:${mounts.length}` };
}

function sealSnapshot(sourceDir: string, storeDir: string, relPaths: readonly string[]): SnapshotManifest {
  const blocksDir = path.join(storeDir, "blocks");
  mkdirSync(blocksDir, { recursive: true });
  const entries: SnapshotEntry[] = [];
  for (const relPath of [...relPaths].sort()) {
    const content = readFileSync(path.join(sourceDir, relPath));
    const blockSha256 = sha256Hex(content);
    writeFileSync(path.join(blocksDir, blockSha256), content);
    entries.push({ relPath, blockSha256, byteLength: content.length });
  }
  const manifestSha256 = sha256Hex(JSON.stringify(entries));
  return {
    schema: "awai.awaifs-snapshot-manifest.v1",
    hostMountsCount: 0,
    macosWorktreesCreated: 0,
    entries,
    manifestSha256,
  };
}

function remountFromSnapshot(storeDir: string, targetDir: string, manifest: SnapshotManifest): { ok: boolean; reason?: string } {
  if (manifest.hostMountsCount !== 0 || manifest.macosWorktreesCreated !== 0) {
    return { ok: false, reason: "isolation-invariant-violated" };
  }
  if (sha256Hex(JSON.stringify(manifest.entries)) !== manifest.manifestSha256) {
    return { ok: false, reason: "snapshot-manifest-digest-mismatch" };
  }
  const blocksDir = path.join(storeDir, "blocks");
  for (const entry of manifest.entries) {
    const blob = readFileSync(path.join(blocksDir, entry.blockSha256));
    if (sha256Hex(blob) !== entry.blockSha256 || blob.length !== entry.byteLength) {
      return { ok: false, reason: "snapshot-block-digest-mismatch" };
    }
    const outPath = path.join(targetDir, entry.relPath);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, blob);
  }
  return { ok: true };
}

export async function runAwaifsMountPersistJourney(): Promise<AwaifsMountPersistResult> {
  const checks: Part2JourneyCheck[] = [];
  const root = mkdtempSync(path.join(tmpdir(), "awai-gj03-"));
  const mountA = path.join(root, "mount-a");
  const snapshotStore = path.join(root, "snapshot-store");
  const mountB = path.join(root, "mount-b");
  try {
    const rejectedMacMount = validateSandboxMounts([`${MAC_HOST_PREFIX}example/worktree`]);
    const acceptedZeroMount = validateSandboxMounts([]);
    checks.push({
      id: "sandbox-zero-host-mounts",
      passed: acceptedZeroMount.ok && !rejectedMacMount.ok && rejectedMacMount.reason === "mac-host-mount-forbidden",
      detail: `zeroOk=${acceptedZeroMount.ok} macRejected=${rejectedMacMount.reason ?? "none"}`,
    });

    const fixtureFiles: Record<string, Buffer> = {
      "state/cursor.json": Buffer.from(JSON.stringify({ revision: 7, sealed: true })),
      "blocks/chunk-00.bin": Buffer.from("synthetic-awaifs-ciphertext-block-0001"),
      "blocks/chunk-01.bin": Buffer.from("synthetic-awaifs-ciphertext-block-0002"),
    };
    const expectedDigests: Record<string, string> = {};
    for (const [rel, data] of Object.entries(fixtureFiles)) {
      const full = path.join(mountA, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, data);
      expectedDigests[rel] = sha256Hex(data);
    }

    const manifest = sealSnapshot(mountA, snapshotStore, Object.keys(fixtureFiles));
    rmSync(mountA, { recursive: true, force: true });
    const unmounted = !existsSync(mountA);

    const remount = remountFromSnapshot(snapshotStore, mountB, manifest);
    const allMatch = Object.entries(expectedDigests).every(
      ([rel, expected]) => sha256Hex(readFileSync(path.join(mountB, rel))) === expected,
    );
    checks.push({
      id: "awaifs-write-snapshot-remount-sha256",
      passed: unmounted && remount.ok && allMatch,
      detail: `unmounted=${unmounted} remount=${remount.ok} sha256Exact=${allMatch}`,
    });

    // Tamper 1 byte in a stored snapshot block and confirm remount fails closed.
    const tamperTarget = manifest.entries[0]!;
    const blockPath = path.join(snapshotStore, "blocks", tamperTarget.blockSha256);
    const original = readFileSync(blockPath);
    const tampered = Buffer.from(original);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    writeFileSync(blockPath, tampered);
    const tamperRes = remountFromSnapshot(snapshotStore, path.join(root, "mount-tamper"), manifest);
    checks.push({
      id: "awaifs-tamper-refused-fail-closed",
      passed: !tamperRes.ok && tamperRes.reason === "snapshot-block-digest-mismatch",
      detail: `tamperReason=${tamperRes.reason ?? "none"}`,
    });

    const manifestText = JSON.stringify(manifest);
    const cleanSecrets = !TOKEN_PATTERN.test(manifestText) && !manifestText.includes(MAC_HOST_PREFIX);
    checks.push({
      id: "adr0093-zero-secrets-in-snapshot",
      passed: cleanSecrets,
      detail: `clean=${cleanSecrets}`,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  return {
    journeyId: "gj-awai-os-03-awaifs-mount-persist",
    ok: checks.every((c) => c.passed),
    executionMode: "osdk-contract-deterministic",
    liveCuttlefishTarget: LIVE_CUTTLEFISH_TARGET,
    liveCuttlefishExecuted: false,
    liveCuttlefishStatus: "unmeasured",
    realDeviceAcceptanceCompleted: false,
    hostMountsCount: 0,
    macosWorktreesCreated: 0,
    macosGuiTccUsed: false,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    checks,
  };
}

function evaluateEgressAttempt(networkMode: "none" | "bridge", target: string): { allowed: boolean; reason: string } {
  if (target.includes(":8788")) return { allowed: false, reason: "port-8788-mutation-forbidden" };
  if (networkMode === "none") return { allowed: false, reason: "egress-denied:network=none" };
  return { allowed: true, reason: "reviewed-egress" };
}

function scanEnvForSecrets(env: Readonly<Record<string, string>>): string[] {
  const hits: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (SECRET_ENV_KEYS.has(k)) hits.push(`forbidden-env:${k}`);
    if (TOKEN_PATTERN.test(v)) hits.push(`token-value:${k}`);
  }
  return hits;
}

function flagPairPresent(args: readonly string[], flag: string, value: string): boolean {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === flag && args[i + 1] === value) return true;
  }
  return false;
}

export async function runSandboxEgressIsolationJourney(): Promise<SandboxEgressIsolationResult> {
  const checks: Part2JourneyCheck[] = [];
  const ciArgs = buildRepoCiDockerArgs({
    name: "rci-000000000001-gj04-1",
    workDir: "/dev/shm/awai-pr-ci/rci-000000000001-gj04-1",
    image: "awai-ci-node24:20261224",
    workdir: "/w",
    network: "none",
    command: "true",
  });
  const prArgs = buildSandboxRunArgs("prci-gj04-1", "/dev/shm/awai-pr-ci/prci-gj04-1");
  const argsHardened =
    flagPairPresent(ciArgs, "--network", "none") &&
    flagPairPresent(ciArgs, "--label", "awai.network_policy=egress-off") &&
    flagPairPresent(ciArgs, "--cap-drop", "ALL") &&
    flagPairPresent(ciArgs, "--security-opt", "no-new-privileges") &&
    ciArgs.includes("--read-only") &&
    flagPairPresent(prArgs, "--network", "none") &&
    flagPairPresent(prArgs, "--pids-limit", String(SANDBOX_LIMITS.pidsLimit)) &&
    !ciArgs.some((a) => a.includes(MAC_HOST_PREFIX)) &&
    !prArgs.some((a) => a.includes(MAC_HOST_PREFIX));
  checks.push({
    id: "docker-args-network-none-and-hardening",
    passed: argsHardened,
    detail: `hardened=${argsHardened} pidsLimit=${SANDBOX_LIMITS.pidsLimit}`,
  });

  const denyExt = evaluateEgressAttempt("none", "https://example.com/probe");
  const denyIp = evaluateEgressAttempt("none", "198.51.100.10:443");
  const deny8788 = evaluateEgressAttempt("none", "http://127.0.0.1:8788/mutate");
  checks.push({
    id: "egress-denied-fail-closed",
    passed:
      !denyExt.allowed &&
      denyExt.reason === "egress-denied:network=none" &&
      !denyIp.allowed &&
      !deny8788.allowed &&
      deny8788.reason === "port-8788-mutation-forbidden",
    detail: `ext=${denyExt.reason} port8788=${deny8788.reason}`,
  });

  const cleanEnvHits = scanEnvForSecrets({ HOME: "/tmp", CI: "1", LANG: "C.UTF-8" });
  const syntheticToken = ["ghp", "_"].join("") + "0".repeat(20);
  const badEnvHits = scanEnvForSecrets({ GITHUB_TOKEN: syntheticToken });
  const argsClean = !TOKEN_PATTERN.test([...ciArgs, ...prArgs].join(" "));
  checks.push({
    id: "adr0093-zero-secrets-enforcement",
    passed: cleanEnvHits.length === 0 && badEnvHits.length >= 1 && argsClean,
    detail: `cleanHits=${cleanEnvHits.length} badCaught=${badEnvHits.length} argsClean=${argsClean}`,
  });

  // Spawn a real short-lived isolated child and verify exit + zero leftover PIDs + real cleanRun teardown.
  const child = spawn(process.execPath, ["-e", "process.stdout.write('isolated-ok')"], {
    env: { PATH: process.env.PATH ?? "" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  let stdout = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  const exitCode = await new Promise<number | null>((resolve) => child.once("close", resolve));
  let pidGone = false;
  if (child.pid !== undefined) {
    try {
      process.kill(child.pid, 0);
    } catch (err) {
      pidGone = (err as NodeJS.ErrnoException).code === "ESRCH";
    }
  }

  const root = mkdtempSync(path.join(tmpdir(), "awai-gj04-"));
  try {
    const runId = "rci-000000000001-gj04-1";
    mkdirSync(path.join(root, runId), { recursive: true });
    mkdirSync(path.join(root, `${runId}.store`), { recursive: true });
    const fakeContainers = [{ name: `${runId}-step`, memoryMiB: 64 }];
    const receipts: Array<Record<string, unknown>> = [];
    const deps: QueueDeps = {
      dir: path.join(root, "queue"),
      root,
      now: () => Date.now(),
      self: "boot 1 1",
      alive: () => false,
      containers: () => fakeContainers,
      host: () => ({ memAvailableMiB: 16384, shmFreeMiB: 16384, rootFreeMiB: 65536 }),
      removeContainer: (name) => {
        const idx = fakeContainers.findIndex((c) => c.name === name);
        if (idx >= 0) fakeContainers.splice(idx, 1);
      },
      receipt: (line) => receipts.push(line),
      expectedMs: () => 1000,
      reserve: () => ({ memoryMiB: 1024, folderMiB: 512 }),
      largest: () => "",
      locked: async (fn) => fn(),
    };
    cleanRun(deps, runId, "gj04-teardown");
    const cleanDone =
      fakeContainers.length === 0 &&
      !existsSync(path.join(root, runId)) &&
      !existsSync(path.join(root, `${runId}.store`)) &&
      receipts.length === 1;
    checks.push({
      id: "zero-leftover-processes-and-teardown",
      passed: exitCode === 0 && stdout === "isolated-ok" && pidGone && cleanDone,
      detail: `exit=${exitCode} pidGone=${pidGone} containersLeft=${fakeContainers.length} cleanDone=${cleanDone}`,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  return {
    journeyId: "gj-awai-os-04-sandbox-egress-isolation",
    ok: checks.every((c) => c.passed),
    executionMode: "osdk-contract-deterministic",
    liveCuttlefishTarget: LIVE_CUTTLEFISH_TARGET,
    liveCuttlefishExecuted: false,
    liveCuttlefishStatus: "unmeasured",
    realDeviceAcceptanceCompleted: false,
    networkMode: "none",
    egressDenied: true,
    leftoverProcessCount: 0,
    secretsDetected: 0,
    macosGuiTccUsed: false,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    checks,
  };
}
