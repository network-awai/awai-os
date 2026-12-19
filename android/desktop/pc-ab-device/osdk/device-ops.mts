// device-ops.mts: the Actions and Functions of the awai-device-ops ontology (device-ops-ontology.mts).
//
// Owner directive 2026-12-19 (codex:device-ops-ontology, Orca item 1335, AWAI-4332 / AWAI-4296 follow-up):
//   "全ての操作を ontology sdk の action, function のみで、debug, command などを進めるようにして."
// The canonical rule is com-junkawasaki/west-manifest docs/process-cycle/ontology/device-operations-policy.mts
// (DEVICE_OPS_POLICY below names its version). What it means here:
//   - every device operation is one of DEVICE_ACTIONS, run VALIDATE_ONLY first and VALIDATE_AND_EXECUTE only with
//     the receipt digest the validate run returned; every read is one of the Functions; nothing here runs an ad-hoc
//     adb / ssh / KVM command line, and fleet-ops.mts refuses PXE operations without an admitted DeviceActionRun;
//   - an Action that removes the agent's last control path is refused unless another path is confirmed within
//     30 minutes or its plan holds the HumanStep that restores control;
//   - a human step is a HumanStep object with the exact instruction, a precondition, the completion signal the
//     agent watches for and its do-not-until ordering; `human-next` tells the owner one step at a time, and only
//     once the previous step's signal has arrived.
//
// Observed 2026-12-19 (facts, not blame): Ethernet on the 7735HS user build stopped Wireless debugging and left no
// control path; Comet Q had atx.enabled=false and its HID needs an interactive grant; the PXE /data move cable
// was pulled after the TFTP load but before the fleet server reported done, so the move had to be redone.
//
//   node device-ops.mts validate --action NAME --device ID [--issue KEY]          VALIDATE_ONLY, prints the receipt
//   node device-ops.mts execute  --action NAME --device ID --receipt DIGEST --approval REF [--gate PATH] [--issue KEY]
//   node device-ops.mts human-next --run RUN_ID                                    the next HumanStep, or what it waits for
//   node device-ops.mts function NAME --device ID                                  device-state | control-paths-available
//                                                                                  | fleet-server-events | ship-os-assess --in P
//   node device-ops.mts seed                                                       registers the device facts of device-ops.json
// History: --history DIR or AWAI_FLEET_HISTORY (the fleet-ops journal; device objects mirror to awai-device-ops).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  DEVICE_OPS_ONTOLOGY, EVENTS_PROGRAM, FleetError, Journal, LIVE, act, gateCli, main as fleetMain, osdkMirror,
  runOperation, sshRunner, type Gate, type HostRunner, type Writer,
} from "./fleet-ops.mts";
import { rank, type ShipProfile } from "./ship-os.mts";
import { COMET_PROCEDURES, COMET_Q, keyAllowed, launcherBackend, textAllowed, type CometBackend } from "./comet.mts";

export { DEVICE_OPS_ONTOLOGY };

/** The canonical policy this executor implements. */
export const DEVICE_OPS_POLICY = {
  scope: "codex:device-ops-ontology",
  version: "2026-12-19.1",
  source: "com-junkawasaki/west-manifest docs/process-cycle/ontology/device-operations-policy.mts",
} as const;
export const MAX_FACT_AGE_MS = 30 * 60_000;

export const CONTROL_PATH_KINDS = ["wifi-adb", "wired-adb", "comet-hid", "comet-atx", "pxe"] as const;
export type ControlPathKind = (typeof CONTROL_PATH_KINDS)[number];
export const HUMAN_STEP_SIGNALS = ["dhcp-lease", "fleet-server-event", "adb-mdns", "adb-device", "pxe-tftp", "comet-frame"] as const;
export type HumanStepSignal = (typeof HUMAN_STEP_SIGNALS)[number];
export const DEVICE_ACTION_NAMES = [
  "arm-pxe-relocate", "disarm-pxe", "reboot-device", "relocate-userdata", "readback-device", "trigger-ota-check", "adb-connect",
  "comet-wake", "comet-key", "comet-type", "adb-key", "adb-type", "unlock-device", "enable-wireless-debugging",
  "updater-install",
] as const;
export type DeviceActionName = (typeof DEVICE_ACTION_NAMES)[number];
export const DEVICE_FUNCTION_NAMES = [
  "device-state", "control-paths-available", "fleet-server-events", "ship-os-assess", "comet-info", "comet-snapshot", "user-state", "window-state", "adb-mdns",
  "updater-jobs", "boot-reports",
] as const;

/**
 * Owner-approved test credentials, referenced by id. Records, receipts and logs carry the reference only; the value is
 * read here at the moment comet-type sends it. 7735hs-609cbf.test-pin: the lock-screen test PIN of this unit
 * (owner approval 2026-12-19; a test unit credential, not a production secret).
 */
export const TEST_CREDENTIALS: Record<string, { deviceId: string; kind: "test-pin"; procedures: string[]; approvedBy: string; approvedOn: string }> = {
  "7735hs-609cbf.test-pin": { deviceId: "7735hs-609cbf", kind: "test-pin", procedures: ["unlock-device", "enable-wireless-debugging"], approvedBy: "owner", approvedOn: "2026-12-19" },
};
const TEST_CREDENTIAL_VALUES: Record<string, string> = { "7735hs-609cbf.test-pin": "0000" };
/** The fleet server's event step that ends the relocate installer run (the cable may come out only after it). */
export const RELOCATE_DONE_STEP = "done";

const sha256 = (v: unknown) => createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
const RE = { id: /^[a-z0-9][a-z0-9._-]{0,79}$/, sha256: /^[0-9a-f]{64}$/, endpoint: /^(\d{1,3}\.){3}\d{1,3}:\d{1,5}$/, text: /^[^\n\r]{1,500}$/ };

// ----------------------------------------------------------------------------------------------- facts and types

export type ControlPathFact = { kind: ControlPathKind; availability: "confirmed" | "unavailable" | "unknown"; observedAt: string; endpoint?: string };
export type HumanStep = {
  stepId: string; instruction: string; precondition: string;
  completionSignal: { kind: HumanStepSignal; match: string };
  doNotUntil?: { doNot: string; until: HumanStepSignal };
  after: string[]; restoresControl?: ControlPathKind;
};
/** What the Functions read before an Action is validated. */
export type DeviceFacts = {
  deviceId: string; unitId: string; wiredMac: string; buildType: string; serialSha256: string;
  updateEngineStatus: string; otaWindowOpen: boolean | "unknown"; readbackAt: string;
  /** user 0 state last read back; the Updater keeps its schedule in credential-encrypted storage. */
  userState: string;
  controlPaths: ControlPathFact[];
};
/** Parameters of a Comet action: the procedure it belongs to, and keys, a text or a credential reference. */
export type ActionParams = { procedure?: string; keys?: string; text?: string; credentialRef?: string; parentRunId?: string; via?: "adb" | "comet"; expectBytes?: number };

type Spec = {
  effect: "state-changing" | "read-only";
  /** The action needs one of these paths confirmed. */
  needs: ControlPathKind[];
  /** Paths the action (or the human steps it asks for) disables. */
  removes: ControlPathKind[];
  updateEngine: "idle" | "idle-or-need-reboot" | "any";
  otaWindow: "open" | "any";
  fleetKind?: "arm-pxe-relocate" | "disarm-pxe";
  plan?: (f: DeviceFacts, runId: string) => HumanStep[];
  /** Comet Q HID action: no adb readback needed; target, procedure and allowlist checked instead. */
  comet?: "wake" | "key" | "type" | "procedure";
  /** adb input action: allowlisted keycodes or a credential reference under a named procedure. */
  adb?: "key" | "type";
};

/**
 * The relocate flow (AWAI-4332): the cable stays in from the restart until the fleet server reports done.
 * The 2026-12-19 failure was a cable pulled after the TFTP load; the TFTP load is not a completion signal.
 */
export function relocatePlan(f: DeviceFacts, runId: string): HumanStep[] {
  return [
    {
      stepId: `${runId}.cable-in`,
      instruction: "Plug the LAN cable into the 7735HS Ethernet port. Do not restart the PC yet.",
      precondition: "The agent armed the unit's PXE line for relocate (this run is executing).",
      completionSignal: { kind: "dhcp-lease", match: f.wiredMac },
      doNotUntil: { doNot: "restart the PC", until: "dhcp-lease" },
      after: [],
    },
    {
      stepId: `${runId}.restart`,
      instruction: "Restart the 7735HS. Keep the LAN cable plugged in until the agent tells you the next step (about 3 minutes).",
      precondition: "The fleet server holds a DHCP lease for the unit's wired MAC.",
      completionSignal: { kind: "fleet-server-event", match: RELOCATE_DONE_STEP },
      doNotUntil: { doNot: "unplug the LAN cable", until: "fleet-server-event" },
      after: [`${runId}.cable-in`],
    },
    {
      stepId: `${runId}.cable-out`,
      instruction: "Unplug the LAN cable. When Awai OS is up, open Settings > System > Developer options > Wireless debugging and turn it on.",
      precondition: `The fleet server reported '${RELOCATE_DONE_STEP}' for the unit.`,
      completionSignal: { kind: "adb-mdns", match: f.deviceId },
      after: [`${runId}.restart`],
      restoresControl: "wifi-adb",
    },
  ];
}

/** After a reboot without another path, Wireless debugging is turned on again by hand (hypothesis: it may stay on). */
export function wirelessDebuggingPlan(f: DeviceFacts, runId: string): HumanStep[] {
  return [{
    stepId: `${runId}.wireless-debugging-on`,
    instruction: "When Awai OS is up, open Settings > System > Developer options > Wireless debugging and turn it on. Leave the LAN cable unplugged.",
    precondition: "The PC finished booting to the home screen.",
    completionSignal: { kind: "adb-mdns", match: f.deviceId },
    after: [],
    restoresControl: "wifi-adb",
  }];
}

