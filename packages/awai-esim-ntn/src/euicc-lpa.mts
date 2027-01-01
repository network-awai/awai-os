/**
 * AOSP EuiccManager / System LPA (GSMA SGP.22) Fail-Closed State Machine (AWAI-3898).
 *
 * Security & Epistemic Invariants:
 * 1. Hardware guard FIRST: devices without built-in or removable eUICC (explicitly including
 *    moto g05 / lamul_gjpn per :spacex/moto-g05-no-native-esim-claim) fail closed with
 *    HARDWARE_EUICC_UNSUPPORTED and 0 backend/network invocations.
 * 2. Green-Cross (ADR-2608130100): egressPermitted defaults to false; SM-DP+ download requires
 *    both an allowlisted reviewed SM-DP+ host (with pinned SPKI SHA-256) and explicit egress
 *    authorization (or Cuttlefish local loopback demo mode with 0 external bytes).
 * 3. Owner consent gate: every mutating LPA operation (download, enable, disable, delete,
 *    switch-mep-port) requires a fresh, non-expired OwnerConsentReceipt matching operation,
 *    targetDeviceId, and (for download) smdpHost.
 * 4. Credential Cards (ADR-0093): raw SGP.22 activation codes, matching IDs, confirmation codes,
 *    and ICCIDs are NEVER stored in profile records or emitted in audit receipts (SHA-256 only).
 */

import { createHash } from "node:crypto";
import { isPrivateOrLoopbackHost } from "../../awai-private-host/private-host.mts";
import {
  AWAI_ESIM_NTN_SCHEMA,
  type AuditReceipt,
  type EuiccOperation,
  type EuiccProfileRecord,
  type FailClosedErrorCode,
  type HardwareModemCapability,
  type OwnerConsentReceipt,
  type SmdpHostPolicy,
} from "./types.mts";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const FQDN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const FORBIDDEN_HOST_RE = /(?:^|\.)gftd\./i;

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export interface ParsedSgp22ActivationCode {
  readonly version: "1";
  readonly smdpHost: string;
  readonly matchingIdSha256: string;
  readonly oid: string | null;
  readonly confirmationCodeRequired: boolean;
}

export interface EuiccBackendAdapter {
  readonly backendId: string;
  readonly isLocalVirtualLoopback: boolean;
  downloadProfile(args: {
    smdpHost: string;
    matchingIdSha256: string;
    carrierName: string;
    plmn: string;
  }): { readonly iccidSha256: string; readonly externalEgressBytes: number };
  setPortState(profileId: string, portIndex: number | null, enabled: boolean): void;
  deleteProfile(profileId: string): void;
}

export interface EuiccActionResult {
  readonly ok: boolean;
  readonly errorCode: FailClosedErrorCode | null;
  readonly reason: string;
  readonly profile: EuiccProfileRecord | null;
  readonly receipt: AuditReceipt;
}

export function isMotoG05NoEuicc(hardware: HardwareModemCapability): boolean {
  const id = hardware.deviceId.toLowerCase();
  const model = hardware.model.toLowerCase();
  return id.includes("moto-g05") || model.includes("moto g05") || model.includes("lamul");
}

/**
 * Parses GSMA SGP.22 activation code (`LPA:1$<smdp-fqdn>$<matching-id>[$<oid>[$<cc-flag>]]`)
 * without retaining raw matchingId or confirmation codes (ADR-0093).
 */
export function parseSgp22ActivationCode(
  rawActivationCode: string,
): { readonly ok: true; readonly parsed: ParsedSgp22ActivationCode } | { readonly ok: false; readonly errorCode: FailClosedErrorCode; readonly reason: string } {
  if (typeof rawActivationCode !== "string" || !rawActivationCode.startsWith("LPA:1$")) {
    return { ok: false, errorCode: "INVALID_ACTIVATION_CODE", reason: "Activation code must start with LPA:1$" };
  }
  const parts = rawActivationCode.split("$");
  if (parts.length < 3 || parts.length > 5) {
    return { ok: false, errorCode: "INVALID_ACTIVATION_CODE", reason: "Activation code segment count out of bounds" };
  }
  const smdpHost = parts[1]?.trim().toLowerCase() ?? "";
  const matchingId = parts[2]?.trim() ?? "";
  const oid = parts[3]?.trim() || null;
  const ccFlag = parts[4]?.trim() || "";

  if (!smdpHost || !matchingId || matchingId.length < 8) {
    return { ok: false, errorCode: "INVALID_ACTIVATION_CODE", reason: "Missing SM-DP+ host or matching ID" };
  }
  if (IPV4_RE.test(smdpHost) || !FQDN_RE.test(smdpHost)) {
    return { ok: false, errorCode: "UNREVIEWED_SMDP_HOST", reason: `Invalid or non-FQDN SM-DP+ host rejected: ${smdpHost}` };
  }
  return {
    ok: true,
    parsed: {
      version: "1",
      smdpHost,
      matchingIdSha256: sha256Hex(matchingId),
      oid,
      confirmationCodeRequired: ccFlag === "1",
    },
  };
}

