// AWAI-3776: the key-list procedure of store/keys/OPERATIONS.md, run with keys made here and thrown away, against the
// verifier the Store page uses. LatestPointer.java and KeyList.java have the same rules (android/tests/key-list.sh).
//   node --test store/latest/key-operations.test.mts
import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyKeyList, authentic, CATALOG, POINTER} from '../../android/client/key-list.js';
import {DAY, expiry} from './expiry.mts';

const RSA = {name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'};
const pair = async () => {
  const k = await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
  return {secret: k.privateKey, spki: new Uint8Array(await crypto.subtle.exportKey('spki', k.publicKey))};
};
type Pair = Awaited<ReturnType<typeof pair>>;
const sign = async (key: Pair, data: Uint8Array) => new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.secret, data as BufferSource));
const T0 = 1_800_000_000;
const list = (sequence: number, issued: number, catalog: Pair[], pointer: Pair[]) => new TextEncoder().encode(
  `itonami.store.keys.v1\nsequence ${sequence}\nissued ${issued}\nexpires ${issued + 180 * DAY}\n`
  + [['catalog', catalog], ['pointer', pointer]].flatMap(([role, keys]) => (keys as Pair[])
    .map(k => Buffer.from(k.spki).toString('base64')).sort().map(k => `key ${role} ${k}\n`)).join(''));

test('issue, replace with an overlap, withdraw, and no way back', async () => {
  const [root, otherRoot, oldKey, newKey, pointer] = await Promise.all([pair(), pair(), pair(), pair(), pair()]);
  const accept = async (raw: Uint8Array, by: Pair, now: number, floor: number) => verifyKeyList(raw, await sign(by, raw), root.spki, now, floor);
  const catalog = new TextEncoder().encode('{"schema":"itonami.store.bundled.v1"}');
  const byOld = await sign(oldKey, catalog), byNew = await sign(newKey, catalog);

  // Issue.
  const first = list(1, T0, [oldKey], [pointer]);
  const l1 = await accept(first, root, T0 + 60, 0);
  assert.equal(await authentic(l1, CATALOG, catalog, byOld), true);
  assert.equal(await authentic(l1, CATALOG, catalog, byNew), false);
  assert.equal(await authentic(l1, POINTER, catalog, byOld), false, 'a catalogue key does not sign pointers');
  // Replace: both keys are listed for a while.
  const l2 = await accept(list(2, T0 + DAY, [oldKey, newKey], [pointer]), root, T0 + DAY, 1);
  assert.equal(await authentic(l2, CATALOG, catalog, byOld), true);
  assert.equal(await authentic(l2, CATALOG, catalog, byNew), true);
  // Withdraw: the old key is simply no longer listed.
  const l3 = await accept(list(3, T0 + 2 * DAY, [newKey], [pointer]), root, T0 + 2 * DAY, 2);
  assert.equal(await authentic(l3, CATALOG, catalog, byOld), false);
  assert.equal(await authentic(l3, CATALOG, catalog, byNew), true);
  // An old list does not bring the withdrawn key back, another root cannot sign, and a list ends.
  await assert.rejects(accept(first, root, T0 + 2 * DAY, 3), /keys-rollback/);
  await assert.rejects(accept(list(4, T0 + 2 * DAY, [oldKey], [pointer]), otherRoot, T0 + 2 * DAY, 3), /keys-signature/);
  await assert.rejects(accept(first, root, T0 + 180 * DAY, 0), /keys-expired/);
});

test('the expiry check says so in time', () => {
  const keys = (days: number) => `itonami.store.keys.v1\nsequence 3\nissued ${T0}\nexpires ${T0 + days * DAY}\nkey`;
  const pointer = (days: number) => JSON.stringify({schema: 'itonami.store.latest.v1', sequence: 6, expiresAt: T0 + days * DAY});
  const states = (k: number, p: number) => expiry(keys(k), pointer(p), T0).map(r => r.state).join();
  assert.equal(states(180, 30), 'ok,ok');
  assert.equal(states(45, 10), 'ok,ok');
  assert.equal(states(44, 9), 'due,due');
  assert.equal(states(0, 0), 'expired,expired');
  assert.throws(() => expiry('{}', pointer(1), T0), /store-latest-format/);
});