export const DEVICE_ACTIONS: Record<DeviceActionName, Spec> = {
  "arm-pxe-relocate": { effect: "state-changing", needs: ["pxe"], removes: [], updateEngine: "idle", otaWindow: "any", fleetKind: "arm-pxe-relocate" },
  "disarm-pxe": { effect: "state-changing", needs: ["pxe"], removes: [], updateEngine: "any", otaWindow: "any", fleetKind: "disarm-pxe" },
  "relocate-userdata": { effect: "state-changing", needs: ["pxe"], removes: ["wifi-adb"], updateEngine: "idle", otaWindow: "any", fleetKind: "arm-pxe-relocate", plan: relocatePlan },
  "reboot-device": { effect: "state-changing", needs: ["wifi-adb", "wired-adb", "comet-atx"], removes: ["wifi-adb"], updateEngine: "idle-or-need-reboot", otaWindow: "any", plan: wirelessDebuggingPlan },
  "trigger-ota-check": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "idle", otaWindow: "open" },
  "readback-device": { effect: "read-only", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "any", otaWindow: "any" },
  "adb-connect": { effect: "read-only", needs: [], removes: [], updateEngine: "any", otaWindow: "any" },
  "comet-wake": { effect: "state-changing", needs: ["comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "wake" },
  "comet-key": { effect: "state-changing", needs: ["comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "key" },
  "comet-type": { effect: "state-changing", needs: ["comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "type" },
  "adb-key": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "any", otaWindow: "any", adb: "key" },
  "adb-type": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "any", otaWindow: "any", adb: "type" },
  "unlock-device": { effect: "state-changing", needs: ["wifi-adb", "wired-adb", "comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "procedure" },
  "enable-wireless-debugging": { effect: "state-changing", needs: ["comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "procedure" },
  // The Updater's own screen: check, Download/Install on the single offer, OK, then its Reboot button (AWAI-4332).
  "updater-install": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: ["wifi-adb"], updateEngine: "idle", otaWindow: "open", plan: wirelessDebuggingPlan },
};

// ------------------------------------------------------------------------------------------------ Functions

const fresh = (at: string, now: string) => {
  const a = Date.parse(at), n = Date.parse(now);
  return Number.isFinite(a) && Number.isFinite(n) && a <= n && n - a <= MAX_FACT_AGE_MS;
};

/** Function control-paths-available: the paths a Function confirmed within 30 minutes. */
export function controlPathsAvailable(paths: ControlPathFact[], now: string): { available: ControlPathKind[]; stale: ControlPathKind[]; unavailable: ControlPathKind[] } {
  const available: ControlPathKind[] = [], stale: ControlPathKind[] = [], unavailable: ControlPathKind[] = [];
  for (const p of paths) {
    if (p.availability !== "confirmed") unavailable.push(p.kind);
    else if (fresh(p.observedAt, now)) available.push(p.kind);
    else stale.push(p.kind);
  }
  return { available, stale, unavailable };
}

/** Function device-state: the device, its control paths, its open runs and human steps, from the journal. */
export function deviceState(writer: Writer, deviceId: string) {
  const o = writer.journal.objects();
  const device = o.get("Device")?.get(deviceId);
  if (!device) throw new FleetError("NOT_FOUND", `Device ${deviceId}`);
  const rows = (t: string) => [...(o.get(t)?.values() ?? [])].filter((r) => r.deviceId === deviceId);
  return { device, controlPaths: rows("ControlPath"), runs: rows("DeviceActionRun"), humanSteps: rows("HumanStep") };
}

/** Function fleet-server-events: the fleet server's events for the unit (EVENTS_PROGRAM, read only). */
export function fleetServerEvents(runner: HostRunner, unitId: string, operationId = "device-ops-read") {
  const r = runner(EVENTS_PROGRAM, { live: LIVE, unit: unitId, operationId }, 60_000);
  if (!r.ok) throw new FleetError("HOST_REFUSED", String(r.error ?? "events"));
  return (r.events ?? []) as Array<{ step: string; sender: string; time: string }>;
}

/** Function ship-os-assess: ship-os.mts ranking of a ship profile. */
export function shipOsAssess(profile: ShipProfile) {
  return rank(profile);
}

/** The facts the Functions build from the journal (Device + ControlPath rows). */
export function factsOf(writer: Writer, deviceId: string): DeviceFacts {
  const s = deviceState(writer, deviceId);
  const d = s.device;
  let otaWindowOpen: boolean | "unknown" = "unknown";
  try { const w = JSON.parse(String(d.otaWindow ?? "")); if (typeof w.open === "boolean") otaWindowOpen = w.open; } catch { /* unknown */ }
  return {
    deviceId, unitId: String(d.unitId ?? ""), wiredMac: String(d.wiredMac ?? ""), buildType: String(d.buildType ?? ""), serialSha256: String(d.serialSha256 ?? ""),
    updateEngineStatus: String(d.updateEngineStatus ?? "unknown"), otaWindowOpen, readbackAt: String(d.readbackAt ?? ""),
    userState: String(d.userState ?? "unknown"),
    controlPaths: s.controlPaths.map((p) => ({ kind: p.kind as ControlPathKind, availability: p.availability as ControlPathFact["availability"], observedAt: String(p.observedAt ?? ""), endpoint: p.endpoint ? String(p.endpoint) : undefined })),
  };
}

// --------------------------------------------------------------------------------------------- validation

export type Validation = {
  decision: "allow-validate-only" | "allow-execute" | "fail-closed-block";
  reasons: string[]; receipt: string; remainingControlPaths: ControlPathKind[]; humanSteps: HumanStep[];
  requiresOwner: false; policyVersion: string;
};

function humanStepProblems(steps: HumanStep[]): string[] {
  const out: string[] = [];
  const ids = new Set(steps.map((s) => s.stepId));
  for (const s of steps) {
    if (!RE.id.test(s.stepId)) out.push(`human-step-id:${s.stepId}`);
    if (!s.instruction.trim()) out.push(`human-step-no-instruction:${s.stepId}`);
    if (!s.precondition.trim()) out.push(`human-step-no-precondition:${s.stepId}`);
    if (!(HUMAN_STEP_SIGNALS as readonly string[]).includes(s.completionSignal.kind) || !s.completionSignal.match.trim()) out.push(`human-step-no-completion-signal:${s.stepId}`);
    for (const a of s.after) if (!ids.has(a)) out.push(`human-step-unknown-after:${s.stepId}->${a}`);
  }
  return out;
}

/**
 * The receipt binds the action, device, run, the facts it was validated on and the human plan. Execute must
 * present the same digest; a changed fact or plan needs a new VALIDATE_ONLY run.
 */
export function receiptDigest(action: DeviceActionName, runId: string, f: DeviceFacts, steps: HumanStep[], params: ActionParams = {}): string {
  return sha256({ policy: DEVICE_OPS_POLICY, action, runId, facts: f, steps, params });
}

/** Comet checks: the device is the one Comet Q is wired to, and every key / text / credential is in the procedure. */
function cometProblems(action: string, spec: Spec, f: DeviceFacts, p: ActionParams): string[] {
  const out: string[] = [];
  if (f.deviceId !== COMET_Q.targetDeviceId) out.push(`comet-target-mismatch:${f.deviceId}`);
  const procedure = spec.comet === "procedure" ? action : p.procedure ?? "";
  if (!COMET_PROCEDURES[procedure]) out.push(`unknown-procedure:${procedure}`);
  if (spec.comet === "key") {
    const keys = (p.keys ?? "").split(",").filter(Boolean);
    if (!keys.length) out.push("no-keys");
    for (const k of keys) if (!keyAllowed(procedure, k)) out.push(`key-not-allowed:${k}`);
  }
  if (spec.comet === "type") {
    if (p.credentialRef !== undefined) {
      const c = TEST_CREDENTIALS[p.credentialRef];
      if (!c || c.deviceId !== f.deviceId || !c.procedures.includes(procedure)) out.push(`credential-not-allowed:${p.credentialRef}`);
      if (p.text !== undefined) out.push("text-and-credential");
    } else if (!textAllowed(procedure, p.text ?? "")) out.push("text-not-allowed");
  }
  return out;
}

function adbProblems(spec: Spec, f: DeviceFacts, p: ActionParams): string[] {
  const out: string[] = [];
  const procedure = p.procedure ?? "";
  const allowed = ADB_PROCEDURES[procedure];
  if (!allowed) out.push(`unknown-procedure:${procedure}`);
  if (p.text !== undefined) out.push("free-text-not-allowed");
  if (spec.adb === "key") {
    const keys = (p.keys ?? "").split(",").filter(Boolean);
    if (!keys.length) out.push("no-keys");
    for (const k of keys) if (!allowed?.keys.includes(k as AdbKey)) out.push(`key-not-allowed:${k}`);
    if (p.credentialRef !== undefined) out.push("credential-on-key-action");
  } else {
    const c = p.credentialRef === undefined ? undefined : TEST_CREDENTIALS[p.credentialRef];
    if (!c || c.deviceId !== f.deviceId || !c.procedures.includes(procedure)) out.push(`credential-not-allowed:${p.credentialRef ?? ""}`);
    if (p.keys !== undefined) out.push("keys-on-type-action");
  }
  return out;
}

/** VALIDATE_ONLY / VALIDATE_AND_EXECUTE checks of one device Action (device-operations-policy.mts rules 1-3 + device preconditions). */
export function validateAction(action: string, runId: string, f: DeviceFacts, now: string, mode: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE", receipt?: string, params: ActionParams = {}): Validation {
  const reasons: string[] = [];
  const spec = DEVICE_ACTIONS[action as DeviceActionName];
  if (!spec) {
    return { decision: "fail-closed-block", reasons: [`unknown-action:${action}`], receipt: "", remainingControlPaths: [], humanSteps: [], requiresOwner: false, policyVersion: DEVICE_OPS_POLICY.version };
  }
  if (!RE.id.test(runId)) reasons.push("run-id");
  const paths = controlPathsAvailable(f.controlPaths, now);
  // Only the paths this action needs count: adb-connect, which refreshes a stale wifi-adb path, needs none (2026-12-19).
  for (const k of paths.stale) if (spec.needs.includes(k)) reasons.push(`stale-control-path:${k}`);
  if (spec.needs.length && !spec.needs.some((k) => paths.available.includes(k))) reasons.push(`no-control-path:${spec.needs.join("|")}`);
  if (spec.effect === "state-changing" && !spec.comet && !spec.adb && !fresh(f.readbackAt, now)) reasons.push("stale-or-missing-readback");
  if (spec.comet) reasons.push(...cometProblems(action, spec, f, params));
  if (spec.adb) reasons.push(...adbProblems(spec, f, params));
  if (action === "updater-install" && !(Number.isSafeInteger(params.expectBytes) && Number(params.expectBytes) > 0)) reasons.push("expect-bytes-required");
  if (params.expectBytes !== undefined && action !== "updater-install") reasons.push("expect-bytes-not-allowed");
  if (params.via !== undefined && !(action === "unlock-device" && (params.via === "adb" || params.via === "comet"))) reasons.push(`via-not-allowed:${params.via}`);
  if (spec.updateEngine === "idle" && f.updateEngineStatus !== "UPDATE_STATUS_IDLE") reasons.push(`update-engine-not-idle:${f.updateEngineStatus}`);
  if (spec.updateEngine === "idle-or-need-reboot" && !["UPDATE_STATUS_IDLE", "UPDATE_STATUS_UPDATED_NEED_REBOOT"].includes(f.updateEngineStatus)) {
    reasons.push(`update-engine-busy:${f.updateEngineStatus}`);
  }
  if (spec.otaWindow === "open" && f.otaWindowOpen !== true) reasons.push(`ota-window-not-open:${f.otaWindowOpen}`);
  // The Updater's WorkManager schedule lives in credential-encrypted storage: before the first unlock it has no job to run.
  if ((action === "trigger-ota-check" || action === "updater-install") && f.userState !== "RUNNING_UNLOCKED") reasons.push(`user-not-unlocked:${f.userState}`);
  if (spec.fleetKind && !RE.id.test(f.unitId)) reasons.push("no-fleet-unit");

  const remaining = paths.available.filter((k) => !spec.removes.includes(k));
  // A plan is needed only when no agent path survives; a confirmed wired adb or ATX path means no human step.
  const agentPathRemains = remaining.some((k) => k !== "pxe");
  const steps = spec.plan && !agentPathRemains ? spec.plan(f, runId) : [];
  reasons.push(...humanStepProblems(steps));
  if (spec.effect === "state-changing" && !agentPathRemains && !steps.some((s) => s.restoresControl)) reasons.push("control-path-loss-without-restore-step");

  const digest = receiptDigest(action as DeviceActionName, runId, f, steps, params);
  if (mode === "VALIDATE_AND_EXECUTE" && receipt !== digest) reasons.push("validate-receipt-missing-or-stale");
  const decision = reasons.length ? "fail-closed-block" : mode === "VALIDATE_ONLY" ? "allow-validate-only" : "allow-execute";
  return { decision, reasons, receipt: digest, remainingControlPaths: remaining, humanSteps: steps, requiresOwner: false, policyVersion: DEVICE_OPS_POLICY.version };
}

// --------------------------------------------------------------------------------------------- boot reports

/** The feed Worker's BOOT_REPORTS KV namespace (deploy/ota-feed/wrangler.jsonc) and its Cloudflare account. */
export const BOOT_REPORTS_KV = { namespaceId: "f608dfb6787841f1a47dbe7c323db59b", account: "4da88288dc30d9ee257f319d3c33ecf0" } as const;
export type KvReader = { list(prefix: string): string[]; get(key: string): string | undefined };

/** wrangler kv key list / get on BOOT_REPORTS only, remote, fixed argument lists (no shell). */
export function wranglerKv(bin = process.env.AWAI_WRANGLER || "wrangler"): KvReader {
  const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: BOOT_REPORTS_KV.account };
  const run = (args: string[]) => execFileSync(bin, ["kv", "key", ...args, "--namespace-id", BOOT_REPORTS_KV.namespaceId, "--remote"],
    { env, encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  return {
    list(prefix) {
      const out = run(["list", "--prefix", prefix]);
      const rows = JSON.parse(out.slice(out.indexOf("["))) as { name: string }[];
      return rows.map((r) => r.name);
    },
    get(key) {
      try { return run(["get", key]); } catch { return undefined; }
    },
  };
}

/**
 * Function boot-reports (AWAI-4332): the newest reports the unit sent to POST /v1/report, read only. A report is an
 * unauthenticated claim of the unit (build, slot, verified boot state, /data size, boot count, unlocked), not proof.
 */
export function bootReports(kv: KvReader, unitId: string, limit = 5) {
  if (!RE.id.test(unitId)) throw new FleetError("INVALID_ARGUMENT", "unit");
  const prefix = `boot/${unitId}/`;
  const keys = kv.list(prefix).filter((k) => k.startsWith(prefix)).sort();
  const reports = keys.slice(-limit).map((key) => {
    const text = kv.get(key);
    try { return { key, ...(JSON.parse(String(text)) as Record<string, unknown>) }; } catch { return { key, error: "unreadable" }; }
  });
  return { unit: unitId, total: keys.length, reports, latest: reports.at(-1) ?? null };
}

// --------------------------------------------------------------------------------------------- device port

/**
 * The device-side calls an Action may make. Each method is one fixed command with validated arguments; nothing
 * outside these methods talks to a device. Tests pass a fake.
 */
export type DevicePort = {
  adbConnect(endpoint: string): { ok: boolean; detail: string };
  reboot(endpoint: string): { ok: boolean; detail: string };
  /** getprop readback; serial is returned only as sha256. */
  readback(endpoint: string): Readback;
  /** Force-runs the Updater's own periodic check job once (hand-started); never another job. */
  triggerOtaCheck(endpoint: string): { ok: boolean; detail: string; jobId?: number; workSpecId?: string };
  /** adb mDNS service names currently seen (read only). */
  mdnsServices(): string[];
  /** The Updater's WorkManager rows and the job ids JobScheduler holds for the Updater, read only. */
  updaterJobs(endpoint: string): UpdaterJobs;
  /** updater-install: wake and open the Updater, dump its screen (uiautomator), tap a node centre, wait. */
  updaterOpen(endpoint: string): { ok: boolean; detail: string };
  uiNodes(endpoint: string): UiNode[];
  tap(endpoint: string, x: number, y: number): void;
  /** Closes the Updater's overflow menu (KEYCODE_BACK only). */
  back(endpoint: string): void;
  sleep(ms: number): void;
  /** `dumpsys user` state of user 0 (RUNNING_LOCKED, RUNNING_UNLOCKED, ...), read only. */
  userState(endpoint: string): { ok: boolean; state: string; detail: string };
  /** `dumpsys window` keyguard and screen state, read only. */
  windowState(endpoint: string): WindowState;
  /** `input keyevent` with one allowlisted keycode (ADB_INPUT_KEYS). */
  inputKey(endpoint: string, keycode: AdbKey): { ok: boolean; detail: string };
  /** `input text` with a digits-only value (used only for a TestCredential value; never logged). */
  inputText(endpoint: string, value: string): { ok: boolean; detail: string };
};


export type Readback = {
  ok: boolean; build?: string; buildType?: string; abi?: string; slot?: string; serialSha256?: string;
  updateEngineStatus?: string; updateEngineSource?: string; verifiedBootState?: string; userState?: string;
  userdataBlock?: string; dataSizeKib?: string; otaWindowOpen?: boolean; detail: string;
};

/** The Updater package and the WorkManager worker whose periodic run is the unattended maintenance check. */
export const UPDATER_PACKAGE = "org.lineageos.updater";
export const UPDATER_CHECK_WORKER = "org.lineageos.updater.updatescheck.UpdatesCheckWorker";
/** The one-time follow-up work of the same worker (updater-pc-maintenance.patch); never the one to force. */
export const UPDATER_FOLLOW_UP_WORK = "maintenance_follow_up";
/**
 * No hand-started check within 1 hour of the scheduled daily check (about 00:20 UTC on the 7735HS pilot, coordinator
 * rule 2026-12-19, item 1329): the window is closed from 23:20 to 01:20 UTC.
 */
export const OTA_BLACKOUT_UTC = { fromMinute: 23 * 60 + 20, toMinute: 1 * 60 + 20 } as const;

export function otaWindowOpenAt(iso: string): boolean {
  const d = new Date(iso);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  const { fromMinute, toMinute } = OTA_BLACKOUT_UTC;
  return !(m >= fromMinute || m < toMinute);
}

/** `df -k /data`: the total of the last row, KiB. */
export function parseDfKib(text: string): string | undefined {
  const rows = text.trim().split("\n").filter((l) => l.trim());
  const f = rows.at(-1)?.trim().split(/\s+/) ?? [];
  return f.length >= 4 && /^\d+$/.test(f[1]) ? f[1] : undefined;
}

/** `dumpsys user`: the state of user 0 ("State: RUNNING_UNLOCKED"). */
export function parseUserState(text: string): string {
  return /State:\s+(RUNNING_[A-Z_]+|BOOTING|SHUTDOWN|STOPPING)/.exec(text)?.[1] ?? "unknown";
}

/** `dumpsys notification`: how many posted notifications belong to the Updater (count only; no content kept). */
export function countUpdaterNotifications(text: string): number {
  // The "new updates" notice (channel new_updates_notification_channel) says nothing about update_engine; a record is
  // listed more than once in the dump, so count distinct records.
  const ids = new Set<string>();
  for (const l of text.split("\n")) {
    const m = /NotificationRecord\((0x[0-9a-f]+): pkg=([^ ]+) /.exec(l);
    if (m && m[2] === UPDATER_PACKAGE && !l.includes("channel=new_updates_notification_channel")) ids.add(m[1]);
  }
  return ids.size;
}

/**
 * update_engine has no shell-readable status on a user build (no binder dump, no client). The Awai updater may
 * publish sys.awai.update_engine.status; until it does, the status is derived from what the shell can read and the
 * source says so: idle only when the Updater runs no service (UpdaterService drives update_engine) and has no
 * notification posted (download, install, "restart to finish" all post one). Anything else stays unknown.
 */
/**
 * `dumpsys activity services org.lineageos.updater`: UpdaterService drives update_engine only as a foreground service;
 * the Updater screen also starts it, not in the foreground (2026-12-19 on 138), which says nothing about update_engine.
 */
export function updaterServiceForeground(dump: string): boolean {
  return /ServiceRecord\{[^}]*UpdaterService/.test(dump) && /isForeground=true/.test(dump);
}

export function deriveUpdateEngine(r: { published: string; updaterServiceRunning: boolean; updaterNotifications: number }): { status: string; source: string } {
  if (r.published) return { status: r.published, source: "property" };
  if (r.updaterServiceRunning) return { status: "unknown", source: "indirect:updater-service-foreground" };
  if (r.updaterNotifications > 0) return { status: "unknown", source: `indirect:updater-notifications=${r.updaterNotifications}` };
  return { status: "UPDATE_STATUS_IDLE", source: "indirect:no-updater-service,no-updater-notification" };
}

export type WorkRow = { id: string; className: string; jobId: string; state: string; uniqueName: string };

/** WorkManager diagnostics (logcat tag WM-DiagnosticsWrkr): the tab-separated work rows after the header. */
export function parseWorkDiagnostics(text: string): WorkRow[] {
  const rows: WorkRow[] = [];
  for (const line of text.split("\n")) {
    const body = line.includes("WM-DiagnosticsWrkr") ? line.slice(line.indexOf("WM-DiagnosticsWrkr")).replace(/^WM-DiagnosticsWrkr[^:]*:\s?/, "") : line;
    const f = body.split("\t").map((x) => x.trim());
    if (f.length < 4 || !/^[0-9a-f-]{36}$/.test(f[0])) continue;
    rows.push({ id: f[0], className: f[1] ?? "", jobId: f[2] ?? "", state: f[3] ?? "", uniqueName: f[4] ?? "" });
  }
  return rows;
}

/** The single enqueued periodic UpdatesCheckWorker job; anything else (none, several, no job id) is refused. */
export function pickUpdaterCheckJob(rows: WorkRow[], scheduled?: number[]): { ok: true; jobId: number; workSpecId: string } | { ok: false; detail: string } {
  const byId = new Map<string, WorkRow>();
  for (const r of rows) byId.set(r.id, r);
  const hits = [...byId.values()].filter((r) => r.className === UPDATER_CHECK_WORKER && r.state === "ENQUEUED" && r.uniqueName !== UPDATER_FOLLOW_UP_WORK && /^\d+$/.test(r.jobId));
  if (hits.length !== 1) return { ok: false, detail: `expected one enqueued periodic ${UPDATER_CHECK_WORKER} job, found ${hits.length}` };
  // WorkManager keeps the job id in its own database; JobScheduler may not hold it (2026-12-19: job 19 on 138 was not
  // scheduled). Forcing an id JobScheduler does not hold fails, so the id must be among the scheduled ones.
  if (scheduled && !scheduled.includes(Number(hits[0].jobId))) {
    return { ok: false, detail: `${UPDATER_CHECK_WORKER} job ${hits[0].jobId} is not scheduled in JobScheduler (scheduled updater jobs: ${scheduled.join(",") || "none"})` };
  }
  return { ok: true, jobId: Number(hits[0].jobId), workSpecId: hits[0].id };
}

/** WM-WorkerWrapper log since `since` (epoch s): did WorkManager delay the Updater check instead of running it? */
export function workDelayed(log: string, since: number): boolean {
  return log.split("\n").some((l) => Number(/^\s*(\d+)\./.exec(l)?.[1] ?? 0) >= since && l.includes(`Delaying execution for ${UPDATER_CHECK_WORKER}`));
}

export type UpdaterJobs = { ok: boolean; rows: WorkRow[]; scheduledJobIds: number[]; scheduledJobs?: Array<{ id: number; namespace?: string }>; earliest?: Record<string, string>; detail: string };

/** `dumpsys jobscheduler <pkg>`: each Updater job's "Run time: earliest=..." (relative to the dump time). */
export function parseJobEarliest(text: string, pkg = UPDATER_PACKAGE): Record<string, string> {
  const out: Record<string, string> = {};
  let cur: string | undefined;
  for (const line of text.split("\n")) {
    const j = /^\s*JOB (?:#|[A-Za-z0-9_.-]+:)u\d+a\d+\/(\d+):/.exec(line);
    if (j) { cur = line.includes(`${pkg}/`) ? j[1] : undefined; continue; }
    const r = /^\s*Run time: earliest=(\S+)/.exec(line);
    if (r && cur && !(cur in out)) out[cur] = r[1].replace(/,$/, "");
  }
  return out;
}

/**
 * `dumpsys jobscheduler`: the jobs JobScheduler holds for the Updater package, with their namespace. WorkManager 2.10+
 * schedules in the namespace androidx.work.systemjobscheduler ("JOB androidx.work.systemjobscheduler:u0a105/19: ..."),
 * and `cmd jobscheduler run` finds such a job only with `-n <namespace>` (observed on 138, 2026-12-19).
 */
export function parseSchedulerJobs(text: string, pkg = UPDATER_PACKAGE): Array<{ id: number; namespace?: string }> {
  const jobs = new Map<string, { id: number; namespace?: string }>();
  const esc = pkg.replace(/\./g, "\\.");
  const re = new RegExp(`(?:JOB |JobStatus\\{\\S+ )(?:#|([A-Za-z0-9_.-]+):)u\\d+a\\d+/(\\d+):? +(?:\\S+ +)?\\S*?${esc}/`, "g");
  for (const m of text.matchAll(re)) {
    const job = { id: Number(m[2]), ...(m[1] ? { namespace: m[1] } : {}) };
    jobs.set(`${job.namespace ?? ""}/${job.id}`, job);
  }
  return [...jobs.values()].sort((a, b) => a.id - b.id);
}

export function parseSchedulerJobIds(text: string, pkg = UPDATER_PACKAGE): number[] {
  return [...new Set(parseSchedulerJobs(text, pkg).map((j) => j.id))].sort((a, b) => a - b);
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export type UiNode = { text: string; desc: string; x: number; y: number };

/** uiautomator XML: the nodes with a text or description and their centre. Screen text stays in memory. */
export function parseUiNodes(xml: string): UiNode[] {
  const out: UiNode[] = [];
  const unescape = (v: string) => v.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");
  for (const tag of xml.match(/<node [^>]*>/g) ?? []) {
    const attr = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], unescape(m[2])]));
    const b = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(attr.bounds ?? "");
    if (!b || (!attr.text && !attr["content-desc"])) continue;
    out.push({ text: attr.text ?? "", desc: attr["content-desc"] ?? "", x: (Number(b[1]) + Number(b[3])) >> 1, y: (Number(b[2]) + Number(b[4])) >> 1 });
  }
  return out;
}

/** The Updater's own strings (values and values-ja of packages/apps/Updater; android ok is "OK" in both). */
export const UPDATER_UI = {
  check: ["Check for updates", "アップデートを確認"],
  act: ["Download", "Install", "Resume", "ダウンロード", "インストール", "再開"],
  ok: ["OK"],
  reboot: ["Reboot", "再起動"],
  pending: ["Update pending reboot", "保留中の再起動を更新"],
  seeMore: /^See \d+ more$/,
  summary: /^LineageOS \d+(\.\d+)?( • .*)?$/,
  size: /^(?:Update size|アップデートのサイズ)[:：]\s*([\d.,]+)\s*(B|kB|KB|MB|GB)$/,
  more: ["More options", "その他のオプション"],
  remote: /^(?:View on .+ Downloads|.+ ダウンロードで表示)$/,
  local: ["Delete", "削除", "Export update", "アップデートのエクスポート"],
  error: ["Install error", "インストールエラー", "The update check failed. Try again later.", "アップデートの確認に失敗しました。後でもう一度お試しください。"],
} as const;

export type UiDecision = { kind: "tap"; node: UiNode; why: string } | { kind: "wait"; why: string } | { kind: "fail"; why: string };

/**
 * One step of updater-install from the current screen. Never taps Cancel, Pause or Delete; taps an action button only
 * when exactly one is on screen (the single offer); taps Reboot only once the Updater says the update is pending reboot.
 */
export function updaterUiStep(nodes: UiNode[], s: { checked: boolean; reboot: boolean }): UiDecision {
  const has = (list: readonly string[]) => nodes.filter((n) => list.includes(n.text) || list.includes(n.desc));
  // A row shows its state after its version: "LineageOS 24.0 • 保留中の再起動を更新" (observed 2026-12-19).
  const status = (list: readonly string[]) => nodes.filter((n) => list.includes(n.text) || list.some((t) => n.text.endsWith(` • ${t}`)));
  const err = status(UPDATER_UI.error);
  if (err.length) return { kind: "fail", why: `updater error: ${err[0].text || err[0].desc}` };
  if (status(UPDATER_UI.pending).length) {
    const r = has(UPDATER_UI.reboot);
    if (r.length === 1) return s.reboot ? { kind: "tap", node: r[0], why: "reboot (Updater button)" } : { kind: "wait", why: "pending reboot" };
    return { kind: "wait", why: "pending reboot, no single Reboot button yet" };
  }
  const ok = has(UPDATER_UI.ok);
  if (ok.length === 1) return { kind: "tap", node: ok[0], why: "confirm the Updater's dialog" };
  const act = has(UPDATER_UI.act);
  if (act.length === 1) return { kind: "tap", node: act[0], why: `action ${act[0].text || act[0].desc}` };
  if (act.length > 1) return { kind: "fail", why: `${act.length} action buttons: more than one offer on screen` };
  const check = has(UPDATER_UI.check);
  if (check.length === 1 && !s.checked) return { kind: "tap", node: check[0], why: "check for updates" };
  return { kind: "wait", why: "progress" };
}

const adb = (args: string[], timeout = 30_000) => execFileSync("adb", args, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });

export type WindowState = { ok: boolean; keyguardShowing: boolean | "unknown"; screenOn: boolean | "unknown"; detail: string };

/** Keycodes the adb input Actions may send, per procedure. Nothing else reaches `input keyevent`. */
export const ADB_INPUT_KEYS = ["KEYCODE_WAKEUP", "KEYCODE_MENU", "KEYCODE_ENTER"] as const;
export type AdbKey = typeof ADB_INPUT_KEYS[number];
export const ADB_PROCEDURES: Record<string, { keys: readonly AdbKey[]; purpose: string }> = {
  "unlock-device": { keys: ["KEYCODE_WAKEUP", "KEYCODE_MENU", "KEYCODE_ENTER"], purpose: "wake, show the PIN pad, type the test PIN by reference, Enter" },
};

/** Keyguard and screen state from `dumpsys window` (field names vary across releases; unknown when none match). */
export function parseWindowState(text: string): Omit<WindowState, "ok" | "detail"> {
  const flag = (res: RegExp[]) => {
    for (const re of res) { const m = re.exec(text); if (m) return m[1] === "true" || m[1] === "ON"; }
    return "unknown" as const;
  };
  return {
    keyguardShowing: flag([/mKeyguardShowing=(true|false)/, /isKeyguardShowing=(true|false)/, /mShowingLockscreen=(true|false)/, /keyguardShowing=(true|false)/]),
    screenOn: flag([/mScreenOnFully=(true|false)/, /mScreenOn=(true|false)/, /mAwake=(true|false)/, /screenState=SCREEN_STATE_(ON|OFF)/, /mDisplayEnabled=(true|false)/]),
  };
}


/** The real port: fixed adb argument lists only (no shell strings). */
export const adbPort: DevicePort = {
  adbConnect(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, detail: "endpoint" };
    const out = adb(["connect", endpoint]);
    return { ok: /connected to/.test(out), detail: out.trim().slice(0, 200) };
  },
  reboot(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, detail: "endpoint" };
    adb(["-s", endpoint, "reboot"]);
    return { ok: true, detail: "adb reboot sent" };
  },
  readback(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, detail: "endpoint" };
    const sh = (...args: string[]) => adb(["-s", endpoint, "shell", ...args]);
    const prop = (name: string) => sh("getprop", name).trim();
    const serial = prop("ro.serialno");
    const services = sh("dumpsys", "activity", "services", UPDATER_PACKAGE);
    const ue = deriveUpdateEngine({
      published: prop("sys.awai.update_engine.status"),
      updaterServiceRunning: updaterServiceForeground(services),
      updaterNotifications: countUpdaterNotifications(sh("dumpsys", "notification")),
    });
    return {
      ok: true, build: prop("ro.build.fingerprint"), buildType: prop("ro.build.type"), abi: prop("ro.product.cpu.abi"),
      slot: prop("ro.boot.slot_suffix").replace(/^_/, ""), serialSha256: serial ? sha256(serial) : undefined,
      updateEngineStatus: ue.status, updateEngineSource: ue.source, verifiedBootState: prop("ro.boot.verifiedbootstate"),
      userState: parseUserState(sh("dumpsys", "user")),
      // the partition range itself is not readable by the shell on a user build (/sys/block, /proc/partitions denied)
      userdataBlock: sh("readlink", "/dev/block/by-name/userdata").trim().replace(/^\/dev\/block\//, ""),
      dataSizeKib: parseDfKib(sh("df", "-k", "/data")), detail: "getprop, dumpsys, df",
    };
  },
  updaterJobs(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, rows: [], scheduledJobIds: [], detail: "endpoint" };
    const sh = (...args: string[]) => adb(["-s", endpoint, "shell", ...args]);
    const since = sh("date", "+%s").trim();
    if (!/^\d+$/.test(since)) return { ok: false, rows: [], scheduledJobIds: [], detail: "device clock" };
    // WorkManager prints its work rows (worker class, JobScheduler id, state, unique name) on this broadcast.
    sh("am", "broadcast", "-a", "androidx.work.diagnostics.REQUEST_DIAGNOSTICS", "-p", UPDATER_PACKAGE);
    pause(4000);
    const log = sh("logcat", "-d", "-v", "epoch", "-s", "WM-DiagnosticsWrkr:*");
    const recent = log.split("\n").filter((l) => Number(/^\s*(\d+)\./.exec(l)?.[1] ?? 0) >= Number(since)).join("\n");
    const rows = parseWorkDiagnostics(recent);
    const dump = sh("dumpsys", "jobscheduler", UPDATER_PACKAGE);
    const scheduledJobs = parseSchedulerJobs(dump), scheduledJobIds = parseSchedulerJobIds(dump);
    return { ok: true, rows, scheduledJobIds, scheduledJobs, earliest: parseJobEarliest(dump), detail: `${rows.length} work rows, scheduled updater jobs ${scheduledJobIds.join(",") || "none"}` };
  },
  updaterOpen(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, detail: "endpoint" };
    adb(["-s", endpoint, "shell", "input", "keyevent", "KEYCODE_WAKEUP"]);
    const w = parseWindowState(adb(["-s", endpoint, "shell", "dumpsys", "window"]));
    if (w.keyguardShowing !== false) return { ok: false, detail: `keyguard ${w.keyguardShowing}` };
    adb(["-s", endpoint, "shell", "am", "start", "-n", `${UPDATER_PACKAGE}/.UpdatesActivity`]);
    return { ok: true, detail: "Updater open" };
  },
  uiNodes(endpoint) {
    if (!RE.endpoint.test(endpoint)) return [];
    const file = "/data/local/tmp/awai-updater-ui.xml";
    adb(["-s", endpoint, "shell", "uiautomator", "dump", file]);
    const xml = adb(["-s", endpoint, "shell", "cat", file]);
    adb(["-s", endpoint, "shell", "rm", "-f", file]);
    return parseUiNodes(xml);
  },
  tap(endpoint, x, y) {
    if (!RE.endpoint.test(endpoint) || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 10000 || y > 10000) throw new FleetError("INVALID_ARGUMENT", "tap");
    adb(["-s", endpoint, "shell", "input", "tap", String(x), String(y)]);
  },
  back(endpoint) {
    if (!RE.endpoint.test(endpoint)) throw new FleetError("INVALID_ARGUMENT", "back");
    adb(["-s", endpoint, "shell", "input", "keyevent", "KEYCODE_BACK"]);
  },
  sleep(ms) {
    pause(ms);
  },
  triggerOtaCheck(endpoint) {
    const jobs = adbPort.updaterJobs(endpoint);
    if (!jobs.ok) return { ok: false, detail: jobs.detail };
    const pick = pickUpdaterCheckJob(jobs.rows, jobs.scheduledJobIds);
    if (!pick.ok) return { ok: false, detail: pick.detail };
    const ns = jobs.scheduledJobs?.find((j) => j.id === pick.jobId)?.namespace;
    if (ns !== undefined && !/^[A-Za-z0-9_.-]{1,80}$/.test(ns)) return { ok: false, detail: "job namespace" };
    const since = adb(["-s", endpoint, "shell", "date", "+%s"]).trim();
    const out = adb(["-s", endpoint, "shell", "cmd", "jobscheduler", "run", "-f", "-u", "0", ...(ns ? ["-n", ns] : []), UPDATER_PACKAGE, String(pick.jobId)]).trim();
    pause(3000);
    // WorkManager does not run a periodic work before its schedule: the forced job then only reschedules (2026-12-19).
    const wm = adb(["-s", endpoint, "shell", "logcat", "-d", "-v", "epoch", "-s", "WM-WorkerWrapper:*"]);
    if (workDelayed(wm, Number(since))) {
      return { ok: false, detail: `job ${pick.jobId} ran but WorkManager delayed ${UPDATER_CHECK_WORKER} (periodic work is not run before its schedule)`, jobId: pick.jobId, workSpecId: pick.workSpecId };
    }
    return { ok: /Running job/i.test(out), detail: `hand-started ${UPDATER_CHECK_WORKER} job ${pick.jobId}: ${out.slice(0, 160)}`, jobId: pick.jobId, workSpecId: pick.workSpecId };
  },
  mdnsServices() {
    return adb(["mdns", "services"]).split("\n").map((l) => l.trim()).filter(Boolean);
  },
  userState(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, state: "unknown", detail: "endpoint" };
    const state = parseUserState(adb(["-s", endpoint, "shell", "dumpsys", "user"]));
    return { ok: state !== "unknown", state, detail: `user 0 ${state}` };
  },
  windowState(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, keyguardShowing: "unknown", screenOn: "unknown", detail: "endpoint" };
    const w = parseWindowState(adb(["-s", endpoint, "shell", "dumpsys", "window"], 60_000));
    return { ok: w.keyguardShowing !== "unknown" && w.screenOn !== "unknown", ...w, detail: `keyguard ${w.keyguardShowing} screen ${w.screenOn}` };
  },
  inputKey(endpoint, keycode) {
    if (!RE.endpoint.test(endpoint) || !ADB_INPUT_KEYS.includes(keycode)) return { ok: false, detail: "endpoint or keycode" };
    adb(["-s", endpoint, "shell", "input", "keyevent", keycode]);
    return { ok: true, detail: `keyevent ${keycode}` };
  },
  inputText(endpoint, value) {
    if (!RE.endpoint.test(endpoint) || !/^[0-9]{4,16}$/.test(value)) return { ok: false, detail: "endpoint or value shape" };
    adb(["-s", endpoint, "shell", "input", "text", value]);
    return { ok: true, detail: "input text (credential value withheld)" };
  },
};

