/**
 * Awai OS eSIM / NTN AOSP Boundary Types & Fail-Closed Constants (AWAI-3898).
 *
 * Scope:
 * - AOSP Android 15-17 EuiccManager / System LPA (GSMA SGP.22)
 * - CarrierConfigManager NTN Overlay & UICC Carrier Privileges (ARA-M/ARF)
 * - SatelliteManager / ISatellite AIDL Dual-HAL (3GPP Rel-17 NTN)
 * - Android 17 Cuttlefish Virtual Harness (ADR-0011: awai-vm-android only)
 * - Real-Device Inventory Gate (owner-gates-2 #8: Comet Q / Lab LAN serial+ABI+image hash)
 *
 * Standing Invariants:
 * - Data != Authority: declaring descriptors or receipts grants zero carrier, external outreach,
 *   or contract authority (AWAI-3896 / item:1052 owner gates remain strictly isolated).
 * - Green-Cross (ADR-2608130100): egressPermitted = false by default; zero unreviewed SM-DP+ hosts.
 * - Credential Cards (ADR-0093): zero activation codes, matching IDs, confirmation codes, ICCIDs,
 *   or EID secrets logged in receipts or audit entries (SHA-256 digests only).
 * - :spacex/moto-g05-no-native-esim-claim: moto g05 has physical nano-SIM x 2 ONLY (zero built-in
 *   eUICC, zero 5G, zero Rel-17 NTN) and must always fail closed with HARDWARE_EUICC_UNSUPPORTED.
 */

export const AWAI_ESIM_NTN_SCHEMA = "awai.esim-ntn.v1" as const;
export const AWAI_VM_GUEST_OS_POLICY = "ADR-0011: Android OS (Awai OS / Android 17 Cuttlefish, awai-vm-android) only" as const;

export const FAIL_CLOSED_ERROR_CODES = [
  "HARDWARE_EUICC_UNSUPPORTED",
  "HARDWARE_NTN_UNSUPPORTED",
  "OWNER_CONSENT_REQUIRED",
  "OWNER_CONSENT_EXPIRED",
  "OWNER_CONSENT_MISMATCH",
  "UNREVIEWED_SMDP_HOST",
  "EGRESS_DENIED_BY_DEFAULT",
  "EXTERNAL_REGISTRATION_FORBIDDEN",
  "INVENTORY_UNCONFIRMED",
  "VIRTUAL_DEVICE_NOT_REAL_ACCEPTANCE",
  "CARRIER_PRIVILEGE_MISMATCH",
  "INVALID_ACTIVATION_CODE",
  "INVALID_STATE_TRANSITION",
  "PROFILE_NOT_FOUND",
  "MEP_UNSUPPORTED",
  "DATAGRAM_PAYLOAD_TOO_LARGE",
  "SECRET_LEAK_BLOCKED",
] as const;

export type FailClosedErrorCode = (typeof FAIL_CLOSED_ERROR_CODES)[number];

export type DeviceKind = "android" | "android-virtual";
export type InventoryAccessChannel = "comet-q" | "lab-lan";

export interface HardwareModemCapability {
  readonly deviceId: string;
  readonly model: string;
  readonly abi: string;
  readonly kind: DeviceKind;
  readonly androidSdkLevel: number;
  readonly physicalSimSlots: number;
  readonly hasBuiltInEuicc: boolean;
  readonly hasRemovableEuiccCard: boolean;
  readonly supportsMep: boolean;
  readonly mepPortCount: number;
  readonly supports5g: boolean;
  readonly supportsRel17Ntn: boolean;
  readonly claimRef: string;
}

/**
 * Observed hardware profile for moto g05 (lamul_gjpn) — Motorola Japan primary specification
 * anchored in network-awai-apex (:spacex/moto-g05-no-native-esim-claim).
 * Physical dual nano-SIM x 2 only; zero built-in eUICC, zero 5G, zero 3GPP Rel-17 NTN.
 */
export const MOTO_G05_LAMUL_CAPABILITY: HardwareModemCapability = Object.freeze({
  deviceId: "moto-g05-lamul",
  model: "moto g05 (lamul_gjpn)",
  abi: "arm64-v8a",
  kind: "android",
  androidSdkLevel: 37,
  physicalSimSlots: 2,
  hasBuiltInEuicc: false,
  hasRemovableEuiccCard: false,
  supportsMep: false,
  mepPortCount: 0,
  supports5g: false,
  supportsRel17Ntn: false,
  claimRef: ":spacex/moto-g05-no-native-esim-claim",
});

/**
 * Virtual Android 17 Cuttlefish capability on bare-metal KVM node `gad` (ADR-0011).
 * Eligible for virtual eUICC / ISatellite AIDL harness verification ONLY (never real-device acceptance).
 */
