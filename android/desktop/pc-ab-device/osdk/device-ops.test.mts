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
  UPDATER_CHECK_WORKER, controlPathsAvailable, countUpdaterNotifications, deriveUpdateEngine, updaterServiceForeground, deviceState, execute, factsOf, humanNext,
  mdnsSeesDevice, otaWindowOpenAt, parseDfKib, parseUserState, parseSchedulerJobIds, parseSchedulerJobs, parseJobEarliest, parseUiNodes, parseWorkDiagnostics, rowSource, sizeMatches, updaterInstall, updaterUiStep, workDelayed, type UiNode, pickUpdaterCheckJob, seed, shipOsAssess, validate, validateAction,
  type DevicePort, type DeviceSeed, type ObservedSignal, type SignalSource,
} from "./device-ops.mts";
import { FleetError, Journal, PXE_PROGRAM, act, main as fleetMain, runOperation, type Gate, type HostRunner, type Writer } from "./fleet-ops.mts";

const SERIAL = "LXYMQR720265220";
const DEVICE = "7735hs-609cbf";
const T0 = "2026-12-19T06:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

function compiledAction(apiName: string): { parameters: Set<string> } | undefined {
  const compiled = JSON.parse(readFileSync(new URL("./device-ops-ontology.json", import.meta.url), "utf8"));
  let found: { parameters: Set<string> } | undefined;
  const walk = (n: unknown): void => {
    if (found || Array.isArray(n) || !n || typeof n !== "object") return;
    const meta = (n as { actionType?: { metadata?: { apiName?: string; parameters?: object } } }).actionType?.metadata;
    if (meta?.apiName === apiName && meta.parameters) found = { parameters: new Set(Object.keys(meta.parameters)) };
    else Object.values(n).forEach(walk);
  };
  walk(compiled);
  return found;
}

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
  updaterJobs: () => ({ ok: true, rows: [], scheduledJobIds: [], detail: "none" }),
  updaterOpen: () => ({ ok: true, detail: "open" }),
  uiNodes: () => [],
  tap: () => {},
  sleep: () => {},
  userState: () => ({ ok: true, state: "RUNNING_UNLOCKED", detail: "user 0 RUNNING_UNLOCKED" }),
  windowState: () => ({ ok: true, keyguardShowing: true, screenOn: true, detail: "keyguard true screen true" }),
  inputKey: (e, k) => (log.push(`keyevent ${k}`), { ok: true, detail: `keyevent ${k}` }),
  inputText: (e, v) => (log.push(`input text ${v}`), { ok: true, detail: "input text (credential value withheld)" }),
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
  assert.equal(byKind["comet-hid"].availability, "unknown");
  assert.ok(byKind["comet-hid"].disabledBy.some((x) => x.includes("usb_touch")));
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
  // 2026-12-19 on 138: the "new updates" notice is listed twice and is not update_engine activity.
  const notice = "    NotificationRecord(0x0867ad37: pkg=org.lineageos.updater user=UserHandle{0} id=1 tag=null importance=2 key=0|org.lineageos.updater|1|null|10105: Notification(channel=new_updates_notification_channel flags=AUTO_CANCEL))";
  assert.equal(countUpdaterNotifications(`${notice}\n${notice}\n`), 0);
  const progress = notice.replace("0x0867ad37", "0x1234abcd").replace("new_updates_notification_channel", "ongoing_update_notification_channel");
  assert.equal(countUpdaterNotifications(`${notice}\n${progress}\n${progress}\n`), 1);
  assert.deepEqual(deriveUpdateEngine({ published: "UPDATE_STATUS_DOWNLOADING", updaterServiceRunning: false, updaterNotifications: 0 }), { status: "UPDATE_STATUS_DOWNLOADING", source: "property" });
  assert.equal(deriveUpdateEngine({ published: "", updaterServiceRunning: true, updaterNotifications: 0 }).status, "unknown");
  assert.equal(deriveUpdateEngine({ published: "", updaterServiceRunning: false, updaterNotifications: 1 }).status, "unknown");
  assert.equal(deriveUpdateEngine({ published: "", updaterServiceRunning: false, updaterNotifications: 0 }).status, "UPDATE_STATUS_IDLE");
  const started = "  * ServiceRecord{2816f0e u0 org.lineageos.updater/.controller.UpdaterService c:org.lineageos.updater}\n    createdFromFg=true\n    startRequested=true delayedStop=false\n";
  assert.equal(updaterServiceForeground(started), false); // the Updater screen alone (2026-12-19)
  assert.equal(updaterServiceForeground(`${started}    isForeground=true foregroundId=1\n`), true);
  assert.equal(updaterServiceForeground("  (nothing)\n"), false);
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
  // 2026-12-19 on 138: WorkManager named job 19, JobScheduler held no such job; forcing it failed.
  assert.deepEqual(pickUpdaterCheckJob(rows, [7, 9, 11]), { ok: true, jobId: 7, workSpecId: id1 });
  const unscheduled = pickUpdaterCheckJob(rows, [9, 11]);
  assert.equal(unscheduled.ok, false);
  assert.match(String((unscheduled as { detail: string }).detail), /job 7 is not scheduled in JobScheduler \(scheduled updater jobs: 9,11\)/);
  assert.match(String((pickUpdaterCheckJob(rows, []) as { detail: string }).detail), /scheduled updater jobs: none/);
  const dump = [
    "    JobStatus{6e39991 #u0a137/3 com.android.permissioncontroller/.permission.service.PermissionEventCleanupJobService u=0 s=10137 PERSISTED}",
    "    JobStatus{1a2b3c4 #u0a121/7 org.lineageos.updater/androidx.work.impl.background.systemjob.SystemJobService u=0 s=10121 TIME=+5h}",
    "  JOB #u0a121/9: 5d6e7f org.lineageos.updater/androidx.work.impl.background.systemjob.SystemJobService",
    "  JOB #u0a121/7: 1a2b3c4 org.lineageos.updater/androidx.work.impl.background.systemjob.SystemJobService",
  ].join("\n");
  assert.deepEqual(parseSchedulerJobIds(dump), [7, 9]);
  assert.deepEqual(parseSchedulerJobIds("JobStatus{1 #u0a99/4 org.lineageos.updaterx/.Svc}"), []);
  // 2026-12-19 on 138: WorkManager 2.10+ schedules in a JobScheduler namespace; `run` needs -n for it.
  const nsDump = [
    "  JOB androidx.work.systemjobscheduler:u0a105/19: 8cf0c45 #UpdatesCheckWorker#@androidx.work.systemjobscheduler@org.lineageos.updater/androidx.work.impl.background.systemjob.SystemJobService",
    "    u0a105 tag=*job*r/#UpdatesCheckWorker#@androidx.work.systemjobscheduler@org.lineageos.updater/androidx.work.impl.background.systemjob.SystemJobService",
    "    JobStatus{20b8835 #u0a137/8 com.android.permissioncontroller/.permission.service.v34.SafetyLabelChangesJobService u=0}",
  ].join("\n");
  assert.deepEqual(parseSchedulerJobs(nsDump), [{ id: 19, namespace: "androidx.work.systemjobscheduler" }]);
  assert.deepEqual(parseSchedulerJobIds(nsDump), [19]);
  const earliestDump = [
    "  JOB androidx.work.systemjobscheduler:u0a105/24: d5f1dc7 #UpdatesCheckWorker#@androidx.work.systemjobscheduler@org.lineageos.updater/androidx.work.impl.background.systemjob.SystemJobService",
    "    Run time: earliest=+15h31m32s796ms, latest=none, original latest=none",
    "  JOB #u0a137/8: 20b8835 com.android.permissioncontroller/.Svc",
    "    Run time: earliest=+1h, latest=none",
  ].join("\n");
  assert.deepEqual(parseJobEarliest(earliestDump), { "24": "+15h31m32s796ms" });
  assert.equal(pickUpdaterCheckJob(rows.filter((r) => r.id !== id1)).ok, false);
  assert.equal(pickUpdaterCheckJob([...rows, { ...rows[0], id: id3.replace("3333", "4444"), jobId: "12" }]).ok, false);
  assert.equal(pickUpdaterCheckJob([]).ok, false);
});

