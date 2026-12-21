/**
 * AOSP SatelliteManager / ISatellite AIDL Abstraction (3GPP Rel-17 NTN, AWAI-3898).
 *
 * Wraps an ISatelliteAidlBackend (Cuttlefish virtual HAL or future OEM Rel-17 NTN HAL)
 * with strict fail-closed invariants:
 * - Hardware guard: rejects non-NTN hardware (including moto g05 / lamul_gjpn) with
 *   HARDWARE_NTN_UNSUPPORTED and 0 backend calls.
 * - Green-Cross (ADR-2608130100): egressPermitted defaults to false; live satellite enable
 *   or datagram transmit fails closed with EGRESS_DENIED_BY_DEFAULT unless operating in
 *   explicit Cuttlefish local loopback demo mode (externalEgressBytes === 0) or explicit
 *   reviewed egress + fresh owner consent.
 * - Zero unauthorized external registration: requestExternalOperatorRegistration ALWAYS
 *   fails closed with EXTERNAL_REGISTRATION_FORBIDDEN (requiresOwner: true, isolating AWAI-3896).
 * - ADR-0093 / Zero payload logging: datagram payloads are hashed to SHA-256 only.
 */

import { sha256Hex, validateOwnerConsent, isMotoG05NoEuicc } from "./euicc-lpa.mts";
import {
  AWAI_ESIM_NTN_SCHEMA,
  type AuditReceipt,
  type FailClosedErrorCode,
  type HardwareModemCapability,
  type NtnSignalStrengthLevel,
  type OwnerConsentReceipt,
  type SatelliteCapabilities,
  type SatelliteModemState,
} from "./types.mts";

export const REL17_NTN_MAX_DATAGRAM_BYTES = 300 as const;

export interface ISatelliteAidlBackend {
  readonly backendId: string;
  readonly isLocalVirtualDemoBackend: boolean;
  requestIsSatelliteSupported(): boolean;
  requestIsSatelliteProvisioned(): boolean;
  requestSatelliteCapabilities(): SatelliteCapabilities;
  requestSatelliteEnabled(enable: boolean, enableDemoMode: boolean): {
    readonly state: SatelliteModemState;
    readonly externalEgressBytes: number;
  };
  requestNtnSignalStrength(): NtnSignalStrengthLevel;
  sendSatelliteDatagram(args: {
    datagramType: "SOS_MESSAGE" | "LOCATION_SHARING" | "SMS_NTN";
    payloadSha256: string;
    payloadByteLength: number;
    isEmergency: boolean;
  }): { readonly state: SatelliteModemState; readonly externalEgressBytes: number };
  abortSendingSatelliteDatagrams(): SatelliteModemState;
  getState(): SatelliteModemState;
}

export interface SatelliteActionResult<T = unknown> {
  readonly ok: boolean;
  readonly errorCode: FailClosedErrorCode | null;
  readonly reason: string;
  readonly data: T | null;
  readonly receipt: AuditReceipt;
}

export class AwaiSatelliteController {
  readonly hardware: HardwareModemCapability;
  readonly backend: ISatelliteAidlBackend;
  readonly egressPermitted: boolean;
  private readonly receipts: AuditReceipt[] = [];
  private backendInvocations = 0;

  constructor(args: {
    hardware: HardwareModemCapability;
    backend: ISatelliteAidlBackend;
    egressPermitted?: boolean;
  }) {
    this.hardware = args.hardware;
    this.backend = args.backend;
    this.egressPermitted = args.egressPermitted ?? false;
  }

  getBackendInvocations(): number {
    return this.backendInvocations;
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
    const receipt: AuditReceipt = { ...base, digestSha256: sha256Hex(JSON.stringify(base)) };
    this.receipts.push(receipt);
    return receipt;
  }

