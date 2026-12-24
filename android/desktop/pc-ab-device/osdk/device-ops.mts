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
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEVICE_OPS_ONTOLOGY, EVENTS_PROGRAM, FleetError, Journal, LIVE, act, gateCli, main as fleetMain, osdkMirror,
  runOperation, sshRunner, type Gate, type HostRunner, type Writer,
} from "./fleet-ops.mts";
import { platformState, type PlatformState } from "./platform-state.mts";
import { rank, type ShipProfile } from "./ship-os.mts";
import { COMET_CLICK_TARGETS, COMET_PROCEDURES, COMET_Q, clickTargetAllowed, keyAllowed, launcherBackend, textAllowed, type CometBackend } from "./comet.mts";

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
  "comet-wake", "comet-key", "comet-type", "comet-click", "adb-key", "adb-type", "unlock-device", "enable-wireless-debugging", "adb-pair-from-comet",
  "updater-install", "updater-reboot", "verify-agent-access-pairing", "verify-agent-access-lease-window",
  "enroll-controller", "forget-enrolled-controller", "install-updater-apk", "uninstall-updater-update",
  "uninstall-legacy-osdk-app",
] as const;
export type DeviceActionName = (typeof DEVICE_ACTION_NAMES)[number];
export const DEVICE_FUNCTION_NAMES = [
  "device-state", "control-paths-available", "fleet-server-events", "ship-os-assess", "comet-info", "comet-snapshot", "user-state", "window-state", "adb-mdns",
  "updater-jobs", "updater-ui", "boot-reports", "agent-access-state", "agent-access-diagnostics", "screen-nav-state", "enrolled-controllers",
  "platform-state",
] as const;

/** Canonical dango wire used for enrolled fleet controller delegation metadata (AWAI-4581). */
export const ENROLLED_CONTROLLER_DANGO_WIRE = "dango/caveat-wire-v1" as const;
export const MAX_CONTROLLER_TTL_HOURS = 30 * 24;

export type EnrolledControllerRecord = {
  controllerId: string;
  deviceId: string;
  keyFingerprintSha256: string;
  dangoWire: typeof ENROLLED_CONTROLLER_DANGO_WIRE;
  dangoScopeDigest: string;
  dangoCaveatDigest: string;
  enrolledAt: string;
  expiresAt: string;
  revokedAt?: string;
  state: "active" | "revoked" | "expired";
  lastAuditReceiptSha256: string;
};

export function dangoControllerScopeDigest(scope: {
  deviceId: string;
  controllerId: string;
  keyFingerprintSha256: string;
  expiresAt: string;
}): string {
  return sha256({
    schema: "awai-enrolled-controller-scope.v1",
    wire: ENROLLED_CONTROLLER_DANGO_WIRE,
    deviceId: scope.deviceId,
    controllerId: scope.controllerId,
    keyFingerprintSha256: scope.keyFingerprintSha256.toLowerCase(),
    expiresAt: scope.expiresAt,
  });
}

export function renderControllerDangoCaveats(controllerId: string, scopeDigest: string, enrolledAt: string): string {
  const iatSec = Math.floor(Date.parse(enrolledAt) / 1000);
  return `[[:= :req/holder "${controllerId}"] [:= :req/resource "awai://device/controller/${scopeDigest}"] [:>= :req/now ${iatSec}]]`;
}

/** Fail-closed dual-tier revocation planner matching EnrolledControllerPolicy.java. */
export function planControllerRevocation(
  pairedFingerprints: string[],
  enrolled: EnrolledControllerRecord[],
  nowIso: string,
  mode: "ephemeral-lease-only" | "forget-all" | "forget-single",
  targetControllerId?: string,
): {
  fingerprintsToUnpair: string[];
  preservedEnrolledFingerprints: string[];
  clearAllDebuggingKeys: boolean;
  preserveWirelessDebugging: boolean;
} {
  if (mode === "forget-all") {
    return {
      fingerprintsToUnpair: [...pairedFingerprints],
      preservedEnrolledFingerprints: [],
      clearAllDebuggingKeys: true,
      preserveWirelessDebugging: false,
    };
  }
  const nowMs = Date.parse(nowIso);
  const activeFps = new Set<string>();
  for (const r of enrolled) {
    if (r.state !== "active" || r.revokedAt) continue;
    if (!RE.sha256.test(r.keyFingerprintSha256.toLowerCase())) continue;
    if (!RE.sha256.test(r.dangoScopeDigest) || !RE.sha256.test(r.dangoCaveatDigest)) continue;
    const iat = Date.parse(r.enrolledAt);
    const exp = Date.parse(r.expiresAt);
    if (!Number.isFinite(iat) || !Number.isFinite(exp) || !Number.isFinite(nowMs)) continue;
    if (nowMs < iat || nowMs >= exp) continue;
    if (mode === "forget-single" && targetControllerId && r.controllerId === targetControllerId) continue;
    activeFps.add(r.keyFingerprintSha256.toLowerCase());
  }
  const toUnpair: string[] = [];
  const preserved: string[] = [];
  for (const fp of pairedFingerprints) {
    const norm = fp.trim().toLowerCase();
    if (activeFps.has(norm)) preserved.push(fp);
    else toUnpair.push(fp);
  }
  if (preserved.length === 0) {
    return {
      fingerprintsToUnpair: [...pairedFingerprints],
      preservedEnrolledFingerprints: [],
      clearAllDebuggingKeys: true,
      preserveWirelessDebugging: false,
    };
  }
  return {
    fingerprintsToUnpair: toUnpair,
    preservedEnrolledFingerprints: preserved,
    clearAllDebuggingKeys: false,
    preserveWirelessDebugging: true,
  };
}

/** Function enrolled-controllers: lists owner-enrolled controller metadata (zero private keys). */
export function enrolledControllers(writer: Writer, deviceId: string) {
  const rows = [...(writer.journal.objects().get("EnrolledController")?.values() ?? [])]
    .filter((r) => r.deviceId === deviceId);
  return { deviceId, dangoWire: ENROLLED_CONTROLLER_DANGO_WIRE, controllers: rows };
}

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
const RE = {
  id: /^[a-z0-9][a-z0-9._-]{0,79}$/,
  sha256: /^[0-9a-f]{64}$/,
  endpoint: /^(\d{1,3}\.){3}\d{1,3}:\d{1,5}$/,
  text: /^[^\n\r]{1,500}$/,
  apkFile: /^\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\x00\r\n]{1,400}\.apk$/,
  absFile: /^\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\x00\r\n]{1,400}$/,
  remoteApk: /^\/(?!.*\.\.)[A-Za-z0-9_./+~=-]+$/,
};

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
/** Parameters of a Comet / adb / Updater action: procedure, keys, text, credential ref, or pinned APK inputs. */
export type ActionParams = {
  procedure?: string; keys?: string; text?: string; credentialRef?: string; parentRunId?: string; via?: "adb" | "comet"; expectBytes?: number;
  apk?: string; apkSha256?: string; expectedCertSha256?: string; ledgerPath?: string;
  allowLeaseWindow?: boolean; approvalRef?: string; stopAfterVerify?: boolean;
  triggerKey?: string;
  allowEnrollController?: boolean; controllerId?: string; keyFingerprintSha256?: string; expiresHours?: number;
  packageName?: string;
  cometTarget?: string;
  clickTarget?: string;
};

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
  comet?: "wake" | "key" | "type" | "click" | "procedure" | "pair";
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

