// Device operations ontology (awai-device-ops; codex:device-ops-ontology, AWAI-4332 / AWAI-4296 follow-up, Orca item 1335).
//
// Owner directive 2026-12-19: every device debug step, command and operation runs only through Ontology SDK
// Actions and Functions. This ontology holds the 7735HS / Awai OS PC devices, the control paths an agent has
// into each one (and what disables them), the human steps an operation needs (each with the completion signal
// the agent watches for) and one DeviceActionRun per VALIDATE_ONLY / VALIDATE_AND_EXECUTE run of a device
// Action. device-ops.mts is the executor and holds the Functions; fleet-ops.mts runs the PXE operations only
// for a DeviceActionRun that was admitted here. The canonical rule is com-junkawasaki/west-manifest
// docs/process-cycle/ontology/device-operations-policy.mts.
//
// Serial numbers are stored only as sha256 (as in device-inventory-ontology.mts). No secret, screen content,
// network name or personal data is stored. Nothing here approves anything by itself.
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineModifyObjectAction, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const boolean = { type: "boolean" } as const;

/** Agent control paths into a device (device-operations-policy.mts CONTROL_PATH_KINDS). */
export const CONTROL_PATH_KINDS = ["wifi-adb", "wired-adb", "comet-hid", "comet-atx", "pxe"];
/** Signals an agent can observe that prove a HumanStep is complete. */
export const HUMAN_STEP_SIGNALS = ["dhcp-lease", "fleet-server-event", "adb-mdns", "adb-device", "pxe-tftp", "comet-frame"];
/** The device Actions. Each runs VALIDATE_ONLY first and VALIDATE_AND_EXECUTE only with the matching receipt. */
export const DEVICE_ACTION_NAMES = [
  "arm-pxe-relocate",
  "disarm-pxe",
  "reboot-device",
  "relocate-userdata",
  "readback-device",
  "trigger-ota-check",
  "adb-connect",
  "comet-wake",
  "comet-key",
  "comet-type",
  "comet-click",
  "adb-key",
  "adb-type",
  "unlock-device",
  "enable-wireless-debugging",
  "adb-pair-from-comet",
  "updater-install",
  "updater-reboot",
  "verify-agent-access-pairing",
  "verify-agent-access-lease-window",
  "enroll-controller",
  "forget-enrolled-controller",
  "install-updater-apk",
  "uninstall-updater-update",
  "uninstall-legacy-osdk-app",
];
/** The read-only Functions. */
export const DEVICE_FUNCTION_NAMES = ["device-state", "control-paths-available", "fleet-server-events", "ship-os-assess", "comet-info", "comet-snapshot", "user-state", "window-state", "adb-mdns", "updater-jobs", "updater-ui", "boot-reports", "agent-access-state", "agent-access-diagnostics", "screen-nav-state", "enrolled-controllers", "platform-state", "gad-reachability-probe"];

/**
 * The named device procedures (device-procedures.mts, codex:osdk-device-ops): runbook and README device steps as one
 * fixed procedure each. A read-only one is a Function; a state-changing one is an Action whose runs are DeviceActionRun
 * rows with actionName "procedure:<name>".
 */
export const DEVICE_PROCEDURE_NAMES = [
  "nvme-handoff-readback",
  "home-role",
  "overlay-list",
  "package-inventory",
  "package-details",
  "agent-access-lease-overlay",
  "accessibility-state",
  "record-audio-state",
  "updater-diagnostics",
  "audio-input-state",
  "nearby-probe-log",
  "standard-app-status",
  "installer-autorun",
  "store-scheduler-instrumentation",
  "store-install-permission",
  "grant-agent-access-overlay",
  "migrate-home-role",
  "enable-accessibility-service",
  "grant-record-audio",
  "device-ontology-sdk-fetch",
  "device-ontology-probe-build",
  "device-ontology-probe-run",
  "nearby-probe-install",
  "nearby-probe-op",
  "nearby-probe-uninstall",
  "standard-app-install",
  "standard-app-launch",
  "standard-app-screenshot",
  "standard-app-screen-record",
  "qa-device-run",
  "measure-model",
  "installer-diagnostics-verify",
  "fleet-server-status",
  "unit-device-json",
  "probe-unit-tree",
  "installer-console-diagnostics",
  "fleet-server-start",
];