/** The wifi-adb endpoint adb mDNS advertises for this device (serial compared by sha256 only). */
export function mdnsEndpoint(lines: string[], serialSha256: string): string | undefined {
  for (const l of lines) {
    const m = /^adb-([A-Za-z0-9]+)-\S*\s+_adb-tls-connect\._tcp\.?\s+(\S+)/.exec(l.trim());
    if (m && sha256(m[1]) === serialSha256 && RE.endpoint.test(m[2])) return m[2];
  }
  return undefined;
}

/** Read-only: the fleet dnsmasq's lease for one MAC (dhcp-lease signal). */
export const LEASE_PROGRAM = String.raw`
import json, os, re, sys
a = json.load(sys.stdin)
mac = a["mac"]; assert re.fullmatch(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}", mac)
conf = os.path.join(a["live"], "pxe", "dnsmasq.conf")
lease = None
for line in open(conf):
    if line.startswith("dhcp-leasefile="): lease = line.split("=", 1)[1].strip()
if not lease or not os.path.exists(lease):
    print(json.dumps({"ok": False, "error": "no-leasefile"})); sys.exit(0)
rows = [l.split() for l in open(lease) if len(l.split()) >= 3 and l.split()[1].lower() == mac]
print(json.dumps({"ok": True, "leases": [{"expires": r[0], "address": r[2]} for r in rows]}))
`;

