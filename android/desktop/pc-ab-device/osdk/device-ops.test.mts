// Tests of device-ops.mts (codex:device-ops-ontology): Actions validate then execute with the receipt, control-path
// preservation, HumanStep ordering on completion signals, and fleet-ops refusing PXE runs without an admitted
// DeviceActionRun. Fakes only: nothing here reaches adb, ssh, the gate CLI, Comet Q or an OSDK server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  CONTROL_PATH_KINDS, DEVICE_ACTION_NAMES, DEVICE_FUNCTION_NAMES, HUMAN_STEP_SIGNALS, RELOCATE_DONE_STEP,
  LEGACY_OSDK_PACKAGES, parseLegacyOsdkPackageList, type LegacyOsdkPackage, type LegacyOsdkPackageInfo,
  UPDATER_CHECK_WORKER, UPDATER_PLATFORM_CERT_SHA256, cometInfo, computeOtaWindow, controlPathsAvailable, countUpdaterNotifications, deriveUpdateEngine, updaterServiceForeground, deviceState, execute, factsOf, humanNext,
  findWifiConsentAllowButton, hasAgentAccessLeaseNotification, isValidIpv4Port, mdnsPairingEndpoint, mdnsSeesDevice, otaWindowOpenAt, parseAapt2Badging, parseAccessibilityBinding, parseAgentAccessPackage, parseAgentAccessUi, parseApksignerCerts, parseDfKib, parseInstalledUpdaterPackage, parseJobDurationMs, parseLeaseOverlayBar, parseLeaseOverlayDump, parsePackagePermissionAudit, parseRedactedHierarchySummary, parseUserState, parseSchedulerJobIds, parseSchedulerJobs, parseJobEarliest, parseUiNodes, parseWorkDiagnostics, redactSensitiveLogLine, extractPairingCodeFromLines, rowSource, sizeMatches, summarizeUpdaterUi, updaterInstall, updaterReboot, updaterUiStep, verifyAgentAccessLeaseWindow, verifyAgentAccessPairing, verifyUpdaterLedger, workDelayed, cli as deviceOpsCli, enrolledControllers, planControllerRevocation, ENROLLED_CONTROLLER_DANGO_WIRE, dangoControllerScopeDigest, renderControllerDangoCaveats, type AgentAccessState, type EnrolledControllerRecord, type InstalledUpdaterInfo, type LocalApkInfo, type UiNode, pickUpdaterCheckJob, seed, shipOsAssess, validate, validateAction,
  type DevicePort, type DeviceSeed, type ObservedSignal, type SignalSource,
} from "./device-ops.mts";
import { platformState } from "./platform-state.mts";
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
  back: () => {},
  home: () => {},
  sleep: () => {},
  agentAccessState: () => ({
    ok: true, installed: true, hasAgentAccessActivity: true, hasLeaseOverlayService: true, hasLeaseReceiver: true,
    settingsTileResolves: true, grantedPermissions: { MANAGE_DEBUGGING: true, WRITE_SECURE_SETTINGS: true },
    adbWifiEnabled: true, developmentSettingsEnabled: true, leaseServiceRunning: false, leaseActive: false,
    mdnsConnectPresent: true, mdnsPairingPresent: false, detail: "installed=true",
  }),
  agentAccessOpen: () => ({ ok: true, detail: "open" }),
  userState: () => ({ ok: true, state: "RUNNING_UNLOCKED", detail: "user 0 RUNNING_UNLOCKED" }),
  windowState: () => ({ ok: true, keyguardShowing: true, screenOn: true, detail: "keyguard true screen true" }),
  inputKey: (e, k) => (log.push(`keyevent ${k}`), { ok: true, detail: `keyevent ${k}` }),
  inputText: (e, v) => (log.push(`input text ${v}`), { ok: true, detail: "input text (credential value withheld)" }),
  inspectUpdaterApk: () => ({ ok: true, sha256: "f3f6d0238aa8deb1267d25f307f20d1f39f82ad53c7cc920971f7a0cf87050f1", packageName: "org.lineageos.updater", versionCode: 3, verified: true, signerCount: 1, certSha256: UPDATER_PLATFORM_CERT_SHA256, detail: "fake local apk" }),
  updaterPackageInfo: () => ({ ok: true, installed: true, apkPath: "/system_ext/priv-app/Updater/Updater.apk", versionCode: 1, certSha256: UPDATER_PLATFORM_CERT_SHA256, isUpdatedSystemApp: false, defaultToDeviceProtectedStorage: true, detail: "fake installed updater" }),
  installUpdaterApk: (e, a) => (log.push(`install ${e} ${a}`), { ok: true, detail: "Success" }),
  uninstallUpdaterUpdate: (e) => (log.push(`uninstall-system-updates ${e}`), { ok: true, exitCode: 0, detail: "Uninstalling updates to org.lineageos.updater..." }),
  legacyOsdkPackageInfo: (_e, pkg) => ({ ok: true, packageName: pkg, installed: false, isDataApp: false, detail: `${pkg} absent` }),
  uninstallLegacyOsdkApp: (e, pkg) => (log.push(`uninstall ${e} ${pkg}`), { ok: true, detail: "Success" }),
  screenNavState: () => ({
    ok: true,
    accessibility: { accessibilityEnabled: true, serviceEnabled: true, serviceBound: true, capabilities: 129 },
    hierarchy: { hierarchyAvailable: true, sensitiveScreenRedacted: false, nodeCount: 10, clickableCount: 3, packages: ["network.awai.home"], redaction: "ADR-0093" },
    itonami: { installed: true, versionCode: "1004", postNotificationsRequested: false, recordAudioGranted: true, recordAudioAppOpMode: "allow" },
    agentAccess: { installed: true, versionCode: "2", postNotificationsRequested: true, postNotificationsGranted: true, systemAlertWindowAppOpMode: "default" },
    detail: "ok",
  }),
  adbPair: (e, c) => (log.push(`pair ${e} digits=${c.length}`), { ok: true, detail: "Successfully paired" }),
  platformState: (_endpoint, now) => platformState(() => "", now),
  agentAccessDiagnostics: () => ({ ok: true, totalLines: 1, lines: ["I AwaiAgentAccess: pairing session requested"], detail: "redacted lines=1/1", redaction: "ADR-0093" }),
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
  assert.deepEqual(JSON.parse(String(d.otaWindow)), { open: true, blackoutUtc: "23:20-01:20", source: "static-fallback" });

  const locked = await setup({ "wifi-adb": "confirmed" }, { otaWindow: JSON.stringify({ open: true }), userState: "RUNNING_LOCKED" });
  assert.ok((await validate({ ...ctx, writer: locked }, "trigger-ota-check", DEVICE, { runId: "ota-l" })).reasons.includes("user-not-unlocked:RUNNING_LOCKED"));
  const ota = await setup({ "wifi-adb": "confirmed" }, { otaWindow: JSON.stringify({ open: true }), userState: "RUNNING_UNLOCKED" });
  const octx = { ...ctx, writer: ota };
  const vo = await validate(octx, "trigger-ota-check", DEVICE, { runId: "ota" });
  assert.equal(vo.decision, "allow-validate-only");
  assert.equal((await execute(octx, "ota", vo.receipt, "x")).state, "done");
  assert.match(String(ota.journal.objects().get("DeviceActionRun")?.get("ota")?.resultSummary), /hand-started job 7/);

  const profile = new URL("./ship-os-7735hs.json", import.meta.url);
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
  comet: fakeComet(log, hid), evidenceDir: "/tmp/device-ops-test-evidence", sleep: () => {}, credentialValue: () => "13572468",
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
  assert.ok(ok("comet-type", { procedure: "unlock-device", credentialRef: "7735hs-609cbf.test-pin", text: "13572468" }).reasons.includes("text-and-credential"));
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
  ctx.comet.key = (k) => { realKey(k); if (k === "Enter" && log.includes("type 13572468")) unlocked = true; };
  const v = await validate(ctx, "unlock-device", DEVICE, { runId: "unlock-1", params: { via: "comet" } });
  assert.equal(v.decision, "allow-validate-only");
  const r = await execute(ctx, "unlock-1", v.receipt, "owner directive 2026-12-19");
  assert.equal(r.state, "done");
  assert.match(r.summary, /RUNNING_LOCKED -> RUNNING_UNLOCKED/);
  assert.deepEqual(log.filter((l) => !l.startsWith("snap")), ["key ShiftLeft", "key Space", "type 13572468", "key Enter"]);
  assert.equal(log.filter((l) => l.startsWith("snap")).length, 8);
  assert.equal(deviceState(w, DEVICE).device.userState, "RUNNING_UNLOCKED");
  const children = deviceState(w, DEVICE).runs.filter((x) => String(x.runId).startsWith("unlock-1."));
  assert.equal(children.length, 4);
  assert.ok(children.every((c) => c.state === "done" && /^[0-9a-f]{64}$/.test(String(c.evidenceSha256))));
  // the PIN value never enters the journal: only its reference
  const journal = readFileSync(w.journal.file, "utf8");
  assert.ok(journal.includes("7735hs-609cbf.test-pin"));
  assert.ok(!/"(text|keys|sent)":"13572468"/.test(journal) && !journal.includes("credential 13572468"));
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
    inputKey: (e, k) => { adbLog.push(`${e} keyevent ${k}`); if (k === "KEYCODE_ENTER" && adbLog.some((l) => l.endsWith("text 13572468"))) unlocked = true; return { ok: true, detail: k }; },
    inputText: (e, v) => (adbLog.push(`${e} text ${v}`), { ok: true, detail: "input text (credential value withheld)" }),
  });
  const v = await validate(ctx, "unlock-device", DEVICE, { runId: "ua" });
  assert.equal(v.decision, "allow-validate-only");
  const r = await execute(ctx, "ua", v.receipt, "coordinator 2026-12-19");
  assert.equal(r.state, "done");
  assert.match(r.summary, /via adb: user 0 RUNNING_LOCKED -> RUNNING_UNLOCKED/);
  assert.deepEqual(adbLog, ["192.168.1.35:40153 keyevent KEYCODE_WAKEUP", "192.168.1.35:40153 keyevent KEYCODE_MENU", "192.168.1.35:40153 text 13572468", "192.168.1.35:40153 keyevent KEYCODE_ENTER"]);
  assert.deepEqual(log, []); // no Comet keys
  const children = deviceState(w, DEVICE).runs.filter((x) => String(x.runId).startsWith("ua."));
  assert.deepEqual(children.map((c) => c.actionName), ["adb-key", "adb-key", "adb-type", "adb-key"]);
  const journal = readFileSync(w.journal.file, "utf8");
  assert.ok(!journal.includes("text 13572468") && !/"(text|keys|sent)":"13572468"/.test(journal));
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
  // 2026-12-19: GL sends H.264 at 1920x1080; 2026-12-21: RV1126-H264 returns HTTP 503 UnavailableError while a client holds the H.264 stream.
  const h264Error = "SnapshotFormatError: snapshot returned non-JPEG bytes (header 00 00 00 01)";
  assert.ok(H264_SNAPSHOT_ERROR.test(parseWarmSnapshot(`{"warm": true, "frames": [{"file": "a.jpg", "error": "${h264Error}"}]}`).error ?? ""));
  assert.ok(H264_SNAPSHOT_ERROR.test("UnavailableError: Subsystem unavailable (HTTP 503)"));
  assert.ok(H264_SNAPSHOT_ERROR.test("HTTP 503 Service Unavailable"));
  assert.ok(!H264_SNAPSHOT_ERROR.test("TimeoutError: connect timed out"));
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
  const MDNS_UNSPEC = [`adb-${SERIAL}-xFybnY\t_adb-tls-connect._tcp.\t0.0.0.0:36835`];
  assert.equal(mdnsEndpoint(MDNS_UNSPEC, sha(SERIAL), "192.168.1.35:33465"), "192.168.1.35:36835");
  assert.equal(mdnsEndpoint(MDNS_UNSPEC, sha(SERIAL)), undefined);
  assert.equal(mdnsEndpoint(MDNS_UNSPEC, sha(SERIAL), "0.0.0.0:33465"), undefined);
  assert.equal(mdnsEndpoint([...MDNS_UNSPEC, ...MDNS], sha(SERIAL), "192.168.1.99:33465"), "192.168.1.35:40153");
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

test("agent-access helpers: IPv4:port, pairing mDNS, package dump and lease overlay dump", () => {
  assert.equal(isValidIpv4Port("192.0.2.10:38865"), true);
  assert.equal(isValidIpv4Port("256.0.2.10:38865"), false);
  assert.equal(isValidIpv4Port("192.0.2.10:0"), false);
  assert.equal(isValidIpv4Port("192.0.2.10:65536"), false);

  const mdns = [
    `adb-${SERIAL}-abc _adb-tls-connect._tcp. 192.0.2.10:38865`,
    `adb-${SERIAL}-xyz _adb-tls-pairing._tcp. 192.0.2.10:41234`,
  ];
  assert.equal(mdnsPairingEndpoint(mdns, sha(SERIAL)), "192.0.2.10:41234");
  assert.equal(mdnsPairingEndpoint(mdns, sha("OTHER")), undefined);

  const pkgDump = `
    Package [network.awai.agentaccess] (deadbeef):
      versionCode=37 minSdk=37
      network.awai.agentaccess/.AgentAccessActivity
      network.awai.agentaccess/.LeaseOverlayService
      network.awai.agentaccess/.LeaseReceiver
      android.permission.MANAGE_DEBUGGING: granted=true
      android.permission.WRITE_SECURE_SETTINGS: granted=true
      android.permission.USE_EXACT_ALARM: granted=true
      android.permission.HIDE_OVERLAY_WINDOWS: granted=true
      android.permission.POST_NOTIFICATIONS: granted=true, flags=[USER_SET]
      android.permission.RECEIVE_BOOT_COMPLETED: granted=true
  `;
  const pkg = parseAgentAccessPackage(pkgDump, "package:/system_ext/priv-app/AwaiAgentAccess/AwaiAgentAccess.apk\n", "network.awai.agentaccess/.AgentAccessActivity\n");
  assert.equal(pkg.installed, true);
  assert.equal(pkg.versionCode, "37");
  assert.equal(pkg.hasAgentAccessActivity, true);
  assert.equal(pkg.hasLeaseOverlayService, true);
  assert.equal(pkg.hasLeaseReceiver, true);
  assert.equal(pkg.settingsTileResolves, true);
  assert.equal(pkg.grantedPermissions.MANAGE_DEBUGGING, true);
  assert.equal(pkg.grantedPermissions.POST_NOTIFICATIONS, true);

  assert.deepEqual(parseLeaseOverlayDump("No services match: network.awai.agentaccess/.LeaseOverlayService\n"), { serviceRunning: false, leaseActive: false });
  assert.deepEqual(
    parseLeaseOverlayDump("ServiceRecord{123 u0 network.awai.agentaccess/.LeaseOverlayService}\nschema=awai.agent-lease-readback.v1\nleaseActive=true\noverlay=hidden-consent-visible\nwirelessDebugging=1\n"),
    { serviceRunning: true, leaseActive: true, overlayState: "hidden-consent-visible", wirelessDebugging: true },
  );
});

