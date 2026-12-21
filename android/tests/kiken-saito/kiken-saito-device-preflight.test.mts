// codex:AWAI-4497 (Orca items 1289, 1301): Kiken-Saito real-device preflight with fake adb and host probes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  compareProjection,
  buildProjectionFromApex,
  type DeviceProbe,
  httpsHostname,
  parseBuildIdentity,
  type HostProbe,
  loadPreconditionProjection,
  parseCredentialType,
  parseFocus,
  preconditionsDigest,
  type PreconditionProjection,
  requireDevicePreflight,
  runPreflight,
  selectPrecondition,
} from "../../../scripts/ci/kiken-saito-device-preflight.mts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const projection = loadPreconditionProjection();
const precondition = selectPrecondition(projection, "cfv:awai-home-recovery-1273");

interface FakeDevice {
  state: string;
  credentialType: string;
  userState: string;
  cid: string;
  focus: string;
  snapshot: "absent" | "present" | "denied";
  /** Contents of assets/build-identity.json in the installed APK; null when the APK has none. */
  buildRecord: string | null;
  installed: boolean;
  deviceNet: boolean;
}

const APK_COMMIT = "abcdef12".padEnd(40, "0");
const APK_PATH = "/data/app/~~QB-4AUqiM4D-svJYM1uFsw==/network.awai.home-zZRK5BpGsqhkkV3s1tV3hA==/base.apk";
function record(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: "awai.android.build-identity.v1", package: "network.awai.home", versionCode: 1,
    sourceCommit: APK_COMMIT, sourceTreeClean: true, ...over,
  });
}

const GOOD: FakeDevice = {
  state: "device",
  credentialType: "NONE",
  userState: "RUNNING_UNLOCKED",
  cid: String(precondition.adbProxyVsockCid),
  focus: "network.awai.home/network.awai.home.HomeActivity",
  snapshot: "absent",
  buildRecord: record(),
  installed: true,
  deviceNet: true,
};

function fakeDevice(d: FakeDevice, seen: string[] = []): DeviceProbe {
  return {
    async adbState() {
      return d.state;
    },
    async shell(cmd) {
      seen.push(cmd);
      if (cmd === "dumpsys lock_settings") {
        return { code: 0, output: `User State:\n  User 0\n    Quality: 0\n    CredentialType: ${d.credentialType}\n` };
      }
      if (cmd === "locksettings get-disabled") return { code: 0, output: "false\n" };
      if (cmd === "am get-started-user-state 0") return { code: 0, output: `${d.userState}\n` };
      if (cmd === "getprop ro.boot.vsock_lights_cid") return { code: 0, output: `${d.cid}\n` };
      if (cmd.startsWith("getprop ")) return { code: 0, output: "\n" };
      if (cmd === "dumpsys window") {
        return { code: 0, output: `  mCurrentFocus=Window{76e7e6d u0 ${d.focus}}\n  mFocusedApp=x\n` };
      }
      if (cmd.startsWith("run-as network.awai.home ls -d files/kiken-saito")) {
        if (d.snapshot === "absent") return { code: 1, output: "ls: files/kiken-saito: No such file or directory\n" };
        if (d.snapshot === "present") return { code: 0, output: "files/kiken-saito\n" };
        return { code: 1, output: "run-as: package not debuggable: network.awai.home\n" };
      }
      if (cmd === "pm path network.awai.home") {
        return d.installed ? { code: 0, output: `package:${APK_PATH}\n` } : { code: 1, output: "" };
      }
      if (cmd === `unzip -p ${APK_PATH} assets/build-identity.json`) {
        return d.buildRecord === null
          ? { code: 11, output: "unzip: assets/build-identity.json: No such file\n" }
          : { code: 0, output: d.buildRecord };
      }
      if (cmd === "nc -z -w 10 yataverse.com 443") {
        return d.deviceNet ? { code: 0, output: "" } : { code: 1, output: "nc: yataverse.com:443: No address associated with hostname\n" };
      }
      throw new Error(`unexpected shell command ${cmd}`);
    },
  };
}

const reachableHost: HostProbe = {
  async httpsReachable() {
    return { reachable: true, detail: "HTTP 200" };
  },
  async isAncestor(ancestor, commit) {
    return ancestor === precondition.kikenBootstrapRequiresApkMainAtLeast && commit === APK_COMMIT;
  },
};

async function preflight(d: Partial<FakeDevice>, extra: { apkCommit?: string; notFreshBootstrap?: boolean; host?: HostProbe } = {}) {
  return runPreflight(
    {
      serial: "127.0.0.1:6520",
      precondition,
      source: projection.source,
      apkCommit: extra.apkCommit,
      notFreshBootstrap: extra.notFreshBootstrap,
    },
    fakeDevice({ ...GOOD, ...d }),
    extra.host ?? reachableHost,
  );
}