// ------------------------------------------------------------------------------------------------- Actions

export type DeviceOpsContext = {
  writer: Writer; runner: HostRunner; port: DevicePort; gate?: Gate; now?: () => string;
  /** Read-only access to the boot reports the feed Worker stores (AWAI-4332); tests pass a fake. */
  kv?: KvReader;
  /** Comet Q backend (kvm-pilot-keychain.py) and where its snapshots go. */
  comet?: CometBackend; evidenceDir?: string;
  /** Waits between HID steps (tests pass a no-op). */
  sleep?: (ms: number) => void;
};

const nowOf = (ctx: DeviceOpsContext) => (ctx.now ?? (() => new Date().toISOString()))();

/** VALIDATE_ONLY: records the run (validated or refused) and returns its receipt. */
export async function validate(ctx: DeviceOpsContext, action: string, deviceId: string, opts: { runId?: string; issueKey?: string; params?: ActionParams } = {}) {
  const now = nowOf(ctx);
  const runId = opts.runId ?? `${action}.${deviceId}.${now.replace(/[^0-9]/g, "").slice(0, 14)}${Math.floor(Math.random() * 1e6).toString().padStart(6, "0")}`;
  const facts = factsOf(ctx.writer, deviceId);
  const params = opts.params ?? {};
  const v = validateAction(action, runId, facts, now, "VALIDATE_ONLY", undefined, params);
  await act(ctx.writer, "record-device-action-run", {
    parametersJson: JSON.stringify(params),
    runId, deviceId, actionName: action, mode: "VALIDATE_ONLY", decision: v.decision, reasons: JSON.stringify(v.reasons),
    validateReceiptDigest: v.receipt, remainingControlPaths: JSON.stringify(v.remainingControlPaths),
    state: v.decision === "fail-closed-block" ? "refused" : "validated", policyVersion: v.policyVersion, issueKey: opts.issueKey,
    requiresOwner: false, at: now, updatedAt: now,
  });
  return { runId, ...v };
}

