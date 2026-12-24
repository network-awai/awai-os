import assert from "node:assert/strict";
import { test } from "node:test";
import { attestationRefusals, check, endpointRefusals, load, objects, pairingRefusals, transports, type Attestation, type Pairing } from "./awai-services.mts";

const { doc, decisions } = load();
const node = (id: string) => doc.nodes.find((n) => n.nodeId === id)!;
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

test("the module table is complete: seven modules, data that leaves the device is off by default and consented", () => {
  assert.deepEqual(check(doc), []);
  assert.deepEqual(doc.modules.map((m) => m.moduleId), ["awai-nearby", "awai-setup", "awai-push", "awai-identity", "awai-attest", "awai-location", "awai-backup"]);
  const bad = clone(doc); bad.modules[2].consent = "none-leaves-device"; bad.modules[3].defaultState = "local-only"; bad.modules[6].recipient = "Google LLC";
  assert.equal(check(bad).length, 3);
});

test("transport choice follows decide.mts and drops what a unit cannot do", () => {
  const t = transports(node("6600h"), node("moto-g05-lamul"), decisions);
  const usable = t.filter((x) => x.role === "data" && x.state === "available").map((x) => x.transport);
  assert.deepEqual(usable, ["prox-mdns-lan"]);
  assert.deepEqual(t.find((x) => x.transport === "prox-ble"), { transport: "prox-ble", role: "data", state: "unavailable", missing: ["6600h.ble"] });
  assert(!t.some((x) => x.transport === "prox-nearby-gms"), "an infeasible option is never offered");
});

test("a capability nobody measured is not available", () => {
  const t = transports(node("7735hs-mq"), node("moto-g05-lamul"), decisions);
  assert.equal(t.find((x) => x.transport === "prox-ble")!.state, "unmeasured");
  assert.deepEqual(t.filter((x) => x.role === "data" && x.state === "available").map((x) => x.transport), ["prox-mdns-lan"]);
});

const now = 1_000_000;
const good: Pairing = { transport: "prox-mdns-lan", nonce: "ab".repeat(16), openedAt: now - 5_000, expiresAt: now + 60_000, approvedByA: true, approvedByB: true, codeA: "123456", codeB: "123456", signatureAValid: true, signatureBValid: true };
const usable = transports(node("6600h"), node("moto-g05-lamul"), decisions);
const refuse = (p: Partial<Pairing>, used = new Set<string>()) => pairingRefusals({ ...good, ...p }, now, used, usable);

test("pairing needs both approvals, the same code, a fresh nonce and both signatures", () => {
  assert.deepEqual(refuse({}), []);
  assert.deepEqual(refuse({}, new Set([good.nonce])), ["nonce-replayed"]);
  assert.deepEqual(refuse({ expiresAt: now }), ["expired"]);
  assert.deepEqual(refuse({ openedAt: now + 1 }), ["expired"]);
  assert.deepEqual(refuse({ expiresAt: now + 600_000 }), ["window-too-long"]);
  assert.deepEqual(refuse({ expiresAt: Number.NaN }), ["expired", "window-too-long"]);
  assert.deepEqual(refuse({ approvedByB: false }), ["not-approved-on-both"]);
  assert.deepEqual(refuse({ codeB: "123457" }), ["code-mismatch"]);
  assert.deepEqual(refuse({ codeA: "", codeB: "" }), ["code-mismatch"]);
  assert.deepEqual(refuse({ signatureBValid: false }), ["signature-invalid"]);
  assert.deepEqual(refuse({ nonce: "ab" }), ["nonce-too-short"]);
  // Sound carries a nonce only: a recording of it can never be the path the pairing travels on.
  assert.deepEqual(refuse({ transport: "prox-ultrasound" }), ["transport-not-available"]);
  assert.deepEqual(refuse({ transport: "prox-ble" }), ["transport-not-available"]);
});

test("attestation is checked by the peer: a copied, unlocked, foreign or software report is refused", () => {
  const policy = { rootSha256s: ["r"], bootKeySha256s: ["k"], challenge: "c1" };
  const ok: Attestation = { chainValid: true, rootSha256: "r", challenge: "c1", verifiedBootState: "Verified", deviceLocked: true, verifiedBootKeySha256: "k", securityLevel: "TrustedEnvironment" };
  const r = (a: Partial<Attestation>, p = policy) => attestationRefusals({ ...ok, ...a }, p);
  assert.deepEqual(r({}), []);
  assert.deepEqual(r({ challenge: "c0" }), ["challenge-mismatch"]);
  assert.deepEqual(r({ challenge: "" }, { ...policy, challenge: "" }), ["challenge-mismatch"]);
  assert.deepEqual(r({ rootSha256: "x" }), ["unknown-root"]);
  assert.deepEqual(r({ verifiedBootState: "SelfSigned", deviceLocked: false }), ["boot-not-verified", "bootloader-unlocked"]);
  assert.deepEqual(r({ verifiedBootKeySha256: "x" }), ["not-an-awai-image"]);
  assert.deepEqual(r({ securityLevel: "Software" }), ["software-key"]);
});

test("push: no relay chosen means no connection, and a rogue relay is refused", () => {
  const relay = "https://push.example";
  const ok = { origin: relay, chosenByUser: true, declared: [relay], consented: true };
  assert.deepEqual(endpointRefusals(ok), []);
  assert.deepEqual(endpointRefusals({ ...ok, origin: null }), ["no-endpoint-chosen"]);
  assert.deepEqual(endpointRefusals({ ...ok, origin: "https://evil.example" }), ["not-declared"]);
  assert.deepEqual(endpointRefusals({ ...ok, origin: "http://push.example", declared: ["http://push.example"] }), ["not-an-https-origin"]);
  assert.deepEqual(endpointRefusals({ ...ok, chosenByUser: false, consented: false }), ["not-chosen-by-user", "no-consent"]);
});

test("OSDK rows match the ontology and leave an unmeasured capability out", () => {
  const rows = objects(doc);
  assert.equal(rows.ServiceModule.length, 7);
  assert(!("ble" in rows.MeshNode.find((n) => n.nodeId === "7735hs-mq")!));
});
