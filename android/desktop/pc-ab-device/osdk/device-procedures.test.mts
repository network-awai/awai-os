// Tests of device-procedures.mts (codex:osdk-device-ops): target classes, parameter allowlists, VALIDATE_ONLY ->
// VALIDATE_AND_EXECUTE receipts bound to scripts and device facts, DeviceActionRun audit rows, and the fleet server
// procedures. Fakes only: nothing here reaches adb, a device, the network or an OSDK server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { classOf } from "./adb-serial.mts";
import type { CometBackend } from "./comet.mts";
import { adbPort, execute as executeAction, seed, validate as validateAction, type DevicePort, type DeviceSeed } from "./device-ops.mts";
import {
  DEVICE_PROCEDURE_NAMES, INSTALLER_AUTORUNS, PROCEDURES, REPO_ROOT, STANDARD_APP_PACKAGES, assessHomeRoleMigration, cli, execute, parseWagaraOverlays, realPort, runFunction, validate,
  type ProcedurePort, type Step,
} from "./device-procedures.mts";
import { TEST_CREDENTIAL_SERVICE, testCredentialValue } from "./test-credential.mts";
import { FleetError, Journal, act, main as fleetMain, type Writer } from "./fleet-ops.mts";

const T0 = "2026-12-19T06:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const DEVICE = "7735hs-609cbf";
const ENDPOINT = "10.10.10.31:37123";

const writer = (): Writer & { dir: string } => {
  const dir = mkdtempSync(path.join(tmpdir(), "device-procedures-"));
  return { journal: new Journal(dir), mirror: async () => "local:test", dir };
};
const fakePort = (calls: Step[], out: (s: Step) => string = () => "", scripts: Record<string, string> = {}, apkPackages: Record<string, string> = {}): ProcedurePort => ({
  run: (s) => (calls.push(s), { ok: true, status: 0, stdout: out(s), stderr: "" }),
  mkdir: (p) => (calls.push({ cmd: "mkdir", args: [p] }), { ok: true, detail: p }),
  apkPackage: (p) => apkPackages[p],
  sha256File: (p) => scripts[p] ?? "a".repeat(64),
  readFile: (p) => (p.endsWith(".sh") ? "# Do not edit; change the fleet file and regenerate.\n" : undefined),
  spawnDetached: (st) => (calls.push(st), { ok: true, pid: 4242, detail: "started pid 4242" }),
});

async function withDevice(device: Record<string, unknown> = {}, adb: "confirmed" | "unavailable" = "confirmed") {
  const w = writer();
  await fleetMain(["register-unit", "--unit", DEVICE, "--mac", "0c:47:a9:60:9c:bf", "--pxe-address", "10.77.0.31"], { writer: w });
  await seed(w, JSON.parse(readFileSync(new URL("./device-ops.json", import.meta.url), "utf8")).devices as DeviceSeed[]);
  await act(w, "update-device", { deviceId: DEVICE, updateEngineStatus: "UPDATE_STATUS_IDLE", readbackAt: T0, ...device });
  await act(w, "update-control-path", { pathId: `${DEVICE}.wifi-adb`, availability: adb, observedAt: T0, endpoint: ENDPOINT });
  return w;
}

test("the ontology lists the executor's procedures", () => {
  const source = readFileSync(new URL("./device-ops-ontology.mts", import.meta.url), "utf8");
  const list = JSON.parse(/export const DEVICE_PROCEDURE_NAMES = (\[[^\]]*\])/.exec(source)![1].replace(/,(\s*\])/g, "$1"));
  assert.deepEqual(list, DEVICE_PROCEDURE_NAMES);
});

test("every procedure's scripts and autoruns exist in the tree", () => {
  const port = realPort();
  for (const p of Object.values(PROCEDURES)) for (const s of p.scripts ?? []) assert.ok(port.sha256File(s), s);
  for (const f of Object.values(INSTALLER_AUTORUNS)) assert.match(port.readFile(f) ?? "", /Do not edit; change the (fleet|device) file and regenerate/, f);
});

test("serial classes: emulator, loopback VM, and everything else is a device", () => {
  assert.equal(classOf("emulator-5586"), "emulator");
  assert.equal(classOf("127.0.0.1:15585"), "local-vm");
  assert.equal(classOf("localhost:6520"), "local-vm");
  assert.equal(classOf("10.77.0.2:5555"), "device");
  assert.equal(classOf("MADEUPSERIAL0042"), "device");
});

test("a Function on an unregistered device serial is refused before any command runs", () => {
  const calls: Step[] = [];
  assert.throws(() => runFunction({ port: fakePort(calls), now: () => at(1) }, "home-role", "10.10.10.31:5555", undefined, {}), /device-target-needs-registered-device/);
  assert.throws(() => runFunction({ port: fakePort(calls), now: () => at(1) }, "store-install-permission", "emulator-5554", undefined, {}), /NOT_A_FUNCTION|changes state/);
  assert.equal(calls.length, 0);
});

test("a read-only Function runs fixed argument vectors on the confirmed endpoint of a registered device", async () => {
  const w = await withDevice();
  const calls: Step[] = [];
  const r = runFunction({ writer: w, port: fakePort(calls), now: () => at(5) }, "nvme-handoff-readback", ENDPOINT, DEVICE, {});
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0].args, ["devices", "-l"]);
  assert.ok(calls.slice(1).every((c) => c.cmd === "adb" && c.args[0] === "-s" && c.args[1] === ENDPOINT));
  // another endpoint than the confirmed one, or a stale path, is refused
  assert.throws(() => runFunction({ writer: w, port: fakePort([]), now: () => at(5) }, "home-role", "10.10.10.99:5555", DEVICE, {}), /no-confirmed-adb-path-at/);
  assert.throws(() => runFunction({ writer: w, port: fakePort([]), now: () => at(45) }, "home-role", ENDPOINT, DEVICE, {}), /no-confirmed-adb-path-at/);
});

