// AWAI-4598 Phase 1: fail-closed device-bridge contract tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STANDARD_APPS,
  classifyAppDataSource,
  descriptorFor,
  deviceBridgeManifest,
  guardDeviceBridgeRead,
  guardDeviceBridgeWrite,
  type DeviceBridgeBinding,
} from "../device-bridge.mts";

const NOW = "2026-12-21T07:00:00.000Z";
const verified = (appId: string): DeviceBridgeBinding => ({
  appId,
  authority: "network.awai.permission.DEVICE_BRIDGE",
  signerSha256: "a".repeat(64),
  receiptDigest: "b".repeat(64),
  verifiedAt: "2026-12-21T06:50:00.000Z",
  expiresAt: "2026-12-21T07:30:00.000Z",
  coverage: "full-journal",
});
const writeGuard = { mode: "VALIDATE_AND_EXECUTE" as const, consent: true, egress: "off" as const, callerVerified: true };

test("manifest covers exactly the standard 13 with no duplicates", () => {
  assert.equal(STANDARD_APPS.length, 13);
  assert.equal(new Set(STANDARD_APPS.map((a) => a.appId)).size, 13);
  assert.equal(new Set(STANDARD_APPS.map((a) => a.prefix)).size, 13);
  assert.equal(deviceBridgeManifest.apps.length, 13);
  assert.equal(deviceBridgeManifest.botItem, 1442);
  assert.match(deviceBridgeManifest.groundTruth, /0\/13/);
});

test("no binding never reports device-backed (1401b ground truth)", () => {
  for (const app of STANDARD_APPS) {
    const status = classifyAppDataSource(app.appId, undefined, NOW);
    assert.notEqual(status.dataSource, "device-backed", app.appId);
    assert.equal(status.binding, "absent", app.appId);
  }
  // File-backed apps are pilot-local, in-memory apps are unconfigured.
  assert.equal(classifyAppDataSource("network.awai.shashin", undefined, NOW).dataSource, "pilot-local");
  assert.equal(classifyAppDataSource("network.awai.memo", undefined, NOW).dataSource, "unconfigured");
  assert.equal(classifyAppDataSource("network.awai.kensaku", undefined, NOW).dataSource, "unconfigured");
  assert.equal(classifyAppDataSource("network.awai.unknown", undefined, NOW).dataSource, "unconfigured");
});

test("Yotei AgendaProvider stays partial-projection-only, never device-backed", () => {
  const yotei = descriptorFor("network.awai.yotei");
  assert.equal(yotei?.coverage, "partial-projection-only");
  assert.equal(yotei?.providerAuthority, "network.itonami.yotei.agenda");
  const partial: DeviceBridgeBinding = { ...verified("network.awai.yotei"), coverage: "partial-projection-only" };
  assert.notEqual(classifyAppDataSource("network.awai.yotei", partial, NOW).dataSource, "device-backed");
  assert.equal(classifyAppDataSource("network.awai.yotei", verified("network.awai.yotei"), NOW).dataSource, "device-backed");
});

test("verified fresh same-app binding classifies device-backed; tampering fails closed", () => {
  const good = verified("network.awai.memo");
  assert.equal(classifyAppDataSource("network.awai.memo", good, NOW).dataSource, "device-backed");
  const tampered: Array<[string, DeviceBridgeBinding]> = [
    ["app mismatch", { ...good, appId: "network.awai.shashin" }],
    ["bad signer digest", { ...good, signerSha256: "xyz" }],
    ["bad receipt digest", { ...good, receiptDigest: "XYZ" }],
    ["expired", { ...good, expiresAt: "2026-12-21T06:59:00.000Z" }],
    ["from future", { ...good, verifiedAt: "2026-12-21T07:01:00.000Z" }],
    ["empty authority", { ...good, authority: " " }],
    ["partial coverage", { ...good, coverage: "partial-projection-only" }],
    ["no coverage", { ...good, coverage: "none" }],
  ];
  for (const [name, binding] of tampered) {
    const status = classifyAppDataSource("network.awai.memo", binding, NOW);
    assert.notEqual(status.dataSource, "device-backed", name);
    assert.ok(status.reasons.length > 0, name);
  }
});

test("read guard rejects unverified callers and unbound apps", () => {
  const binding = verified("network.awai.memo");
  assert.equal(guardDeviceBridgeRead("network.awai.memo", binding, { mode: "VALIDATE_ONLY", consent: false, egress: "off", callerVerified: true }, NOW).ok, true);
  const unverified = guardDeviceBridgeRead("network.awai.memo", binding, { mode: "VALIDATE_ONLY", consent: false, egress: "off", callerVerified: false }, NOW);
  assert.equal(unverified.ok, false);
  assert.equal(unverified.ok ? "" : unverified.code, "caller-unverified");
  const unbound = guardDeviceBridgeRead("network.awai.memo", undefined, { mode: "VALIDATE_ONLY", consent: false, egress: "off", callerVerified: true }, NOW);
  assert.equal(unbound.ok, false);
  assert.equal(unbound.ok ? "" : unbound.code, "no-verified-device-binding");
});

test("write guard requires execute mode, consent, egress-off and a verified binding", () => {
  const binding = verified("network.awai.memo");
  assert.equal(guardDeviceBridgeWrite("network.awai.memo", binding, writeGuard, NOW).ok, true);
  const cases: Array<[string, ReturnType<typeof guardDeviceBridgeWrite>]> = [
    ["no consent", guardDeviceBridgeWrite("network.awai.memo", binding, { ...writeGuard, consent: false }, NOW)],
    ["egress on", guardDeviceBridgeWrite("network.awai.memo", binding, { ...writeGuard, egress: "on" }, NOW)],
    ["validate only", guardDeviceBridgeWrite("network.awai.memo", binding, { ...writeGuard, mode: "VALIDATE_ONLY" }, NOW)],
    ["unverified caller", guardDeviceBridgeWrite("network.awai.memo", binding, { ...writeGuard, callerVerified: false }, NOW)],
    ["no binding", guardDeviceBridgeWrite("network.awai.memo", undefined, writeGuard, NOW)],
  ];
  for (const [name, result] of cases) {
    assert.equal(result.ok, false, name);
    assert.notEqual(result.code, "allowed", name);
    assert.notEqual(result.status.dataSource === "device-backed" && result.ok, true, name);
  }
  assert.equal(cases[0][1].code, "consent-required");
  assert.equal(cases[1][1].code, "egress-must-be-off");
  assert.equal(cases[4][1].code, "no-verified-device-binding");
});

test("every standard app can reach device-backed only with its own verified binding", () => {
  for (const app of STANDARD_APPS) {
    assert.equal(classifyAppDataSource(app.appId, verified(app.appId), NOW).dataSource, "device-backed", app.appId);
    const other = STANDARD_APPS.find((a) => a.appId !== app.appId)!;
    assert.notEqual(classifyAppDataSource(app.appId, verified(other.appId), NOW).dataSource, "device-backed", app.appId);
  }
});
