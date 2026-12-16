/**
 * AOSP CarrierConfig NTN Overlay & UICC Carrier Privileges Validator (AWAI-3898).
 *
 * Mirrors android.telephony.CarrierConfigManager satellite & eUICC keys while enforcing:
 * - Green-Cross (ADR-2608130100): egressPermittedByDefault MUST be false.
 * - UICC Carrier Privileges (ARA-M/ARF): 64-hex SHA-256 certificate digest match.
 * - Epistemic separation: Cuttlefish test PLMN (00101) vs commercial MNO reference descriptors
 *   whose SpaceX OEM/CarrierConfig entitlement remains unverified_pending_spacex_written_response.
 */

import type { CarrierConfigNtnDescriptor, FailClosedErrorCode } from "./types.mts";

const PLMN_RE = /^\d{5,6}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** AOSP CarrierConfigManager satellite service enum values (Android 15-17). */
export const SATELLITE_SERVICE_TYPE = Object.freeze({
  SMS: 3,
  EMERGENCY_SMS: 6,
  DATA_LOW_BANDWIDTH: 7,
});

export const CUTTLEFISH_TEST_CARRIER_PRIVILEGE_SHA256 =
  "3b7d1a5e9f4c2088a1e7b6d045c93f12e8a40129b7c6d5e4f3a2b1c0d9e8f7a6" as const;

export const CUTTLEFISH_TEST_NTN_CARRIER_CONFIG: CarrierConfigNtnDescriptor = Object.freeze({
  configId: "cuttlefish-android17-ntn-test",
  carrierName: "Awai Cuttlefish Virtual NTN Test Carrier",
  plmnAllowlist: ["00101"],
  carrierPrivilegeCertSha256: CUTTLEFISH_TEST_CARRIER_PRIVILEGE_SHA256,
  keySatelliteAttachSupportedBool: true,
  keySatelliteEntitlementSupportedBool: false,
  keyCarrierRoamingSatelliteDefaultServices: [SATELLITE_SERVICE_TYPE.SMS, SATELLITE_SERVICE_TYPE.EMERGENCY_SMS],
  keySatelliteConnectionHysteresisSec: 30,
  keyEsimDownloadRetryBackoffSec: 15,
  egressPermittedByDefault: false,
  requiresExternalCarrierEntitlement: false,
  epistemicStatus: "observed_virtual_test",
});

/**
 * Non-authoritative reference overlay descriptor for commercial Japan MNO D2C / NTN evaluation.
 * Never activates external egress or claims SpaceX OEM / CarrierConfig approval.
 */
export const AU_STARLINK_DIRECT_REFERENCE_CONFIG: CarrierConfigNtnDescriptor = Object.freeze({
  configId: "jp-kddi-au-ntn-reference-unverified",
  carrierName: "KDDI / au Starlink Direct (Reference Descriptor — Entitlement Unverified)",
  plmnAllowlist: ["44050", "44051", "44054"],
  carrierPrivilegeCertSha256: "0000000000000000000000000000000000000000000000000000000000000000",
  keySatelliteAttachSupportedBool: true,
  keySatelliteEntitlementSupportedBool: true,
  keyCarrierRoamingSatelliteDefaultServices: [SATELLITE_SERVICE_TYPE.SMS],
  keySatelliteConnectionHysteresisSec: 60,
  keyEsimDownloadRetryBackoffSec: 30,
  egressPermittedByDefault: false,
  requiresExternalCarrierEntitlement: true,
  epistemicStatus: "unverified_pending_spacex_written_response",
});

export interface CarrierConfigValidationResult {
  readonly ok: boolean;
  readonly errorCode: FailClosedErrorCode | null;
  readonly violations: readonly string[];
}

export function validateCarrierConfigNtnDescriptor(
  descriptor: CarrierConfigNtnDescriptor,
  observedUiccCertSha256: string,
): CarrierConfigValidationResult {
  const violations: string[] = [];

  if ((descriptor.egressPermittedByDefault as boolean) !== false) {
    return {
      ok: false,
      errorCode: "EGRESS_DENIED_BY_DEFAULT",
      violations: ["egressPermittedByDefault must be false (Green-Cross ADR-2608130100)"],
    };
  }

  if (!SHA256_HEX_RE.test(descriptor.carrierPrivilegeCertSha256) || /^0{64}$/.test(descriptor.carrierPrivilegeCertSha256)) {
    return {
      ok: false,
      errorCode: "CARRIER_PRIVILEGE_MISMATCH",
      violations: ["carrierPrivilegeCertSha256 must be a non-placeholder 64-hex ARA-M/ARF digest"],
    };
  }

  if (descriptor.carrierPrivilegeCertSha256 !== observedUiccCertSha256) {
    return {
      ok: false,
      errorCode: "CARRIER_PRIVILEGE_MISMATCH",
      violations: ["UICC ARA-M/ARF signing certificate SHA-256 does not match CarrierConfig descriptor"],
    };
  }

  if (descriptor.plmnAllowlist.length === 0 || descriptor.plmnAllowlist.some((p) => !PLMN_RE.test(p))) {
    violations.push("plmnAllowlist must contain valid 5-6 digit MCC+MNC PLMNs");
  }
  if (descriptor.keySatelliteConnectionHysteresisSec < 5 || descriptor.keySatelliteConnectionHysteresisSec > 600) {
    violations.push("keySatelliteConnectionHysteresisSec must be between 5 and 600 seconds");
  }
  if (descriptor.keyEsimDownloadRetryBackoffSec < 5 || descriptor.keyEsimDownloadRetryBackoffSec > 300) {
    violations.push("keyEsimDownloadRetryBackoffSec must be between 5 and 300 seconds");
  }

  if (violations.length > 0) {
    return { ok: false, errorCode: "INVALID_STATE_TRANSITION", violations };
  }

  return { ok: true, errorCode: null, violations: [] };
}