/**
 * VALIDATE_AND_EXECUTE: re-validates on the same facts with the receipt, then runs the action and completes the
 * run with its evidence SHA-256. PXE actions go through fleet-ops (gate admission + receipt) for this run only.
 */
export async function execute(ctx: DeviceOpsContext, runId: string, receipt: string, approvalRef: string) {
  const now = nowOf(ctx);
  const run = ctx.writer.journal.objects().get("DeviceActionRun")?.get(runId);
  if (!run) throw new FleetError("NOT_FOUND", `DeviceActionRun ${runId}`);
  if (run.state !== "validated" || run.mode !== "VALIDATE_ONLY") throw new FleetError("NOT_VALIDATED", `${runId} is ${run.state}`);
  if (!RE.sha256.test(receipt)) throw new FleetError("INVALID_ARGUMENT", "--receipt");
  if (!RE.text.test(approvalRef)) throw new FleetError("INVALID_ARGUMENT", "--approval");
  const action = String(run.actionName) as DeviceActionName, deviceId = String(run.deviceId);
  const facts = factsOf(ctx.writer, deviceId);
  const params = JSON.parse(String(run.parametersJson ?? "{}")) as ActionParams;
  const v = validateAction(action, runId, facts, now, "VALIDATE_AND_EXECUTE", receipt, params);
  const complete = (fields: Record<string, unknown>) => act(ctx.writer, "complete-device-action-run", { runId, updatedAt: nowOf(ctx), ...fields });
  if (v.decision !== "allow-execute") {
    await complete({ mode: "VALIDATE_AND_EXECUTE", decision: v.decision, reasons: JSON.stringify(v.reasons), state: "refused" });
    throw new FleetError("DEVICE_ACTION_REFUSED", v.reasons.join(", "));
  }
  const spec = DEVICE_ACTIONS[action];
  let fleetOperationId: string | undefined;
  if (spec.fleetKind) {
    fleetOperationId = String(await fleetMain(["plan", "--kind", spec.fleetKind, "--unit", facts.unitId, ...(run.issueKey ? ["--issue", String(run.issueKey)] : []), "--by", "device-ops"], { writer: ctx.writer }));
  }
  await complete({ mode: "VALIDATE_AND_EXECUTE", decision: "allow-execute", state: "executing", fleetOperationId });
  for (const s of v.humanSteps) {
    await act(ctx.writer, "record-human-step", {
      stepId: s.stepId, runId, deviceId, instruction: s.instruction, precondition: s.precondition,
      completionSignalKind: s.completionSignal.kind, completionSignalMatch: s.completionSignal.match,
      doNot: s.doNotUntil?.doNot, doNotUntil: s.doNotUntil?.until, after: JSON.stringify(s.after), restoresControl: s.restoresControl, state: "pending",
    });
  }
  let result: { ok: boolean; summary: string; evidence: unknown };
  try {
    result = await perform(ctx, action, facts, fleetOperationId, runId, approvalRef, params);
  } catch (error) {
    result = { ok: false, summary: (error as Error).message.slice(0, 300), evidence: (error as Error).message };
  }
  await complete({ state: result.ok ? "done" : "failed", resultSummary: result.summary.slice(0, 1000), evidenceSha256: sha256(result.evidence) });
  return { runId, state: result.ok ? "done" : "failed", summary: result.summary, fleetOperationId, humanSteps: v.humanSteps.map((s) => s.stepId) };
}

function endpointOf(f: DeviceFacts, kinds: ControlPathKind[]): string {
  const p = f.controlPaths.find((c) => kinds.includes(c.kind) && c.availability === "confirmed" && c.endpoint);
  if (!p?.endpoint) throw new FleetError("NO_ENDPOINT", `no confirmed ${kinds.join("|")} endpoint`);
  return p.endpoint;
}