test("verify-agent-access-pairing validation requires unlocked user, idle update_engine and confirmed adb", async () => {
  const locked = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_LOCKED" });
  assert.ok(validateAction("verify-agent-access-pairing", "aa-1", factsOf(locked, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("user-not-unlocked:RUNNING_LOCKED"));
  const busy = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED", updateEngineStatus: "UPDATE_STATUS_DOWNLOADING" });
  assert.ok(validateAction("verify-agent-access-pairing", "aa-2", factsOf(busy, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("update-engine-not-idle:UPDATE_STATUS_DOWNLOADING"));
  const stale = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
  assert.ok(validateAction("verify-agent-access-pairing", "aa-3", factsOf(stale, DEVICE), at(45), "VALIDATE_ONLY").reasons.includes("stale-control-path:wifi-adb"));
  const ok = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
  const v = validateAction("verify-agent-access-pairing", "aa-4", factsOf(ok, DEVICE), at(1), "VALIDATE_ONLY");
  assert.equal(v.decision, "allow-validate-only");
  assert.deepEqual(v.remainingControlPaths, ["wifi-adb"]);
});

test("verify-agent-access-pairing verifies active lease pairing codes in EN & JA and redacts secrets (ADR-0093)", () => {
  for (const locale of ["en", "ja"] as const) {
    const code1 = "123456";
    const code2 = "654321";
    const ip = "192.0.2.42";
    const state = (pairing: boolean, leaseActive = true): AgentAccessState => ({
      ok: true, installed: true, hasAgentAccessActivity: true, hasLeaseOverlayService: true, hasLeaseReceiver: true,
      settingsTileResolves: true, grantedPermissions: { MANAGE_DEBUGGING: true }, adbWifiEnabled: true, developmentSettingsEnabled: true,
      leaseServiceRunning: leaseActive, leaseActive, mdnsConnectPresent: true, mdnsPairingPresent: pairing, detail: "ok",
    });
    const screen = (code: string, pport: string): UiNode[] => locale === "en" ? [
      { text: "Agent access", desc: "", x: 100, y: 50 },
      { text: "On. Agents can pair with the code below.\nEnds in 29 min", desc: "", x: 100, y: 120 },
      { text: "Pairing code", desc: "", x: 100, y: 180 },
      { text: code, desc: code.split("").join(" "), x: 100, y: 240 },
      { text: `Pairing address: ${ip}:${pport}\nConnect address: ${ip}:38865\n\nadb pair ${ip}:${pport} ${code}\nadb connect ${ip}:38865`, desc: "", x: 100, y: 320 },
      { text: "Close", desc: "", x: 200, y: 400 },
      { text: "Turn off and forget agents", desc: "", x: 400, y: 400 },
      { text: "New code", desc: "", x: 600, y: 400 },
      { text: "Turn on", desc: "", x: 800, y: 400 },
    ] : [
      { text: "エージェントのアクセス", desc: "", x: 100, y: 50 },
      { text: "オン。下のコードでエージェントをペア設定できます。\nあと 29 分で終了", desc: "", x: 100, y: 120 },
      { text: "ペア設定コード", desc: "", x: 100, y: 180 },
      { text: code, desc: code.split("").join(" "), x: 100, y: 240 },
      { text: `ペア設定のアドレス: ${ip}:${pport}\n接続のアドレス: ${ip}:38865\n\nadb pair ${ip}:${pport} ${code}\nadb connect ${ip}:38865`, desc: "", x: 100, y: 320 },
      { text: "閉じる", desc: "", x: 200, y: 400 },
      { text: "オフにしてエージェントを削除", desc: "", x: 400, y: 400 },
      { text: "新しいコード", desc: "", x: 600, y: 400 },
      { text: "オンにする", desc: "", x: 800, y: 400 },
    ];
    let phase = 0;
    const taps: string[] = [];
    let homed = false;
    let pairingOpen = false;
    const fake: DevicePort = {
      ...port([]),
      agentAccessState: () => state(pairingOpen, true),
      windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "keyguard false screen true" }),
      agentAccessOpen: () => { phase += 1; pairingOpen = true; return { ok: true, detail: "open" }; },
      uiNodes: () => (!pairingOpen ? [] : phase === 1 ? screen(code1, "40001") : screen(code2, "40002")),
      tap: (_e, x, y) => { taps.push(`${x},${y}`); if (x === 200) pairingOpen = false; },
      back: () => { pairingOpen = false; },
      home: () => { homed = true; },
      mdnsServices: () => [
        `adb-${SERIAL}-c _adb-tls-connect._tcp. ${ip}:38865`,
        ...(pairingOpen ? [`adb-${SERIAL}-p _adb-tls-pairing._tcp. ${ip}:${phase === 1 ? "40001" : "40002"}`] : []),
      ],
    };
    const r = verifyAgentAccessPairing(fake, `${ip}:38865`, sha(SERIAL), { settleMs: 0, pollMs: 0, polls: 3 });
    assert.equal(r.ok, true, locale);
    assert.equal(r.evidence.codeChanged, true, locale);
    assert.equal(r.evidence.pairingPortChanged, true, locale);
    assert.deepEqual(taps, ["200,400", "200,400"], locale);
    assert.equal(homed, true, locale);
    const serialized = JSON.stringify(r);
    for (const secret of [code1, code2, ip, "40001", "40002", "38865", SERIAL]) {
      assert.equal(serialized.includes(secret), false, `${locale} leaked ${secret}`);
    }
    assert.match(r.summary, /digits=6\/6 pairingAddr=true\/true connectAddr=true\/true codeChanged=true/);
  }
});

test("verify-agent-access-pairing handles on-no-lease safely without tapping Turn on or Turn off (EN & JA)", () => {
  for (const locale of ["en", "ja"] as const) {
    const ip = "192.0.2.42";
    const screen = (): UiNode[] => locale === "en" ? [
      { text: "Agent access", desc: "", x: 100, y: 50 },
      { text: "On, with no time limit. Press Turn on to start a 30-minute session and show a pairing code.", desc: "", x: 100, y: 120 },
      { text: `Connect address: ${ip}:38865`, desc: "", x: 100, y: 200 },
      { text: "Close", desc: "", x: 200, y: 400 },
      { text: "Turn off and forget agents", desc: "", x: 400, y: 400 },
      { text: "Turn on", desc: "", x: 800, y: 400 },
    ] : [
      { text: "エージェントのアクセス", desc: "", x: 100, y: 50 },
      { text: "オン (時間制限なし)。オンにする を押すと 30 分のアクセスを始めて、ペア設定コードを表示します。", desc: "", x: 100, y: 120 },
      { text: `接続のアドレス: ${ip}:38865`, desc: "", x: 100, y: 200 },
      { text: "閉じる", desc: "", x: 200, y: 400 },
      { text: "オフにしてエージェントを削除", desc: "", x: 400, y: 400 },
      { text: "オンにする", desc: "", x: 800, y: 400 },
    ];
    let open = false;
    const taps: string[] = [];
    const fake: DevicePort = {
      ...port([]),
      windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "keyguard false screen true" }),
      agentAccessOpen: () => { open = true; return { ok: true, detail: "open" }; },
      uiNodes: () => (open ? screen() : []),
      tap: (_e, x, y) => { taps.push(`${x},${y}`); if (x === 200) open = false; },
      mdnsServices: () => [`adb-${SERIAL}-c _adb-tls-connect._tcp. ${ip}:38865`],
    };
    const r = verifyAgentAccessPairing(fake, `${ip}:38865`, sha(SERIAL), { settleMs: 0, pollMs: 0, polls: 2 });
    assert.equal(r.ok, true, locale);
    assert.equal(r.evidence.codeChanged, null, locale);
    assert.deepEqual(taps, ["200,400", "200,400"], locale);
    const skipped = r.evidence.skippedForControlPathSafety as string[];
    assert.ok(skipped.some((s) => s.includes("turn-off")), locale);
    assert.ok(skipped.some((s) => s.includes("turn-on")), locale);
    assert.equal(JSON.stringify(r).includes(ip), false, locale);
    assert.equal(JSON.stringify(r).includes("38865"), false, locale);
  }
});

test("verify-agent-access-pairing refuses locked keyguard and fails on legacy pre-#1233 screen", () => {
  const locked = verifyAgentAccessPairing({
    ...port([]),
    windowState: () => ({ ok: true, keyguardShowing: true, screenOn: true, detail: "keyguard true screen true" }),
  }, "192.0.2.42:38865", sha(SERIAL), { settleMs: 0, pollMs: 0, polls: 1 });
  assert.equal(locked.ok, false);
  assert.match(locked.summary, /keyguard true/);

  let open = false;
  const legacyUi = parseAgentAccessUi([
    { text: "Agent access", desc: "", x: 100, y: 50 },
    { text: "On. Agents can pair with the code below.", desc: "", x: 100, y: 120 },
    { text: "Connect address: 192.0.2.42:38865", desc: "", x: 100, y: 200 },
    { text: "Close", desc: "", x: 200, y: 400 },
    { text: "Turn on", desc: "", x: 800, y: 400 },
  ]);
  assert.equal(legacyUi.summary.statusKind, "on-legacy-no-lease");
  const legacy = verifyAgentAccessPairing({
    ...port([]),
    windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "keyguard false screen true" }),
    agentAccessOpen: () => { open = true; return { ok: true, detail: "open" }; },
    uiNodes: () => (open ? [
      { text: "Agent access", desc: "", x: 100, y: 50 },
      { text: "On. Agents can pair with the code below.", desc: "", x: 100, y: 120 },
      { text: "Connect address: 192.0.2.42:38865", desc: "", x: 100, y: 200 },
      { text: "Close", desc: "", x: 200, y: 400 },
    ] : []),
    tap: (_e, x) => { if (x === 200) open = false; },
    mdnsServices: () => [`adb-${SERIAL}-c _adb-tls-connect._tcp. 192.0.2.42:38865`],
  }, "192.0.2.42:38865", sha(SERIAL), { settleMs: 0, pollMs: 0, polls: 1 });
  assert.equal(legacy.ok, false);
  assert.match(legacy.summary, /status=on-legacy-no-lease\/on-legacy-no-lease/);
});

test("updater apk parsers and ledger chain verifier", () => {
  assert.deepEqual(
    parseAapt2Badging("package: name='org.lineageos.updater' versionCode='3' versionName='17'\n"),
    { packageName: "org.lineageos.updater", versionCode: 3 },
  );
  assert.deepEqual(parseAapt2Badging("invalid"), {});

  const okSig = [
    "Verifies",
    "Number of signers: 1",
    `Signer #1 certificate SHA-256 digest: ${UPDATER_PLATFORM_CERT_SHA256.toUpperCase()}`,
  ].join("\n");
  assert.deepEqual(parseApksignerCerts(okSig), { verified: true, signerCount: 1, certSha256: UPDATER_PLATFORM_CERT_SHA256 });
  assert.equal(parseApksignerCerts(okSig.replace("Number of signers: 1", "Number of signers: 2")).certSha256, undefined);
  assert.equal(parseApksignerCerts(okSig.replace("Verifies", "DOES NOT VERIFY")).certSha256, undefined);

  const dump = [
    "Packages:",
    "  Package [org.lineageos.updater] (abc):",
    "    versionCode=3 minSdk=37 targetSdk=37",
    "    pkgFlags=[ SYSTEM UPDATED_SYSTEM_APP ]",
    "    privateFlags=[ PRIVILEGED ]",
    "Hidden system packages:",
    "  Package [org.lineageos.updater] (def):",
    "    versionCode=1 minSdk=37 targetSdk=37",
    "    privateFlags=[ DEFAULT_TO_DEVICE_PROTECTED_STORAGE PRIVILEGED ]",
  ].join("\n");
  assert.deepEqual(
    parseInstalledUpdaterPackage(dump, "package:/data/app/~~xyz/org.lineageos.updater-1/base.apk"),
    { installed: true, apkPath: "/data/app/~~xyz/org.lineageos.updater-1/base.apk", versionCode: 3, isUpdatedSystemApp: true, defaultToDeviceProtectedStorage: false },
  );

  const l1 = JSON.stringify({ n: 1, previous: "0".repeat(64), key: "avb-release", kind: "vbmeta", build: 1796450144, digest: "a".repeat(64) });
  const l2 = JSON.stringify({ n: 2, previous: sha(l1), key: "platform-apk", kind: "apk", package: "org.lineageos.updater", build: 3, signature_sha256: "f3f6d0238aa8deb1267d25f307f20d1f39f82ad53c7cc920971f7a0cf87050f1" });
  const validBuf = Buffer.from(`${l1}\n${l2}\n`);
  assert.deepEqual(verifyUpdaterLedger(validBuf, { sha256: "f3f6d0238aa8deb1267d25f307f20d1f39f82ad53c7cc920971f7a0cf87050f1", versionCode: 3 }), {
    ok: true, ledgerLine: 2, detail: "ledger #2 matches org.lineageos.updater vc=3",
  });
  assert.equal(verifyUpdaterLedger(validBuf, { sha256: "f3f6d0238aa8deb1267d25f307f20d1f39f82ad53c7cc920971f7a0cf87050f1", versionCode: 2 }).ok, false);
  const brokenBuf = Buffer.from(`${l1}\n${l2.replace(sha(l1), "b".repeat(64))}\n`);
  assert.match(verifyUpdaterLedger(brokenBuf, { sha256: "f3f6d0238aa8deb1267d25f307f20d1f39f82ad53c7cc920971f7a0cf87050f1", versionCode: 3 }).detail, /ledger-chain-broken:2/);
});

