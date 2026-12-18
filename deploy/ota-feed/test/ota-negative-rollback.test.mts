/**
 * AWAI-4296: Automated Negative OTA & A/B Rollback Verification Suite (zero .sh/.mjs).
 *
 * Verifies all 4 fail-closed OTA safety gates deterministically before physical 7735HS rollout:
 *   1. Older revision (downgrade / rollback) rejected fail-closed
 *   2. Untrusted / mismatched signing key rejected fail-closed
 *   3. Interrupted / truncated payload SHA-256 mismatch rejected without flipping active slot
 *   4. Boot failure on staged slot B triggers deterministic A/B fallback to known-good slot A
 */

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

interface OtaManifest {
  channel: "pilot" | "stable";
  buildSequence: number;
  targetSlot: "a" | "b";
  payloadBytes: number;
  payloadSha256: string;
  keyId: string;
  expiresAtSec: number;
}

interface SignedOtaEnvelope {
  manifest: OtaManifest;
  signatureB64: string;
}

interface DeviceOtaState {
  activeSlot: "a" | "b";
  stagedSlot: "a" | "b" | null;
  currentBuildSequence: number;
  slotHealthy: Record<"a" | "b", boolean>;
  slotBootAttemptsRemaining: Record<"a" | "b", number>;
  trustedKeysById: Record<string, string>;
}