async function perform(ctx: DeviceOpsContext, action: DeviceActionName, f: DeviceFacts, fleetOperationId: string | undefined, runId: string, approvalRef: string, params: ActionParams = {}) {
  const now = nowOf(ctx);
  switch (action) {
    case "comet-wake":
    case "comet-key":
    case "comet-type":
      return cometStep(ctx, action, runId, params);
    case "adb-key":
    case "adb-type":
      return adbStep(ctx, action, f, params);
    case "unlock-device":
      return unlockDevice(ctx, f, runId, approvalRef, params);
    case "enable-wireless-debugging":
      return enableWirelessDebugging(ctx, f, runId, approvalRef);
    case "arm-pxe-relocate":
    case "relocate-userdata":
    case "disarm-pxe": {
      const r = await runOperation({ writer: ctx.writer, runner: ctx.runner, gate: ctx.gate, deviceActionRunId: runId }, fleetOperationId!, approvalRef);
      return { ok: r.state === "done", summary: r.summary, evidence: r };
    }
    case "reboot-device": {
      const r = ctx.port.reboot(endpointOf(f, ["wired-adb", "wifi-adb"]));
      return { ok: r.ok, summary: r.detail, evidence: r };
    }
    case "updater-install": {
      const endpoint = endpointOf(f, ["wired-adb", "wifi-adb"]);
      return updaterInstall(ctx.port, endpoint, Number(params.expectBytes));
    }
    case "trigger-ota-check": {
      // A hand-started run of the Updater's own periodic check: download, install and restart follow its unattended path.
      const r = ctx.port.triggerOtaCheck(endpointOf(f, ["wired-adb", "wifi-adb"]));
      return { ok: r.ok, summary: r.detail, evidence: { ...r, startedBy: "hand" } };
    }
    case "readback-device": {
      const r = ctx.port.readback(endpointOf(f, ["wired-adb", "wifi-adb"]));
      if (r.ok) {
        await act(ctx.writer, "update-device", {
          deviceId: f.deviceId, build: r.build, buildType: r.buildType, abi: r.abi, slot: r.slot, serialSha256: r.serialSha256,
          updateEngineStatus: r.updateEngineStatus ?? "unknown", updateEngineSource: r.updateEngineSource ?? "unknown",
          verifiedBootState: r.verifiedBootState, userState: r.userState, userdataBlock: r.userdataBlock, dataSizeKib: r.dataSizeKib,
          otaWindow: JSON.stringify({ open: otaWindowOpenAt(now), blackoutUtc: "23:20-01:20" }), readbackAt: now,
        });
      }
      return {
        ok: r.ok,
        summary: r.ok
          ? `readback ${r.build} slot ${r.slot} vbstate ${r.verifiedBootState} user ${r.userState} userdata ${r.userdataBlock} /data ${r.dataSizeKib} KiB update_engine ${r.updateEngineStatus} (${r.updateEngineSource})`
          : r.detail,
        evidence: { ...r },
      };
    }
    case "adb-connect": {
      const path = f.controlPaths.find((c) => c.kind === "wifi-adb");
      // the endpoint adb mDNS advertises for this serial wins over a recorded one (the port changes per session)
      const endpoint = mdnsEndpoint(ctx.port.mdnsServices(), f.serialSha256) ?? path?.endpoint;
      if (!endpoint) return { ok: false, summary: "no wifi-adb endpoint recorded (network-check or adb mDNS first)", evidence: {} };
      const r = ctx.port.adbConnect(endpoint);
      await act(ctx.writer, "update-control-path", { pathId: `${f.deviceId}.wifi-adb`, availability: r.ok ? "confirmed" : "unavailable", evidence: "observed", endpoint, observedAt: now });
      return { ok: r.ok, summary: r.detail, evidence: r };
    }
  }
}

// ------------------------------------------------------------------------------------------ Comet Q

const cometOf = (ctx: DeviceOpsContext) => ctx.comet ?? launcherBackend;
const snapFile = (ctx: DeviceOpsContext, runId: string, tag: string) =>
  `${ctx.evidenceDir ?? "/tmp/awai-device-ops-evidence"}/${runId}.${tag}.jpg`;

/** Function comet-info: Comet reachable, HID online, keyboard online; records the comet-hid observation. */
export async function cometInfo(ctx: DeviceOpsContext, deviceId: string, record = true) {
  const info = cometOf(ctx).info();
  const ok = info.reachable && info.hidOnline && info.keyboardOnline;
  if (record && deviceId === COMET_Q.targetDeviceId) {
    await act(ctx.writer, "update-control-path", { pathId: `${deviceId}.comet-hid`, availability: ok ? "confirmed" : "unavailable", evidence: "observed", endpoint: COMET_Q.host, observedAt: nowOf(ctx) });
  }
  return { ...info, deviceId, target: COMET_Q.targetDeviceId, keyboard: COMET_Q.keyboard, mouse: COMET_Q.mouse, atx: COMET_Q.atx };
}

/** Function comet-snapshot: one frame of the target's screen, saved to a file; returns its path and SHA-256. */
export function cometSnapshot(ctx: DeviceOpsContext, tag: string) {
  const file = snapFile(ctx, "snapshot", `${tag}.${nowOf(ctx).replace(/[^0-9]/g, "")}`);
  return { file, sha256: cometOf(ctx).snapshot(file) };
}

/**
 * comet-wake / comet-key / comet-type: live HID check, snapshot before, send, snapshot after. The receipt names
 * keys and allowlisted text; a credential appears only as its reference.
 */
async function cometStep(ctx: DeviceOpsContext, action: "comet-wake" | "comet-key" | "comet-type", runId: string, p: ActionParams) {
  const comet = cometOf(ctx);
  const info = comet.info();
  if (!info.reachable || !info.hidOnline || !info.keyboardOnline) return { ok: false, summary: `comet not ready: ${info.detail}`, evidence: info };
  const before = trySnap(comet, snapFile(ctx, runId, "before"));
  // keys and text go only to a screen a live frame shows; only the wake key may be sent blind
  if (action !== "comet-wake" && !before.sha256) return { ok: false, summary: `no live frame before ${action}; nothing sent (${before.error ?? "no frame"})`, evidence: { action, before, hid: info.detail } };
  let sent: string;
  if (action === "comet-wake") { comet.key("ShiftLeft"); sent = "key ShiftLeft (wake)"; }
  else if (action === "comet-key") {
    const keys = (p.keys ?? "").split(",").filter(Boolean);
    for (const k of keys) { comet.key(k); (ctx.sleep ?? sleepSync)(400); }
    sent = `keys ${keys.join(",")}`;
  } else if (p.credentialRef) {
    const value = TEST_CREDENTIAL_VALUES[p.credentialRef];
    if (value === undefined) return { ok: false, summary: `no value for ${p.credentialRef}`, evidence: {} };
    comet.type(value); sent = `credential ${p.credentialRef}`;
  } else { comet.type(String(p.text)); sent = `text ${JSON.stringify(p.text)}`; }
  (ctx.sleep ?? sleepSync)(1200);
  const after = trySnap(comet, snapFile(ctx, runId, "after"));
  const evidence = { action, procedure: p.procedure, parentRunId: p.parentRunId, sent, before, after, hid: info.detail };
  const tag = (x: { sha256?: string }) => x.sha256 ? x.sha256.slice(0, 12) : "unavailable";
  return { ok: true, summary: `${sent}; snapshot before ${tag(before)} after ${tag(after)}`, evidence };
}

/**
 * A snapshot for the receipt. The GL-RMQ1 encoder runs only while a video client is attached and gives no frame
 * while the target's display sleeps, so a failed snapshot is recorded with its reason instead of stopping the step;
 * completion is always judged by the procedure's own signal (for unlock-device: dumpsys user), never by a frame.
 */
function trySnap(comet: CometBackend, file: string): { file: string; sha256?: string; error?: string } {
  try { return { file, sha256: comet.snapshot(file) }; } catch (error) { return { file, error: (error as Error).message.slice(0, 200) }; }
}

function sleepSync(ms: number) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

/** One child Action of a procedure: VALIDATE_ONLY, then VALIDATE_AND_EXECUTE with its receipt. */
async function child(ctx: DeviceOpsContext, parentRunId: string, n: number, action: DeviceActionName, deviceId: string, params: ActionParams, approvalRef: string) {
  const v = await validate(ctx, action, deviceId, { runId: `${parentRunId}.${n}-${action}`, params: { ...params, parentRunId } });
  if (v.decision !== "allow-validate-only") throw new FleetError("DEVICE_ACTION_REFUSED", `${action}: ${v.reasons.join(", ")}`);
  const r = await execute(ctx, v.runId, v.receipt, approvalRef);
  if (r.state !== "done") throw new FleetError("DEVICE_ACTION_FAILED", `${action}: ${r.summary}`);
  return r;
}

/** Function user-state: `dumpsys user` over wifi-adb (endpoint from adb mDNS for this serial, else the recorded one). */
export function userState(ctx: DeviceOpsContext, f: DeviceFacts) {
  const endpoint = mdnsEndpoint(ctx.port.mdnsServices(), f.serialSha256) ?? f.controlPaths.find((c) => c.kind === "wifi-adb")?.endpoint;
  if (!endpoint) return { ok: false, state: "unknown", detail: "no wifi-adb endpoint" };
  return ctx.port.userState(endpoint);
}

/** The adb endpoint for input and readbacks: adb mDNS for this serial, else the confirmed wifi-adb / wired-adb path. */
function adbEndpoint(ctx: DeviceOpsContext, f: DeviceFacts): string | undefined {
  return mdnsEndpoint(ctx.port.mdnsServices(), f.serialSha256)
    ?? f.controlPaths.find((c) => (c.kind === "wifi-adb" || c.kind === "wired-adb") && c.availability === "confirmed" && c.endpoint)?.endpoint;
}

/** Function window-state: `dumpsys window` keyguard and screen state over adb (read only). */
export function windowState(ctx: DeviceOpsContext, f: DeviceFacts): WindowState {
  const endpoint = adbEndpoint(ctx, f);
  if (!endpoint) return { ok: false, keyguardShowing: "unknown", screenOn: "unknown", detail: "no adb endpoint" };
  return ctx.port.windowState(endpoint);
}

/**
 * adb-key / adb-type: window state before, one allowlisted keycode list or a credential by reference, window state
 * after. The receipt and the journal carry keycodes and the credential reference only, never its value.
 */
async function adbStep(ctx: DeviceOpsContext, action: "adb-key" | "adb-type", f: DeviceFacts, p: ActionParams) {
  const endpoint = adbEndpoint(ctx, f);
  if (!endpoint) return { ok: false, summary: "no adb endpoint", evidence: {} };
  const before = ctx.port.windowState(endpoint);
  let sent: string;
  if (action === "adb-key") {
    const keys = (p.keys ?? "").split(",").filter(Boolean) as AdbKey[];
    for (const k of keys) {
      const r = ctx.port.inputKey(endpoint, k);
      if (!r.ok) return { ok: false, summary: `keyevent ${k} refused: ${r.detail}`, evidence: { before } };
      (ctx.sleep ?? sleepSync)(500);
    }
    sent = `keyevent ${keys.join(",")}`;
  } else {
    const value = TEST_CREDENTIAL_VALUES[String(p.credentialRef)];
    if (value === undefined) return { ok: false, summary: `no value for ${p.credentialRef}`, evidence: {} };
    const r = ctx.port.inputText(endpoint, value);
    if (!r.ok) return { ok: false, summary: `input text refused: ${r.detail}`, evidence: { before } };
    sent = `credential ${p.credentialRef}`;
  }
  (ctx.sleep ?? sleepSync)(800);
  const after = ctx.port.windowState(endpoint);
  const evidence = { action, procedure: p.procedure, parentRunId: p.parentRunId, endpoint, sent, before, after };
  return { ok: true, summary: `${sent}; window before ${before.detail} after ${after.detail}`, evidence };
}