test("install-updater-apk: VALIDATE_ONLY -> VALIDATE_AND_EXECUTE (vc 1->3) and fail-closed guards", async () => {
  const apk = "/Volumes/Extreme SSD/261201-development/awai-145-work/Updater-145-platform.apk";
  const apkSha = "f3f6d0238aa8deb1267d25f307f20d1f39f82ad53c7cc920971f7a0cf87050f1";
  const ledgerPath = "/mock/ledger.jsonl";
  const l1 = JSON.stringify({ n: 1, previous: "0".repeat(64), key: "platform-apk", kind: "apk", package: "org.lineageos.updater", build: 3, signature_sha256: apkSha });
  const ledgerBuf = Buffer.from(`${l1}\n`);
  const baseParams = { apk, apkSha256: apkSha, expectedCertSha256: UPDATER_PLATFORM_CERT_SHA256, ledgerPath };

  const makeCtx = async (opts: { local?: Partial<LocalApkInfo>; before?: Partial<InstalledUpdaterInfo>; after?: Partial<InstalledUpdaterInfo>; device?: Record<string, unknown> } = {}) => {
    const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED", ...opts.device });
    const log: string[] = [];
    let installedState = false;
    const basePort = port(log);
    const p: DevicePort = {
      ...basePort,
      inspectUpdaterApk: () => ({ ...basePort.inspectUpdaterApk(apk), ...opts.local }),
      updaterPackageInfo: () => installedState
        ? { ok: true, installed: true, apkPath: "/data/app/~~abc/org.lineageos.updater-1/base.apk", versionCode: 3, certSha256: UPDATER_PLATFORM_CERT_SHA256, isUpdatedSystemApp: true, defaultToDeviceProtectedStorage: false, detail: "updated", ...opts.after }
        : { ...basePort.updaterPackageInfo("10.10.10.31:37123"), ...opts.before },
      installUpdaterApk: (e, a) => { installedState = true; log.push(`install ${e} ${a}`); return { ok: true, detail: "Success" }; },
    };
    return { ctx: { writer: w, runner: pxeRunner([]), port: p, now: () => at(1), readFile: () => ledgerBuf }, log, setBefore: (b: Partial<InstalledUpdaterInfo>) => { opts.before = b; } };
  };

  // Happy path
  const okCase = await makeCtx();
  const v = await validate(okCase.ctx, "install-updater-apk", DEVICE, { runId: "upd-apk-ok", issueKey: "AWAI-4332", params: baseParams });
  assert.equal(v.decision, "allow-validate-only");
  assert.equal(v.requiresOwner, false);
  assert.deepEqual(v.remainingControlPaths, ["wifi-adb"]);
  assert.equal(v.bound?.ledgerLine, 1);
  assert.equal(v.bound?.installedVersionCode, 1);
  assert.equal(v.bound?.apkVersionCode, 3);
  const r = await execute(okCase.ctx, "upd-apk-ok", v.receipt, "test approval");
  assert.equal(r.state, "done");
  assert.match(r.summary, /vc 1 -> 3/);
  assert.deepEqual(okCase.log, [`install 10.10.10.31:37123 ${apk}`]);

  // Fail-closed cases
  const cases: Array<[string, Parameters<typeof makeCtx>[0], Partial<typeof baseParams>, RegExp]> = [
    ["wrong package", { local: { packageName: "com.example.other" } }, {}, /apk-package-mismatch/],
    ["sha256 mismatch", { local: { sha256: "a".repeat(64) } }, {}, /apk-sha256-mismatch/],
    ["cert differs from installed", { before: { certSha256: "b".repeat(64) } }, {}, /apk-cert-differs-from-installed/],
    ["expected cert pin mismatch", {}, { expectedCertSha256: "c".repeat(64) }, /apk-cert-pin-mismatch/],
    ["multi-signer", { local: { signerCount: 2, certSha256: undefined } }, {}, /apk-signature-invalid/],
    ["versionCode not greater", { before: { versionCode: 3 } }, {}, /version-code-not-greater:3<=3/],
    ["ledger mismatch", { local: { versionCode: 4 } }, {}, /no-ledger-entry:org\.lineageos\.updater:vc=4/],
    ["user locked", { device: { userState: "RUNNING_LOCKED" } }, {}, /user-not-unlocked/],
    ["update_engine busy", { device: { updateEngineStatus: "UPDATE_STATUS_DOWNLOADING" } }, {}, /update-engine-not-idle/],
    ["path traversal", {}, { apk: "/tmp/../evil.apk" }, /apk-path-invalid/],
  ];
  for (const [label, opt, paramOver, pattern] of cases) {
    const c = await makeCtx(opt);
    const bad = await validate(c.ctx, "install-updater-apk", DEVICE, { runId: `upd-bad-${cases.findIndex((x) => x[0] === label)}`, params: { ...baseParams, ...paramOver } });
    assert.equal(bad.decision, "fail-closed-block", label);
    assert.match(bad.reasons.join(","), pattern, label);
    assert.deepEqual(c.log, [], label);
  }

  // Receipt invalidation if installed version changes between validate and execute
  const changed = await makeCtx();
  const vc = await validate(changed.ctx, "install-updater-apk", DEVICE, { runId: "upd-stale", params: baseParams });
  assert.equal(vc.decision, "allow-validate-only");
  changed.setBefore({ versionCode: 2 });
  await assert.rejects(execute(changed.ctx, "upd-stale", vc.receipt, "test approval"), (e: unknown) => e instanceof FleetError && e.code === "DEVICE_ACTION_REFUSED");
  assert.deepEqual(changed.log, []);
});

test("uninstall-updater-update: removes /data overlay, is idempotent when clean, and fails if overlay remains", async () => {
  const runUninstall = async (before: InstalledUpdaterInfo, after: InstalledUpdaterInfo) => {
    const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    const log: string[] = [];
    let removed = false;
    const basePort = port(log);
    const p: DevicePort = {
      ...basePort,
      updaterPackageInfo: () => (removed ? after : before),
      uninstallUpdaterUpdate: (e) => { removed = true; log.push(`uninstall-system-updates ${e}`); return { ok: true, detail: "ok" }; },
    };
    const ctx = { writer: w, runner: pxeRunner([]), port: p, now: () => at(1) };
    const v = await validate(ctx, "uninstall-updater-update", DEVICE, { runId: "rm-upd-1", issueKey: "AWAI-4332" });
    assert.equal(v.decision, "allow-validate-only");
    const r = await execute(ctx, "rm-upd-1", v.receipt, "test approval");
    return { r, log };
  };

  const overlay: InstalledUpdaterInfo = { ok: true, installed: true, apkPath: "/data/app/~~xyz/org.lineageos.updater-1/base.apk", versionCode: 3, certSha256: UPDATER_PLATFORM_CERT_SHA256, isUpdatedSystemApp: true, defaultToDeviceProtectedStorage: false, detail: "overlay" };
  const sysExt: InstalledUpdaterInfo = { ok: true, installed: true, apkPath: "/system_ext/priv-app/Updater/Updater.apk", versionCode: 3, certSha256: UPDATER_PLATFORM_CERT_SHA256, isUpdatedSystemApp: false, defaultToDeviceProtectedStorage: false, detail: "system_ext" };

  const removed = await runUninstall(overlay, sysExt);
  assert.equal(removed.r.state, "done");
  assert.match(removed.r.summary, /\/system_ext\/priv-app\/Updater\/Updater\.apk/);
  assert.deepEqual(removed.log, ["uninstall-system-updates 10.10.10.31:37123"]);

  const clean = await runUninstall(sysExt, sysExt);
  assert.equal(clean.r.state, "done");
  assert.match(clean.r.summary, /already clean/);
  assert.deepEqual(clean.log, []);

  const stuck = await runUninstall(overlay, overlay);
  assert.equal(stuck.r.state, "failed");
});

test("summarizeUpdaterUi reports redacted Updater screen state and refuses sensitive screens (ADR-0093)", async () => {
  const n = (text: string, x = 100, y = 100, desc = ""): UiNode => ({ text, desc, x, y });
  const win = { ok: true, keyguardShowing: false as const, screenOn: true as const, detail: "keyguard false screen true" };

  const normal = summarizeUpdaterUi([
    n("LineageOS 24.0", 200, 100),
    n("アップデートのサイズ: 1.3 GB", 200, 160),
    n("インストール", 200, 220),
    n("", 500, 220, "その他のオプション"),
  ], win);
  assert.equal(normal.ok, true);
  assert.deepEqual(normal.decision, { kind: "tap", why: "action インストール", label: "インストール", x: 200, y: 220 });
  assert.deepEqual(normal.rows, [{ install: "インストール", size: "アップデートのサイズ: 1.3 GB", hasMore: true, x: 200, y: 220 }]);
  assert.ok(normal.texts.includes("LineageOS 24.0"));

  const pending = summarizeUpdaterUi([
    n("LineageOS 24.0 • 保留中の再起動を更新", 200, 100),
    n("再起動", 300, 200),
  ], win);
  assert.equal(pending.ok, true);
  assert.deepEqual(pending.decision, { kind: "tap", why: "reboot (Updater button)", label: "再起動", x: 300, y: 200 });

  const longTok = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
  const redacted = summarizeUpdaterUi([
    n("Debug 192.168.1.35:40033 code 123456"),
    n(`Token ${longTok}`),
    n("Host 10.0.0.1"),
  ], win);
  assert.equal(redacted.ok, true);
  assert.deepEqual(redacted.texts, [
    "Debug [REDACTED_ADDR] code [REDACTED_6DIGIT]",
    "Token [REDACTED_TOKEN]",
    "Host [REDACTED_ADDR]",
  ]);
  const serialized = JSON.stringify(redacted);
  assert.ok(!serialized.includes("192.168.1.35") && !serialized.includes("123456") && !serialized.includes(longTok));

  for (const marker of ["Agent access", "エージェントアクセス", "Pairing code", "ペア設定コード", "Pairing address", "ペア設定のアドレス", "adb pair 1.2.3.4:5555 654321"]) {
    const refused = summarizeUpdaterUi([n(marker), n("654321")], win);
    assert.equal(refused.ok, false, marker);
    assert.deepEqual(refused.decision, { kind: "fail", why: "non-updater-sensitive-screen" });
    assert.deepEqual(refused.texts, []);
    assert.deepEqual(refused.rows, []);
  }

  const w = await setup({ "wifi-adb": "confirmed" });
  const basePort = port([]);
  const fakePort: DevicePort = {
    ...basePort,
    uiNodes: () => [n("LineageOS 24.0 • 保留中の再起動を更新", 200, 100), n("再起動", 300, 200)],
    windowState: () => win,
  };
  const out = await deviceOpsCli(["function", "updater-ui", "--device", DEVICE], { writer: w, runner: pxeRunner([]), port: fakePort, now: () => at(1) });
  assert.deepEqual((out as { decision: { kind: string; why: string; label?: string; x?: number; y?: number } }).decision, { kind: "tap", why: "reboot (Updater button)", label: "再起動", x: 300, y: 200 });
});

test("parseUiNodes and summarizeUpdaterUi preserve optional enabled/clickable attrs, and updaterInstall skips expanding open rows and refuses disabled Install", () => {
  const xml = `<hierarchy><node text="インストール" content-desc="" enabled="false" clickable="true" bounds="[100,200][300,260]" /><node text="LineageOS 24.0" content-desc="" enabled="true" bounds="[0,0][100,40]" /><node enabled="false" bounds="[980,360][1122,430]"><node text="インストール" enabled="true" clickable="false" bounds="[1000,375][1102,415]" /></node><node text="アップデートを確認" enabled="true" clickable="true" bounds="[100,500][300,560]" /></hierarchy>`;
  const parsed = parseUiNodes(xml);
  assert.deepEqual(parsed, [
    { text: "インストール", desc: "", x: 200, y: 230, enabled: false, clickable: true },
    { text: "LineageOS 24.0", desc: "", x: 50, y: 20, enabled: true },
    { text: "インストール", desc: "", x: 1051, y: 395, enabled: false, clickable: false },
    { text: "アップデートを確認", desc: "", x: 200, y: 530, enabled: true, clickable: true },
  ]);
  const win = { ok: true, keyguardShowing: false as const, screenOn: true as const, detail: "keyguard false screen true" };
  const s = summarizeUpdaterUi([
    { text: "LineageOS 24.0", desc: "", x: 200, y: 100 },
    { text: "アップデートのサイズ: 1.3 GB", desc: "", x: 200, y: 160 },
    { text: "インストール", desc: "", x: 200, y: 220, enabled: false, clickable: true },
    { text: "", desc: "その他のオプション", x: 500, y: 220 },
  ], win);
  assert.equal(s.rows[0].installEnabled, false);
  assert.equal(s.rows[0].installClickable, true);
  assert.equal(s.rows[0].x, 200);
  assert.equal(s.rows[0].y, 220);

  const remoteMenu: UiNode[] = [{ text: "LineageOS ダウンロードで表示", desc: "", x: 400, y: 300 }];
  const expandedDisabled: UiNode[] = [
    { text: "LineageOS 24.0", desc: "", x: 200, y: 100 },
    { text: "アップデートのサイズ: 1.3 GB", desc: "", x: 200, y: 160 },
    { text: "インストール", desc: "", x: 200, y: 220, enabled: false, clickable: true },
    { text: "", desc: "その他のオプション", x: 500, y: 220 },
  ];
  const taps: string[] = [];
  let inMenu = false;
  const fake: DevicePort = {
    updaterOpen: () => ({ ok: true, detail: "open" }),
    uiNodes: () => (inMenu ? remoteMenu : expandedDisabled),
    sleep: () => {},
    back: () => { inMenu = false; },
    tap: (_e, x, y) => {
      taps.push(`${x},${y}`);
      if (x === 500) inMenu = true;
    },
  } as unknown as DevicePort;
  const r = updaterInstall(fake, "10.0.0.1:5555", 1318897820, { taps: 24, steps: 5, stepMs: 0, settleMs: 0 });
  assert.equal(r.ok, false);
  assert.match(r.summary, /install button is disabled \(enabled=false\)/);
  assert.match(r.summary, /tap read source of row 1/);
  assert.deepEqual(taps, ["500,220"]);
});