test("installer-autorun names the PXE autorun scripts and reads them without running them", () => {
  const calls: Step[] = [];
  const r = runFunction({ port: fakePort(calls), now: () => at(0) }, "installer-autorun", undefined, undefined, { unit: "lab-6600h-1.factory-v4-lab" });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 0);
  assert.match(r.results[0].stdout, /"generated":true/);
  assert.throws(() => runFunction({ port: fakePort([]) }, "installer-autorun", undefined, undefined, { unit: "other" }), /param-not-allowed:unit/);
});

test("Action: VALIDATE_ONLY records the run; VALIDATE_AND_EXECUTE needs its receipt and records the outcome", async () => {
  const w = writer();
  const calls: Step[] = [];
  const ctx = { writer: w, port: fakePort(calls, () => "INSTRUMENTATION_CODE: -1"), now: () => at(0), history: w.dir };
  const v = await validate(ctx, "store-scheduler-instrumentation", "emulator-5574", undefined, { api: "33" }, { runId: "store-1" });
  assert.equal(v.decision, "allow-validate-only");
  assert.equal(calls.length, 0);
  const row = w.journal.objects().get("DeviceActionRun")!.get("store-1")!;
  assert.equal(row.actionName, "procedure:store-scheduler-instrumentation");
  assert.equal(row.state, "validated");
  await assert.rejects(execute(ctx, "store-1", "b".repeat(64), "owner:test"), /validate-receipt-missing-or-stale/);
  assert.equal(calls.length, 0);
  assert.equal(w.journal.objects().get("DeviceActionRun")!.get("store-1")!.state, "refused");

  const v2 = await validate(ctx, "store-scheduler-instrumentation", "emulator-5574", undefined, { api: "33" }, { runId: "store-2" });
  const done = await execute(ctx, "store-2", v2.receipt, "owner:test");
  assert.equal(done.state, "done");
  assert.deepEqual(calls[0].args, ["-s", "emulator-5574", "shell", "am", "instrument", "-w", "-e", "disposable", "true", "-e", "api", "33", "network.awai.tests/.StoreSchedulerInstrumentation"]);
  const fin = w.journal.objects().get("DeviceActionRun")!.get("store-2")!;
  assert.equal(fin.state, "done");
  assert.match(String(fin.evidenceSha256), /^[0-9a-f]{64}$/);
  await assert.rejects(execute(ctx, "store-2", v2.receipt, "owner:test"), /NOT_VALIDATED/);
});

test("a missing instrumentation success marker fails the run", async () => {
  const w = writer();
  const calls: Step[] = [];
  const ctx = { writer: w, port: fakePort(calls, () => "INSTRUMENTATION_CODE: 0"), now: () => at(0), history: w.dir };
  const v = await validate(ctx, "device-ontology-probe-run", "emulator-5586", undefined, {}, { runId: "probe-1" });
  const r = await execute(ctx, "probe-1", v.receipt, "owner:test");
  assert.equal(r.state, "failed");
  assert.equal(calls.length, 4); // wifi, data, install, the ABSENT instrument; stops there
});

test("a changed script after VALIDATE_ONLY invalidates the receipt", async () => {
  const w = writer();
  const scripts: Record<string, string> = {};
  const ctx = { writer: w, port: fakePort([], () => "", scripts), now: () => at(0), history: w.dir };
  const v = await validate(ctx, "device-ontology-probe-build", undefined, undefined, {}, { runId: "build-1" });
  assert.equal(v.decision, "allow-validate-only");
  scripts["android/spikes/device-ontology/build-android-probe.py"] = "c".repeat(64);
  await assert.rejects(execute(ctx, "build-1", v.receipt, "owner:test"), /validate-receipt-missing-or-stale/);
});

test("targets and parameters fail closed", async () => {
  const w = writer();
  const ctx = { writer: w, port: fakePort([]), now: () => at(0), history: w.dir };
  const refused = async (name: string, serial: string | undefined, p: Record<string, string>, re: RegExp) => {
    const v = await validate(ctx, name, serial, undefined, p);
    assert.equal(v.decision, "fail-closed-block", name);
    assert.match(v.reasons.join(","), re);
  };
  await refused("device-ontology-probe-run", "127.0.0.1:6520", {}, /target-class-not-allowed:local-vm/);
  await refused("store-scheduler-instrumentation", "emulator-5554", { api: "33; reboot" }, /param:api/);
  await refused("nearby-probe-op", "emulator-5554", { op: "wipe" }, /param-not-allowed:op=wipe/);
  await refused("qa-device-run", "emulator-5574", { mode: "owned-emulator", manifest: "../../etc/passwd", model: "/q.gguf" }, /param:manifest/);
  await refused("qa-device-run", "emulator-5574", { mode: "physical-6600h", manifest: "/m.json", model: "/q.gguf" }, /physical-6600h-needs-device/);
  await refused("store-install-permission", "emulator-5554", { extra: "1" }, /unknown-param:extra/);
  await refused("device-ontology-probe-build", "emulator-5554", {}, /target-class-not-allowed:emulator/);
  await refused("home-role", "emulator-5554", {}, /read-only-procedure-is-a-function/);
  await refused("no-such", "emulator-5554", {}, /unknown-procedure/);
});

