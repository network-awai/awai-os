/**
 * Device Inventory & Real-Device Acceptance Gate (owner-gates-2 #8, AWAI-3898).
 *
 * Enforces owner-gates-2 #8 deterministically:
 * - Real-device acceptance is allowed ONLY through Comet Q or an inventoried Lab LAN device
 *   when the inventory confirms serialSha256, abi, and imageSha256 (matching observed values).
 * - Virtual devices (e.g. gad-cuttlefish, kind="android-virtual") pass virtual harness mode
 *   ONLY and ALWAYS fail closed for real-device acceptance (realDeviceAcceptanceEligible=false).
 * - Devices lacking built-in or removable eUICC (explicitly moto-g05-lamul per
 *   :spacex/moto-g05-no-native-esim-claim) ALWAYS fail closed with HARDWARE_EUICC_UNSUPPORTED.
 */

import { isMotoG05NoEuicc } from "./euicc-lpa.mts";
import type {
  DeviceInventoryGateInput,
  DeviceInventoryGateResult,
  FailClosedErrorCode,
} from "./types.mts";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function evaluateDeviceInventoryGate(input: DeviceInventoryGateInput): DeviceInventoryGateResult {
  const reasons: string[] = [];
  const { mode, accessChannel, inventory, observed, hardware } = input;

  if (accessChannel !== "comet-q" && accessChannel !== "lab-lan") {
    return {
      ok: false,
      mode,
      deviceId: inventory.deviceId,
      realDeviceAcceptanceEligible: false,
      errorCode: "INVENTORY_UNCONFIRMED",
      reasons: [`Access channel '${accessChannel}' is not Comet Q or Lab LAN (owner-gates-2 #8)`],
      grantsAuthority: false,
    };
  }

  if (!inventory.reachable) {
    reasons.push(`Inventoried device '${inventory.deviceId}' is not reachable`);
  }
  if (!SHA256_HEX_RE.test(inventory.serialSha256) || inventory.serialSha256 !== observed.serialSha256) {
    reasons.push("serialSha256 missing or does not match observed device");
  }
  if (!inventory.abi.trim() || inventory.abi !== observed.abi) {
    reasons.push("abi missing or does not match observed device");
  }
  if (!SHA256_HEX_RE.test(inventory.imageSha256) || inventory.imageSha256 !== observed.imageSha256) {
    reasons.push("imageSha256 missing or does not match observed device");
  }

  if (reasons.length > 0) {
    return {
      ok: false,
      mode,
      deviceId: inventory.deviceId,
      realDeviceAcceptanceEligible: false,
      errorCode: "INVENTORY_UNCONFIRMED",
      reasons,
      grantsAuthority: false,
    };
  }

  if (mode === "real-device-acceptance" && (inventory.kind !== "android" || hardware.kind !== "android")) {
    return {
      ok: false,
      mode,
      deviceId: inventory.deviceId,
      realDeviceAcceptanceEligible: false,
      errorCode: "VIRTUAL_DEVICE_NOT_REAL_ACCEPTANCE",
      reasons: [`Device '${inventory.deviceId}' (kind=${inventory.kind}) is virtual and cannot satisfy real-device acceptance`],
      grantsAuthority: false,
    };
  }

  if (isMotoG05NoEuicc(hardware) || (!hardware.hasBuiltInEuicc && !hardware.hasRemovableEuiccCard)) {
    const code: FailClosedErrorCode = "HARDWARE_EUICC_UNSUPPORTED";
    return {
      ok: false,
      mode,
      deviceId: inventory.deviceId,
      realDeviceAcceptanceEligible: false,
      errorCode: code,
      reasons: [
        isMotoG05NoEuicc(hardware)
          ? `moto g05 (${hardware.deviceId}) has physical nano-SIM x ${hardware.physicalSimSlots} only; zero built-in eUICC/5G/NTN (${hardware.claimRef})`
          : `Device '${inventory.deviceId}' has neither built-in nor removable eUICC hardware`,
      ],
      grantsAuthority: false,
    };
  }

  if (input.requireNtn && !hardware.supportsRel17Ntn) {
    return {
      ok: false,
      mode,
      deviceId: inventory.deviceId,
      realDeviceAcceptanceEligible: false,
      errorCode: "HARDWARE_NTN_UNSUPPORTED",
      reasons: [`Device '${inventory.deviceId}' does not support 3GPP Rel-17 NTN`],
      grantsAuthority: false,
    };
  }

  const realDeviceAcceptanceEligible = mode === "real-device-acceptance" && inventory.kind === "android" && hardware.kind === "android";

  return {
    ok: true,
    mode,
    deviceId: inventory.deviceId,
    realDeviceAcceptanceEligible,
    errorCode: null,
    reasons: [
      realDeviceAcceptanceEligible
        ? `Confirmed real eUICC device '${inventory.deviceId}' via ${accessChannel} (serial/ABI/image verified)`
        : `Confirmed virtual Android 17 Cuttlefish harness target '${inventory.deviceId}' via ${accessChannel} (not real-device acceptance)`,
    ],
    grantsAuthority: false,
  };
}