export function validateSmdpHostPolicy(
  smdpHost: string,
  allowlist: readonly SmdpHostPolicy[],
): { readonly ok: true; readonly policy: SmdpHostPolicy } | { readonly ok: false; readonly errorCode: FailClosedErrorCode; readonly reason: string } {
  const normalized = smdpHost.trim().toLowerCase();
  if (!normalized || IPV4_RE.test(normalized) || FORBIDDEN_HOST_RE.test(normalized) || !FQDN_RE.test(normalized) || isPrivateOrLoopbackHost(normalized)) {
    return { ok: false, errorCode: "UNREVIEWED_SMDP_HOST", reason: `Forbidden or invalid SM-DP+ host: ${normalized || "<empty>"}` };
  }
  const match = allowlist.find((p) => p.fqdn.toLowerCase() === normalized);
  if (!match) {
    return { ok: false, errorCode: "UNREVIEWED_SMDP_HOST", reason: `SM-DP+ host not in reviewed allowlist: ${normalized}` };
  }
  if (!SHA256_HEX_RE.test(match.spkiSha256)) {
    return { ok: false, errorCode: "UNREVIEWED_SMDP_HOST", reason: `SM-DP+ host lacks valid 64-hex SPKI pin: ${normalized}` };
  }
  return { ok: true, policy: match };
}

export function validateOwnerConsent(args: {
  consent: OwnerConsentReceipt | null | undefined;
  expectedOperation: OwnerConsentReceipt["operation"];
  targetDeviceId: string;
  expectedSmdpHost?: string;
  nowIso: string;
}): { readonly ok: true } | { readonly ok: false; readonly errorCode: FailClosedErrorCode; readonly reason: string } {
  const { consent, expectedOperation, targetDeviceId, expectedSmdpHost, nowIso } = args;
  if (!consent || consent.grantedByOwner !== true) {
    return { ok: false, errorCode: "OWNER_CONSENT_REQUIRED", reason: `Explicit owner consent required for ${expectedOperation}` };
  }
  if (!SHA256_HEX_RE.test(consent.digestSha256) || !consent.consentId.trim()) {
    return { ok: false, errorCode: "OWNER_CONSENT_REQUIRED", reason: "Owner consent receipt missing valid consentId or SHA-256 digest" };
  }
  if (consent.operation !== expectedOperation || consent.targetDeviceId !== targetDeviceId) {
    return {
      ok: false,
      errorCode: "OWNER_CONSENT_MISMATCH",
      reason: `Consent bound to (${consent.operation}, ${consent.targetDeviceId}) does not match (${expectedOperation}, ${targetDeviceId})`,
    };
  }
  if (expectedSmdpHost && consent.smdpHost?.toLowerCase() !== expectedSmdpHost.toLowerCase()) {
    return {
      ok: false,
      errorCode: "OWNER_CONSENT_MISMATCH",
      reason: `Consent SM-DP+ host mismatch for ${expectedSmdpHost}`,
    };
  }
  const nowMs = Date.parse(nowIso);
  const issuedMs = Date.parse(consent.issuedAt);
  const expiresMs = Date.parse(consent.expiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || nowMs < issuedMs || nowMs > expiresMs) {
    return { ok: false, errorCode: "OWNER_CONSENT_EXPIRED", reason: "Owner consent receipt is expired or has invalid timestamps" };
  }
  return { ok: true };
}