test("a hardware serial is recorded only as sha256; VM serials and network endpoints stay readable", async () => {
  const w = await withDevice(), ctx = { writer: w, port: fakePort([]), now: () => at(1), history: w.dir };
  const serial = "MADEUPSERIAL0042";
  for (const [s, device] of [[serial, undefined], [serial, DEVICE], [`adb-${serial}-AbCdEf._adb-tls-connect._tcp`, DEVICE]] as const) {
    const v = await validate(ctx, "store-scheduler-instrumentation", s, device, { api: "33" });
    assert.equal(v.decision, "fail-closed-block");
    assert.equal(JSON.stringify(v).includes(serial), false, "result");
  }
  const journal = readFileSync(w.journal.file, "utf8");
  assert.equal(journal.includes(serial), false, "journal");
  assert.ok(journal.includes(`sha256:${createHash("sha256").update(serial).digest("hex")}`));
  assert.throws(() => runFunction(ctx, "home-role", serial, DEVICE, {}), (e: Error) => !e.message.includes(serial));
  await validate(ctx, "store-install-permission", "emulator-5554", undefined, {});
  assert.ok(readFileSync(w.journal.file, "utf8").includes("emulator:emulator-5554"));
});

test("a failed input of a credential leaves no trace of the value in the result or the journal", async () => {
  // The real adb port, with a program in place of adb that fails, and a made-up value.
  const dir = mkdtempSync(path.join(tmpdir(), "adb-fails-")), made = "8642097531", before = process.env.AWAI_ADB;
  writeFileSync(path.join(dir, "adb"), `#!${process.execPath}\nconsole.error(process.argv.join(" ")); process.exit(1);\n`, { mode: 0o755 });
  process.env.AWAI_ADB = path.join(dir, "adb");
  try {
    let text = "";
    try { text = JSON.stringify(adbPort.inputText("192.0.2.10:5555", made)); } catch (error) { text = String((error as Error).message); }
    assert.equal(text.includes(made), false, "the adb port repeats the value");
    assert.match(text, /"ok":false/);
  } finally { if (before === undefined) delete process.env.AWAI_ADB; else process.env.AWAI_ADB = before; }
  // Both ways to send it, with a transport whose error repeats what it was given. Only true or false is asserted, so a failure prints no value.
  for (const via of ["adb", "comet"] as const) {
    const w = await withDevice();
    await act(w, "update-control-path", { pathId: `${DEVICE}.comet-hid`, availability: "confirmed", observedAt: T0, endpoint: "glkvm.local" });
    let given = "";
    const fail = (v: string): never => { given = v; throw new Error(`command failed: type ${v}`); };
    const port = {
      mdnsServices: () => [], userState: () => ({ ok: true, state: "RUNNING_LOCKED", detail: "" }), inputKey: () => ({ ok: true, detail: "key" }), inputText: (_e: string, v: string) => fail(v),
      windowState: () => ({ ok: true, keyguardShowing: true, screenOn: true, detail: "" }),
    } as unknown as DevicePort;
    const comet = { info: () => ({ reachable: true, hidOnline: true, keyboardOnline: true, atxEnabled: false, detail: "" }), wake: () => {}, key: () => {}, snapshot: () => "a".repeat(64), type: fail } as unknown as CometBackend;
    const ctx = { writer: w, port, comet, now: () => at(1), sleep: () => {}, evidenceDir: dir, credentialValue: () => made } as unknown as Parameters<typeof executeAction>[0];
    const v = await validateAction(ctx, "unlock-device", DEVICE, { runId: `leak-${via}`, params: { via } });
    let out = "";
    try { out = JSON.stringify(await executeAction(ctx, `leak-${via}`, v.receipt, "x")); } catch (error) { out = String(error); }
    assert.equal(given === made, true, `${via}: the credential step ran with the value from the store`);
    assert.equal(out.includes(made), false, `${via}: result`);
    assert.equal(readFileSync(w.journal.file, "utf8").includes(made), false, `${via}: journal`);
    // Without an entry in the store nothing is typed and the run says so by reference.
    given = "";
    const none = { ...ctx, credentialValue: () => undefined };
    const v2 = await validateAction(none, "unlock-device", DEVICE, { runId: `none-${via}`, params: { via } });
    const r2 = await executeAction(none, `none-${via}`, v2.receipt, "x");
    assert.equal(r2.state, "failed");
    assert.match(JSON.stringify(r2), /no value for 7735hs-609cbf\.test-pin/);
    assert.equal(given, "", `${via}: nothing typed`);
  }
});

test("a test credential is in the keychain only: read by reference, and every failure reads as no value", () => {
  const ref = "7735hs-609cbf.test-pin", made = "8642097531", calls: string[][] = [];
  assert.equal(testCredentialValue(ref, (c, a) => (calls.push([c, ...a]), `${made}\n`)), made);
  assert.deepEqual(calls, [["/usr/bin/security", "find-generic-password", "-s", TEST_CREDENTIAL_SERVICE, "-a", ref, "-w"]]);
  assert.equal(testCredentialValue(ref, () => { throw new Error(made); }), undefined);
  for (const bad of ["", "12", "12ab", "1234 5678", "1234;id", "1234\n5678"]) assert.equal(testCredentialValue(ref, () => bad), undefined);
  for (const other of ["", "x", "-w", "a b.test-pin", "7735hs-609cbf.token"]) assert.equal(testCredentialValue(other, () => assert.fail("read")), undefined);
  // The code names the credential and holds no value next to it.
  const code = readFileSync(new URL("./device-ops.mts", import.meta.url), "utf8");
  assert.equal(/test-pin"\s*:\s*"/.test(code), false);
});