// ---------------------------------------------------------------------------------------- Comet Q (HID keyboard)

import { COMET_Q, H264_SNAPSHOT_ERROR, parseEvents, parseWarmSnapshot, type CometBackend } from "./comet.mts";
import { mdnsEndpoint, parseWindowState } from "./device-ops.mts";

const fakeComet = (log: string[], hid = true): CometBackend => ({
  info: () => ({ reachable: true, hidOnline: hid, keyboardOnline: hid, atxEnabled: false, detail: hid ? "hid online" : "hid offline" }),
  snapshot: (file) => (log.push(`snap ${path.basename(file)}`), sha(file)),
  key: (k) => void log.push(`key ${k}`),
  type: (t) => void log.push(`type ${t}`),
});
const MDNS = [`adb-${SERIAL}-AbCdEf\t_adb-tls-connect._tcp\t192.168.1.35:40153`];

async function cometSetup() {
  const w = await setup({ "comet-hid": "confirmed", "wifi-adb": "confirmed" });
  return w;
}
const cctx = (w: Writer, log: string[], over: Partial<DevicePort> = {}, hid = true) => ({
  writer: w, runner: pxeRunner([]), port: { ...port([], MDNS), ...over }, gate: gate(), now: () => at(1),
  comet: fakeComet(log, hid), evidenceDir: "/tmp/device-ops-test-evidence", sleep: () => {},
});