  private checkNtnHardware(operation: string, nowIso: string): SatelliteActionResult<never> | null {
    if (isMotoG05NoEuicc(this.hardware) || !this.hardware.supportsRel17Ntn) {
      const reason = isMotoG05NoEuicc(this.hardware)
        ? `Refused ${operation}: ${this.hardware.model} has zero 5G / 3GPP Rel-17 NTN modem support (${this.hardware.claimRef})`
        : `Refused ${operation}: device ${this.hardware.deviceId} lacks 3GPP Rel-17 NTN support`;
      const receipt = this.recordReceipt({
        operation,
        allowed: false,
        errorCode: "HARDWARE_NTN_UNSUPPORTED",
        reason,
        observedAt: nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "HARDWARE_NTN_UNSUPPORTED", reason, data: null, receipt };
    }
    return null;
  }

  queryAvailability(nowIso: string): SatelliteActionResult<{
    readonly supported: boolean;
    readonly provisioned: boolean;
    readonly state: SatelliteModemState;
    readonly capabilities: SatelliteCapabilities;
  }> {
    const hwErr = this.checkNtnHardware("satellite.queryAvailability", nowIso);
    if (hwErr) return hwErr;

    this.backendInvocations += 1;
    const supported = this.backend.requestIsSatelliteSupported();
    const provisioned = this.backend.requestIsSatelliteProvisioned();
    const capabilities = this.backend.requestSatelliteCapabilities();
    const state = this.backend.getState();
    const receipt = this.recordReceipt({
      operation: "satellite.queryAvailability",
      allowed: true,
      errorCode: null,
      reason: `Satellite availability queried: supported=${supported}, provisioned=${provisioned}, state=${state}`,
      observedAt: nowIso,
      externalEgressBytes: 0,
    });
    return {
      ok: true,
      errorCode: null,
      reason: receipt.reason,
      data: { supported, provisioned, state, capabilities },
      receipt,
    };
  }

  requestSatelliteEnabled(args: {
    enable: boolean;
    enableDemoMode: boolean;
    consent: OwnerConsentReceipt | null | undefined;
    nowIso: string;
  }): SatelliteActionResult<{ readonly state: SatelliteModemState }> {
    const hwErr = this.checkNtnHardware("satellite.requestEnabled", args.nowIso);
    if (hwErr) return hwErr;

    const consentCheck = validateOwnerConsent({
      consent: args.consent,
      expectedOperation: "satellite-enable",
      targetDeviceId: this.hardware.deviceId,
      nowIso: args.nowIso,
    });
    if (!consentCheck.ok) {
      const receipt = this.recordReceipt({
        operation: "satellite.requestEnabled",
        allowed: false,
        errorCode: consentCheck.errorCode,
        reason: consentCheck.reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: consentCheck.errorCode, reason: consentCheck.reason, data: null, receipt };
    }

    const localDemoAllowed = args.enableDemoMode && this.backend.isLocalVirtualDemoBackend;
    if (args.enable && !this.egressPermitted && !localDemoAllowed) {
      const reason = "Green-Cross ADR-2608130100: egressPermitted=false blocks live NTN satellite activation";
      const receipt = this.recordReceipt({
        operation: "satellite.requestEnabled",
        allowed: false,
        errorCode: "EGRESS_DENIED_BY_DEFAULT",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "EGRESS_DENIED_BY_DEFAULT", reason, data: null, receipt };
    }

    this.backendInvocations += 1;
    const res = this.backend.requestSatelliteEnabled(args.enable, args.enableDemoMode);
    const receipt = this.recordReceipt({
      operation: "satellite.requestEnabled",
      allowed: true,
      errorCode: null,
      reason: `Satellite modem enabled=${args.enable} (demoMode=${args.enableDemoMode}) -> state=${res.state}`,
      observedAt: args.nowIso,
      externalEgressBytes: res.externalEgressBytes,
    });
    return { ok: true, errorCode: null, reason: receipt.reason, data: { state: res.state }, receipt };
  }

  queryNtnSignalStrength(nowIso: string): SatelliteActionResult<{ readonly level: NtnSignalStrengthLevel }> {
    const hwErr = this.checkNtnHardware("satellite.queryNtnSignalStrength", nowIso);
    if (hwErr) return hwErr;

    this.backendInvocations += 1;
    const level = this.backend.requestNtnSignalStrength();
    const receipt = this.recordReceipt({
      operation: "satellite.queryNtnSignalStrength",
      allowed: true,
      errorCode: null,
      reason: `NTN signal strength level=${level}`,
      observedAt: nowIso,
      externalEgressBytes: 0,
    });
    return { ok: true, errorCode: null, reason: receipt.reason, data: { level }, receipt };
  }

  sendDatagram(args: {
    datagramType: "SOS_MESSAGE" | "LOCATION_SHARING" | "SMS_NTN";
    payload: Uint8Array;
    isEmergency: boolean;
    demoMode: boolean;
    consent: OwnerConsentReceipt | null | undefined;
    nowIso: string;
  }): SatelliteActionResult<{ readonly state: SatelliteModemState; readonly payloadSha256: string; readonly payloadByteLength: number }> {
    const hwErr = this.checkNtnHardware("satellite.sendDatagram", args.nowIso);
    if (hwErr) return hwErr;

    if (args.payload.byteLength === 0 || args.payload.byteLength > REL17_NTN_MAX_DATAGRAM_BYTES) {
      const reason = `Datagram payload length ${args.payload.byteLength} outside 1..${REL17_NTN_MAX_DATAGRAM_BYTES} bytes`;
      const receipt = this.recordReceipt({
        operation: "satellite.sendDatagram",
        allowed: false,
        errorCode: "DATAGRAM_PAYLOAD_TOO_LARGE",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "DATAGRAM_PAYLOAD_TOO_LARGE", reason, data: null, receipt };
    }

    const consentCheck = validateOwnerConsent({
      consent: args.consent,
      expectedOperation: "satellite-send-datagram",
      targetDeviceId: this.hardware.deviceId,
      nowIso: args.nowIso,
    });
    if (!consentCheck.ok) {
      const receipt = this.recordReceipt({
        operation: "satellite.sendDatagram",
        allowed: false,
        errorCode: consentCheck.errorCode,
        reason: consentCheck.reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: consentCheck.errorCode, reason: consentCheck.reason, data: null, receipt };
    }

    const localDemoAllowed = args.demoMode && this.backend.isLocalVirtualDemoBackend;
    if (!this.egressPermitted && !localDemoAllowed) {
      const reason = "Green-Cross ADR-2608130100: egressPermitted=false blocks live NTN datagram transmit";
      const receipt = this.recordReceipt({
        operation: "satellite.sendDatagram",
        allowed: false,
        errorCode: "EGRESS_DENIED_BY_DEFAULT",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "EGRESS_DENIED_BY_DEFAULT", reason, data: null, receipt };
    }

    const currentState = this.backend.getState();
    if (currentState === "OFF" || currentState === "UNAVAILABLE") {
      const reason = `Cannot send NTN datagram while modem state is ${currentState}`;
      const receipt = this.recordReceipt({
        operation: "satellite.sendDatagram",
        allowed: false,
        errorCode: "INVALID_STATE_TRANSITION",
        reason,
        observedAt: args.nowIso,
        externalEgressBytes: 0,
      });
      return { ok: false, errorCode: "INVALID_STATE_TRANSITION", reason, data: null, receipt };
    }

    const payloadSha256 = sha256Hex(Buffer.from(args.payload).toString("base64"));
    this.backendInvocations += 1;
    const res = this.backend.sendSatelliteDatagram({
      datagramType: args.datagramType,
      payloadSha256,
      payloadByteLength: args.payload.byteLength,
      isEmergency: args.isEmergency,
    });
    const receipt = this.recordReceipt({
      operation: "satellite.sendDatagram",
      allowed: true,
      errorCode: null,
      reason: `Transferred ${args.datagramType} (${args.payload.byteLength} bytes, sha256=${payloadSha256.slice(0, 12)})`,
      observedAt: args.nowIso,
      externalEgressBytes: res.externalEgressBytes,
    });
    return {
      ok: true,
      errorCode: null,
      reason: receipt.reason,
      data: { state: res.state, payloadSha256, payloadByteLength: args.payload.byteLength },
      receipt,
    };
  }

  /**
   * Fail-closed guard: Awai OS agents/services MUST NEVER perform unauthorized external carrier
   * or SpaceX operator registration (AWAI-3896 / item:1052 owner gate isolation).
   */
  requestExternalOperatorRegistration(args: { operatorName: string; nowIso: string }): SatelliteActionResult<null> {
    const reason = `Forbidden: autonomous external operator registration for '${args.operatorName}' is blocked fail-closed (requiresOwner: true; AWAI-3896 / item:1052)`;
    const receipt = this.recordReceipt({
      operation: "satellite.externalRegistration",
      allowed: false,
      errorCode: "EXTERNAL_REGISTRATION_FORBIDDEN",
      reason,
      observedAt: args.nowIso,
      externalEgressBytes: 0,
    });
    return { ok: false, errorCode: "EXTERNAL_REGISTRATION_FORBIDDEN", reason, data: null, receipt };
  }
}