test("a state-changing procedure on a device refuses while update_engine is not idle (an OTA is being applied)", async () => {
  const w = await withDevice({ updateEngineStatus: "UPDATE_STATUS_DOWNLOADING" });
  const ctx = { writer: w, port: fakePort([]), now: () => at(5), history: w.dir };
  const v = await validate(ctx, "store-install-permission", ENDPOINT, DEVICE, {});
  assert.equal(v.decision, "fail-closed-block");
  assert.match(v.reasons.join(","), /update-engine-not-idle:UPDATE_STATUS_DOWNLOADING/);
  const ok = await withDevice();
  const v2 = await validate({ ...ctx, writer: ok, history: ok.dir }, "store-install-permission", ENDPOINT, DEVICE, {});
  assert.equal(v2.decision, "allow-validate-only");
  // a readback after VALIDATE_ONLY changes the bound facts: the receipt no longer matches
  await act(ok, "update-device", { deviceId: DEVICE, updateEngineStatus: "UPDATE_STATUS_IDLE", readbackAt: at(4) });
  await assert.rejects(execute({ ...ctx, writer: ok, history: ok.dir }, v2.runId, v2.receipt, "owner:test"), /validate-receipt-missing-or-stale/);
});


test("CLI: list, and execute without a history refuses", async () => {
  const list = (await cli(["list"], { port: fakePort([]) })) as Array<{ name: string; kind: string }>;
  assert.equal(list.length, DEVICE_PROCEDURE_NAMES.length);
  assert.ok(list.some((p) => p.kind === "function") && list.some((p) => p.kind === "action"));
  const saved = process.env.AWAI_FLEET_HISTORY;
  delete process.env.AWAI_FLEET_HISTORY;
  try {
    await assert.rejects(cli(["validate", "--procedure", "store-install-permission", "--serial", "emulator-5554"], { port: fakePort([]) }), (e: unknown) => e instanceof FleetError && /history/.test((e as Error).message));
  } finally { if (saved !== undefined) process.env.AWAI_FLEET_HISTORY = saved; }
});

test("fleet server: start is an Action (detached, fixed argv, no shell); status, device file and probe are Functions", async () => {
  const w = writer();
  const calls: Step[] = [];
  const ctx = { writer: w, port: fakePort(calls, () => "{}"), now: () => at(0), history: w.dir };
  const p = { fleet: "android/desktop/pc-ab-device/devices/fleets/7735hs-fleet-1.json", state: "/srv/fleet/state", images: "/srv/fleet/images", listen: "10.10.10.22:8777", log: "/srv/fleet/server.log" };
  const v = await validate(ctx, "fleet-server-start", undefined, undefined, p, { runId: "fleet-1" });
  assert.equal(v.decision, "allow-validate-only");
  assert.deepEqual(Object.keys(v.scripts).sort(), ["android/desktop/pc-ab-device/gen-device-json.py", "android/desktop/pc-ab-device/lab/fleet-server.py"]);
  const r = await execute(ctx, "fleet-1", v.receipt, "owner:test");
  assert.equal(r.state, "done");
  assert.equal(calls[0].detachedLog, "/srv/fleet/server.log");
  assert.deepEqual(calls[0].args.slice(0, 3), ["-I", "android/desktop/pc-ab-device/lab/fleet-server.py", p.fleet]);
  const bad = await validate(ctx, "fleet-server-start", undefined, undefined, { ...p, fleet: "/etc/fleet.json", "pxe-pid": "/run/d.pid" });
  assert.match(bad.reasons.join(","), /param:fleet/);
  const bad2 = await validate(ctx, "fleet-server-start", undefined, undefined, { ...p, "pxe-pid": "/run/d.pid" });
  assert.match(bad2.reasons.join(","), /pxe-pid-needs-pxe-hosts/);

  const st = runFunction({ port: fakePort(calls, () => "[]") }, "fleet-server-status", undefined, undefined, { listen: "10.10.10.22:8777" });
  assert.equal(st.ok, true);
  assert.deepEqual(calls[calls.length - 1].args, ["-fsS", "--max-time", "10", "http://10.10.10.22:8777/status"]);
  assert.throws(() => runFunction({ port: fakePort([]) }, "fleet-server-status", undefined, undefined, { listen: "evil.example:80" }), /param:listen/);

  runFunction({ port: fakePort(calls) }, "unit-device-json", undefined, undefined, { probe: "/tmp/u.probe.json", id: "7735hs-new", reference: "android/desktop/pc-ab-device/devices/7735hs-609cbf.json" });
  assert.equal(calls[calls.length - 1].args[1], "android/desktop/pc-ab-device/gen-device-json.py");
  assert.throws(() => runFunction({ port: fakePort([]) }, "unit-device-json", undefined, undefined, { probe: "/tmp/u.json", id: "x1", reference: "android/desktop/pc-ab-device/devices/a.json", lan: "10.10.10.31/24" }), /installer-from-and-lan-go-together/);

  runFunction({ port: fakePort(calls) }, "probe-unit-tree", undefined, undefined, { "probe-root": "/tmp/fake-tree" });
  assert.deepEqual(calls[calls.length - 1].env, { PROBE_ROOT: "/tmp/fake-tree" });
  assert.throws(() => runFunction({ port: fakePort([]) }, "probe-unit-tree", undefined, undefined, {}), /missing-param:probe-root/);
});

