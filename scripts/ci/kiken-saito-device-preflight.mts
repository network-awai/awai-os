// codex:AWAI-4497 (Orca item 1289): fail-closed preflight for Kiken-Saito real-device verification on an
// Awai VM (Android 17 Cuttlefish). Every real-device verification run calls this first (see the gates in
// scripts/ci/*-gate.mts and docs/kiken-saito-device-verification.md).
//
// The required values are not kept here. They come from the CuttlefishVerificationPrecondition rows of
// network-awai/network-awai-apex ontology/domains/awai-vm-cuttlefish-verification.kotoba, projected into
// docs/contracts/awai-vm-cuttlefish-verification-preconditions.json by `--sync-precondition`.
//
// Read-only on the device: it runs adb get-state, getprop, dumpsys, am get-started-user-state, run-as ls,
// pm path, unzip -p (the installed APK's build record) and nc -z (a TCP connect, no data sent). It never
// flashes, wipes, unlocks, enters a credential or deletes files. Its JSON output holds no secrets, screen
// content or personal data: only states, the focused component name, the CID and the APK build commit.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "../..");
export const PRECONDITION_PROJECTION_PATH = path.join(
  REPO_ROOT,
  "docs/contracts/awai-vm-cuttlefish-verification-preconditions.json",
);
export const PROJECTION_SCHEMA = "awai-os.cuttlefish-verification-precondition-projection.v1";
export const PREFLIGHT_SCHEMA = "awai-os.kiken-saito-device-preflight.v1";
const APEX_KOTOBA_PATH = "ontology/domains/awai-vm-cuttlefish-verification.kotoba";
const APEX_RUNTIME_CONTRACT_PATH = "docs/awai-vm-cuttlefish-verification-osdk/ontology.mts";

export const DEFAULT_SERIAL = "127.0.0.1:6520";
export const DEFAULT_PACKAGE = "network.awai.home";
export const DEFAULT_FOCUS_COMPONENT = "network.awai.home/network.awai.home.HomeActivity";
// Guest-visible properties that carry the instance's vsock CID on Cuttlefish (crosvm --vsock=cid=N).
const VSOCK_CID_PROPS = ["ro.boot.vsock_lights_cid", "ro.boot.vendor.audiocontrol.server.cid"];
// codex:AWAI-4497 item 1301: android/build.py writes this record into the Home APK (assets/build-identity.json).
export const BUILD_IDENTITY_ASSET = "assets/build-identity.json";
export const BUILD_IDENTITY_SCHEMA = "awai.android.build-identity.v1";
const INSTALLED_APK_PATH = /^\/data\/app\/[A-Za-z0-9~=_+.\/-]+\/base\.apk$/;
const SAFE_HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export interface CuttlefishVerificationPrecondition {
  readonly preconditionId: string;
  readonly vmId: string;
  readonly pinConfigured: boolean;
  readonly userZeroState: "RUNNING_UNLOCKED" | "RUNNING_LOCKED";
  readonly adbProxyVsockCid: number;
  readonly kikenBootstrapRequiresAbsentSnapshot: boolean;
  readonly kikenSnapshotPath: string;
  readonly kikenBootstrapRequiresApkMainAtLeast: string;
  readonly kikenApkRequirementRef: string;
  readonly kikenBootstrapRequiresReachableHost: string;
  readonly evidenceState: "precondition";
  readonly recordedOn: string;
}

export interface PreconditionProjection {
  readonly schema: string;
  readonly source: {
    readonly repository: string;
    readonly kotobaPath: string;
    readonly runtimeContractPath: string;
    readonly apexCommit: string;
    readonly sourceSha256: string;
    readonly canonicalCid: string;
    readonly ontologySchemaVersion: string;
  };
  readonly preconditionsSha256: string;
  readonly preconditions: readonly CuttlefishVerificationPrecondition[];
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function preconditionsDigest(rows: readonly CuttlefishVerificationPrecondition[]): string {
  return sha256Hex(JSON.stringify(rows));
}

export function loadPreconditionProjection(file = PRECONDITION_PROJECTION_PATH): PreconditionProjection {
  const projection = JSON.parse(readFileSync(file, "utf8")) as PreconditionProjection;
  if (projection.schema !== PROJECTION_SCHEMA) {
    throw new Error(`precondition projection schema ${projection.schema} is not ${PROJECTION_SCHEMA}`);
  }
  if (preconditionsDigest(projection.preconditions) !== projection.preconditionsSha256) {
    throw new Error("precondition projection digest mismatch: regenerate it with --sync-precondition, do not hand-edit");
  }
  return projection;
}

export function selectPrecondition(
  projection: PreconditionProjection,
  preconditionId?: string,
): CuttlefishVerificationPrecondition {
  const rows = projection.preconditions;
  if (preconditionId) {
    const row = rows.find((r) => r.preconditionId === preconditionId || r.vmId === preconditionId);
    if (!row) throw new Error(`no CuttlefishVerificationPrecondition ${preconditionId}`);
    return row;
  }
  if (rows.length !== 1) throw new Error(`${rows.length} precondition rows: pass --precondition <id>`);
  return rows[0];
}

// ---------------------------------------------------------------------------------------------------
// Projection sync from network-awai-apex (reads a git ref; never touches the apex working tree)
// ---------------------------------------------------------------------------------------------------

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });
}

