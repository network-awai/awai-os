#!/usr/bin/env node
/**
 * Cuttlefish Snapshot Restore & A/B OTA Rollback OSDK Contract (AWAI-4791, parent AWAI-4729, Item #1688).
 *
 * Canonical scope: network-awai/network-awai-apex docs/agent-delivery-research-20261227.ja.md §7.2
 * (`adopt-p1-awai-os-ota-and-vm-snapshot`).
 *
 * Invariants:
 *   - All device/VM actions execute through real `device-ops.mts` VALIDATE_ONLY -> VALIDATE_AND_EXECUTE contracts.
 *   - Refuses any operation that drops the last agent ControlPath without a restoring HumanStep.
 *   - Isolates physical device OS flashing (`adopt-p2-physical-device-ota-flash`) strictly as `requiresOwner: true`.
 *   - Zero ad-hoc adb / ssh / KVM / flash commands; zero macOS GUI / Keychain / TCC verification.
 *   - Live Cuttlefish execution on `gad` is honestly marked `liveCuttlefishExecuted: false`,
 *     `liveCuttlefishStatus: "unmeasured"`.
 *   - Ephemeral Ed25519 keys are generated in memory only for deterministic signature checks (ADR-0093).
 *
 * Usage:
 *   node android/desktop/pc-ab-device/osdk/cuttlefish-snapshot-ota-contract.mts [--check] [--json]
 */
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  HUMAN_STEP_SIGNALS,
  UPDATER_PLATFORM_CERT_SHA256,
  controlPathsAvailable,
  deviceState,
  execute,
  factsOf,
  humanNext,
  validate,
  validateAction,
  type ControlPathFact,
  type ControlPathKind,
  type DevicePort,
  type HumanStep,
  type ObservedSignal,
} from "./device-ops.mts";
import { check as checkEmulators, use as useEmulator, type Doc as EmulatorsDoc } from "./emulators.mts";
import { FleetError, Journal, act, type Gate, type HostRunner, type Writer } from "./fleet-ops.mts";
import { platformState } from "./platform-state.mts";

export const SNAPSHOT_OTA_CONTRACT_SCHEMA = "awai.cuttlefish-snapshot-ota-contract.v1" as const;
export const SNAPSHOT_OTA_POLICY_SCOPE = "codex:AWAI-4791" as const;
export const SNAPSHOT_OTA_REPO = "network-awai/awai-os" as const;
export const LIVE_CUTTLEFISH_TARGET = "gad-awai-vm-android" as const;
export const PHYSICAL_FLASH_SCOPE_ID = "adopt-p2-physical-device-ota-flash" as const;

const OSDK_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOC_ENDPOINT = "198.51.100.31:37123"; // RFC 5737 TEST-NET-2 placeholder (zero private IPs)
const T0 = "2026-12-29T08:00:00.000Z";
const atMin = (minutes: number): string => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const sha256Hex = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export interface SnapshotRestoreRequest {
  readonly runId: string;
  readonly deviceId: string;
  readonly targetKind: "cuttlefish-vm" | "physical-device";
  readonly executionPlane: string;
  readonly baseSnapshotSha256: string;
  readonly overlayDeltaSha256: string;
  readonly hostMountsCount: number;
  readonly macosWorktreesCreated: number;
  readonly nowIso: string;
  readonly controlPaths: readonly ControlPathFact[];
  readonly removesControlPaths?: readonly ControlPathKind[];
  readonly humanSteps?: readonly HumanStep[];
}

export interface SnapshotRestoreReceipt {
  readonly schema: typeof SNAPSHOT_OTA_CONTRACT_SCHEMA;
  readonly phase: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";
  readonly decision: "allow-validate-only" | "allow-execute" | "fail-closed-block";
  readonly requiresOwner: boolean;
  readonly reasons: readonly string[];
  readonly receiptDigest: string;
  readonly remainingControlPaths: readonly ControlPathKind[];
  readonly liveCuttlefishExecuted: false;
  readonly liveCuttlefishStatus: "unmeasured";
  readonly proposalOnly: true;
  readonly grantsAuthority: false;
  readonly dataEqualsAuthority: false;
}