test("AWAI-4477 acceptance helpers: accessibility and RECORD_AUDIO are fixed Actions with readback Functions", async () => {
  const w = writer();
  const calls: Step[] = [];
  const ctx = { writer: w, port: fakePort(calls), now: () => at(0), history: w.dir };
  const service = "network.itonami.app/.ScreenNavigationService";
  const v = await validate(ctx, "enable-accessibility-service", "emulator-5554", undefined, { service }, { runId: "acc-1" });
  assert.equal(v.decision, "allow-validate-only");
  const done = await execute(ctx, "acc-1", v.receipt, "owner:item-1317");
  assert.equal(done.state, "done");
  assert.deepEqual(calls[0].args, ["-s", "emulator-5554", "shell", "settings", "put", "secure", "enabled_accessibility_services", service]);
  assert.deepEqual(calls[1].args, ["-s", "emulator-5554", "shell", "settings", "put", "secure", "accessibility_enabled", "1"]);
  const bad = await validate(ctx, "enable-accessibility-service", "emulator-5554", undefined, { service: "com.evil/.X" });
  assert.match(bad.reasons.join(","), /param-not-allowed:service/);

  const v2 = await validate(ctx, "grant-record-audio", "emulator-5554", undefined, {}, { runId: "mic-1" });
  assert.equal(v2.decision, "allow-validate-only");
  const done2 = await execute(ctx, "mic-1", v2.receipt, "owner:item-1317");
  assert.equal(done2.state, "done");
  assert.deepEqual(calls[2].args, ["-s", "emulator-5554", "shell", "pm", "grant", "network.itonami.app", "android.permission.RECORD_AUDIO"]);
  assert.deepEqual(calls[3].args, ["-s", "emulator-5554", "shell", "cmd", "appops", "set", "network.itonami.app", "RECORD_AUDIO", "allow"]);

  const st = runFunction({ port: fakePort(calls) }, "accessibility-state", "emulator-5554", undefined, {});
  assert.equal(st.ok, true);
  assert.deepEqual(calls[4].args, ["-s", "emulator-5554", "shell", "settings", "get", "secure", "enabled_accessibility_services"]);
  const mic = runFunction({ port: fakePort(calls) }, "record-audio-state", "emulator-5554", undefined, {});
  assert.equal(mic.ok, true);
  const diag = runFunction({ port: fakePort(calls) }, "updater-diagnostics", "emulator-5554", undefined, {});
  assert.equal(diag.ok, true);
  const audioIn = runFunction({ port: fakePort(calls) }, "audio-input-state", "emulator-5554", undefined, {});
  assert.equal(audioIn.ok, true);
  const badDiag = await validate(ctx, "updater-diagnostics", "emulator-5554", undefined, {});
  assert.match(badDiag.reasons.join(","), /read-only-procedure-is-a-function/);
  const badAudio = await validate(ctx, "audio-input-state", "emulator-5554", undefined, {});
  assert.match(badAudio.reasons.join(","), /read-only-procedure-is-a-function/);
});

test("installer-console-diagnostics: a HumanStep with the exact console commands, then the signal, then the agent.py check", async () => {
  const w = writer();
  const calls: Step[] = [];
  const shown: unknown[] = [];
  const waited: string[] = [];
  const port: ProcedurePort = {
    ...fakePort(calls, () => '{"ok": true, "problems": []}'),
    announce: (h) => shown.push(h),
    waitForFile: (f, ms) => (waited.push(`${f}:${ms}`), true),
  };
  const ctx = { writer: w, port, now: () => T0 };
  const params = { "target-disk": "nvme1n1", "support-mount": "/Volumes/awai-support", "wait-minutes": "30" };
  const v = await validate(ctx, "installer-console-diagnostics", undefined, undefined, params, { runId: "diag-1" });
  assert.equal(v.decision, "allow-validate-only", v.reasons.join(","));
  const human = JSON.parse(v.steps[0].args[0]);
  assert.equal(v.steps[0].cmd, "human-step");
  assert.deepEqual(human.commands, [
    "installer=/run/archiso/bootmnt/awai/installer/agent.py", 'python3 "$installer" targets', 'python3 "$installer" review nvme1n1',
    "umask 077", 'python3 "$installer" export > /mnt/approved-support/diagnostics.json',
  ]);
  assert.deepEqual(human.completionSignal, { kind: "file-appears", match: "/Volumes/awai-support/diagnostics.json" });
  assert.ok(Object.keys(v.scripts).includes("android/desktop/pc-ab-device/installer/agent.py"), "the receipt binds agent.py");
  const r = await execute(ctx, "diag-1", v.receipt, "AWAI-1336");
  assert.equal(r.state, "done");
  assert.equal(shown.length, 1);
  assert.deepEqual(waited, ["/Volumes/awai-support/diagnostics.json:1800000"]);
  assert.equal(calls[0].args[3], "/Volumes/awai-support/diagnostics.json");
  // No signal: the run fails and the check never runs.
  const calls2: Step[] = [];
  const ctx2 = { writer: w, port: { ...fakePort(calls2), announce: () => {}, waitForFile: () => false }, now: () => T0 };
  const v2 = await validate(ctx2, "installer-console-diagnostics", undefined, undefined, params, { runId: "diag-2" });
  assert.equal((await execute(ctx2, "diag-2", v2.receipt, "AWAI-1336")).state, "failed");
  assert.equal(calls2.length, 0);
  // A device name outside nvme*n* and a target serial are refused.
  assert.equal((await validate(ctx, "installer-console-diagnostics", undefined, undefined, { ...params, "target-disk": "sda" }, { runId: "diag-3" })).decision, "fail-closed-block");
  assert.equal((await validate(ctx, "installer-console-diagnostics", "emulator-5554", undefined, params, { runId: "diag-4" })).decision, "fail-closed-block");
});