export async function buildProjectionFromApex(apexDir: string, ref = "origin/main"): Promise<PreconditionProjection> {
  const commit = (await git(apexDir, ["rev-parse", `${ref}^{commit}`])).trim();
  const contract = await git(apexDir, ["show", `${commit}:${APEX_RUNTIME_CONTRACT_PATH}`]);
  const kotoba = await git(apexDir, ["show", `${commit}:${APEX_KOTOBA_PATH}`]);
  const headerSha = /Source SHA-256:\s+([0-9a-f]{64})/.exec(contract)?.[1];
  const headerCid = /Canonical CIDv1:\s+(\S+)/.exec(contract)?.[1];
  if (!headerSha || !headerCid) throw new Error("runtime contract header lacks Source SHA-256 or Canonical CIDv1");
  if (sha256Hex(kotoba) !== headerSha) {
    throw new Error(`runtime contract is stale: kotoba sha256 ${sha256Hex(kotoba)} != header ${headerSha}`);
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), "cfv-contract-"));
  try {
    const file = path.join(dir, "ontology.mts");
    writeFileSync(file, contract);
    const mod = (await import(pathToFileURL(file).href)) as {
      ONTOLOGY_SCHEMA_VERSION: string;
      CUTTLEFISH_VERIFICATION_PRECONDITIONS: readonly CuttlefishVerificationPrecondition[];
    };
    const preconditions = JSON.parse(JSON.stringify(mod.CUTTLEFISH_VERIFICATION_PRECONDITIONS));
    return {
      schema: PROJECTION_SCHEMA,
      source: {
        repository: "network-awai/network-awai-apex",
        kotobaPath: APEX_KOTOBA_PATH,
        runtimeContractPath: APEX_RUNTIME_CONTRACT_PATH,
        apexCommit: commit,
        sourceSha256: headerSha,
        canonicalCid: headerCid,
        ontologySchemaVersion: mod.ONTOLOGY_SCHEMA_VERSION,
      },
      preconditionsSha256: preconditionsDigest(preconditions),
      preconditions,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Differences between the pinned projection and the apex rows (empty when they agree). */
export function compareProjection(pinned: PreconditionProjection, live: PreconditionProjection): string[] {
  const diffs: string[] = [];
  if (pinned.preconditionsSha256 !== live.preconditionsSha256) {
    diffs.push(`preconditions differ: pinned ${pinned.preconditionsSha256} apex ${live.preconditionsSha256}`);
  }
  if (pinned.source.sourceSha256 !== live.source.sourceSha256) {
    diffs.push(`kotoba source differs: pinned ${pinned.source.sourceSha256} apex ${live.source.sourceSha256}`);
  }
  return diffs;
}

// ---------------------------------------------------------------------------------------------------
// Probes
// ---------------------------------------------------------------------------------------------------

export interface ShellResult {
  readonly code: number | null;
  readonly output: string;
}

export interface DeviceProbe {
  /** `adb get-state`: "device", "offline", "unauthorized", or "" when adb cannot reach the serial. */
  adbState(): Promise<string>;
  /** `adb shell <cmd>` with stdout and stderr combined. Must be read-only. */
  shell(cmd: string): Promise<ShellResult>;
}

export interface HostProbe {
  /** Any HTTP response over HTTPS counts as reachable; a network error or timeout does not. */
  httpsReachable(url: string): Promise<{ reachable: boolean; detail: string }>;
  /** true / false from `git merge-base --is-ancestor`, undefined when it cannot be decided. */
  isAncestor(ancestor: string, commit: string): Promise<boolean | undefined>;
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<ShellResult> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null) : 0;
      resolve({ code, output: `${stdout ?? ""}${stderr ?? ""}` });
    });
  });
}