function canonicalManifest(m: OtaManifest): string {
  return JSON.stringify({
    buildSequence: m.buildSequence,
    channel: m.channel,
    expiresAtSec: m.expiresAtSec,
    keyId: m.keyId,
    payloadBytes: m.payloadBytes,
    payloadSha256: m.payloadSha256,
    targetSlot: m.targetSlot,
  });
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function signEnvelope(manifest: OtaManifest, privateKeyPem: string): SignedOtaEnvelope {
  const sig = crypto.sign(null, Buffer.from(canonicalManifest(manifest), "utf8"), privateKeyPem);
  return { manifest, signatureB64: sig.toString("base64") };
}

function admitAndStageOta(
  state: DeviceOtaState,
  envelope: SignedOtaEnvelope,
  downloadedPayload: Buffer,
  nowSec: number,
): { ok: boolean; reason?: string; nextState: DeviceOtaState } {
  const { manifest, signatureB64 } = envelope;
  const pinnedSpki = state.trustedKeysById[manifest.keyId];
  if (!pinnedSpki) {
    return { ok: false, reason: "untrusted-signing-key", nextState: state };
  }
  const pubKey = crypto.createPublicKey({
    key: Buffer.from(pinnedSpki, "base64"),
    format: "der",
    type: "spki",
  });
  const sigOk = crypto.verify(
    null,
    Buffer.from(canonicalManifest(manifest), "utf8"),
    pubKey,
    Buffer.from(signatureB64, "base64"),
  );
  if (!sigOk) {
    return { ok: false, reason: "invalid-signature", nextState: state };
  }
  if (manifest.expiresAtSec <= nowSec) {
    return { ok: false, reason: "manifest-expired", nextState: state };
  }
  if (manifest.buildSequence <= state.currentBuildSequence) {
    return { ok: false, reason: "ota-downgrade-rollback-refused", nextState: state };
  }
  if (downloadedPayload.length !== manifest.payloadBytes || sha256Hex(downloadedPayload) !== manifest.payloadSha256) {
    return { ok: false, reason: "payload-truncated-or-digest-mismatch", nextState: state };
  }
  const inactiveSlot: "a" | "b" = state.activeSlot === "a" ? "b" : "a";
  if (manifest.targetSlot !== inactiveSlot) {
    return { ok: false, reason: "cannot-overwrite-active-slot", nextState: state };
  }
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

function simulateRebootWithSlotCheck(
  state: DeviceOtaState,
  slotBootSucceeds: boolean,
): { bootedSlot: "a" | "b"; rolledBack: boolean; nextState: DeviceOtaState } {
  if (!state.stagedSlot) {
    return { bootedSlot: state.activeSlot, rolledBack: false, nextState: state };
  }
  const candidate = state.stagedSlot;
  if (slotBootSucceeds) {
    return {
      bootedSlot: candidate,
      rolledBack: false,
      nextState: {
        ...state,
        activeSlot: candidate,
        stagedSlot: null,
        slotHealthy: { ...state.slotHealthy, [candidate]: true },
        slotBootAttemptsRemaining: { ...state.slotBootAttemptsRemaining, [candidate]: 0 },
      },
    };
  }
  // Exhaust remaining boot attempts on unbootable candidate -> automatic A/B fallback to activeSlot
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

const trustedKp = crypto.generateKeyPairSync("ed25519");
const rogueKp = crypto.generateKeyPairSync("ed25519");
const trustedSpkiB64 = (trustedKp.publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
const trustedPrivPem = trustedKp.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const roguePrivPem = rogueKp.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const NOW = 1800000000;

function baseState(): DeviceOtaState {
  return {
    activeSlot: "a",
    stagedSlot: null,
    currentBuildSequence: 132,
    slotHealthy: { a: true, b: false },
    slotBootAttemptsRemaining: { a: 0, b: 0 },
    trustedKeysById: { "key:awai-ota-prod-v1": trustedSpkiB64 },
  };
}

test("AWAI-4296 #1: refuses downgrade / older revision OTA without altering active slot", () => {
  const payload = Buffer.from("awai-os-rc131-payload");
  const env = signEnvelope(
    {
      channel: "pilot",
      buildSequence: 131,
      targetSlot: "b",
      payloadBytes: payload.length,
      payloadSha256: sha256Hex(payload),
      keyId: "key:awai-ota-prod-v1",
      expiresAtSec: NOW + 86400,
    },
    trustedPrivPem,
  );
  const res = admitAndStageOta(baseState(), env, payload, NOW);
  assert.equal(res.ok, false);
  assert.equal(res.reason, "ota-downgrade-rollback-refused");
  assert.equal(res.nextState.activeSlot, "a");
  assert.equal(res.nextState.stagedSlot, null);
});

test("AWAI-4296 #2: refuses OTA signed by rogue/untrusted key", () => {
  const payload = Buffer.from("awai-os-rc133-payload");
  const env = signEnvelope(
    {
      channel: "pilot",
      buildSequence: 133,
      targetSlot: "b",
      payloadBytes: payload.length,
      payloadSha256: sha256Hex(payload),
      keyId: "key:awai-ota-prod-v1",
      expiresAtSec: NOW + 86400,
    },
    roguePrivPem,
  );
  const res = admitAndStageOta(baseState(), env, payload, NOW);
  assert.equal(res.ok, false);
  assert.equal(res.reason, "invalid-signature");
  assert.equal(res.nextState.stagedSlot, null);
});

test("AWAI-4296 #3: refuses interrupted / truncated download without corrupting active slot", () => {
  const fullPayload = Buffer.from("awai-os-rc133-full-payload-bytes-verified");
  const truncated = fullPayload.subarray(0, 12);
  const env = signEnvelope(
    {
      channel: "pilot",
      buildSequence: 133,
      targetSlot: "b",
      payloadBytes: fullPayload.length,
      payloadSha256: sha256Hex(fullPayload),
      keyId: "key:awai-ota-prod-v1",
      expiresAtSec: NOW + 86400,
    },
    trustedPrivPem,
  );
  const res = admitAndStageOta(baseState(), env, truncated, NOW);
  assert.equal(res.ok, false);
  assert.equal(res.reason, "payload-truncated-or-digest-mismatch");
  assert.equal(res.nextState.activeSlot, "a");
  assert.equal(res.nextState.stagedSlot, null);
});

test("AWAI-4296 #4: unbootable staged slot B automatically rolls back to known-good slot A", () => {
  const fullPayload = Buffer.from("awai-os-rc133-candidate-payload");
  const env = signEnvelope(
    {
      channel: "pilot",
      buildSequence: 133,
      targetSlot: "b",
      payloadBytes: fullPayload.length,
      payloadSha256: sha256Hex(fullPayload),
      keyId: "key:awai-ota-prod-v1",
      expiresAtSec: NOW + 86400,
    },
    trustedPrivPem,
  );
  const staged = admitAndStageOta(baseState(), env, fullPayload, NOW);
  assert.equal(staged.ok, true);
  assert.equal(staged.nextState.stagedSlot, "b");

  const boot = simulateRebootWithSlotCheck(staged.nextState, false);
  assert.equal(boot.rolledBack, true);
  assert.equal(boot.bootedSlot, "a");
  assert.equal(boot.nextState.activeSlot, "a");
  assert.equal(boot.nextState.slotHealthy.a, true);
  assert.equal(boot.nextState.slotHealthy.b, false);
});
