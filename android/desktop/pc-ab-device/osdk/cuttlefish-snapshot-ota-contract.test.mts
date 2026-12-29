import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import {
  PHYSICAL_FLASH_SCOPE_ID,
  SNAPSHOT_OTA_CONTRACT_SCHEMA,
  admitSignedOtaDelta,
  createInitialSnapshotState,
  evaluatePhysicalDeviceFlashGate,
  executeCuttlefishSnapshotRestore,
  runCuttlefishSnapshotOtaContractSuite,
  signOtaDeltaEnvelope,
  simulateHealthFailureAndRollback,
  validateCuttlefishSnapshotRestore,
  type OtaSlotState,
  type SnapshotRestoreRequest,
} from "./cuttlefish-snapshot-ota-contract.mts";

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const T0 = "2026-12-29T08:00:00.000Z";
const atMin = (m: number): string => new Date(Date.parse(T0) + m * 60_000).toISOString();
const DOC_EP = "198.51.100.31:37123";

function validRestoreRequest(overrides: Partial<SnapshotRestoreRequest> = {}): SnapshotRestoreRequest {
  return {
    runId: "snap-test-01",
    deviceId: "gad-cuttlefish-t1",
    targetKind: "cuttlefish-vm",
    executionPlane: "awai-vm-android",
    baseSnapshotSha256: sha("base-image-v1"),
    overlayDeltaSha256: sha("overlay-delta-v1"),
    hostMountsCount: 0,
    macosWorktreesCreated: 0,
    nowIso: atMin(1),
    controlPaths: [
      { kind: "wired-adb", availability: "confirmed", observedAt: T0, endpoint: DOC_EP },
      { kind: "wifi-adb", availability: "confirmed", observedAt: T0, endpoint: DOC_EP },
    ],
    ...overrides,
  };
}

test("snapshot restore enforces VALIDATE_ONLY -> VALIDATE_AND_EXECUTE, receipt binding, replay block, and isolation", () => {
  const req = validRestoreRequest();
  const state = createInitialSnapshotState();
  const v = validateCuttlefishSnapshotRestore(req);
  assert.equal(v.phase, "VALIDATE_ONLY");
  assert.equal(v.decision, "allow-validate-only");
  assert.equal(v.requiresOwner, false);
  assert.equal(v.liveCuttlefishExecuted, false);
  assert.equal(v.liveCuttlefishStatus, "unmeasured");

  const wrong = executeCuttlefishSnapshotRestore(req, "f".repeat(64), state);
  assert.equal(wrong.decision, "fail-closed-block");
  assert.ok(wrong.reasons.includes("validate-receipt-missing-or-stale"));

  const ok = executeCuttlefishSnapshotRestore(req, v.receiptDigest, state);
  assert.equal(ok.phase, "VALIDATE_AND_EXECUTE");
  assert.equal(ok.decision, "allow-execute");
  assert.equal(state.restoredBaseSha256, req.baseSnapshotSha256);
  assert.equal(state.restoredOverlaySha256, req.overlayDeltaSha256);

  const replay = executeCuttlefishSnapshotRestore(req, v.receiptDigest, state);
  assert.equal(replay.decision, "fail-closed-block");
  assert.ok(replay.reasons.includes("validate-receipt-replayed"));

  const stale = validateCuttlefishSnapshotRestore(validRestoreRequest({ nowIso: atMin(45) }));
  assert.equal(stale.decision, "fail-closed-block");
  assert.ok(stale.reasons.some((r) => r.startsWith("stale-control-path:")));

  const badMount = validateCuttlefishSnapshotRestore(validRestoreRequest({ hostMountsCount: 1 }));
  assert.ok(badMount.reasons.includes("host-mounts-forbidden:1"));

  const badPlane = validateCuttlefishSnapshotRestore(validRestoreRequest({ executionPlane: "legacy-vm" }));
  assert.ok(badPlane.reasons.includes("invalid-execution-plane:legacy-vm"));
});

test("last ControlPath removal fails closed unless another agent path survives or a restoring HumanStep exists", () => {
  const dropNoStep = validateCuttlefishSnapshotRestore(
    validRestoreRequest({
      runId: "drop-no-step",
      controlPaths: [{ kind: "wifi-adb", availability: "confirmed", observedAt: T0, endpoint: DOC_EP }],
      removesControlPaths: ["wifi-adb"],
    }),
  );
  assert.equal(dropNoStep.decision, "fail-closed-block");
  assert.ok(dropNoStep.reasons.includes("control-path-loss-without-restore-step"));

  const dropWithSecondPath = validateCuttlefishSnapshotRestore(
    validRestoreRequest({
      runId: "drop-second-path",
      removesControlPaths: ["wifi-adb"],
    }),
  );
  assert.equal(dropWithSecondPath.decision, "allow-validate-only");
  assert.deepEqual(dropWithSecondPath.remainingControlPaths, ["wired-adb"]);

  const dropWithHumanStep = validateCuttlefishSnapshotRestore(
    validRestoreRequest({
      runId: "drop-with-step",
      controlPaths: [{ kind: "wifi-adb", availability: "confirmed", observedAt: T0, endpoint: DOC_EP }],
      removesControlPaths: ["wifi-adb"],
      humanSteps: [
        {
          stepId: "restore-wifi-adb",
          instruction: "Re-enable Wireless debugging after snapshot restore.",
          precondition: "Snapshot boot completed.",
          completionSignal: { kind: "adb-mdns", match: "gad-cuttlefish-t1" },
          after: [],
          restoresControl: "wifi-adb",
        },
      ],
    }),
  );
  assert.equal(dropWithHumanStep.decision, "allow-validate-only");
});