export function adbDeviceProbe(serial: string, adb = process.env.ADB ?? "adb"): DeviceProbe {
  return {
    async adbState() {
      const r = await run(adb, ["-s", serial, "get-state"], 15_000);
      return r.code === 0 ? r.output.trim() : (/offline|unauthorized/.exec(r.output)?.[0] ?? "");
    },
    shell(cmd) {
      return run(adb, ["-s", serial, "shell", cmd], 30_000);
    },
  };
}

export function realHostProbe(repoRoot = REPO_ROOT): HostProbe {
  return {
    async httpsReachable(url) {
      try {
        const res = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(15_000) });
        return { reachable: true, detail: `HTTP ${res.status}` };
      } catch (err) {
        return { reachable: false, detail: (err as Error).message };
      }
    },
    async isAncestor(ancestor, commit) {
      const r = await run("git", ["-C", repoRoot, "merge-base", "--is-ancestor", ancestor, commit], 15_000);
      return r.code === 0 ? true : r.code === 1 ? false : undefined;
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------------------------------

export type CheckStatus = "pass" | "fail" | "waived";

export interface PreflightCheck {
  readonly id: string;
  readonly required: unknown;
  readonly observed: unknown;
  readonly status: CheckStatus;
  readonly detail?: string;
}

export interface PreflightOptions {
  readonly serial: string;
  readonly precondition: CuttlefishVerificationPrecondition;
  readonly source: PreconditionProjection["source"];
  readonly packageName?: string;
  readonly focusComponent?: string;
  /**
   * Optional cross-check only. The commit is read from the installed APK's build record on the device; when this is
   * given it must agree with that record, and it never replaces it.
   */
  readonly apkCommit?: string;
  /** Explicit, recorded waiver for a run that is not a fresh-device bootstrap. */
  readonly notFreshBootstrap?: boolean;
}

export interface PreflightResult {
  readonly schema: string;
  readonly ok: boolean;
  readonly serial: string;
  readonly preconditionId: string;
  readonly vmId: string;
  readonly preconditionSource: PreconditionProjection["source"];
  readonly checks: readonly PreflightCheck[];
  readonly violations: readonly string[];
  readonly guards: {
    readonly flashesDevice: false;
    readonly wipesDevice: false;
    readonly entersCredential: false;
    readonly secretsRecorded: false;
    readonly screensRecorded: false;
  };
}

const SAFE_PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const SAFE_RELATIVE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;

function check(id: string, required: unknown, observed: unknown, pass: boolean, detail?: string): PreflightCheck {
  return { id, required, observed, status: pass ? "pass" : "fail", ...(detail ? { detail } : {}) };
}

export function parseCredentialType(dumpsys: string): string | undefined {
  const user0 = dumpsys.split(/\n\s*User 0\b/)[1];
  return user0 ? /CredentialType:\s*(\S+)/.exec(user0)?.[1] : undefined;
}

export interface ApkBuildIdentity {
  readonly commit?: string;
  readonly detail: string;
}

/** Parse assets/build-identity.json from the device. Anything but a clean, 40-hex commit for `pkg` yields no commit. */
export function parseBuildIdentity(text: string, pkg: string): ApkBuildIdentity {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { detail: "build record is not JSON (APK built before item 1301 or not by the Android build, build.py)" };
  }
  if (record === null || typeof record !== "object") return { detail: "build record is not an object" };
  if (record.schema !== BUILD_IDENTITY_SCHEMA) return { detail: `build record schema ${String(record.schema)}` };
  if (record.package !== pkg) return { detail: `build record is for ${String(record.package)}, not ${pkg}` };
  const commit = record.sourceCommit;
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) return { detail: "build record has no source commit" };
  if (record.sourceTreeClean !== true) {
    return { detail: `APK was built from a modified tree at ${commit}; the commit does not describe it` };
  }
  return { commit, detail: "from the installed APK's build record" };
}