test("Comet actions: target, procedure and allowlist are checked at VALIDATE_ONLY", async () => {
  const w = await cometSetup();
  const f = factsOf(w, DEVICE);
  const ok = (a: string, p: object) => validateAction(a, "c1", f, at(1), "VALIDATE_ONLY", undefined, p);
  assert.equal(ok("comet-key", { procedure: "unlock-device", keys: "Space,Enter" }).decision, "allow-validate-only");
  assert.ok(ok("comet-key", { procedure: "unlock-device", keys: "ControlLeft+AltLeft+Delete" }).reasons.includes("key-not-allowed:ControlLeft+AltLeft+Delete"));
  assert.ok(ok("comet-key", { procedure: "factory-reset", keys: "Enter" }).reasons.includes("unknown-procedure:factory-reset"));
  assert.ok(ok("comet-key", { keys: "Enter" }).reasons.includes("unknown-procedure:"));
  assert.ok(ok("comet-type", { procedure: "unlock-device", text: "adb shell rm -rf /data" }).reasons.includes("text-not-allowed"));
  assert.equal(ok("comet-type", { procedure: "unlock-device", credentialRef: "7735hs-609cbf.test-pin" }).decision, "allow-validate-only");
  assert.ok(ok("comet-type", { procedure: "unlock-device", credentialRef: "other.pin" }).reasons.includes("credential-not-allowed:other.pin"));
  assert.ok(ok("comet-type", { procedure: "unlock-device", credentialRef: "7735hs-609cbf.test-pin", text: "0000" }).reasons.includes("text-and-credential"));
  // only the device Comet Q is wired to
  assert.ok(validateAction("comet-key", "c1", { ...f, deviceId: "other-pc" }, at(1), "VALIDATE_ONLY", undefined, { procedure: "unlock-device", keys: "Enter" }).reasons.includes("comet-target-mismatch:other-pc"));
  // comet-hid must have been confirmed by comet-info within 30 minutes
  assert.ok(validateAction("comet-key", "c1", f, at(45), "VALIDATE_ONLY", undefined, { procedure: "unlock-device", keys: "Enter" }).reasons.includes("stale-control-path:comet-hid"));
  // the receipt binds the parameters
  const v = await validate(cctx(w, []), "comet-key", DEVICE, { runId: "k1", params: { procedure: "unlock-device", keys: "Enter" } });
  assert.notEqual(v.receipt, ok("comet-key", { procedure: "unlock-device", keys: "Escape" }).receipt);
  assert.equal(COMET_Q.targetDeviceId, DEVICE);
});

test("unlock-device: wake, PIN by reference, Enter, then user 0 RUNNING_UNLOCKED; snapshots before and after each step", async () => {
  const w = await cometSetup();
  const log: string[] = [];
  let unlocked = false;
  const ctx = cctx(w, log, { userState: () => ({ ok: true, state: unlocked ? "RUNNING_UNLOCKED" : "RUNNING_LOCKED", detail: "" }) });
  const realKey = ctx.comet.key;
  ctx.comet.key = (k) => { realKey(k); if (k === "Enter" && log.includes("type 0000")) unlocked = true; };
  const v = await validate(ctx, "unlock-device", DEVICE, { runId: "unlock-1", params: { via: "comet" } });
  assert.equal(v.decision, "allow-validate-only");
  const r = await execute(ctx, "unlock-1", v.receipt, "owner directive 2026-12-19");
  assert.equal(r.state, "done");
  assert.match(r.summary, /RUNNING_LOCKED -> RUNNING_UNLOCKED/);
  assert.deepEqual(log.filter((l) => !l.startsWith("snap")), ["key ShiftLeft", "key Space", "type 0000", "key Enter"]);
  assert.equal(log.filter((l) => l.startsWith("snap")).length, 8);
  assert.equal(deviceState(w, DEVICE).device.userState, "RUNNING_UNLOCKED");
  const children = deviceState(w, DEVICE).runs.filter((x) => String(x.runId).startsWith("unlock-1."));
  assert.equal(children.length, 4);
  assert.ok(children.every((c) => c.state === "done" && /^[0-9a-f]{64}$/.test(String(c.evidenceSha256))));
  // the PIN value never enters the journal: only its reference
  const journal = readFileSync(w.journal.file, "utf8");
  assert.ok(journal.includes("7735hs-609cbf.test-pin"));
  assert.ok(!/"(text|keys|sent)":"0000"/.test(journal) && !journal.includes("credential 0000"));
});