test("updaterInstall retries a dropped single matching Install tap once and fails fast if still stuck", () => {
  const n = (text: string, x = 1, y = 1, desc = ""): UiNode => ({ text, desc, x, y });
  const collapsed = [n("LineageOS 24.0", 200, 100), n("アップデートのサイズ: 1.3 GB", 200, 160), n("インストール", 200, 220), n("", 500, 220, "その他のオプション")];
  const remoteMenu = [n("LineageOS ダウンロードで表示", 400, 300)];
  const dialog = [n("アップデートを適用"), n("OK", 300, 400), n("キャンセル", 100, 400)];
  const pending = [n("LineageOS 24.0 • 保留中の再起動を更新", 200, 100), n("再起動", 300, 200)];

  // Dropped first Install tap -> retries after wait -> OK -> pending -> Reboot
  {
    const taps: string[] = [];
    let state = "row";
    let installCount = 0;
    const fake: DevicePort = {
      updaterOpen: () => ({ ok: true, detail: "open" }),
      uiNodes: () => state === "menu" ? remoteMenu : state === "dialog" ? dialog : state === "pending" ? pending : collapsed,
      sleep: () => {},
      back: () => { state = "row"; },
      tap: (_e, x, y) => {
        taps.push(`${x},${y}`);
        if (x === 500) state = "menu";
        else if (x === 200 && y === 220) {
          installCount += 1;
          if (installCount === 2) state = "dialog";
        } else if (x === 300 && y === 400) state = "pending";
        else if (x === 300 && y === 200) state = "rebooting";
      },
    } as unknown as DevicePort;
    const r = updaterInstall(fake, "10.0.0.1:5555", 1318897820, { taps: 24, steps: 20, stepMs: 0, settleMs: 0 });
    assert.equal(r.ok, true, r.summary);
    assert.equal(installCount, 2);
    assert.ok(taps.includes("300,200"));
  }

  // Permanently stuck on Install -> bounded 2 retries then fail fast (far fewer than 450 steps)
  {
    let polls = 0;
    let installCount = 0;
    const fake: DevicePort = {
      updaterOpen: () => ({ ok: true, detail: "open" }),
      uiNodes: () => { polls += 1; return state === "menu" ? remoteMenu : collapsed; },
      sleep: () => {},
      back: () => { state = "row"; },
      tap: (_e, x, y) => {
        if (x === 500) state = "menu";
        else if (x === 200 && y === 220) installCount += 1;
      },
    } as unknown as DevicePort;
    let state = "row";
    const r = updaterInstall(fake, "10.0.0.1:5555", 1318897820, { taps: 24, steps: 450, stepMs: 0, settleMs: 0 });
    assert.equal(r.ok, false);
    assert.match(r.summary, /stuck on action インストール after 2 retries/);
    assert.equal(installCount, 3);
    assert.ok(polls < 30, `expected fast fail, got ${polls} polls`);
  }

  // Size mismatch in step 3 prevents retry tap
  {
    const wrongSizeRow = [n("LineageOS 24.0", 200, 100), n("アップデートのサイズ: 900 MB", 200, 160), n("インストール", 200, 220), n("", 500, 220, "その他のオプション")];
    let state = "row";
    let installCount = 0;
    const fake: DevicePort = {
      updaterOpen: () => ({ ok: true, detail: "open" }),
      uiNodes: () => state === "menu" ? remoteMenu : state === "after" ? wrongSizeRow : collapsed,
      sleep: () => {},
      back: () => { state = "row"; },
      tap: (_e, x, y) => {
        if (x === 500) state = "menu";
        else if (x === 200 && y === 220) { installCount += 1; state = "after"; }
      },
    } as unknown as DevicePort;
    const r = updaterInstall(fake, "10.0.0.1:5555", 1318897820, { taps: 24, steps: 20, stepMs: 0, settleMs: 0 });
    assert.equal(r.ok, false);
    assert.match(r.summary, /stuck on action インストール after 0 retries/);
    assert.equal(installCount, 1);
  }
});

test("updater-reboot validates unlocked/fresh readback, taps enabled pending Reboot, tolerates adb disconnect, and fails closed otherwise", async () => {
  const locked = await setup({ "wifi-adb": "confirmed" }, { updateEngineStatus: "unknown", userState: "RUNNING_LOCKED" });
  assert.ok(validateAction("updater-reboot", "ur-locked", factsOf(locked, DEVICE), at(1), "VALIDATE_ONLY").reasons.includes("user-not-unlocked:RUNNING_LOCKED"));

  const stale = await setup({ "wifi-adb": "confirmed" }, { updateEngineStatus: "unknown", userState: "RUNNING_UNLOCKED" });
  assert.ok(validateAction("updater-reboot", "ur-stale", factsOf(stale, DEVICE), at(45), "VALIDATE_ONLY").reasons.includes("stale-or-missing-readback"));

  const okW = await setup({ "wifi-adb": "confirmed" }, { updateEngineStatus: "unknown", userState: "RUNNING_UNLOCKED" });
  const v = validateAction("updater-reboot", "ur-ok", factsOf(okW, DEVICE), at(1), "VALIDATE_ONLY");
  assert.equal(v.decision, "allow-validate-only");
  assert.deepEqual(v.humanSteps.map((h) => h.stepId), ["ur-ok.wireless-debugging-on"]);

  const pendingEnabled: UiNode[] = [{ text: "LineageOS 24.0 • 保留中の再起動を更新", desc: "", x: 200, y: 100 }, { text: "再起動", desc: "", x: 1030, y: 395, enabled: true }];
  const pendingDisabled: UiNode[] = [{ text: "LineageOS 24.0 • 保留中の再起動を更新", desc: "", x: 200, y: 100 }, { text: "再起動", desc: "", x: 1030, y: 395, enabled: false }];
  const installing: UiNode[] = [{ text: "Pause", desc: "", x: 100, y: 100 }, { text: "Cancel", desc: "", x: 200, y: 100 }];

  const taps: string[] = [];
  const base = port([]);
  const makePort = (nodes: UiNode[], throwOnTap = false): DevicePort => ({
    ...base,
    updaterOpen: () => ({ ok: true, detail: "open" }),
    uiNodes: () => nodes,
    sleep: () => {},
    tap: (_e, x, y) => {
      taps.push(`${x},${y}`);
      if (throwOnTap) throw new Error("device offline");
    },
  });

  const happy = updaterReboot(makePort(pendingEnabled), "10.0.0.1:5555", { settleMs: 0 });
  assert.equal(happy.ok, true);
  assert.deepEqual(taps, ["1030,395"]);

  const ctx = { writer: okW, runner: pxeRunner([]), port: makePort(pendingEnabled, true), now: () => at(1) };
  const vr = await validate(ctx, "updater-reboot", DEVICE, { runId: "ur-exec" });
  assert.equal(vr.decision, "allow-validate-only");
  const er = await execute(ctx, "ur-exec", vr.receipt, "test approval");
  assert.equal(er.state, "done");
  assert.match(er.summary, /adb disconnected as device restarted/);

  taps.length = 0;
  const bad1 = updaterReboot(makePort(installing), "10.0.0.1:5555", { settleMs: 0 });
  const bad2 = updaterReboot(makePort(pendingDisabled), "10.0.0.1:5555", { settleMs: 0 });
  assert.equal(bad1.ok, false);
  assert.equal(bad2.ok, false);
  assert.match(bad2.summary, /disabled/);
  assert.deepEqual(taps, []);
});

test("updaterInstall tolerates transient uiNodes throws during animating progress and finishes on pending reboot", () => {
  const n = (text: string, x = 1, y = 1, desc = ""): UiNode => ({ text, desc, x, y });
  const row = [n("LineageOS 24.0", 200, 100), n("アップデートのサイズ: 1.3 GB", 200, 160), n("インストール", 200, 220), n("", 500, 220, "その他のオプション")];
  const remoteMenu = [n("LineageOS ダウンロードで表示", 400, 300)];
  const dialog = [n("アップデートを適用"), n("OK", 300, 400), n("キャンセル", 100, 400)];
  const pending = [n("LineageOS 24.0 • 保留中の再起動を更新", 200, 100), n("再起動", 300, 200)];

  let state = "row";
  let uiErrs = 0;
  const fake: DevicePort = {
    updaterOpen: () => ({ ok: true, detail: "open" }),
    uiNodes: () => {
      if (state === "menu") return remoteMenu;
      if (state === "dialog") return dialog;
      if (state === "installing") {
        uiErrs += 1;
        if (uiErrs <= 3) throw new Error("ERROR: could not get idle state.");
        state = "pending";
      }
      if (state === "pending") return pending;
      return row;
    },
    sleep: () => {},
    back: () => { state = "row"; },
    tap: (_e, x, y) => {
      if (x === 500) state = "menu";
      else if (x === 200 && y === 220) state = "dialog";
      else if (x === 300 && y === 400) state = "installing";
      else if (x === 300 && y === 200) state = "rebooting";
    },
  } as unknown as DevicePort;

  const r = updaterInstall(fake, "10.0.0.1:5555", 1318897820, { taps: 24, steps: 20, stepMs: 0, settleMs: 0 });
  assert.equal(r.ok, true, r.summary);
  assert.equal(uiErrs, 4);
  assert.match(r.summary, /wait uiNodes busy/);
});

test("uninstall-updater-update tolerates Android 17 non-zero pm exit only when post-state is clean and cert matches", async () => {
  const overlay: InstalledUpdaterInfo = { ok: true, installed: true, apkPath: "/data/app/~~xyz/org.lineageos.updater-1/base.apk", versionCode: 3, certSha256: UPDATER_PLATFORM_CERT_SHA256, isUpdatedSystemApp: true, defaultToDeviceProtectedStorage: false, detail: "overlay" };
  const sysClean: InstalledUpdaterInfo = { ok: true, installed: true, apkPath: "/system/system_ext/priv-app/Updater/Updater.apk", versionCode: 3, certSha256: UPDATER_PLATFORM_CERT_SHA256, isUpdatedSystemApp: false, defaultToDeviceProtectedStorage: false, detail: "system" };
  const sysBadCert: InstalledUpdaterInfo = { ...sysClean, certSha256: "b".repeat(64) };

  const runCase = async (pmOk: boolean, afterSeq: InstalledUpdaterInfo[]) => {
    const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    let called = false;
    let reads = 0;
    const basePort = port([]);
    const p: DevicePort = {
      ...basePort,
      updaterPackageInfo: () => {
        if (!called) return overlay;
        const idx = Math.min(reads, afterSeq.length - 1);
        reads += 1;
        return afterSeq[idx];
      },
      uninstallUpdaterUpdate: () => { called = true; return { ok: pmOk, exitCode: pmOk ? 0 : 1, detail: pmOk ? "ok" : "non-zero exit" }; },
    };
    const ctx = { writer: w, runner: pxeRunner([]), port: p, now: () => at(1), sleep: () => {} };
    const v = await validate(ctx, "uninstall-updater-update", DEVICE, { runId: `rm-a17-${pmOk}-${afterSeq.length}` });
    assert.equal(v.decision, "allow-validate-only");
    return execute(ctx, v.runId, v.receipt, "test approval");
  };

  const tolerated = await runCase(false, [sysClean]);
  assert.equal(tolerated.state, "done");
  assert.match(tolerated.summary, /tolerated non-zero pm exit; post-state verified/);

  const retryClean = await runCase(false, [overlay, sysClean]);
  assert.equal(retryClean.state, "done");
  assert.match(retryClean.summary, /tolerated non-zero pm exit; post-state verified/);

  const stillOverlay = await runCase(false, [overlay, overlay]);
  assert.equal(stillOverlay.state, "failed");

  const certMismatch = await runCase(false, [sysBadCert, sysBadCert]);
  assert.equal(certMismatch.state, "failed");
  assert.match(certMismatch.summary, /cert-mismatch/);

  const okFlagButOverlay = await runCase(true, [overlay, overlay]);
  assert.equal(okFlagButOverlay.state, "failed");
});

test("dynamic OTA blackout window: parses TimeUtils durations, computes +/-1h around live job, and falls back fail-closed", async () => {
  assert.equal(parseJobDurationMs("+15h31m32s796ms"), (((15 * 60 + 31) * 60) + 32) * 1000 + 796);
  assert.equal(parseJobDurationMs("+9h30m35s"), ((9 * 60 + 30) * 60 + 35) * 1000);
  assert.equal(parseJobDurationMs("+1d2h"), 26 * 3600_000);
  assert.equal(parseJobDurationMs("-5m12s"), -(5 * 60 + 12) * 1000);
  assert.equal(parseJobDurationMs("+0"), 0);
  assert.equal(parseJobDurationMs("0"), 0);
  assert.equal(parseJobDurationMs("none"), undefined);
  assert.equal(parseJobDurationMs("bogus"), undefined);

  const now = "2026-12-21T05:00:00.000Z";
  const periodicRow = { id: "1bd75a8d-0000-0000-0000-000000000001", className: UPDATER_CHECK_WORKER, jobId: "44", state: "ENQUEUED", uniqueName: "update_check_periodic" };
  const followUpRow = { id: "2bd75a8d-0000-0000-0000-000000000002", className: UPDATER_CHECK_WORKER, jobId: "45", state: "ENQUEUED", uniqueName: "maintenance_follow_up" };

  // Open when live job is +8h32m away (13:32 UTC; blackout 12:32-14:32)
  const openDyn = computeOtaWindow(now, { ok: true, rows: [periodicRow, followUpRow], scheduledJobIds: [44, 45], earliest: { "44": "+8h32m", "45": "+10m" } });
  assert.equal(openDyn.open, true);
  assert.equal(openDyn.source, "dynamic:updater-jobs");
  assert.equal(openDyn.blackoutUtc, "12:32-14:32");
  assert.equal(openDyn.jobId, 44);

  // Closed inside +/-1h: exact -60m boundary is closed, exact +60m boundary (-60m elapsed) is open
  assert.equal(computeOtaWindow(now, { ok: true, rows: [periodicRow], scheduledJobIds: [44], earliest: { "44": "+60m" } }).open, false);
  assert.equal(computeOtaWindow(now, { ok: true, rows: [periodicRow], scheduledJobIds: [44], earliest: { "44": "+30m" } }).open, false);
  assert.equal(computeOtaWindow(now, { ok: true, rows: [periodicRow], scheduledJobIds: [44], earliest: { "44": "-59m" } }).open, false);
  assert.equal(computeOtaWindow(now, { ok: true, rows: [periodicRow], scheduledJobIds: [44], earliest: { "44": "-60m" } }).open, true);

  // Midnight UTC wraparound
  const wrap = computeOtaWindow("2026-12-21T23:45:00.000Z", { ok: true, rows: [periodicRow], scheduledJobIds: [44], earliest: { "44": "+30m" } });
  assert.equal(wrap.open, false);
  assert.equal(wrap.blackoutUtc, "23:15-01:15");
  assert.equal(wrap.scheduledAtUtc, "2026-12-22T00:15:00.000Z");

  // Single job without WorkManager rows
  const single = computeOtaWindow(now, { ok: true, rows: [], scheduledJobIds: [44], earliest: { "44": "+2h" } });
  assert.equal(single.source, "dynamic:updater-jobs");
  assert.equal(single.open, true);
  assert.equal(single.blackoutUtc, "06:00-08:00");

  // Ambiguous jobs with one imminent -> fail closed
  const ambig = computeOtaWindow(now, { ok: true, rows: [], scheduledJobIds: [44, 45], earliest: { "44": "+20m", "45": "+10h" } });
  assert.equal(ambig.open, false);
  assert.equal(ambig.source, "dynamic:any-job-imminent");

  // Empty / unavailable / invalid timestamp fallback
  assert.deepEqual(computeOtaWindow(now, { ok: false, rows: [], scheduledJobIds: [], earliest: {} }), { open: true, blackoutUtc: "23:20-01:20", source: "static-fallback" });
  assert.deepEqual(computeOtaWindow("2026-12-21T23:30:00.000Z", undefined), { open: false, blackoutUtc: "23:20-01:20", source: "static-fallback" });
  assert.deepEqual(computeOtaWindow("not-a-date", undefined), { open: false, blackoutUtc: "23:20-01:20", source: "invalid-now" });

  // readback-device persists dynamic otaWindow when unlocked and updaterJobs succeeds
  const w = await setup({ "wifi-adb": "confirmed" });
  const fakePort: DevicePort = {
    ...port([]),
    updaterJobs: () => ({ ok: true, rows: [periodicRow], scheduledJobIds: [44], earliest: { "44": "+45m" }, detail: "ok" }),
  };
  const ctx = { writer: w, runner: pxeRunner([]), port: fakePort, now: () => at(1) };
  const vr = await validate(ctx, "readback-device", DEVICE, { runId: "rb-dyn" });
  const er = await execute(ctx, "rb-dyn", vr.receipt, "test");
  assert.equal(er.state, "done");
  assert.match(er.summary, /otaWindow=closed\(05:46-07:46,dynamic:updater-jobs\)/);
  const stored = JSON.parse(String(deviceState(w, DEVICE).device.otaWindow));
  assert.equal(stored.open, false);
  assert.equal(stored.source, "dynamic:updater-jobs");
});