/** Read the build record of the installed package: `pm path`, then `unzip -p` of the APK (both read-only). */
export async function readApkBuildIdentity(device: DeviceProbe, pkg: string): Promise<ApkBuildIdentity> {
  const pm = await device.shell(`pm path ${pkg}`);
  const paths = pm.output.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("package:")).map((l) => l.slice(8));
  const base = paths.find((p) => p.endsWith("/base.apk"));
  if (pm.code !== 0 || !base) return { detail: `pm path ${pkg}: not installed or unreadable` };
  if (!INSTALLED_APK_PATH.test(base) || base.includes("..")) return { detail: "pm path returned an unexpected APK path" };
  const unzip = await device.shell(`unzip -p ${base} ${BUILD_IDENTITY_ASSET}`);
  if (unzip.code !== 0) return { detail: `the installed APK has no ${BUILD_IDENTITY_ASSET} (built before item 1301?)` };
  return parseBuildIdentity(unzip.output, pkg);
}

export function parseFocus(dumpsysWindow: string): string | undefined {
  const line = dumpsysWindow.split("\n").find((l) => l.includes("mCurrentFocus="));
  return line ? /\s(\S+\/\S+?)\}/.exec(line)?.[1] : undefined;
}

/** Host name of an https:// origin, or undefined when it is not a plain DNS name (no IPs, ports or userinfo). */
export function httpsHostname(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return undefined;
  return SAFE_HOSTNAME.test(u.hostname) && /[A-Za-z]/.test(u.hostname) ? u.hostname : undefined;
}