test("installer-diagnostics-verify checks an export with agent.py's own event filter", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "installer-diag-"));
  const schema = execFileSync("python3", ["-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import diagnostics; print(diagnostics.SCHEMA)", path.join(REPO_ROOT, "android/desktop/pc-ab-device/installer")], { encoding: "utf8" }).trim();
  const good = path.join(dir, "good.json"), bad = path.join(dir, "bad.json");
  writeFileSync(good, JSON.stringify({ schema: "awai.installer.diagnostics.v1", status: { source: "local-installer", state: { state: "idle" } }, events: [{ schema, medium: "usb", at: 5, stage: "started" }], dropped: false, available: true }));
  writeFileSync(bad, JSON.stringify({ schema: "awai.installer.diagnostics.v1", status: {}, events: [{ schema: "x", stage: "started", serial: "S123" }], dropped: false, available: true }));
  const ctx = { port: realPort() };
  assert.equal(runFunction(ctx, "installer-diagnostics-verify", undefined, undefined, { file: good }).ok, true);
  const r = runFunction(ctx, "installer-diagnostics-verify", undefined, undefined, { file: bad });
  assert.equal(r.ok, false);
  assert.match(r.results[0].stdout, /events-outside-agent-schema/);
});

test("generic standard-app procedures: allowlisted local-vm install, status, launch, screenshot and screen record", async () => {
  const w = writer();
  const calls: Step[] = [];
  const sha = "b".repeat(64);
  const apk = ".agent-output/apps/burauza-debug.apk";
  const scripts: Record<string, string> = { [apk]: sha };
  const apkPackages: Record<string, string> = { [apk]: "network.awai.burauza" };
  const out = (s: Step) => s.args.includes("dumpsys") && s.args.includes("activities")
    ? "mResumedActivity: ActivityRecord{1 u0 network.awai.burauza/.MainActivity t1}"
    : s.args.includes("pm") ? "package:/data/app/network.awai.burauza/base.apk" : "";
  const ctx = { writer: w, port: fakePort(calls, out, scripts, apkPackages), now: () => at(0), history: w.dir };

  const v = await validate(ctx, "standard-app-install", "127.0.0.1:16520", undefined, { app: "burauza", apk, sha256: sha }, { runId: "app-install-1" });
  assert.equal(v.decision, "allow-validate-only", v.reasons.join(","));
  assert.equal(v.artifacts[apk], sha);
  assert.equal(calls.length, 0);
  const row = w.journal.objects().get("DeviceActionRun")!.get("app-install-1")!;
  assert.equal(row.actionName, "procedure:standard-app-install");
  assert.equal(row.state, "validated");
  await assert.rejects(execute(ctx, "app-install-1", "c".repeat(64), "owner:test"), /validate-receipt-missing-or-stale/);
  const v2 = await validate(ctx, "standard-app-install", "127.0.0.1:16520", undefined, { app: "burauza", apk, sha256: sha }, { runId: "app-install-2" });
  scripts[apk] = "d".repeat(64);
  await assert.rejects(execute(ctx, "app-install-2", v2.receipt, "owner:test"), /validate-receipt-missing-or-stale/);
  assert.equal(calls.length, 0);
  scripts[apk] = sha;
  const v3 = await validate(ctx, "standard-app-install", "127.0.0.1:16520", undefined, { app: "burauza", apk, sha256: sha }, { runId: "app-install-3" });
  const done = await execute(ctx, "app-install-3", v3.receipt, "owner:test");
  assert.equal(done.state, "done");
  assert.deepEqual(calls[0].args, ["-s", "127.0.0.1:16520", "install", "-r", apk]);
  assert.deepEqual(calls[1].args, ["-s", "127.0.0.1:16520", "shell", "pm", "path", "network.awai.burauza"]);
  assert.equal(w.journal.objects().get("DeviceActionRun")!.get("app-install-3")!.state, "done");

  const badHash = await validate(ctx, "standard-app-install", "127.0.0.1:16520", undefined, { app: "burauza", apk, sha256: "e".repeat(64) }, { runId: "app-install-4" });
  assert.match(badHash.reasons.join(","), /artifact-sha256-mismatch/);
  const outside = await validate(ctx, "standard-app-install", "127.0.0.1:16520", undefined, { app: "burauza", apk: "/tmp/burauza.apk", sha256: sha });
  assert.match(outside.reasons.join(","), /param:apk/);
  const unknownApp = await validate(ctx, "standard-app-install", "127.0.0.1:16520", undefined, { app: "evil", apk, sha256: sha });
  assert.match(unknownApp.reasons.join(","), /param-not-allowed:app=evil/);
  apkPackages[apk] = "network.awai.kensaku";
  const wrongPackage = await validate(ctx, "standard-app-install", "127.0.0.1:16520", undefined, { app: "burauza", apk, sha256: sha });
  assert.match(wrongPackage.reasons.join(","), /apk-package-mismatch:.*:network\.awai\.kensaku/);
  apkPackages[apk] = "network.awai.burauza";
  const wrongTarget = await validate(ctx, "standard-app-install", "emulator-5554", undefined, { app: "burauza", apk, sha256: sha });
  assert.match(wrongTarget.reasons.join(","), /target-class-not-allowed:emulator/);

  const st = runFunction({ port: fakePort(calls), now: () => at(1) }, "standard-app-status", "127.0.0.1:16520", undefined, { app: "burauza" });
  assert.equal(st.ok, true);
  assert.deepEqual(calls.at(-4)!.args, ["-s", "127.0.0.1:16520", "shell", "pm", "path", "network.awai.burauza"]);
  assert.throws(() => runFunction({ port: fakePort([]) }, "standard-app-status", "127.0.0.1:16520", undefined, { app: "other" }), /param-not-allowed:app=other/);

  const launch = await validate(ctx, "standard-app-launch", "127.0.0.1:16520", undefined, { app: "burauza" }, { runId: "app-launch-1" });
  assert.equal(launch.decision, "allow-validate-only", launch.reasons.join(","));
  await execute(ctx, "app-launch-1", launch.receipt, "owner:test");
  assert.deepEqual(calls.at(-1)!.args, ["-s", "127.0.0.1:16520", "shell", "monkey", "-p", "network.awai.burauza", "-c", "android.intent.category.LAUNCHER", "1"]);
  assert.deepEqual(calls.at(-2)!.args, ["-s", "127.0.0.1:16520", "shell", "pm", "path", "network.awai.burauza"]);

  const shot = await validate(ctx, "standard-app-screenshot", "127.0.0.1:16520", undefined, { app: "burauza", file: "burauza/home.png" }, { runId: "app-shot-1" });
  assert.equal(shot.decision, "allow-validate-only", shot.reasons.join(","));
  const shotDone = await execute(ctx, "app-shot-1", shot.receipt, "owner:test");
  assert.equal(shotDone.state, "done");
  assert.deepEqual(calls.find((s) => s.stdoutTo)?.args, ["-s", "127.0.0.1:16520", "exec-out", "screencap", "-p"]);
  assert.equal(calls.find((s) => s.stdoutTo)?.stdoutTo, ".agent-output/burauza/home.png");

  const record = await validate(ctx, "standard-app-screen-record", "127.0.0.1:16520", undefined, { app: "burauza", file: "burauza/flow.mp4", seconds: "5" }, { runId: "app-record-1" });
  assert.equal(record.decision, "allow-validate-only", record.reasons.join(","));
  await execute(ctx, "app-record-1", record.receipt, "owner:test");
  assert.ok(calls.some((s) => s.cmd === "adb" && s.args.includes("screenrecord")));
  assert.ok(calls.some((s) => s.cmd === "adb" && s.args.includes("pull")));
  const tooLong = await validate(ctx, "standard-app-screen-record", "127.0.0.1:16520", undefined, { app: "burauza", file: "burauza/flow.mp4", seconds: "31" });
  assert.match(tooLong.reasons.join(","), /seconds-1-to-30/);
  assert.equal(Object.keys(STANDARD_APP_PACKAGES).length, 13);
});

