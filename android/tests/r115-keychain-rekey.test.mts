// r115: the first catalog under key list sequence 3, whose root, catalog and pointer keys live in the 21mbp
// host keychain (codex:awai-pkg-wamei, owner decision 2026-12-17). Fails closed:
// - the sequence-3 list verifies under the new root and is refused under the sequence-2 root;
// - the r115 catalog authenticates under the sequence-3 list, and a catalog signed by the sequence-2 catalog
//   key (r114) is refused by it;
// - r115 carries r114 forward except Yotei, and adds the new IDs with their handover builds, byte for byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyKeyList, authentic} from '../client/key-list.js';

const root = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const R115 = path.join(root, 'store/distribution/dev-20261217-r115');
const R114 = path.join(root, 'store/distribution/dev-20261123-r114');
const NEW_ROOT = '90e7742dee3d656ce4dbbd479089d5e2332c08894c65c8707e586dcf03803e29';
const NEW_CATALOG = 'ff4460bb038c5c2fd126454e390dd791264593e46ac5eaab792762ef41d5b5e6';
const NEW_POINTER = '14c0686c58dc284882057545ce4fa881b126f072d6ab806b0f6fcf32c035dbc8';
const DEV_SIGNER = '2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29';
const now = Math.floor(Date.now() / 1000);

const sha256 = (b: Uint8Array | Buffer | string) => createHash('sha256').update(b).digest('hex');
const bytes = (p: string) => new Uint8Array(readFileSync(p));
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const enc = (s: string) => new TextEncoder().encode(s);
const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

async function list(dir: string, rootFile: string, floor = 0) {
  const env = json(path.join(dir, 'keys-envelope.json'));
  return verifyKeyList(enc(env.raw), b64(env.signature), bytes(rootFile), now, floor);
}

const seq2Dir = path.join(root, 'store/keys/retired');
const seq2 = () => {
  const env = json(path.join(seq2Dir, 'keys-envelope-seq2.json'));
  return verifyKeyList(enc(env.raw), b64(env.signature), bytes(path.join(seq2Dir, 'store-root-seq2.der')), now, 0);
};

test('the sequence-3 list verifies under the keychain root and lists the keychain role keys', async () => {
  assert.equal(sha256(bytes(path.join(R115, 'store-root.der'))), NEW_ROOT);
  const l = await list(R115, path.join(R115, 'store-root.der'), 3);
  assert.equal(l.sequence, 3);
  assert.equal(l.keys.catalog.length, 1);
  assert.equal(l.keys.pointer.length, 1);
  const lines = json(path.join(R115, 'keys-envelope.json')).raw.trimEnd().split('\n').slice(4);
  const ids = (role: string) => lines.filter((x: string) => x.startsWith(`key ${role} `)).map((x: string) => sha256(b64(x.split(' ')[2])));
  assert.deepEqual(ids('catalog'), [NEW_CATALOG]);
  assert.deepEqual(ids('pointer'), [NEW_POINTER]);
});

test('the sequence-3 list is refused under the sequence-2 root', async () => {
  const env = json(path.join(R115, 'keys-envelope.json'));
  const oldRoot = bytes(path.join(seq2Dir, 'store-root-seq2.der'));
  assert.equal(sha256(oldRoot), '8707b4bbca6d14338f6ef29e816a2141594b7f9a9e70f338258b00682bec0e5b');
  await assert.rejects(() => verifyKeyList(enc(env.raw), b64(env.signature), oldRoot, now, 0), /keys-signature/);
});

test('r115 authenticates under sequence 3; a catalog signed with the sequence-2 key is refused', async () => {
  const l = await list(R115, path.join(R115, 'store-root.der'));
  const cat = json(path.join(R115, 'catalog-envelope.json'));
  assert.equal(cat.raw, readFileSync(path.join(R115, 'catalog-rev115-raw.json'), 'utf8'));
  assert.equal(await authentic(l, 'catalog', enc(cat.raw), b64(cat.signature)), true);
  // The old catalog key signed r114; the new list does not list it.
  const old = json(path.join(R114, 'catalog-envelope.json'));
  assert.equal(await authentic(await seq2(), 'catalog', enc(old.raw), b64(old.signature)), true);
  assert.equal(await authentic(l, 'catalog', enc(old.raw), b64(old.signature)), false);
  // And the r115 catalog is not authentic under the sequence-2 list.
  assert.equal(await authentic(await seq2(), 'catalog', enc(cat.raw), b64(cat.signature)), false);
});