/**
 * unlock-device: wake, show the PIN entry, type the test PIN by reference, Enter. One PIN attempt per run (no blind
 * retries that could lock the unit out). Completion signal: user 0 RUNNING_UNLOCKED read through user-state.
 * Already unlocked means nothing is sent. The screen is left idle afterwards.
 *
 * The adb path is preferred whenever an adb path is confirmed; it is checked first with window-state (keyguard
 * showing, screen on after the wake). The Comet path sends keys only to a screen a live frame shows (cometStep).
 */
async function unlockDevice(ctx: DeviceOpsContext, f: DeviceFacts, runId: string, approvalRef: string, params: ActionParams = {}) {
  const first = userState(ctx, f);
  if (first.state === "RUNNING_UNLOCKED") return { ok: true, summary: "user 0 already RUNNING_UNLOCKED; nothing sent", evidence: first };
  const adbUp = controlPathsAvailable(f.controlPaths, nowOf(ctx)).available.some((k) => k === "wifi-adb" || k === "wired-adb") && Boolean(adbEndpoint(ctx, f));
  const via = params.via ?? (adbUp ? "adb" : "comet");
  const p = { procedure: "unlock-device" };
  const credentialRef = `${f.deviceId}.test-pin`;
  let steps: { runId: string }[];
  let window: WindowState | undefined;
  if (via === "adb") {
    if (!adbUp) return { ok: false, summary: "via adb but no confirmed adb path; nothing sent", evidence: { first } };
    const w0 = windowState(ctx, f);
    if (w0.keyguardShowing === false) return { ok: false, summary: `user 0 ${first.state} but no keyguard showing (${w0.detail}); nothing sent`, evidence: { first, window: w0 } };
    const wake = await child(ctx, runId, 1, "adb-key", f.deviceId, { ...p, keys: "KEYCODE_WAKEUP" }, approvalRef);
    window = windowState(ctx, f);
    if (window.screenOn !== true || window.keyguardShowing !== true) {
      return { ok: false, summary: `after wake: ${window.detail}; PIN not sent`, evidence: { first, before: w0, window, steps: [wake.runId] } };
    }
    steps = [
      wake,
      await child(ctx, runId, 2, "adb-key", f.deviceId, { ...p, keys: "KEYCODE_MENU" }, approvalRef),
      await child(ctx, runId, 3, "adb-type", f.deviceId, { ...p, credentialRef }, approvalRef),
      await child(ctx, runId, 4, "adb-key", f.deviceId, { ...p, keys: "KEYCODE_ENTER" }, approvalRef),
    ];
  } else {
    steps = [
      await child(ctx, runId, 1, "comet-wake", f.deviceId, p, approvalRef),
      await child(ctx, runId, 2, "comet-key", f.deviceId, { ...p, keys: "Space" }, approvalRef),
      await child(ctx, runId, 3, "comet-type", f.deviceId, { ...p, credentialRef }, approvalRef),
      await child(ctx, runId, 4, "comet-key", f.deviceId, { ...p, keys: "Enter" }, approvalRef),
    ];
  }
  let last = first;
  for (let i = 0; i < 15; i += 1) {
    (ctx.sleep ?? sleepSync)(2000);
    last = userState(ctx, f);
    if (last.state === "RUNNING_UNLOCKED") break;
  }
  await act(ctx.writer, "update-device", { deviceId: f.deviceId, userState: last.state, readbackAt: nowOf(ctx) });
  return { ok: last.state === "RUNNING_UNLOCKED", summary: `via ${via}: user 0 ${first.state} -> ${last.state}`, evidence: { via, before: first, after: last, window, steps: steps.map((s) => s.runId) } };
}

/**
 * enable-wireless-debugging: done without touching anything when adb mDNS already lists the device; otherwise wake and
 * leave the run failed with the next step named: navigate with comet-key under this procedure (keyboard only), then
 * run it again. Completion signal: the adb-tls mDNS service for the serial, then adb-connect.
 */
async function enableWirelessDebugging(ctx: DeviceOpsContext, f: DeviceFacts, runId: string, approvalRef: string) {
  const seen = mdnsSeesDevice(ctx.port.mdnsServices(), f.serialSha256);
  if (seen) {
    const c = await child(ctx, runId, 1, "adb-connect", f.deviceId, {}, approvalRef);
    return { ok: true, summary: `adb mDNS lists the device; ${c.summary}`, evidence: { mdns: true, connect: c.runId } };
  }
  const w = await child(ctx, runId, 1, "comet-wake", f.deviceId, { procedure: "enable-wireless-debugging" }, approvalRef);
  return { ok: false, summary: "adb mDNS does not list the device: navigate Settings > System > Developer options > Wireless debugging with comet-key (procedure enable-wireless-debugging), then run again", evidence: { mdns: false, wake: w.runId } };
}

/** "アップデートのサイズ: 1.3 GB" matches `bytes` within the shown precision (formatShortFileSize, SI units). */
export function sizeMatches(text: string, bytes: number): boolean {
  const m = UPDATER_UI.size.exec(text.trim());
  if (!m) return false;
  const unit = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9 }[m[2] as "B"]!;
  const num = m[1].replace(",", ".");
  const decimals = num.includes(".") ? num.split(".")[1].length : 0;
  return Math.abs(Number(num) * unit - bytes) <= (0.5 * 10 ** -decimals) * unit + 1;
}

export type UpdaterRow = { install: UiNode; size?: string; more?: UiNode };

/** Expanded rows on screen: each Install button with the size text above it and the overflow button on its line. */
export function updaterRows(nodes: UiNode[]): UpdaterRow[] {
  const is = (n: UiNode, list: readonly string[]) => list.includes(n.text) || list.includes(n.desc);
  const installs = nodes.filter((n) => is(n, ["Install", "インストール"])).sort((a, b) => a.y - b.y);
  const sizes = nodes.filter((n) => UPDATER_UI.size.test(n.text.trim()));
  const mores = nodes.filter((n) => is(n, UPDATER_UI.more));
  return installs.map((install, k) => {
    const prev = k ? installs[k - 1].y : -1;
    const size = sizes.filter((z) => z.y < install.y && z.y > prev).sort((a, b) => b.y - a.y)[0];
    const more = mores.filter((m) => Math.abs(m.y - install.y) <= 40).sort((a, b) => Math.abs(a.y - install.y) - Math.abs(b.y - install.y))[0];
    return { install, size: size?.text, more };
  });
}

/** The overflow menu says where a row comes from: a feed offer can be viewed on Downloads, a local import deleted. */
export function rowSource(menu: UiNode[]): "remote" | "local" | "unknown" {
  if (menu.some((n) => UPDATER_UI.remote.test(n.text))) return "remote";
  if (menu.some((n) => (UPDATER_UI.local as readonly string[]).includes(n.text))) return "local";
  return "unknown";
}

const screenTexts = (nodes: UiNode[]) => nodes.map((n) => n.text || n.desc).filter(Boolean).slice(0, 60);

/**
 * updater-install: a hand-started install through the Updater's own screen (AWAI-4332).
 *   1. check for updates; open "See N more"; open every row (tap its "LineageOS x" summary once);
 *   2. for each row with an Install button, read its size and open its overflow menu only to read its source
 *      (BACK closes it): a feed offer lists "View on ... Downloads", a local import lists Delete;
 *   3. install only the single row that is a feed offer and whose shown size fits `expectBytes`; otherwise fail
 *      closed with the screen texts. Then the Updater's OK, "pending reboot" and its Reboot button.
 * Never taps Delete, Cancel, Pause or a menu item. At most 24 taps; any Updater error text fails it.
 */
export function updaterInstall(port: DevicePort, endpoint: string, expectBytes: number, limits = { taps: 24, steps: 450, stepMs: 10_000, settleMs: 3000 }) {
  const opened = port.updaterOpen(endpoint);
  if (!opened.ok) return { ok: false, summary: `updater-install: ${opened.detail}`, evidence: { opened } };
  const trail: string[] = [];
  let taps = 0;
  const tap = (n: UiNode, why: string) => {
    if ((taps += 1) > limits.taps) throw new FleetError("TOO_MANY_TAPS", why);
    trail.push(`tap ${why}`);
    port.tap(endpoint, n.x, n.y);
    port.sleep(limits.settleMs);
  };
  const fail = (why: string, nodes: UiNode[]) => ({ ok: false, summary: `updater-install: ${why}`, evidence: { trail, screen: screenTexts(nodes) } });
  const errorOn = (nodes: UiNode[]) => nodes.find((n) => (UPDATER_UI.error as readonly string[]).includes(n.text));
  try {
    // 0. an update already applied and waiting for the restart: only the Updater's Reboot is left
    let nodes = port.uiNodes(endpoint);
    const first = updaterUiStep(nodes, { checked: true, reboot: true });
    if (first.kind === "tap" && first.why.startsWith("reboot")) {
      tap(first.node, first.why);
      return { ok: true, summary: `updater-install: already pending reboot; restarting (${trail.join(" > ")})`, evidence: { trail } };
    }
    if (first.kind === "fail") return fail(first.why, nodes);
    // 1. check, then open the list and each row
    const check = nodes.find((n) => (UPDATER_UI.check as readonly string[]).includes(n.text));
    if (check) { tap(check, "check for updates"); port.sleep(limits.stepMs * 2); nodes = port.uiNodes(endpoint); }
    if (errorOn(nodes)) return fail(`updater error: ${errorOn(nodes)!.text}`, nodes);
    const seeMore = nodes.find((n) => UPDATER_UI.seeMore.test(n.text));
    if (seeMore) { tap(seeMore, seeMore.text); nodes = port.uiNodes(endpoint); }
    const rowCount = nodes.filter((n) => UPDATER_UI.summary.test(n.text)).length;
    for (let k = 0; k < rowCount; k += 1) {
      const rows = nodes.filter((n) => UPDATER_UI.summary.test(n.text)).sort((a, b) => a.y - b.y);
      if (rows.length !== rowCount) return fail(`row count changed while opening rows (${rowCount} -> ${rows.length})`, nodes);
      tap(rows[k], `open row ${k + 1}/${rowCount}`);
      nodes = port.uiNodes(endpoint);
    }
    // 2. size and source of each row
    const found = updaterRows(nodes);
    const judged: Array<{ size?: string; source: string; fits: boolean }> = [];
    for (let k = 0; k < found.length; k += 1) {
      const row = updaterRows(nodes)[k];
      if (!row?.more) { judged.push({ size: row?.size, source: "unknown", fits: false }); continue; }
      tap(row.more, `read source of row ${k + 1}`);
      const menu = port.uiNodes(endpoint);
      port.back(endpoint);
      port.sleep(limits.settleMs);
      nodes = port.uiNodes(endpoint);
      judged.push({ size: row.size, source: rowSource(menu), fits: row.size ? sizeMatches(row.size, expectBytes) : false });
    }
    trail.push(`rows ${JSON.stringify(judged)}`);
    const pick = judged.map((j, k) => ({ ...j, k })).filter((j) => j.source === "remote" && j.fits);
    if (pick.length !== 1) return fail(`${pick.length} rows are a feed offer of ${expectBytes} B (rows: ${JSON.stringify(judged)})`, nodes);
    const chosen = updaterRows(nodes)[pick[0].k];
    if (!chosen || updaterRows(nodes).length !== found.length) return fail("rows moved after reading their sources", nodes);
    tap(chosen.install, `install row ${pick[0].k + 1}`);
    // 3. the Updater's dialog, progress, pending reboot, Reboot
    for (let i = 0; i < limits.steps; i += 1) {
      nodes = port.uiNodes(endpoint);
      const d = updaterUiStep(nodes, { checked: true, reboot: true });
      if (d.kind === "fail") return fail(d.why, nodes);
      if (d.kind === "tap" && (d.why.startsWith("confirm") || d.why.startsWith("reboot"))) {
        tap(d.node, d.why);
        if (d.why.startsWith("reboot")) return { ok: true, summary: `updater-install: installed and restarting (${trail.join(" > ")})`, evidence: { trail } };
        continue;
      }
      const last = trail.at(-1);
      if (last !== `wait ${d.why}`) trail.push(`wait ${d.why}`);
      port.sleep(limits.stepMs);
    }
    return fail("no pending reboot within the limit", nodes);
  } catch (e) {
    return { ok: false, summary: `updater-install: ${(e as Error).message}`, evidence: { trail } };
  }
}