export interface SimulatedVmSnapshotState {
  restoredBaseSha256: string | null;
  restoredOverlaySha256: string | null;
  slot: "a" | "b";
  verifiedBootState: "green" | "orange";
  readonly consumedRuns: Set<string>;
}

export function createInitialSnapshotState(): SimulatedVmSnapshotState {
  return {
    restoredBaseSha256: null,
    restoredOverlaySha256: null,
    slot: "a",
    verifiedBootState: "green",
    consumedRuns: new Set<string>(),
  };
}

function restoreDigest(req: SnapshotRestoreRequest, remaining: readonly ControlPathKind[]): string {
  return sha256Hex(
    stableStringify({
      schema: SNAPSHOT_OTA_CONTRACT_SCHEMA,
      policyScope: SNAPSHOT_OTA_POLICY_SCOPE,
      runId: req.runId,
      deviceId: req.deviceId,
      targetKind: req.targetKind,
      executionPlane: req.executionPlane,
      baseSnapshotSha256: req.baseSnapshotSha256,
      overlayDeltaSha256: req.overlayDeltaSha256,
      hostMountsCount: req.hostMountsCount,
      macosWorktreesCreated: req.macosWorktreesCreated,
      nowIso: req.nowIso,
      controlPaths: req.controlPaths,
      removesControlPaths: req.removesControlPaths ?? [],
      humanSteps: req.humanSteps ?? [],
      remainingControlPaths: remaining,
    }),
  );
}

function validateHumanSteps(steps: readonly HumanStep[]): string[] {
  const reasons: string[] = [];
  const ids = new Set(steps.map((s) => s.stepId));
  for (const s of steps) {
    if (!ID_RE.test(s.stepId)) reasons.push(`human-step-id:${s.stepId}`);
    if (!s.instruction.trim()) reasons.push(`human-step-no-instruction:${s.stepId}`);
    if (!s.precondition.trim()) reasons.push(`human-step-no-precondition:${s.stepId}`);
    if (!(HUMAN_STEP_SIGNALS as readonly string[]).includes(s.completionSignal.kind) || !s.completionSignal.match.trim()) {
      reasons.push(`human-step-no-completion-signal:${s.stepId}`);
    }
    for (const dep of s.after) {
      if (!ids.has(dep)) reasons.push(`human-step-unknown-after:${s.stepId}->${dep}`);
    }
  }
  return reasons;
}

export function validateCuttlefishSnapshotRestore(req: SnapshotRestoreRequest): SnapshotRestoreReceipt {
  const reasons: string[] = [];
  if (!ID_RE.test(req.runId)) reasons.push("run-id-invalid");
  if (!ID_RE.test(req.deviceId)) reasons.push("device-id-invalid");
  if (!SHA256_RE.test(req.baseSnapshotSha256)) reasons.push("base-snapshot-sha256-invalid");
  if (!SHA256_RE.test(req.overlayDeltaSha256)) reasons.push("overlay-delta-sha256-invalid");
  if (req.executionPlane !== "awai-vm-android") reasons.push(`invalid-execution-plane:${req.executionPlane}`);
  if (req.hostMountsCount !== 0) reasons.push(`host-mounts-forbidden:${req.hostMountsCount}`);
  if (req.macosWorktreesCreated !== 0) reasons.push(`macos-worktrees-forbidden:${req.macosWorktreesCreated}`);

  const requiresOwner = req.targetKind === "physical-device";
  if (requiresOwner) reasons.push(`physical-device-flash-requires-owner:${PHYSICAL_FLASH_SCOPE_ID}`);

  const paths = controlPathsAvailable([...req.controlPaths], req.nowIso);
  const needed: ControlPathKind[] = ["wired-adb", "wifi-adb"];
  for (const staleKind of paths.stale) {
    if (needed.includes(staleKind)) reasons.push(`stale-control-path:${staleKind}`);
  }
  if (!needed.some((k) => paths.available.includes(k))) {
    reasons.push("no-control-path:wired-adb|wifi-adb");
  }

  const removed = new Set(req.removesControlPaths ?? []);
  const remaining = paths.available.filter((k) => !removed.has(k));
  const steps = req.humanSteps ?? [];
  reasons.push(...validateHumanSteps(steps));
  const agentPathSurvives = remaining.some((k) => k !== "pxe");
  if (!agentPathSurvives && !steps.some((s) => Boolean(s.restoresControl))) {
    reasons.push("control-path-loss-without-restore-step");
  }

  const receiptDigest = restoreDigest(req, remaining);
  return {
    schema: SNAPSHOT_OTA_CONTRACT_SCHEMA,
    phase: "VALIDATE_ONLY",
    decision: reasons.length === 0 ? "allow-validate-only" : "fail-closed-block",
    requiresOwner,
    reasons,
    receiptDigest,
    remainingControlPaths: remaining,
    liveCuttlefishExecuted: false,
    liveCuttlefishStatus: "unmeasured",
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
  };
}