test("the generic app allowlist matches the canonical standard-13 inventory", () => {
  const gate = readFileSync(path.join(REPO_ROOT, "scripts/check-standard13-react.py"), "utf8");
  const block = /STANDARD_APPS = \[([^\]]*)\]/.exec(gate)![1];
  const names = [...block.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(Object.keys(STANDARD_APP_PACKAGES), names);
  for (const [name, pkg] of Object.entries(STANDARD_APP_PACKAGES)) assert.equal(pkg, `network.awai.${name}`);
  for (const name of ["standard-app-install", "standard-app-launch", "standard-app-screenshot", "standard-app-screen-record"]) {
    assert.deepEqual(PROCEDURES[name].targets, ["local-vm"]);
  }
  assert.deepEqual(PROCEDURES["standard-app-status"].targets, ["local-vm"]);
  assert.equal(PROCEDURES["standard-app-status"].effect, "read-only");
});

test("AWAI-4581: grant-agent-access-overlay, migrate-home-role, and assessHomeRoleMigration", async () => {
  assert.equal(assessHomeRoleMigration("network.awai.home\npackage:/product/app/AwaiHome/AwaiHome.apk"), "ok-awai-home");
  assert.equal(assessHomeRoleMigration("com.android.launcher3\npackage:/product/app/AwaiHome/AwaiHome.apk"), "needs-migration-launcher3");
  assert.equal(assessHomeRoleMigration("pm path: nothing"), "awai-home-missing");
  assert.equal(assessHomeRoleMigration(""), "unknown");

  const w = await withDevice();
  const calls: Step[] = [];
  const port = fakePort(calls, (s) => {
    const a = s.args.join(" ");
    if (a.includes("pm path network.awai.agentaccess")) return "package:/system/system_ext/priv-app/AwaiAgentAccess/AwaiAgentAccess.apk\n";
    if (a.includes("appops get network.awai.agentaccess SYSTEM_ALERT_WINDOW")) return "SYSTEM_ALERT_WINDOW: allow\n";
    if (a.includes("pm path network.awai.home")) return "package:/product/app/AwaiHome/AwaiHome.apk\n";
    if (a.includes("role get-role-holders")) return "network.awai.home\n";
    return "ok\n";
  });
  const ctx = { writer: w, port, now: () => at(0) };

  const gVal = await validate(ctx, "grant-agent-access-overlay", ENDPOINT, DEVICE, {}, { runId: "overlay-1" });
  assert.equal(gVal.decision, "allow-validate-only", gVal.reasons.join(","));
  const gEx = await execute(ctx, "overlay-1", gVal.receipt, "agent:awai-4581");
  assert.equal(gEx.state, "done", gEx.summary);
  assert.ok(calls.some((c) => c.args.join(" ").includes("appops set network.awai.agentaccess SYSTEM_ALERT_WINDOW allow")));

  // Fail closed: refuse appops grant if network.awai.agentaccess is not in system_ext/priv-app/AwaiAgentAccess/.
  const badCalls: Step[] = [];
  const badPort = fakePort(badCalls, (s) => {
    const a = s.args.join(" ");
    if (a.includes("pm path network.awai.agentaccess")) return "package:/data/app/fake/base.apk\n";
    return "ok\n";
  });
  const badCtx = { writer: w, port: badPort, now: () => at(0) };
  const badVal = await validate(badCtx, "grant-agent-access-overlay", ENDPOINT, DEVICE, {}, { runId: "overlay-bad" });
  assert.equal(badVal.decision, "allow-validate-only", badVal.reasons.join(","));
  const badEx = await execute(badCtx, "overlay-bad", badVal.receipt, "agent:awai-4477");
  assert.equal(badEx.state, "failed");
  assert.equal(badCalls.some((c) => c.args.join(" ").includes("appops set")), false);

  const mVal = await validate(ctx, "migrate-home-role", ENDPOINT, DEVICE, {}, { runId: "home-mig-1" });
  assert.equal(mVal.decision, "allow-validate-only", mVal.reasons.join(","));
  const mEx = await execute(ctx, "home-mig-1", mVal.receipt, "agent:awai-4581");
  assert.equal(mEx.state, "done", mEx.summary);
  assert.ok(calls.some((c) => c.args.join(" ").includes("add-role-holder --user 0 android.app.role.HOME network.awai.home")));
});