/** After AgentLease.revoke() unpairs agents and disables Wireless debugging, a human re-enables and pairs locally. */
export function leaseRevokeRestorePlan(f: DeviceFacts, runId: string): HumanStep[] {
  return [{
    stepId: `${runId}.restore-wifi-adb-after-revoke`,
    instruction: "Open Settings > System > Developer options > Wireless debugging, turn it on, tap Pair device with pairing code, and pair this workstation locally without logging the 6-digit code. Leave the LAN cable unplugged.",
    precondition: "verify-agent-access-lease-window completed and AgentLease.revoke() cleared paired debugging keys and set adb_wifi_enabled=0.",
    completionSignal: { kind: "adb-mdns", match: f.deviceId },
    doNotUntil: { doNot: "plug in the LAN cable", until: "adb-mdns" },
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
  "comet-click": { effect: "state-changing", needs: ["comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "click" },
  "adb-key": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "any", otaWindow: "any", adb: "key" },
  "adb-type": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "any", otaWindow: "any", adb: "type" },
  "unlock-device": { effect: "state-changing", needs: ["wifi-adb", "wired-adb", "comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "procedure" },
  "enable-wireless-debugging": { effect: "state-changing", needs: ["comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "procedure" },
  // Ephemeral ADR-0093-safe pairing via Comet Q H.264 snapshot + macOS Vision OCR + stdin-only `adb pair` (AWAI-4349).
  "adb-pair-from-comet": { effect: "state-changing", needs: ["comet-hid"], removes: [], updateEngine: "any", otaWindow: "any", comet: "pair" },
  // The Updater's own screen: check, Download/Install on the single offer, OK, then its Reboot button (AWAI-4332).
  "updater-install": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: ["wifi-adb"], updateEngine: "idle", otaWindow: "open", plan: wirelessDebuggingPlan },
  // Taps the Updater's own Reboot button only once the screen explicitly reports pending reboot with enabled Reboot.
  "updater-reboot": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: ["wifi-adb"], updateEngine: "any", otaWindow: "any", plan: wirelessDebuggingPlan },
  // Agent access screen open/close/reopen verification, ADR-0093 redacted; never taps Turn on or Turn off (AWAI-4349, item 1328).
  "verify-agent-access-pairing": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "idle", otaWindow: "any" },
  // Owner-approval-gated single Turn on -> pairing code/mDNS + Layer B overlay -> Stop/revoke window (AWAI-4349 / AWAI-4477, item 1328 + 1317).
  "verify-agent-access-lease-window": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: ["wifi-adb"], updateEngine: "idle", otaWindow: "any", plan: leaseRevokeRestorePlan },
  // Owner-gated enrolled fleet controller pin with dango/caveat-wire-v1 metadata (AWAI-4581).
  "enroll-controller": { effect: "state-changing", needs: [], removes: [], updateEngine: "any", otaWindow: "any" },
  // Narrowing revocation of one enrolled controller (always agent-decided, never widens authority).
  "forget-enrolled-controller": { effect: "state-changing", needs: [], removes: [], updateEngine: "any", otaWindow: "any" },
  // Option A recovery (AWAI-4332): replace org.lineageos.updater in-place with a verified higher-versionCode platform APK, or remove its /data overlay.
  "install-updater-apk": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "idle", otaWindow: "any" },
  "uninstall-updater-update": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "idle", otaWindow: "any" },
  // Owner-approved (orca:item:1473#e25388) removal of the 4 retired /data/app *.osdk packages only.
  "uninstall-legacy-osdk-app": { effect: "state-changing", needs: ["wifi-adb", "wired-adb"], removes: [], updateEngine: "idle", otaWindow: "any" },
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
  requiresOwner: boolean; policyVersion: string;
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
export function receiptDigest(action: DeviceActionName, runId: string, f: DeviceFacts, steps: HumanStep[], params: ActionParams = {}, extraBound?: Record<string, unknown>): string {
  return sha256(extraBound === undefined
    ? { policy: DEVICE_OPS_POLICY, action, runId, facts: f, steps, params }
    : { policy: DEVICE_OPS_POLICY, action, runId, facts: f, steps, params, bound: extraBound });
}

/** Comet checks: the device is the one Comet Q is wired to, and every key / text / credential is in the procedure. */
function cometProblems(action: string, spec: Spec, f: DeviceFacts, p: ActionParams): string[] {
  const out: string[] = [];
  const target = p.cometTarget ?? COMET_Q.targetDeviceId;
  if (!RE.id.test(target) || f.deviceId !== target) out.push(`comet-target-mismatch:${f.deviceId}`);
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
  if (spec.comet === "click") {
    if (!p.clickTarget || !clickTargetAllowed(procedure, p.clickTarget)) out.push(`click-target-not-allowed:${p.clickTarget ?? ""}`);
  }
  if (spec.comet === "pair") {
    if (procedure !== "enable-wireless-debugging") out.push(`procedure-not-allowed:${procedure}`);
    if (p.triggerKey !== undefined && p.triggerKey !== "Enter" && p.triggerKey !== "Space") {
      out.push(`trigger-key-not-allowed:${p.triggerKey}`);
    }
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
export function validateAction(
  action: string, runId: string, f: DeviceFacts, now: string, mode: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE",
  receipt?: string, params: ActionParams = {}, extraReasons: string[] = [], extraBound?: Record<string, unknown>,
): Validation {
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
  if (spec.effect === "state-changing" && !spec.comet && !spec.adb && action !== "enroll-controller" && action !== "forget-enrolled-controller" && !fresh(f.readbackAt, now)) reasons.push("stale-or-missing-readback");
  if (spec.comet) reasons.push(...cometProblems(action, spec, f, params));
  else if (params.cometTarget !== undefined) reasons.push("comet-target-not-allowed");
  if (spec.adb) reasons.push(...adbProblems(spec, f, params));
  if (action === "updater-install" && !(Number.isSafeInteger(params.expectBytes) && Number(params.expectBytes) > 0)) reasons.push("expect-bytes-required");
  if (params.expectBytes !== undefined && action !== "updater-install") reasons.push("expect-bytes-not-allowed");
  if (params.via !== undefined && !(action === "unlock-device" && (params.via === "adb" || params.via === "comet"))) reasons.push(`via-not-allowed:${params.via}`);
  if (action === "install-updater-apk") {
    if (!params.apk || !RE.apkFile.test(params.apk)) reasons.push("apk-path-invalid");
    if (!params.apkSha256 || !RE.sha256.test(params.apkSha256)) reasons.push("apk-sha256-invalid");
    if (params.expectedCertSha256 !== undefined && !RE.sha256.test(params.expectedCertSha256)) reasons.push("expected-cert-sha256-invalid");
    if (params.ledgerPath !== undefined && !RE.absFile.test(params.ledgerPath)) reasons.push("ledger-path-invalid");
  } else if (params.apk !== undefined || params.apkSha256 !== undefined || params.expectedCertSha256 !== undefined || params.ledgerPath !== undefined) {
    reasons.push("updater-apk-params-not-allowed");
  }
  const requiresOwner = action === "verify-agent-access-lease-window" || action === "enroll-controller" || action === "uninstall-legacy-osdk-app";
  if (action === "uninstall-legacy-osdk-app") {
    if (!params.packageName || !(LEGACY_OSDK_PACKAGES as readonly string[]).includes(params.packageName)) {
      reasons.push(`legacy-osdk-package-not-allowed:${params.packageName ?? ""}`);
    }
    if (typeof params.approvalRef !== "string" || !params.approvalRef.trim() || !RE.text.test(params.approvalRef.trim())) {
      reasons.push("owner-approval-ref-required");
    }
  } else if (params.packageName !== undefined) {
    reasons.push("package-name-not-allowed");
  }
  if (action === "verify-agent-access-lease-window") {
    if (params.allowLeaseWindow !== true) reasons.push("allow-lease-window-required");
    if (typeof params.approvalRef !== "string" || !params.approvalRef.trim() || !RE.text.test(params.approvalRef.trim())) {
      reasons.push("owner-approval-ref-required");
    }
  } else if (params.allowLeaseWindow !== undefined || params.stopAfterVerify !== undefined) {
    reasons.push("lease-window-params-not-allowed");
  }
  if (params.triggerKey !== undefined && action !== "adb-pair-from-comet") {
    reasons.push("trigger-key-not-allowed");
  }
  if (action === "enroll-controller") {
    if (params.allowEnrollController !== true) reasons.push("allow-enroll-controller-required");
    if (typeof params.approvalRef !== "string" || !params.approvalRef.trim() || !RE.text.test(params.approvalRef.trim())) {
      reasons.push("owner-approval-ref-required");
    }
    if (!params.controllerId || !RE.id.test(params.controllerId)) reasons.push("controller-id-invalid");
    if (!params.keyFingerprintSha256 || !RE.sha256.test(params.keyFingerprintSha256.toLowerCase())) {
      reasons.push("key-fingerprint-sha256-invalid");
    }
    const hrs = params.expiresHours;
    if (typeof hrs !== "number" || !Number.isInteger(hrs) || hrs < 1 || hrs > MAX_CONTROLLER_TTL_HOURS) {
      reasons.push("expires-hours-invalid");
    }
  } else if (action === "forget-enrolled-controller") {
    if (!params.controllerId || !RE.id.test(params.controllerId)) reasons.push("controller-id-invalid");
    if (params.allowEnrollController !== undefined || params.keyFingerprintSha256 !== undefined || params.expiresHours !== undefined) {
      reasons.push("enroll-controller-params-not-allowed");
    }
  } else if (params.allowEnrollController !== undefined || params.controllerId !== undefined || params.keyFingerprintSha256 !== undefined || params.expiresHours !== undefined) {
    reasons.push("enroll-controller-params-not-allowed");
  }
  if (action !== "verify-agent-access-lease-window" && action !== "enroll-controller" && action !== "uninstall-legacy-osdk-app" && params.approvalRef !== undefined) {
    reasons.push("approval-ref-not-allowed");
  }
  if (spec.updateEngine === "idle" && f.updateEngineStatus !== "UPDATE_STATUS_IDLE") reasons.push(`update-engine-not-idle:${f.updateEngineStatus}`);
  if (spec.updateEngine === "idle-or-need-reboot" && !["UPDATE_STATUS_IDLE", "UPDATE_STATUS_UPDATED_NEED_REBOOT"].includes(f.updateEngineStatus)) {
    reasons.push(`update-engine-busy:${f.updateEngineStatus}`);
  }
  if (spec.otaWindow === "open" && f.otaWindowOpen !== true) reasons.push(`ota-window-not-open:${f.otaWindowOpen}`);
  // The Updater's WorkManager schedule lives in credential-encrypted storage: before the first unlock it has no job to run.
  if ((action === "trigger-ota-check" || action === "updater-install" || action === "updater-reboot" || action === "verify-agent-access-pairing" || action === "verify-agent-access-lease-window" || action === "install-updater-apk" || action === "uninstall-updater-update" || action === "uninstall-legacy-osdk-app") && f.userState !== "RUNNING_UNLOCKED") reasons.push(`user-not-unlocked:${f.userState}`);
  if (spec.fleetKind && !RE.id.test(f.unitId)) reasons.push("no-fleet-unit");
  reasons.push(...extraReasons);

  const remaining = paths.available.filter((k) => !spec.removes.includes(k));
  // A plan is needed only when no agent path survives; a confirmed wired adb or ATX path means no human step.
  const agentPathRemains = remaining.some((k) => k !== "pxe");
  const steps = spec.plan && !agentPathRemains ? spec.plan(f, runId) : [];
  reasons.push(...humanStepProblems(steps));
  if (spec.effect === "state-changing" && !agentPathRemains && action !== "enroll-controller" && action !== "forget-enrolled-controller" && !steps.some((s) => s.restoresControl)) reasons.push("control-path-loss-without-restore-step");

  const digest = receiptDigest(action as DeviceActionName, runId, f, steps, params, extraBound);
  if (mode === "VALIDATE_AND_EXECUTE" && receipt !== digest) reasons.push("validate-receipt-missing-or-stale");
  const decision = reasons.length ? "fail-closed-block" : mode === "VALIDATE_ONLY" ? "allow-validate-only" : "allow-execute";
  return { decision, reasons, receipt: digest, remainingControlPaths: remaining, humanSteps: steps, requiresOwner, policyVersion: DEVICE_OPS_POLICY.version };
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
  /** Returns to Home (KEYCODE_HOME only). */
  home(endpoint: string): void;
  sleep(ms: number): void;
  /** Read-only redacted state of network.awai.agentaccess (no pairing codes, IPs, ports or serials). */
  agentAccessState(endpoint: string, serialSha256: string): AgentAccessState;
  /** Wakes the display, refuses if the keyguard is showing, and opens AgentAccessActivity. */
  agentAccessOpen(endpoint: string): { ok: boolean; detail: string };
  /** `dumpsys user` state of user 0 (RUNNING_LOCKED, RUNNING_UNLOCKED, ...), read only. */
  userState(endpoint: string): { ok: boolean; state: string; detail: string };
  /** GPU renderer, encryption, ADB settings, Vulkan and the last WebGPU probe result, read only. */
  platformState(endpoint: string, now: string): PlatformState;
  /** `dumpsys window` keyguard and screen state, read only. */
  windowState(endpoint: string): WindowState;
  /** `input keyevent` with one allowlisted keycode (ADB_INPUT_KEYS). */
  inputKey(endpoint: string, keycode: AdbKey): { ok: boolean; detail: string };
  /** `input text` with a digits-only value (used only for a TestCredential value; never logged). */
  inputText(endpoint: string, value: string): { ok: boolean; detail: string };
  /** Inspect a local signed Updater APK (SHA-256, package, versionCode, apksigner verification and signer SHA-256). */
  inspectUpdaterApk(apkPath: string): LocalApkInfo;
  /** Inspect the installed org.lineageos.updater package on the device (active section only, plus signer SHA-256). */
  updaterPackageInfo(endpoint: string): InstalledUpdaterInfo;
  /** Install an already-verified Updater APK in-place via `adb install -r`. */
  installUpdaterApk(endpoint: string, apkPath: string): { ok: boolean; detail: string };
  /** Remove /data updates for org.lineageos.updater via `pm uninstall-system-updates org.lineageos.updater`. */
  uninstallUpdaterUpdate(endpoint: string): { ok: boolean; exitCode?: number; detail: string };
  /** Inspect one allowlisted legacy /data/app *.osdk package via `pm list packages -f <pkg>`. */
  legacyOsdkPackageInfo(endpoint: string, packageName: LegacyOsdkPackage): LegacyOsdkPackageInfo;
  /** Uninstall one allowlisted legacy /data/app *.osdk package via `adb uninstall <pkg>`. */
  uninstallLegacyOsdkApp(endpoint: string, packageName: LegacyOsdkPackage): { ok: boolean; detail: string };
  /** Read-only ADR-0093-safe ScreenNavigationService binding, hierarchy counts/packages, and permission audit (AWAI-4477). */
  screenNavState(endpoint: string): ScreenNavState;
  /** Pair with a device via `adb pair <endpoint>` reading the 6-digit code from stdin only (ADR-0093). */
  adbPair(endpoint: string, code: string): { ok: boolean; detail: string };
  /** Read-only redacted logcat diagnostics for AwaiAgentAccess / AdbDebuggingManager (ADR-0093). */
  agentAccessDiagnostics(endpoint: string): AgentAccessDiagnostics;
};

export type AgentAccessDiagnostics = {
  ok: boolean; totalLines: number; lines: string[]; detail: string; redaction: string;
};

export type LocalApkInfo = {
  ok: boolean; sha256?: string; packageName?: string; versionCode?: number;
  verified?: boolean; signerCount?: number; certSha256?: string; detail: string;
};
export type InstalledUpdaterInfo = {
  ok: boolean; installed: boolean; apkPath?: string; versionCode?: number; certSha256?: string;
  isUpdatedSystemApp: boolean; defaultToDeviceProtectedStorage: boolean; detail: string;
};

/** The Awai OS platform APK signer certificate SHA-256 used for org.lineageos.updater (AWAI-4332). */
export const UPDATER_PLATFORM_CERT_SHA256 = "f4387023c0e9c3bac91e0d74ae8b9ee72f9b84a6173011030bfe2aea634ac819";

/** Owner-approved (orca:item:1473#e25388) legacy /data/app *.osdk packages eligible for removal. */
export const LEGACY_OSDK_PACKAGES = [
  "network.awai.gaka.osdk",
  "network.awai.murakumo.osdk",
  "network.itonami.app.osdk",
  "network.itonami.dougaka.osdk",
] as const;
export type LegacyOsdkPackage = (typeof LEGACY_OSDK_PACKAGES)[number];
export type LegacyOsdkPackageInfo = {
  ok: boolean;
  packageName: LegacyOsdkPackage;
  installed: boolean;
  apkPath?: string;
  isDataApp: boolean;
  detail: string;
};

/** Parses `pm list packages -f <pkg>` using exact package-name equality only. */
export function parseLegacyOsdkPackageList(output: string, packageName: LegacyOsdkPackage): Omit<LegacyOsdkPackageInfo, "ok" | "detail"> {
  for (const raw of output.split(/\r?\n/)) {
    const m = /^package:(.+)=([^=\s]+)$/.exec(raw.trim());
    if (m && m[2] === packageName) {
      const apkPath = m[1];
      return { packageName, installed: true, apkPath, isDataApp: apkPath.startsWith("/data/app/") };
    }
  }
  return { packageName, installed: false, isDataApp: false };
}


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

/** Parses Android `TimeUtils.formatDuration` strings (`+15h31m32s796ms`, `+9h30m35s`, `+1d2h`, `-5m12s`, `+0`). */
export function parseJobDurationMs(raw: string): number | undefined {
  const s = raw.trim();
  if (!s || s === "none") return undefined;
  if (/^[+-]?0$/.test(s)) return 0;
  const m = /^([+-]?)(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+)s)?(?:(\d+)ms)?$/.exec(s);
  if (!m) return undefined;
  const [, sign, d, h, min, sec, ms] = m;
  if (!d && !h && !min && !sec && !ms) return undefined;
  const total = ((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(min ?? 0)) * 60_000
    + Number(sec ?? 0) * 1000
    + Number(ms ?? 0);
  return sign === "-" ? -total : total;
}

export function formatUtcHHMM(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export type OtaWindowResult = {
  open: boolean;
  blackoutUtc: string;
  source: "dynamic:updater-jobs" | "dynamic:any-job-imminent" | "static-fallback" | "invalid-now";
  scheduledAtUtc?: string;
  jobId?: number;
};

/**
 * Dynamic OTA blackout window: +/- `marginMinutes` around the live periodic UpdatesCheckWorker job's `earliest` run
 * time (closed on `[scheduled - margin, scheduled + margin)`). Falls back fail-closed to static `OTA_BLACKOUT_UTC`
 * when `updater-jobs` is unavailable, empty, or unparseable.
 */
export function computeOtaWindow(
  nowIso: string,
  jobs?: Pick<UpdaterJobs, "ok" | "rows" | "scheduledJobIds" | "earliest">,
  marginMinutes = 60,
): OtaWindowResult {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    return { open: false, blackoutUtc: "23:20-01:20", source: "invalid-now" };
  }
  const marginMs = marginMinutes * 60_000;
  const windowFor = (deltaMs: number, source: "dynamic:updater-jobs" | "dynamic:any-job-imminent", jobId?: number): OtaWindowResult => {
    const scheduledAtMs = nowMs + deltaMs;
    const startMs = scheduledAtMs - marginMs;
    const endMs = scheduledAtMs + marginMs;
    const open = !(nowMs >= startMs && nowMs < endMs);
    return {
      open,
      blackoutUtc: `${formatUtcHHMM(startMs)}-${formatUtcHHMM(endMs)}`,
      source,
      scheduledAtUtc: new Date(scheduledAtMs).toISOString(),
      ...(jobId !== undefined && Number.isSafeInteger(jobId) ? { jobId } : {}),
    };
  };
  if (jobs?.ok && jobs.earliest) {
    const keys = Object.keys(jobs.earliest);
    if (jobs.rows.length > 0) {
      const pick = pickUpdaterCheckJob(jobs.rows, jobs.scheduledJobIds);
      if (pick.ok) {
        const raw = jobs.earliest[String(pick.jobId)];
        const deltaMs = raw !== undefined ? parseJobDurationMs(raw) : undefined;
        if (deltaMs !== undefined) return windowFor(deltaMs, "dynamic:updater-jobs", pick.jobId);
      }
    } else if (keys.length === 1) {
      const onlyKey = keys[0];
      const deltaMs = parseJobDurationMs(jobs.earliest[onlyKey]);
      if (deltaMs !== undefined) {
        return windowFor(deltaMs, "dynamic:updater-jobs", /^\d+$/.test(onlyKey) ? Number(onlyKey) : undefined);
      }
    }
    if (keys.length > 0) {
      for (const key of keys) {
        const deltaMs = parseJobDurationMs(jobs.earliest[key]);
        if (deltaMs === undefined) continue;
        const scheduledAtMs = nowMs + deltaMs;
        const startMs = scheduledAtMs - marginMs;
        const endMs = scheduledAtMs + marginMs;
        if (nowMs >= startMs && nowMs < endMs) {
          return {
            open: false,
            blackoutUtc: `${formatUtcHHMM(startMs)}-${formatUtcHHMM(endMs)}`,
            source: "dynamic:any-job-imminent",
            scheduledAtUtc: new Date(scheduledAtMs).toISOString(),
            ...(/^\d+$/.test(key) ? { jobId: Number(key) } : {}),
          };
        }
      }
    }
  }
  return { open: otaWindowOpenAt(nowIso), blackoutUtc: "23:20-01:20", source: "static-fallback" };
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

export type UiNode = { text: string; desc: string; x: number; y: number; enabled?: boolean; clickable?: boolean };

/** uiautomator XML: the nodes with a text or description and their centre. Propagates ancestor enabled="false" (Compose buttons). */
export function parseUiNodes(xml: string): UiNode[] {
  const out: UiNode[] = [];
  const enabledStack: boolean[] = [];
  const unescape = (v: string) => v.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");
  for (const m of xml.matchAll(/<(\/)?node\b([^>]*?)(\/)?>/g)) {
    if (m[1]) { enabledStack.pop(); continue; }
    const attr = Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], unescape(a[2])]));
    const selfEnabled = attr.enabled === "false" ? false : attr.enabled === "true" ? true : undefined;
    const effectiveEnabled = enabledStack.includes(false) ? false : selfEnabled;
    if (!m[3]) enabledStack.push(effectiveEnabled ?? true);
    const b = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(attr.bounds ?? "");
    if (!b || (!attr.text && !attr["content-desc"])) continue;
    const node: UiNode = { text: attr.text ?? "", desc: attr["content-desc"] ?? "", x: (Number(b[1]) + Number(b[3])) >> 1, y: (Number(b[2]) + Number(b[4])) >> 1 };
    if (effectiveEnabled !== undefined) node.enabled = effectiveEnabled;
    if (attr.clickable === "true" || attr.clickable === "false") node.clickable = attr.clickable === "true";
    out.push(node);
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
  error: [
    "Install error", "インストールエラー",
    "The update check failed. Try again later.", "アップデートの確認に失敗しました。後でもう一度お試しください。",
    "Download failed", "ダウンロードに失敗しました",
    "Verification failed", "検証に失敗しました",
  ],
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

/** `aapt2 dump badging` package name and versionCode parser. */
export function parseAapt2Badging(output: string): { packageName?: string; versionCode?: number } {
  const m = /^package:\s+name='([^']+)'\s+versionCode='(\d+)'/m.exec(output);
  if (!m) return {};
  const vc = Number(m[2]);
  return { packageName: m[1], ...(Number.isSafeInteger(vc) && vc > 0 ? { versionCode: vc } : {}) };
}

/** `apksigner verify --print-certs -v` parser: requires Verifies and exactly one SHA-256 signer certificate. */
export function parseApksignerCerts(output: string): { verified: boolean; signerCount: number; certSha256?: string } {
  const verified = /^Verifies\s*$/m.test(output);
  const declared = /^Number of signers:\s*(\d+)\s*$/m.exec(output);
  const certs = [...output.matchAll(/^Signer #\d+ certificate SHA-256 digest:\s*([0-9a-fA-F]{64})\s*$/gm)].map((m) => m[1].toLowerCase());
  const signerCount = declared ? Number(declared[1]) : certs.length;
  const certSha256 = verified && signerCount === 1 && certs.length === 1 ? certs[0] : undefined;
  return { verified, signerCount, ...(certSha256 ? { certSha256 } : {}) };
}

/** Parses `dumpsys package org.lineageos.updater` active section only (stops before `Hidden system packages:`). */
export function parseInstalledUpdaterPackage(pkgDump: string, pmPath: string): Omit<InstalledUpdaterInfo, "ok" | "certSha256" | "detail"> {
  const activeDump = pkgDump.split(/^Hidden system packages:/m)[0] ?? "";
  const apkPath = /^package:(\S+)/m.exec(pmPath.trim())?.[1];
  const installed = Boolean(apkPath) || activeDump.includes(`Package [${UPDATER_PACKAGE}]`);
  const vcMatch = /versionCode=(\d+)/.exec(activeDump);
  const versionCode = vcMatch ? Number(vcMatch[1]) : undefined;
  const isUpdatedSystemApp = Boolean(apkPath?.startsWith("/data/app/")) || /\bUPDATED_SYSTEM_APP\b/.test(activeDump);
  const defaultToDeviceProtectedStorage = /\bDEFAULT_TO_DEVICE_PROTECTED_STORAGE\b/.test(activeDump);
  return {
    installed,
    ...(apkPath ? { apkPath } : {}),
    ...(versionCode !== undefined && Number.isSafeInteger(versionCode) && versionCode > 0 ? { versionCode } : {}),
    isUpdatedSystemApp,
    defaultToDeviceProtectedStorage,
  };
}

/** Verifies the delegated-signing hash chain and matches one production platform-apk entry for org.lineageos.updater. */
export function verifyUpdaterLedger(raw: Buffer, expected: { sha256: string; versionCode: number }): { ok: boolean; ledgerLine?: number; detail: string } {
  if (!RE.sha256.test(expected.sha256) || !Number.isSafeInteger(expected.versionCode) || expected.versionCode <= 0) {
    return { ok: false, detail: "invalid-expected-apk-pin" };
  }
  const lines: Buffer[] = [];
  for (let start = 0, i = raw.indexOf(10); start < raw.length; i = raw.indexOf(10, start)) {
    const end = i < 0 ? raw.length : i;
    if (end > start) lines.push(raw.subarray(start, end));
    if (i < 0) break;
    start = end + 1;
  }
  let previous = "0".repeat(64);
  let matched: number | undefined;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const buf = lines[idx];
    let entry: Record<string, unknown>;
    try { entry = JSON.parse(buf.toString("utf8")) as Record<string, unknown>; } catch { return { ok: false, detail: `ledger-corrupt-json:${idx + 1}` }; }
    if (entry.n !== idx + 1 || entry.previous !== previous) return { ok: false, detail: `ledger-chain-broken:${idx + 1}` };
    if (entry.stream === undefined
      && entry.key === "platform-apk"
      && entry.kind === "apk"
      && entry.package === UPDATER_PACKAGE
      && entry.signature_sha256 === expected.sha256
      && entry.build === expected.versionCode) {
      matched = idx + 1;
    }
    previous = createHash("sha256").update(buf).digest("hex");
  }
  return matched !== undefined
    ? { ok: true, ledgerLine: matched, detail: `ledger #${matched} matches ${UPDATER_PACKAGE} vc=${expected.versionCode}` }
    : { ok: false, detail: `no-ledger-entry:${UPDATER_PACKAGE}:vc=${expected.versionCode}` };
}

function resolveBuildTool(name: "aapt2" | "apksigner"): string {
  const envDir = process.env.ANDROID_BUILD_TOOLS;
  if (envDir && existsSync(path.join(envDir, name))) return path.join(envDir, name);
  const sdkRoot = path.join(homedir(), "Library/Android/sdk/build-tools");
  if (existsSync(sdkRoot)) {
    const versions = readdirSync(sdkRoot).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      const candidate = path.join(sdkRoot, v, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return name;
}

const adbBin = () => process.env.AWAI_ADB || "adb";
const adb = (args: string[], timeout = 30_000) => execFileSync(adbBin(), args, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });

const PAIR_REDACTION = "ADR-0093: no pairing code, code hash, IP, port, serial or screenshot retained";
const DIAG_REDACTION = "ADR-0093: 6-digit codes, IPv4 addresses, non-zero ports and tokens redacted";

/** Redacts 6-digit codes, IPv4[:port], ports, long hex digests, and tokens from diagnostic or adb lines (ADR-0093). */
export function redactSensitiveLogLine(line: string): string {
  return line
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, "[REDACTED_ADDR]")
    .replace(/\bport([=:\s]+)([1-9]\d{3,4})\b/gi, "port$1[REDACTED_PORT]")
    .replace(/\b\d{6}\b/g, "[REDACTED_6DIGIT]")
    .replace(/\b[0-9a-f]{20,}\b/gi, "[REDACTED_HEX]")
    .replace(/[A-Za-z0-9+/=_-]{32,}/g, "[REDACTED_TOKEN]");
}

/**
 * Extracts a 6-digit pairing code and dialog flags from OCR lines in memory only (ADR-0093).
 * Never returns raw OCR text.
 */
export function extractPairingCodeFromLines(lines: string[]): {
  code?: string; hasPairingContext: boolean; hasWifiConsentDialog: boolean; lineCount: number;
} {
  const cleaned = lines.map((l) => l.trim()).filter(Boolean);
  let code: string | undefined;
  for (const l of cleaned) {
    if (/^\d{6}$/.test(l)) { code = l; break; }
  }
  if (!code) {
    for (const l of cleaned) {
      const m = /^(\d(?:\s*\d){5})$/.exec(l);
      if (m) { code = m[1].replace(/\s+/g, ""); break; }
    }
  }
  if (!code) {
    for (const l of cleaned) {
      const m = /\badb\s+pair\s+\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}\s+(\d{6})\b/.exec(l);
      if (m) { code = m[1]; break; }
    }
  }
  const joined = cleaned.join("\n");
  const hasPairingContext = /Pairing code|ペア設定コード|Wi-Fi pairing code|adb pair|ペア設定/i.test(joined);
  const hasWifiConsentDialog = /Allow wireless debugging|このネットワークでワイヤレス|常に許可/i.test(joined);
  return { ...(code ? { code } : {}), hasPairingContext, hasWifiConsentDialog, lineCount: cleaned.length };
}