export async function runPreflight(
  opts: PreflightOptions,
  device: DeviceProbe,
  host: HostProbe,
): Promise<PreflightResult> {
  const p = opts.precondition;
  const pkg = opts.packageName ?? DEFAULT_PACKAGE;
  const focus = opts.focusComponent ?? DEFAULT_FOCUS_COMPONENT;
  if (!SAFE_PACKAGE.test(pkg)) throw new Error(`unsafe package name ${pkg}`);
  if (!SAFE_RELATIVE_PATH.test(p.kikenSnapshotPath) || p.kikenSnapshotPath.includes("..")) {
    throw new Error(`unsafe snapshot path ${p.kikenSnapshotPath}`);
  }
  const checks: PreflightCheck[] = [];

  // (c) adb state. Without "device" no device-side check can be observed, so each one fails closed.
  const state = await device.adbState();
  const online = state === "device";
  checks.push(check("adb-state", "device", state || "unreachable", online));

  if (online) {
    // (a) No lock-screen credential. CredentialType NONE in dumpsys lock_settings; get-disabled is recorded only,
    // because it prints false on a device with no PIN (see the apex observation row).
    const ls = await device.shell("dumpsys lock_settings");
    const credentialType = ls.code === 0 ? parseCredentialType(ls.output) : undefined;
    const pinObserved = credentialType === undefined ? undefined : credentialType !== "NONE";
    const disabled = (await device.shell("locksettings get-disabled")).output.trim();
    checks.push(
      check("pin-configured", p.pinConfigured, pinObserved ?? "unknown", pinObserved === p.pinConfigured,
        `CredentialType ${credentialType ?? "unknown"}; locksettings get-disabled ${disabled || "unknown"}`),
    );

    // (b) user 0 state.
    const us = await device.shell("am get-started-user-state 0");
    const userState = /RUNNING_[A-Z_]+|BOOTING|SHUTDOWN|STOPPING/.exec(us.output)?.[0] ?? "unknown";
    checks.push(check("user-zero-state", p.userZeroState, userState, userState === p.userZeroState));

    // (d) vsock CID of this instance.
    let cid: number | undefined;
    let cidProp: string | undefined;
    for (const prop of VSOCK_CID_PROPS) {
      const v = (await device.shell(`getprop ${prop}`)).output.trim();
      if (/^\d+$/.test(v)) {
        cid = Number(v);
        cidProp = prop;
        break;
      }
    }
    checks.push(check("adb-proxy-vsock-cid", p.adbProxyVsockCid, cid ?? "unknown", cid === p.adbProxyVsockCid,
      cidProp ? `from ${cidProp}` : `none of ${VSOCK_CID_PROPS.join(", ")} set`));

    // (e) Home in front.
    const win = await device.shell("dumpsys window");
    const focused = parseFocus(win.output);
    checks.push(check("home-focused", focus, focused ?? "unknown", focused === focus));

    // (f) Kiken-Saito snapshot absent for a fresh-device bootstrap.
    if (p.kikenBootstrapRequiresAbsentSnapshot) {
      const ls2 = await device.shell(`run-as ${pkg} ls -d ${p.kikenSnapshotPath} 2>&1`);
      const absent = /No such file or directory/.test(ls2.output);
      const present = !absent && ls2.code === 0 && ls2.output.trim() === p.kikenSnapshotPath;
      const observed = absent ? "absent" : present ? "present" : "unknown";
      if (opts.notFreshBootstrap && observed !== "unknown") {
        checks.push({ id: "kiken-snapshot-absent", required: "absent", observed, status: "waived",
          detail: "--not-fresh-bootstrap: this run does not verify a fresh-device bootstrap" });
      } else {
        checks.push(check("kiken-snapshot-absent", "absent", observed, absent,
          observed === "unknown" ? `run-as ${pkg} failed: ${ls2.output.trim().slice(0, 200)}` : `${pkg}:${p.kikenSnapshotPath}`));
      }
    }
  } else {
    for (const id of ["pin-configured", "user-zero-state", "adb-proxy-vsock-cid", "home-focused", "kiken-snapshot-absent"]) {
      checks.push({ id, required: "observable", observed: "not-run", status: "fail", detail: `adb state ${state || "unreachable"}` });
    }
  }

  // APK built from main at or after the minimum commit. The commit comes from the installed APK itself (item 1301);
  // an operator's --apk-commit is only compared with it.
  const min = p.kikenBootstrapRequiresApkMainAtLeast;
  let apkOk = false;
  let apkDetail: string;
  let apkObserved: string = "unknown";
  if (opts.apkCommit !== undefined && !/^[0-9a-f]{7,40}$/.test(opts.apkCommit)) {
    apkDetail = "--apk-commit is not a hex commit id";
  } else if (!online) {
    apkDetail = `adb state ${state || "unreachable"}: the APK build record cannot be read`;
  } else {
    const identity = await readApkBuildIdentity(device, pkg);
    if (!identity.commit) {
      apkDetail = identity.detail;
    } else {
      apkObserved = identity.commit;
      if (opts.apkCommit && !identity.commit.startsWith(opts.apkCommit)) {
        apkDetail = `--apk-commit ${opts.apkCommit} disagrees with the APK build record ${identity.commit}`;
      } else {
        const anc = await host.isAncestor(min, identity.commit);
        apkOk = anc === true;
        apkDetail = `${identity.detail}; ${anc === undefined
          ? "git cannot resolve the commits; fetch origin main"
          : `${min} ${anc ? "is" : "is not"} an ancestor`}`;
      }
    }
  }
  checks.push(check("kiken-apk-main-at-least", min, apkObserved, apkOk, `${apkDetail}; ${p.kikenApkRequirementRef}`));

  // (g) Base snapshot / delta origin reachable (HTTPS only; probed from the host that runs the VM).
  const url = p.kikenBootstrapRequiresReachableHost;
  if (!/^https:\/\//.test(url)) {
    checks.push(check("kiken-reachable-host", url, "refused", false, "only https:// origins are probed"));
  } else {
    const r = await host.httpsReachable(url);
    checks.push(check("kiken-reachable-host", url, r.reachable ? "reachable" : "unreachable", r.reachable, `${r.detail}; probed from host`));
  }

  // (g') The same origin from inside the guest (item 1301): DNS and a TCP connect to port 443 from the device's own
  // network, since the bootstrap downloads from the device, not the host. `nc -z` sends no data.
  const hostname = httpsHostname(url);
  if (!hostname) {
    checks.push(check("kiken-reachable-host-device", url, "refused", false, "only https:// origins with a DNS name are probed"));
  } else if (!online) {
    checks.push(check("kiken-reachable-host-device", `${hostname}:443`, "not-run", false, `adb state ${state || "unreachable"}`));
  } else {
    const nc = await device.shell(`nc -z -w 10 ${hostname} 443`);
    const reachable = nc.code === 0;
    checks.push(check("kiken-reachable-host-device", `${hostname}:443`, reachable ? "reachable" : "unreachable", reachable,
      `${reachable ? "DNS and TCP connect" : nc.output.trim().slice(0, 200) || `nc exit ${nc.code}`}; probed from the device`));
  }

  const violations = checks.filter((c) => c.status === "fail").map((c) => c.id);
  return {
    schema: PREFLIGHT_SCHEMA,
    ok: violations.length === 0,
    serial: opts.serial,
    preconditionId: p.preconditionId,
    vmId: p.vmId,
    preconditionSource: opts.source,
    checks,
    violations,
    guards: { flashesDevice: false, wipesDevice: false, entersCredential: false, secretsRecorded: false, screensRecorded: false },
  };
}