export function executeCuttlefishSnapshotRestore(
  req: SnapshotRestoreRequest,
  receiptDigest: string,
  state: SimulatedVmSnapshotState,
): SnapshotRestoreReceipt {
  const checked = validateCuttlefishSnapshotRestore(req);
  const reasons = [...checked.reasons];
  if (checked.decision === "allow-validate-only") {
    if (receiptDigest !== checked.receiptDigest) reasons.push("validate-receipt-missing-or-stale");
    if (state.consumedRuns.has(req.runId)) reasons.push("validate-receipt-replayed");
  }
  if (reasons.length > 0) {
    return {
      ...checked,
      phase: "VALIDATE_AND_EXECUTE",
      decision: "fail-closed-block",
      reasons,
    };
  }
  state.consumedRuns.add(req.runId);
  state.restoredBaseSha256 = req.baseSnapshotSha256;
  state.restoredOverlaySha256 = req.overlayDeltaSha256;
  state.slot = "a";
  state.verifiedBootState = "green";
  return {
    ...checked,
    phase: "VALIDATE_AND_EXECUTE",
    decision: "allow-execute",
    reasons: [],
  };
}

export interface PhysicalDeviceFlashRequest {
  readonly scopeId: string;
  readonly targetKind: "physical-device";
  readonly operation: "os-flash";
  readonly deviceId: string;
  readonly rollbackSlotVerified: boolean;
  readonly targetDeviceConfirmed: boolean;
  readonly humanStepIds: readonly string[];
  readonly ownerApprovalRef?: string;
}

export interface PhysicalDeviceFlashGateResult {
  readonly schema: typeof SNAPSHOT_OTA_CONTRACT_SCHEMA;
  readonly scopeId: string;
  readonly decision: "fail-closed-block" | "requires-owner-gate";
  readonly requiresOwner: true;
  readonly physicalFlashAttempted: false;
  readonly autonomousExecutionPermitted: false;
  readonly reasons: readonly string[];
}

export function evaluatePhysicalDeviceFlashGate(req: PhysicalDeviceFlashRequest): PhysicalDeviceFlashGateResult {
  const reasons: string[] = [];
  if (req.scopeId !== PHYSICAL_FLASH_SCOPE_ID) reasons.push(`unexpected-scope-id:${req.scopeId}`);
  if (!ID_RE.test(req.deviceId)) reasons.push("device-id-invalid");
  if (!req.rollbackSlotVerified) reasons.push("rollback-slot-unverified");
  if (!req.targetDeviceConfirmed) reasons.push("target-device-unconfirmed");
  if (req.humanStepIds.length === 0) reasons.push("human-step-required");
  if (!req.ownerApprovalRef?.trim()) reasons.push("owner-approval-required");
  return {
    schema: SNAPSHOT_OTA_CONTRACT_SCHEMA,
    scopeId: req.scopeId,
    decision: reasons.length === 0 ? "requires-owner-gate" : "fail-closed-block",
    requiresOwner: true,
    physicalFlashAttempted: false,
    autonomousExecutionPermitted: false,
    reasons,
  };
}

export interface OtaDeltaManifest {
  readonly channel: "pilot";
  readonly buildSequence: number;
  readonly targetSlot: "a" | "b";
  readonly changedBlockCount: number;
  readonly payloadBytes: number;
  readonly payloadSha256: string;
  readonly keyId: string;
  readonly expiresAtSec: number;
}