test("projection pins the apex CuttlefishVerificationPrecondition row and its digest", () => {
  assert.equal(projection.source.repository, "network-awai/network-awai-apex");
  assert.equal(projection.source.kotobaPath, "ontology/domains/awai-vm-cuttlefish-verification.kotoba");
  assert.match(projection.source.sourceSha256, /^[0-9a-f]{64}$/);
  assert.match(projection.source.apexCommit, /^[0-9a-f]{40}$/);
  assert.equal(preconditionsDigest(projection.preconditions), projection.preconditionsSha256);
  assert.equal(precondition.evidenceState, "precondition");
});

test("projection matches network-awai-apex when AWAI_APEX_DIR is given", async (t) => {
  const apex = process.env.AWAI_APEX_DIR;
  if (!apex) {
    t.skip("AWAI_APEX_DIR not set: apex comparison not run (run --check-precondition --apex <dir>)");
    return;
  }
  const live = await buildProjectionFromApex(apex, process.env.AWAI_APEX_REF ?? "origin/main");
  assert.deepEqual(compareProjection(projection, live), []);
});

test("rows are chosen by id; with several rows no id is refused", () => {
  assert.throws(() => selectPrecondition(projection), /precondition rows: pass --precondition/);
  const fresh = selectPrecondition(projection, "cfv:awai-home-fresh-1302");
  assert.equal(fresh.vmId, "awai-home-fresh-1302");
  assert.equal(fresh.adbProxyVsockCid, 44);
  assert.equal(selectPrecondition(projection, "awai-home-recovery-1273").adbProxyVsockCid, 43);
  assert.throws(() => selectPrecondition(projection, "cfv:nope"), /no CuttlefishVerificationPrecondition/);
});

test("a hand-edited projection is refused", () => {
  const edited: PreconditionProjection = {
    ...projection,
    preconditions: [{ ...precondition, adbProxyVsockCid: 42 }],
  };
  assert.notEqual(preconditionsDigest(edited.preconditions), projection.preconditionsSha256);
});

test("parsers read credential type and focused component", () => {
  assert.equal(parseCredentialType("User State:\n  User 0\n    CredentialType: PIN\n"), "PIN");
  assert.equal(parseCredentialType("nothing"), undefined);
  assert.equal(
    parseFocus("  mCurrentFocus=Window{76e7e6d u0 network.awai.home/network.awai.home.HomeActivity}\n"),
    "network.awai.home/network.awai.home.HomeActivity",
  );
  assert.equal(parseFocus("  mCurrentFocus=null\n"), undefined);
});

test("pass: every precondition holds", async () => {
  const seen: string[] = [];
  const r = await runPreflight(
    { serial: "127.0.0.1:6520", precondition, source: projection.source },
    fakeDevice(GOOD, seen),
    reachableHost,
  );
  assert.equal(r.ok, true, JSON.stringify(r.violations));
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.checks.map((c) => c.id), [
    "adb-state", "pin-configured", "user-zero-state", "adb-proxy-vsock-cid", "home-focused",
    "kiken-snapshot-absent", "kiken-apk-main-at-least", "kiken-reachable-host", "kiken-reachable-host-device",
  ]);
  // The APK commit comes from the device, not from an operator flag.
  const apk = r.checks.find((c) => c.id === "kiken-apk-main-at-least");
  assert.equal(apk?.observed, APK_COMMIT);
  assert.match(String(apk?.detail), /installed APK's build record/);
  assert.equal(r.guards.flashesDevice, false);
  assert.equal(r.guards.wipesDevice, false);
  // Read-only commands only.
  for (const cmd of seen) {
    assert.match(cmd, /^(dumpsys |locksettings get-disabled|am get-started-user-state|getprop |run-as \S+ ls -d |pm path |unzip -p |nc -z )/);
  }
});

test("violation: user 0 RUNNING_LOCKED", async () => {
  const r = await preflight({ userState: "RUNNING_LOCKED" });
  assert.equal(r.ok, false);
  assert.deepEqual(r.violations, ["user-zero-state"]);
});

test("violation: PIN configured", async () => {
  const r = await preflight({ credentialType: "PIN" });
  assert.deepEqual(r.violations, ["pin-configured"]);
});

test("violation: wrong vsock CID (the superseded proxy CID 42)", async () => {
  const r = await preflight({ cid: "42" });
  assert.deepEqual(r.violations, ["adb-proxy-vsock-cid"]);
  assert.equal(r.checks.find((c) => c.id === "adb-proxy-vsock-cid")?.observed, 42);
});

test("violation: unknown vsock CID fails closed", async () => {
  const r = await preflight({ cid: "" });
  assert.deepEqual(r.violations, ["adb-proxy-vsock-cid"]);
});

test("violation: Kiken-Saito snapshot present", async () => {
  const r = await preflight({ snapshot: "present" });
  assert.deepEqual(r.violations, ["kiken-snapshot-absent"]);
});

test("--not-fresh-bootstrap records a waiver instead of hiding the snapshot check", async () => {
  const r = await preflight({ snapshot: "present" }, { notFreshBootstrap: true });
  assert.equal(r.ok, true);
  assert.equal(r.checks.find((c) => c.id === "kiken-snapshot-absent")?.status, "waived");
});