test("unlock-device sends nothing when already unlocked, and stops when HID is offline", async () => {
  const w = await cometSetup();
  const log: string[] = [];
  const v = await validate(cctx(w, log), "unlock-device", DEVICE, { runId: "u2" });
  assert.equal((await execute(cctx(w, log), "u2", v.receipt, "x")).summary, "user 0 already RUNNING_UNLOCKED; nothing sent");
  assert.deepEqual(log, []);
  const w2 = await cometSetup();
  const log2: string[] = [];
  const locked = { userState: () => ({ ok: true, state: "RUNNING_LOCKED", detail: "" }) };
  const v2 = await validate(cctx(w2, log2, locked, false), "unlock-device", DEVICE, { runId: "u3", params: { via: "comet" } });
  const r2 = await execute(cctx(w2, log2, locked, false), "u3", v2.receipt, "x");
  assert.equal(r2.state, "failed");
  assert.match(r2.summary, /comet not ready/);
  assert.deepEqual(log2, []);
});

test("enable-wireless-debugging does not touch the device when adb mDNS already lists it", async () => {
  const w = await cometSetup();
  const log: string[] = [];
  const connects: string[] = [];
  const ctx = cctx(w, log, { adbConnect: (e) => (connects.push(e), { ok: true, detail: `connected to ${e}` }) });
  const v = await validate(ctx, "enable-wireless-debugging", DEVICE, { runId: "ewd" });
  const r = await execute(ctx, "ewd", v.receipt, "x");
  assert.equal(r.state, "done");
  assert.deepEqual(log, []);
  assert.deepEqual(connects, ["192.168.1.35:40153"]);
  const w2 = await cometSetup();
  const log2: string[] = [];
  const ctx2 = cctx(w2, log2, { mdnsServices: () => [] });
  const v2 = await validate(ctx2, "enable-wireless-debugging", DEVICE, { runId: "ewd2" });
  const r2 = await execute(ctx2, "ewd2", v2.receipt, "x");
  assert.equal(r2.state, "failed");
  assert.deepEqual(log2.filter((l) => !l.startsWith("snap")), ["key ShiftLeft"]);
});

test("a snapshot the Comet cannot take (display asleep) is recorded, not fatal", async () => {
  const w = await cometSetup();
  const log: string[] = [];
  const ctx = cctx(w, log);
  ctx.comet.snapshot = () => { throw new Error("streamer offline: no video client"); };
  const v = await validate(ctx, "comet-wake", DEVICE, { runId: "wk", params: { procedure: "unlock-device" } });
  const r = await execute(ctx, "wk", v.receipt, "x");
  assert.equal(r.state, "done");
  assert.match(r.summary, /snapshot before unavailable after unavailable/);
  assert.deepEqual(log, ["key ShiftLeft"]);
});

test("Comet keys and text are sent only after a live frame; nothing is sent blind", async () => {
  const w = await cometSetup();
  const log: string[] = [];
  const ctx = cctx(w, log);
  ctx.comet.snapshot = () => { throw new Error("no video signal"); };
  const v = await validate(ctx, "comet-key", DEVICE, { runId: "blind", params: { procedure: "unlock-device", keys: "Enter" } });
  const r = await execute(ctx, "blind", v.receipt, "x");
  assert.equal(r.state, "failed");
  assert.match(r.summary, /no live frame before comet-key; nothing sent/);
  assert.deepEqual(log, []);
});

test("adb input actions: procedure, keycode allowlist and credential reference are checked at VALIDATE_ONLY", async () => {
  const w = await cometSetup();
  const f = factsOf(w, DEVICE);
  const ok = (a: string, p: object) => validateAction(a, "a1", f, at(1), "VALIDATE_ONLY", undefined, p);
  assert.equal(ok("adb-key", { procedure: "unlock-device", keys: "KEYCODE_WAKEUP" }).decision, "allow-validate-only");
  assert.ok(ok("adb-key", { procedure: "unlock-device", keys: "KEYCODE_POWER" }).reasons.includes("key-not-allowed:KEYCODE_POWER"));
  assert.ok(ok("adb-key", { keys: "KEYCODE_ENTER" }).reasons.includes("unknown-procedure:"));
  assert.ok(ok("adb-type", { procedure: "unlock-device", text: "rm -rf /data" }).reasons.includes("free-text-not-allowed"));
  assert.equal(ok("adb-type", { procedure: "unlock-device", credentialRef: "7735hs-609cbf.test-pin" }).decision, "allow-validate-only");
  assert.ok(ok("adb-type", { procedure: "unlock-device", credentialRef: "other.pin" }).reasons.includes("credential-not-allowed:other.pin"));
  assert.ok(ok("unlock-device", { via: "ssh" }).reasons.includes("via-not-allowed:ssh"));
  assert.ok(ok("adb-key", { procedure: "unlock-device", keys: "KEYCODE_ENTER", via: "adb" }).reasons.includes("via-not-allowed:adb"));
  // no adb path, no adb input
  const w2 = await setup({ "comet-hid": "confirmed", "wifi-adb": "unavailable" });
  assert.ok(validateAction("adb-key", "a2", factsOf(w2, DEVICE), at(1), "VALIDATE_ONLY", undefined, { procedure: "unlock-device", keys: "KEYCODE_WAKEUP" }).reasons.includes("no-control-path:wifi-adb|wired-adb"));
});

