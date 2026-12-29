#!/usr/bin/env node
/**
 * Awai OS Golden Journey v1 — Deterministic OSDK Contract Runner (AWAI-4732, parent AWAI-4729, Item #1642).
 *
 * Canonical specs (network-awai-apex docs/agent-delivery-research-20261227.ja.md §7.5):
 *   1. gj-awai-os-01-cuttlefish-boot-webview
 *   2. gj-awai-os-02-ota-delta-rollback
 *   3. gj-awai-os-03-awaifs-mount-persist
 *   4. gj-awai-os-04-sandbox-egress-isolation
 *
 * Hard boundary:
 *   - Uses real `device-ops.mts` / `fleet-ops.mts` / `emulators.mts` OSDK contracts (`VALIDATE_ONLY -> VALIDATE_AND_EXECUTE`).
 *   - Zero ad-hoc `adb` / `ssh` / KVM / flash commands against real or VM devices.
 *   - Zero macOS GUI / Keychain / TCC verification.
 *   - Live Cuttlefish execution on `gad` is honestly marked `liveCuttlefishExecuted: false` and `liveCuttlefishStatus: "unmeasured"`.
 *   - Physical device OS flashing (`adopt-p2-physical-device-ota-flash`) is out of scope (`requiresOwner: true`).
 *
 * Usage:
 *   node tests/golden-journeys/awai-os-golden-journeys.mts [--check] [--json]
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  UPDATER_PLATFORM_CERT_SHA256,
  controlPathsAvailable,
  deviceState,
  execute,
  factsOf,
  validate,
  validateAction,
  type DevicePort,
} from "../../android/desktop/pc-ab-device/osdk/device-ops.mts";
import {
  check as checkEmulators,
  use as useEmulator,
  type Doc as EmulatorsDoc,
} from "../../android/desktop/pc-ab-device/osdk/emulators.mts";
import {
  FleetError,
  Journal,
  act,
  type Gate,
  type HostRunner,
  type Writer,
} from "../../android/desktop/pc-ab-device/osdk/fleet-ops.mts";
import { platformState } from "../../android/desktop/pc-ab-device/osdk/platform-state.mts";
import {
  runAwaifsMountPersistJourney,
  runSandboxEgressIsolationJourney,
} from "./awai-os-golden-journeys-part2.mts";

export { runAwaifsMountPersistJourney, runSandboxEgressIsolationJourney };

export const GOLDEN_JOURNEY_SCHEMA = "awai.golden-journeys.v1" as const;
export const GOLDEN_JOURNEY_REPO = "network-awai/awai-os" as const;
export const GOLDEN_JOURNEY_SCOPE = "codex:AWAI-4732" as const;
export const LIVE_CUTTLEFISH_TARGET = "gad-awai-vm-android" as const;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OSDK_DIR = path.join(REPO_ROOT, "android/desktop/pc-ab-device/osdk");
const DOC_ENDPOINT = "198.51.100.31:37123"; // RFC 5737 TEST-NET-2 placeholder (zero private IPs)
const T0 = "2026-12-27T08:00:00.000Z";
const atMin = (minutes: number): string => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

export interface JourneyCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface GoldenJourneyResult {
  readonly journeyId:
    | "gj-awai-os-01-cuttlefish-boot-webview"
    | "gj-awai-os-02-ota-delta-rollback"
    | "gj-awai-os-03-awaifs-mount-persist"
    | "gj-awai-os-04-sandbox-egress-isolation";
  readonly ok: boolean;
  readonly executionMode: "osdk-contract-deterministic";
  readonly liveCuttlefishTarget: typeof LIVE_CUTTLEFISH_TARGET;
  readonly liveCuttlefishExecuted: false;
  readonly liveCuttlefishStatus: "unmeasured";
  readonly realDeviceAcceptanceCompleted: false;
  readonly physicalFlashAttempted?: false;
  readonly physicalFlashRequiresOwner?: true;
  readonly hostMountsCount?: 0;
  readonly macosWorktreesCreated?: 0;
  readonly networkMode?: "none";
  readonly egressDenied?: true;
  readonly leftoverProcessCount?: 0;
  readonly secretsDetected?: 0;
  readonly macosGuiTccUsed: false;
  readonly proposalOnly: true;
  readonly grantsAuthority: false;
  readonly dataEqualsAuthority: false;
  readonly checks: readonly JourneyCheck[];
}

export interface GoldenJourneySuiteReport {
  readonly schema: typeof GOLDEN_JOURNEY_SCHEMA;
  readonly repo: typeof GOLDEN_JOURNEY_REPO;
  readonly policyScope: typeof GOLDEN_JOURNEY_SCOPE;
  readonly ok: boolean;
  readonly executionMode: "osdk-contract-deterministic";
  readonly liveCuttlefishTarget: typeof LIVE_CUTTLEFISH_TARGET;
  readonly liveCuttlefishExecuted: false;
  readonly liveCuttlefishStatus: "unmeasured";
  readonly realDeviceAcceptanceCompleted: false;
  readonly physicalFlashAttempted: false;
  readonly physicalFlashRequiresOwner: true;
  readonly macosGuiTccUsed: false;
  readonly proposalOnly: true;
  readonly grantsAuthority: false;
  readonly dataEqualsAuthority: false;
  readonly journeys: readonly GoldenJourneyResult[];
}

type SpyWriter = Writer & { sent: Array<[string, Record<string, unknown>]> };

function makeTempWriter(): { writer: SpyWriter; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "awai-gj-v1-"));
  const sent: Array<[string, Record<string, unknown>]> = [];
  const writer: SpyWriter = {
    journal: new Journal(dir),
    mirror: async (action, params) => {
      sent.push([action, params]);
      return "local:gj-v1";
    },
    sent,
  };
  return { writer, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function makeStubGate(): Gate {
  return { admit: () => ({ admissionId: "gj-adm-1" }), receipt: () => "gj-rcpt-1" };
}

function makeRefusingRunner(): HostRunner {
  return () => ({ ok: false, error: "host-runner-not-permitted-in-contract-journey" });
}

function loadCompiledActionNames(): Set<string> {
  const compiled = JSON.parse(readFileSync(path.join(OSDK_DIR, "device-ops-ontology.json"), "utf8")) as unknown;
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object") return;
    const meta = (node as { actionType?: { metadata?: { apiName?: string } } }).actionType?.metadata;
    if (meta?.apiName) names.add(meta.apiName);
    Object.values(node).forEach(walk);
  };
  walk(compiled);
  return names;
}

interface PortState {
  slot: "a" | "b";
  build: string;
  serialSha256: string;
  userdataBlock: string;
  dataSizeKib: string;
  updateEngineStatus: string;
  updaterOverlayInstalled: boolean;
  updaterVersionCode: number;
  rebootCount: number;
  otaTriggers: number;
  uninstallCalls: number;
}

function makeFakeDevicePort(state: PortState): DevicePort {
  return {
    adbConnect: (endpoint) => ({ ok: true, detail: `virtual connect ${endpoint}` }),
    reboot: (endpoint) => {
      state.rebootCount++;
      return { ok: true, detail: `virtual reboot ${endpoint}` };
    },
    readback: () => ({
      ok: true,
      build: state.build,
      buildType: "userdebug",
      abi: "x86_64",
      slot: state.slot,
      serialSha256: state.serialSha256,
      updateEngineStatus: state.updateEngineStatus,
      updateEngineSource: "property",
      verifiedBootState: "green",
      userState: "RUNNING_UNLOCKED",
      userdataBlock: state.userdataBlock,
      dataSizeKib: state.dataSizeKib,
      detail: "deterministic-contract-readback",
    }),
    triggerOtaCheck: () => {
      state.otaTriggers++;
      return { ok: true, detail: "virtual UpdatesCheckWorker triggered", jobId: 7 };
    },
    mdnsServices: () => [],
    updaterJobs: () => ({ ok: true, rows: [], scheduledJobIds: [7], detail: "virtual-idle" }),
    updaterOpen: () => ({ ok: true, detail: "virtual-open" }),
    uiNodes: () => [],
    tap: () => {},
    back: () => {},
    home: () => {},
    sleep: () => {},
    agentAccessState: () => ({
      ok: true,
      installed: true,
      hasAgentAccessActivity: true,
      hasLeaseOverlayService: true,
      hasLeaseReceiver: true,
      settingsTileResolves: true,
      grantedPermissions: { MANAGE_DEBUGGING: true, WRITE_SECURE_SETTINGS: true },
      adbWifiEnabled: true,
      developmentSettingsEnabled: true,
      leaseServiceRunning: false,
      leaseActive: false,
      mdnsConnectPresent: true,
      mdnsPairingPresent: false,
      detail: "virtual-ok",
    }),
    agentAccessOpen: () => ({ ok: true, detail: "virtual-open" }),
    userState: () => ({ ok: true, state: "RUNNING_UNLOCKED", detail: "user 0 RUNNING_UNLOCKED" }),
    platformState: (_endpoint, now) => platformState(() => "", now),
    windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "virtual-unlocked" }),
    inputKey: (_endpoint, keycode) => ({ ok: true, detail: `virtual ${keycode}` }),
    inputText: () => ({ ok: true, detail: "virtual redacted" }),
    inspectUpdaterApk: () => ({
      ok: true,
      sha256: "0".repeat(64),
      packageName: "org.lineageos.updater",
      versionCode: 2,
      verified: false,
      signerCount: 0,
      detail: "unsigned-contract-stub",
    }),
    updaterPackageInfo: () => ({
      ok: true,
      installed: true,
      apkPath: state.updaterOverlayInstalled ? "/data/app/org.lineageos.updater/base.apk" : "/system_ext/priv-app/Updater/Updater.apk",
      versionCode: state.updaterVersionCode,
      certSha256: UPDATER_PLATFORM_CERT_SHA256,
      isUpdatedSystemApp: state.updaterOverlayInstalled,
      defaultToDeviceProtectedStorage: true,
      detail: "virtual-updater-info",
    }),
    installUpdaterApk: () => ({ ok: false, detail: "disabled-in-contract-journey" }),
    uninstallUpdaterUpdate: () => {
      state.uninstallCalls++;
      state.updaterOverlayInstalled = false;
      state.updaterVersionCode = 1;
      return { ok: true, exitCode: 0, detail: "virtual-overlay-removed" };
    },
    legacyOsdkPackageInfo: (_endpoint, pkg) => ({ ok: true, packageName: pkg, installed: false, isDataApp: false, detail: "absent" }),
    uninstallLegacyOsdkApp: () => ({ ok: false, detail: "disabled-in-contract-journey" }),
    screenNavState: () => ({
      ok: true,
      accessibility: { accessibilityEnabled: true, serviceEnabled: true, serviceBound: true, capabilities: 129 },
      hierarchy: { hierarchyAvailable: true, sensitiveScreenRedacted: false, nodeCount: 1, clickableCount: 0, packages: ["network.awai.home"], redaction: "ADR-0093" },
      itonami: { installed: true, versionCode: "1004", postNotificationsRequested: false, recordAudioGranted: true, recordAudioAppOpMode: "allow" },
      agentAccess: { installed: true, versionCode: "2", postNotificationsRequested: true, postNotificationsGranted: true, systemAlertWindowAppOpMode: "default" },
      detail: "virtual-ok",
    }),
    adbPair: () => ({ ok: false, detail: "disabled-in-contract-journey" }),
    agentAccessDiagnostics: () => ({ ok: true, totalLines: 0, lines: [], detail: "virtual-empty", redaction: "ADR-0093" }),
  };
}

export async function runCuttlefishBootWebviewJourney(): Promise<GoldenJourneyResult> {
  const checks: JourneyCheck[] = [];
  const emuDoc = JSON.parse(readFileSync(path.join(OSDK_DIR, "emulators.json"), "utf8")) as EmulatorsDoc;
  const emuErrors = checkEmulators(emuDoc);
  const uiPolicy = useEmulator(emuDoc, "ui");
  const webview157Run = emuDoc.runs.find((r) => r.runId === "cf-crosvm-gpu-webview157");
  checks.push({
    id: "emulators-policy-cuttlefish-webview157",
    passed:
      emuErrors.length === 0 &&
      uiPolicy.environmentId === "cuttlefish" &&
      Boolean(webview157Run?.ok && webview157Run.android === "17" && webview157Run.webview === "157" && webview157Run.abi === "x86_64"),
    detail: `errors=${emuErrors.length} env=${uiPolicy.environmentId} webview=${webview157Run?.webview ?? "unmeasured"}`,
  });

  const inv = JSON.parse(readFileSync(path.join(OSDK_DIR, "device-inventory.json"), "utf8")) as {
    devices: Array<{ deviceId: string; kind: string; os: string }>;
  };
  const cfInv = inv.devices.find((d) => d.deviceId === "gad-cuttlefish");
  checks.push({
    id: "inventory-has-gad-cuttlefish-android17",
    passed: Boolean(cfInv && cfInv.kind === "android-virtual" && cfInv.os.includes("Android 17")),
    detail: `kind=${cfInv?.kind ?? "missing"} os=${cfInv?.os ?? "missing"}`,
  });

  const rawSerial = "SYNTHETIC-CF-UNIT-001";
  const serialSha = sha256Hex(rawSerial);
  const state: PortState = {
    slot: "a",
    build: "generic/aosp_cf_x86_64_only_phone:17/webview-157",
    serialSha256: serialSha,
    userdataBlock: "vda1",
    dataSizeKib: "8388608",
    updateEngineStatus: "UPDATE_STATUS_IDLE",
    updaterOverlayInstalled: false,
    updaterVersionCode: 1,
    rebootCount: 0,
    otaTriggers: 0,
    uninstallCalls: 0,
  };

  const { writer, cleanup } = makeTempWriter();
  try {
    const deviceId = "gad-cuttlefish-gj1";
    await act(writer, "register-device", {
      deviceId, unitId: deviceId, model: "Cuttlefish Android 17 (contract)", serialSha256: serialSha,
      abi: "x86_64", build: state.build, buildType: "userdebug", slot: "a", wiredMac: "02:00:00:00:00:01",
      updateEngineStatus: "UPDATE_STATUS_IDLE", otaWindow: JSON.stringify({ open: false }), userState: "RUNNING_UNLOCKED", readbackAt: T0,
    });
    await act(writer, "record-control-path", { pathId: `${deviceId}.wired-adb`, deviceId, kind: "wired-adb", availability: "confirmed", evidence: "observed", endpoint: DOC_ENDPOINT, observedAt: T0 });
    await act(writer, "record-control-path", { pathId: `${deviceId}.wifi-adb`, deviceId, kind: "wifi-adb", availability: "confirmed", evidence: "observed", endpoint: DOC_ENDPOINT, observedAt: atMin(-45) });

    const paths = controlPathsAvailable(factsOf(writer, deviceId).controlPaths, atMin(1));
    const stalePathRefused = validateAction("readback-device", "gj1-stale-path", factsOf(writer, deviceId), atMin(1), "VALIDATE_ONLY");
    checks.push({
      id: "control-path-freshness-distinguished",
      passed:
        paths.available.includes("wired-adb") &&
        paths.stale.includes("wifi-adb") &&
        stalePathRefused.decision === "fail-closed-block" &&
        stalePathRefused.reasons.includes("stale-control-path:wifi-adb"),
      detail: `available=${paths.available.join(",")} stale=${paths.stale.join(",")} staleRefused=${stalePathRefused.decision}`,
    });

    // Refresh the stale wifi-adb path via OSDK action before running VALIDATE_ONLY -> VALIDATE_AND_EXECUTE.
    await act(writer, "update-control-path", { pathId: `${deviceId}.wifi-adb`, availability: "confirmed", endpoint: DOC_ENDPOINT, observedAt: T0 });
    const ctx = { writer, runner: makeRefusingRunner(), port: makeFakeDevicePort(state), gate: makeStubGate(), now: () => atMin(1) };
    const v = await validate(ctx, "readback-device", deviceId, { runId: "gj1-readback", issueKey: "AWAI-4732" });
    let wrongReceiptBlocked = false;
    try {
      await execute(ctx, "gj1-readback", "0".repeat(64), "contract-test");
    } catch (err) {
      wrongReceiptBlocked = err instanceof FleetError && err.code === "DEVICE_ACTION_REFUSED";
    }
    const v2 = await validate(ctx, "readback-device", deviceId, { runId: "gj1-readback-ok", issueKey: "AWAI-4732" });
    const execRes = await execute(ctx, "gj1-readback-ok", v2.receipt, "contract-test");
    let replayBlocked = false;
    try {
      await execute(ctx, "gj1-readback-ok", v2.receipt, "contract-test");
    } catch (err) {
      replayBlocked = err instanceof FleetError && err.code === "NOT_VALIDATED";
    }

    const stored = deviceState(writer, deviceId);
    const compiled = loadCompiledActionNames();
    const allActionsCompiled = writer.sent.every(([name]) => compiled.has(name));
    const noRawSerial = !JSON.stringify(writer.journal.lines()).includes(rawSerial);
    const staleBlocked = validateAction("reboot-device", "gj1-stale", factsOf(writer, deviceId), atMin(45), "VALIDATE_ONLY").decision === "fail-closed-block";

    checks.push({
      id: "two-phase-readback-and-receipt-guards",
      passed: v.decision === "allow-validate-only" && wrongReceiptBlocked && execRes.state === "done" && replayBlocked && staleBlocked,
      detail: `wrongReceipt=${wrongReceiptBlocked} replay=${replayBlocked} staleBlocked=${staleBlocked}`,
    });
    checks.push({
      id: "compiled-ontology-and-adr0093-no-raw-serial",
      passed: allActionsCompiled && noRawSerial && stored.device.serialSha256 === serialSha && String(stored.device.build).includes("webview-157"),
      detail: `compiled=${allActionsCompiled} noRawSerial=${noRawSerial}`,
    });
  } finally {
    cleanup();
  }

  return {
    journeyId: "gj-awai-os-01-cuttlefish-boot-webview",
    ok: checks.every((c) => c.passed),
    executionMode: "osdk-contract-deterministic",
    liveCuttlefishTarget: LIVE_CUTTLEFISH_TARGET,
    liveCuttlefishExecuted: false,
    liveCuttlefishStatus: "unmeasured",
    realDeviceAcceptanceCompleted: false,
    macosGuiTccUsed: false,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    checks,
  };
}

export async function runOtaDeltaRollbackJourney(): Promise<GoldenJourneyResult> {
  const checks: JourneyCheck[] = [];
  const serialSha = sha256Hex("SYNTHETIC-OTA-UNIT-002");
  const state: PortState = {
    slot: "a",
    build: "awai/cf-ota-contract:17/slot-a-v1",
    serialSha256: serialSha,
    userdataBlock: "vda1",
    dataSizeKib: "16337788",
    updateEngineStatus: "UPDATE_STATUS_IDLE",
    updaterOverlayInstalled: true,
    updaterVersionCode: 2,
    rebootCount: 0,
    otaTriggers: 0,
    uninstallCalls: 0,
  };

  const { writer, cleanup } = makeTempWriter();
  try {
    const deviceId = "gad-cuttlefish-gj2";
    await act(writer, "register-device", {
      deviceId, unitId: deviceId, model: "Awai OS OTA target (contract)", serialSha256: serialSha,
      abi: "x86_64", build: state.build, buildType: "userdebug", slot: "a", wiredMac: "02:00:00:00:00:02",
      updateEngineStatus: "UPDATE_STATUS_IDLE", otaWindow: JSON.stringify({ open: true }), userState: "RUNNING_UNLOCKED", readbackAt: T0,
    });
    await act(writer, "record-control-path", { pathId: `${deviceId}.wired-adb`, deviceId, kind: "wired-adb", availability: "confirmed", evidence: "observed", endpoint: DOC_ENDPOINT, observedAt: T0 });
    await act(writer, "record-control-path", { pathId: `${deviceId}.wifi-adb`, deviceId, kind: "wifi-adb", availability: "confirmed", evidence: "observed", endpoint: DOC_ENDPOINT, observedAt: T0 });

    const ctx = { writer, runner: makeRefusingRunner(), port: makeFakeDevicePort(state), gate: makeStubGate(), now: () => atMin(1) };
    const vPre = await validate(ctx, "readback-device", deviceId, { runId: "gj2-pre", issueKey: "AWAI-4732" });
    await execute(ctx, "gj2-pre", vPre.receipt, "contract-test");
    const baseline = { ...deviceState(writer, deviceId).device };
    const baselineDigest = sha256Hex(JSON.stringify({
      slot: baseline.slot, verifiedBootState: baseline.verifiedBootState,
      serialSha256: baseline.serialSha256, userdataBlock: baseline.userdataBlock, dataSizeKib: baseline.dataSizeKib,
    }));

    const baseFacts = factsOf(writer, deviceId);
    const badApk = validateAction("install-updater-apk", "gj2-bad-apk", baseFacts, atMin(1), "VALIDATE_ONLY", undefined, { apk: "/tmp/u.apk", apkSha256: "not-a-sha" });
    const closedWin = validateAction("trigger-ota-check", "gj2-closed", { ...baseFacts, otaWindowOpen: false }, atMin(1), "VALIDATE_ONLY");
    const lockedUser = validateAction("trigger-ota-check", "gj2-locked", { ...baseFacts, userState: "RUNNING_LOCKED" }, atMin(1), "VALIDATE_ONLY");
    const busyEngine = validateAction("trigger-ota-check", "gj2-busy", { ...baseFacts, updateEngineStatus: "UPDATE_STATUS_FINALIZING" }, atMin(1), "VALIDATE_ONLY");
    const noExpectBytes = validateAction("updater-install", "gj2-no-bytes", baseFacts, atMin(1), "VALIDATE_ONLY");
    const badReceipt = validateAction("trigger-ota-check", "gj2-bad-rcpt", baseFacts, atMin(1), "VALIDATE_AND_EXECUTE", "0".repeat(64));

    checks.push({
      id: "pre-ota-fail-closed-guards",
      passed:
        badApk.reasons.includes("apk-sha256-invalid") &&
        closedWin.reasons.includes("ota-window-not-open:false") &&
        lockedUser.reasons.includes("user-not-unlocked:RUNNING_LOCKED") &&
        busyEngine.reasons.includes("update-engine-not-idle:UPDATE_STATUS_FINALIZING") &&
        noExpectBytes.reasons.includes("expect-bytes-required") &&
        badReceipt.reasons.includes("validate-receipt-missing-or-stale"),
      detail: `badApk=${badApk.reasons.length > 0} closed=${closedWin.reasons.length > 0} locked=${lockedUser.reasons.length > 0} busy=${busyEngine.reasons.length > 0}`,
    });

    const vOta = await validate(ctx, "trigger-ota-check", deviceId, { runId: "gj2-ota-check", issueKey: "AWAI-4732" });
    const rOta = await execute(ctx, "gj2-ota-check", vOta.receipt, "contract-test");

    // Simulate staged delta payload on slot B pending reboot, then health-probe failure rolling back to slot A.
    state.updateEngineStatus = "UPDATE_STATUS_UPDATED_NEED_REBOOT";
    await act(writer, "update-device", { deviceId, updateEngineStatus: state.updateEngineStatus });
    const wifiOnlyFacts = { ...factsOf(writer, deviceId), controlPaths: factsOf(writer, deviceId).controlPaths.filter((p) => p.kind === "wifi-adb") };
    const wifiOnlyReboot = validateAction("reboot-device", "gj2-wifi-rb", wifiOnlyFacts, atMin(1), "VALIDATE_ONLY");
    const vReboot = await validate(ctx, "reboot-device", deviceId, { runId: "gj2-reboot", issueKey: "AWAI-4732" });
    const rReboot = await execute(ctx, "gj2-reboot", vReboot.receipt, "contract-test");

    // Simulated automatic A/B rollback restores slot A digest and returns update_engine to IDLE.
    state.slot = "a";
    state.updateEngineStatus = "UPDATE_STATUS_IDLE";
    const vPost = await validate(ctx, "readback-device", deviceId, { runId: "gj2-post-rb", issueKey: "AWAI-4732" });
    await execute(ctx, "gj2-post-rb", vPost.receipt, "contract-test");
    const after = deviceState(writer, deviceId).device;
    const afterDigest = sha256Hex(JSON.stringify({
      slot: after.slot, verifiedBootState: after.verifiedBootState,
      serialSha256: after.serialSha256, userdataBlock: after.userdataBlock, dataSizeKib: after.dataSizeKib,
    }));

    const vClean = await validate(ctx, "uninstall-updater-update", deviceId, { runId: "gj2-clean", issueKey: "AWAI-4732" });
    const rClean = await execute(ctx, "gj2-clean", vClean.receipt, "contract-test");

    checks.push({
      id: "ota-check-reboot-and-control-path-plan",
      passed:
        rOta.state === "done" &&
        state.otaTriggers === 1 &&
        vReboot.remainingControlPaths.includes("wired-adb") &&
        rReboot.state === "done" &&
        wifiOnlyReboot.humanSteps.some((s) => s.restoresControl === "wifi-adb"),
      detail: `ota=${rOta.state} reboot=${rReboot.state} wifiRestoreStep=${wifiOnlyReboot.humanSteps.length}`,
    });
    checks.push({
      id: "slot-a-rollback-digest-parity-and-overlay-cleanup",
      passed: baselineDigest === afterDigest && after.slot === "a" && rClean.state === "done" && state.uninstallCalls === 1,
      detail: `digestMatch=${baselineDigest === afterDigest} clean=${rClean.state}`,
    });
  } finally {
    cleanup();
  }

  return {
    journeyId: "gj-awai-os-02-ota-delta-rollback",
    ok: checks.every((c) => c.passed),
    executionMode: "osdk-contract-deterministic",
    liveCuttlefishTarget: LIVE_CUTTLEFISH_TARGET,
    liveCuttlefishExecuted: false,
    liveCuttlefishStatus: "unmeasured",
    realDeviceAcceptanceCompleted: false,
    physicalFlashAttempted: false,
    physicalFlashRequiresOwner: true,
    macosGuiTccUsed: false,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    checks,
  };
}

export async function runAllGoldenJourneys(): Promise<GoldenJourneySuiteReport> {
  const journeys: GoldenJourneyResult[] = [
    await runCuttlefishBootWebviewJourney(),
    await runOtaDeltaRollbackJourney(),
    await runAwaifsMountPersistJourney(),
    await runSandboxEgressIsolationJourney(),
  ];
  return {
    schema: GOLDEN_JOURNEY_SCHEMA,
    repo: GOLDEN_JOURNEY_REPO,
    policyScope: GOLDEN_JOURNEY_SCOPE,
    ok: journeys.every((j) => j.ok),
    executionMode: "osdk-contract-deterministic",
    liveCuttlefishTarget: LIVE_CUTTLEFISH_TARGET,
    liveCuttlefishExecuted: false,
    liveCuttlefishStatus: "unmeasured",
    realDeviceAcceptanceCompleted: false,
    physicalFlashAttempted: false,
    physicalFlashRequiresOwner: true,
    macosGuiTccUsed: false,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    journeys,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const report = await runAllGoldenJourneys();
  if (asJson) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    for (const j of report.journeys) {
      console.log(`${j.ok ? "PASS" : "FAIL"}  ${j.journeyId}  mode=${j.executionMode} liveCuttlefish=${j.liveCuttlefishStatus}`);
      for (const c of j.checks) console.log(`  ${c.passed ? "ok" : "FAIL"}  ${c.id} (${c.detail})`);
    }
  }
  process.exit(report.ok ? 0 : 1);
}