test("screen-nav-state parsers enforce ADR-0093 redaction and capture binding and permission audits", async () => {
  const dump = [
    "User state[attributes:{id=0}]",
    "     Bound services:{Service[label=Itonami · 画面操作, feedbackType[], capabilities=129, eventTypes=]}",
    "     Enabled services:{{network.itonami.app/network.itonami.app.ScreenNavigationService}}",
  ].join("\n");
  assert.deepEqual(
    parseAccessibilityBinding("network.itonami.app/.ScreenNavigationService", "1", dump),
    { accessibilityEnabled: true, serviceEnabled: true, serviceBound: true, capabilities: 129 },
  );
  const pre4477 = dump.replace("capabilities=129", "capabilities=0");
  assert.equal(parseAccessibilityBinding("network.itonami.app/.ScreenNavigationService", "1", pre4477).capabilities, 0);
  const withEsc = dump.replace("capabilities=129", "capabilities=137");
  assert.equal(parseAccessibilityBinding("network.itonami.app/.ScreenNavigationService", "1", withEsc).capabilities, 137);

  // Normal hierarchy: counts and packages only; text/desc/ids/bounds/6-digit codes never appear
  const normalXml = `<hierarchy><node package="network.awai.home" text="SecretUserEmail user@example.com 654321" content-desc="private-desc" resource-id="network.awai.home:id/pin" clickable="true" bounds="[0,0][100,100]" /><node package="com.android.systemui" text="clock" clickable="false" bounds="[0,0][50,50]" /></hierarchy>`;
  const summary = parseRedactedHierarchySummary(normalXml);
  assert.deepEqual(summary, {
    hierarchyAvailable: true,
    sensitiveScreenRedacted: false,
    nodeCount: 2,
    clickableCount: 1,
    packages: ["com.android.systemui", "network.awai.home"],
    redaction: "ADR-0093: node counts and package names only; no text/desc/ids/bounds",
  });
  const serialized = JSON.stringify(summary);
  for (const leaked of ["SecretUserEmail", "user@example.com", "654321", "private-desc", "id/pin", "[0,0]"]) {
    assert.equal(serialized.includes(leaked), false, `leaked ${leaked}`);
  }

  // Sensitive screen (Agent access): fully redacted
  const sensitiveXml = `<hierarchy><node package="network.awai.agentaccess" text="Pairing code" /><node package="network.awai.agentaccess" text="123456" /></hierarchy>`;
  const redacted = parseRedactedHierarchySummary(sensitiveXml);
  assert.equal(redacted.sensitiveScreenRedacted, true);
  assert.equal(redacted.nodeCount, 0);
  assert.deepEqual(redacted.packages, ["network.awai.agentaccess"]);
  assert.equal(JSON.stringify(redacted).includes("123456"), false);

  const pkgDump = [
    "Package [network.awai.agentaccess] (deadbeef):",
    "  versionCode=2 minSdk=37",
    "  firstInstallTime=2026-12-21 01:00:00",
    "  requested permissions:",
    "    android.permission.POST_NOTIFICATIONS",
    "  runtime permissions:",
    "    android.permission.POST_NOTIFICATIONS: granted=true, flags=[ SYSTEM_FIXED ]",
  ].join("\n");
  const audit = parsePackagePermissionAudit(
    "network.awai.agentaccess",
    pkgDump,
    "",
    "Uid mode: POST_NOTIFICATIONS: allow\nPOST_NOTIFICATIONS: allow",
    "SYSTEM_ALERT_WINDOW: default",
  );
  assert.deepEqual(audit, {
    installed: true,
    versionCode: "2",
    firstInstallTime: "2026-12-21 01:00:00",
    postNotificationsRequested: true,
    postNotificationsGranted: true,
    postNotificationsFlags: "SYSTEM_FIXED",
    postNotificationsAppOpMode: "allow",
    systemAlertWindowAppOpMode: "default",
  });

  // CLI wiring
  const w = await setup({ "wifi-adb": "confirmed" });
  const out = await deviceOpsCli(["function", "screen-nav-state", "--device", DEVICE], { writer: w, runner: pxeRunner([]), port: port([]), now: () => at(1) });
  assert.equal((out as { ok: boolean }).ok, true);
});