const VISION_OCR_SWIFT = String.raw`
import Foundation
import Vision
import ImageIO
let path = CommandLine.arguments[1]
let url = URL(fileURLWithPath: path)
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
  fputs("vision:image-unreadable\n", stderr)
  exit(2)
}
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.recognitionLanguages = ["ja-JP", "en-US"]
req.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
for obs in req.results ?? [] {
  if let s = obs.topCandidates(1).first?.string { print(s) }
}
`;

function recognizeTextWithVision(filePath: string): string[] {
  const out = execFileSync("/usr/bin/swift", ["-e", VISION_OCR_SWIFT, filePath], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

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


export const AGENT_ACCESS_PACKAGE = "network.awai.agentaccess";
export const AGENT_ACCESS_ACTIVITY = "network.awai.agentaccess/.AgentAccessActivity";
export const AGENT_ACCESS_LEASE_SERVICE = "network.awai.agentaccess/.LeaseOverlayService";
export const AGENT_ACCESS_SETTINGS_ACTION = "com.android.settings.action.EXTRA_SETTINGS";
export const AGENT_ACCESS_PERMISSIONS = [
  "MANAGE_DEBUGGING",
  "WRITE_SECURE_SETTINGS",
  "USE_EXACT_ALARM",
  "HIDE_OVERLAY_WINDOWS",
  "POST_NOTIFICATIONS",
  "RECEIVE_BOOT_COMPLETED",
] as const;

export type AgentAccessStatusKind =
  | "on-lease"
  | "on-no-lease"
  | "on-legacy-no-lease"
  | "off"
  | "paired"
  | "no-network"
  | "failed"
  | "unknown";

export type AgentAccessState = {
  ok: boolean;
  installed: boolean;
  apkPath?: string;
  versionCode?: string;
  hasAgentAccessActivity: boolean;
  hasLeaseOverlayService: boolean;
  hasLeaseReceiver: boolean;
  settingsTileResolves: boolean;
  grantedPermissions: Record<string, boolean>;
  adbWifiEnabled: boolean | "unknown";
  developmentSettingsEnabled: boolean | "unknown";
  leaseServiceRunning: boolean;
  leaseActive: boolean;
  overlayState?: string;
  remainingMs?: number;
  lastEndReason?: string;
  consentVisible?: boolean;
  canDrawOverlays?: boolean;
  leaseNotificationPresent?: boolean;
  enrolledControllerCount?: number;
  escX2Armed?: boolean;
  auditEntryCount?: number;
  lastAuditReceiptSha256?: string;
  mdnsConnectPresent: boolean;
  mdnsPairingPresent: boolean;
  detail: string;
};

export type AgentAccessUiSummary = {
  titlePresent: boolean;
  statusKind: AgentAccessStatusKind;
  leaseRemainingShown: boolean;
  pairingCodeLabelPresent: boolean;
  pairingCodePresent: boolean;
  pairingCodeDigits: number;
  pairingAddressFormatValid: boolean;
  connectAddressFormatValid: boolean;
  pairCommandFormatValid: boolean;
  pairCommandMatchesCode: boolean;
  connectCommandFormatValid: boolean;
  pairingStarting: boolean;
  pairingFailedOrUnavailable: boolean;
  buttons: { close: boolean; notNow: boolean; turnOn: boolean; turnOff: boolean; newCode: boolean };
};

export type ParsedAgentAccessUi = {
  summary: AgentAccessUiSummary;
  closeButton?: { x: number; y: number };
  turnOnButton?: { x: number; y: number };
  turnOffButton?: { x: number; y: number };
  newCodeButton?: { x: number; y: number };
  /** In-memory only for open1 vs open2 comparison; never returned, logged, hashed or persisted (ADR-0093). */
  rawCode?: string;
  /** In-memory only for open1 vs open2 comparison; never returned, logged, hashed or persisted (ADR-0093). */
  rawPairingPort?: string;
};

const AGENT_ACCESS_STRINGS = {
  title: ["Agent access", "エージェントのアクセス"],
  statusOn: ["On. Agents can pair with the code below.", "オン。下のコードでエージェントをペア設定できます。"],
  statusOff: ["Off. No agent can connect.", "オフ。どのエージェントも接続できません。"],
  statusPaired: ["An agent paired.", "エージェントがペア設定されました。"],
  statusNoNetwork: ["Connect to Wi-Fi or Ethernet first.", "先に Wi-Fi か有線 LAN に接続してください。"],
  statusFailed: ["Could not turn on agent access.", "エージェントのアクセスをオンにできませんでした。"],
  statusOnNoLease: [
    "On, with no time limit. Press Turn on to start a 30-minute session and show a pairing code.",
    "オン (時間制限なし)。オンにする を押すと 30 分のアクセスを始めて、ペア設定コードを表示します。",
  ],
  leaseRemaining: [/^(?:Ends in \d+ min|あと \d+ 分で終了)$/],
  pairingCodeLabel: ["Pairing code", "ペア設定コード"],
  pairingStarting: ["Starting pairing…", "ペア設定を開始しています…"],
  pairingFailedOrUnavailable: [
    "Pairing did not complete. Press New code to try again.",
    "Pairing could not start. Press New code to try again.",
    "ペア設定できませんでした。新しいコード を押してやり直してください。",
    "ペア設定を開始できませんでした。新しいコード を押してやり直してください。",
  ],
  close: ["Close", "閉じる"],
  notNow: ["Not now", "今はしない"],
  turnOn: ["Turn on", "オンにする"],
  turnOff: ["Turn off and forget agents", "オフにしてエージェントを削除"],
  newCode: ["New code", "新しいコード"],
  leaseOn: ["Agent access is on", "エージェントのアクセス オン"],
  leaseStop: ["Stop", "停止"],
  wifiConsentAllow: ["Allow", "許可", "OK"],
} as const;

export function isValidIpv4Port(value: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/.exec(value.trim());
  if (!m) return false;
  for (let i = 1; i <= 4; i += 1) if (Number(m[i]) > 255) return false;
  const port = Number(m[5]);
  return port >= 1 && port <= 65535;
}

/** Parses package metadata for network.awai.agentaccess without exposing keys, codes or addresses. */
export function parseAgentAccessPackage(pkgDump: string, pmPath: string, queryOut: string) {
  const apkPath = /^package:(\S+)/m.exec(pmPath.trim())?.[1];
  const installed = Boolean(apkPath) || pkgDump.includes(`Package [${AGENT_ACCESS_PACKAGE}]`);
  const versionCode = /versionCode=(\d+)/.exec(pkgDump)?.[1];
  const grantedPermissions: Record<string, boolean> = {};
  for (const perm of AGENT_ACCESS_PERMISSIONS) {
    grantedPermissions[perm] = new RegExp(`android\\.permission\\.${perm}:\\s*granted=true`).test(pkgDump);
  }
  return {
    installed,
    ...(apkPath ? { apkPath } : {}),
    ...(versionCode ? { versionCode } : {}),
    hasAgentAccessActivity: pkgDump.includes("AgentAccessActivity"),
    hasLeaseOverlayService: pkgDump.includes("LeaseOverlayService"),
    hasLeaseReceiver: pkgDump.includes("LeaseReceiver"),
    settingsTileResolves: queryOut.includes(`${AGENT_ACCESS_PACKAGE}/.AgentAccessActivity`)
      || queryOut.includes(`${AGENT_ACCESS_PACKAGE}/${AGENT_ACCESS_PACKAGE}.AgentAccessActivity`),
    grantedPermissions,
  };
}

/** Parses `dumpsys activity service network.awai.agentaccess/.LeaseOverlayService` (schema awai.agent-lease-readback.v1). */
export function parseLeaseOverlayDump(dump: string): {
  serviceRunning: boolean; leaseActive: boolean; overlayState?: string; wirelessDebugging?: boolean;
  remainingMs?: number; lastEndReason?: string; consentVisible?: boolean; canDrawOverlays?: boolean;
  enrolledControllerCount?: number; escX2Armed?: boolean; auditEntryCount?: number; lastAuditReceiptSha256?: string;
} {
  if (!dump.trim() || /No services match:/i.test(dump)) return { serviceRunning: false, leaseActive: false };
  const serviceRunning = /ServiceRecord\{[^}]*LeaseOverlayService/.test(dump) || /schema=awai\.agent-lease-readback\.v1/.test(dump);
  const leaseActive = /^\s*leaseActive=true\s*$/m.test(dump);
  const overlayState = /^\s*overlay=([a-z0-9-]+)\s*$/m.exec(dump)?.[1];
  const wd = /^\s*wirelessDebugging=(\d+)\s*$/m.exec(dump)?.[1];
  const rem = /^\s*remainingMs=(\d+)\s*$/m.exec(dump)?.[1];
  const lastEndReason = /^\s*lastEndReason=([a-z0-9_-]+)\s*$/m.exec(dump)?.[1];
  const consent = /^\s*consentVisible=(true|false)\s*$/m.exec(dump)?.[1];
  const canDraw = /^\s*canDrawOverlays=(true|false)\s*$/m.exec(dump)?.[1];
  const enrolledCount = /^\s*enrolledControllerCount=(\d+)\s*$/m.exec(dump)?.[1];
  const escX2Armed = /^\s*escX2Armed=(true|false)\s*$/m.exec(dump)?.[1];
  const auditCount = /^\s*auditEntryCount=(\d+)\s*$/m.exec(dump)?.[1];
  const lastAuditHash = /^\s*lastAuditReceiptSha256=([0-9a-f]{64})\s*$/m.exec(dump)?.[1];
  return {
    serviceRunning,
    leaseActive,
    ...(overlayState ? { overlayState } : {}),
    ...(wd !== undefined ? { wirelessDebugging: wd === "1" } : {}),
    ...(rem !== undefined ? { remainingMs: Number(rem) } : {}),
    ...(lastEndReason ? { lastEndReason } : {}),
    ...(consent !== undefined ? { consentVisible: consent === "true" } : {}),
    ...(canDraw !== undefined ? { canDrawOverlays: canDraw === "true" } : {}),
    ...(enrolledCount !== undefined ? { enrolledControllerCount: Number(enrolledCount) } : {}),
    ...(escX2Armed !== undefined ? { escX2Armed: escX2Armed === "true" } : {}),
    ...(auditCount !== undefined ? { auditEntryCount: Number(auditCount) } : {}),
    ...(lastAuditHash ? { lastAuditReceiptSha256: lastAuditHash } : {}),
  };
}

/** Checks `dumpsys notification` for the ongoing AwaiAgentAccess lease notification (boolean only; zero content). */
export function hasAgentAccessLeaseNotification(notifDump: string): boolean {
  for (const line of notifDump.split(/\r?\n/)) {
    if (!line.includes(`pkg=${AGENT_ACCESS_PACKAGE} `)) continue;
    if (line.includes("channel=agent_lease") || /\bid=4477\b/.test(line)) return true;
  }
  return false;
}

/** Detects the Layer B red overlay bar and its Stop button on Home without exposing any Home screen text (ADR-0093). */
export function parseLeaseOverlayBar(nodes: UiNode[]): { barPresent: boolean; stopButton?: { x: number; y: number } } {
  const barPresent = nodes.some((n) => (AGENT_ACCESS_STRINGS.leaseOn as readonly string[]).some((prefix) => n.text.includes(prefix) || n.desc.includes(prefix)));
  if (!barPresent) return { barPresent: false };
  const stopNode = nodes.find((n) => (AGENT_ACCESS_STRINGS.leaseStop as readonly string[]).includes(n.text.trim()) || (AGENT_ACCESS_STRINGS.leaseStop as readonly string[]).includes(n.desc.trim()));
  return {
    barPresent: true,
    ...(stopNode ? { stopButton: { x: stopNode.x, y: stopNode.y } } : {}),
  };
}

/** Finds the Allow/OK button ONLY when a system Wi-Fi wireless debugging consent dialog replaces AgentAccessActivity. */
export function findWifiConsentAllowButton(nodes: UiNode[]): { x: number; y: number } | undefined {
  const onConsentDialog = nodes.some((n) => /wireless debugging|ワイヤレス\s*デバッグ/i.test(n.text) || /wireless debugging|ワイヤレス\s*デバッグ/i.test(n.desc));
  if (!onConsentDialog) return undefined;
  const isAgentAccess = nodes.some((n) => (AGENT_ACCESS_STRINGS.title as readonly string[]).includes(n.text.trim()));
  if (isAgentAccess) return undefined;
  const allowNode = nodes.find((n) => (AGENT_ACCESS_STRINGS.wifiConsentAllow as readonly string[]).includes(n.text.trim()) || (AGENT_ACCESS_STRINGS.wifiConsentAllow as readonly string[]).includes(n.desc.trim()));
  return allowNode ? { x: allowNode.x, y: allowNode.y } : undefined;
}

/** Parses AgentAccessActivity UI nodes (EN & JA) with ADR-0093 redaction; raw code/port stay in memory only. */
export function parseAgentAccessUi(nodes: UiNode[]): ParsedAgentAccessUi {
  const lines = nodes.flatMap((n) => n.text.split(/\r?\n/)).map((l) => l.trim()).filter(Boolean);
  const hasAny = (list: readonly string[]) => lines.some((l) => list.includes(l));
  const findButton = (list: readonly string[]) => nodes.find((n) => list.includes(n.text.trim()) || list.includes(n.desc.trim()));
  const hasButton = (list: readonly string[]) => Boolean(findButton(list));
  const closeNode = findButton(AGENT_ACCESS_STRINGS.close);
  const turnOnNode = findButton(AGENT_ACCESS_STRINGS.turnOn);
  const turnOffNode = findButton(AGENT_ACCESS_STRINGS.turnOff);
  const newCodeNode = findButton(AGENT_ACCESS_STRINGS.newCode);

  const titlePresent = hasAny(AGENT_ACCESS_STRINGS.title);
  const leaseRemainingShown = lines.some((l) => AGENT_ACCESS_STRINGS.leaseRemaining.some((re) => re.test(l)));
  let statusKind: AgentAccessStatusKind = "unknown";
  if (hasAny(AGENT_ACCESS_STRINGS.statusOnNoLease)) statusKind = "on-no-lease";
  else if (hasAny(AGENT_ACCESS_STRINGS.statusOn)) statusKind = leaseRemainingShown ? "on-lease" : "on-legacy-no-lease";
  else if (hasAny(AGENT_ACCESS_STRINGS.statusOff)) statusKind = "off";
  else if (hasAny(AGENT_ACCESS_STRINGS.statusPaired)) statusKind = "paired";
  else if (hasAny(AGENT_ACCESS_STRINGS.statusNoNetwork)) statusKind = "no-network";
  else if (hasAny(AGENT_ACCESS_STRINGS.statusFailed)) statusKind = "failed";

  const rawCode = lines.find((l) => /^\d{6}$/.test(l));
  let pairingAddressFormatValid = false;
  let connectAddressFormatValid = false;
  let pairCommandFormatValid = false;
  let pairCommandMatchesCode = false;
  let connectCommandFormatValid = false;
  let rawPairingPort: string | undefined;

  for (const line of lines) {
    const pm = /^(?:Pairing address|ペア設定のアドレス)[:：]\s*(\S+)$/.exec(line);
    if (pm && isValidIpv4Port(pm[1])) {
      pairingAddressFormatValid = true;
      rawPairingPort = pm[1].split(":")[1];
    }
    const cm = /^(?:Connect address|接続のアドレス)[:：]\s*(\S+)$/.exec(line);
    if (cm && isValidIpv4Port(cm[1])) connectAddressFormatValid = true;
    const pairCmd = /^adb pair (\S+) (\S+)$/.exec(line);
    if (pairCmd && isValidIpv4Port(pairCmd[1]) && /^\d{6}$/.test(pairCmd[2])) {
      pairCommandFormatValid = true;
      if (rawCode !== undefined && pairCmd[2] === rawCode) pairCommandMatchesCode = true;
    }
    const connCmd = /^adb connect (\S+)$/.exec(line);
    if (connCmd && isValidIpv4Port(connCmd[1])) connectCommandFormatValid = true;
  }

  return {
    summary: {
      titlePresent,
      statusKind,
      leaseRemainingShown,
      pairingCodeLabelPresent: hasAny(AGENT_ACCESS_STRINGS.pairingCodeLabel),
      pairingCodePresent: rawCode !== undefined,
      pairingCodeDigits: rawCode ? rawCode.length : 0,
      pairingAddressFormatValid,
      connectAddressFormatValid,
      pairCommandFormatValid,
      pairCommandMatchesCode,
      connectCommandFormatValid,
      pairingStarting: hasAny(AGENT_ACCESS_STRINGS.pairingStarting),
      pairingFailedOrUnavailable: hasAny(AGENT_ACCESS_STRINGS.pairingFailedOrUnavailable),
      buttons: {
        close: hasButton(AGENT_ACCESS_STRINGS.close),
        notNow: hasButton(AGENT_ACCESS_STRINGS.notNow),
        turnOn: hasButton(AGENT_ACCESS_STRINGS.turnOn),
        turnOff: hasButton(AGENT_ACCESS_STRINGS.turnOff),
        newCode: hasButton(AGENT_ACCESS_STRINGS.newCode),
      },
    },
    ...(closeNode ? { closeButton: { x: closeNode.x, y: closeNode.y } } : {}),
    ...(turnOnNode ? { turnOnButton: { x: turnOnNode.x, y: turnOnNode.y } } : {}),
    ...(turnOffNode ? { turnOffButton: { x: turnOffNode.x, y: turnOffNode.y } } : {}),
    ...(newCodeNode ? { newCodeButton: { x: newCodeNode.x, y: newCodeNode.y } } : {}),
    ...(rawCode !== undefined ? { rawCode } : {}),
    ...(rawPairingPort !== undefined ? { rawPairingPort } : {}),
  };
}

export type AccessibilityBindingState = {
  accessibilityEnabled: boolean;
  serviceEnabled: boolean;
  serviceBound: boolean;
  capabilities?: number;
};

export type RedactedHierarchySummary = {
  hierarchyAvailable: boolean;
  sensitiveScreenRedacted: boolean;
  nodeCount: number;
  clickableCount: number;
  packages: string[];
  redaction: string;
};

export type PackagePermissionAudit = {
  installed: boolean;
  versionCode?: string;
  firstInstallTime?: string;
  recordAudioGranted?: boolean;
  recordAudioFlags?: string;
  recordAudioAppOpMode?: string;
  postNotificationsRequested: boolean;
  postNotificationsGranted?: boolean;
  postNotificationsFlags?: string;
  postNotificationsAppOpMode?: string;
  systemAlertWindowAppOpMode?: string;
};

export type ScreenNavState = {
  ok: boolean;
  accessibility: AccessibilityBindingState;
  hierarchy: RedactedHierarchySummary;
  itonami: PackagePermissionAudit;
  agentAccess: PackagePermissionAudit;
  detail: string;
};

const SCREEN_NAV_SERVICE = "network.itonami.app/.ScreenNavigationService";
const SCREEN_NAV_SERVICE_FULL = "network.itonami.app/network.itonami.app.ScreenNavigationService";
const PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

function parseAppOpMode(out: string, op: string): string | undefined {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const exact = new RegExp(`^${op}:\\s*([a-z0-9_]+)\\b`, "i");
  for (const line of lines) {
    const m = exact.exec(line);
    if (m) return m[1].toLowerCase();
  }
  const uid = new RegExp(`^Uid mode:\\s*${op}:\\s*([a-z0-9_]+)\\b`, "i");
  for (const line of lines) {
    const m = uid.exec(line);
    if (m) return m[1].toLowerCase();
  }
  return undefined;
}

/** Parses accessibility enablement and binding for `network.itonami.app/.ScreenNavigationService` without screen text. */
export function parseAccessibilityBinding(enabledServices: string, enabledFlag: string, dump: string): AccessibilityBindingState {
  const accessibilityEnabled = enabledFlag.trim() === "1";
  const enabledList = enabledServices.trim();
  const serviceEnabled = enabledList.includes(SCREEN_NAV_SERVICE)
    || enabledList.includes(SCREEN_NAV_SERVICE_FULL)
    || dump.includes(SCREEN_NAV_SERVICE_FULL);
  const boundSection = /Bound services:\{([\s\S]*?)\n\s*(?:Enabled services:|Binding services:|Crashed services:|User state|$)/.exec(dump)?.[1]
    ?? /Bound services:\{([^\n]*)\}/.exec(dump)?.[1]
    ?? "";
  const serviceBound = /Service\[.*?(?:Itonami|ScreenNavigationService)/.test(boundSection);
  const capMatch = /Service\[(?:(?!Service\[).)*?(?:Itonami|ScreenNavigationService)(?:(?!Service\[).)*?capabilities=(\d+)/.exec(boundSection);
  const capabilities = capMatch ? Number(capMatch[1]) : undefined;
  return {
    accessibilityEnabled,
    serviceEnabled,
    serviceBound,
    ...(capabilities !== undefined && Number.isFinite(capabilities) ? { capabilities } : {}),
  };
}

/**
 * ADR-0093-safe uiautomator hierarchy summary: counts nodes/clickables and unique package names only.
 * Never returns text, content-desc, resource-id, or bounds. Redacts completely if Agent access / pairing markers appear.
 */
export function parseRedactedHierarchySummary(xml: string): RedactedHierarchySummary {
  if (!xml.trim() || !xml.includes("<hierarchy")) {
    return {
      hierarchyAvailable: false,
      sensitiveScreenRedacted: false,
      nodeCount: 0,
      clickableCount: 0,
      packages: [],
      redaction: "ADR-0093: node counts and package names only; no text/desc/ids/bounds",
    };
  }
  if (xml.includes(AGENT_ACCESS_PACKAGE) || SENSITIVE_SCREEN_RE.test(xml)) {
    return {
      hierarchyAvailable: true,
      sensitiveScreenRedacted: true,
      nodeCount: 0,
      clickableCount: 0,
      packages: xml.includes(AGENT_ACCESS_PACKAGE) ? [AGENT_ACCESS_PACKAGE] : [],
      redaction: "ADR-0093: sensitive screen redacted",
    };
  }
  let nodeCount = 0;
  let clickableCount = 0;
  const packages = new Set<string>();
  for (const m of xml.matchAll(/<node\b([^>]*?)(\/)?>/g)) {
    nodeCount += 1;
    const attrs = m[1];
    if (/\bclickable="true"/.test(attrs)) clickableCount += 1;
    const pm = /\bpackage="([^"]+)"/.exec(attrs);
    if (pm && PACKAGE_NAME_RE.test(pm[1])) packages.add(pm[1]);
  }
  return {
    hierarchyAvailable: true,
    sensitiveScreenRedacted: false,
    nodeCount,
    clickableCount,
    packages: [...packages].sort(),
    redaction: "ADR-0093: node counts and package names only; no text/desc/ids/bounds",
  };
}

/** Parses runtime permission and app-op audit fields for one package without leaking user data or secrets. */
export function parsePackagePermissionAudit(
  pkgName: string,
  pkgDump: string,
  recordAudioAppOp: string,
  postNotifAppOp: string,
  overlayAppOp: string,
): PackagePermissionAudit {
  const activeDump = pkgDump.split(/^Hidden system packages:/m)[0] ?? "";
  const installed = activeDump.includes(`Package [${pkgName}]`);
  const versionCode = /versionCode=(\d+)/.exec(activeDump)?.[1];
  const firstInstallTime = /firstInstallTime=([0-9-]+ [0-9:]+)/.exec(activeDump)?.[1];
  const permState = (perm: string) => {
    const m = new RegExp(`android\\.permission\\.${perm}:\\s*granted=(true|false)(?:,\\s*flags=\\[([^\\]]*)\\])?`).exec(activeDump);
    return m ? { granted: m[1] === "true", flags: m[2]?.trim() || undefined } : undefined;
  };
  const rec = permState("RECORD_AUDIO");
  const notif = permState("POST_NOTIFICATIONS");
  const postNotificationsRequested = /requested permissions:[\s\S]*?android\.permission\.POST_NOTIFICATIONS/.test(activeDump) || Boolean(notif);
  const recordAudioAppOpMode = parseAppOpMode(recordAudioAppOp, "RECORD_AUDIO");
  const postNotificationsAppOpMode = parseAppOpMode(postNotifAppOp, "POST_NOTIFICATION") ?? parseAppOpMode(postNotifAppOp, "POST_NOTIFICATIONS");
  const systemAlertWindowAppOpMode = parseAppOpMode(overlayAppOp, "SYSTEM_ALERT_WINDOW");
  return {
    installed,
    ...(versionCode ? { versionCode } : {}),
    ...(firstInstallTime ? { firstInstallTime } : {}),
    ...(rec ? { recordAudioGranted: rec.granted, ...(rec.flags ? { recordAudioFlags: rec.flags } : {}) } : {}),
    ...(recordAudioAppOpMode ? { recordAudioAppOpMode } : {}),
    postNotificationsRequested,
    ...(notif ? { postNotificationsGranted: notif.granted, ...(notif.flags ? { postNotificationsFlags: notif.flags } : {}) } : {}),
    ...(postNotificationsAppOpMode ? { postNotificationsAppOpMode } : {}),
    ...(systemAlertWindowAppOpMode ? { systemAlertWindowAppOpMode } : {}),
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
    adb(["-s", endpoint, "shell", "am", "start", "-W", "--activity-clear-top", "-n", `${UPDATER_PACKAGE}/.UpdatesActivity`]);
    return { ok: true, detail: "Updater open" };
  },
  uiNodes(endpoint) {
    if (!RE.endpoint.test(endpoint)) return [];
    const file = "/data/local/tmp/awai-updater-ui.xml";
    try {
      adb(["-s", endpoint, "shell", "uiautomator", "dump", file]);
      const xml = adb(["-s", endpoint, "shell", "cat", file]);
      return parseUiNodes(xml);
    } finally {
      try { adb(["-s", endpoint, "shell", "rm", "-f", file]); } catch { /* ignore cleanup error */ }
    }
  },
  tap(endpoint, x, y) {
    if (!RE.endpoint.test(endpoint) || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 10000 || y > 10000) throw new FleetError("INVALID_ARGUMENT", "tap");
    adb(["-s", endpoint, "shell", "input", "tap", String(x), String(y)]);
  },
  back(endpoint) {
    if (!RE.endpoint.test(endpoint)) throw new FleetError("INVALID_ARGUMENT", "back");
    adb(["-s", endpoint, "shell", "input", "keyevent", "KEYCODE_BACK"]);
  },
  home(endpoint) {
    if (!RE.endpoint.test(endpoint)) throw new FleetError("INVALID_ARGUMENT", "home");
    adb(["-s", endpoint, "shell", "input", "keyevent", "KEYCODE_HOME"]);
  },
  sleep(ms) {
    pause(ms);
  },
  agentAccessState(endpoint, serialSha256) {
    if (!RE.endpoint.test(endpoint)) {
      return {
        ok: false, installed: false, hasAgentAccessActivity: false, hasLeaseOverlayService: false, hasLeaseReceiver: false,
        settingsTileResolves: false, grantedPermissions: {}, adbWifiEnabled: "unknown", developmentSettingsEnabled: "unknown",
        leaseServiceRunning: false, leaseActive: false, mdnsConnectPresent: false, mdnsPairingPresent: false, detail: "endpoint",
      };
    }
    let shellOk = false;
    const sh = (...args: string[]) => {
      try {
        const out = adb(["-s", endpoint, "shell", ...args]);
        shellOk = true;
        return out;
      } catch {
        return "";
      }
    };
    const pmPath = sh("pm", "path", AGENT_ACCESS_PACKAGE);
    const pkgDump = sh("dumpsys", "package", AGENT_ACCESS_PACKAGE);
    const queryOut = sh("cmd", "package", "query-activities", "--brief", "-a", AGENT_ACCESS_SETTINGS_ACTION);
    const pkg = parseAgentAccessPackage(pkgDump, pmPath, queryOut);
    const lease = parseLeaseOverlayDump(sh("dumpsys", "activity", "service", AGENT_ACCESS_LEASE_SERVICE));
    const leaseNotificationPresent = hasAgentAccessLeaseNotification(sh("dumpsys", "notification"));
    const adbWifiRaw = sh("settings", "get", "global", "adb_wifi_enabled").trim();
    const devRaw = sh("settings", "get", "global", "development_settings_enabled").trim();
    const mdns = adbPort.mdnsServices();
    const mdnsConnectPresent = mdnsSeesDevice(mdns, serialSha256);
    const mdnsPairingPresent = Boolean(mdnsPairingEndpoint(mdns, serialSha256));
    if (!shellOk) {
      return {
        ok: false, installed: false, hasAgentAccessActivity: false, hasLeaseOverlayService: false, hasLeaseReceiver: false,
        settingsTileResolves: false, grantedPermissions: {}, adbWifiEnabled: "unknown", developmentSettingsEnabled: "unknown",
        leaseServiceRunning: false, leaseActive: false, leaseNotificationPresent: false,
        mdnsConnectPresent, mdnsPairingPresent, detail: "adb-shell-unreachable",
      };
    }
    return {
      ok: true,
      ...pkg,
      adbWifiEnabled: adbWifiRaw === "1" ? true : adbWifiRaw === "0" ? false : "unknown",
      developmentSettingsEnabled: devRaw === "1" ? true : devRaw === "0" ? false : "unknown",
      leaseServiceRunning: lease.serviceRunning,
      leaseActive: lease.leaseActive,
      ...(lease.overlayState ? { overlayState: lease.overlayState } : {}),
      ...(lease.remainingMs !== undefined ? { remainingMs: lease.remainingMs } : {}),
      ...(lease.lastEndReason ? { lastEndReason: lease.lastEndReason } : {}),
      ...(lease.consentVisible !== undefined ? { consentVisible: lease.consentVisible } : {}),
      ...(lease.canDrawOverlays !== undefined ? { canDrawOverlays: lease.canDrawOverlays } : {}),
      ...(lease.enrolledControllerCount !== undefined ? { enrolledControllerCount: lease.enrolledControllerCount } : {}),
      ...(lease.escX2Armed !== undefined ? { escX2Armed: lease.escX2Armed } : {}),
      ...(lease.auditEntryCount !== undefined ? { auditEntryCount: lease.auditEntryCount } : {}),
      ...(lease.lastAuditReceiptSha256 ? { lastAuditReceiptSha256: lease.lastAuditReceiptSha256 } : {}),
      leaseNotificationPresent,
      mdnsConnectPresent,
      mdnsPairingPresent,
      detail: `installed=${pkg.installed} tile=${pkg.settingsTileResolves} leaseActive=${lease.leaseActive} notif=${leaseNotificationPresent} mdnsConnect=${mdnsConnectPresent} mdnsPairing=${mdnsPairingPresent}`,
    };
  },
  agentAccessOpen(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, detail: "endpoint" };
    adb(["-s", endpoint, "shell", "input", "keyevent", "KEYCODE_WAKEUP"]);
    const w = parseWindowState(adb(["-s", endpoint, "shell", "dumpsys", "window"], 60_000));
    if (w.keyguardShowing !== false) return { ok: false, detail: `keyguard ${w.keyguardShowing}` };
    const out = adb(["-s", endpoint, "shell", "am", "start", "-W", "-a", AGENT_ACCESS_SETTINGS_ACTION, "-n", AGENT_ACCESS_ACTIVITY]);
    return { ok: !/Error:/i.test(out) && !/Exception/i.test(out), detail: "AgentAccessActivity open" };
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
  platformState(endpoint, now) {
    if (!RE.endpoint.test(endpoint)) throw new FleetError("INVALID_ARGUMENT", "endpoint");
    return platformState((...args) => adb(["-s", endpoint, "shell", ...args], 60_000), now);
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
  inspectUpdaterApk(apkPath) {
    if (!RE.apkFile.test(apkPath) || !existsSync(apkPath)) return { ok: false, detail: "apk-missing-or-invalid" };
    try {
      const digest = createHash("sha256").update(readFileSync(apkPath)).digest("hex");
      const aapt2 = resolveBuildTool("aapt2");
      const apksigner = resolveBuildTool("apksigner");
      const badging = execFileSync(aapt2, ["dump", "badging", apkPath], { encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
      const pkg = parseAapt2Badging(badging);
      const sigOut = execFileSync(apksigner, ["verify", "--print-certs", "-v", apkPath], { encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
      const sig = parseApksignerCerts(sigOut);
      return {
        ok: true, sha256: digest, ...pkg, ...sig,
        detail: `${pkg.packageName ?? "unknown"} vc=${pkg.versionCode ?? "?"} signers=${sig.signerCount} verified=${sig.verified}`,
      };
    } catch (e) {
      return { ok: false, detail: `inspect-failed:${(e as Error).message.slice(0, 200)}` };
    }
  },
  updaterPackageInfo(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, installed: false, isUpdatedSystemApp: false, defaultToDeviceProtectedStorage: false, detail: "endpoint" };
    try {
      const pmPath = adb(["-s", endpoint, "shell", "pm", "path", UPDATER_PACKAGE]);
      const pkgDump = adb(["-s", endpoint, "shell", "dumpsys", "package", UPDATER_PACKAGE]);
      const parsed = parseInstalledUpdaterPackage(pkgDump, pmPath);
      if (!parsed.installed || !parsed.apkPath) return { ok: true, ...parsed, detail: "not-installed" };
      if (!RE.remoteApk.test(parsed.apkPath)) return { ok: false, ...parsed, detail: `unexpected-apk-path:${parsed.apkPath}` };
      const tmp = mkdtempSync(path.join(tmpdir(), "awai-updater-cert-"));
      try {
        const local = path.join(tmp, "installed.apk");
        adb(["-s", endpoint, "pull", parsed.apkPath, local], 60_000);
        const apksigner = resolveBuildTool("apksigner");
        const sigOut = execFileSync(apksigner, ["verify", "--print-certs", "-v", local], { encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
        const sig = parseApksignerCerts(sigOut);
        if (!sig.verified || !sig.certSha256) {
          return { ok: false, ...parsed, detail: `installed-cert-unverified:signers=${sig.signerCount}` };
        }
        return {
          ok: true, ...parsed, certSha256: sig.certSha256,
          detail: `${UPDATER_PACKAGE} vc=${parsed.versionCode ?? "?"} updated=${parsed.isUpdatedSystemApp} de=${parsed.defaultToDeviceProtectedStorage} path=${parsed.apkPath}`,
        };
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    } catch (e) {
      return { ok: false, installed: false, isUpdatedSystemApp: false, defaultToDeviceProtectedStorage: false, detail: `package-info-failed:${(e as Error).message.slice(0, 200)}` };
    }
  },
  installUpdaterApk(endpoint, apkPath) {
    if (!RE.endpoint.test(endpoint) || !RE.apkFile.test(apkPath)) return { ok: false, detail: "endpoint-or-apk" };
    try {
      const out = adb(["-s", endpoint, "install", "-r", apkPath], 120_000).trim();
      return { ok: /\bSuccess\b/.test(out), detail: out.slice(0, 200) };
    } catch (e) {
      return { ok: false, detail: `adb-install-failed:${(e as Error).message.slice(0, 200)}` };
    }
  },
  uninstallUpdaterUpdate(endpoint) {
    if (!RE.endpoint.test(endpoint)) return { ok: false, detail: "endpoint" };
    try {
      const out = adb(["-s", endpoint, "shell", "pm", "uninstall-system-updates", UPDATER_PACKAGE], 60_000).trim();
      return { ok: !/\bFailure\b|\bError\b/i.test(out), exitCode: 0, detail: out.slice(0, 200) || "ok" };
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
      const msg = String(err.stderr || err.stdout || err.message || "").trim().slice(0, 200);
      return {
        ok: false,
        ...(typeof err.status === "number" ? { exitCode: err.status } : {}),
        detail: `uninstall-system-updates-failed:${msg}`,
      };
    }
  },
  legacyOsdkPackageInfo(endpoint, packageName) {
    if (!RE.endpoint.test(endpoint) || !(LEGACY_OSDK_PACKAGES as readonly string[]).includes(packageName)) {
      return { ok: false, packageName, installed: false, isDataApp: false, detail: "endpoint-or-package-not-allowed" };
    }
    try {
      const out = adb(["-s", endpoint, "shell", "pm", "list", "packages", "-f", packageName], 30_000);
      const parsed = parseLegacyOsdkPackageList(out, packageName);
      return {
        ok: true,
        ...parsed,
        detail: parsed.installed ? `${packageName} at ${parsed.apkPath} (isDataApp=${parsed.isDataApp})` : `${packageName} absent`,
      };
    } catch (e) {
      return { ok: false, packageName, installed: false, isDataApp: false, detail: `legacy-osdk-inspect-failed:${(e as Error).message.slice(0, 200)}` };
    }
  },
  uninstallLegacyOsdkApp(endpoint, packageName) {
    if (!RE.endpoint.test(endpoint) || !(LEGACY_OSDK_PACKAGES as readonly string[]).includes(packageName)) {
      return { ok: false, detail: "endpoint-or-package-not-allowed" };
    }
    try {
      const out = adb(["-s", endpoint, "uninstall", packageName], 60_000).trim();
      return { ok: /\bSuccess\b/.test(out), detail: out.slice(0, 200) };
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; message?: string };
      const msg = String(err.stderr || err.stdout || err.message || "").trim().slice(0, 200);
      return { ok: false, detail: `adb-uninstall-failed:${msg}` };
    }
  },
  screenNavState(endpoint) {
    const emptyAudit: PackagePermissionAudit = { installed: false, postNotificationsRequested: false };
    if (!RE.endpoint.test(endpoint)) {
      return {
        ok: false,
        accessibility: { accessibilityEnabled: false, serviceEnabled: false, serviceBound: false },
        hierarchy: parseRedactedHierarchySummary(""),
        itonami: emptyAudit,
        agentAccess: emptyAudit,
        detail: "endpoint",
      };
    }
    const sh = (...args: string[]) => {
      try { return adb(["-s", endpoint, "shell", ...args], 60_000); } catch { return ""; }
    };
    const accessibility = parseAccessibilityBinding(
      sh("settings", "get", "secure", "enabled_accessibility_services"),
      sh("settings", "get", "secure", "accessibility_enabled"),
      sh("dumpsys", "accessibility"),
    );
    const file = "/data/local/tmp/awai-screen-nav.xml";
    let xml = "";
    try {
      adb(["-s", endpoint, "shell", "uiautomator", "dump", file], 30_000);
      xml = adb(["-s", endpoint, "shell", "cat", file], 30_000);
    } catch {
      xml = "";
    } finally {
      try { adb(["-s", endpoint, "shell", "rm", "-f", file]); } catch { /* ignore cleanup error */ }
    }
    const hierarchy = parseRedactedHierarchySummary(xml);
    const itonami = parsePackagePermissionAudit(
      "network.itonami.app",
      sh("dumpsys", "package", "network.itonami.app"),
      sh("cmd", "appops", "get", "network.itonami.app", "RECORD_AUDIO"),
      sh("cmd", "appops", "get", "network.itonami.app", "POST_NOTIFICATION"),
      sh("cmd", "appops", "get", "network.itonami.app", "SYSTEM_ALERT_WINDOW"),
    );
    const agentAccess = parsePackagePermissionAudit(
      AGENT_ACCESS_PACKAGE,
      sh("dumpsys", "package", AGENT_ACCESS_PACKAGE),
      sh("cmd", "appops", "get", AGENT_ACCESS_PACKAGE, "RECORD_AUDIO"),
      sh("cmd", "appops", "get", AGENT_ACCESS_PACKAGE, "POST_NOTIFICATION"),
      sh("cmd", "appops", "get", AGENT_ACCESS_PACKAGE, "SYSTEM_ALERT_WINDOW"),
    );
    return {
      ok: true,
      accessibility,
      hierarchy,
      itonami,
      agentAccess,
      detail: `bound=${accessibility.serviceBound} caps=${accessibility.capabilities ?? "unknown"} hierarchy=${hierarchy.hierarchyAvailable} nodes=${hierarchy.nodeCount} redacted=${hierarchy.sensitiveScreenRedacted} itonamiMic=${itonami.recordAudioAppOpMode ?? "unknown"} aaOverlay=${agentAccess.systemAlertWindowAppOpMode ?? "unknown"}`,
    };
  },
  adbPair(endpoint, code) {
    if (!isValidIpv4Port(endpoint) || !/^\d{6}$/.test(code)) {
      return { ok: false, detail: "invalid-endpoint-or-code-shape" };
    }
    try {
      const out = execFileSync(adbBin(), ["pair", endpoint], {
        input: `${code}\n`,
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const safe = redactSensitiveLogLine(out.replaceAll(code, "[REDACTED_6DIGIT]")).trim().slice(0, 200);
      return { ok: /Successfully paired/i.test(out), detail: safe || "pair-no-output" };
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; message?: string };
      const raw = `${err.stdout ?? ""} ${err.stderr ?? ""} ${err.message ?? ""}`.replaceAll(code, "[REDACTED_6DIGIT]");
      return { ok: false, detail: `adb-pair-failed:${redactSensitiveLogLine(raw).trim().slice(0, 200)}` };
    }
  },
  agentAccessDiagnostics(endpoint) {
    if (!RE.endpoint.test(endpoint)) {
      return { ok: false, totalLines: 0, lines: [], detail: "endpoint", redaction: DIAG_REDACTION };
    }
    try {
      const raw = adb([
        "-s", endpoint, "logcat", "-d", "-t", "500", "-s",
        "AwaiAgentAccess:*", "AwaiAgentLease:*", "AdbDebuggingManager:*", "AdbService:*", "AndroidRuntime:E",
      ], 30_000);
      const allLines = raw.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).map(redactSensitiveLogLine);
      const lines = allLines.slice(-120);
      return {
        ok: true,
        totalLines: allLines.length,
        lines,
        detail: `redacted lines=${lines.length}/${allLines.length}`,
        redaction: DIAG_REDACTION,
      };
    } catch (e) {
      const msg = redactSensitiveLogLine(String((e as Error).message || "")).slice(0, 200);
      return { ok: false, totalLines: 0, lines: [], detail: `diagnostics-failed:${msg}`, redaction: DIAG_REDACTION };
    }
  },
};

/** The wifi-adb endpoint adb mDNS advertises for this device (serial compared by sha256 only). */
export function mdnsEndpoint(lines: string[], serialSha256: string, fallbackEndpoint?: string): string | undefined {
  const fallbackHost = fallbackEndpoint && RE.endpoint.test(fallbackEndpoint) && !fallbackEndpoint.startsWith("0.0.0.0:")
    ? fallbackEndpoint.split(":")[0]
    : undefined;
  let portFallback: string | undefined;
  for (const l of lines) {
    const m = /^adb-([A-Za-z0-9]+)-\S*\s+_adb-tls-connect\._tcp\.?\s+(\S+)/.exec(l.trim());
    if (m && sha256(m[1]) === serialSha256 && RE.endpoint.test(m[2])) {
      if (!m[2].startsWith("0.0.0.0:")) return m[2];
      if (fallbackHost) portFallback ??= `${fallbackHost}:${m[2].slice("0.0.0.0:".length)}`;
    }
  }
  return portFallback;
}

/** The pairing endpoint adb mDNS advertises for this device (serial compared by sha256 only). */
export function mdnsPairingEndpoint(lines: string[], serialSha256: string): string | undefined {
  if (!RE.sha256.test(serialSha256)) return undefined;
  for (const l of lines) {
    const m = /^adb-([A-Za-z0-9]+)-\S*\s+_adb-tls-pairing\._tcp\.?\s+(\S+)/.exec(l.trim());
    if (m && sha256(m[1]) === serialSha256 && isValidIpv4Port(m[2])) return m[2];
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
  /** Optional file reader for signing-ledger checks (tests inject an in-memory buffer). */
  readFile?: (filePath: string) => Buffer;
  /** Optional OCR callback for `adb-pair-from-comet` (defaults to macOS Vision OCR; tests pass a fake). */
  ocrLines?: (filePath: string) => string[];
};

type UpdaterPreflight = { reasons: string[]; bound?: Record<string, unknown>; local?: LocalApkInfo; installed?: InstalledUpdaterInfo; ledgerLine?: number; legacyInfo?: LegacyOsdkPackageInfo };

function legacyOsdkPreflight(ctx: DeviceOpsContext, facts: DeviceFacts, params: ActionParams): UpdaterPreflight {
  if (!params.packageName || !(LEGACY_OSDK_PACKAGES as readonly string[]).includes(params.packageName)) {
    return { reasons: [`legacy-osdk-package-not-allowed:${params.packageName ?? ""}`] };
  }
  const pkg = params.packageName as LegacyOsdkPackage;
  let endpoint: string;
  try { endpoint = endpointOf(facts, ["wired-adb", "wifi-adb"]); } catch { return { reasons: ["no-confirmed-adb-endpoint"] }; }
  const info = ctx.port.legacyOsdkPackageInfo(endpoint, pkg);
  if (!info.ok) return { reasons: [`legacy-osdk-inspect-failed:${info.detail}`], legacyInfo: info };
  if (info.installed && !info.isDataApp) {
    return { reasons: [`legacy-osdk-not-data-app:${info.apkPath ?? "unknown"}`], legacyInfo: info };
  }
  return {
    reasons: [],
    legacyInfo: info,
    bound: {
      packageName: info.packageName,
      installed: info.installed,
      apkPath: info.apkPath ?? null,
      isDataApp: info.isDataApp,
    },
  };
}

function updaterActionPreflight(ctx: DeviceOpsContext, action: string, facts: DeviceFacts, params: ActionParams): UpdaterPreflight {
  if (action !== "install-updater-apk" && action !== "uninstall-updater-update") return { reasons: [] };
  let endpoint: string;
  try { endpoint = endpointOf(facts, ["wired-adb", "wifi-adb"]); } catch { return { reasons: ["no-confirmed-adb-endpoint"] }; }
  const installed = ctx.port.updaterPackageInfo(endpoint);
  if (!installed.ok || !installed.installed) return { reasons: [`installed-updater-unavailable:${installed.detail}`], installed };
  if (action === "uninstall-updater-update") {
    return {
      reasons: [],
      installed,
      bound: {
        installedVersionCode: installed.versionCode ?? null,
        installedApkPath: installed.apkPath ?? null,
        isUpdatedSystemApp: installed.isUpdatedSystemApp,
      },
    };
  }
  const reasons: string[] = [];
  const local = ctx.port.inspectUpdaterApk(String(params.apk));
  if (!local.ok) reasons.push(`local-apk-unreadable:${local.detail}`);
  else {
    if (local.sha256 !== params.apkSha256) reasons.push(`apk-sha256-mismatch:${local.sha256 ?? "missing"}`);
    if (local.packageName !== UPDATER_PACKAGE) reasons.push(`apk-package-mismatch:${local.packageName ?? "missing"}`);
    if (!local.verified || local.signerCount !== 1 || !RE.sha256.test(local.certSha256 ?? "")) {
      reasons.push(`apk-signature-invalid:verified=${local.verified},signers=${local.signerCount}`);
    }
    if (!(Number.isSafeInteger(local.versionCode) && Number(local.versionCode) > 0)) reasons.push("apk-version-code-invalid");
    if (params.expectedCertSha256 !== undefined && local.certSha256 !== params.expectedCertSha256) {
      reasons.push(`apk-cert-pin-mismatch:${local.certSha256 ?? "missing"}`);
    }
  }
  if (!RE.sha256.test(installed.certSha256 ?? "")) reasons.push("installed-cert-missing");
  else if (local.certSha256 && installed.certSha256 !== local.certSha256) reasons.push("apk-cert-differs-from-installed");
  if (!(Number.isSafeInteger(installed.versionCode) && Number(installed.versionCode) > 0)) reasons.push("installed-version-code-missing");
  else if (local.versionCode !== undefined && local.versionCode <= installed.versionCode!) {
    reasons.push(`version-code-not-greater:${local.versionCode}<=${installed.versionCode}`);
  }
  let ledgerLine: number | undefined;
  if (params.ledgerPath && local.ok && local.sha256 && local.versionCode !== undefined) {
    try {
      const raw = (ctx.readFile ?? ((p: string) => readFileSync(p)))(params.ledgerPath);
      const check = verifyUpdaterLedger(raw, { sha256: local.sha256, versionCode: local.versionCode });
      if (!check.ok) reasons.push(check.detail);
      else ledgerLine = check.ledgerLine;
    } catch (e) {
      reasons.push(`ledger-unreadable:${(e as Error).message.slice(0, 120)}`);
    }
  }
  const bound: Record<string, unknown> = {
    apkSha256: local.sha256 ?? null,
    apkVersionCode: local.versionCode ?? null,
    apkCertSha256: local.certSha256 ?? null,
    installedVersionCode: installed.versionCode ?? null,
    installedCertSha256: installed.certSha256 ?? null,
    installedApkPath: installed.apkPath ?? null,
    ...(ledgerLine !== undefined ? { ledgerLine } : {}),
  };
  return { reasons, bound, local, installed, ledgerLine };
}

const nowOf = (ctx: DeviceOpsContext) => (ctx.now ?? (() => new Date().toISOString()))();

/** VALIDATE_ONLY: records the run (validated or refused) and returns its receipt. */
export async function validate(ctx: DeviceOpsContext, action: string, deviceId: string, opts: { runId?: string; issueKey?: string; params?: ActionParams } = {}) {
  const now = nowOf(ctx);
  const runId = opts.runId ?? `${action}.${deviceId}.${now.replace(/[^0-9]/g, "").slice(0, 14)}${Math.floor(Math.random() * 1e6).toString().padStart(6, "0")}`;
  const facts = factsOf(ctx.writer, deviceId);
  const params = opts.params ?? {};
  const base = validateAction(action, runId, facts, now, "VALIDATE_ONLY", undefined, params);
  const pf = (action === "install-updater-apk" || action === "uninstall-updater-update") && !base.reasons.length
    ? updaterActionPreflight(ctx, action, facts, params)
    : action === "uninstall-legacy-osdk-app" && !base.reasons.length
      ? legacyOsdkPreflight(ctx, facts, params)
      : undefined;
  const v = pf ? validateAction(action, runId, facts, now, "VALIDATE_ONLY", undefined, params, pf.reasons, pf.bound) : base;
  await act(ctx.writer, "record-device-action-run", {
    parametersJson: JSON.stringify(params),
    runId, deviceId, actionName: action, mode: "VALIDATE_ONLY", decision: v.decision, reasons: JSON.stringify(v.reasons),
    validateReceiptDigest: v.receipt, remainingControlPaths: JSON.stringify(v.remainingControlPaths),
    state: v.decision === "fail-closed-block" ? "refused" : "validated", policyVersion: v.policyVersion, issueKey: opts.issueKey,
    requiresOwner: v.requiresOwner, at: now, updatedAt: now,
  });
  return { runId, ...v, ...(pf?.bound ? { bound: pf.bound } : {}) };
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
  const base = validateAction(action, runId, facts, now, "VALIDATE_ONLY", undefined, params);
  const pf = (action === "install-updater-apk" || action === "uninstall-updater-update") && !base.reasons.length
    ? updaterActionPreflight(ctx, action, facts, params)
    : action === "uninstall-legacy-osdk-app" && !base.reasons.length
      ? legacyOsdkPreflight(ctx, facts, params)
      : undefined;
  const extraReasons = (action === "verify-agent-access-lease-window" || action === "enroll-controller" || action === "uninstall-legacy-osdk-app") && params.approvalRef && approvalRef !== params.approvalRef
    ? ["approval-ref-mismatch"]
    : [];
  const v = pf
    ? validateAction(action, runId, facts, now, "VALIDATE_AND_EXECUTE", receipt, params, [...pf.reasons, ...extraReasons], pf.bound)
    : validateAction(action, runId, facts, now, "VALIDATE_AND_EXECUTE", receipt, params, extraReasons);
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
    result = await perform(ctx, action, facts, fleetOperationId, runId, approvalRef, params, pf);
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

async function perform(ctx: DeviceOpsContext, action: DeviceActionName, f: DeviceFacts, fleetOperationId: string | undefined, runId: string, approvalRef: string, params: ActionParams = {}, pf?: UpdaterPreflight) {
  const now = nowOf(ctx);
  switch (action) {
    case "comet-wake":
    case "comet-key":
    case "comet-type":
    case "comet-click":
      return cometStep(ctx, action, runId, params);
    case "adb-key":
    case "adb-type":
      return adbStep(ctx, action, f, params);
    case "unlock-device":
      return unlockDevice(ctx, f, runId, approvalRef, params);
    case "enable-wireless-debugging":
      return enableWirelessDebugging(ctx, f, runId, approvalRef);
    case "adb-pair-from-comet":
      return adbPairFromComet(ctx, f, params);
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
    case "updater-reboot": {
      const endpoint = endpointOf(f, ["wired-adb", "wifi-adb"]);
      return updaterReboot(ctx.port, endpoint);
    }
    case "verify-agent-access-pairing": {
      const endpoint = endpointOf(f, ["wired-adb", "wifi-adb"]);
      return verifyAgentAccessPairing(ctx.port, endpoint, f.serialSha256);
    }
    case "enroll-controller": {
      const controllerId = String(params.controllerId);
      const keyFingerprintSha256 = String(params.keyFingerprintSha256).toLowerCase();
      const expiresAt = new Date(Date.parse(now) + Number(params.expiresHours) * 3600_000).toISOString();
      const dangoScopeDigest = dangoControllerScopeDigest({ deviceId: f.deviceId, controllerId, keyFingerprintSha256, expiresAt });
      const dangoCaveats = renderControllerDangoCaveats(controllerId, dangoScopeDigest, now);
      const dangoCaveatDigest = sha256(dangoCaveats);
      const lastAuditReceiptSha256 = sha256({ runId, action, controllerId, dangoScopeDigest, dangoCaveatDigest, approvalRef, at: now });
      await act(ctx.writer, "register-enrolled-controller", {
        controllerId, deviceId: f.deviceId, keyFingerprintSha256, dangoWire: ENROLLED_CONTROLLER_DANGO_WIRE,
        dangoScopeDigest, dangoCaveatDigest, enrolledAt: now, expiresAt, state: "active", lastAuditReceiptSha256,
      });
      return {
        ok: true,
        summary: `enroll-controller: ${controllerId} enrolled for ${f.deviceId} (wire=${ENROLLED_CONTROLLER_DANGO_WIRE}, expiresAt=${expiresAt})`,
        evidence: { controllerId, deviceId: f.deviceId, keyFingerprintSha256, dangoWire: ENROLLED_CONTROLLER_DANGO_WIRE, dangoScopeDigest, dangoCaveatDigest, enrolledAt: now, expiresAt, lastAuditReceiptSha256 },
      };
    }
    case "forget-enrolled-controller": {
      const controllerId = String(params.controllerId);
      const existing = ctx.writer.journal.objects().get("EnrolledController")?.get(controllerId);
      if (!existing || existing.deviceId !== f.deviceId) {
        return { ok: false, summary: `forget-enrolled-controller: unknown controller ${controllerId} for ${f.deviceId}`, evidence: { controllerId, deviceId: f.deviceId } };
      }
      const lastAuditReceiptSha256 = sha256({ runId, action, controllerId, revokedAt: now, approvalRef });
      await act(ctx.writer, "revoke-enrolled-controller", {
        controllerId, revokedAt: now, state: "revoked", lastAuditReceiptSha256,
      });
      return {
        ok: true,
        summary: `forget-enrolled-controller: ${controllerId} revoked for ${f.deviceId}`,
        evidence: { controllerId, deviceId: f.deviceId, revokedAt: now, lastAuditReceiptSha256 },
      };
    }
    case "verify-agent-access-lease-window": {
      const endpoint = endpointOf(f, ["wired-adb", "wifi-adb"]);
      const stopAfterVerify = params.stopAfterVerify !== false;
      const r = verifyAgentAccessLeaseWindow(ctx.port, endpoint, f, runId, { stopAfterVerify });
      const ev = r.evidence as { stop?: { afterStop?: { adbWifiEnabled?: boolean | "unknown" }; wifiAdbRevokedAsExpected?: boolean; afterStopReachable?: boolean } };
      if (stopAfterVerify && (ev.stop?.wifiAdbRevokedAsExpected || ev.stop?.afterStop?.adbWifiEnabled === false || ev.stop?.afterStopReachable === false)) {
        await act(ctx.writer, "update-control-path", {
          pathId: `${f.deviceId}.wifi-adb`,
          availability: "unavailable",
          evidence: "observed",
          endpoint,
          observedAt: now,
        });
      }
      return r;
    }
    case "install-updater-apk": {
      const endpoint = endpointOf(f, ["wired-adb", "wifi-adb"]);
      const before = pf?.installed;
      const local = pf?.local;
      if (!before || !local?.versionCode || !local.certSha256) {
        return { ok: false, summary: "install-updater-apk: missing preflight evidence", evidence: {} };
      }
      const r = ctx.port.installUpdaterApk(endpoint, String(params.apk));
      const after = ctx.port.updaterPackageInfo(endpoint);
      const ok = r.ok && after.ok && after.installed && after.versionCode === local.versionCode && after.certSha256 === local.certSha256 && after.isUpdatedSystemApp;
      return {
        ok,
        summary: ok
          ? `install-updater-apk: ${UPDATER_PACKAGE} vc ${before.versionCode} -> ${after.versionCode} (de=${after.defaultToDeviceProtectedStorage}, updated=${after.isUpdatedSystemApp}${pf?.ledgerLine ? `, ledger=#${pf.ledgerLine}` : ""})`
          : `install-updater-apk failed: install=${r.detail} after=${after.detail}`,
        evidence: { install: r, before, after, apkSha256: local.sha256, ledgerLine: pf?.ledgerLine },
      };
    }
    case "uninstall-updater-update": {
      const endpoint = endpointOf(f, ["wired-adb", "wifi-adb"]);
      const isCleanSystemUpdater = (info: InstalledUpdaterInfo) =>
        info.ok
        && info.installed
        && !info.isUpdatedSystemApp
        && /^\/(?:system_ext|system|product)\//.test(info.apkPath ?? "")
        && Number.isSafeInteger(info.versionCode)
        && Number(info.versionCode) > 0;
      const before = pf?.installed ?? ctx.port.updaterPackageInfo(endpoint);
      if (isCleanSystemUpdater(before)) {
        return {
          ok: true,
          summary: `uninstall-updater-update: already clean at ${before.apkPath} (vc=${before.versionCode})`,
          evidence: { alreadyClean: true, before },
        };
      }
      const r = ctx.port.uninstallUpdaterUpdate(endpoint);
      let after = ctx.port.updaterPackageInfo(endpoint);
      if (!isCleanSystemUpdater(after)) {
        (ctx.sleep ?? ((ms: number) => ctx.port.sleep(ms)))(1500);
        after = ctx.port.updaterPackageInfo(endpoint);
      }
      const afterClean = isCleanSystemUpdater(after);
      const certConsistent = !before.certSha256 || !after.certSha256 || before.certSha256 === after.certSha256;
      const toleratedNonZeroExit = afterClean && certConsistent && !r.ok;
      const ok = afterClean && certConsistent;
      return {
        ok,
        summary: ok
          ? `uninstall-updater-update: ${UPDATER_PACKAGE} vc ${before.versionCode} -> ${after.versionCode} at ${after.apkPath}${toleratedNonZeroExit ? " (tolerated non-zero pm exit; post-state verified)" : ""}`
          : `uninstall-updater-update failed: uninstall=${r.detail} after=${after.detail}${!certConsistent ? " cert-mismatch" : ""}`,
        evidence: { uninstall: r, before, after, toleratedNonZeroExit, certConsistent },
      };
    }
    case "uninstall-legacy-osdk-app": {
      const endpoint = endpointOf(f, ["wired-adb", "wifi-adb"]);
      if (!params.packageName || !(LEGACY_OSDK_PACKAGES as readonly string[]).includes(params.packageName)) {
        return { ok: false, summary: `uninstall-legacy-osdk-app: package not allowed (${params.packageName ?? ""})`, evidence: {} };
      }
      const pkg = params.packageName as LegacyOsdkPackage;
      const before = pf?.legacyInfo ?? ctx.port.legacyOsdkPackageInfo(endpoint, pkg);
      if (!before.ok) {
        return { ok: false, summary: `uninstall-legacy-osdk-app: inspect failed (${before.detail})`, evidence: { packageName: pkg, approvalRef, before } };
      }
      if (!before.installed) {
        return { ok: true, summary: `uninstall-legacy-osdk-app: ${pkg} already absent`, evidence: { packageName: pkg, approvalRef, alreadyAbsent: true, before } };
      }
      if (!before.isDataApp) {
        return { ok: false, summary: `uninstall-legacy-osdk-app: refused non-/data/app path (${before.apkPath ?? "unknown"})`, evidence: { packageName: pkg, approvalRef, before } };
      }
      const r = ctx.port.uninstallLegacyOsdkApp(endpoint, pkg);
      const after = ctx.port.legacyOsdkPackageInfo(endpoint, pkg);
      const ok = r.ok && after.ok && !after.installed;
      return {
        ok,
        summary: ok
          ? `uninstall-legacy-osdk-app: ${pkg} removed from ${before.apkPath} (approval=${approvalRef})`
          : `uninstall-legacy-osdk-app failed: ${pkg} uninstall=${r.detail} after=${after.detail}`,
        evidence: { packageName: pkg, approvalRef, uninstall: r, before, after },
      };
    }
    case "trigger-ota-check": {
      // A hand-started run of the Updater's own periodic check: download, install and restart follow its unattended path.
      const r = ctx.port.triggerOtaCheck(endpointOf(f, ["wired-adb", "wifi-adb"]));
      return { ok: r.ok, summary: r.detail, evidence: { ...r, startedBy: "hand" } };
    }
    case "readback-device": {
      const endpoint = endpointOf(f, ["wired-adb", "wifi-adb"]);
      const r = ctx.port.readback(endpoint);
      let jobs: UpdaterJobs | undefined;
      if (r.ok && r.userState === "RUNNING_UNLOCKED") {
        try { jobs = ctx.port.updaterJobs(endpoint); } catch { jobs = undefined; }
      }
      const otaWindow = computeOtaWindow(now, jobs);
      if (r.ok) {
        await act(ctx.writer, "update-device", {
          deviceId: f.deviceId, build: r.build, buildType: r.buildType, abi: r.abi, slot: r.slot, serialSha256: r.serialSha256,
          updateEngineStatus: r.updateEngineStatus ?? "unknown", updateEngineSource: r.updateEngineSource ?? "unknown",
          verifiedBootState: r.verifiedBootState, userState: r.userState, userdataBlock: r.userdataBlock, dataSizeKib: r.dataSizeKib,
          otaWindow: JSON.stringify(otaWindow), readbackAt: now,
        });
      }
      return {
        ok: r.ok,
        summary: r.ok
          ? `readback ${r.build} slot ${r.slot} vbstate ${r.verifiedBootState} user ${r.userState} userdata ${r.userdataBlock} /data ${r.dataSizeKib} KiB update_engine ${r.updateEngineStatus} (${r.updateEngineSource}) otaWindow=${otaWindow.open ? "open" : "closed"}(${otaWindow.blackoutUtc},${otaWindow.source})`
          : r.detail,
        evidence: { ...r, otaWindow },
      };
    }
    case "adb-connect": {
      const path = f.controlPaths.find((c) => c.kind === "wifi-adb");
      // the endpoint adb mDNS advertises for this serial wins over a recorded one (the port changes per session)
      const endpoint = mdnsEndpoint(ctx.port.mdnsServices(), f.serialSha256, path?.endpoint) ?? path?.endpoint;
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
export async function cometInfo(ctx: DeviceOpsContext, deviceId: string, record = true, cometTarget?: string) {
  if (cometTarget !== undefined && !RE.id.test(cometTarget)) throw new FleetError("INVALID_ARGUMENT", "--comet-target");
  const target = cometTarget ?? COMET_Q.targetDeviceId;
  const info = cometOf(ctx).info();
  const ok = info.reachable && info.hidOnline && info.keyboardOnline;
  if (record && deviceId === target && ctx.writer.journal.objects().get("ControlPath")?.has(`${deviceId}.comet-hid`)) {
    await act(ctx.writer, "update-control-path", { pathId: `${deviceId}.comet-hid`, availability: ok ? "confirmed" : "unavailable", evidence: "observed", endpoint: COMET_Q.host, observedAt: nowOf(ctx) });
  }
  return { ...info, deviceId, target, keyboard: COMET_Q.keyboard, mouse: COMET_Q.mouse, atx: COMET_Q.atx };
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
async function cometStep(ctx: DeviceOpsContext, action: "comet-wake" | "comet-key" | "comet-type" | "comet-click", runId: string, p: ActionParams) {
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
  } else if (action === "comet-click") {
    const pt = COMET_CLICK_TARGETS[String(p.clickTarget ?? "")];
    if (!pt || !comet.click) return { ok: false, summary: `click target unavailable: ${p.clickTarget ?? ""}`, evidence: {} };
    comet.click(pt.x, pt.y);
    sent = `click ${p.clickTarget} (${pt.x},${pt.y})`;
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
  const recorded = f.controlPaths.find((c) => c.kind === "wifi-adb")?.endpoint;
  const endpoint = mdnsEndpoint(ctx.port.mdnsServices(), f.serialSha256, recorded) ?? recorded;
  if (!endpoint) return { ok: false, state: "unknown", detail: "no wifi-adb endpoint" };
  return ctx.port.userState(endpoint);
}

/** The adb endpoint for input and readbacks: adb mDNS for this serial, else the confirmed wifi-adb / wired-adb path. */
function adbEndpoint(ctx: DeviceOpsContext, f: DeviceFacts): string | undefined {
  const recorded = f.controlPaths.find((c) => (c.kind === "wifi-adb" || c.kind === "wired-adb") && c.availability === "confirmed" && c.endpoint)?.endpoint;
  return mdnsEndpoint(ctx.port.mdnsServices(), f.serialSha256, recorded) ?? recorded;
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

/**
 * adb-pair-from-comet (AWAI-4349): captures ephemeral H.264/Comet frames into a temp directory deleted in `finally`,
 * extracts any 6-digit pairing code in memory only via Vision OCR, pairs via stdin-only `adb pair`, and records zero
 * literal codes, code hashes, IPs, ports, serials or screenshots (ADR-0093).
 */
async function adbPairFromComet(ctx: DeviceOpsContext, f: DeviceFacts, params: ActionParams, limits = { polls: 10, pollMs: 2000, triggerSettleMs: 2500, connectPolls: 5, connectPollMs: 1000 }) {
  const comet = cometOf(ctx);
  const info = comet.info();
  if (!info.reachable || !info.hidOnline || !info.keyboardOnline) {
    return {
      ok: false,
      summary: `adb-pair-from-comet: comet not ready (${info.detail})`,
      evidence: { schema: "awai.adb-pair-from-comet.v1", paired: false, hid: info.detail, redaction: PAIR_REDACTION },
    };
  }
  const sleep = ctx.sleep ?? sleepSync;
  const ocr = ctx.ocrLines ?? recognizeTextWithVision;
  const tmpDir = mkdtempSync(path.join(tmpdir(), "awai-comet-pair-"));
  try {
    const before = trySnap(comet, path.join(tmpDir, "before.jpg"));
    if (!before.sha256) {
      return {
        ok: false,
        summary: `adb-pair-from-comet: no live frame before trigger; nothing sent (${before.error ?? "no frame"})`,
        evidence: { schema: "awai.adb-pair-from-comet.v1", paired: false, beforeFrameAvailable: false, redaction: PAIR_REDACTION },
      };
    }
    if (params.triggerKey) {
      comet.key(params.triggerKey);
      sleep(limits.triggerSettleMs);
    }
    const snapPath = path.join(tmpDir, "pair.jpg");
    let pairFailures = 0;
    let lastDetail = "";
    let lastMdnsPairingFound = false;
    let lastCodeFound = false;
    let lastHasPairingContext = false;
    for (let i = 0; i < limits.polls; i += 1) {
      const pairEp = mdnsPairingEndpoint(ctx.port.mdnsServices(), f.serialSha256);
      lastMdnsPairingFound = Boolean(pairEp);
      const snap = trySnap(comet, snapPath);
      if (snap.sha256) {
        let lines: string[] = [];
        try { lines = ocr(snapPath); } catch (e) { lastDetail = redactSensitiveLogLine(String((e as Error).message || "ocr-failed")).slice(0, 120); }
        const parsed = extractPairingCodeFromLines(lines);
        lastCodeFound = Boolean(parsed.code);
        lastHasPairingContext = parsed.hasPairingContext;
        if (parsed.hasWifiConsentDialog && !parsed.code) {
          return {
            ok: false,
            summary: "adb-pair-from-comet: wifi consent dialog shown; allow network first",
            evidence: {
              schema: "awai.adb-pair-from-comet.v1",
              wifiConsentDialogShown: true,
              mdnsPairingFound: lastMdnsPairingFound,
              codeFound: false,
              paired: false,
              attempts: i + 1,
              redaction: PAIR_REDACTION,
            },
          };
        }
        if (pairEp && parsed.code) {
          const res = ctx.port.adbPair(pairEp, parsed.code);
          lastDetail = res.detail;
          if (res.ok) {
            let mdnsConnectSeen = false;
            for (let c = 0; c < limits.connectPolls; c += 1) {
              if (mdnsSeesDevice(ctx.port.mdnsServices(), f.serialSha256)) { mdnsConnectSeen = true; break; }
              if (c + 1 < limits.connectPolls) sleep(limits.connectPollMs);
            }
            return {
              ok: true,
              summary: `adb-pair-from-comet: paired=true digitCount=6 mdnsPairingFound=true mdnsConnectSeen=${mdnsConnectSeen} attempts=${i + 1}`,
              evidence: {
                schema: "awai.adb-pair-from-comet.v1",
                paired: true,
                digitCount: 6,
                mdnsPairingFound: true,
                mdnsConnectSeen,
                attempts: i + 1,
                redaction: PAIR_REDACTION,
              },
            };
          }
          pairFailures += 1;
          if (pairFailures >= 2) {
            return {
              ok: false,
              summary: `adb-pair-from-comet: pair failed (${res.detail})`,
              evidence: {
                schema: "awai.adb-pair-from-comet.v1",
                paired: false,
                digitCount: 6,
                mdnsPairingFound: true,
                codeFound: true,
                attempts: i + 1,
                pairFailures,
                detail: res.detail,
                redaction: PAIR_REDACTION,
              },
            };
          }
        }
      } else {
        lastDetail = snap.error ?? "no-frame";
      }
      if (i + 1 < limits.polls) sleep(limits.pollMs);
    }
    return {
      ok: false,
      summary: `adb-pair-from-comet: timeout (mdnsPairingFound=${lastMdnsPairingFound} codeFound=${lastCodeFound} pairingContext=${lastHasPairingContext})`,
      evidence: {
        schema: "awai.adb-pair-from-comet.v1",
        paired: false,
        mdnsPairingFound: lastMdnsPairingFound,
        codeFound: lastCodeFound,
        hasPairingContext: lastHasPairingContext,
        attempts: limits.polls,
        pairFailures,
        ...(lastDetail ? { detail: redactSensitiveLogLine(lastDetail).slice(0, 200) } : {}),
        redaction: PAIR_REDACTION,
      },
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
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

const SENSITIVE_SCREEN_RE = /(?:Agent access|エージェントアクセス|Pairing code|ペア設定コード|Pairing address|ペア設定のアドレス|\badb pair\b)/i;

function redactUpdaterUiText(s: string): string {
  return s
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, "[REDACTED_ADDR]")
    .replace(/\b\d{6}\b/g, "[REDACTED_6DIGIT]")
    .replace(/[A-Za-z0-9+/=_-]{32,}/g, "[REDACTED_TOKEN]");
}

/**
 * Function updater-ui (read-only): redacted summary of the Updater screen nodes, detected rows and next UI decision.
 * Fails closed under ADR-0093 if Agent access / pairing markers are visible on screen.
 */
export function summarizeUpdaterUi(nodes: UiNode[], window: WindowState) {
  if (nodes.some((n) => SENSITIVE_SCREEN_RE.test(n.text) || SENSITIVE_SCREEN_RE.test(n.desc))) {
    return {
      ok: false,
      window,
      texts: [] as string[],
      rows: [] as Array<{ install: string; size?: string; hasMore: boolean }>,
      decision: { kind: "fail" as const, why: "non-updater-sensitive-screen" },
      detail: "refused: sensitive screen",
    };
  }
  const d = updaterUiStep(nodes, { checked: true, reboot: true });
  const rows = updaterRows(nodes).map((r) => ({
    install: redactUpdaterUiText(r.install.text || r.install.desc),
    ...(r.size ? { size: redactUpdaterUiText(r.size) } : {}),
    hasMore: Boolean(r.more),
    ...(r.install.enabled !== undefined ? { installEnabled: r.install.enabled } : {}),
    ...(r.install.clickable !== undefined ? { installClickable: r.install.clickable } : {}),
    x: r.install.x,
    y: r.install.y,
  }));
  const texts = screenTexts(nodes).map(redactUpdaterUiText);
  const decision = d.kind === "tap"
    ? {
        kind: d.kind,
        why: redactUpdaterUiText(d.why),
        label: redactUpdaterUiText(d.node.text || d.node.desc),
        ...(d.node.enabled !== undefined ? { enabled: d.node.enabled } : {}),
        ...(d.node.clickable !== undefined ? { clickable: d.node.clickable } : {}),
        x: d.node.x,
        y: d.node.y,
      }
    : { kind: d.kind, why: redactUpdaterUiText(d.why) };
  return {
    ok: true,
    window,
    decision,
    rows,
    texts,
    detail: `${texts.length} texts, ${rows.length} rows, decision=${decision.kind}:${decision.why}`,
  };
}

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
  const fail = (why: string, nodes: UiNode[]) => ({
    ok: false,
    summary: `updater-install: ${why}${trail.length ? ` (${trail.slice(-6).join(" > ")})` : ""}`,
    evidence: { trail, screen: screenTexts(nodes) },
  });
  const errorOn = (nodes: UiNode[]) => nodes.find((n) => (UPDATER_UI.error as readonly string[]).includes(n.text));
  try {
    // Let UpdatesActivity finish its initial Compose layout before reading coordinates.
    port.sleep(limits.settleMs);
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
    if (!(updaterRows(nodes).length >= rowCount && rowCount > 0)) {
      for (let k = 0; k < rowCount; k += 1) {
        const rows = nodes.filter((n) => UPDATER_UI.summary.test(n.text)).sort((a, b) => a.y - b.y);
        if (rows.length !== rowCount) return fail(`row count changed while opening rows (${rowCount} -> ${rows.length})`, nodes);
        tap(rows[k], `open row ${k + 1}/${rowCount}`);
        nodes = port.uiNodes(endpoint);
      }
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
    if (chosen.install.enabled === false) return fail("install button is disabled (enabled=false)", nodes);
    tap(chosen.install, `install row ${pick[0].k + 1}`);
    // 3. the Updater's dialog, progress, pending reboot, Reboot
    let consecutiveActionWaits = 0;
    let actionRetries = 0;
    let consecutiveUiErrors = 0;
    for (let i = 0; i < limits.steps; i += 1) {
      try {
        nodes = port.uiNodes(endpoint);
        consecutiveUiErrors = 0;
      } catch (e) {
        consecutiveUiErrors += 1;
        if (consecutiveUiErrors > 12) throw e;
        if (trail.at(-1) !== "wait uiNodes busy") trail.push("wait uiNodes busy");
        port.sleep(limits.stepMs);
        continue;
      }
      const d = updaterUiStep(nodes, { checked: true, reboot: true });
      if (d.kind === "fail") return fail(d.why, nodes);
      if (d.kind === "tap" && (d.why.startsWith("confirm") || d.why.startsWith("reboot"))) {
        consecutiveActionWaits = 0;
        tap(d.node, d.why);
        if (d.why.startsWith("reboot")) return { ok: true, summary: `updater-install: installed and restarting (${trail.join(" > ")})`, evidence: { trail } };
        continue;
      }
      if (d.kind === "tap" && d.why.startsWith("action ")) {
        consecutiveActionWaits += 1;
        const isInstall = d.why === "action Install" || d.why === "action インストール";
        const isResume = d.why === "action Resume" || d.why === "action 再開";
        const rows = isInstall ? updaterRows(nodes) : [];
        const singleMatchingInstall = isInstall && rows.length === 1 && Boolean(rows[0].size && sizeMatches(rows[0].size, expectBytes));
        if (consecutiveActionWaits >= 2 && actionRetries < 2 && (singleMatchingInstall || isResume)) {
          actionRetries += 1;
          consecutiveActionWaits = 0;
          tap(d.node, `retry ${d.why} (${actionRetries}/2)`);
          continue;
        }
        if (consecutiveActionWaits >= 6) {
          return fail(`stuck on ${d.why} after ${actionRetries} retries`, nodes);
        }
      } else {
        consecutiveActionWaits = 0;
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

/**
 * updater-reboot (AWAI-4332): opens the Updater screen and taps its own Reboot button ONLY when the screen explicitly
 * shows pending reboot with an enabled Reboot button. Tolerates adb dropping mid-tap as the device restarts.
 */
export function updaterReboot(port: DevicePort, endpoint: string, limits = { settleMs: 3000 }) {
  const opened = port.updaterOpen(endpoint);
  if (!opened.ok) return { ok: false, summary: `updater-reboot: ${opened.detail}`, evidence: { opened } };
  port.sleep(limits.settleMs);
  const nodes = port.uiNodes(endpoint);
  const d = updaterUiStep(nodes, { checked: true, reboot: true });
  if (d.kind !== "tap" || !d.why.startsWith("reboot") || d.node.enabled === false) {
    const reason = d.kind === "tap" && d.node.enabled === false ? `${d.why} (disabled)` : d.why;
    return { ok: false, summary: `updater-reboot: refused (${reason})`, evidence: { decision: { kind: d.kind, why: d.why }, screen: screenTexts(nodes) } };
  }
  try {
    port.tap(endpoint, d.node.x, d.node.y);
  } catch {
    return { ok: true, summary: "updater-reboot: reboot tapped (adb disconnected as device restarted)", evidence: { why: d.why, disconnectedDuringTap: true } };
  }
  return { ok: true, summary: "updater-reboot: reboot tapped", evidence: { why: d.why } };
}

/**
 * verify-agent-access-pairing (AWAI-4349, item 1328): opens Settings > System > Agent access twice, checks UI and
 * mDNS pairing state with strict ADR-0093 redaction, closes cleanly and returns Home. Never taps "Turn off and forget
 * agents" and never taps "Turn on" (both cause AgentLease.revoke() to unpair all agents, clear authorized keys and set
 * adb_wifi_enabled=0, either immediately or when the 30-minute lease alarm fires).
 */
export function verifyAgentAccessPairing(
  port: DevicePort,
  endpoint: string,
  serialSha256: string,
  limits = { settleMs: 1500, pollMs: 1000, polls: 10 },
): { ok: boolean; summary: string; evidence: Record<string, unknown> } {
  const before = port.agentAccessState(endpoint, serialSha256);
  if (!before.ok || !before.installed) {
    return {
      ok: false,
      summary: `verify-agent-access-pairing: agent-access unavailable (ok=${before.ok} installed=${before.installed})`,
      evidence: { before },
    };
  }
  const win = port.windowState(endpoint);
  if (win.keyguardShowing !== false) {
    return {
      ok: false,
      summary: `verify-agent-access-pairing: keyguard ${win.keyguardShowing}; screen not unlocked`,
      evidence: { before, window: { ok: win.ok, keyguardShowing: win.keyguardShowing, screenOn: win.screenOn } },
    };
  }

  const readScreen = (): ParsedAgentAccessUi => {
    let parsed = parseAgentAccessUi([]);
    for (let i = 0; i < limits.polls; i += 1) {
      let nodes: UiNode[] = [];
      try { nodes = port.uiNodes(endpoint); } catch { nodes = []; }
      parsed = parseAgentAccessUi(nodes);
      const s = parsed.summary;
      const ready = s.titlePresent && !s.pairingStarting
        && !(s.statusKind === "on-lease" && !s.pairingCodePresent && !s.pairingFailedOrUnavailable);
      if (ready) return parsed;
      if (i + 1 < limits.polls) port.sleep(limits.pollMs);
    }
    return parsed;
  };

  const closeScreen = (parsed: ParsedAgentAccessUi) => {
    if (parsed.closeButton) port.tap(endpoint, parsed.closeButton.x, parsed.closeButton.y);
    else port.back(endpoint);
    port.sleep(limits.settleMs);
    let checkNodes: UiNode[] = [];
    try { checkNodes = port.uiNodes(endpoint); } catch { checkNodes = []; }
    if (parseAgentAccessUi(checkNodes).summary.titlePresent) {
      port.back(endpoint);
      port.sleep(limits.settleMs);
    }
    const mdns = port.mdnsServices();
    return {
      mdnsConnectPresent: mdnsSeesDevice(mdns, serialSha256),
      mdnsPairingPresent: Boolean(mdnsPairingEndpoint(mdns, serialSha256)),
    };
  };

  const openAndRead = () => {
    const opened = port.agentAccessOpen(endpoint);
    if (!opened.ok) return { opened, parsed: parseAgentAccessUi([]), mdnsConnectPresent: false, mdnsPairingPresent: false };
    port.sleep(limits.settleMs);
    const parsed = readScreen();
    const mdns = port.mdnsServices();
    return {
      opened,
      parsed,
      mdnsConnectPresent: mdnsSeesDevice(mdns, serialSha256),
      mdnsPairingPresent: Boolean(mdnsPairingEndpoint(mdns, serialSha256)),
    };
  };

  const first = openAndRead();
  if (!first.opened.ok) {
    port.home(endpoint);
    return {
      ok: false,
      summary: `verify-agent-access-pairing: open1 failed (${first.opened.detail})`,
      evidence: { before, open1: first.opened },
    };
  }
  const close1 = closeScreen(first.parsed);

  const second = openAndRead();
  if (!second.opened.ok) {
    port.home(endpoint);
    return {
      ok: false,
      summary: `verify-agent-access-pairing: open2 failed (${second.opened.detail})`,
      evidence: { before, open1: first.parsed.summary, close1, open2: second.opened },
    };
  }
  const close2 = closeScreen(second.parsed);
  port.home(endpoint);
  port.sleep(limits.settleMs);
  const after = port.agentAccessState(endpoint, serialSha256);

  // Compare codes and pairing ports strictly in memory; never persist or hash a 6-digit code (ADR-0093).
  const bothCodes = first.parsed.rawCode !== undefined && second.parsed.rawCode !== undefined;
  const codeChanged: boolean | null = bothCodes ? first.parsed.rawCode !== second.parsed.rawCode : null;
  const bothPorts = first.parsed.rawPairingPort !== undefined && second.parsed.rawPairingPort !== undefined;
  const pairingPortChanged: boolean | null = bothPorts ? first.parsed.rawPairingPort !== second.parsed.rawPairingPort : null;

  const s1 = first.parsed.summary;
  const s2 = second.parsed.summary;
  const skippedForControlPathSafety = ["turn-off-and-forget-agents:immediate-wifi-adb-revoke"];
  if (s1.statusKind === "on-no-lease" || !before.leaseActive) {
    skippedForControlPathSafety.push("turn-on-consent:arms-30m-AgentLease-auto-revoke");
  }

  const commonOk = s1.titlePresent && s2.titlePresent
    && s1.connectAddressFormatValid && s2.connectAddressFormatValid
    && !close1.mdnsPairingPresent && close1.mdnsConnectPresent
    && !close2.mdnsPairingPresent
    && after.ok && after.adbWifiEnabled === true && after.mdnsConnectPresent && !after.mdnsPairingPresent
    && after.leaseActive === before.leaseActive;

  let modeOk = false;
  if (s1.statusKind === "on-lease" && s2.statusKind === "on-lease") {
    modeOk = s1.pairingCodePresent && s1.pairingCodeDigits === 6
      && s1.pairingAddressFormatValid && s1.pairCommandFormatValid && s1.pairCommandMatchesCode
      && s2.pairingCodePresent && s2.pairingCodeDigits === 6
      && s2.pairingAddressFormatValid && s2.pairCommandFormatValid && s2.pairCommandMatchesCode
      && codeChanged === true;
  } else if (s1.statusKind === "on-no-lease" && s2.statusKind === "on-no-lease") {
    modeOk = !s1.buttons.newCode && s1.buttons.turnOn && s1.buttons.close
      && !s2.buttons.newCode && s2.buttons.turnOn && s2.buttons.close
      && !s1.pairingCodePresent && !s2.pairingCodePresent;
  }

  const ok = commonOk && modeOk;
  const wifiAdbOk = after.ok && after.adbWifiEnabled === true && after.mdnsConnectPresent && !after.mdnsPairingPresent;
  const summary = `verify-agent-access-pairing: status=${s1.statusKind}/${s2.statusKind} digits=${s1.pairingCodeDigits}/${s2.pairingCodeDigits} pairingAddr=${s1.pairingAddressFormatValid}/${s2.pairingAddressFormatValid} connectAddr=${s1.connectAddressFormatValid}/${s2.connectAddressFormatValid} codeChanged=${codeChanged ?? "na"} pairingPortChanged=${pairingPortChanged ?? "na"} closeStoppedPairing=${!close1.mdnsPairingPresent && !close2.mdnsPairingPresent} wifiAdbOk=${wifiAdbOk} leaseBefore=${before.leaseActive} leaseAfter=${after.leaseActive} skipped=${skippedForControlPathSafety.join(",")}`;
  const evidence = {
    schema: "awai.agent-access-pairing-verify.v1",
    before,
    open1: { ui: s1, mdnsConnectPresent: first.mdnsConnectPresent, mdnsPairingPresent: first.mdnsPairingPresent },
    close1,
    open2: { ui: s2, mdnsConnectPresent: second.mdnsConnectPresent, mdnsPairingPresent: second.mdnsPairingPresent },
    close2,
    codeChanged,
    pairingPortChanged,
    after,
    skippedForControlPathSafety,
    redaction: "ADR-0093: no pairing code, code hash, IP, port or serial recorded",
  };
  return { ok, summary, evidence };
}

/**
 * Owner-approval-gated single Turn-on window (AWAI-4349 item 1328 + AWAI-4477 item 1317):
 * taps Turn on once, observes ONLY ADR-0093-redacted pairing code presence/length and `_adb-tls-pairing` mDNS,
 * returns Home to observe Layer B LeaseOverlayService bar/notification, then optionally stops/revokes the lease.
 * Never logs, returns, hashes or persists the literal 6-digit pairing code, IP, port or serial.
 */
export function verifyAgentAccessLeaseWindow(
  port: DevicePort,
  endpoint: string,
  facts: DeviceFacts,
  runId: string,
  opts: { stopAfterVerify?: boolean; settleMs?: number; pollMs?: number; polls?: number; stopPolls?: number } = {},
): { ok: boolean; summary: string; evidence: Record<string, unknown> } {
  const stopAfterVerify = opts.stopAfterVerify !== false;
  const settleMs = opts.settleMs ?? 1500;
  const pollMs = opts.pollMs ?? 1000;
  const polls = opts.polls ?? 25;
  const stopPolls = opts.stopPolls ?? 6;
  const serialSha256 = facts.serialSha256;
  const fallbackHumanStep = leaseRevokeRestorePlan(facts, runId)[0];

  const before = port.agentAccessState(endpoint, serialSha256);
  if (!before.ok || !before.installed) {
    return {
      ok: false,
      summary: `verify-agent-access-lease-window: agent-access unavailable (ok=${before.ok} installed=${before.installed})`,
      evidence: { schema: "awai.agent-access-lease-window.v1", before, fallbackHumanStep },
    };
  }
  const win = port.windowState(endpoint);
  if (win.keyguardShowing !== false) {
    return {
      ok: false,
      summary: `verify-agent-access-lease-window: keyguard ${win.keyguardShowing}; screen not unlocked`,
      evidence: { schema: "awai.agent-access-lease-window.v1", before, window: { ok: win.ok, keyguardShowing: win.keyguardShowing, screenOn: win.screenOn }, fallbackHumanStep },
    };
  }

  const safeUiNodes = (): UiNode[] => {
    try { return port.uiNodes(endpoint); } catch { return []; }
  };

  // Phase 1: open AgentAccessActivity and tap Turn on once.
  const opened = port.agentAccessOpen(endpoint);
  if (!opened.ok) {
    return {
      ok: false,
      summary: `verify-agent-access-lease-window: open failed (${opened.detail})`,
      evidence: { schema: "awai.agent-access-lease-window.v1", before, opened, fallbackHumanStep },
    };
  }
  port.sleep(settleMs);
  let initial = parseAgentAccessUi([]);
  for (let i = 0; i < 6; i += 1) {
    initial = parseAgentAccessUi(safeUiNodes());
    if (initial.summary.titlePresent && initial.turnOnButton) break;
    port.sleep(pollMs);
  }
  if (!initial.summary.titlePresent || !initial.turnOnButton) {
    port.home(endpoint);
    return {
      ok: false,
      summary: `verify-agent-access-lease-window: Turn on button not found (title=${initial.summary.titlePresent} turnOn=${initial.summary.buttons.turnOn})`,
      evidence: { schema: "awai.agent-access-lease-window.v1", before, initialUi: initial.summary, fallbackHumanStep },
    };
  }

  port.tap(endpoint, initial.turnOnButton.x, initial.turnOnButton.y);
  port.sleep(settleMs);

  let consentDialogTapped = false;
  let afterTurnOn = parseAgentAccessUi([]);
  let turnOnMdnsConnect = false;
  let turnOnMdnsPairing = false;
  for (let i = 0; i < polls; i += 1) {
    const nodes = safeUiNodes();
    const consentAllow = !consentDialogTapped ? findWifiConsentAllowButton(nodes) : undefined;
    if (consentAllow) {
      consentDialogTapped = true;
      port.tap(endpoint, consentAllow.x, consentAllow.y);
      port.sleep(settleMs);
      continue;
    }
    afterTurnOn = parseAgentAccessUi(nodes);
    const mdns = port.mdnsServices();
    turnOnMdnsConnect = mdnsSeesDevice(mdns, serialSha256);
    turnOnMdnsPairing = Boolean(mdnsPairingEndpoint(mdns, serialSha256));
    const s = afterTurnOn.summary;
    const ready = s.titlePresent && s.statusKind === "on-lease"
      && s.pairingCodePresent && s.pairingCodeDigits === 6
      && s.pairingAddressFormatValid && !s.pairingStarting
      && turnOnMdnsPairing;
    if (ready || s.pairingFailedOrUnavailable) break;
    if (i + 1 < polls) port.sleep(pollMs);
  }

  const whileConsentVisible = port.agentAccessState(endpoint, serialSha256);
  const sOn = afterTurnOn.summary;
  const item1328 = {
    statusKind: sOn.statusKind,
    codeShown: sOn.pairingCodePresent,
    digitCount: sOn.pairingCodeDigits,
    pairEndpointPresent: sOn.pairingAddressFormatValid,
    pairCommandFormatValid: sOn.pairCommandFormatValid,
    pairCommandMatchesCode: sOn.pairCommandMatchesCode,
    connectAddressFormatValid: sOn.connectAddressFormatValid,
    mdnsPairingPresent: turnOnMdnsPairing || whileConsentVisible.mdnsPairingPresent,
    mdnsConnectPresent: turnOnMdnsConnect || whileConsentVisible.mdnsConnectPresent,
    pairingFailedOrUnavailable: sOn.pairingFailedOrUnavailable,
    consentDialogTapped,
    setupWizardNote: "AwaiAgentAccess v2 SUW_SETTINGS code path covered by PRs #1233/#1234; not re-run without wiping /data",
  };

  // Phase 2: close consent screen, go Home, and inspect Layer B overlay/notification.
  if (afterTurnOn.closeButton) port.tap(endpoint, afterTurnOn.closeButton.x, afterTurnOn.closeButton.y);
  else port.back(endpoint);
  port.sleep(settleMs);
  if (parseAgentAccessUi(safeUiNodes()).summary.titlePresent) {
    port.back(endpoint);
    port.sleep(settleMs);
  }
  port.home(endpoint);
  port.sleep(settleMs);

  const onHome = port.agentAccessState(endpoint, serialSha256);
  const bar = parseLeaseOverlayBar(safeUiNodes());
  const escX2Assessment = onHome.escX2Armed === true
    ? "armed-via-agent-access-and-screen-navigation-service:FLAG_NOT_FOCUSABLE-preserved"
    : "not-armed-or-pre-v3:FLAG_NOT_FOCUSABLE-requires-agent-access-v3plus-and-screen-nav-137";
  const layerB = {
    whileConsentVisible: {
      leaseActive: whileConsentVisible.leaseActive,
      leaseServiceRunning: whileConsentVisible.leaseServiceRunning,
      overlayState: whileConsentVisible.overlayState ?? null,
      remainingMs: whileConsentVisible.remainingMs ?? null,
      consentVisible: whileConsentVisible.consentVisible ?? null,
      canDrawOverlays: whileConsentVisible.canDrawOverlays ?? null,
      leaseNotificationPresent: whileConsentVisible.leaseNotificationPresent ?? null,
    },
    onHome: {
      leaseActive: onHome.leaseActive,
      leaseServiceRunning: onHome.leaseServiceRunning,
      overlayState: onHome.overlayState ?? null,
      remainingMs: onHome.remainingMs ?? null,
      consentVisible: onHome.consentVisible ?? null,
      canDrawOverlays: onHome.canDrawOverlays ?? null,
      leaseNotificationPresent: onHome.leaseNotificationPresent ?? null,
      enrolledControllerCount: onHome.enrolledControllerCount ?? null,
      escX2Armed: onHome.escX2Armed ?? null,
      auditEntryCount: onHome.auditEntryCount ?? null,
      lastAuditReceiptSha256: onHome.lastAuditReceiptSha256 ?? null,
      mdnsPairingPresent: onHome.mdnsPairingPresent,
      mdnsConnectPresent: onHome.mdnsConnectPresent,
      barPresent: bar.barPresent,
      stopButtonPresent: Boolean(bar.stopButton),
    },
    escX2Assessment,
  };

  // Phase 3: stop / revoke the lease in the same window (default true).
  let stopMethod: "layer-b-overlay-stop" | "agent-access-turn-off" | "skipped" = "skipped";
  let disconnectedDuringStop = false;
  let afterStopReachable: boolean | null = null;
  let afterMdnsConnect = onHome.mdnsConnectPresent;
  let afterMdnsPairing = onHome.mdnsPairingPresent;
  let afterStop: AgentAccessState | undefined;
  let wifiAdbRevokedAsExpected: boolean | null = null;

  if (stopAfterVerify) {
    if (bar.stopButton) {
      stopMethod = "layer-b-overlay-stop";
      try {
        port.tap(endpoint, bar.stopButton.x, bar.stopButton.y);
      } catch {
        disconnectedDuringStop = true;
      }
    } else {
      stopMethod = "agent-access-turn-off";
      try {
        const reopened = port.agentAccessOpen(endpoint);
        if (reopened.ok) {
          port.sleep(settleMs);
          let offUi = parseAgentAccessUi(safeUiNodes());
          for (let i = 0; i < 4 && !offUi.turnOffButton; i += 1) {
            port.sleep(pollMs);
            offUi = parseAgentAccessUi(safeUiNodes());
          }
          if (offUi.turnOffButton) {
            port.tap(endpoint, offUi.turnOffButton.x, offUi.turnOffButton.y);
          } else {
            stopMethod = "skipped";
          }
        } else {
          stopMethod = "skipped";
        }
      } catch {
        disconnectedDuringStop = true;
      }
    }
    if (stopMethod !== "skipped") {
      for (let i = 0; i < stopPolls; i += 1) {
        port.sleep(settleMs);
        let mdns: string[] = [];
        try { mdns = port.mdnsServices(); } catch { mdns = []; }
        afterMdnsConnect = mdnsSeesDevice(mdns, serialSha256);
        afterMdnsPairing = Boolean(mdnsPairingEndpoint(mdns, serialSha256));
        if (!afterMdnsConnect && !afterMdnsPairing) break;
      }
      if (afterMdnsConnect || !disconnectedDuringStop) {
        try {
          const probe = port.agentAccessState(endpoint, serialSha256);
          const probeReachable = probe.ok && (probe.installed || probe.adbWifiEnabled !== "unknown");
          if (probeReachable) {
            afterStopReachable = true;
            afterStop = probe;
            afterMdnsConnect = probe.mdnsConnectPresent;
            afterMdnsPairing = probe.mdnsPairingPresent;
          } else {
            afterStopReachable = false;
            afterMdnsConnect = probe.mdnsConnectPresent;
            afterMdnsPairing = probe.mdnsPairingPresent;
          }
        } catch {
          afterStopReachable = false;
        }
      } else {
        afterStopReachable = false;
      }
      wifiAdbRevokedAsExpected = afterStopReachable
        ? (!afterStop?.leaseActive && !afterStop?.leaseServiceRunning && afterStop?.adbWifiEnabled === false && !afterMdnsPairing)
        : (!afterMdnsPairing && !afterMdnsConnect);
    }
  }

  const item1328Ok = item1328.codeShown
    && item1328.digitCount === 6
    && item1328.pairEndpointPresent
    && item1328.pairCommandFormatValid
    && item1328.pairCommandMatchesCode
    && item1328.mdnsPairingPresent
    && !onHome.mdnsPairingPresent;
  const item1317StartOk = whileConsentVisible.leaseActive
    && whileConsentVisible.leaseServiceRunning
    && onHome.leaseActive
    && onHome.leaseServiceRunning
    && (bar.barPresent || onHome.leaseNotificationPresent === true);
  const item1317StopOk = !stopAfterVerify || (stopMethod !== "skipped" && Boolean(wifiAdbRevokedAsExpected));
  const ok = item1328Ok && item1317StartOk && item1317StopOk;

  const summary = `verify-agent-access-lease-window: item1328=${item1328Ok} (code=${item1328.codeShown} digits=${item1328.digitCount} pairEp=${item1328.pairEndpointPresent} mdnsPair=${item1328.mdnsPairingPresent} closeStopsPair=${!onHome.mdnsPairingPresent}) item1317Start=${item1317StartOk} (lease=${onHome.leaseActive} svc=${onHome.leaseServiceRunning} overlay=${onHome.overlayState ?? "unknown"} bar=${bar.barPresent} notif=${onHome.leaseNotificationPresent ?? "unknown"}) item1317Stop=${item1317StopOk} (method=${stopMethod} reachableAfter=${afterStopReachable} lastEnd=${afterStop?.lastEndReason ?? "unreadable-after-revoke"} mdnsPairAfter=${afterMdnsPairing} mdnsConnectAfter=${afterMdnsConnect})`;
  const evidence: Record<string, unknown> = {
    schema: "awai.agent-access-lease-window.v1",
    item1328,
    item1328Ok,
    layerB,
    item1317StartOk,
    stop: {
      requested: stopAfterVerify,
      method: stopMethod,
      disconnectedDuringStop,
      afterStopReachable,
      afterMdnsConnect,
      afterMdnsPairing,
      wifiAdbRevokedAsExpected,
      ...(afterStop ? {
        afterStop: {
          leaseActive: afterStop.leaseActive,
          leaseServiceRunning: afterStop.leaseServiceRunning,
          lastEndReason: afterStop.lastEndReason ?? null,
          adbWifiEnabled: afterStop.adbWifiEnabled,
          overlayState: afterStop.overlayState ?? null,
          auditEntryCount: afterStop.auditEntryCount ?? null,
          lastAuditReceiptSha256: afterStop.lastAuditReceiptSha256 ?? null,
          mdnsPairingPresent: afterStop.mdnsPairingPresent,
          mdnsConnectPresent: afterStop.mdnsConnectPresent,
        },
      } : {}),
    },
    item1317StopOk,
    fallbackHumanStep,
    redaction: "ADR-0093: no pairing code, code hash, IP, port or serial recorded",
  };
  return { ok, summary, evidence };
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
      if (flags.apk !== undefined) params.apk = flags.apk;
      if (flags["apk-sha256"] !== undefined) params.apkSha256 = flags["apk-sha256"];
      if (flags["expected-cert-sha256"] !== undefined) params.expectedCertSha256 = flags["expected-cert-sha256"];
      if (flags.ledger !== undefined) params.ledgerPath = flags.ledger;
      if (flags["allow-lease-window"] !== undefined) params.allowLeaseWindow = flags["allow-lease-window"] === "true";
      if (flags.approval !== undefined) params.approvalRef = flags.approval;
      if (flags["stop-after-verify"] !== undefined) params.stopAfterVerify = flags["stop-after-verify"] === "true";
      if (flags["trigger-key"] !== undefined) params.triggerKey = flags["trigger-key"];
      if (flags["allow-enroll-controller"] !== undefined) params.allowEnrollController = flags["allow-enroll-controller"] === "true";
      if (flags["controller-id"] !== undefined) params.controllerId = flags["controller-id"];
      if (flags["key-fingerprint-sha256"] !== undefined) params.keyFingerprintSha256 = flags["key-fingerprint-sha256"];
      if (flags["expires-hours"] !== undefined) params.expiresHours = /^\d{1,4}$/.test(flags["expires-hours"]) ? Number(flags["expires-hours"]) : -1;
      if (flags.package !== undefined) params.packageName = flags.package;
      if (flags["comet-target"] !== undefined) params.cometTarget = flags["comet-target"];
      if (flags["click-target"] !== undefined) params.clickTarget = flags["click-target"];
      return validate(ctx, id(flags.action, "--action"), id(flags.device, "--device"), { issueKey: flags.issue, runId: flags.run, params });
    }
    case "execute": return execute(ctx, id(flags.run, "--run"), String(flags.receipt ?? ""), String(flags.approval ?? ""));
    case "human-next": return humanNext(ctx, id(flags.run, "--run"), liveSignals(ctx));
    case "seed": {
      const file = flags.file !== undefined
        ? (() => { if (!RE.absFile.test(flags.file)) throw new FleetError("INVALID_ARGUMENT", "--file"); return flags.file; })()
        : new URL("./device-ops.json", import.meta.url);
      return seed(writer, JSON.parse(readFileSync(file, "utf8")).devices);
    }
    case "function": {
      const name = positional[0];
      if (name === "ship-os-assess") return shipOsAssess(JSON.parse(readFileSync(String(flags.in), "utf8")));
      const deviceId = id(flags.device, "--device");
      if (name === "device-state") return deviceState(writer, deviceId);
      if (name === "control-paths-available") return controlPathsAvailable(factsOf(writer, deviceId).controlPaths, nowOf(ctx));
      if (name === "fleet-server-events") return fleetServerEvents(ctx.runner, factsOf(writer, deviceId).unitId);
      if (name === "comet-info") return cometInfo(ctx, deviceId, true, flags["comet-target"]);
      if (name === "comet-snapshot") return cometSnapshot(ctx, deviceId);
      if (name === "user-state") return userState(ctx, factsOf(writer, deviceId));
      if (name === "window-state") return windowState(ctx, factsOf(writer, deviceId));
      if (name === "updater-jobs") {
        const j = ctx.port.updaterJobs(endpointOf(factsOf(writer, deviceId), ["wired-adb", "wifi-adb"]));
        // work-spec ids are shortened: the report needs the worker, the job id, the state and the unique name only
        return { ...j, rows: j.rows.map((r) => ({ ...r, id: r.id.slice(0, 8) })) };
      }
      if (name === "updater-ui") {
        const ep = endpointOf(factsOf(writer, deviceId), ["wired-adb", "wifi-adb"]);
        return summarizeUpdaterUi(ctx.port.uiNodes(ep), ctx.port.windowState(ep));
      }
      if (name === "boot-reports") return bootReports(ctx.kv ?? wranglerKv(), deviceId, flags.limit && /^\d{1,2}$/.test(flags.limit) ? Number(flags.limit) : 5);
      if (name === "adb-mdns") {
        const f = factsOf(writer, deviceId);
        const recorded = f.controlPaths.find((c) => c.kind === "wifi-adb")?.endpoint;
        const mdns = ctx.port.mdnsServices();
        return { seen: mdnsSeesDevice(mdns, f.serialSha256), endpoint: mdnsEndpoint(mdns, f.serialSha256, recorded) };
      }
      if (name === "agent-access-state") {
        const f = factsOf(writer, deviceId);
        return ctx.port.agentAccessState(endpointOf(f, ["wired-adb", "wifi-adb"]), f.serialSha256);
      }
      if (name === "agent-access-diagnostics") {
        const f = factsOf(writer, deviceId);
        return ctx.port.agentAccessDiagnostics(endpointOf(f, ["wired-adb", "wifi-adb"]));
      }
      if (name === "screen-nav-state") {
        const f = factsOf(writer, deviceId);
        return ctx.port.screenNavState(endpointOf(f, ["wired-adb", "wifi-adb"]));
      }
      if (name === "platform-state") return ctx.port.platformState(endpointOf(factsOf(writer, deviceId), ["wired-adb", "wifi-adb"]), nowOf(ctx));
      if (name === "enrolled-controllers") {
        return enrolledControllers(writer, deviceId);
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