test('r115 carries r114 forward and adds the new IDs with their handover builds', () => {
  const r114 = json(path.join(R114, 'catalog-rev114-raw.json'));
  const r115 = json(path.join(R115, 'catalog-rev115-raw.json'));
  assert.equal(r115.revision, 115);
  assert.ok(r115.expiresAt > now);
  const byId = (c: any) => new Map(c.apps.map((a: any) => [a.id, a]));
  const a114 = byId(r114), a115 = byId(r115);
  for (const [id, entry] of a114) if (id !== 'network.itonami.yotei') assert.deepEqual(a115.get(id), entry, id);
  const files: Record<string, [string, number]> = {
    'network.awai.yotei': ['awai-yotei.apk', 3000],
    'network.itonami.yotei': ['yotei.apk', 3000],
    'network.awai.hozon': ['awai-hozon.apk', 2000],
    'network.awai.drive': ['awai-drive.apk', 2000],
  };
  assert.equal(r115.apps.length, a114.size + 3);
  for (const [id, [file, versionCode]] of Object.entries(files)) {
    const entry: any = a115.get(id);
    assert.ok(entry, id);
    assert.equal(entry.versionCode, versionCode);
    const apk = entry.artifacts.find((a: any) => a.kind === 'apk');
    assert.equal(apk.asset, `packages/${file}`);
    const b = readFileSync(path.join(R115, file));
    assert.equal(apk.bytes, b.length, `${id} bytes`);
    assert.equal(apk.sha256, sha256(b), `${id} sha256`);
    assert.equal(apk.signerSha256, DEV_SIGNER);
  }
});

test('store/latest publishes the sequence-3 list and pointer sequence 6, which pins r115 at its merge commit', async () => {
  assert.equal(readFileSync(path.join(root, 'store/keys/store-root.der')).equals(readFileSync(path.join(R115, 'store-root.der'))), true);
  assert.deepEqual(json(path.join(root, 'store/latest/keys-envelope.json')), json(path.join(R115, 'keys-envelope.json')));
  const l = await list(path.join(root, 'store/latest'), path.join(root, 'store/keys/store-root.der'), 3);
  const ptr = json(path.join(root, 'store/latest/pointer-envelope.json'));
  assert.equal(await authentic(l, 'pointer', enc(ptr.raw), b64(ptr.signature)), true);
  // The sequence-5 pointer, signed by the sequence-2 pointer key, is refused by the new list.
  const old = json(path.join(seq2Dir, 'pointer-envelope-seq5.json'));
  assert.equal(await authentic(l, 'pointer', enc(old.raw), b64(old.signature)), false);
  const v = JSON.parse(ptr.raw);
  assert.equal(v.schema, 'itonami.store.latest.v1');
  assert.equal(v.sequence, 6);
  assert.ok(v.expiresAt > now && v.expiresAt - v.issuedAt <= 31 * 86400);
  assert.deepEqual(v.pins, json(path.join(root, 'android/online-pins.dev.json')));
  assert.match(v.pins.revision, /^[0-9a-f]{40}$/);
  const catalog = readFileSync(path.join(R115, 'catalog-envelope.json'));
  assert.equal(v.pins.catalog.sha256, sha256(catalog));
  assert.equal(v.pins.catalog.maxBytes, catalog.length);
  const listed = new Map(json(path.join(R115, 'catalog-rev115-raw.json')).apps.map((a: any) => [a.id, a]));
  assert.equal(Object.keys(v.pins.apks).length, listed.size);
  for (const [id, pin] of Object.entries<any>({catalog: v.pins.catalog, ...v.pins.apks})) {
    const m = new URL(pin.url).pathname.match(/^\/network-awai\/awai-os\/([0-9a-f]{40})\/(store\/distribution\/[^?#]+)$/);
    assert.ok(m, `${id} url`);
    assert.equal(m[1], v.pins.revision, `${id} revision`);
    const b = readFileSync(path.join(root, m[2]));
    assert.equal(sha256(b), pin.sha256, `${id} sha256`);
    assert.equal(b.length, pin.maxBytes, `${id} bytes`);
    if (id !== 'catalog') assert.equal((listed.get(id) as any).artifacts.find((a: any) => a.kind === 'apk').sha256, pin.sha256, `${id} listed`);
  }
});
