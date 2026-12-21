// Content-addressed text store on the device (message bodies, signatures).
// The ontology holds only the CID (CIDv1, raw codec, sha2-256, base32); the bytes stay in app-private storage.
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import type { StorageLike } from "./localOntologyEngine.ts";

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
export const MAX_TEXT_BYTES = 256 * 1024;

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function cidOf(bytes: Uint8Array): string {
  const digest = sha256(bytes);
  return `b${base32(new Uint8Array([0x01, 0x55, 0x12, 0x20, ...digest]))}`;
}

export function sha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export class ContentStore {
  constructor(private readonly storage: StorageLike, private readonly prefix: string) {}

  putText(text: string): string {
    const bytes = utf8ToBytes(text);
    if (bytes.length > MAX_TEXT_BYTES) throw new Error("text-too-large");
    const cid = cidOf(bytes);
    this.storage.setItem(`${this.prefix}${cid}`, text);
    return cid;
  }

  getText(cid: string | undefined): string | undefined {
    if (!cid) return undefined;
    const text = this.storage.getItem(`${this.prefix}${cid}`);
    // Content addressing: refuse bytes that do not hash to the CID.
    if (text === null || cidOf(utf8ToBytes(text)) !== cid) return undefined;
    return text;
  }
}