test("verify-agent-access-lease-window: owner-approval gate, extended lease parsers, and redaction (ADR-0093)", async () => {
  // Extended lease dump fields
  assert.deepEqual(
    parseLeaseOverlayDump("ServiceRecord{1 u0 network.awai.agentaccess/.LeaseOverlayService}\nschema=awai.agent-lease-readback.v1\nleaseActive=true\nremainingMs=1790000\nlastEndReason=none\noverlay=shown\nconsentVisible=false\ncanDrawOverlays=true\nwirelessDebugging=1\n"),
    { serviceRunning: true, leaseActive: true, overlayState: "shown", wirelessDebugging: true, remainingMs: 1790000, lastEndReason: "none", consentVisible: false, canDrawOverlays: true },
  );
  assert.equal(hasAgentAccessLeaseNotification("NotificationRecord(0x1: pkg=network.awai.agentaccess user=0 id=4477 channel=agent_lease)"), true);
  assert.equal(hasAgentAccessLeaseNotification("NotificationRecord(0x2: pkg=org.lineageos.updater id=4477 channel=agent_lease)"), false);
  assert.deepEqual(
    parseLeaseOverlayBar([
      { text: "Agent access is on · Ends in 30 min", desc: "", x: 500, y: 20 },
      { text: "Stop", desc: "", x: 1800, y: 20 },
      { text: "PrivateHomeIcon", desc: "", x: 200, y: 500 },
    ]),
    { barPresent: true, stopButton: { x: 1800, y: 20 } },
  );
  assert.equal(JSON.stringify(parseLeaseOverlayBar([{ text: "エージェントのアクセス オン", desc: "", x: 100, y: 20 }, { text: "停止", desc: "", x: 900, y: 20 }, { text: "Secret", desc: "", x: 1, y: 1 }])).includes("Secret"), false);
  assert.deepEqual(
    findWifiConsentAllowButton([{ text: "Allow wireless debugging on this network?", desc: "", x: 500, y: 300 }, { text: "Allow", desc: "", x: 700, y: 500 }]),
    { x: 700, y: 500 },
  );
  assert.equal(
    findWifiConsentAllowButton([{ text: "Agent access", desc: "", x: 100, y: 50 }, { text: "wireless debugging", desc: "", x: 100, y: 100 }, { text: "Allow", desc: "", x: 700, y: 500 }]),
    undefined,
  );

  // Fail-closed validation checks
  const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
  const f = factsOf(w, DEVICE);
  assert.ok(validateAction("verify-agent-access-lease-window", "lw-noflag", f, at(1), "VALIDATE_ONLY").reasons.includes("allow-lease-window-required"));
  assert.ok(validateAction("verify-agent-access-lease-window", "lw-false", f, at(1), "VALIDATE_ONLY", undefined, { allowLeaseWindow: false, approvalRef: "ref" }).reasons.includes("allow-lease-window-required"));
  assert.ok(validateAction("verify-agent-access-lease-window", "lw-noappr", f, at(1), "VALIDATE_ONLY", undefined, { allowLeaseWindow: true }).reasons.includes("owner-approval-ref-required"));
  assert.ok(validateAction("verify-agent-access-pairing", "aa-badp", f, at(1), "VALIDATE_ONLY", undefined, { allowLeaseWindow: true }).reasons.includes("lease-window-params-not-allowed"));
  const locked = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_LOCKED" });
  assert.ok(validateAction("verify-agent-access-lease-window", "lw-lock", factsOf(locked, DEVICE), at(1), "VALIDATE_ONLY", undefined, { allowLeaseWindow: true, approvalRef: "ref" }).reasons.includes("user-not-unlocked:RUNNING_LOCKED"));
  const okV = validateAction("verify-agent-access-lease-window", "lw-ok", f, at(1), "VALIDATE_ONLY", undefined, { allowLeaseWindow: true, approvalRef: "orca:item:1328#test" });
  assert.equal(okV.decision, "allow-validate-only");
  assert.equal(okV.requiresOwner, true);
  assert.deepEqual(okV.humanSteps.map((s) => s.stepId), ["lw-ok.restore-wifi-adb-after-revoke"]);

  // Approval mismatch at execute is refused
  const ctxMismatch = { writer: w, runner: pxeRunner([]), port: port([]), now: () => at(1), sleep: () => {} };
  const vM = await validate(ctxMismatch, "verify-agent-access-lease-window", DEVICE, { runId: "lw-mismatch", params: { allowLeaseWindow: true, approvalRef: "appr-A" } });
  await assert.rejects(execute(ctxMismatch, "lw-mismatch", vM.receipt, "appr-B"), /approval-ref-mismatch/);

  // Happy path EN & JA with overlay bar Stop + wifi-adb revoke disconnect, strict ADR-0093 redaction
  for (const locale of ["en", "ja"] as const) {
    const code = "847291";
    const ip = "192.0.2.77";
    let screen: "home" | "consent" | "dialog" = "home";
    let leaseActive = false;
    let wifiOn = true;
    let pairing = false;
    const taps: string[] = [];
    const wRun = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    const fakePort: DevicePort = {
      ...port([]),
      windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "keyguard false screen true" }),
      agentAccessOpen: () => { screen = "consent"; if (leaseActive) pairing = true; return { ok: true, detail: "open" }; },
      home: () => { screen = "home"; pairing = false; },
      back: () => { screen = "home"; pairing = false; },
      sleep: () => {},
      tap: (_e, x, y) => {
        taps.push(`${x},${y}`);
        if (x === 800 && y === 400) {
          if (locale === "ja") { screen = "dialog"; } else { leaseActive = true; pairing = true; }
        } else if (x === 700 && y === 500) {
          screen = "consent"; leaseActive = true; pairing = true;
        } else if (x === 200 && y === 400) {
          screen = "home"; pairing = false;
        } else if (x === 1800 && y === 20) {
          leaseActive = false; pairing = false; wifiOn = false;
          throw new Error("device offline after revoke");
        }
      },
      mdnsServices: () => [
        ...(wifiOn ? [`adb-${SERIAL}-c _adb-tls-connect._tcp. ${ip}:46395`] : []),
        ...(pairing ? [`adb-${SERIAL}-p _adb-tls-pairing._tcp. ${ip}:41234`] : []),
      ],
      agentAccessState: () => {
        if (!wifiOn) throw new Error("device offline");
        return {
          ok: true, installed: true, hasAgentAccessActivity: true, hasLeaseOverlayService: true, hasLeaseReceiver: true,
          settingsTileResolves: true, grantedPermissions: { POST_NOTIFICATIONS: true }, adbWifiEnabled: wifiOn,
          developmentSettingsEnabled: true, leaseServiceRunning: leaseActive, leaseActive,
          overlayState: leaseActive ? (screen === "consent" ? "hidden-consent-visible" : "shown") : "removed",
          remainingMs: leaseActive ? 1795000 : 0, consentVisible: screen === "consent", canDrawOverlays: true,
          leaseNotificationPresent: leaseActive, mdnsConnectPresent: wifiOn, mdnsPairingPresent: pairing, detail: "ok",
        };
      },
      uiNodes: (): UiNode[] => {
        if (screen === "dialog") return [{ text: "ワイヤレスデバッグを許可しますか？", desc: "", x: 500, y: 300 }, { text: "許可", desc: "", x: 700, y: 500 }];
        if (screen === "home") {
          return leaseActive
            ? [{ text: locale === "en" ? "Agent access is on · Ends in 30 min" : "エージェントのアクセス オン · あと 30 分で終了", desc: "", x: 500, y: 20 }, { text: locale === "en" ? "Stop" : "停止", desc: "", x: 1800, y: 20 }]
            : [{ text: "Home", desc: "", x: 100, y: 100 }];
        }
        return locale === "en" ? [
          { text: "Agent access", desc: "", x: 100, y: 50 },
          { text: leaseActive ? "On. Agents can pair with the code below.\nEnds in 30 min" : "On, with no time limit. Press Turn on to start a 30-minute session and show a pairing code.", desc: "", x: 100, y: 120 },
          ...(leaseActive ? [{ text: "Pairing code", desc: "", x: 100, y: 180 }, { text: code, desc: "", x: 100, y: 240 }, { text: `Pairing address: ${ip}:41234\nConnect address: ${ip}:46395\n\nadb pair ${ip}:41234 ${code}\nadb connect ${ip}:46395`, desc: "", x: 100, y: 320 }] : []),
          { text: "Close", desc: "", x: 200, y: 400 },
          { text: "Turn off and forget agents", desc: "", x: 400, y: 400 },
          { text: "Turn on", desc: "", x: 800, y: 400 },
        ] : [
          { text: "エージェントのアクセス", desc: "", x: 100, y: 50 },
          { text: leaseActive ? "オン。下のコードでエージェントをペア設定できます。\nあと 30 分で終了" : "オン (時間制限なし)。オンにする を押すと 30 分のアクセスを始めて、ペア設定コードを表示します。", desc: "", x: 100, y: 120 },
          ...(leaseActive ? [{ text: "ペア設定コード", desc: "", x: 100, y: 180 }, { text: code, desc: "", x: 100, y: 240 }, { text: `ペア設定のアドレス: ${ip}:41234\n接続のアドレス: ${ip}:46395\n\nadb pair ${ip}:41234 ${code}\nadb connect ${ip}:46395`, desc: "", x: 100, y: 320 }] : []),
          { text: "閉じる", desc: "", x: 200, y: 400 },
          { text: "オフにしてエージェントを削除", desc: "", x: 400, y: 400 },
          { text: "オンにする", desc: "", x: 800, y: 400 },
        ];
      },
    };
    const ctx = { writer: wRun, runner: pxeRunner([]), port: fakePort, now: () => at(1), sleep: () => {} };
    const v = await validate(ctx, "verify-agent-access-lease-window", DEVICE, { runId: `lw-${locale}`, params: { allowLeaseWindow: true, approvalRef: "orca:item:1328#test", stopAfterVerify: true } });
    assert.equal(v.decision, "allow-validate-only", locale);
    const ex = await execute(ctx, `lw-${locale}`, v.receipt, "orca:item:1328#test");
    assert.equal(ex.state, "done", `${locale}: ${ex.summary}`);
    assert.equal(deviceState(wRun, DEVICE).controlPaths.find((c) => c.kind === "wifi-adb")?.availability, "unavailable", locale);
    assert.ok(taps.includes("1800,20"), locale);
    const journalText = readFileSync(wRun.journal.file, "utf8");
    for (const secret of [code, ip, "41234", SERIAL]) {
      assert.equal(JSON.stringify(ex).includes(secret), false, `${locale} result leaked ${secret}`);
      assert.equal(journalText.includes(secret), false, `${locale} journal leaked ${secret}`);
    }
  }

  // canDrawOverlays=false falls back to ongoing notification + Turn off and forget agents with reachable post-stop readback
  {
    const code = "593827";
    const ip = "192.0.2.88";
    let screen: "home" | "consent" = "home";
    let leaseActive = false;
    let adbWifi = true;
    let pairing = false;
    let lastEndReason = "none";
    const fakePort: DevicePort = {
      ...port([]),
      windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "ok" }),
      agentAccessOpen: () => { screen = "consent"; if (leaseActive) pairing = true; return { ok: true, detail: "open" }; },
      home: () => { screen = "home"; pairing = false; },
      back: () => { screen = "home"; pairing = false; },
      sleep: () => {},
      tap: (_e, x, y) => {
        if (x === 800 && y === 400) { leaseActive = true; pairing = true; lastEndReason = "none"; }
        else if (x === 200 && y === 400) { screen = "home"; pairing = false; }
        else if (x === 400 && y === 400) { leaseActive = false; pairing = false; adbWifi = false; lastEndReason = "turned-off"; }
      },
      mdnsServices: () => [...(pairing ? [`adb-${SERIAL}-p _adb-tls-pairing._tcp. ${ip}:42000`] : [])],
      agentAccessState: () => ({
        ok: true, installed: true, hasAgentAccessActivity: true, hasLeaseOverlayService: true, hasLeaseReceiver: true,
        settingsTileResolves: true, grantedPermissions: { POST_NOTIFICATIONS: true }, adbWifiEnabled: adbWifi,
        developmentSettingsEnabled: true, leaseServiceRunning: leaseActive, leaseActive,
        overlayState: leaseActive ? "unavailable-no-overlay-permission" : "removed",
        lastEndReason, consentVisible: screen === "consent", canDrawOverlays: false,
        leaseNotificationPresent: leaseActive, mdnsConnectPresent: false, mdnsPairingPresent: pairing, detail: "ok",
      }),
      uiNodes: (): UiNode[] => screen === "home" ? [{ text: "Home", desc: "", x: 100, y: 100 }] : [
        { text: "Agent access", desc: "", x: 100, y: 50 },
        { text: leaseActive ? "On. Agents can pair with the code below.\nEnds in 30 min" : "On, with no time limit. Press Turn on to start a 30-minute session and show a pairing code.", desc: "", x: 100, y: 120 },
        ...(leaseActive ? [{ text: "Pairing code", desc: "", x: 100, y: 180 }, { text: code, desc: "", x: 100, y: 240 }, { text: `Pairing address: ${ip}:42000\nadb pair ${ip}:42000 ${code}`, desc: "", x: 100, y: 320 }] : []),
        { text: "Close", desc: "", x: 200, y: 400 },
        { text: "Turn off and forget agents", desc: "", x: 400, y: 400 },
        { text: "Turn on", desc: "", x: 800, y: 400 },
      ],
    };
    const r = verifyAgentAccessLeaseWindow(fakePort, `${ip}:46395`, f, "lw-nonoverlay", { stopAfterVerify: true, settleMs: 0, pollMs: 0, polls: 3, stopPolls: 1 });
    assert.equal(r.ok, true, r.summary);
    assert.match(r.summary, /method=agent-access-turn-off/);
    assert.match(r.summary, /lastEnd=turned-off/);
    assert.equal((r.evidence.layerB as { escX2Assessment: string }).escX2Assessment, "not-armed-or-pre-v3:FLAG_NOT_FOCUSABLE-requires-agent-access-v3plus-and-screen-nav-137");
    assert.equal(JSON.stringify(r).includes(code), false);
    assert.equal(JSON.stringify(r).includes(ip), false);
  }

  // escX2Armed=true reports armed assessment and preserves audit receipt metadata
  {
    const code = "612394";
    const ip = "192.0.2.89";
    const auditHash = "a".repeat(64);
    let screen: "home" | "consent" = "home";
    let leaseActive = false;
    let adbWifi = true;
    let pairing = false;
    const armedPort: DevicePort = {
      ...port([]),
      windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "ok" }),
      agentAccessOpen: () => { screen = "consent"; if (leaseActive) pairing = true; return { ok: true, detail: "open" }; },
      home: () => { screen = "home"; pairing = false; },
      back: () => { screen = "home"; pairing = false; },
      sleep: () => {},
      tap: (_e, x, y) => {
        if (x === 800 && y === 400) { leaseActive = true; pairing = true; }
        else if (x === 200 && y === 400) { screen = "home"; pairing = false; }
        else if (x === 400 && y === 400) { leaseActive = false; pairing = false; adbWifi = false; }
      },
      mdnsServices: () => [...(pairing ? [`adb-${SERIAL}-p _adb-tls-pairing._tcp. ${ip}:42002`] : [])],
      agentAccessState: () => ({
        ok: true, installed: true, hasAgentAccessActivity: true, hasLeaseOverlayService: true, hasLeaseReceiver: true,
        settingsTileResolves: true, grantedPermissions: { POST_NOTIFICATIONS: true }, adbWifiEnabled: adbWifi,
        developmentSettingsEnabled: true, leaseServiceRunning: leaseActive, leaseActive,
        overlayState: leaseActive ? "shown" : "removed",
        lastEndReason: leaseActive ? "none" : "esc-x2", consentVisible: screen === "consent", canDrawOverlays: true,
        enrolledControllerCount: 1, escX2Armed: leaseActive, auditEntryCount: leaseActive ? 2 : 3,
        lastAuditReceiptSha256: auditHash,
        leaseNotificationPresent: leaseActive, mdnsConnectPresent: false, mdnsPairingPresent: pairing, detail: "ok",
      }),
      uiNodes: (): UiNode[] => screen === "home" ? [{ text: "Home", desc: "", x: 100, y: 100 }] : [
        { text: "Agent access", desc: "", x: 100, y: 50 },
        { text: leaseActive ? "On. Agents can pair with the code below.\nEnds in 30 min" : "On, with no time limit. Press Turn on to start a 30-minute session and show a pairing code.", desc: "", x: 100, y: 120 },
        ...(leaseActive ? [{ text: "Pairing code", desc: "", x: 100, y: 180 }, { text: code, desc: "", x: 100, y: 240 }, { text: `Pairing address: ${ip}:42002\nadb pair ${ip}:42002 ${code}`, desc: "", x: 100, y: 320 }] : []),
        { text: "Close", desc: "", x: 200, y: 400 },
        { text: "Turn off and forget agents", desc: "", x: 400, y: 400 },
        { text: "Turn on", desc: "", x: 800, y: 400 },
      ],
    };
    const r = verifyAgentAccessLeaseWindow(armedPort, `${ip}:46395`, f, "lw-armed", { stopAfterVerify: true, settleMs: 0, pollMs: 0, polls: 3, stopPolls: 1 });
    assert.equal(r.ok, true, r.summary);
    const lb = r.evidence.layerB as {
      escX2Assessment: string;
      onHome: { escX2Armed: boolean; enrolledControllerCount: number; auditEntryCount: number; lastAuditReceiptSha256: string };
    };
    assert.equal(lb.escX2Assessment, "armed-via-agent-access-and-screen-navigation-service:FLAG_NOT_FOCUSABLE-preserved");
    assert.equal(lb.onHome.escX2Armed, true);
    assert.equal(lb.onHome.enrolledControllerCount, 1);
    assert.equal(lb.onHome.auditEntryCount, 2);
    assert.equal(lb.onHome.lastAuditReceiptSha256, auditHash);
    const afterStop = (r.evidence.stop as { afterStop: { auditEntryCount: number; lastAuditReceiptSha256: string } }).afterStop;
    assert.equal(afterStop.auditEntryCount, 3);
    assert.equal(afterStop.lastAuditReceiptSha256, auditHash);
  }

  // Offline/empty post-stop probe ({ ok: false } or { ok: true, installed: false, adbWifiEnabled: "unknown" }) marks revoked & wifi-adb unavailable
  for (const offlineMode of ["ok-false", "empty-ok-true"] as const) {
    const code = "718293";
    const ip = "192.0.2.91";
    let screen: "home" | "consent" = "home";
    let leaseActive = false;
    let wifiOn = true;
    let pairing = false;
    let stateCalls = 0;
    const wOff = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    const fakePort: DevicePort = {
      ...port([]),
      windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "ok" }),
      agentAccessOpen: () => { screen = "consent"; if (leaseActive) pairing = true; return { ok: true, detail: "open" }; },
      home: () => { screen = "home"; pairing = false; },
      back: () => { screen = "home"; pairing = false; },
      sleep: () => {},
      tap: (_e, x, y) => {
        if (x === 800 && y === 400) { leaseActive = true; pairing = true; }
        else if (x === 200 && y === 400) { screen = "home"; pairing = false; }
        else if (x === 400 && y === 400) { leaseActive = false; pairing = false; wifiOn = false; }
      },
      mdnsServices: () => [
        ...(wifiOn ? [`adb-${SERIAL}-c _adb-tls-connect._tcp. ${ip}:46395`] : []),
        ...(pairing ? [`adb-${SERIAL}-p _adb-tls-pairing._tcp. ${ip}:42001`] : []),
      ],
      agentAccessState: () => {
        stateCalls += 1;
        if (!wifiOn && stateCalls >= 4) {
          return {
            ok: offlineMode === "empty-ok-true",
            installed: false, hasAgentAccessActivity: false, hasLeaseOverlayService: false, hasLeaseReceiver: false,
            settingsTileResolves: false, grantedPermissions: {}, adbWifiEnabled: "unknown", developmentSettingsEnabled: "unknown",
            leaseServiceRunning: false, leaseActive: false, leaseNotificationPresent: false,
            mdnsConnectPresent: false, mdnsPairingPresent: false, detail: "adb-shell-unreachable",
          };
        }
        return {
          ok: true, installed: true, hasAgentAccessActivity: true, hasLeaseOverlayService: true, hasLeaseReceiver: true,
          settingsTileResolves: true, grantedPermissions: { POST_NOTIFICATIONS: true }, adbWifiEnabled: wifiOn,
          developmentSettingsEnabled: true, leaseServiceRunning: leaseActive, leaseActive,
          overlayState: leaseActive ? "unavailable-no-overlay-permission" : "removed",
          consentVisible: screen === "consent", canDrawOverlays: false,
          leaseNotificationPresent: leaseActive, mdnsConnectPresent: wifiOn, mdnsPairingPresent: pairing, detail: "ok",
        };
      },
      uiNodes: (): UiNode[] => screen === "home" ? [{ text: "Home", desc: "", x: 100, y: 100 }] : [
        { text: "Agent access", desc: "", x: 100, y: 50 },
        { text: leaseActive ? "On. Agents can pair with the code below.\nEnds in 30 min" : "On, with no time limit. Press Turn on to start a 30-minute session and show a pairing code.", desc: "", x: 100, y: 120 },
        ...(leaseActive ? [{ text: "Pairing code", desc: "", x: 100, y: 180 }, { text: code, desc: "", x: 100, y: 240 }, { text: `Pairing address: ${ip}:42001\nadb pair ${ip}:42001 ${code}`, desc: "", x: 100, y: 320 }] : []),
        { text: "Close", desc: "", x: 200, y: 400 },
        { text: "Turn off and forget agents", desc: "", x: 400, y: 400 },
        { text: "Turn on", desc: "", x: 800, y: 400 },
      ],
    };
    const ctx = { writer: wOff, runner: pxeRunner([]), port: fakePort, now: () => at(1), sleep: () => {} };
    const v = await validate(ctx, "verify-agent-access-lease-window", DEVICE, { runId: `lw-off-${offlineMode}`, params: { allowLeaseWindow: true, approvalRef: "orca:item:1328#test", stopAfterVerify: true } });
    assert.equal(v.decision, "allow-validate-only", offlineMode);
    const ex = await execute(ctx, `lw-off-${offlineMode}`, v.receipt, "orca:item:1328#test");
    assert.equal(ex.state, "done", `${offlineMode}: ${ex.summary}`);
    assert.match(ex.summary, /reachableAfter=false/);
    assert.match(ex.summary, /item1317Stop=true/);
    assert.equal(deviceState(wOff, DEVICE).controlPaths.find((c) => c.kind === "wifi-adb")?.availability, "unavailable", offlineMode);
  }
});