test("violation: snapshot state unknown (run-as refused) fails closed even with the waiver", async () => {
  const r = await preflight({ snapshot: "denied" }, { notFreshBootstrap: true });
  assert.deepEqual(r.violations, ["kiken-snapshot-absent"]);
});

test("violation: Home not in front", async () => {
  const r = await preflight({ focus: "com.android.settings/.Settings" });
  assert.deepEqual(r.violations, ["home-focused"]);
});

test("violation: adb offline fails every device-side check", async () => {
  const r = await preflight({ state: "offline" });
  assert.equal(r.ok, false);
  assert.deepEqual(r.violations, [
    "adb-state", "pin-configured", "user-zero-state", "adb-proxy-vsock-cid", "home-focused", "kiken-snapshot-absent",
    "kiken-apk-main-at-least", "kiken-reachable-host-device",
  ]);
});

test("violation: APK build record missing, foreign, dirty or older than the minimum", async () => {
  const v = async (d: Partial<FakeDevice>, extra: { apkCommit?: string } = {}) => (await preflight(d, extra)).violations;
  assert.deepEqual(await v({ buildRecord: null }), ["kiken-apk-main-at-least"]);
  assert.deepEqual(await v({ installed: false }), ["kiken-apk-main-at-least"]);
  assert.deepEqual(await v({ buildRecord: "not json" }), ["kiken-apk-main-at-least"]);
  assert.deepEqual(await v({ buildRecord: record({ sourceTreeClean: false }) }), ["kiken-apk-main-at-least"]);
  assert.deepEqual(await v({ buildRecord: record({ package: "network.awai.store" }) }), ["kiken-apk-main-at-least"]);
  assert.deepEqual(await v({ buildRecord: record({ sourceCommit: "0123abcd".padEnd(40, "0") }) }), ["kiken-apk-main-at-least"]);
});

test("--apk-commit is a cross-check only: it cannot replace or override the device record", async () => {
  assert.equal((await preflight({}, { apkCommit: "abcdef12" })).ok, true);
  assert.deepEqual((await preflight({}, { apkCommit: "0123abcd" })).violations, ["kiken-apk-main-at-least"]);
  assert.deepEqual((await preflight({ buildRecord: null }, { apkCommit: "abcdef12" })).violations, ["kiken-apk-main-at-least"]);
  assert.deepEqual((await preflight({}, { apkCommit: "nothex" })).violations, ["kiken-apk-main-at-least"]);
});

test("parseBuildIdentity and httpsHostname refuse anything unexpected", () => {
  assert.equal(parseBuildIdentity(record(), "network.awai.home").commit, APK_COMMIT);
  assert.equal(parseBuildIdentity(record({ schema: "x" }), "network.awai.home").commit, undefined);
  assert.equal(parseBuildIdentity(record({ sourceCommit: "abc" }), "network.awai.home").commit, undefined);
  assert.equal(parseBuildIdentity("null", "network.awai.home").commit, undefined);
  assert.equal(httpsHostname("https://yataverse.com"), "yataverse.com");
  assert.equal(httpsHostname("http://yataverse.com"), undefined);
  assert.equal(httpsHostname("https://127.0.0.1"), undefined);
  assert.equal(httpsHostname("https://yataverse.com:8443"), undefined);
  assert.equal(httpsHostname("https://a;b.com"), undefined);
});

test("violation: yataverse.com unreachable from the device even when the host reaches it", async () => {
  const r = await preflight({ deviceNet: false });
  assert.deepEqual(r.violations, ["kiken-reachable-host-device"]);
  assert.match(String(r.checks.find((c) => c.id === "kiken-reachable-host-device")?.detail), /probed from the device/);
});

test("violation: yataverse.com unreachable", async () => {
  const host: HostProbe = { ...reachableHost, async httpsReachable() { return { reachable: false, detail: "timeout" }; } };
  const r = await preflight({}, { host });
  assert.deepEqual(r.violations, ["kiken-reachable-host"]);
});

test("gates: no silent skip; --offline is explicit; --device runs the preflight", async () => {
  await assert.rejects(requireDevicePreflight("g", []), /--device <serial>.*--offline/);
  await assert.rejects(requireDevicePreflight("g", ["--offline", "--device", "x"]), /exclude each other/);
  assert.equal(await requireDevicePreflight("g", ["--offline"]), "offline");
});

test("CLI: preflight exits non-zero against an unreachable device", () => {
  // A serial nothing listens on; adb either reports it unreachable or is absent. Both must fail closed.
  let code = 0;
  try {
    execFileSync(
      process.execPath,
      ["scripts/ci/kiken-saito-device-preflight.mts", "--device", "127.0.0.1:1", "--apk-commit", "abcdef12"],
      { cwd: REPO_ROOT, stdio: "pipe", env: { ...process.env, ADB: path.join(REPO_ROOT, "does-not-exist-adb") } },
    );
  } catch (err) {
    code = (err as { status: number }).status;
  }
  assert.notEqual(code, 0);
});