export class AwaiEuiccLpaController {
  readonly hardware: HardwareModemCapability;
  readonly smdpAllowlist: readonly SmdpHostPolicy[];
  readonly backend: EuiccBackendAdapter;
  readonly egressPermitted: boolean;
  private readonly profiles = new Map<string, EuiccProfileRecord>();
  private readonly receipts: AuditReceipt[] = [];
  private backendInvocations = 0;

  constructor(args: {
    hardware: HardwareModemCapability;
    smdpAllowlist: readonly SmdpHostPolicy[];
    backend: EuiccBackendAdapter;
    egressPermitted?: boolean;
  }) {
    this.hardware = args.hardware;
    this.smdpAllowlist = args.smdpAllowlist;
    this.backend = args.backend;
    this.egressPermitted = args.egressPermitted ?? false;
  }

  getBackendInvocations(): number {
    return this.backendInvocations;
  }

  listProfiles(): readonly EuiccProfileRecord[] {
    return [...this.profiles.values()];
  }

  getAuditReceipts(): readonly AuditReceipt[] {
    return [...this.receipts];
  }

  private recordReceipt(args: {
    operation: string;
    allowed: boolean;
    errorCode: FailClosedErrorCode | null;
    reason: string;
    observedAt: string;
    externalEgressBytes: number;
  }): AuditReceipt {
    const base = {
      schema: AWAI_ESIM_NTN_SCHEMA,
      operation: args.operation,
      deviceId: this.hardware.deviceId,
      allowed: args.allowed,
      errorCode: args.errorCode,
      reason: args.reason,
      observedAt: args.observedAt,
      externalEgressBytes: args.externalEgressBytes,
      secretsLogged: false as const,
      grantsAuthority: false as const,
    };
    const digestSha256 = sha256Hex(JSON.stringify(base));
    const receipt: AuditReceipt = { ...base, digestSha256 };
    this.receipts.push(receipt);
    return receipt;
  }