test("unlock-device prefers adb when adb is connected: window-state check, WAKEUP, MENU, PIN by reference, ENTER", async () => {
  const w = await cometSetup();
  const log: string[] = [];
  const adbLog: string[] = [];
  let unlocked = false;
  const ctx = cctx(w, log, {
    ...port(adbLog, MDNS),
    userState: () => ({ ok: true, state: unlocked ? "RUNNING_UNLOCKED" : "RUNNING_LOCKED", detail: "" }),
    inputKey: (e, k) => { adbLog.push(`${e} keyevent ${k}`); if (k === "KEYCODE_ENTER" && adbLog.some((l) => l.endsWith("text 0000"))) unlocked = true; return { ok: true, detail: k }; },
    inputText: (e, v) => (adbLog.push(`${e} text ${v}`), { ok: true, detail: "input text (credential value withheld)" }),
  });
  const v = await validate(ctx, "unlock-device", DEVICE, { runId: "ua" });
  assert.equal(v.decision, "allow-validate-only");
  const r = await execute(ctx, "ua", v.receipt, "coordinator 2026-12-19");
  assert.equal(r.state, "done");
  assert.match(r.summary, /via adb: user 0 RUNNING_LOCKED -> RUNNING_UNLOCKED/);
  assert.deepEqual(adbLog, ["192.168.1.35:40153 keyevent KEYCODE_WAKEUP", "192.168.1.35:40153 keyevent KEYCODE_MENU", "192.168.1.35:40153 text 0000", "192.168.1.35:40153 keyevent KEYCODE_ENTER"]);
  assert.deepEqual(log, []); // no Comet keys
  const children = deviceState(w, DEVICE).runs.filter((x) => String(x.runId).startsWith("ua."));
  assert.deepEqual(children.map((c) => c.actionName), ["adb-key", "adb-key", "adb-type", "adb-key"]);
  const journal = readFileSync(w.journal.file, "utf8");
  assert.ok(!journal.includes("text 0000") && !/"(text|keys|sent)":"0000"/.test(journal));
});

test("unlock-device over adb sends no PIN when the screen is not on with the keyguard showing after the wake", async () => {
  const w = await cometSetup();
  const adbLog: string[] = [];
  const ctx = cctx(w, [], {
    ...port(adbLog, MDNS),
    userState: () => ({ ok: true, state: "RUNNING_LOCKED", detail: "" }),
    windowState: () => ({ ok: true, keyguardShowing: true, screenOn: false, detail: "keyguard true screen false" }),
  });
  const v = await validate(ctx, "unlock-device", DEVICE, { runId: "ub" });
  const r = await execute(ctx, "ub", v.receipt, "x");
  assert.equal(r.state, "failed");
  assert.match(r.summary, /after wake: keyguard true screen false; PIN not sent/);
  assert.deepEqual(adbLog, ["keyevent KEYCODE_WAKEUP"]);
  // no keyguard at all: nothing is sent
  const w2 = await cometSetup();
  const adbLog2: string[] = [];
  const ctx2 = cctx(w2, [], { ...port(adbLog2, MDNS), userState: () => ({ ok: true, state: "RUNNING_LOCKED", detail: "" }), windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "keyguard false screen true" }) });
  const v2 = await validate(ctx2, "unlock-device", DEVICE, { runId: "uc" });
  assert.match((await execute(ctx2, "uc", v2.receipt, "x")).summary, /no keyguard showing/);
  assert.deepEqual(adbLog2, []);
});

test("parsers: warm-snapshot report (stream client held; frame or the reason there is none)", () => {
  assert.deepEqual(parseWarmSnapshot('noise\n{"warm": true, "frames": [{"file": "a.jpg", "sha256": "ab", "bytes": 9}]}'), { warm: true, sha256: "ab", error: undefined });
  assert.deepEqual(parseWarmSnapshot('{"warm": true, "frames": [{"file": "a.jpg", "error": "UnavailableError: no video signal"}]}'), { warm: true, sha256: undefined, error: "UnavailableError: no video signal" });
  // 2026-12-19: GL sends H.264 at 1920x1080; the JPEG snapshot fails and the h264-snapshot mode is used instead
  const h264Error = "SnapshotFormatError: snapshot returned non-JPEG bytes (header 00 00 00 01)";
  assert.ok(H264_SNAPSHOT_ERROR.test(parseWarmSnapshot(`{"warm": true, "frames": [{"file": "a.jpg", "error": "${h264Error}"}]}`).error ?? ""));
  assert.ok(!H264_SNAPSHOT_ERROR.test("UnavailableError: no video signal"));
  assert.deepEqual(parseWarmSnapshot('{"warm": true, "decoder": "ffmpeg-h264", "frames": [{"file": "a.jpg", "sha256": "cd", "bytes": 13683, "h264Bytes": 4662, "accessUnits": 30}], "messages": 31}'), { warm: true, sha256: "cd", error: undefined });
  assert.equal(parseWarmSnapshot("").error, "no warm-snapshot report");
});