export const GAD_CUTTLEFISH_CAPABILITY: HardwareModemCapability = Object.freeze({
  deviceId: "gad-cuttlefish",
  model: "Cuttlefish x86_64 phone (64-bit only)",
  abi: "x86_64,arm64-v8a",
  kind: "android-virtual",
  androidSdkLevel: 37,
  physicalSimSlots: 1,
  hasBuiltInEuicc: true,
  hasRemovableEuiccCard: false,
  supportsMep: true,
  mepPortCount: 2,
  supports5g: true,
  supportsRel17Ntn: true,
  claimRef: "ADR-0011:awai-vm-android-cuttlefish-virtual-euicc",
});

export type EuiccProfileState = "UNINSTALLED" | "DOWNLOADING" | "DISABLED" | "ENABLED" | "DELETED";

export type EuiccOperation = "download" | "enable" | "disable" | "delete" | "switch-mep-port";

export interface SmdpHostPolicy {
  readonly fqdn: string;
  readonly spkiSha256: string;
  readonly reviewedBy: string;
  readonly allowLocalLoopbackDemo: boolean;
}

export interface OwnerConsentReceipt {
  readonly consentId: string;
  readonly operation: EuiccOperation | "satellite-enable" | "satellite-send-datagram";
  readonly targetDeviceId: string;
  readonly smdpHost?: string;
  readonly grantedByOwner: boolean;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly digestSha256: string;
}

export interface EuiccProfileRecord {
  readonly profileId: string;
  readonly iccidSha256: string;
  readonly matchingIdSha256: string;
  readonly smdpHost: string;
  readonly carrierName: string;
  readonly plmn: string;
  readonly state: EuiccProfileState;
  readonly portIndex: number | null;
  readonly updatedAt: string;
}

export interface CarrierConfigNtnDescriptor {
  readonly configId: string;
  readonly carrierName: string;
  readonly plmnAllowlist: readonly string[];
  readonly carrierPrivilegeCertSha256: string;
  readonly keySatelliteAttachSupportedBool: boolean;
  readonly keySatelliteEntitlementSupportedBool: boolean;
  readonly keyCarrierRoamingSatelliteDefaultServices: readonly number[];
  readonly keySatelliteConnectionHysteresisSec: number;
  readonly keyEsimDownloadRetryBackoffSec: number;
  readonly egressPermittedByDefault: false;
  readonly requiresExternalCarrierEntitlement: boolean;
  readonly epistemicStatus: "observed_virtual_test" | "unverified_pending_spacex_written_response";
}

export type SatelliteModemState =
  | "OFF"
  | "NOT_CONNECTED"
  | "IDLE"
  | "LISTENING"
  | "DATAGRAM_TRANSFERRING"
  | "DATAGRAM_RETRYING"
  | "CONNECTED"
  | "UNAVAILABLE";

export type NtnSignalStrengthLevel = 0 | 1 | 2 | 3 | 4;

export interface SatelliteCapabilities {
  readonly isSatelliteSupported: boolean;
  readonly isDemoModeSupported: boolean;
  readonly maxBytesPerOutgoingDatagram: number;
  readonly supportedRadioTechnologies: readonly ("NB_IOT_NTN" | "NR_NTN" | "EMTC_NTN")[];
  readonly supportsPointingUi: boolean;
}

export interface AuditReceipt {
  readonly schema: typeof AWAI_ESIM_NTN_SCHEMA;
  readonly operation: string;
  readonly deviceId: string;
  readonly allowed: boolean;
  readonly errorCode: FailClosedErrorCode | null;
  readonly reason: string;
  readonly observedAt: string;
  readonly externalEgressBytes: number;
  readonly secretsLogged: false;
  readonly grantsAuthority: false;
  readonly digestSha256: string;
}

export interface DeviceInventoryRecord {
  readonly deviceId: string;
  readonly kind: string;
  readonly model: string;
  readonly abi: string;
  readonly serialSha256: string;
  readonly imageSha256: string;
  readonly route: string;
  readonly reachable: boolean;
}

export interface DeviceInventoryGateInput {
  readonly mode: "real-device-acceptance" | "cuttlefish-virtual-harness";
  readonly accessChannel: InventoryAccessChannel | "direct-unverified";
  readonly inventory: DeviceInventoryRecord;
  readonly observed: {
    readonly serialSha256: string;
    readonly abi: string;
    readonly imageSha256: string;
  };
  readonly hardware: HardwareModemCapability;
  readonly requireNtn?: boolean;
}

export interface DeviceInventoryGateResult {
  readonly ok: boolean;
  readonly mode: DeviceInventoryGateInput["mode"];
  readonly deviceId: string;
  readonly realDeviceAcceptanceEligible: boolean;
  readonly errorCode: FailClosedErrorCode | null;
  readonly reasons: readonly string[];
  readonly grantsAuthority: false;
}
