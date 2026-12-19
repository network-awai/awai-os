// Tests of device-ops.mts (codex:device-ops-ontology): Actions validate then execute with the receipt, control-path
// preservation, HumanStep ordering on completion signals, and fleet-ops refusing PXE runs without an admitted
// DeviceActionRun. Fakes only: nothing here reaches adb, ssh, the gate CLI, Comet Q or an OSDK server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  CONTROL_PATH_KINDS, DEVICE_ACTION_NAMES, DEVICE_FUNCTION_NAMES, HUMAN_STEP_SIGNALS, RELOCATE_DONE_STEP,
  UPDATER_CHECK_WORKER, controlPathsAvailable, countUpdaterNotifications, deriveUpdateEngine, deviceState, execute, factsOf, humanNext,
  mdnsSeesDevice, otaWindowOpenAt, parseDfKib, parseUserState, parseWorkDiagnostics, pickUpdaterCheckJob, seed, shipOsAssess, validate, validateAction,
  type DevicePort, type DeviceSeed, type ObservedSignal, type SignalSource,
} from "./device-ops.mts";
import { FleetError, Journal, PXE_PROGRAM, act, main as fleetMain, runOperation, type Gate, type HostRunner, type Writer } from "./fleet-ops.mts";

const SERIAL = "LXYMQR720265220";
const DEVICE = "7735hs-609cbf";
const T0 = "2026-12-19T06:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

const writer = (): Writer & { sent: Array<[string, Record<string, unknown>]> } => {
  const sent: Array<[string, Record<string, unknown>]> = [];
  return { journal: new Journal(mkdtempSync(path.join(tmpdir(), "device-ops-"))), mirror: async (a, p) => (sent.push([a, p]), "local:test"), sent };
};
const gate = (): Gate => ({ admit: () => ({ admissionId: "adm-1" }), receipt: () => "rcpt-1" });
const pxeRunner = (calls: string[]): HostRunner => (program, input) => {
  calls.push(program === PXE_PROGRAM ? `pxe ${input.line}` : "other");
  return { ok: true, after: input.line, fleetUnit: { unitId: input.unitId, pxeState: String(input.line).includes("relocate") ? "relocate" : "ignore" } };
};
const port = (log: string[], mdns: string[] = []): DevicePort => ({
  adbConnect: (e) => (log.push(`connect ${e}`), { ok: true, detail: `connected to ${e}` }),
  reboot: (e) => (log.push(`reboot ${e}`), { ok: true, detail: "adb reboot sent" }),
  readback: (e) => (log.push(`readback ${e}`), {
    ok: true, build: "awai/7735hs:17/RC", buildType: "user", abi: "x86_64", slot: "a", serialSha256: sha(SERIAL),
    updateEngineStatus: "UPDATE_STATUS_IDLE", updateEngineSource: "indirect:no-updater-service,no-updater-notification",
    verifiedBootState: "green", userState: "RUNNING_UNLOCKED", userdataBlock: "nvme0n1p13", dataSizeKib: "16337788", detail: "getprop",
  }),
  triggerOtaCheck: (e) => (log.push(`ota ${e}`), { ok: true, detail: "hand-started job 7: Running job [FORCED]", jobId: 7 }),
  mdnsServices: () => mdns,
});
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Register the seed device, then make the facts fresh at T0 the way the Functions would. */
async function setup(paths: Record<string, "confirmed" | "unavailable" | "unknown">, device: Record<string, unknown> = {}) {
  const w = writer();
  await fleetMain(["register-unit", "--unit", DEVICE, "--mac", "0c:47:a9:60:9c:bf", "--pxe-address", "10.77.0.31"], { writer: w });
  const data = JSON.parse(readFileSync(new URL("./device-ops.json", import.meta.url), "utf8")).devices as DeviceSeed[];
  await seed(w, data);
  await act(w, "update-device", { deviceId: DEVICE, updateEngineStatus: "UPDATE_STATUS_IDLE", readbackAt: T0, otaWindow: JSON.stringify({ open: false }), ...device });
  for (const [kind, availability] of Object.entries(paths)) {
    await act(w, "update-control-path", { pathId: `${DEVICE}.${kind}`, availability, observedAt: T0, ...(kind.endsWith("adb") ? { endpoint: "10.10.10.31:37123" } : {}) });
  }
  return w;
}