export interface SignedOtaDeltaEnvelope {
  readonly manifest: OtaDeltaManifest;
  readonly signatureB64: string;
}

export interface OtaSlotState {
  readonly activeSlot: "a" | "b";
  readonly stagedSlot: "a" | "b" | null;
  readonly currentBuildSequence: number;
  readonly slotHealthy: Readonly<Record<"a" | "b", boolean>>;
  readonly slotBootAttemptsRemaining: Readonly<Record<"a" | "b", number>>;
  readonly trustedKeysById: Readonly<Record<string, string>>;
}

function canonicalManifest(manifest: OtaDeltaManifest): string {
  return stableStringify(manifest);
}

export function signOtaDeltaEnvelope(manifest: OtaDeltaManifest, privateKeyPem: string): SignedOtaDeltaEnvelope {
  const sig = sign(null, Buffer.from(canonicalManifest(manifest), "utf8"), privateKeyPem);
  return { manifest, signatureB64: sig.toString("base64") };
}

export function admitSignedOtaDelta(
  state: OtaSlotState,
  envelope: SignedOtaDeltaEnvelope,
  payload: Buffer,
  actualChangedBlockCount: number,
  nowSec: number,
): { ok: boolean; reason?: string; nextState: OtaSlotState } {
  const { manifest, signatureB64 } = envelope;
  const spkiB64 = state.trustedKeysById[manifest.keyId];
  if (!spkiB64) return { ok: false, reason: "untrusted-signing-key", nextState: state };
  const pubKey = createPublicKey({ key: Buffer.from(spkiB64, "base64"), format: "der", type: "spki" });
  const validSig = verify(null, Buffer.from(canonicalManifest(manifest), "utf8"), pubKey, Buffer.from(signatureB64, "base64"));
  if (!validSig) return { ok: false, reason: "invalid-signature", nextState: state };
  if (manifest.expiresAtSec <= nowSec) return { ok: false, reason: "manifest-expired", nextState: state };
  if (manifest.buildSequence <= state.currentBuildSequence) return { ok: false, reason: "ota-downgrade-refused", nextState: state };
  if (actualChangedBlockCount !== manifest.changedBlockCount || actualChangedBlockCount <= 0) {
    return { ok: false, reason: "changed-block-count-mismatch", nextState: state };
  }
  if (payload.length !== manifest.payloadBytes || sha256Hex(payload) !== manifest.payloadSha256) {
    return { ok: false, reason: "payload-digest-mismatch", nextState: state };
  }
  const inactiveSlot: "a" | "b" = state.activeSlot === "a" ? "b" : "a";
  if (manifest.targetSlot !== inactiveSlot) return { ok: false, reason: "cannot-overwrite-active-slot", nextState: state };
  return {
    ok: true,
    nextState: {
      ...state,
      stagedSlot: inactiveSlot,
      slotHealthy: { ...state.slotHealthy, [inactiveSlot]: false },
      slotBootAttemptsRemaining: { ...state.slotBootAttemptsRemaining, [inactiveSlot]: 3 },
    },
  };
}

export function simulateHealthFailureAndRollback(
  state: OtaSlotState,
  slotHealthProbePassed: boolean,
): { bootedSlot: "a" | "b"; rolledBack: boolean; nextState: OtaSlotState } {
  if (!state.stagedSlot) return { bootedSlot: state.activeSlot, rolledBack: false, nextState: state };
  const candidate = state.stagedSlot;
  if (slotHealthProbePassed) {
    return {
      bootedSlot: candidate,
      rolledBack: false,
      nextState: {
        ...state,
        activeSlot: candidate,
        stagedSlot: null,
        currentBuildSequence: state.currentBuildSequence + 1,
        slotHealthy: { ...state.slotHealthy, [candidate]: true },
        slotBootAttemptsRemaining: { ...state.slotBootAttemptsRemaining, [candidate]: 0 },
      },
    };
  }
  return {
    bootedSlot: state.activeSlot,
    rolledBack: true,
    nextState: {
      ...state,
      stagedSlot: null,
      slotHealthy: { ...state.slotHealthy, [candidate]: false },
      slotBootAttemptsRemaining: { ...state.slotBootAttemptsRemaining, [candidate]: 0 },
    },
  };
}