test("parsers: dumpsys window keyguard and screen state", () => {
  assert.deepEqual(parseWindowState("  KeyguardController:\n    mKeyguardShowing=true\n  mAwake=true\n"), { keyguardShowing: true, screenOn: true });
  assert.deepEqual(parseWindowState("mShowingLockscreen=false mScreenOnFully=false"), { keyguardShowing: false, screenOn: false });
  assert.deepEqual(parseWindowState("nothing"), { keyguardShowing: "unknown", screenOn: "unknown" });
});

test("parsers: kvmd events, dumpsys user, adb mDNS endpoint", () => {
  const ev = [
    JSON.stringify({ event_type: "hid", event: { enabled: true, online: true, connected: true, keyboard: { online: true }, mouse: { online: true } } }),
    JSON.stringify({ event_type: "atx", event: { enabled: false } }),
  ].join("\n");
  assert.deepEqual({ ...parseEvents(ev), detail: "" }, { reachable: true, hidOnline: true, keyboardOnline: true, atxEnabled: false, detail: "" });
  assert.equal(parseEvents("not json").reachable, false);
  assert.equal(parseEvents(JSON.stringify({ event_type: "hid", event: { online: true, keyboard: { online: false } } })).keyboardOnline, false);
  const dumpsys = "Users:\n  UserInfo{0:Owner:c13} running\n    State: RUNNING_LOCKED\n  UserInfo{10:Guest:404}\n    State: -1\n";
  assert.equal(parseUserState(dumpsys), "RUNNING_LOCKED");
  assert.equal(parseUserState("nothing"), "unknown");
  assert.equal(mdnsEndpoint(MDNS, sha(SERIAL)), "192.168.1.35:40153");
  assert.equal(mdnsEndpoint(MDNS, sha("OTHER")), undefined);
});

