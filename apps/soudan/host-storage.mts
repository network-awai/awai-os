// Host-only boundary. The browser bundles do not import this module.
import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import { sha256 } from "multiformats/hashes/sha2";
import { APP_SCOPE, ONTOLOGY_RID, resolveOntology, type OntologyBinding } from "./src/ontology-contract.ts";
import { SOUDAN_BINDING } from "./sdk/binding.ts";

type Identity = OntologyBinding & Readonly<{ profile: string; store: string }>;
type Version = Readonly<{ generation: number; profileVersion: number; keyEpoch: string; cid: string }>;
type RecordBytes = Record<string, Uint8Array>;
type RecordId = "snapshot" | "journal" | "index" | "backup";
type Commit = Version & Readonly<{ bytes: Uint8Array }>;
type Writer = {
  // The host validates this independently of the stored/movable ciphertext.
  head(): Promise<Version | null>;
  key(epoch: string): Promise<CryptoKey | null>;
  // Reserve durably before use. Restore never restores or rolls back this allocator.
  reserveNonce(epoch: string): Promise<Uint8Array>;
  get(cid: string): Promise<Uint8Array | null>;
  putImmutable(cid: string, bytes: Uint8Array): Promise<void>;
  // Must atomically update the authenticated generation anchor, or leave the old head intact.
  compareAndSwap(expected: Version | null, next: Version): Promise<boolean>;
};
type HostAuthority = {
  authorize(identity: Identity): boolean;
  exclusive<T>(identity: Identity, operation: (writer: Writer) => Promise<T>): Promise<T>;
  // Translates an owner-approved local restore reference into authenticated commit metadata.
  approvedRestore?(identity: Identity, reference: string): Promise<Version | null>;
};

const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true });
const recordIds: RecordId[] = ["snapshot", "journal", "index", "backup"];
const allowedIdentity = /^[a-zA-Z0-9._-]{1,128}$/;
const serialize = (value: unknown) => encode.encode(JSON.stringify(value));
const cidFor = async (bytes: Uint8Array) => CID.createV1(raw.code, await sha256.digest(bytes)).toString();
const aadFor = (identity: Identity, version: Omit<Version, "cid">, type: string) => serialize([
  "soudan.host-storage.v1", identity.scope, identity.profile, identity.store, identity.rid, identity.digest,
  version.profileVersion, version.generation, version.keyEpoch, type,
]);

function safeKey(key: CryptoKey | null): CryptoKey {
  if (!key || key.type !== "secret" || key.extractable || key.algorithm.name !== "AES-GCM" ||
      (key.algorithm as AesKeyAlgorithm).length !== 256 || !key.usages.includes("encrypt") || !key.usages.includes("decrypt")) {
    throw Error("soudan-storage-key-unavailable");
  }
  return key;
}

async function encrypt(writer: Writer, key: CryptoKey, epoch: string, aad: Uint8Array, plain: Uint8Array) {
  const nonce = await writer.reserveNonce(epoch);
  if (nonce.byteLength !== 12) throw Error("soudan-storage-invalid-nonce");
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, key, plain));
  const bytes = new Uint8Array(nonce.byteLength + cipher.byteLength);
  bytes.set(nonce);
  bytes.set(cipher, nonce.byteLength);
  return bytes;
}

async function decrypt(key: CryptoKey, aad: Uint8Array, bytes: Uint8Array) {
  if (bytes.byteLength < 28) throw Error("soudan-storage-envelope-damaged");
  return new Uint8Array(await crypto.subtle.decrypt({
    name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: aad,
  }, key, bytes.subarray(12)));
}

function validateVersion(version: Version | null) {
  if (version && (!Number.isSafeInteger(version.generation) || version.generation < 1 ||
      !Number.isSafeInteger(version.profileVersion) || version.profileVersion < 1 ||
      !allowedIdentity.test(version.keyEpoch) || CID.parse(version.cid).toString() !== version.cid)) {
    throw Error("soudan-storage-invalid-head");
  }
}

async function readBlock(writer: Writer, cid: string) {
  const bytes = await writer.get(cid);
  if (!bytes || await cidFor(bytes) !== cid) throw Error("soudan-storage-cid-mismatch");
  return bytes;
}

