import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readAttestation } from "./attest-chain.mts";
import { attestationRefusals } from "./awai-services.mts";

const NOW = new Date("2026-12-25T00:00:00Z");
const fixture = JSON.parse(readFileSync(new URL("./attest-chain.fixture.json", import.meta.url), "utf8")) as { challengeText: string; chain: string[] };
const real = fixture.chain.map((c) => new Uint8Array(Buffer.from(c, "base64")));

// A small DER writer, so that forged chains can be made here with throwaway keys.
const tlv = (tag: number[], ...parts: Uint8Array[]) => {
  const b = Buffer.concat(parts), l = b.length;
  return Buffer.concat([Buffer.from([...tag, ...(l < 128 ? [l] : l < 256 ? [0x81, l] : [0x82, l >> 8, l & 255])]), b]);
};
const seq = (...p: Uint8Array[]) => tlv([0x30], ...p);
const oid = (h: string) => tlv([0x06], Buffer.from(h, "hex"));
const int = (n: number) => tlv([0x02], Buffer.from([n]));
const en = (n: number) => tlv([0x0a], Buffer.from([n]));
const oct = (b: Uint8Array) => tlv([0x04], b);
const TRUE = tlv([0x01], Buffer.from([0xff])), FALSE = tlv([0x01], Buffer.from([0]));
const name = (s: string) => seq(tlv([0x31], seq(oid("550403"), tlv([0x0c], Buffer.from(s)))));
const time = (s: string) => tlv([0x18], Buffer.from(s));
const ecdsa = seq(oid("2a8648ce3d040302"));
const keys = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
type Pair = { publicKey: KeyObject; privateKey: KeyObject };

const BOOT_KEY = Buffer.alloc(32, 7);
const trust = (o: { locked?: Uint8Array; state?: number } = {}) => tlv([0xbf, 0x85, 0x40], seq(oct(BOOT_KEY), o.locked ?? TRUE, en(o.state ?? 0), oct(Buffer.alloc(32, 9))));
function report(o: { level?: number; keymint?: number; challenge?: string; software?: Uint8Array[]; hardware?: Uint8Array[] } = {}) {
  return seq(int(100), en(o.level ?? 1), int(100), en(o.keymint ?? 1), oct(Buffer.from(o.challenge ?? "asked")), oct(Buffer.alloc(0)), seq(...(o.software ?? [])), seq(...(o.hardware ?? [trust()])));
}
function cert(o: { subject: string; issuer: string; key: Pair; by: Pair; ca?: boolean; report?: Uint8Array; until?: string }) {
  const ext = [
    ...(o.ca ? [seq(oid("551d13"), TRUE, oct(seq(TRUE)))] : []),
    ...(o.report ? [seq(oid("2b06010401d679020111"), oct(o.report))] : []),
  ];
  const tbs = seq(tlv([0xa0], int(2)), int(1), ecdsa, name(o.issuer), seq(time("20260101000000Z"), time(o.until ?? "20400101000000Z")), name(o.subject),
    o.key.publicKey.export({ type: "spki", format: "der" }), ...(ext.length ? [tlv([0xa3], seq(...ext))] : []));
  return new Uint8Array(seq(tbs, ecdsa, tlv([0x03], Buffer.from([0]), sign("sha256", tbs, o.by.privateKey))));
}
const root = keys(), middle = keys(), leaf = keys();
const rootCert = cert({ subject: "root", issuer: "root", key: root, by: root, ca: true });
const middleCert = cert({ subject: "middle", issuer: "root", key: middle, by: root, ca: true });
const chain = (r = report(), until?: string) => [cert({ subject: "leaf", issuer: "middle", key: leaf, by: middle, report: r, until }), middleCert, rootCert];
const policy = { rootSha256s: [readAttestation(chain(), NOW).rootSha256], bootKeySha256s: [BOOT_KEY.toString("hex")], challenge: Buffer.from("asked").toString("hex") };
const refusals = (c: Uint8Array[], at = NOW) => attestationRefusals(readAttestation(c, at), policy);

test("a locked device with the expected image is accepted without a network", () => assert.deepEqual(refusals(chain()), []));

test("the chain of a real virtual device reads, and is refused", () => {
  const a = readAttestation(real, NOW);
  assert.equal(a.chainValid, true);
  assert.equal(Buffer.from(a.challenge, "hex").toString(), fixture.challengeText);
  // It calls itself a trusted environment. Only the root and the boot state give it away.
  assert.equal(a.securityLevel, "TrustedEnvironment");
  assert.deepEqual(attestationRefusals(a, { ...policy, challenge: a.challenge }), ["unknown-root", "boot-not-verified", "bootloader-unlocked", "not-an-awai-image"]);
});

test("what the report says is what gets judged", () => {
  assert.deepEqual(refusals(chain(report({ challenge: "older" }))), ["challenge-mismatch"]);
  assert.deepEqual(refusals(chain(report({ hardware: [trust({ locked: FALSE, state: 2 })] }))), ["boot-not-verified", "bootloader-unlocked"]);
  assert.deepEqual(refusals(chain(report({ hardware: [trust({ state: 1 })] }))), ["boot-not-verified"]);
  assert.deepEqual(refusals(chain(report({ keymint: 0 }))), ["software-key"]);
  assert.deepEqual(refusals(chain(report({ level: 0 }))), ["software-key"]);
});

test("a chain that does not hold together is refused", () => {
  const stranger = keys();
  assert.deepEqual(refusals([cert({ subject: "leaf", issuer: "middle", key: leaf, by: stranger, report: report() }), middleCert, rootCert]), ["unknown-root"], "signed by another key");
  assert.deepEqual(refusals(chain(report(), "20260601000000Z")), ["unknown-root"], "expired");
  const notCa = cert({ subject: "middle", issuer: "root", key: middle, by: root });
  assert.deepEqual(refusals([chain()[0], notCa, rootCert]), ["unknown-root"], "issuer is not a CA");
  assert.deepEqual(refusals([chain()[0], rootCert]), ["unknown-root"], "a certificate is missing");
});

test("a report signed by an attested key does not hide the genuine one", () => {
  const genuine = cert({ subject: "leaf", issuer: "middle", key: leaf, by: middle, ca: true, report: report({ hardware: [trust({ locked: FALSE, state: 2 })] }) });
  const forged = cert({ subject: "fake", issuer: "leaf", key: keys(), by: leaf, report: report() });
  assert.throws(() => readAttestation([forged, genuine, middleCert, rootCert], NOW), /exactly one report/);
});

test("a boot state that only Android's software claims is not one", () => {
  assert.throws(() => readAttestation(chain(report({ software: [trust()], hardware: [] })), NOW), /no hardware-enforced boot state/);
});

test("no report, a cut report and too many certificates are errors", () => {
  assert.throws(() => readAttestation([middleCert, rootCert], NOW), /exactly one report/);
  assert.throws(() => readAttestation(chain(report().subarray(0, 40)), NOW), /DER/);
  assert.throws(() => readAttestation(Array(11).fill(rootCert), NOW), /number of certificates/);
  assert.throws(() => readAttestation([rootCert], NOW), /number of certificates/);
});
