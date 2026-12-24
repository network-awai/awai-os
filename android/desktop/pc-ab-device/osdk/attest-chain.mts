/**
 * AWAI-4345: read an Android key attestation chain without a network, into the facts that attestationRefusals() judges.
 * The peer that asked runs this. Nothing here decides trust: the accepted roots and boot keys come from the policy.
 */
import { createHash, X509Certificate } from "node:crypto";
import type { Attestation } from "./awai-services.mts";

type Node = { tag: number; body: Uint8Array };
const KEY_DESCRIPTION = "2b06010401d679020111"; // 1.3.6.1.4.1.11129.2.1.17
const ROOT_OF_TRUST = 704;
const LEVELS = ["Software", "TrustedEnvironment", "StrongBox"];
const BOOT_STATES = ["Verified", "SelfSigned", "Unverified", "Failed"];
const MAX_CERTS = 10;
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** Strict DER: definite lengths, shortest form, nothing past the end. */
function nodes(b: Uint8Array): Node[] {
  const out: Node[] = [];
  let i = 0;
  const next = () => { if (i >= b.length) throw new Error("DER: cut short"); return b[i++]; };
  while (i < b.length) {
    const first = next();
    let tag = first & 0x1f;
    if (tag === 0x1f) {
      tag = 0;
      let c = next();
      if (c === 0x80) throw new Error("DER: padded tag");
      for (;; c = next()) { tag = tag * 128 + (c & 0x7f); if (tag > 0xffffff) throw new Error("DER: tag too large"); if (!(c & 0x80)) break; }
      if (tag < 0x1f) throw new Error("DER: long form for a short tag");
    }
    let len = next();
    if (len & 0x80) {
      const n = len & 0x7f;
      if (n < 1 || n > 3) throw new Error("DER: length");
      len = 0;
      for (let k = 0; k < n; k++) len = len * 256 + next();
      if (len < 0x80 || (n > 1 && len < 256 ** (n - 1))) throw new Error("DER: length is not the shortest form");
    }
    if (i + len > b.length) throw new Error("DER: cut short");
    // Context tags keep their class, so that [0] is not mistaken for a universal type.
    out.push({ tag: (first >> 6) * 0x1000000 + tag, body: b.subarray(i, i + len) });
    i += len;
  }
  return out;
}
const CONTEXT = 2 * 0x1000000;
const UNIVERSAL = { bool: 1, int: 2, octets: 4, oid: 6, enumerated: 10, seq: 16 };
function one(b: Uint8Array, tag: number): Uint8Array {
  const n = nodes(b);
  if (n.length !== 1 || n[0].tag !== tag) throw new Error("DER: one element of another type expected");
  return n[0].body;
}
function as(n: Node | undefined, tag: number): Uint8Array {
  if (!n || n.tag !== tag) throw new Error("DER: another type expected");
  return n.body;
}
function named(n: Node | undefined, names: string[]): string {
  const b = as(n, UNIVERSAL.enumerated);
  if (b.length !== 1 || !names[b[0]]) throw new Error("attestation: unknown value");
  return names[b[0]];
}

/** The key description extensions of one certificate: [] when it has none. */
function descriptions(der: Uint8Array): Uint8Array[] {
  const tbs = nodes(as(nodes(one(der, UNIVERSAL.seq))[0], UNIVERSAL.seq));
  const ext = tbs.find((n) => n.tag === CONTEXT + 3);
  if (!ext) return [];
  return nodes(one(ext.body, UNIVERSAL.seq)).map((e) => nodes(as(e, UNIVERSAL.seq)))
    .filter((e) => hex(as(e[0], UNIVERSAL.oid)) === KEY_DESCRIPTION)
    .map((e) => as(e.at(-1), UNIVERSAL.octets));
}

/**
 * chain: DER certificates, the attested key first and the root last. Throws when the chain cannot be read or says nothing
 * about the boot state. A chain that reads but does not hold together comes back with chainValid false.
 */
export function readAttestation(chain: Uint8Array[], at: Date): Attestation & { publicKeySha256: string } {
  if (chain.length < 2 || chain.length > MAX_CERTS) throw new Error("attestation: number of certificates");
  const certs = chain.map((c) => new X509Certificate(c));
  const root = certs.at(-1)!;
  const chainValid = certs.every((c, i) => {
    const issuer = certs[i + 1] ?? c;
    return Date.parse(c.validFrom) <= at.getTime() && at.getTime() <= Date.parse(c.validTo)
      && issuer.ca && c.checkIssued(issuer) && c.verify(issuer.publicKey);
  });
  const found = chain.map(descriptions);
  // An attested key can sign a certificate of its own. Its report would then stand below the genuine one.
  if (found[0].length !== 1 || found.slice(1).some((f) => f.length)) throw new Error("attestation: exactly one report, in the first certificate, expected");
  const d = nodes(one(found[0][0], UNIVERSAL.seq));
  const levels = [named(d[1], LEVELS), named(d[3], LEVELS)];
  // Only what the secure hardware enforces counts; the same field in the software list is Android's own word.
  const trust = nodes(as(d[7], UNIVERSAL.seq)).filter((n) => n.tag === CONTEXT + ROOT_OF_TRUST);
  if (trust.length !== 1) throw new Error("attestation: no hardware-enforced boot state");
  const [key, locked, state] = nodes(one(trust[0].body, UNIVERSAL.seq));
  const lockedByte = as(locked, UNIVERSAL.bool);
  return {
    chainValid,
    rootSha256: createHash("sha256").update(root.raw).digest("hex"),
    challenge: hex(as(d[4], UNIVERSAL.octets)),
    verifiedBootState: named(state, BOOT_STATES),
    deviceLocked: lockedByte.length === 1 && lockedByte[0] === 0xff,
    verifiedBootKeySha256: hex(as(key, UNIVERSAL.octets)),
    securityLevel: LEVELS[Math.min(...levels.map((l) => LEVELS.indexOf(l)))],
    publicKeySha256: createHash("sha256").update(certs[0].publicKey.export({ type: "spki", format: "der" })).digest("hex"),
  };
}