export const device = defineObject({
  apiName: "Device",
  displayName: "Device",
  pluralDisplayName: "Devices",
  description: "One owned Awai OS PC, linked to its FleetUnit (unitId).",
  primaryKeyPropertyApiName: "deviceId",
  titlePropertyApiName: "deviceId",
  properties: {
    deviceId: string,
    unitId: string,
    model: string,
    serialSha256: string,
    abi: string,
    build: string,
    /** user | userdebug | eng */
    buildType: string,
    /** a | b: the active slot last read back. */
    slot: string,
    wiredMac: string,
    /** UPDATE_STATUS_IDLE | UPDATE_STATUS_UPDATED_NEED_REBOOT | ...: update_engine status last read back. */
    updateEngineStatus: string,
    /** JSON: the OTA restart window the device last reported (open, opensAt, closesAt). */
    otaWindow: string,
    /** Where updateEngineStatus came from: "property" (sys.awai.update_engine.status) or "indirect:<what was read>". */
    updateEngineSource: string,
    /** green | yellow | orange: ro.boot.verifiedbootstate last read back. */
    verifiedBootState: string,
    /** RUNNING_LOCKED | RUNNING_UNLOCKED | ...: user 0 state; the Updater runs only after the first unlock. */
    userState: string,
    /** The block device /dev/block/by-name/userdata points to (for example nvme0n1p13). */
    userdataBlock: string,
    /** df -k /data total, KiB (decimal string). */
    dataSizeKib: string,
    readbackAt: timestamp,
    /** user 0 state from `dumpsys user` (RUNNING_LOCKED, RUNNING_UNLOCKED, ...). */
    userState: string,
    notes: string,
  },
});

export const controlPath = defineObject({
  apiName: "ControlPath",
  displayName: "Control Path",
  pluralDisplayName: "Control Paths",
  description: "One way an agent can act on a device, whether a Function confirmed it, and what disables it.",
  primaryKeyPropertyApiName: "pathId",
  titlePropertyApiName: "pathId",
  properties: {
    /** <deviceId>.<kind> */
    pathId: string,
    deviceId: string,
    /** wifi-adb | wired-adb | comet-hid | comet-atx | pxe */
    kind: string,
    /** confirmed | unavailable | unknown */
    availability: string,
    /** observed | hypothesis: whether the disabling facts were seen or are assumed. */
    evidence: string,
    /** JSON: what disables this path (for example "ethernet-plugged" for wifi-adb on a user build). */
    disabledBy: string,
    /** What it takes to bring the path back, as a HumanStep id or an Action name. */
    restoredBy: string,
    endpoint: string,
    observedAt: timestamp,
  },
});

export const humanStep = defineObject({
  apiName: "HumanStep",
  displayName: "Human Step",
  pluralDisplayName: "Human Steps",
  description: "One thing the owner does by hand for a device operation, told only after the previous step's completion signal arrived.",
  primaryKeyPropertyApiName: "stepId",
  titlePropertyApiName: "instruction",
  properties: {
    /** <runId>.<name> */
    stepId: string,
    runId: string,
    deviceId: string,
    /** The exact words the owner reads. */
    instruction: string,
    precondition: string,
    /** dhcp-lease | fleet-server-event | adb-mdns | adb-device | pxe-tftp | comet-frame */
    completionSignalKind: string,
    completionSignalMatch: string,
    /** "Do not do X until <signal>". */
    doNot: string,
    doNotUntil: string,
    /** JSON: step ids whose signals must have arrived first. */
    after: string,
    restoresControl: string,
    /** pending | shown | complete */
    state: string,
    shownAt: timestamp,
    completedAt: timestamp,
  },
});