test("the executor's names are the ontology's, and every action it sends fits the compiled ontology", async () => {
  const source = readFileSync(new URL("./device-ops-ontology.mts", import.meta.url), "utf8");
  const list = (name: string) => JSON.parse(new RegExp(`export const ${name} = (\\[[^\\]]*\\])`).exec(source)![1].replace(/,(\s*\])/g, "$1"));
  assert.deepEqual(list("CONTROL_PATH_KINDS"), [...CONTROL_PATH_KINDS]);
  assert.deepEqual(list("HUMAN_STEP_SIGNALS"), [...HUMAN_STEP_SIGNALS]);
  assert.deepEqual(list("DEVICE_ACTION_NAMES"), [...DEVICE_ACTION_NAMES]);
  assert.deepEqual(list("DEVICE_FUNCTION_NAMES"), [...DEVICE_FUNCTION_NAMES]);

  const compiled = JSON.parse(readFileSync(new URL("./device-ops-ontology.json", import.meta.url), "utf8"));
  const declared = new Map<string, Set<string>>();
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    const meta = (n as { actionType?: { metadata?: { apiName?: string; parameters?: object } } }).actionType?.metadata;
    if (meta?.apiName && meta.parameters) declared.set(meta.apiName, new Set(Object.keys(meta.parameters)));
    else Object.values(n).forEach(walk);
  };
  walk(compiled);
  const w = await setup({ "wifi-adb": "confirmed", pxe: "confirmed" });
  const v = await validate({ writer: w, runner: pxeRunner([]), port: port([]), gate: gate(), now: () => at(1) }, "relocate-userdata", DEVICE, { runId: "r1" });
  await execute({ writer: w, runner: pxeRunner([]), port: port([]), gate: gate(), now: () => at(2) }, "r1", v.receipt, "standing fleet approval");
  const deviceActions = w.sent.filter(([a]) => !["register-fleet-unit", "update-fleet-unit", "plan-fleet-operation", "apply-fleet-operation-transition"].includes(a));
  assert.ok(deviceActions.length >= 8);
  for (const [action, params] of deviceActions) {
    const allowed = declared.get(action);
    assert.ok(allowed, `device-ops-ontology.json lacks ${action}`);
    const keys = Object.keys(action.startsWith("update-") || action.startsWith("advance-") || action.startsWith("complete-") ? { objectToModifyParameter: 1, ...params } : params)
      .filter((k) => !["deviceId", "pathId", "stepId", "runId"].includes(k) || !action.match(/^(update|advance|complete)-/));
    for (const k of keys) assert.ok(allowed.has(k), `${action}.${k}`);
  }
});

test("the seed holds the 2026-12-19 control-path facts and no raw serial", () => {
  const text = readFileSync(new URL("./device-ops.json", import.meta.url), "utf8");
  assert.ok(!text.includes(SERIAL));
  const d = (JSON.parse(text).devices as DeviceSeed[])[0];
  assert.equal(d.device.serialSha256, sha(SERIAL));
  assert.equal(d.device.wiredMac, "0c:47:a9:60:9c:bf");
  const byKind = Object.fromEntries(d.controlPaths.map((p) => [p.kind, p]));
  assert.ok(byKind["wifi-adb"].disabledBy.some((x) => x.startsWith("ethernet-plugged")));
  assert.equal(byKind["comet-atx"].availability, "unavailable");
  assert.equal(byKind["comet-hid"].availability, "unavailable");
  assert.equal(byKind["wired-adb"].availability, "unavailable");
});

