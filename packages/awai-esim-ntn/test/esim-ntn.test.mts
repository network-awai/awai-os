/**
 * Unit & Conformance Test Suite for packages/awai-esim-ntn (AWAI-3898).
 *
 * Covers:
 * - Positive flows on Android 17 Cuttlefish virtual eUICC / LPA / MEP / CarrierConfig / ISatellite AIDL
 * - Negative fail-closed invariants:
 *   - moto g05 (:spacex/moto-g05-no-native-esim-claim) HARDWARE_EUICC_UNSUPPORTED & HARDWARE_NTN_UNSUPPORTED
 *   - Missing, expired, mismatched owner consent
 *   - Unreviewed, IP/SSRF, *.gftd.*, or unpinned SM-DP+ hosts
 *   - Green-Cross default egress-off blocking live download & live NTN enable/transmit
 *   - Unconditional EXTERNAL_REGISTRATION_FORBIDDEN (AWAI-3896 owner-gate isolation)
 *   - owner-gates-2 #8 Comet Q / Lab LAN device inventory confirmation (positive Pixel 9/10 & negative missing/mismatch/virtual)
 *   - AOSP AndroidManifest, CarrierConfig XML, AIDL contract invariants
 *   - Zero .sh/.mjs script policy inside packages/awai-esim-ntn
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  AU_STARLINK_DIRECT_REFERENCE_CONFIG,
  CUTTLEFISH_TEST_CARRIER_PRIVILEGE_SHA256,
  CUTTLEFISH_TEST_NTN_CARRIER_CONFIG,
  validateCarrierConfigNtnDescriptor,
} from "../src/carrier-config.mts";
import {
  CUTTLEFISH_TEST_SMDP_POLICY,
  VirtualCuttlefishEuiccBackend,
  VirtualCuttlefishSatelliteBackend,
  loadCommittedDeviceInventory,
  makeConsentReceipt,
  runCuttlefishEsimNtnHarness,
} from "../src/cuttlefish-harness.mts";
import { evaluateDeviceInventoryGate } from "../src/device-inventory-gate.mts";
import {
  AwaiEuiccLpaController,
  parseSgp22ActivationCode,
  sha256Hex,
  validateSmdpHostPolicy,
} from "../src/euicc-lpa.mts";
import { AwaiSatelliteController, REL17_NTN_MAX_DATAGRAM_BYTES } from "../src/satellite-aidl.mts";
import {
  GAD_CUTTLEFISH_CAPABILITY,
  MOTO_G05_LAMUL_CAPABILITY,
  type HardwareModemCapability,
  type SmdpHostPolicy,
} from "../src/types.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(PKG_ROOT, "../..");
const NOW_ISO = "2026-12-16T08:30:00.000Z";

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

test("Cuttlefish Android 17 virtual eUICC + ISatellite AIDL harness passes all 9 checks with 0 external egress", () => {
  const report = runCuttlefishEsimNtnHarness({ repoRoot: REPO_ROOT });
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => !c.passed)));
  assert.equal(report.realDeviceAcceptanceCompleted, false);
  assert.equal(report.externalEgressBytes, 0);
  assert.equal(report.checks.length, 9);
  for (const check of report.checks) {
    assert.equal(check.passed, true, `${check.id}: ${check.detail}`);
  }
});

test("moto g05 (:spacex/moto-g05-no-native-esim-claim) fails closed for every eSIM and NTN operation with 0 backend calls", () => {
  assert.equal(MOTO_G05_LAMUL_CAPABILITY.hasBuiltInEuicc, false);
  assert.equal(MOTO_G05_LAMUL_CAPABILITY.hasRemovableEuiccCard, false);
  assert.equal(MOTO_G05_LAMUL_CAPABILITY.supports5g, false);
  assert.equal(MOTO_G05_LAMUL_CAPABILITY.supportsRel17Ntn, false);
  assert.equal(MOTO_G05_LAMUL_CAPABILITY.physicalSimSlots, 2);

  const euiccBackend = new VirtualCuttlefishEuiccBackend();
  const lpa = new AwaiEuiccLpaController({
    hardware: MOTO_G05_LAMUL_CAPABILITY,
    smdpAllowlist: [CUTTLEFISH_TEST_SMDP_POLICY],
    backend: euiccBackend,
    egressPermitted: true,
  });

  const dl = lpa.downloadProfile({
    activationCode: `LPA:1$${CUTTLEFISH_TEST_SMDP_POLICY.fqdn}$TOKEN-12345678`,
    carrierName: "Test",
    plmn: "00101",
    consent: makeConsentReceipt({
      operation: "download",
      targetDeviceId: MOTO_G05_LAMUL_CAPABILITY.deviceId,
      smdpHost: CUTTLEFISH_TEST_SMDP_POLICY.fqdn,
    }),
    nowIso: NOW_ISO,
  });
  assert.equal(dl.ok, false);
  assert.equal(dl.errorCode, "HARDWARE_EUICC_UNSUPPORTED");
  assert.match(dl.reason, /moto-g05-no-native-esim-claim/);
  assert.equal(lpa.getBackendInvocations(), 0);

  // Even if someone attempts to fabricate hasBuiltInEuicc=true on a moto-g05 deviceId, guard still blocks!
  const spoofedMoto = { ...MOTO_G05_LAMUL_CAPABILITY, hasBuiltInEuicc: true, supportsRel17Ntn: true };
  const spoofLpa = new AwaiEuiccLpaController({
    hardware: spoofedMoto,
    smdpAllowlist: [CUTTLEFISH_TEST_SMDP_POLICY],
    backend: euiccBackend,
    egressPermitted: true,
  });
  const spoofDl = spoofLpa.downloadProfile({
    activationCode: `LPA:1$${CUTTLEFISH_TEST_SMDP_POLICY.fqdn}$TOKEN-12345678`,
    carrierName: "Spoof",
    plmn: "00101",
    consent: makeConsentReceipt({
      operation: "download",
      targetDeviceId: spoofedMoto.deviceId,
      smdpHost: CUTTLEFISH_TEST_SMDP_POLICY.fqdn,
    }),
    nowIso: NOW_ISO,
  });
  assert.equal(spoofDl.ok, false);
  assert.equal(spoofDl.errorCode, "HARDWARE_EUICC_UNSUPPORTED");

  const satBackend = new VirtualCuttlefishSatelliteBackend();
  const sat = new AwaiSatelliteController({
    hardware: MOTO_G05_LAMUL_CAPABILITY,
    backend: satBackend,
    egressPermitted: true,
  });
  assert.equal(sat.queryAvailability(NOW_ISO).errorCode, "HARDWARE_NTN_UNSUPPORTED");
  assert.equal(
    sat.requestSatelliteEnabled({
      enable: true,
      enableDemoMode: true,
      consent: makeConsentReceipt({ operation: "satellite-enable", targetDeviceId: MOTO_G05_LAMUL_CAPABILITY.deviceId }),
      nowIso: NOW_ISO,
    }).errorCode,
    "HARDWARE_NTN_UNSUPPORTED",
  );
  assert.equal(sat.getBackendInvocations(), 0);
});

test("EuiccManager LPA enforces SGP.22 parsing, SM-DP+ allowlist/SSRF/gftd guard, owner consent freshness, and MEP state machine", () => {
  assert.equal(parseSgp22ActivationCode("http://bad").ok, false);
  assert.equal(parseSgp22ActivationCode("LPA:1$127.0.0.1$TOKEN-12345678").ok, false);

  const parsed = parseSgp22ActivationCode("LPA:1$smdp-cuttlefish-test.awai.network$MY-SECRET-MATCHING-ID$1.2.3$1");
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.parsed.smdpHost, "smdp-cuttlefish-test.awai.network");
    assert.equal(parsed.parsed.matchingIdSha256, sha256Hex("MY-SECRET-MATCHING-ID"));
    assert.equal(parsed.parsed.confirmationCodeRequired, true);
    assert.equal(JSON.stringify(parsed).includes("MY-SECRET-MATCHING-ID"), false);
  }

  assert.equal(validateSmdpHostPolicy("smdp.gftd.co.jp", [CUTTLEFISH_TEST_SMDP_POLICY]).ok, false);
  assert.equal(validateSmdpHostPolicy("127.0.0.1", [CUTTLEFISH_TEST_SMDP_POLICY]).ok, false);
  assert.equal(validateSmdpHostPolicy("unlisted.carrier.example", [CUTTLEFISH_TEST_SMDP_POLICY]).ok, false);

  const nonDemoPolicy: SmdpHostPolicy = {
    fqdn: "smdp-reviewed.awai.network",
    spkiSha256: "b".repeat(64),
    reviewedBy: "green-cross-review",
    allowLocalLoopbackDemo: false,
  };
  const lpa = new AwaiEuiccLpaController({
    hardware: GAD_CUTTLEFISH_CAPABILITY,
    smdpAllowlist: [CUTTLEFISH_TEST_SMDP_POLICY, nonDemoPolicy],
    backend: new VirtualCuttlefishEuiccBackend(),
    egressPermitted: false,
  });

  // Expired owner consent fails closed
  const expiredRes = lpa.downloadProfile({
    activationCode: `LPA:1$${CUTTLEFISH_TEST_SMDP_POLICY.fqdn}$TOKEN-EXPIRED-1234`,
    carrierName: "Expired",
    plmn: "00101",
    consent: makeConsentReceipt({
      operation: "download",
      targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId,
      smdpHost: CUTTLEFISH_TEST_SMDP_POLICY.fqdn,
      issuedAt: "2026-12-16T06:00:00.000Z",
      expiresAt: "2026-12-16T07:00:00.000Z",
    }),
    nowIso: NOW_ISO,
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.errorCode, "OWNER_CONSENT_EXPIRED");

  // Default egress-off blocks non-demo reviewed SM-DP+ download
  const egressBlocked = lpa.downloadProfile({
    activationCode: `LPA:1$${nonDemoPolicy.fqdn}$TOKEN-EGRESS-1234`,
    carrierName: "LiveBlocked",
    plmn: "44051",
    consent: makeConsentReceipt({
      operation: "download",
      targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId,
      smdpHost: nonDemoPolicy.fqdn,
    }),
    nowIso: NOW_ISO,
  });
  assert.equal(egressBlocked.ok, false);
  assert.equal(egressBlocked.errorCode, "EGRESS_DENIED_BY_DEFAULT");

  // Cannot delete ENABLED profile without disabling first (SGP.22 invariant)
  const dl = lpa.downloadProfile({
    activationCode: `LPA:1$${CUTTLEFISH_TEST_SMDP_POLICY.fqdn}$TOKEN-STATE-123456`,
    carrierName: "StateTest",
    plmn: "00101",
    consent: makeConsentReceipt({
      operation: "download",
      targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId,
      smdpHost: CUTTLEFISH_TEST_SMDP_POLICY.fqdn,
    }),
    nowIso: NOW_ISO,
  });
  assert.equal(dl.ok, true);
  const pid = dl.profile!.profileId;
  assert.equal(
    lpa.enableProfile({
      profileId: pid,
      portIndex: 0,
      consent: makeConsentReceipt({ operation: "enable", targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId }),
      nowIso: NOW_ISO,
    }).ok,
    true,
  );
  const delEnabled = lpa.deleteProfile({
    profileId: pid,
    consent: makeConsentReceipt({ operation: "delete", targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId }),
    nowIso: NOW_ISO,
  });
  assert.equal(delEnabled.ok, false);
  assert.equal(delEnabled.errorCode, "INVALID_STATE_TRANSITION");

  // Port index beyond mepPortCount fails closed with MEP_UNSUPPORTED
  const badPort = lpa.enableProfile({
    profileId: pid,
    portIndex: 2,
    consent: makeConsentReceipt({ operation: "enable", targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId }),
    nowIso: NOW_ISO,
  });
  assert.equal(badPort.ok, false);
  assert.equal(badPort.errorCode, "MEP_UNSUPPORTED");
});

test("CarrierConfig NTN overlay enforces ARA-M/ARF cert digest match and default egress-off", () => {
  assert.equal(
    validateCarrierConfigNtnDescriptor(CUTTLEFISH_TEST_NTN_CARRIER_CONFIG, CUTTLEFISH_TEST_CARRIER_PRIVILEGE_SHA256).ok,
    true,
  );
  // Wrong UICC cert fails closed
  const wrongCert = validateCarrierConfigNtnDescriptor(CUTTLEFISH_TEST_NTN_CARRIER_CONFIG, "f".repeat(64));
  assert.equal(wrongCert.ok, false);
  assert.equal(wrongCert.errorCode, "CARRIER_PRIVILEGE_MISMATCH");

  // Unverified reference descriptor (placeholder all-zero cert) cannot validate as active
  const unverifiedRef = validateCarrierConfigNtnDescriptor(
    AU_STARLINK_DIRECT_REFERENCE_CONFIG,
    AU_STARLINK_DIRECT_REFERENCE_CONFIG.carrierPrivilegeCertSha256,
  );
  assert.equal(unverifiedRef.ok, false);
  assert.equal(unverifiedRef.errorCode, "CARRIER_PRIVILEGE_MISMATCH");
  assert.equal(AU_STARLINK_DIRECT_REFERENCE_CONFIG.epistemicStatus, "unverified_pending_spacex_written_response");
  assert.equal(AU_STARLINK_DIRECT_REFERENCE_CONFIG.egressPermittedByDefault, false);
});

test("SatelliteManager / ISatellite AIDL blocks oversized datagrams, OFF-state sends, default live egress, and external registration", () => {
  const backend = new VirtualCuttlefishSatelliteBackend({ isLocalVirtualDemoBackend: true });
  const sat = new AwaiSatelliteController({
    hardware: GAD_CUTTLEFISH_CAPABILITY,
    backend,
    egressPermitted: false,
  });

  // Oversized datagram (>300B) blocked fail-closed
  const tooBig = sat.sendDatagram({
    datagramType: "SOS_MESSAGE",
    payload: new Uint8Array(REL17_NTN_MAX_DATAGRAM_BYTES + 1),
    isEmergency: true,
    demoMode: true,
    consent: makeConsentReceipt({ operation: "satellite-send-datagram", targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId }),
    nowIso: NOW_ISO,
  });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.errorCode, "DATAGRAM_PAYLOAD_TOO_LARGE");

  // Sending while modem is OFF blocked fail-closed
  const offSend = sat.sendDatagram({
    datagramType: "SMS_NTN",
    payload: new TextEncoder().encode("hello"),
    isEmergency: false,
    demoMode: true,
    consent: makeConsentReceipt({ operation: "satellite-send-datagram", targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId }),
    nowIso: NOW_ISO,
  });
  assert.equal(offSend.ok, false);
  assert.equal(offSend.errorCode, "INVALID_STATE_TRANSITION");

  // Live non-demo enable blocked by default egress-off
  const liveBlocked = sat.requestSatelliteEnabled({
    enable: true,
    enableDemoMode: false,
    consent: makeConsentReceipt({ operation: "satellite-enable", targetDeviceId: GAD_CUTTLEFISH_CAPABILITY.deviceId }),
    nowIso: NOW_ISO,
  });
  assert.equal(liveBlocked.ok, false);
  assert.equal(liveBlocked.errorCode, "EGRESS_DENIED_BY_DEFAULT");

  // External operator registration unconditionally blocked
  const reg = sat.requestExternalOperatorRegistration({ operatorName: "SpaceX", nowIso: NOW_ISO });
  assert.equal(reg.ok, false);
  assert.equal(reg.errorCode, "EXTERNAL_REGISTRATION_FORBIDDEN");
});

test("owner-gates-2 #8 Device Inventory Gate: blocks unconfirmed/virtual/moto-g05 and admits confirmed Comet Q Pixel 9/10", () => {
  const inventory = loadCommittedDeviceInventory(REPO_ROOT);
  const moto = inventory.find((d) => d.deviceId === "moto-g05-lamul")!;
  const cf = inventory.find((d) => d.deviceId === "gad-cuttlefish")!;
  assert.ok(moto && cf);

  // Mismatched serial fails closed
  const badSerial = evaluateDeviceInventoryGate({
    mode: "cuttlefish-virtual-harness",
    accessChannel: "lab-lan",
    inventory: cf,
    observed: { serialSha256: "0".repeat(64), abi: cf.abi, imageSha256: cf.imageSha256 },
    hardware: GAD_CUTTLEFISH_CAPABILITY,
  });
  assert.equal(badSerial.ok, false);
  assert.equal(badSerial.errorCode, "INVENTORY_UNCONFIRMED");

  // Non-Comet-Q / non-Lab-LAN channel fails closed
  const badChannel = evaluateDeviceInventoryGate({
    mode: "real-device-acceptance",
    accessChannel: "direct-unverified",
    inventory: moto,
    observed: { serialSha256: moto.serialSha256, abi: moto.abi, imageSha256: moto.imageSha256 },
    hardware: MOTO_G05_LAMUL_CAPABILITY,
  });
  assert.equal(badChannel.ok, false);
  assert.equal(badChannel.errorCode, "INVENTORY_UNCONFIRMED");

  // Synthetic future Comet Q inventoried Pixel 10 with confirmed serial/ABI/image hashes passes real-device gate
  const pixelHw: HardwareModemCapability = {
    deviceId: "pixel-10-comet-q",
    model: "Google Pixel 10",
    abi: "arm64-v8a",
    kind: "android",
    androidSdkLevel: 37,
    physicalSimSlots: 1,
    hasBuiltInEuicc: true,
    hasRemovableEuiccCard: false,
    supportsMep: true,
    mepPortCount: 2,
    supports5g: true,
    supportsRel17Ntn: true,
    claimRef: "AWAI-3898:real-euicc-ntn-target",
  };
  const pixelInv = {
    deviceId: "pixel-10-comet-q",
    kind: "android",
    model: "Google Pixel 10",
    abi: "arm64-v8a",
    serialSha256: "1".repeat(64),
    imageSha256: "2".repeat(64),
    route: "comet-q",
    reachable: true,
  };
  const pixelOk = evaluateDeviceInventoryGate({
    mode: "real-device-acceptance",
    accessChannel: "comet-q",
    inventory: pixelInv,
    observed: { serialSha256: "1".repeat(64), abi: "arm64-v8a", imageSha256: "2".repeat(64) },
    hardware: pixelHw,
    requireNtn: true,
  });
  assert.equal(pixelOk.ok, true);
  assert.equal(pixelOk.realDeviceAcceptanceEligible, true);
  assert.equal(pixelOk.grantsAuthority, false);
});

test("AOSP manifest, CarrierConfig XML, AIDL contract, and zero .sh/.mjs policy invariants hold", () => {
  const manifest = readFileSync(path.join(PKG_ROOT, "android/AndroidManifest.xml"), "utf8");
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /network\.awai\.permission\.ESIM_NTN_CONTROL/);
  assert.doesNotMatch(manifest, /uses-permission[^>]+android\.permission\.INTERNET/);

  const xml = readFileSync(path.join(PKG_ROOT, "android/res/xml/carrier_config_ntn_cuttlefish.xml"), "utf8");
  assert.match(xml, /mcc="001" mnc="01"/);
  assert.match(xml, /awai_egress_permitted_by_default_bool" value="false"/);
  assert.match(xml, new RegExp(CUTTLEFISH_TEST_CARRIER_PRIVILEGE_SHA256));

  const aidl = readFileSync(path.join(PKG_ROOT, "android/aidl/network/awai/esim/IAwaiEsimNtnBridge.aidl"), "utf8");
  assert.match(aidl, /interface IAwaiEsimNtnBridge/);
  assert.match(aidl, /isEuiccHardwareSupported/);
  assert.match(aidl, /sendSatelliteDatagramWithConsent/);

  const files = walkFiles(PKG_ROOT);
  const forbiddenScripts = files.filter((f) => /\.(?:sh|mjs)$/i.test(f));
  assert.deepEqual(forbiddenScripts, [], "Zero .sh/.mjs policy violated in packages/awai-esim-ntn");
});