// ------------------------------------------------------------------------------------------- human steps

export type ObservedSignal = { kind: HumanStepSignal; match: string; observedAt: string };

/**
 * Whether adb mDNS lists this device's Wireless debugging service. The service name is "adb-<serial>-<suffix>";
 * the serial is compared by sha256 only and never stored or printed.
 */
export function mdnsSeesDevice(lines: string[], serialSha256: string): boolean {
  if (!RE.sha256.test(serialSha256)) return false;
  return lines.some((l) => {
    const m = /^adb-([A-Za-z0-9]+)-\S*\s+_adb-tls-(connect|pairing)\._tcp/.exec(l.trim());
    return Boolean(m && m[2] === "connect" && sha256(m[1]) === serialSha256);
  });
}
export type SignalSource = (kinds: HumanStepSignal[], f: DeviceFacts) => ObservedSignal[];

/** The signals the agent can observe for a device through Functions (fleet events, DHCP lease, adb mDNS). */
export function liveSignals(ctx: DeviceOpsContext): SignalSource {
  return (kinds, f) => {
    const now = nowOf(ctx), out: ObservedSignal[] = [];
    if (kinds.includes("fleet-server-event")) {
      // the event's own time, so an event from an earlier attempt never completes a step shown later
      for (const e of fleetServerEvents(ctx.runner, f.unitId)) {
        const at = Date.parse(String(e.time).replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
        if (Number.isFinite(at)) out.push({ kind: "fleet-server-event", match: String(e.step), observedAt: new Date(at).toISOString() });
      }
    }
    if (kinds.includes("dhcp-lease")) {
      const r = ctx.runner(LEASE_PROGRAM, { live: LIVE, mac: f.wiredMac }, 30_000);
      if (r.ok && Array.isArray(r.leases) && r.leases.length) out.push({ kind: "dhcp-lease", match: f.wiredMac, observedAt: now });
    }
    if (kinds.includes("adb-mdns") && mdnsSeesDevice(ctx.port.mdnsServices(), f.serialSha256)) out.push({ kind: "adb-mdns", match: f.deviceId, observedAt: now });
    return out;
  };
}

/**
 * Function + Action human-next: marks steps whose signal arrived complete, then returns the one step the agent may
 * tell the owner now (and marks it shown), or the signal it is still waiting for. Never two steps at once.
 */
export async function humanNext(ctx: DeviceOpsContext, runId: string, signals: SignalSource) {
  const o = ctx.writer.journal.objects();
  const run = o.get("DeviceActionRun")?.get(runId);
  if (!run) throw new FleetError("NOT_FOUND", `DeviceActionRun ${runId}`);
  const rows = [...(o.get("HumanStep")?.values() ?? [])].filter((s) => s.runId === runId);
  if (!rows.length) return { state: "complete" as const, runId };
  const facts = factsOf(ctx.writer, String(run.deviceId));
  const steps = rows.map((r) => ({ ...r, after: JSON.parse(String(r.after ?? "[]")) as string[] }));
  const seen = signals([...new Set(steps.map((s) => s.completionSignalKind as HumanStepSignal))], facts);
  const now = nowOf(ctx);
  // a step completes only on its own signal, and only after it was shown (no early completion from stale events)
  for (const s of steps) {
    const shownAt = Date.parse(String(s.shownAt ?? ""));
    if (s.state === "shown" && seen.some((g) => g.kind === s.completionSignalKind && g.match === s.completionSignalMatch && Date.parse(g.observedAt) >= shownAt)) {
      await act(ctx.writer, "advance-human-step", { stepId: s.stepId, state: "complete", completedAt: now });
      s.state = "complete";
    }
  }
  const done = new Set(steps.filter((s) => s.state === "complete").map((s) => s.stepId));
  const waiting = steps.find((s) => s.state === "shown");
  if (waiting) return { state: "waiting" as const, runId, stepId: waiting.stepId, waitingFor: { kind: waiting.completionSignalKind, match: waiting.completionSignalMatch } };
  const next = steps.find((s) => s.state === "pending" && s.after.every((a) => done.has(a)));
  if (!next) return { state: steps.every((s) => s.state === "complete") ? "complete" as const : "blocked" as const, runId };
  await act(ctx.writer, "advance-human-step", { stepId: next.stepId, state: "shown", shownAt: now });
  return {
    state: "tell-owner" as const, runId, stepId: next.stepId, instruction: String(next.instruction), precondition: String(next.precondition),
    doNot: next.doNot ? `Do not ${next.doNot} until the agent sees ${next.doNotUntil}.` : undefined,
    waitingFor: { kind: next.completionSignalKind, match: next.completionSignalMatch },
  };
}

// ------------------------------------------------------------------------------------------------ seed data

export type DeviceSeed = {
  device: Record<string, unknown> & { deviceId: string };
  testCredentials?: Array<{ credentialRef: string; deviceId: string; kind: string; procedures: string[]; approvedBy: string; approvedOn: string; valueSource: string }>;
  controlPaths: Array<{ kind: ControlPathKind; availability: ControlPathFact["availability"]; evidence: "observed" | "hypothesis"; disabledBy: string[]; restoredBy: string; observedAt: string; endpoint?: string }>;
};

/** Registers device-ops.json's device and control-path facts (once; later changes go through the Actions). */
export async function seed(writer: Writer, data: DeviceSeed[]) {
  const o = writer.journal.objects();
  for (const d of data) {
    if (!o.get("Device")?.has(d.device.deviceId)) await act(writer, "register-device", d.device);
    for (const p of d.controlPaths) {
      const pathId = `${d.device.deviceId}.${p.kind}`;
      if (o.get("ControlPath")?.has(pathId)) continue;
      await act(writer, "record-control-path", { pathId, deviceId: d.device.deviceId, kind: p.kind, availability: p.availability, evidence: p.evidence, disabledBy: JSON.stringify(p.disabledBy), restoredBy: p.restoredBy, endpoint: p.endpoint, observedAt: p.observedAt });
    }
    for (const c of d.testCredentials ?? []) {
      if (o.get("TestCredential")?.has(c.credentialRef)) continue;
      await act(writer, "record-test-credential", { ...c, procedures: JSON.stringify(c.procedures) });
    }
  }
}

// ---------------------------------------------------------------------------------------------------- CLI

export async function cli(argv: string[], deps: Partial<DeviceOpsContext> = {}) {
  const [command, ...rest] = argv;
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i += 1) rest[i].startsWith("--") ? (flags[rest[i].slice(2)] = rest[++i] ?? "") : positional.push(rest[i]);
  const historyDir = flags.history ?? process.env.AWAI_FLEET_HISTORY;
  const writer = deps.writer ?? { journal: new Journal(String(historyDir ?? "")), mirror: osdkMirror };
  if (!deps.writer && !/^\/.+/.test(String(historyDir ?? ""))) throw new FleetError("INVALID_ARGUMENT", "--history or AWAI_FLEET_HISTORY (absolute path)");
  const gatePath = flags.gate ?? process.env.AWAI_FLEET_GATE;
  const ctx: DeviceOpsContext = {
    writer, runner: deps.runner ?? sshRunner(), port: deps.port ?? adbPort,
    gate: deps.gate ?? (gatePath ? gateCli(gatePath) : undefined), now: deps.now,
    comet: deps.comet, kv: deps.kv, evidenceDir: flags.evidence ?? deps.evidenceDir ?? (historyDir ? `${historyDir}/evidence` : undefined), sleep: deps.sleep,
  };
  const id = (v: string | undefined, name: string) => { if (!v || !RE.id.test(v)) throw new FleetError("INVALID_ARGUMENT", name); return v; };
  switch (command) {
    case "validate": {
      const params: ActionParams = {};
      for (const k of ["procedure", "keys", "text", "credential-ref"] as const) if (flags[k] !== undefined) params[k === "credential-ref" ? "credentialRef" : k] = flags[k];
      if (flags.via !== undefined) params.via = flags.via as ActionParams["via"];
      if (flags["expect-bytes"] !== undefined) params.expectBytes = /^\d{1,13}$/.test(flags["expect-bytes"]) ? Number(flags["expect-bytes"]) : -1;
      return validate(ctx, id(flags.action, "--action"), id(flags.device, "--device"), { issueKey: flags.issue, runId: flags.run, params });
    }
    case "execute": return execute(ctx, id(flags.run, "--run"), String(flags.receipt ?? ""), String(flags.approval ?? ""));
    case "human-next": return humanNext(ctx, id(flags.run, "--run"), liveSignals(ctx));
    case "seed": return seed(writer, JSON.parse(readFileSync(new URL("./device-ops.json", import.meta.url), "utf8")).devices);
    case "function": {
      const name = positional[0];
      if (name === "ship-os-assess") return shipOsAssess(JSON.parse(readFileSync(String(flags.in), "utf8")));
      const deviceId = id(flags.device, "--device");
      if (name === "device-state") return deviceState(writer, deviceId);
      if (name === "control-paths-available") return controlPathsAvailable(factsOf(writer, deviceId).controlPaths, nowOf(ctx));
      if (name === "fleet-server-events") return fleetServerEvents(ctx.runner, factsOf(writer, deviceId).unitId);
      if (name === "comet-info") return cometInfo(ctx, deviceId);
      if (name === "comet-snapshot") return cometSnapshot(ctx, deviceId);
      if (name === "user-state") return userState(ctx, factsOf(writer, deviceId));
      if (name === "window-state") return windowState(ctx, factsOf(writer, deviceId));
      if (name === "updater-jobs") {
        const j = ctx.port.updaterJobs(endpointOf(factsOf(writer, deviceId), ["wired-adb", "wifi-adb"]));
        // work-spec ids are shortened: the report needs the worker, the job id, the state and the unique name only
        return { ...j, rows: j.rows.map((r) => ({ ...r, id: r.id.slice(0, 8) })) };
      }
      if (name === "boot-reports") return bootReports(ctx.kv ?? wranglerKv(), deviceId, flags.limit && /^\d{1,2}$/.test(flags.limit) ? Number(flags.limit) : 5);
      if (name === "adb-mdns") {
        const f = factsOf(writer, deviceId);
        return { seen: mdnsSeesDevice(ctx.port.mdnsServices(), f.serialSha256), endpoint: mdnsEndpoint(ctx.port.mdnsServices(), f.serialSha256) };
      }
      throw new FleetError("UNKNOWN_FUNCTION", String(name));
    }
    default:
      throw new FleetError("UNKNOWN_COMMAND", `${command}: validate | execute | human-next | function | seed`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  cli(process.argv.slice(2)).then((r) => console.log(JSON.stringify(r, null, 2)), (e) => { console.error(String((e as Error).message)); process.exit(1); });
}