export const deviceActionRun = defineObject({
  apiName: "DeviceActionRun",
  displayName: "Device Action Run",
  pluralDisplayName: "Device Action Runs",
  description: "One VALIDATE_ONLY or VALIDATE_AND_EXECUTE run of a device Action, with its decision, receipt and audit evidence.",
  primaryKeyPropertyApiName: "runId",
  titlePropertyApiName: "runId",
  properties: {
    runId: string,
    deviceId: string,
    /** One of DEVICE_ACTION_NAMES, or "procedure:<name>" for one of DEVICE_PROCEDURE_NAMES. */
    actionName: string,
    /** VALIDATE_ONLY | VALIDATE_AND_EXECUTE */
    mode: string,
    /** allow-validate-only | allow-execute | fail-closed-block */
    decision: string,
    /** JSON: fail-closed reasons. */
    reasons: string,
    validateReceiptDigest: string,
    /** JSON: control paths the agent keeps after the action. */
    remainingControlPaths: string,
    /** The FleetOperation this run planned, when it is a PXE operation. */
    fleetOperationId: string,
    /** validated | executing | done | failed | refused */
    state: string,
    resultSummary: string,
    evidenceSha256: string,
    /** JSON: procedure, allowlisted app/file parameters, input artifact digests or a credential reference (never a credential value). */
    parametersJson: string,
    policyVersion: string,
    issueKey: string,
    requiresOwner: boolean,
    at: timestamp,
    updatedAt: timestamp,
  },
});

export const testCredential = defineObject({
  apiName: "TestCredential",
  displayName: "Test Credential",
  pluralDisplayName: "Test Credentials",
  description: "An owner-approved test credential of a device (for example a lock-screen test PIN), held by reference only. The value is never stored here, in receipts or in logs.",
  primaryKeyPropertyApiName: "credentialRef",
  titlePropertyApiName: "credentialRef",
  properties: {
    credentialRef: string,
    deviceId: string,
    /** test-pin */
    kind: string,
    /** JSON: procedures that may type it. */
    procedures: string,
    approvedBy: string,
    approvedOn: string,
    /** Where the executor reads the value at send time. */
    valueSource: string,
  },
});

export const enrolledController = defineObject({
  apiName: "EnrolledController",
  displayName: "Enrolled Controller",
  pluralDisplayName: "Enrolled Controllers",
  description: "Owner-enrolled fleet controller key fingerprint pinned with dango/caveat-wire-v1 scope metadata. Never holds private keys or pairing codes.",
  primaryKeyPropertyApiName: "controllerId",
  titlePropertyApiName: "controllerId",
  properties: {
    controllerId: string,
    deviceId: string,
    keyFingerprintSha256: string,
    dangoWire: string,
    dangoScopeDigest: string,
    dangoCaveatDigest: string,
    enrolledAt: timestamp,
    expiresAt: timestamp,
    revokedAt: timestamp,
    /** active | revoked | expired */
    state: string,
    lastAuditReceiptSha256: string,
  },
});

export const registerDevice = defineCreateObjectAction({ objectType: device, apiName: "register-device", displayName: "Register device", primaryKeyOption: "userInput" });
export const updateDevice = defineModifyObjectAction({ objectType: device, apiName: "update-device", displayName: "Update device" });
export const recordControlPath = defineCreateObjectAction({ objectType: controlPath, apiName: "record-control-path", displayName: "Record control path", primaryKeyOption: "userInput" });
export const updateControlPath = defineModifyObjectAction({ objectType: controlPath, apiName: "update-control-path", displayName: "Update control path" });
export const recordHumanStep = defineCreateObjectAction({ objectType: humanStep, apiName: "record-human-step", displayName: "Record human step", primaryKeyOption: "userInput" });
export const advanceHumanStep = defineModifyObjectAction({ objectType: humanStep, apiName: "advance-human-step", displayName: "Advance human step" });
export const recordDeviceActionRun = defineCreateObjectAction({ objectType: deviceActionRun, apiName: "record-device-action-run", displayName: "Record device action run", primaryKeyOption: "userInput" });
export const completeDeviceActionRun = defineModifyObjectAction({ objectType: deviceActionRun, apiName: "complete-device-action-run", displayName: "Complete device action run" });
export const recordTestCredential = defineCreateObjectAction({ objectType: testCredential, apiName: "record-test-credential", displayName: "Record test credential", primaryKeyOption: "userInput" });
export const registerEnrolledController = defineCreateObjectAction({ objectType: enrolledController, apiName: "register-enrolled-controller", displayName: "Register enrolled controller", primaryKeyOption: "userInput" });
export const revokeEnrolledController = defineModifyObjectAction({ objectType: enrolledController, apiName: "revoke-enrolled-controller", displayName: "Revoke enrolled controller" });