// ---------------------------------------------------------------------------------------------------
// CLI and gate wiring
// ---------------------------------------------------------------------------------------------------

export interface PreflightArgs {
  device?: string;
  offline: boolean;
  precondition?: string;
  packageName?: string;
  focusComponent?: string;
  apkCommit?: string;
  notFreshBootstrap: boolean;
  syncPrecondition: boolean;
  checkPrecondition: boolean;
  apex?: string;
  apexRef?: string;
}

export function parsePreflightArgs(argv: readonly string[]): PreflightArgs {
  const a: PreflightArgs = { offline: false, notFreshBootstrap: false, syncPrecondition: false, checkPrecondition: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${arg} needs a value`);
      return v;
    };
    switch (arg) {
      case "--device": a.device = value(); break;
      case "--offline": a.offline = true; break;
      case "--precondition": a.precondition = value(); break;
      case "--package": a.packageName = value(); break;
      case "--focus": a.focusComponent = value(); break;
      case "--apk-commit": a.apkCommit = value(); break;
      case "--not-fresh-bootstrap": a.notFreshBootstrap = true; break;
      case "--sync-precondition": a.syncPrecondition = true; break;
      case "--check-precondition": a.checkPrecondition = true; break;
      case "--apex": a.apex = value(); break;
      case "--apex-ref": a.apexRef = value(); break;
      default: throw new Error(`unknown argument ${arg}`);
    }
  }
  if (a.offline && a.device) throw new Error("--offline and --device exclude each other");
  return a;
}

export async function preflightFromArgs(
  args: PreflightArgs,
  probes?: { device?: DeviceProbe; host?: HostProbe },
): Promise<PreflightResult> {
  const projection = loadPreconditionProjection();
  const serial = args.device ?? DEFAULT_SERIAL;
  return runPreflight(
    {
      serial,
      precondition: selectPrecondition(projection, args.precondition),
      source: projection.source,
      packageName: args.packageName,
      focusComponent: args.focusComponent,
      apkCommit: args.apkCommit,
      notFreshBootstrap: args.notFreshBootstrap,
    },
    probes?.device ?? adbDeviceProbe(serial),
    probes?.host ?? realHostProbe(),
  );
}

/**
 * Gate entry: a real-device run (`--device SERIAL`) runs the preflight first and stops on any violation.
 * An offline unit-test run must say so with `--offline`; with neither flag the gate refuses to run.
 */
export async function requireDevicePreflight(gate: string, argv: readonly string[]): Promise<"offline" | "device"> {
  if (argv.length === 0) {
    throw new Error(`${gate}: pass --device <serial> for a real-device run, or --offline for offline unit tests only`);
  }
  const args = parsePreflightArgs(argv);
  if (args.offline) {
    console.log(`${gate}: device preflight skipped (--offline: offline unit tests only, not a device verification)`);
    return "offline";
  }
  if (!args.device) throw new Error(`${gate}: pass --device <serial> for a real-device run, or --offline`);
  const result = await preflightFromArgs(args);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) throw new Error(`${gate}: device preflight failed: ${result.violations.join(", ")}`);
  return "device";
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parsePreflightArgs(argv);
  if (args.syncPrecondition || args.checkPrecondition) {
    if (!args.apex) throw new Error("--apex <network-awai-apex checkout> is required");
    const live = await buildProjectionFromApex(args.apex, args.apexRef);
    if (args.syncPrecondition) {
      writeFileSync(PRECONDITION_PROJECTION_PATH, `${JSON.stringify(live, null, 2)}\n`);
      console.log(`wrote ${path.relative(REPO_ROOT, PRECONDITION_PROJECTION_PATH)} from apex ${live.source.apexCommit}`);
      return 0;
    }
    const diffs = compareProjection(loadPreconditionProjection(), live);
    console.log(JSON.stringify({ upToDate: diffs.length === 0, apexCommit: live.source.apexCommit, diffs }, null, 2));
    return diffs.length === 0 ? 0 : 1;
  }
  if (args.offline) throw new Error("--offline only applies to the gates; the preflight itself always probes a device");
  const result = await preflightFromArgs(args);
  console.log(JSON.stringify(result, null, 2));
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`kiken-saito-device-preflight: ${(err as Error).message}`);
      process.exit(2);
    },
  );
}