test("AWAI-3595: overlay-list read-only procedure and parseWagaraOverlays", async () => {
  const parsed = parseWagaraOverlays([
    "com.android.settings",
    "[x] network.awai.overlay.wagara.settings",
    "[ ] network.awai.overlay.wagara.camera",
    "[x] com.android.theme.icon.round",
  ].join("\n"));
  assert.deepEqual(parsed, {
    total: 2,
    enabled: 1,
    overlays: [
      { packageName: "network.awai.overlay.wagara.settings", state: "enabled" },
      { packageName: "network.awai.overlay.wagara.camera", state: "disabled" },
    ],
  });
  const w = await withDevice();
  const calls: Step[] = [];
  const port = fakePort(calls, () => "[x] network.awai.overlay.wagara.settings\n");
  const out = runFunction({ writer: w, port, now: () => at(0) }, "overlay-list", ENDPOINT, DEVICE, {});
  assert.equal(out.ok, true);
  assert.deepEqual(calls[0].args, ["-s", ENDPOINT, "shell", "cmd", "overlay", "list"]);
  assert.equal(PROCEDURES["overlay-list"].effect, "read-only");
});

test("RC 147: package-inventory and package-details read-only Functions fail closed on disallowed packages", async () => {
  const w = await withDevice();
  const calls: Step[] = [];
  const port = fakePort(calls, () => "package:/data/app/example.apk=network.itonami.app\n");
  const inv = runFunction({ writer: w, port, now: () => at(0) }, "package-inventory", ENDPOINT, DEVICE, {});
  assert.equal(inv.ok, true);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0].args, ["-s", ENDPOINT, "shell", "pm", "list", "packages", "-f", "-3"]);
  assert.deepEqual(calls[1].args, ["-s", ENDPOINT, "shell", "pm", "list", "packages", "-f", "audiofx"]);
  assert.deepEqual(calls[2].args, ["-s", ENDPOINT, "shell", "pm", "list", "packages", "-f", "network.awai"]);
  assert.deepEqual(calls[3].args, ["-s", ENDPOINT, "shell", "pm", "list", "packages", "-f", "network.itonami"]);

  for (const pkg of ["network.itonami.app", "network.awai.home", "org.lineageos.audiofx", "com.android.documentsui", "app.itonami.dougaka"]) {
    const det = runFunction({ writer: w, port, now: () => at(0) }, "package-details", ENDPOINT, DEVICE, { package: pkg });
    assert.equal(det.ok, true, pkg);
    assert.deepEqual(calls.at(-1)!.args, ["-s", ENDPOINT, "shell", "dumpsys", "package", pkg]);
  }

  assert.throws(() => runFunction({ writer: w, port, now: () => at(0) }, "package-details", ENDPOINT, DEVICE, { package: "com.android.settings" }), /param:package/);
  assert.throws(() => runFunction({ writer: w, port, now: () => at(0) }, "package-details", ENDPOINT, DEVICE, { package: "network.awai.home; reboot" }), /param:package/);
  assert.throws(() => runFunction({ writer: w, port, now: () => at(0) }, "package-details", ENDPOINT, DEVICE, {}), /missing-param:package/);

  const ctx = { writer: w, port, now: () => at(0) };
  const badInv = await validate(ctx, "package-inventory", ENDPOINT, DEVICE, {});
  assert.match(badInv.reasons.join(","), /read-only-procedure-is-a-function/);
  const badDet = await validate(ctx, "package-details", ENDPOINT, DEVICE, { package: "network.awai.home" });
  assert.match(badDet.reasons.join(","), /read-only-procedure-is-a-function/);
});