test("ADR-0093 redaction and pairing-code extraction helpers", () => {
  const sampleIp = ["192", "168", "1", "35"].join(".");
  const fakeCode = ["4", "8", "2", "9", "1", "3"].join("");
  const redacted = redactSensitiveLogLine(`pair ${sampleIp}:42001 code=${fakeCode} port=45591 hash=abcdef0123456789abcdef0123456789 tok=ABCDEFGHIJKLMNOPQRSTUVWXYZ012345`);
  assert.ok(!redacted.includes(sampleIp));
  assert.ok(!redacted.includes(fakeCode));
  assert.ok(!redacted.includes("45591"));
  assert.ok(!redacted.includes("abcdef0123456789abcdef0123456789"));
  assert.match(redacted, /\[REDACTED_ADDR\]/);
  assert.match(redacted, /\[REDACTED_6DIGIT\]/);
  assert.match(redacted, /port=\[REDACTED_PORT\]/);
  assert.match(redacted, /\[REDACTED_HEX\]/);

  const standalone = extractPairingCodeFromLines(["Wi-Fi pairing code", fakeCode, "IP address & Port"]);
  assert.equal(standalone.code, fakeCode);
  assert.equal(standalone.hasPairingContext, true);
  assert.equal(standalone.hasWifiConsentDialog, false);

  const spaced = extractPairingCodeFromLines(["ペア設定コード", "4 8 2 9 1 3"]);
  assert.equal(spaced.code, fakeCode);
  assert.equal(spaced.hasPairingContext, true);

  const consent = extractPairingCodeFromLines(["Allow wireless debugging on this network?", "このネットワークでワイヤレスデバッグを常に許可する"]);
  assert.equal(consent.code, undefined);
  assert.equal(consent.hasWifiConsentDialog, true);
});

test("adb-pair-from-comet validates allowlists, refuses blind trigger, pairs ephemerally and redacts journal", async () => {
  const w = await cometSetup();
  const f = factsOf(w, DEVICE);
  const ok = (p: object) => validateAction("adb-pair-from-comet", "p1", f, at(1), "VALIDATE_ONLY", undefined, p);
  assert.equal(ok({ procedure: "enable-wireless-debugging", triggerKey: "Enter" }).decision, "allow-validate-only");
  assert.ok(ok({ procedure: "unlock-device", triggerKey: "Enter" }).reasons.includes("procedure-not-allowed:unlock-device"));
  assert.ok(ok({ procedure: "enable-wireless-debugging", triggerKey: "Escape" }).reasons.includes("trigger-key-not-allowed:Escape"));
  assert.ok(validateAction("comet-key", "k1", f, at(1), "VALIDATE_ONLY", undefined, { procedure: "enable-wireless-debugging", keys: "Enter", triggerKey: "Enter" }).reasons.includes("trigger-key-not-allowed"));

  // Blind refusal sends zero keys
  const blindLog: string[] = [];
  const blindCtx = cctx(w, blindLog);
  blindCtx.comet.snapshot = () => { throw new Error("no frame"); };
  const vb = await validate(blindCtx, "adb-pair-from-comet", DEVICE, { runId: "pair-blind", params: { procedure: "enable-wireless-debugging", triggerKey: "Enter" } });
  const rb = await execute(blindCtx, "pair-blind", vb.receipt, "test");
  assert.equal(rb.state, "failed");
  assert.match(rb.summary, /no live frame before trigger; nothing sent/);
  assert.deepEqual(blindLog, []);

  // Happy path: code read ephemerally, passed to adbPair, zero digits in journal/summary, temp dir removed
  const w2 = await cometSetup();
  const fakeIp = ["192", "168", "1", "35"].join(".");
  const fakeCode = ["7", "3", "1", "9", "0", "4"].join("");
  const seenTmpDirs: string[] = [];
  const keyLog: string[] = [];
  const pairCalls: string[] = [];
  const fakePort: DevicePort = {
    ...port([]),
    mdnsServices: () => [
      `adb-${SERIAL}-p _adb-tls-pairing._tcp. ${fakeIp}:42001`,
      `adb-${SERIAL}-c _adb-tls-connect._tcp. ${fakeIp}:45591`,
    ],
    adbPair: (ep, c) => { pairCalls.push(`${ep}:${c.length}`); return { ok: true, detail: "Successfully paired" }; },
  };
  const ctx2 = {
    ...cctx(w2, keyLog, fakePort),
    sleep: () => {},
    ocrLines: (filePath: string) => { seenTmpDirs.push(path.dirname(filePath)); return ["Wi-Fi pairing code", fakeCode]; },
  };
  const v2 = await validate(ctx2, "adb-pair-from-comet", DEVICE, { runId: "pair-ok", params: { procedure: "enable-wireless-debugging", triggerKey: "Enter" } });
  const r2 = await execute(ctx2, "pair-ok", v2.receipt, "test");
  assert.equal(r2.state, "done", r2.summary);
  assert.match(r2.summary, /paired=true digitCount=6 mdnsPairingFound=true mdnsConnectSeen=true/);
  assert.deepEqual(pairCalls, [`${fakeIp}:42001:6`]);
  assert.ok(seenTmpDirs.length > 0);
  const { existsSync } = await import("node:fs");
  for (const dir of seenTmpDirs) assert.equal(existsSync(dir), false);
  const journal = readFileSync(w2.journal.file, "utf8");
  assert.ok(!journal.includes(fakeCode));
  assert.ok(!journal.includes(fakeIp));
  assert.ok(!r2.summary.includes(fakeCode));
  assert.ok(!r2.summary.includes(fakeIp));

  // Wi-Fi consent dialog returns early
  const w3 = await cometSetup();
  const ctx3 = {
    ...cctx(w3, [], port([])),
    sleep: () => {},
    ocrLines: () => ["Allow wireless debugging?", "このネットワークでワイヤレスデバッグを常に許可する"],
  };
  const v3 = await validate(ctx3, "adb-pair-from-comet", DEVICE, { runId: "pair-consent", params: { procedure: "enable-wireless-debugging", triggerKey: "Enter" } });
  const r3 = await execute(ctx3, "pair-consent", v3.receipt, "test");
  assert.equal(r3.state, "failed");
  assert.match(r3.summary, /wifi consent dialog shown/);
});

test("agent-access-diagnostics CLI function delegates to port and returns redacted result", async () => {
  const w = await setup({ "wifi-adb": "confirmed" });
  const res = await deviceOpsCli(
    ["function", "agent-access-diagnostics", "--device", DEVICE],
    { writer: w, runner: pxeRunner([]), port: port([]) },
  ) as { ok: boolean; lines: string[]; redaction: string };
  assert.equal(res.ok, true);
  assert.equal(res.lines.length, 1);
  assert.equal(res.redaction, "ADR-0093");
});

test("AWAI-4581: enroll-controller, forget-enrolled-controller, enrolled-controllers, and fail-closed revocation", async () => {
  const w = await setup({ "wifi-adb": "confirmed" });
  const ctx = { writer: w, runner: pxeRunner([]), port: port([]), now: () => at(0), sleep: () => {} };
  const fp = "c".repeat(64);
  const eph = "d".repeat(64);

  // Fails closed without owner gate flag or approvalRef.
  const denied = await validate(ctx, "enroll-controller", DEVICE, {
    runId: "enroll-denied",
    params: { controllerId: "gad-ctl", keyFingerprintSha256: fp, expiresHours: 24 },
  });
  assert.equal(denied.decision, "fail-closed-block");
  assert.equal(denied.requiresOwner, true);
  assert.ok(denied.reasons.includes("allow-enroll-controller-required"));
  assert.ok(denied.reasons.includes("owner-approval-ref-required"));

  // Validated enroll -> execute -> enrolled-controllers readback.
  const val = await validate(ctx, "enroll-controller", DEVICE, {
    runId: "enroll-ok",
    params: {
      controllerId: "gad-ctl",
      keyFingerprintSha256: fp,
      expiresHours: 24,
      allowEnrollController: true,
      approvalRef: "owner:awai-4581",
    },
  });
  assert.equal(val.decision, "allow-validate-only");
  assert.equal(val.requiresOwner, true);
  const ex = await execute(ctx, "enroll-ok", val.receipt, "owner:awai-4581");
  assert.equal(ex.state, "done");

  const list = enrolledControllers(w, DEVICE);
  assert.equal(list.dangoWire, ENROLLED_CONTROLLER_DANGO_WIRE);
  assert.equal(list.controllers.length, 1);
  const rec = list.controllers[0] as unknown as EnrolledControllerRecord;
  assert.equal(rec.state, "active");

  // Revocation plan preserves active enrolled controller on ephemeral lease stop, fails closed otherwise.
  const keep = planControllerRevocation([fp, eph], [rec], at(1), "ephemeral-lease-only");
  assert.deepEqual(keep.preservedEnrolledFingerprints, [fp]);
  assert.deepEqual(keep.fingerprintsToUnpair, [eph]);
  assert.equal(keep.clearAllDebuggingKeys, false);
  assert.equal(keep.preserveWirelessDebugging, true);

  const wipe = planControllerRevocation([eph], [], at(1), "ephemeral-lease-only");
  assert.equal(wipe.clearAllDebuggingKeys, true);
  assert.equal(wipe.preserveWirelessDebugging, false);

  const scopeDigest = dangoControllerScopeDigest({ deviceId: DEVICE, controllerId: "gad-ctl", keyFingerprintSha256: fp, expiresAt: rec.expiresAt });
  assert.match(renderControllerDangoCaveats("gad-ctl", scopeDigest, at(0)), /gad-ctl/);

  // Explicit narrowing forget-enrolled-controller revokes immediately without owner gate.
  const fv = await validate(ctx, "forget-enrolled-controller", DEVICE, {
    runId: "forget-ok",
    params: { controllerId: "gad-ctl" },
  });
  assert.equal(fv.decision, "allow-validate-only");
  assert.equal(fv.requiresOwner, false);
  const fex = await execute(ctx, "forget-ok", fv.receipt, "agent:awai-4581");
  assert.deepEqual([fex.state, /record only: keys are removed on the device/.test(fex.summary)], ["done", true]);
  assert.equal((enrolledControllers(w, DEVICE).controllers[0] as { state: string }).state, "revoked");
});

test("AWAI-4581: parseLeaseOverlayDump reads audit/escX2/enrolled fields and parseAgentAccessUi accepts full-width colon", () => {
  const hash = "e".repeat(64);
  const parsed = parseLeaseOverlayDump([
    "ServiceRecord{1 u0 network.awai.agentaccess/.LeaseOverlayService}",
    "schema=awai.agent-lease-readback.v1",
    "leaseActive=true",
    "overlay=shown",
    "enrolledControllerCount=2",
    "escX2Armed=true",
    "auditEntryCount=5",
    `lastAuditReceiptSha256=${hash}`,
  ].join("\n"));
  assert.equal(parsed.enrolledControllerCount, 2);
  assert.equal(parsed.escX2Armed, true);
  assert.equal(parsed.auditEntryCount, 5);
  assert.equal(parsed.lastAuditReceiptSha256, hash);

  const ui = parseAgentAccessUi([
    { text: "エージェントのアクセス", desc: "", x: 100, y: 50 },
    { text: "ペア設定のアドレス：192.0.2.10:41234", desc: "", x: 100, y: 200 },
    { text: "接続のアドレス：192.0.2.10:39999", desc: "", x: 100, y: 250 },
  ]);
  assert.equal(ui.summary.pairingAddressFormatValid, true);
  assert.equal(ui.summary.connectAddressFormatValid, true);
});