export function createSoudanHostStorage(identity: Identity, binding: OntologyBinding, authority: HostAuthority) {
  const scope = Object.freeze({ ...identity });
  resolveOntology([binding], scope, SOUDAN_BINDING.digest);
  if (scope.scope !== APP_SCOPE || scope.rid !== ONTOLOGY_RID || scope.store !== "soudan-state" ||
      !allowedIdentity.test(scope.profile)) throw Error("soudan-storage-scope-denied");
  function withWriter<T>(fn: (writer: Writer) => Promise<T>) {
    if (!authority.authorize(scope)) throw Error("soudan-storage-not-authorized");
    return authority.exclusive(scope, fn);
  }

  async function load(writer: Writer, head: Version | null): Promise<RecordBytes | null> {
    validateVersion(head);
    if (!head) return null;
    const key = safeKey(await writer.key(head.keyEpoch));
    const manifest = JSON.parse(decode.decode(await decrypt(key, aadFor(scope, head, "commit"), await readBlock(writer, head.cid))));
    if (!manifest || Object.keys(manifest).length !== recordIds.length ||
        recordIds.some(id => typeof manifest[id] !== "string")) throw Error("soudan-storage-invalid-manifest");
    const records: RecordBytes = {};
    for (const id of recordIds) {
      records[id] = await decrypt(key, aadFor(scope, head, id), await readBlock(writer, manifest[id]));
    }
    return records;
  }

  async function commit(writer: Writer, previous: Version | null, next: Omit<Version, "cid">, records: RecordBytes) {
    if (Object.keys(records).length !== recordIds.length ||
        recordIds.some(id => !(records[id] instanceof Uint8Array) || records[id].byteLength > 262144)) {
      throw Error("soudan-storage-invalid-record-set");
    }
    const key = safeKey(await writer.key(next.keyEpoch));
    const refs: Record<string, string> = {};
    for (const id of recordIds) {
      const bytes = await encrypt(writer, key, next.keyEpoch, aadFor(scope, next, id), records[id]);
      const cid = await cidFor(bytes);
      await writer.putImmutable(cid, bytes);
      refs[id] = cid;
    }
    const bytes = await encrypt(writer, key, next.keyEpoch, aadFor(scope, next, "commit"), serialize(refs));
    const candidate: Commit = { ...next, cid: await cidFor(bytes), bytes };
    const { bytes: envelope, ...version } = candidate;
    await writer.putImmutable(version.cid, envelope);
    await load(writer, version);
    if (!await writer.compareAndSwap(previous, version)) throw Error("soudan-storage-generation-conflict");
    return version;
  }

  return Object.freeze({
    read: () => withWriter(async writer => {
      const head = await writer.head();
      return { head, records: await load(writer, head) };
    }),
    write: (expected: Version | null, profileVersion: number, keyEpoch: string, records: RecordBytes) =>
      withWriter(async writer => {
        const head = await writer.head();
        await load(writer, head);
        if (head?.cid !== expected?.cid || head?.generation !== expected?.generation ||
            (head && (head.profileVersion !== profileVersion || head.keyEpoch !== keyEpoch)) ||
            !Number.isSafeInteger(profileVersion) || profileVersion < 1 || !allowedIdentity.test(keyEpoch)) {
          throw Error("soudan-storage-version-conflict");
        }
        return commit(writer, head, { generation: (head?.generation ?? 0) + 1, profileVersion, keyEpoch }, records);
      }),
    migrate: (profileVersion: number, keyEpoch: string, transform: (records: RecordBytes) => RecordBytes) =>
      withWriter(async writer => {
        const head = await writer.head();
        const previous = await load(writer, head);
        if (!head || !previous || !Number.isSafeInteger(profileVersion) || profileVersion <= head.profileVersion ||
            !allowedIdentity.test(keyEpoch)) throw Error("soudan-storage-migration-denied");
        return commit(writer, head, { generation: head.generation + 1, profileVersion, keyEpoch }, transform(previous));
      }),
    restore: (reference: string) => withWriter(async writer => {
      const head = await writer.head();
      await load(writer, head);
      const source = await authority.approvedRestore?.(scope, reference);
      if (!head || !source || source.generation >= head.generation ||
          source.profileVersion !== head.profileVersion) throw Error("soudan-storage-restore-denied");
      const records = await load(writer, source);
      if (!records) throw Error("soudan-storage-restore-denied");
      return commit(writer, head, {
        generation: head.generation + 1,
        profileVersion: head.profileVersion,
        keyEpoch: head.keyEpoch,
      }, records);
    }),
  });
}
