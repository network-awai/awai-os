// Host side only. The guest receives a single, scope-bound state port.
export const STORAGE_PROFILE = 'bengoshi-host-local-aes256gcm-raw-sha256-v1';

export type Binding = Readonly<{ appScope: string; profileId: string; storeId: string; rid: string; digest: string }>;
type Kind = 'snapshot' | 'journal' | 'index' | 'backup' | 'commit';
type Reference = Readonly<{ kind: Kind; id: string; cid: string }>;
type Commit = Readonly<{ generation: number; refs: Reference[] }>;
type Anchor = Readonly<{ generation: number; cid: string }>;

export interface TrustedStoreBackend {
  // The host implements these against a profile-specific partition. Anchor lookup
  // must throw when missing for a previously initialized partition.
  anchor(): Promise<Anchor | null>;
  read(cid: string): Promise<Uint8Array | null>;
  // Reserves permanently in host key custody, independent of store backups.
  reserveNonce(): Promise<{ keyId: string; nonce: Uint8Array }>;
  getKey(keyId: string): Promise<CryptoKey | null>;
  // Atomically publishes all bytes and updates the trusted anchor by CAS.
  commit(expected: Anchor | null, next: Anchor, blocks: ReadonlyMap<string, Uint8Array>): Promise<boolean>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const canonical = (array: readonly unknown[]) => encoder.encode(JSON.stringify(array));
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
function unhex(value: unknown): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{2})+$/.test(value)) throw new Error('unreadable-state');
  return Uint8Array.from(value.match(/../g)!, byte => Number.parseInt(byte, 16));
}

// CIDv1 raw (0x55), sha2-256 (0x12/0x20), lower-case base32 multibase.
async function contentId(bytes: Uint8Array<ArrayBuffer>) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let encoded = 'b';
  let remaining = 0;
  let buffer = 0;
  for (const byte of [1, 0x55, 0x12, 0x20, ...digest]) {
    buffer = (buffer << 8) | byte;
    remaining += 8;
    while (remaining >= 5) {
      remaining -= 5;
      encoded += alphabet[(buffer >>> remaining) & 31];
    }
  }
  return remaining ? encoded + alphabet[(buffer << (5 - remaining)) & 31] : encoded;
}

export function createEncryptedOntologyHost(backend: TrustedStoreBackend, scope: Binding) {
  const binding = Object.freeze({ ...scope });
  const schema = 'awai.shell.host.v1';
  const aad = (kind: Kind, id: string, generation: number, keyId: string) => canonical([
    STORAGE_PROFILE, binding.appScope, binding.profileId, binding.storeId, binding.rid, binding.digest,
    kind, id, generation, keyId,
  ]);

  async function keyFor(keyId: string) {
    const key = await backend.getKey(keyId);
    const algorithm = key?.algorithm as AesKeyAlgorithm | undefined;
    if (!key || key.extractable || algorithm?.name !== 'AES-GCM' || algorithm.length !== 256) {
      throw new Error('storage-key-unavailable');
    }
    return key;
  }

  async function seal(kind: Kind, id: string, generation: number, data: unknown) {
    const { keyId, nonce } = await backend.reserveNonce();
    if (!keyId || nonce.length !== 12) throw new Error('nonce-unavailable');
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: Uint8Array.from(nonce),
      additionalData: aad(kind, id, generation, keyId), tagLength: 128 }, await keyFor(keyId), canonical([data])));
    const bytes = canonical([STORAGE_PROFILE, keyId, hex(nonce), hex(ciphertext.subarray(0, -16)), hex(ciphertext.subarray(-16))]);
    return { ref: { kind, id, cid: await contentId(bytes) }, bytes };
  }

  async function open(ref: Reference, generation: number) {
    const value = await backend.read(ref.cid);
    if (!value) throw new Error('unreadable-state');
    const bytes = Uint8Array.from(value);
    if (await contentId(bytes) !== ref.cid) throw new Error('unreadable-state');
    const envelope = JSON.parse(decoder.decode(bytes));
    if (!Array.isArray(envelope) || envelope.length !== 5 || envelope[0] !== STORAGE_PROFILE ||
        hex(canonical(envelope)) !== hex(bytes) || typeof envelope[1] !== 'string') throw new Error('unreadable-state');
    const [, keyId, nonceHex, cipherHex, tagHex] = envelope;
    const nonce = unhex(nonceHex), ciphertext = unhex(cipherHex), tag = unhex(tagHex);
    if (nonce.length !== 12 || tag.length !== 16) throw new Error('unreadable-state');
    const authenticated = new Uint8Array(ciphertext.length + tag.length);
    authenticated.set(ciphertext);
    authenticated.set(tag, ciphertext.length);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce,
      additionalData: aad(ref.kind, ref.id, generation, keyId), tagLength: 128 }, await keyFor(keyId), authenticated);
    return JSON.parse(decoder.decode(plain))[0] as unknown;
  }

  async function readAt(anchor: Anchor | null) {
    if (anchor === null) return { revision: 0, data: null };
    if (!Number.isSafeInteger(anchor.generation) || anchor.generation < 1) throw new Error('unreadable-state');
    const generation = anchor.generation;
    const commit = await open({ kind: 'commit', id: 'head', cid: anchor.cid }, generation) as Commit;
    if (commit?.generation !== generation || !Array.isArray(commit.refs) || commit.refs.length !== 1 ||
        commit.refs[0]?.kind !== 'snapshot' || commit.refs[0].id !== 'state') throw new Error('unreadable-state');
    return { revision: generation, data: await open(commit.refs[0], generation) };
  }

  return Object.freeze({
    binding,
    info: () => ({ schema, capabilities: { atomicWrite: true }, storageProfile: STORAGE_PROFILE }),
    async read() { return readAt(await backend.anchor()); },
    async write({ expectedRevision, data }: { expectedRevision: number; data: unknown }) {
      const previous = await backend.anchor();
      const state = await readAt(previous);
      const conflict = () => Object.assign(new Error('state-conflict'), { code: 'state-conflict' });
      if (state.revision !== expectedRevision) throw conflict();
      const generation = state.revision + 1;
      if (!Number.isSafeInteger(generation)) throw new Error('generation-exhausted');
      const snapshot = await seal('snapshot', 'state', generation, data);
      const record = await seal('commit', 'head', generation, { generation, refs: [snapshot.ref] });
      const committed = await backend.commit(previous, { generation, cid: record.ref.cid }, new Map([
        [snapshot.ref.cid, snapshot.bytes], [record.ref.cid, record.bytes],
      ]));
      if (!committed) throw conflict();
      return { revision: generation };
    },
  });
}