test("relocate-userdata: VALIDATE_ONLY, then execute only with the receipt; PXE goes through fleet-ops for this run", async () => {
  const w = await setup({ "wifi-adb": "confirmed", pxe: "confirmed" });
  const calls: string[] = [];
  const ctx = { writer: w, runner: pxeRunner(calls), port: port([]), gate: gate(), now: () => at(1) };
  const v = await validate(ctx, "relocate-userdata", DEVICE, { runId: "reloc-1", issueKey: "AWAI-4332" });
  assert.equal(v.decision, "allow-validate-only");
  assert.deepEqual(v.remainingControlPaths, ["pxe"]);
  assert.deepEqual(v.humanSteps.map((s) => s.stepId), ["reloc-1.cable-in", "reloc-1.restart", "reloc-1.cable-out"]);
  assert.equal(v.humanSteps[1].doNotUntil?.doNot, "unplug the LAN cable");
  assert.equal(v.humanSteps[1].completionSignal.match, RELOCATE_DONE_STEP);
  assert.equal(v.humanSteps[2].restoresControl, "wifi-adb");
  await assert.rejects(execute(ctx, "reloc-1", "0".repeat(64), "standing fleet approval"), (e: unknown) => e instanceof FleetError && e.code === "DEVICE_ACTION_REFUSED");
  assert.deepEqual(calls, []);
  assert.equal(w.journal.objects().get("DeviceActionRun")?.get("reloc-1")?.state, "refused");

  const v2 = await validate(ctx, "relocate-userdata", DEVICE, { runId: "reloc-2" });
  const r = await execute(ctx, "reloc-2", v2.receipt, "standing fleet approval");
  assert.equal(r.state, "done");
  assert.deepEqual(calls, ["pxe 0c:47:a9:60:9c:bf,set:relocate,10.77.0.31"]);
  const run = w.journal.objects().get("DeviceActionRun")?.get("reloc-2");
  assert.equal(run?.fleetOperationId, r.fleetOperationId);
  assert.match(String(run?.evidenceSha256), /^[0-9a-f]{64}$/);
  assert.equal(w.journal.objects().get("FleetOperation")?.get(String(r.fleetOperationId))?.state, "done");
  assert.equal([...(w.journal.objects().get("HumanStep")?.values() ?? [])].filter((s) => s.runId === "reloc-2").length, 3);
  // a run is executed once
  await assert.rejects(execute(ctx, "reloc-2", v2.receipt, "again"), (e: unknown) => e instanceof FleetError && e.code === "NOT_VALIDATED");
});

test("a changed fact after validation needs a new VALIDATE_ONLY run", async () => {
  const w = await setup({ "wifi-adb": "confirmed", pxe: "confirmed" });
  const ctx = { writer: w, runner: pxeRunner([]), port: port([]), gate: gate(), now: () => at(1) };
  const v = await validate(ctx, "arm-pxe-relocate", DEVICE, { runId: "arm-1" });
  assert.equal(v.decision, "allow-validate-only");
  assert.deepEqual(v.humanSteps, []);
  await act(w, "update-device", { deviceId: DEVICE, updateEngineStatus: "UPDATE_STATUS_DOWNLOADING" });
  await assert.rejects(execute(ctx, "arm-1", v.receipt, "x"), /update-engine-not-idle|validate-receipt/);
});