export interface ContractCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface SnapshotOtaContractReport {
  readonly schema: typeof SNAPSHOT_OTA_CONTRACT_SCHEMA;
  readonly repo: typeof SNAPSHOT_OTA_REPO;
  readonly policyScope: typeof SNAPSHOT_OTA_POLICY_SCOPE;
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
  readonly checks: readonly ContractCheck[];
}

function loadCompiledActionNames(): Set<string> {
  const compiled = JSON.parse(readFileSync(path.join(OSDK_DIR, "device-ops-ontology.json"), "utf8")) as unknown;
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    const meta = (node as { actionType?: { metadata?: { apiName?: string } } }).actionType?.metadata;
    if (meta?.apiName) names.add(meta.apiName);
    Object.values(node).forEach(walk);
  };
  walk(compiled);
  return names;
}

function makeFakePort(state: { slot: "a" | "b"; serialSha256: string; updateEngineStatus: string; otaTriggers: number; reboots: number }): DevicePort {
  return {
    adbConnect: (ep) => ({ ok: true, detail: `virtual connect ${ep}` }),
    reboot: (ep) => { state.reboots++; return { ok: true, detail: `virtual reboot ${ep}` }; },
    readback: () => ({
      ok: true, build: "awai/cf-wave2:17/slot-a-v1", buildType: "userdebug", abi: "x86_64",
      slot: state.slot, serialSha256: state.serialSha256, updateEngineStatus: state.updateEngineStatus,
      updateEngineSource: "property", verifiedBootState: "green", userState: "RUNNING_UNLOCKED",
      userdataBlock: "vda1", dataSizeKib: "16337788", detail: "wave2-contract-readback",
    }),
    triggerOtaCheck: () => { state.otaTriggers++; return { ok: true, detail: "virtual ota check", jobId: 7 }; },
    mdnsServices: () => [],
    updaterJobs: () => ({ ok: true, rows: [], scheduledJobIds: [7], detail: "virtual-idle" }),
    updaterOpen: () => ({ ok: true, detail: "virtual-open" }),
    uiNodes: () => [], tap: () => {}, back: () => {}, home: () => {}, sleep: () => {},
    agentAccessState: () => ({
      ok: true, installed: true, hasAgentAccessActivity: true, hasLeaseOverlayService: true, hasLeaseReceiver: true,
      settingsTileResolves: true, grantedPermissions: { MANAGE_DEBUGGING: true, WRITE_SECURE_SETTINGS: true },
      adbWifiEnabled: true, developmentSettingsEnabled: true, leaseServiceRunning: false, leaseActive: false,
      mdnsConnectPresent: true, mdnsPairingPresent: false, detail: "virtual-ok",
    }),
    agentAccessOpen: () => ({ ok: true, detail: "virtual-open" }),
    userState: () => ({ ok: true, state: "RUNNING_UNLOCKED", detail: "user 0 RUNNING_UNLOCKED" }),
    platformState: (_ep, now) => platformState(() => "", now),
    windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "virtual-unlocked" }),
    inputKey: (_ep, k) => ({ ok: true, detail: `virtual ${k}` }),
    inputText: () => ({ ok: true, detail: "virtual redacted" }),
    inspectUpdaterApk: () => ({ ok: true, sha256: "0".repeat(64), packageName: "org.lineageos.updater", versionCode: 2, verified: false, signerCount: 0, detail: "stub" }),
    updaterPackageInfo: () => ({ ok: true, installed: true, apkPath: "/system_ext/priv-app/Updater/Updater.apk", versionCode: 1, certSha256: UPDATER_PLATFORM_CERT_SHA256, isUpdatedSystemApp: false, defaultToDeviceProtectedStorage: true, detail: "stub" }),
    installUpdaterApk: () => ({ ok: false, detail: "disabled" }),
    uninstallUpdaterUpdate: () => ({ ok: true, exitCode: 0, detail: "stub" }),
    legacyOsdkPackageInfo: (_ep, pkg) => ({ ok: true, packageName: pkg, installed: false, isDataApp: false, detail: "absent" }),
    uninstallLegacyOsdkApp: () => ({ ok: false, detail: "disabled" }),
    screenNavState: () => ({
      ok: true,
      accessibility: { accessibilityEnabled: true, serviceEnabled: true, serviceBound: true, capabilities: 129 },
      hierarchy: { hierarchyAvailable: true, sensitiveScreenRedacted: false, nodeCount: 1, clickableCount: 0, packages: ["network.awai.home"], redaction: "ADR-0093" },
      itonami: { installed: true, versionCode: "1004", postNotificationsRequested: false, recordAudioGranted: true, recordAudioAppOpMode: "allow" },
      agentAccess: { installed: true, versionCode: "2", postNotificationsRequested: true, postNotificationsGranted: true, systemAlertWindowAppOpMode: "default" },
      detail: "virtual-ok",
    }),
    adbPair: () => ({ ok: false, detail: "disabled" }),
    agentAccessDiagnostics: () => ({ ok: true, totalLines: 0, lines: [], detail: "virtual-empty", redaction: "ADR-0093" }),
  };
}