test("physical device flashing always requires owner and never executes autonomously", () => {
  const snapPhys = validateCuttlefishSnapshotRestore(validRestoreRequest({ runId: "phys-1", targetKind: "physical-device" }));
  assert.equal(snapPhys.requiresOwner, true);
  assert.equal(snapPhys.decision, "fail-closed-block");
  assert.ok(snapPhys.reasons.includes(`physical-device-flash-requires-owner:${PHYSICAL_FLASH_SCOPE_ID}`));

  const missingAll = evaluatePhysicalDeviceFlashGate({
    scopeId: PHYSICAL_FLASH_SCOPE_ID,
    targetKind: "physical-device",
    operation: "os-flash",
    deviceId: "unit-phys-01",
    rollbackSlotVerified: false,
    targetDeviceConfirmed: false,
    humanStepIds: [],
  });
  assert.equal(missingAll.requiresOwner, true);
  assert.equal(missingAll.physicalFlashAttempted, false);
  assert.equal(missingAll.autonomousExecutionPermitted, false);
  assert.equal(missingAll.decision, "fail-closed-block");
  assert.ok(missingAll.reasons.includes("rollback-slot-unverified"));
  assert.ok(missingAll.reasons.includes("owner-approval-required"));

  const readyOwnerGate = evaluatePhysicalDeviceFlashGate({
    scopeId: PHYSICAL_FLASH_SCOPE_ID,
    targetKind: "physical-device",
    operation: "os-flash",
    deviceId: "unit-phys-01",
    rollbackSlotVerified: true,
    targetDeviceConfirmed: true,
    humanStepIds: ["step-confirm-slot-a"],
    ownerApprovalRef: "owner-ref-placeholder",
  });
  assert.equal(readyOwnerGate.requiresOwner, true);
  assert.equal(readyOwnerGate.physicalFlashAttempted, false);
  assert.equal(readyOwnerGate.autonomousExecutionPermitted, false);
  assert.equal(readyOwnerGate.decision, "requires-owner-gate");
});

test("signed A/B OTA delta rejects downgrade, rogue key, truncated payload, active-slot overwrite, and rolls back on health failure", () => {
  const trusted = generateKeyPairSync("ed25519");
  const rogue = generateKeyPairSync("ed25519");
  const trustedSpki = (trusted.publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
  const trustedPriv = trusted.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const roguePriv = rogue.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const nowSec = Math.floor(Date.parse(T0) / 1000);
  const payload = Buffer.from("delta-payload-4-blocks");

  const baseState: OtaSlotState = {
    activeSlot: "a",
    stagedSlot: null,
    currentBuildSequence: 147,
    slotHealthy: { a: true, b: false },
    slotBootAttemptsRemaining: { a: 0, b: 0 },
    trustedKeysById: { "ephemeral:k1": trustedSpki },
  };
  const validManifest = {
    channel: "pilot" as const,
    buildSequence: 148,
    targetSlot: "b" as const,
    changedBlockCount: 4,
    payloadBytes: payload.length,
    payloadSha256: sha(payload.toString("utf8")),
    keyId: "ephemeral:k1",
    expiresAtSec: nowSec + 3600,
  };

  assert.equal(
    admitSignedOtaDelta(baseState, signOtaDeltaEnvelope({ ...validManifest, buildSequence: 146 }, trustedPriv), payload, 4, nowSec).reason,
    "ota-downgrade-refused",
  );
  assert.equal(
    admitSignedOtaDelta(baseState, signOtaDeltaEnvelope(validManifest, roguePriv), payload, 4, nowSec).reason,
    "invalid-signature",
  );
  assert.equal(
    admitSignedOtaDelta(baseState, signOtaDeltaEnvelope(validManifest, trustedPriv), payload.subarray(0, 6), 4, nowSec).reason,
    "payload-digest-mismatch",
  );
  assert.equal(
    admitSignedOtaDelta(baseState, signOtaDeltaEnvelope({ ...validManifest, targetSlot: "a" }, trustedPriv), payload, 4, nowSec).reason,
    "cannot-overwrite-active-slot",
  );
  assert.equal(
    admitSignedOtaDelta(baseState, signOtaDeltaEnvelope(validManifest, trustedPriv), payload, 5, nowSec).reason,
    "changed-block-count-mismatch",
  );

  const staged = admitSignedOtaDelta(baseState, signOtaDeltaEnvelope(validManifest, trustedPriv), payload, 4, nowSec);
  assert.equal(staged.ok, true);
  assert.equal(staged.nextState.stagedSlot, "b");
  const rolled = simulateHealthFailureAndRollback(staged.nextState, false);
  assert.equal(rolled.rolledBack, true);
  assert.equal(rolled.bootedSlot, "a");
  assert.equal(rolled.nextState.activeSlot, "a");
  assert.equal(rolled.nextState.slotHealthy.a, true);
  assert.equal(rolled.nextState.slotHealthy.b, false);
});

test("contract suite CLI emits passing JSON with honest unmeasured live Cuttlefish marker", async () => {
  const report = await runCuttlefishSnapshotOtaContractSuite();
  assert.equal(report.ok, true, JSON.stringify(report.checks));
  assert.equal(report.schema, SNAPSHOT_OTA_CONTRACT_SCHEMA);
  assert.equal(report.liveCuttlefishExecuted, false);
  assert.equal(report.liveCuttlefishStatus, "unmeasured");

  const proc = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "cuttlefish-snapshot-ota-contract.mts"), "--check", "--json"],
    { encoding: "utf8" },
  );
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.physicalFlashRequiresOwner, true);
  assert.equal(parsed.dataEqualsAuthority, false);
});