test("uninstall-legacy-osdk-app: allowlist, approval gate, /data/app guard, idempotence, failure and CLI wiring (orca:item:1473#e25388)", async () => {
  // Exact-match parser and /data/app classification.
  assert.deepEqual(
    parseLegacyOsdkPackageList("package:/data/app/~~abc/network.awai.gaka.osdk-1/base.apk=network.awai.gaka.osdk\n", "network.awai.gaka.osdk"),
    { packageName: "network.awai.gaka.osdk", installed: true, apkPath: "/data/app/~~abc/network.awai.gaka.osdk-1/base.apk", isDataApp: true },
  );
  assert.deepEqual(
    parseLegacyOsdkPackageList("package:/system/product/app/AwaiStandardGaka/AwaiStandardGaka.apk=network.awai.gaka\n", "network.awai.gaka.osdk"),
    { packageName: "network.awai.gaka.osdk", installed: false, isDataApp: false },
  );
  assert.deepEqual(
    parseLegacyOsdkPackageList("package:/system/product/app/Bad/Bad.apk=network.awai.gaka.osdk\n", "network.awai.gaka.osdk"),
    { packageName: "network.awai.gaka.osdk", installed: true, apkPath: "/system/product/app/Bad/Bad.apk", isDataApp: false },
  );

  // Refuse non-allowlisted packages and missing approval.
  const w0 = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
  const baseCtx = { writer: w0, runner: pxeRunner([]), port: port([]), now: () => at(1) };
  for (const forbidden of [
    "network.itonami.app",
    "network.itonami.kaisha",
    "network.itonami.reuse",
    "network.awai.home",
    "com.android.documentsui",
    "",
  ]) {
    const v = await validate(baseCtx, "uninstall-legacy-osdk-app", DEVICE, {
      runId: `deny-${forbidden || "empty"}`.replace(/[^a-z0-9._-]/g, "-"),
      params: { packageName: forbidden, approvalRef: "orca:item:1473#e25388" },
    });
    assert.equal(v.decision, "fail-closed-block", forbidden);
    assert.equal(v.requiresOwner, true);
    assert.ok(v.reasons.some((r) => r.startsWith("legacy-osdk-package-not-allowed:")), v.reasons.join(","));
  }
  const noApproval = await validate(baseCtx, "uninstall-legacy-osdk-app", DEVICE, {
    runId: "deny-no-approval",
    params: { packageName: "network.awai.gaka.osdk" },
  });
  assert.equal(noApproval.decision, "fail-closed-block");
  assert.ok(noApproval.reasons.includes("owner-approval-ref-required"));

  const wrongActionParam = await validate(baseCtx, "readback-device", DEVICE, {
    runId: "deny-wrong-param",
    params: { packageName: "network.awai.gaka.osdk" },
  });
  assert.equal(wrongActionParam.decision, "fail-closed-block");
  assert.ok(wrongActionParam.reasons.includes("package-name-not-allowed"));

  // Refuse non-/data/app/ path.
  const sysPathPort: DevicePort = {
    ...port([]),
    legacyOsdkPackageInfo: (_e, pkg) => ({ ok: true, packageName: pkg, installed: true, apkPath: "/system/product/app/Legacy/Legacy.apk", isDataApp: false, detail: "system" }),
  };
  const nonData = await validate({ ...baseCtx, port: sysPathPort }, "uninstall-legacy-osdk-app", DEVICE, {
    runId: "deny-sys-path",
    params: { packageName: "network.awai.gaka.osdk", approvalRef: "orca:item:1473#e25388" },
  });
  assert.equal(nonData.decision, "fail-closed-block");
  assert.ok(nonData.reasons.includes("legacy-osdk-not-data-app:/system/product/app/Legacy/Legacy.apk"));

  // Full VALIDATE_ONLY -> VALIDATE_AND_EXECUTE for all 4 allowlisted packages + approval mismatch guard.
  for (const pkg of LEGACY_OSDK_PACKAGES) {
    const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    const log: string[] = [];
    let present = true;
    const p: DevicePort = {
      ...port(log),
      legacyOsdkPackageInfo: (_e, name): LegacyOsdkPackageInfo => present
        ? { ok: true, packageName: name, installed: true, apkPath: `/data/app/~~xyz/${name}-1/base.apk`, isDataApp: true, detail: "present" }
        : { ok: true, packageName: name, installed: false, isDataApp: false, detail: "absent" },
      uninstallLegacyOsdkApp: (e, name) => { present = false; log.push(`uninstall ${e} ${name}`); return { ok: true, detail: "Success" }; },
    };
    const ctx = { writer: w, runner: pxeRunner([]), port: p, now: () => at(1) };
    const v = await validate(ctx, "uninstall-legacy-osdk-app", DEVICE, {
      runId: `rm-${pkg}`,
      issueKey: "AWAI-4605",
      params: { packageName: pkg, approvalRef: "orca:item:1473#e25388" },
    });
    assert.equal(v.decision, "allow-validate-only", v.reasons.join(","));
    assert.equal(v.requiresOwner, true);
    const r = await execute(ctx, v.runId, v.receipt, "orca:item:1473#e25388");
    assert.equal(r.state, "done", r.summary);
    assert.deepEqual(log, [`uninstall 10.10.10.31:37123 ${pkg}`]);
  }

  // Approval mismatch on execute fails closed without calling uninstall.
  {
    const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    const log: string[] = [];
    const p: DevicePort = {
      ...port(log),
      legacyOsdkPackageInfo: (_e, pkg) => ({ ok: true, packageName: pkg, installed: true, apkPath: `/data/app/~~xyz/${pkg}-1/base.apk`, isDataApp: true, detail: "present" }),
    };
    const ctx = { writer: w, runner: pxeRunner([]), port: p, now: () => at(1) };
    const v = await validate(ctx, "uninstall-legacy-osdk-app", DEVICE, {
      runId: "rm-mismatch",
      params: { packageName: "network.awai.gaka.osdk", approvalRef: "orca:item:1473#e25388" },
    });
    await assert.rejects(execute(ctx, v.runId, v.receipt, "orca:item:9999#other"), /approval-ref-mismatch/);
    assert.deepEqual(log, []);
  }

  // Idempotent when already absent and fails if still installed after uninstall.
  {
    const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    const log: string[] = [];
    const ctx = { writer: w, runner: pxeRunner([]), port: port(log), now: () => at(1) };
    const v = await validate(ctx, "uninstall-legacy-osdk-app", DEVICE, {
      runId: "rm-absent",
      params: { packageName: "network.itonami.dougaka.osdk", approvalRef: "orca:item:1473#e25388" },
    });
    const r = await execute(ctx, v.runId, v.receipt, "orca:item:1473#e25388");
    assert.equal(r.state, "done");
    assert.match(r.summary, /already absent/);
    assert.deepEqual(log, []);
  }
  {
    const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    const log: string[] = [];
    const stuckPort: DevicePort = {
      ...port(log),
      legacyOsdkPackageInfo: (_e, pkg) => ({ ok: true, packageName: pkg, installed: true, apkPath: `/data/app/~~xyz/${pkg}-1/base.apk`, isDataApp: true, detail: "still-here" }),
      uninstallLegacyOsdkApp: (e, pkg) => { log.push(`uninstall ${e} ${pkg}`); return { ok: true, detail: "Success" }; },
    };
    const ctx = { writer: w, runner: pxeRunner([]), port: stuckPort, now: () => at(1) };
    const v = await validate(ctx, "uninstall-legacy-osdk-app", DEVICE, {
      runId: "rm-stuck",
      params: { packageName: "network.awai.murakumo.osdk", approvalRef: "orca:item:1473#e25388" },
    });
    const r = await execute(ctx, v.runId, v.receipt, "orca:item:1473#e25388");
    assert.equal(r.state, "failed");
  }

  // CLI --package flag wiring.
  {
    const w = await setup({ "wifi-adb": "confirmed" }, { userState: "RUNNING_UNLOCKED" });
    const res = await deviceOpsCli(
      ["validate", "--action", "uninstall-legacy-osdk-app", "--device", DEVICE, "--package", "network.itonami.app.osdk", "--approval", "orca:item:1473#e25388", "--issue", "AWAI-4605"],
      { writer: w, runner: pxeRunner([]), port: port([]), now: () => at(1) },
    ) as { decision: string; requiresOwner: boolean };
    assert.equal(res.decision, "allow-validate-only");
    assert.equal(res.requiresOwner, true);
  }
});

test("Comet multi-target: fail-closed cometTarget, inspect-screen procedure, isolated cometInfo, and seed --file", async () => {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "comet-multi-"));
  const seedFile = path.join(tmpDir, "seed.json");
  const secondSeed: DeviceSeed[] = [{
    device: {
      deviceId: "7735hs-609d34",
      unitId: "7735hs-609d34",
      model: "7735HS #2",
      serialSha256: "",
      abi: "x86_64",
      build: "unknown",
      buildType: "unknown",
      slot: "unknown",
      wiredMac: "0c:47:a9:60:9d:34",
      updateEngineStatus: "unknown",
      otaWindow: JSON.stringify({ open: "unknown" }),
      notes: "test seed",
    },
    controlPaths: [{
      kind: "comet-hid",
      availability: "unknown",
      evidence: "observed",
      disabledBy: ["comet-unreachable"],
      restoredBy: "function comet-info",
      endpoint: "glkvm.local",
      observedAt: T0,
    }],
  }];
  writeFileSync(seedFile, JSON.stringify({ schema: "awai-device-ops/1", devices: secondSeed }));

  const w = await setup({ "comet-hid": "confirmed" });
  const histDir = path.dirname(w.journal.file);
  await deviceOpsCli(["seed", "--history", histDir, "--file", seedFile], { writer: w });
  assert.ok(w.journal.objects().get("Device")?.has("7735hs-609d34"));

  const beforeFirst = w.journal.objects().get("ControlPath")?.get(`${DEVICE}.comet-hid`)?.observedAt;
  const infoRes = await cometInfo(
    { writer: w, runner: pxeRunner([]), port: port([]), comet: fakeComet([]), now: () => at(5) },
    "7735hs-609d34",
    true,
    "7735hs-609d34",
  );
  assert.equal(infoRes.target, "7735hs-609d34");
  assert.equal(w.journal.objects().get("ControlPath")?.get("7735hs-609d34.comet-hid")?.availability, "confirmed");
  assert.equal(w.journal.objects().get("ControlPath")?.get("7735hs-609d34.comet-hid")?.observedAt, at(5));
  assert.equal(w.journal.objects().get("ControlPath")?.get(`${DEVICE}.comet-hid`)?.observedAt, beforeFirst);

  const f2 = factsOf(w, "7735hs-609d34");
  const wakeOk = validateAction("comet-wake", "w1", f2, at(6), "VALIDATE_ONLY", undefined, { procedure: "inspect-screen", cometTarget: "7735hs-609d34" });
  assert.equal(wakeOk.decision, "allow-validate-only");
  const keyOk = validateAction("comet-key", "k1", f2, at(6), "VALIDATE_ONLY", undefined, { procedure: "inspect-screen", keys: "Space", cometTarget: "7735hs-609d34" });
  assert.equal(keyOk.decision, "allow-validate-only");

  // Omitting cometTarget or passing a mismatched target fails closed.
  assert.ok(validateAction("comet-wake", "w2", f2, at(6), "VALIDATE_ONLY", undefined, { procedure: "inspect-screen" }).reasons.includes("comet-target-mismatch:7735hs-609d34"));
  assert.ok(validateAction("comet-key", "k2", f2, at(6), "VALIDATE_ONLY", undefined, { procedure: "inspect-screen", keys: "Space", cometTarget: "other-pc" }).reasons.includes("comet-target-mismatch:7735hs-609d34"));

  // Non-Comet actions refuse cometTarget.
  assert.ok(validateAction("readback-device", "r1", f2, at(6), "VALIDATE_ONLY", undefined, { cometTarget: "7735hs-609d34" }).reasons.includes("comet-target-not-allowed"));
  assert.ok(validateAction("adb-key", "a1", f2, at(6), "VALIDATE_ONLY", undefined, { procedure: "unlock-device", keys: "KEYCODE_ENTER", cometTarget: "7735hs-609d34" }).reasons.includes("comet-target-not-allowed"));

  // cometTarget is bound into the receipt digest.
  const f1 = factsOf(w, DEVICE);
  const rDefault = validateAction("comet-wake", "wd", f1, at(6), "VALIDATE_ONLY", undefined, { procedure: "inspect-screen" });
  const rExplicit = validateAction("comet-wake", "wd", f1, at(6), "VALIDATE_ONLY", undefined, { procedure: "inspect-screen", cometTarget: DEVICE });
  assert.equal(rDefault.decision, "allow-validate-only");
  assert.equal(rExplicit.decision, "allow-validate-only");
  assert.notEqual(rDefault.receipt, rExplicit.receipt);

  // CLI --comet-target wiring on validate & comet-info.
  const cliInfo = await deviceOpsCli(
    ["function", "comet-info", "--device", "7735hs-609d34", "--comet-target", "7735hs-609d34"],
    { writer: w, runner: pxeRunner([]), port: port([]), comet: fakeComet([]), now: () => at(7) },
  ) as { target: string };
  assert.equal(cliInfo.target, "7735hs-609d34");
  const cliVal = await deviceOpsCli(
    ["validate", "--action", "comet-wake", "--device", "7735hs-609d34", "--comet-target", "7735hs-609d34", "--procedure", "inspect-screen", "--issue", "AWAI-4315"],
    { writer: w, runner: pxeRunner([]), port: port([]), comet: fakeComet([]), now: () => at(8) },
  ) as { decision: string };
  assert.equal(cliVal.decision, "allow-validate-only");
});

test("Comet pxe-recovery-reboot procedure allows ShiftLeft and ControlLeft+AltLeft+Delete only", async () => {
  const w = await setup({ "comet-hid": "confirmed" });
  const f = factsOf(w, DEVICE);
  assert.equal(validateAction("comet-wake", "pr1", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "pxe-recovery-reboot", cometTarget: DEVICE }).decision, "allow-validate-only");
  assert.equal(validateAction("comet-key", "pr2", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "pxe-recovery-reboot", keys: "ControlLeft+AltLeft+Delete", cometTarget: DEVICE }).decision, "allow-validate-only");
  assert.ok(validateAction("comet-key", "pr3", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "pxe-recovery-reboot", keys: "Enter", cometTarget: DEVICE }).reasons.includes("key-not-allowed:Enter"));
  assert.ok(validateAction("comet-key", "pr4", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "pxe-recovery-reboot", keys: "Space", cometTarget: DEVICE }).reasons.includes("key-not-allowed:Space"));
  assert.ok(validateAction("comet-type", "pr5", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "pxe-recovery-reboot", text: "settings", cometTarget: DEVICE }).reasons.includes("text-not-allowed"));
  assert.equal(validateAction("comet-key", "pr6", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "pxe-recovery-reboot", keys: "ControlLeft+AltLeft+Delete" }).reasons.length, 0);
});

test("Comet bios-secure-boot-setup procedure allowlists BIOS keys and fixed shutdown commands only", async () => {
  const w = await setup({ "comet-hid": "confirmed" });
  const f = factsOf(w, DEVICE);
  assert.equal(validateAction("comet-wake", "bs1", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", cometTarget: DEVICE }).decision, "allow-validate-only");
  ["ShiftLeft+F10", "AltLeft+Tab", "AltLeft+Escape", "Delete", "ArrowRight", "F4", "F5", "F6", "Equal", "Minus", "Enter"].forEach((keys, i) => {
    assert.equal(validateAction("comet-key", `bsk-${i}`, f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", keys, cometTarget: DEVICE }).decision, "allow-validate-only");
  });
  ["shutdown /r /fw /t 0", "shutdown /r /t 0", "shutdown /r /t 6"].forEach((text, i) => {
    assert.equal(validateAction("comet-type", `bst-${i}`, f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", text, cometTarget: DEVICE }).decision, "allow-validate-only");
  });
  assert.ok(validateAction("comet-key", "bs-bad-k", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", keys: "KeyA", cometTarget: DEVICE }).reasons.includes("key-not-allowed:KeyA"));
  assert.ok(validateAction("comet-type", "bs-bad-t1", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", text: "cmd", cometTarget: DEVICE }).reasons.includes("text-not-allowed"));
  assert.ok(validateAction("comet-type", "bs-bad-t2", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", text: "settings", cometTarget: DEVICE }).reasons.includes("text-not-allowed"));
  assert.equal(validateAction("comet-click", "bsc-ok", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", clickTarget: "upper-left-console", cometTarget: DEVICE }).decision, "allow-validate-only");
  assert.ok(validateAction("comet-click", "bsc-bad-t", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", clickTarget: "center", cometTarget: DEVICE }).reasons.includes("click-target-not-allowed:center"));
  assert.ok(validateAction("comet-click", "bsc-bad-p", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "inspect-screen", clickTarget: "upper-left-console", cometTarget: DEVICE }).reasons.includes("click-target-not-allowed:upper-left-console"));
  assert.ok(validateAction("comet-click", "bsc-bad-dev", f, at(2), "VALIDATE_ONLY", undefined, { procedure: "bios-secure-boot-setup", clickTarget: "upper-left-console", cometTarget: "other-pc" }).reasons.includes(`comet-target-mismatch:${DEVICE}`));
});

test("comet-click dispatches allowlisted named target coordinates through CometBackend.click", async () => {
  const w = await setup({ "comet-hid": "confirmed" });
  const clicks: Array<[number, number]> = [];
  const fakeClickComet = {
    info: () => ({ reachable: true, hidOnline: true, keyboardOnline: true, atxEnabled: false, detail: "ok" }),
    snapshot: () => "a".repeat(64),
    key: () => { throw new Error("unexpected key"); },
    type: () => { throw new Error("unexpected type"); },
    click: (x: number, y: number) => { clicks.push([x, y]); },
  };
  const ctx = { writer: w, runner: pxeRunner([]), port: port([]), comet: fakeClickComet, sleep: () => {}, now: () => at(2) };
  const v = await validate(ctx, "comet-click", DEVICE, { runId: "click-1", params: { procedure: "bios-secure-boot-setup", clickTarget: "upper-left-console", cometTarget: DEVICE } });
  assert.equal(v.decision, "allow-validate-only");
  const r = await execute(ctx, v.runId, v.receipt, "owner-approval-test");
  assert.equal(r.state, "done");
  assert.deepEqual(clicks, [[0.25, 0.25]]);
});