export async function runCuttlefishSnapshotOtaContractSuite(): Promise<SnapshotOtaContractReport> {
  const checks: ContractCheck[] = [];
  const emuDoc = JSON.parse(readFileSync(path.join(OSDK_DIR, "emulators.json"), "utf8")) as EmulatorsDoc;
  const emuErrors = checkEmulators(emuDoc);
  const uiPolicy = useEmulator(emuDoc, "ui");
  checks.push({
    id: "cuttlefish-policy-active",
    passed: emuErrors.length === 0 && uiPolicy.environmentId === "cuttlefish",
    detail: `errors=${emuErrors.length} env=${uiPolicy.environmentId}`,
  });

  const baseReq: SnapshotRestoreRequest = {
    runId: "cf-snap-restore-01",
    deviceId: "gad-cuttlefish-wave2",
    targetKind: "cuttlefish-vm",
    executionPlane: "awai-vm-android",
    baseSnapshotSha256: sha256Hex("golden-base-android17-webview157"),
    overlayDeltaSha256: sha256Hex("overlay-delta-wave2-01"),
    hostMountsCount: 0,
    macosWorktreesCreated: 0,
    nowIso: atMin(1),
    controlPaths: [
      { kind: "wired-adb", availability: "confirmed", observedAt: T0, endpoint: DOC_ENDPOINT },
      { kind: "wifi-adb", availability: "confirmed", observedAt: T0, endpoint: DOC_ENDPOINT },
    ],
  };
  const snapState = createInitialSnapshotState();
  const vSnap = validateCuttlefishSnapshotRestore(baseReq);
  const wrongRcpt = executeCuttlefishSnapshotRestore(baseReq, "0".repeat(64), snapState);
  const okExec = executeCuttlefishSnapshotRestore(baseReq, vSnap.receiptDigest, snapState);
  const replayExec = executeCuttlefishSnapshotRestore(baseReq, vSnap.receiptDigest, snapState);
  const dropLastNoStep = validateCuttlefishSnapshotRestore({
    ...baseReq,
    runId: "cf-snap-drop-last",
    controlPaths: [{ kind: "wifi-adb", availability: "confirmed", observedAt: T0, endpoint: DOC_ENDPOINT }],
    removesControlPaths: ["wifi-adb"],
  });
  const physicalBlocked = validateCuttlefishSnapshotRestore({ ...baseReq, runId: "cf-snap-phys", targetKind: "physical-device" });
  const physGate = evaluatePhysicalDeviceFlashGate({
    scopeId: PHYSICAL_FLASH_SCOPE_ID,
    targetKind: "physical-device",
    operation: "os-flash",
    deviceId: "unit-physical-01",
    rollbackSlotVerified: false,
    targetDeviceConfirmed: true,
    humanStepIds: [],
  });

  checks.push({
    id: "snapshot-restore-two-phase-and-guards",
    passed:
      vSnap.decision === "allow-validate-only" &&
      wrongRcpt.decision === "fail-closed-block" &&
      okExec.decision === "allow-execute" &&
      snapState.restoredBaseSha256 === baseReq.baseSnapshotSha256 &&
      replayExec.reasons.includes("validate-receipt-replayed") &&
      dropLastNoStep.reasons.includes("control-path-loss-without-restore-step") &&
      physicalBlocked.requiresOwner &&
      physicalBlocked.decision === "fail-closed-block" &&
      physGate.requiresOwner &&
      physGate.decision === "fail-closed-block",
    detail: `ok=${okExec.decision} replay=${replayExec.decision} dropLast=${dropLastNoStep.decision} phys=${physGate.decision}`,
  });

  // Real device-ops.mts OSDK VALIDATE_ONLY -> VALIDATE_AND_EXECUTE + signed A/B delta rollback
  const kp = generateKeyPairSync("ed25519");
  const spki = (kp.publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
  const priv = kp.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const payload = Buffer.from("awai-os-slot-b-delta-blocks-v148");
  const nowSec = Math.floor(Date.parse(T0) / 1000);
  const env = signOtaDeltaEnvelope(
    { channel: "pilot", buildSequence: 148, targetSlot: "b", changedBlockCount: 4, payloadBytes: payload.length, payloadSha256: sha256Hex(payload), keyId: "ephemeral:wave2-test", expiresAtSec: nowSec + 3600 },
    priv,
  );
  const staged = admitSignedOtaDelta(
    { activeSlot: "a", stagedSlot: null, currentBuildSequence: 147, slotHealthy: { a: true, b: false }, slotBootAttemptsRemaining: { a: 0, b: 0 }, trustedKeysById: { "ephemeral:wave2-test": spki } },
    env,
    payload,
    4,
    nowSec,
  );
  const rolledBack = simulateHealthFailureAndRollback(staged.nextState, false);

  const dir = mkdtempSync(path.join(tmpdir(), "awai-wave2-ota-"));
  try {
    const sent: Array<[string, Record<string, unknown>]> = [];
    const writer: Writer = { journal: new Journal(dir), mirror: async (a, p) => { sent.push([a, p]); return "local:wave2"; } };
    const gate: Gate = { admit: () => ({ admissionId: "w2-adm" }), receipt: () => "w2-rcpt" };
    const runner: HostRunner = () => ({ ok: false, error: "host-runner-forbidden" });
    const serialSha = sha256Hex("SYNTHETIC-WAVE2-UNIT");
    const portState = { slot: "a" as "a" | "b", serialSha256: serialSha, updateEngineStatus: "UPDATE_STATUS_IDLE", otaTriggers: 0, reboots: 0 };
    const ctx = { writer, runner, port: makeFakePort(portState), gate, now: () => atMin(1) };
    const deviceId = "gad-cuttlefish-wave2";

    await act(writer, "register-device", {
      deviceId, unitId: deviceId, model: "Cuttlefish Android 17 (wave2)", serialSha256: serialSha,
      abi: "x86_64", build: "awai/cf-wave2:17/slot-a-v1", buildType: "userdebug", slot: "a",
      wiredMac: "02:00:00:00:00:03", updateEngineStatus: "UPDATE_STATUS_IDLE", otaWindow: JSON.stringify({ open: true }),
      userState: "RUNNING_UNLOCKED", readbackAt: T0,
    });
    await act(writer, "record-control-path", { pathId: `${deviceId}.wired-adb`, deviceId, kind: "wired-adb", availability: "confirmed", evidence: "observed", endpoint: DOC_ENDPOINT, observedAt: T0 });
    await act(writer, "record-control-path", { pathId: `${deviceId}.wifi-adb`, deviceId, kind: "wifi-adb", availability: "confirmed", evidence: "observed", endpoint: DOC_ENDPOINT, observedAt: T0 });

    const vPre = await validate(ctx, "readback-device", deviceId, { runId: "w2-pre", issueKey: "AWAI-4791" });
    await execute(ctx, "w2-pre", vPre.receipt, "wave2-contract");
    const pre = deviceState(writer, deviceId).device;
    const preDigest = sha256Hex(stableStringify({ slot: pre.slot, verifiedBootState: pre.verifiedBootState, serialSha256: pre.serialSha256, userdataBlock: pre.userdataBlock, dataSizeKib: pre.dataSizeKib }));

    const vOta = await validate(ctx, "trigger-ota-check", deviceId, { runId: "w2-ota", issueKey: "AWAI-4791" });
    await execute(ctx, "w2-ota", vOta.receipt, "wave2-contract");
    portState.updateEngineStatus = "UPDATE_STATUS_UPDATED_NEED_REBOOT";
    await act(writer, "update-device", { deviceId, updateEngineStatus: portState.updateEngineStatus });
    const vRb = await validate(ctx, "reboot-device", deviceId, { runId: "w2-rb", issueKey: "AWAI-4791" });
    await execute(ctx, "w2-rb", vRb.receipt, "wave2-contract");

    // Simulate health-probe failure returning slot A active & idle.
    portState.slot = rolledBack.bootedSlot;
    portState.updateEngineStatus = "UPDATE_STATUS_IDLE";
    const vPost = await validate(ctx, "readback-device", deviceId, { runId: "w2-post", issueKey: "AWAI-4791" });
    await execute(ctx, "w2-post", vPost.receipt, "wave2-contract");
    const post = deviceState(writer, deviceId).device;
    const postDigest = sha256Hex(stableStringify({ slot: post.slot, verifiedBootState: post.verifiedBootState, serialSha256: post.serialSha256, userdataBlock: post.userdataBlock, dataSizeKib: post.dataSizeKib }));

    // Verify humanNext gate keeps HumanStep ordering when wifi-adb is the sole control path.
    await act(writer, "update-control-path", { pathId: `${deviceId}.wired-adb`, availability: "unavailable", observedAt: T0 });
    const vWifiOnly = await validate(ctx, "reboot-device", deviceId, { runId: "w2-wifi-only", issueKey: "AWAI-4791" });
    await execute(ctx, "w2-wifi-only", vWifiOnly.receipt, "wave2-contract");
    const shown = await humanNext(ctx, "w2-wifi-only", () => []);
    const completed = await humanNext(ctx, "w2-wifi-only", (): ObservedSignal[] => [{ kind: "adb-mdns", match: deviceId, observedAt: atMin(2) }]);
    const badDrop = validateAction("reboot-device", "w2-stale", factsOf(writer, deviceId), atMin(60), "VALIDATE_ONLY");
    const compiled = loadCompiledActionNames();
    const allCompiled = sent.every(([name]) => compiled.has(name));

    checks.push({
      id: "ab-ota-delta-rollback-and-device-ops-parity",
      passed:
        staged.ok &&
        rolledBack.rolledBack &&
        rolledBack.bootedSlot === "a" &&
        preDigest === postDigest &&
        post.updateEngineStatus === "UPDATE_STATUS_IDLE" &&
        vWifiOnly.humanSteps.some((s) => s.restoresControl === "wifi-adb") &&
        shown.state === "tell-owner" &&
        completed.state === "complete" &&
        badDrop.decision === "fail-closed-block" &&
        allCompiled,
      detail: `rolledBack=${rolledBack.rolledBack} parity=${preDigest === postDigest} human=${shown.state}->${completed.state} compiled=${allCompiled}`,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  return {
    schema: SNAPSHOT_OTA_CONTRACT_SCHEMA,
    repo: SNAPSHOT_OTA_REPO,
    policyScope: SNAPSHOT_OTA_POLICY_SCOPE,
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asJson = process.argv.includes("--json");
  const report = await runCuttlefishSnapshotOtaContractSuite();
  if (asJson) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    console.log(`${report.ok ? "PASS" : "FAIL"}  ${SNAPSHOT_OTA_CONTRACT_SCHEMA}  mode=${report.executionMode} liveCuttlefish=${report.liveCuttlefishStatus}`);
    for (const c of report.checks) console.log(`  ${c.passed ? "ok" : "FAIL"}  ${c.id} (${c.detail})`);
  }
  process.exit(report.ok ? 0 : 1);
}