test("preconditions: update_engine idle, fresh readback, OTA window, a control path", async () => {
  const busy = await setup({ "wifi-adb": "confirmed", pxe: "confirmed" }, { updateEngineStatus: "UPDATE_STATUS_FINALIZING" });
  assert.ok(validateAction("relocate-userdata", "x1", factsOf(busy, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("update-engine-not-idle:UPDATE_STATUS_FINALIZING"));
  assert.ok(validateAction("reboot-device", "x1", factsOf(busy, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("update-engine-busy:UPDATE_STATUS_FINALIZING"));
  const w = await setup({ "wifi-adb": "confirmed", pxe: "confirmed" });
  assert.ok(validateAction("relocate-userdata", "x1", factsOf(w, DEVICE), at(45), "VALIDATE_ONLY").reasons.includes("stale-or-missing-readback"));
  assert.ok(validateAction("relocate-userdata", "x1", factsOf(w, DEVICE), at(45), "VALIDATE_ONLY").reasons.includes("stale-control-path:pxe"));
  assert.ok(validateAction("trigger-ota-check", "x1", factsOf(w, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("ota-window-not-open:false"));
  const none = await setup({ pxe: "confirmed" });
  assert.ok(validateAction("reboot-device", "x1", factsOf(none, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("no-control-path:wifi-adb|wired-adb|comet-atx"));
  assert.ok(validateAction("rm-rf", "x1", factsOf(none, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("unknown-action:rm-rf"));
});

test("control path: reboot over wifi-adb plans the restore step; a confirmed wired-adb path needs none", async () => {
  const wifi = await setup({ "wifi-adb": "confirmed" });
  const v = validateAction("reboot-device", "rb-1", factsOf(wifi, DEVICE), at(1), "VALIDATE_ONLY");
  assert.equal(v.decision, "allow-validate-only");
  assert.deepEqual(v.humanSteps.map((s) => s.restoresControl), ["wifi-adb"]);
  const wired = await setup({ "wifi-adb": "confirmed", "wired-adb": "confirmed" });
  const v2 = validateAction("reboot-device", "rb-2", factsOf(wired, DEVICE), at(1), "VALIDATE_ONLY");
  assert.deepEqual(v2.humanSteps, []);
  assert.deepEqual(v2.remainingControlPaths, ["wired-adb"]);
  const log: string[] = [];
  const ctx = { writer: wired, runner: pxeRunner([]), port: port(log), gate: gate(), now: () => at(1) };
  const r = await validate(ctx, "reboot-device", DEVICE, { runId: "rb-3" });
  assert.equal((await execute(ctx, "rb-3", r.receipt, "x")).state, "done");
  assert.deepEqual(log, ["reboot 10.10.10.31:37123"]);
});

test("human-next tells one step at a time and only after the previous completion signal (no early unplug)", async () => {
  const w = await setup({ "wifi-adb": "confirmed", pxe: "confirmed" });
  const ctx = { writer: w, runner: pxeRunner([]), port: port([]), gate: gate(), now: () => at(1) };
  const v = await validate(ctx, "relocate-userdata", DEVICE, { runId: "hn" });
  await execute(ctx, "hn", v.receipt, "x");
  let signals: ObservedSignal[] = [];
  const source: SignalSource = () => signals;
  const step = async (min: number) => humanNext({ ...ctx, now: () => at(min) }, "hn", source);

  let r = await step(3);
  assert.equal(r.state, "tell-owner");
  assert.equal("stepId" in r && r.stepId, "hn.cable-in");
  assert.match("doNot" in r ? String(r.doNot) : "", /Do not restart the PC until the agent sees dhcp-lease/);
  assert.equal((await step(4)).state, "waiting");
  signals = [{ kind: "dhcp-lease", match: "0c:47:a9:60:9c:bf", observedAt: at(5) }];
  r = await step(5);
  assert.equal("stepId" in r && r.stepId, "hn.restart");
  // a 'done' from an earlier attempt and the TFTP load do not complete the restart step
  signals.push({ kind: "fleet-server-event", match: RELOCATE_DONE_STEP, observedAt: at(-60) }, { kind: "pxe-tftp", match: "installer", observedAt: at(6) },
    { kind: "fleet-server-event", match: "registered", observedAt: at(6) });
  r = await step(6);
  assert.equal(r.state, "waiting");
  assert.equal("stepId" in r && r.stepId, "hn.restart");
  signals.push({ kind: "fleet-server-event", match: RELOCATE_DONE_STEP, observedAt: at(8) });
  r = await step(8);
  assert.equal("stepId" in r && r.stepId, "hn.cable-out");
  signals.push({ kind: "adb-mdns", match: DEVICE, observedAt: at(10) });
  assert.equal((await step(10)).state, "complete");
  const steps = deviceState(w, DEVICE).humanSteps.filter((s) => s.runId === "hn");
  assert.ok(steps.every((s) => s.state === "complete" && s.shownAt && s.completedAt));
});

test("fleet-ops refuses PXE operations without an admitted DeviceActionRun for that operation", async () => {
  const w = await setup({ "wifi-adb": "confirmed", pxe: "confirmed" });
  const op = String(await fleetMain(["plan", "--kind", "arm-pxe-relocate", "--unit", DEVICE], { writer: w }));
  const other = String(await fleetMain(["plan", "--kind", "disarm-pxe", "--unit", DEVICE], { writer: w }));
  const calls: string[] = [];
  const code = (c: string) => (e: unknown) => e instanceof FleetError && e.code === c;
  await assert.rejects(runOperation({ writer: w, runner: pxeRunner(calls), gate: gate() }, op, "x"), code("DEVICE_ACTION_REQUIRED"));
  await act(w, "record-device-action-run", { runId: "for-other", deviceId: DEVICE, actionName: "disarm-pxe", mode: "VALIDATE_AND_EXECUTE", decision: "allow-execute", state: "executing", fleetOperationId: other, at: T0 });
  await assert.rejects(runOperation({ writer: w, runner: pxeRunner(calls), gate: gate(), deviceActionRunId: "for-other" }, op, "x"), code("DEVICE_ACTION_REQUIRED"));
  await act(w, "record-device-action-run", { runId: "validate-only", deviceId: DEVICE, actionName: "arm-pxe-relocate", mode: "VALIDATE_ONLY", decision: "allow-validate-only", state: "validated", fleetOperationId: op, at: T0 });
  await assert.rejects(runOperation({ writer: w, runner: pxeRunner(calls), gate: gate(), deviceActionRunId: "validate-only" }, op, "x"), code("DEVICE_ACTION_REQUIRED"));
  assert.deepEqual(calls, []);
});

test("Functions: control paths, adb mDNS by serial hash only, readback through the port, ship-os assess", async () => {
  assert.deepEqual(controlPathsAvailable([
    { kind: "wifi-adb", availability: "confirmed", observedAt: at(0) },
    { kind: "pxe", availability: "confirmed", observedAt: at(-40) },
    { kind: "comet-atx", availability: "unavailable", observedAt: at(0) },
  ], at(1)), { available: ["wifi-adb"], stale: ["pxe"], unavailable: ["comet-atx"] });
  assert.equal(mdnsSeesDevice([`adb-${SERIAL}-AbCdEf\t_adb-tls-connect._tcp\t10.10.10.31:37123`], sha(SERIAL)), true);
  assert.equal(mdnsSeesDevice([`adb-${SERIAL}-AbCdEf\t_adb-tls-pairing._tcp\t10.10.10.31:41000`], sha(SERIAL)), false);
  assert.equal(mdnsSeesDevice([`adb-OTHERSERIAL-x\t_adb-tls-connect._tcp\t10.10.10.9:1`], sha(SERIAL)), false);

  const w = await setup({ "wifi-adb": "confirmed" });
  const log: string[] = [];
  const ctx = { writer: w, runner: pxeRunner([]), port: port(log), gate: gate(), now: () => at(1) };
  const v = await validate(ctx, "readback-device", DEVICE, { runId: "rd" });
  assert.equal((await execute(ctx, "rd", v.receipt, "x")).state, "done");
  const d = deviceState(w, DEVICE).device;
  assert.equal(d.slot, "a");
  assert.equal(d.serialSha256, sha(SERIAL));
  assert.ok(!JSON.stringify(w.journal.lines()).includes(SERIAL));

  assert.equal(d.verifiedBootState, "green");
  assert.equal(d.userdataBlock, "nvme0n1p13");
  assert.equal(d.dataSizeKib, "16337788");
  assert.equal(d.userState, "RUNNING_UNLOCKED");
  assert.match(String(d.updateEngineSource), /^indirect:/);
  assert.deepEqual(JSON.parse(String(d.otaWindow)), { open: true, blackoutUtc: "23:20-01:20" });

  const locked = await setup({ "wifi-adb": "confirmed" }, { otaWindow: JSON.stringify({ open: true }), userState: "RUNNING_LOCKED" });
  assert.ok((await validate({ ...ctx, writer: locked }, "trigger-ota-check", DEVICE, { runId: "ota-l" })).reasons.includes("user-not-unlocked:RUNNING_LOCKED"));
  const ota = await setup({ "wifi-adb": "confirmed" }, { otaWindow: JSON.stringify({ open: true }), userState: "RUNNING_UNLOCKED" });
  const octx = { ...ctx, writer: ota };
  const vo = await validate(octx, "trigger-ota-check", DEVICE, { runId: "ota" });
  assert.equal(vo.decision, "allow-validate-only");
  assert.equal((await execute(octx, "ota", vo.receipt, "x")).state, "done");
  assert.match(String(ota.journal.objects().get("DeviceActionRun")?.get("ota")?.resultSummary), /hand-started job 7/);

  const profile = JSON.parse(readFileSync(new URL("./ship-os-7735hs.json", import.meta.url), "utf8"));
  assert.ok(shipOsAssess(profile).length >= 1);
});

test("readback parsers, the derived update_engine status and the OTA blackout", () => {
  assert.equal(parseDfKib("Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/dm-12  16337788 7114732   8367812  46% /data/user/0\n"), "16337788");
  assert.equal(parseDfKib("df: /data: Permission denied\n"), undefined);
  assert.equal(parseUserState("Users:\n  UserInfo{0:Owner:c13} running\n    State: RUNNING_LOCKED\n"), "RUNNING_LOCKED");
  assert.equal(parseUserState(""), "unknown");
  assert.equal(countUpdaterNotifications("  NotificationRecord(0x1: pkg=org.lineageos.updater user=UserHandle{0} id=1)\n  NotificationRecord(0x2: pkg=android id=2)\n"), 1);
  assert.deepEqual(deriveUpdateEngine({ published: "UPDATE_STATUS_DOWNLOADING", updaterServiceRunning: false, updaterNotifications: 0 }), { status: "UPDATE_STATUS_DOWNLOADING", source: "property" });
  assert.equal(deriveUpdateEngine({ published: "", updaterServiceRunning: true, updaterNotifications: 0 }).status, "unknown");
  assert.equal(deriveUpdateEngine({ published: "", updaterServiceRunning: false, updaterNotifications: 1 }).status, "unknown");
  assert.equal(deriveUpdateEngine({ published: "", updaterServiceRunning: false, updaterNotifications: 0 }).status, "UPDATE_STATUS_IDLE");
  assert.equal(otaWindowOpenAt("2026-12-19T08:30:00Z"), true);
  assert.equal(otaWindowOpenAt("2026-12-19T23:20:00Z"), false);
  assert.equal(otaWindowOpenAt("2026-12-20T00:20:00Z"), false);
  assert.equal(otaWindowOpenAt("2026-12-20T01:19:00Z"), false);
  assert.equal(otaWindowOpenAt("2026-12-20T01:20:00Z"), true);
});

test("trigger-ota-check picks only the single enqueued periodic UpdatesCheckWorker job", () => {
  const id1 = "0f6c7c3e-1111-4a5b-9c2d-000000000001", id2 = "0f6c7c3e-2222-4a5b-9c2d-000000000002", id3 = "0f6c7c3e-3333-4a5b-9c2d-000000000003";
  const log = [
    "1766131200.100  900  950 I WM-DiagnosticsWrkr: Enqueued work",
    "1766131200.100  900  950 I WM-DiagnosticsWrkr:  Id \t Class Name\t Job Id\t State\t Unique Name\t Tags\t",
    `1766131200.100  900  950 I WM-DiagnosticsWrkr: ${id1}\t ${UPDATER_CHECK_WORKER}\t 7\t ENQUEUED\t updates_check\t ${UPDATER_CHECK_WORKER}\t`,
    `1766131200.100  900  950 I WM-DiagnosticsWrkr: ${id2}\t ${UPDATER_CHECK_WORKER}\t 9\t ENQUEUED\t maintenance_follow_up\t ${UPDATER_CHECK_WORKER}\t`,
    `1766131200.100  900  950 I WM-DiagnosticsWrkr: ${id3}\t org.lineageos.updater.RestartWorker\t 11\t ENQUEUED\t awai_restart\t x\t`,
  ].join("\n");
  const rows = parseWorkDiagnostics(log);
  assert.equal(rows.length, 3);
  assert.deepEqual(pickUpdaterCheckJob(rows), { ok: true, jobId: 7, workSpecId: id1 });
  assert.equal(pickUpdaterCheckJob(rows.filter((r) => r.id !== id1)).ok, false);
  assert.equal(pickUpdaterCheckJob([...rows, { ...rows[0], id: id3.replace("3333", "4444"), jobId: "12" }]).ok, false);
  assert.equal(pickUpdaterCheckJob([]).ok, false);
});