test("updater-install picks the single feed-offer row of the expected size, never the stale local row", () => {
  const xml = `<hierarchy><node text="アップデートを確認" content-desc="" bounds="[100,200][300,260]" /><node text="" content-desc="" bounds="[0,0][10,10]" /><node text="A &amp; B" content-desc="" bounds="[0,0][20,20]" /></hierarchy>`;
  assert.deepEqual(parseUiNodes(xml), [{ text: "アップデートを確認", desc: "", x: 200, y: 230 }, { text: "A & B", desc: "", x: 10, y: 10 }]);
  assert.equal(sizeMatches("アップデートのサイズ: 1.3 GB", 1318883615), true);
  assert.equal(sizeMatches("Update size: 1.32 GB", 1318883615), true);
  assert.equal(sizeMatches("アップデートのサイズ: 1.4 GB", 1318883615), false);
  assert.equal(sizeMatches("アップデートのサイズ: 980 MB", 1318883615), false);
  const n = (text: string, x = 1, y = 1, desc = ""): UiNode => ({ text, desc, x, y });
  const s0 = { checked: true, reboot: true };
  assert.equal(updaterUiStep([n("OK"), n("キャンセル")], s0).kind, "tap");
  assert.equal(updaterUiStep([n("Pause"), n("Cancel")], s0).kind, "wait");
  assert.equal(updaterUiStep([n("インストールエラー")], s0).kind, "fail");
  assert.equal(updaterUiStep([n("再起動")], s0).kind, "wait"); // a Reboot button alone is not "pending reboot"
  assert.equal(updaterUiStep([n("保留中の再起動を更新"), n("再起動")], s0).kind, "tap");
  // 2026-12-19 on the 7735HS: the state is a suffix of the row summary, beside the stale local row
  const pendingScreen = [n("LineageOS 24.0 • 保留中の再起動を更新"), n("アップデートのサイズ: 1.3 GB"), n("再起動", 1030, 395), n("", 1864, 395, "その他のオプション"), n("LineageOS ローカルアップデート • ダウンロードが完了しました")];
  assert.deepEqual(updaterUiStep(pendingScreen, s0), { kind: "tap", node: n("再起動", 1030, 395), why: "reboot (Updater button)" });
  assert.equal(updaterUiStep([n("LineageOS 24.0 • インストールエラー")], s0).kind, "fail");
  const rebootTaps: string[] = [];
  const pendingPort = { updaterOpen: () => ({ ok: true, detail: "open" }), uiNodes: () => pendingScreen, sleep: () => {}, back: () => {}, tap: (_e: string, x: number, y: number) => { rebootTaps.push(`${x},${y}`); } } as unknown as DevicePort;
  const pr = updaterInstall(pendingPort, "10.0.0.1:5555", 1318883615, { taps: 24, steps: 5, stepMs: 0, settleMs: 0 });
  assert.equal(pr.ok, true);
  assert.deepEqual(rebootTaps, ["1030,395"]);
  assert.equal(rowSource([n("LineageOS ダウンロードで表示")]), "remote");
  assert.equal(rowSource([n("アップデートのエクスポート"), n("削除")]), "local");
  assert.equal(rowSource([n("x")]), "unknown");

  // The 7735HS on 2026-12-19: two collapsed rows (the 140 feed offer and a stale local import), one behind "See 1 more".
  const collapsed = [n("アップデートを確認", 1440, 120), n("12月5日", 1070, 223), n("LineageOS 24.0", 1095, 246), n("See 1 more", 1058, 294)];
  const listed = [n("12月5日", 1070, 223), n("LineageOS 24.0", 1095, 246), n("12月5日", 1070, 323), n("LineageOS 24.0", 1095, 346)];
  const row = (top: number, size: string) => [n(`アップデートのサイズ: ${size}`, 1100, top + 60), n("インストール", 1060, top + 120), n("", 1800, top + 120, "その他のオプション")];
  const open1 = [n("12月5日", 1070, 223), n("LineageOS 24.0", 1095, 246), ...row(246, "1.3 GB"), n("12月5日", 1070, 523), n("LineageOS 24.0", 1095, 546)];
  const openBoth = (first: string, second: string) => [n("12月5日", 1070, 223), n("LineageOS 24.0", 1095, 246), ...row(246, first), n("12月5日", 1070, 523), n("LineageOS 24.0", 1095, 546), ...row(546, second)];
  const run = (first: string, second: string, menus: string[][]) => {
    const taps: string[] = [];
    let state = "collapsed", menu = -1;
    const screen = (): UiNode[] => {
      if (state === "menu") return menus[menu].map((t) => n(t, 1700, 500));
      return ({ collapsed, listed, open1, both: openBoth(first, second), dialog: [n("アップデートを適用"), n("OK", 1300, 700), n("キャンセル", 1100, 700)], installing: [n("システムアップデートをインストール中")], pending: [n("保留中の再起動を更新"), n("再起動", 1060, 366)] } as Record<string, UiNode[]>)[state];
    };
    const port = {
      updaterOpen: () => ({ ok: true, detail: "open" }), uiNodes: screen, sleep: () => {},
      back: () => { taps.push("BACK"); state = "both"; },
      tap: (_e: string, x: number, y: number) => {
        taps.push(`${x},${y}`);
        if (state === "collapsed" && y === 294) state = "listed";
        else if (state === "listed" && y === 246) state = "open1";
        else if (state === "open1" && y === 546) state = "both";
        else if (state === "both" && x === 1800) { menu += 1; state = "menu"; }
        else if (state === "both" && x === 1060) state = "dialog";
        else if (state === "dialog" && x === 1300) state = "installing";
        else if (state === "pending") state = "rebooting";
      },
    } as unknown as DevicePort;
    let polls = 0;
    const wrapped = { ...port, uiNodes: () => { if (state === "installing" && ++polls > 2) state = "pending"; return screen(); } } as DevicePort;
    return { r: updaterInstall(wrapped, "10.0.0.1:5555", 1318883615, { taps: 24, steps: 20, stepMs: 0, settleMs: 0 }), taps };
  };
  const remote = ["LineageOS ダウンロードで表示"], local = ["アップデートのエクスポート", "削除"];
  const second = run("1.3 GB", "1.3 GB", [local, remote]);
  assert.equal(second.r.ok, true, second.r.summary);
  assert.deepEqual(second.taps, ["1440,120", "1058,294", "1095,246", "1095,546", "1800,366", "BACK", "1800,666", "BACK", "1060,666", "1300,700", "1060,366"]);
  const both = run("1.3 GB", "1.3 GB", [remote, remote]);
  assert.equal(both.r.ok, false);
  assert.match(both.r.summary, /2 rows are a feed offer/);
  assert.ok(!both.taps.includes("1060,366") && !both.taps.includes("1060,666"));
  const wrongSize = run("1.3 GB", "1.1 GB", [local, remote]);
  assert.equal(wrongSize.r.ok, false);
  assert.ok((wrongSize.r.evidence as { screen?: string[] }).screen?.length);
  const locked = updaterInstall({ updaterOpen: () => ({ ok: false, detail: "keyguard true" }) } as unknown as DevicePort, "10.0.0.1:5555", 1);
  assert.equal(locked.ok, false);
});

