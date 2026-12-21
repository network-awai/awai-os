// Browser stand-in for the node:crypto subset oac-kit uses (createHash("sha256").update(s).digest("hex")).
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

export function createHash(algorithm: string) {
  if (algorithm !== "sha256") throw new Error(`unsupported-hash: ${algorithm}`);
  const h = sha256.create();
  const api = {
    update(data: string | Uint8Array) {
      h.update(typeof data === "string" ? utf8ToBytes(data) : data);
      return api;
    },
    digest(encoding: "hex") {
      if (encoding !== "hex") throw new Error("unsupported-digest-encoding");
      return bytesToHex(h.digest());
    },
  };
  return api;
}

export default { createHash };