  private checkHardwareEuicc(operation: EuiccOperation, nowIso: string): EuiccActionResult | null {
    if (isMotoG05NoEuicc(this.hardware) || (!this.hardware.hasBuiltInEuicc && !this.hardware.hasRemovableEuiccCard)) {
      const reason = isMotoG05NoEuicc(this.hardware)
        ? `Refused ${operation}: ${this.hardware.model} has physical nano-SIM x ${this.hardware.physicalSimSlots} only and zero built-in eUICC (${this.hardware.claimRef})`
        : `Refused ${operation}: device ${this.hardware.deviceId} has no built-in or removable eUICC hardware`;
      const receipt = this.recordReceipt({
        operation: `euicc.${operation}`,
        allowed: false,
        errorCode: "HARDWARE_EUICC_UNSUPPORTED",
        reason,
        observedAt: nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "HARDWARE_EUICC_UNSUPPORTED", reason, profile: null, receipt };
    }
    return null;
  }

  downloadProfile(args: {
    activationCode: string;
    carrierName: string;
    plmn: string;
    consent: OwnerConsentReceipt | null | undefined;
    nowIso: string;
  }): EuiccActionResult {
    const hwErr = this.checkHardwareEuicc("download", args.nowIso);
    if (hwErr) return hwErr;

    const parsed = parseSgp22ActivationCode(args.activationCode);
    if (!parsed.ok) {
      const receipt = this.recordReceipt({
        operation: "euicc.download",
        allowed: false,
        errorCode: parsed.errorCode,
        reason: parsed.reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: parsed.errorCode, reason: parsed.reason, profile: null, receipt };
    }

    const hostCheck = validateSmdpHostPolicy(parsed.parsed.smdpHost, this.smdpAllowlist);
    if (!hostCheck.ok) {
      const receipt = this.recordReceipt({
        operation: "euicc.download",
        allowed: false,
        errorCode: hostCheck.errorCode,
        reason: hostCheck.reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: hostCheck.errorCode, reason: hostCheck.reason, profile: null, receipt };
    }

    const consentCheck = validateOwnerConsent({
      consent: args.consent,
      expectedOperation: "download",
      targetDeviceId: this.hardware.deviceId,
      expectedSmdpHost: hostCheck.policy.fqdn,
      nowIso: args.nowIso,
    });
    if (!consentCheck.ok) {
      const receipt = this.recordReceipt({
        operation: "euicc.download",
        allowed: false,
        errorCode: consentCheck.errorCode,
        reason: consentCheck.reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: consentCheck.errorCode, reason: consentCheck.reason, profile: null, receipt };
    }

    const localLoopbackAllowed = this.backend.isLocalVirtualLoopback && hostCheck.policy.allowLocalLoopbackDemo;
    if (!this.egressPermitted && !localLoopbackAllowed) {
      const reason = `Green-Cross ADR-2608130100: egressPermitted=false blocks SM-DP+ download to ${hostCheck.policy.fqdn}`;
      const receipt = this.recordReceipt({
        operation: "euicc.download",
        allowed: false,
        errorCode: "EGRESS_DENIED_BY_DEFAULT",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "EGRESS_DENIED_BY_DEFAULT", reason, profile: null, receipt };
    }

    this.backendInvocations += 1;
    const dl = this.backend.downloadProfile({
      smdpHost: hostCheck.policy.fqdn,
      matchingIdSha256: parsed.parsed.matchingIdSha256,
      carrierName: args.carrierName,
      plmn: args.plmn,
    });

    const profileId = `euicc-prof-${dl.iccidSha256.slice(0, 12)}`;
    const profile: EuiccProfileRecord = {
      profileId,
      iccidSha256: dl.iccidSha256,
      matchingIdSha256: parsed.parsed.matchingIdSha256,
      smdpHost: hostCheck.policy.fqdn,
      carrierName: args.carrierName,
      plmn: args.plmn,
      state: "DISABLED",
      portIndex: null,
      updatedAt: args.nowIso,
    };
    this.profiles.set(profileId, profile);
    const receipt = this.recordReceipt({
      operation: "euicc.download",
      allowed: true,
      errorCode: null,
      reason: `Downloaded eSIM profile ${profileId} in DISABLED state via ${hostCheck.policy.fqdn}`,
      observedAt: args.nowIso,
      externalEgressBytes: dl.externalEgressBytes,
    });
    return { ok: true, errorCode: null, reason: receipt.reason, profile, receipt };
  }

  enableProfile(args: {
    profileId: string;
    portIndex?: number;
    consent: OwnerConsentReceipt | null | undefined;
    nowIso: string;
  }): EuiccActionResult {
    const hwErr = this.checkHardwareEuicc("enable", args.nowIso);
    if (hwErr) return hwErr;

    const consentCheck = validateOwnerConsent({
      consent: args.consent,
      expectedOperation: "enable",
      targetDeviceId: this.hardware.deviceId,
      nowIso: args.nowIso,
    });
    if (!consentCheck.ok) {
      const receipt = this.recordReceipt({
        operation: "euicc.enable",
        allowed: false,
        errorCode: consentCheck.errorCode,
        reason: consentCheck.reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: consentCheck.errorCode, reason: consentCheck.reason, profile: null, receipt };
    }

    const existing = this.profiles.get(args.profileId);
    if (!existing || existing.state === "DELETED") {
      const reason = `Profile not found: ${args.profileId}`;
      const receipt = this.recordReceipt({
        operation: "euicc.enable",
        allowed: false,
        errorCode: "PROFILE_NOT_FOUND",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "PROFILE_NOT_FOUND", reason, profile: null, receipt };
    }

    const portIndex = args.portIndex ?? 0;
    if (portIndex > 0 && (!this.hardware.supportsMep || portIndex >= this.hardware.mepPortCount)) {
      const reason = `MEP port ${portIndex} unsupported on ${this.hardware.deviceId}`;
      const receipt = this.recordReceipt({
        operation: "euicc.enable",
        allowed: false,
        errorCode: "MEP_UNSUPPORTED",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "MEP_UNSUPPORTED", reason, profile: null, receipt };
    }

    // Disable any profile already occupying the same port.
    for (const [id, prof] of this.profiles.entries()) {
      if (id !== existing.profileId && prof.state === "ENABLED" && prof.portIndex === portIndex) {
        this.backend.setPortState(id, null, false);
        this.profiles.set(id, { ...prof, state: "DISABLED", portIndex: null, updatedAt: args.nowIso });
      }
    }

    this.backendInvocations += 1;
    this.backend.setPortState(existing.profileId, portIndex, true);
    const updated: EuiccProfileRecord = { ...existing, state: "ENABLED", portIndex, updatedAt: args.nowIso };
    this.profiles.set(existing.profileId, updated);
    const receipt = this.recordReceipt({
      operation: "euicc.enable",
      allowed: true,
      errorCode: null,
      reason: `Enabled eSIM profile ${existing.profileId} on port ${portIndex}`,
      observedAt: args.nowIso,
      externalEgressBytes: 0,
    });
    return { ok: true, errorCode: null, reason: receipt.reason, profile: updated, receipt };
  }

  disableProfile(args: {
    profileId: string;
    consent: OwnerConsentReceipt | null | undefined;
    nowIso: string;
  }): EuiccActionResult {
    const hwErr = this.checkHardwareEuicc("disable", args.nowIso);
    if (hwErr) return hwErr;

    const consentCheck = validateOwnerConsent({
      consent: args.consent,
      expectedOperation: "disable",
      targetDeviceId: this.hardware.deviceId,
      nowIso: args.nowIso,
    });
    if (!consentCheck.ok) {
      const receipt = this.recordReceipt({
        operation: "euicc.disable",
        allowed: false,
        errorCode: consentCheck.errorCode,
        reason: consentCheck.reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: consentCheck.errorCode, reason: consentCheck.reason, profile: null, receipt };
    }

    const existing = this.profiles.get(args.profileId);
    if (!existing || existing.state === "DELETED") {
      const reason = `Profile not found: ${args.profileId}`;
      const receipt = this.recordReceipt({
        operation: "euicc.disable",
        allowed: false,
        errorCode: "PROFILE_NOT_FOUND",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "PROFILE_NOT_FOUND", reason, profile: null, receipt };
    }

    this.backendInvocations += 1;
    this.backend.setPortState(existing.profileId, null, false);
    const updated: EuiccProfileRecord = { ...existing, state: "DISABLED", portIndex: null, updatedAt: args.nowIso };
    this.profiles.set(existing.profileId, updated);
    const receipt = this.recordReceipt({
      operation: "euicc.disable",
      allowed: true,
      errorCode: null,
      reason: `Disabled eSIM profile ${existing.profileId}`,
      observedAt: args.nowIso,
      externalEgressBytes: 0,
    });
    return { ok: true, errorCode: null, reason: receipt.reason, profile: updated, receipt };
  }

  deleteProfile(args: {
    profileId: string;
    consent: OwnerConsentReceipt | null | undefined;
    nowIso: string;
  }): EuiccActionResult {
    const hwErr = this.checkHardwareEuicc("delete", args.nowIso);
    if (hwErr) return hwErr;

    const consentCheck = validateOwnerConsent({
      consent: args.consent,
      expectedOperation: "delete",
      targetDeviceId: this.hardware.deviceId,
      nowIso: args.nowIso,
    });
    if (!consentCheck.ok) {
      const receipt = this.recordReceipt({
        operation: "euicc.delete",
        allowed: false,
        errorCode: consentCheck.errorCode,
        reason: consentCheck.reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: consentCheck.errorCode, reason: consentCheck.reason, profile: null, receipt };
    }

    const existing = this.profiles.get(args.profileId);
    if (!existing || existing.state === "DELETED") {
      const reason = `Profile not found: ${args.profileId}`;
      const receipt = this.recordReceipt({
        operation: "euicc.delete",
        allowed: false,
        errorCode: "PROFILE_NOT_FOUND",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "PROFILE_NOT_FOUND", reason, profile: null, receipt };
    }
    if (existing.state === "ENABLED") {
      const reason = `Cannot delete ENABLED profile ${existing.profileId}; disable first (SGP.22 invariant)`;
      const receipt = this.recordReceipt({
        operation: "euicc.delete",
        allowed: false,
        errorCode: "INVALID_STATE_TRANSITION",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "INVALID_STATE_TRANSITION", reason, profile: existing, receipt };
    }

    this.backendInvocations += 1;
    this.backend.deleteProfile(existing.profileId);
    const updated: EuiccProfileRecord = { ...existing, state: "DELETED", portIndex: null, updatedAt: args.nowIso };
    this.profiles.set(existing.profileId, updated);
    const receipt = this.recordReceipt({
      operation: "euicc.delete",
      allowed: true,
      errorCode: null,
      reason: `Deleted eSIM profile ${existing.profileId}`,
      observedAt: args.nowIso,
      externalEgressBytes: 0,
    });
    return { ok: true, errorCode: null, reason: receipt.reason, profile: updated, receipt };
  }
}