test("trigger-ota-check sees WorkManager delaying the periodic check instead of running it", () => {
  const log = "1797000100.900  2973  2990 D WM-WorkerWrapper: Delaying execution for org.lineageos.updater.updatescheck.UpdatesCheckWorker because it is being executed before schedule.";
  assert.equal(workDelayed(log, 1797000100), true);
  assert.equal(workDelayed(log, 1797000200), false);
  assert.equal(workDelayed("1797000100.9 1 1 D WM-WorkerWrapper: Worker result SUCCESS for Work", 1797000000), false);
});

test("updater-install needs user 0 unlocked, an idle update_engine and the OTA window, and plans the wireless-debugging step", async () => {
  const locked = await setup({ "wifi-adb": "confirmed" }, { otaWindow: JSON.stringify({ open: true }), userState: "RUNNING_LOCKED" });
  assert.ok(validateAction("updater-install", "u1", factsOf(locked, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("user-not-unlocked:RUNNING_LOCKED"));
  const w = await setup({ "wifi-adb": "confirmed" }, { otaWindow: JSON.stringify({ open: true }), userState: "RUNNING_UNLOCKED" });
  assert.ok(validateAction("updater-install", "u2", factsOf(w, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("expect-bytes-required"));
  const v = validateAction("updater-install", "u2", factsOf(w, DEVICE), at(1), "VALIDATE_ONLY", undefined, { expectBytes: 1318883615 });
  assert.equal(v.decision, "allow-validate-only");
  assert.deepEqual(v.humanSteps.map((h) => h.stepId), ["u2.wireless-debugging-on"]);
});

test("a stale path the action does not need does not block it: adb-connect refreshes a stale wifi-adb path", async () => {
  const w = await setup({ "wifi-adb": "confirmed", pxe: "confirmed" });
  const f = factsOf(w, DEVICE);
  assert.ok(!validateAction("adb-connect", "a1", f, at(45), "VALIDATE_ONLY").reasons.some((r) => r.startsWith("stale-control-path")));
  assert.ok(validateAction("readback-device", "a2", f, at(45), "VALIDATE_ONLY").reasons.includes("stale-control-path:wifi-adb"));
});

test("boot-reports: newest reports of the unit from BOOT_REPORTS, read only (AWAI-4332)", async () => {
  const { bootReports } = await import("./device-ops.mts");
  const store: Record<string, string> = {
    "boot/7735hs-609cbf/2026-12-20T00:40:00.000Z": JSON.stringify({ unit: "7735hs-609cbf", build: "1796450143", slot: "b", vbstate: "green", dataKiB: 1, bootCount: 2, userUnlocked: false, receivedAt: "2026-12-20T00:40:00.000Z" }),
    "boot/7735hs-609cbf/2026-12-19T23:00:00.000Z": JSON.stringify({ unit: "7735hs-609cbf", build: "1796450138", slot: "a", receivedAt: "2026-12-19T23:00:00.000Z" }),
    "boot/other/2026-12-20T00:00:00.000Z": "{}",
  };
  const kv = { list: (p: string) => Object.keys(store).filter((k) => k.startsWith(p)), get: (k: string) => store[k] };
  const r = bootReports(kv, "7735hs-609cbf");
  assert.equal(r.total, 2);
  assert.equal((r.latest as Record<string, unknown>).build, "1796450143");
  assert.deepEqual(r.reports.map((x) => x.key), ["boot/7735hs-609cbf/2026-12-19T23:00:00.000Z", "boot/7735hs-609cbf/2026-12-20T00:40:00.000Z"]);
  assert.equal(bootReports(kv, "7735hs-609cbf", 1).reports.length, 1);
  assert.equal(bootReports({ list: () => [], get: () => undefined }, "7735hs-609cbf").latest, null);
  assert.throws(() => bootReports(kv, "../x"));
});

test("device procedures include the generic standard-app local-vm install, launch, status and capture set", () => {
  const source = readFileSync(new URL("./device-ops-ontology.mts", import.meta.url), "utf8");
  const procedures = JSON.parse(/export const DEVICE_PROCEDURE_NAMES = (\[[^\]]*\])/.exec(source)![1].replace(/,(\s*\])/g, "$1"));
  for (const name of ["standard-app-status", "standard-app-install", "standard-app-launch", "standard-app-screenshot", "standard-app-screen-record"]) {
    assert.ok(procedures.includes(name), name);
  }
  const run = compiledAction("record-device-action-run");
  assert.ok(run?.parameters.has("actionName"));
  assert.ok(run?.parameters.has("mode"));
  assert.ok(run?.parameters.has("validateReceiptDigest"));
});
