// Awai Home's account state across the committed session store (AWAI-4094).
// Run: node --test android/tests/identity-session.test.mts
// Needs the dependencies of otehon/shell. The consent runtime and the QR drawing are replaced.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { TestContext } from 'node:test';

const stub = (source: string) => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/android/client/identity-entry.js')) {
      if (specifier === './runtime.js') return stub(`
        export const createClientConsentHost = () => ({});
        export const createClientOperationBroker = () => ({ invoke: (...args) => globalThis.testBrokerInvoke(...args) });`);
      if (specifier === 'qrcode-generator') return stub(`
        export default () => ({ addData() {}, make() {}, createSvgTag: () => '<svg/>' });`);
    }
    return next(specifier, context);
  },
});

const root = new URL('../../', import.meta.url);
const { createIdentity } = await import(new URL('android/client/identity-entry.js', root).href);
const device = await import(new URL('otehon/shell/src/identity/device.js', root).href);
const link = await import(new URL('otehon/shell/src/identity/link.js', root).href);
const { randomWallet, walletResponse } = await import(new URL('otehon/shell/test/signers.js', root).href);

const SESSION_KEY = 'otehon.account.v1';
type Faults = { open?: boolean; readSession?: boolean; writeSession?: boolean };

// One IndexedDB store. A write becomes visible only when its transaction completes.
function browser(t: TestContext) {
  const records = new Map<string, unknown>();
  const local = new Map<string, string>();
  const faults: Faults = {};
  const indexedDB = {
    open() {
      const opening: any = {};
      queueMicrotask(() => {
        if (faults.open) {
          opening.error = new Error('open-refused');
          opening.onerror?.();
          return;
        }
        opening.result = {
          close() {},
          transaction() {
            const transaction: any = { error: null };
            const run = (key: string, kind: string, value?: unknown) => {
              const request: any = {};
              setImmediate(() => {
                const fail = key === SESSION_KEY && (kind === 'get' ? faults.readSession : faults.writeSession);
                if (fail) {
                  transaction.error = new Error('transaction-aborted');
                  transaction.onabort?.();
                  return;
                }
                request.result = kind === 'get' ? records.get(key) : undefined;
                request.onsuccess?.();
                setImmediate(() => {
                  for (const [name, entry] of pending) records.set(name, entry);
                  transaction.oncomplete?.();
                });
              });
              if (kind !== 'get') pending.push([key, value]);
              return request;
            };
            const pending: [string, unknown][] = [];
            transaction.objectStore = () => ({
              get: (key: string) => run(key, 'get'),
              put: (value: unknown, key: string) => run(key, 'put', value),
              // Only the device key is added, inside the transaction that read it.
              add: (value: unknown, key: string) => { pending.push([key, value]); },
            });
            return transaction;
          },
        };
        opening.onsuccess?.();
      });
      return opening;
    },
  };
  const localStorage = {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => { local.set(key, value); },
    removeItem: (key: string) => { local.delete(key); },
  };
  for (const [name, value] of Object.entries({ indexedDB, localStorage, testBrokerInvoke: async () => { throw new Error('denied'); } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete (globalThis as any)[name];
    });
  }
  return { records, local, faults };
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 2000; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail('timed out: ' + what);
}

async function started() {
  const identity = createIdentity(() => {});
  await until(() => identity.state.status !== 'loading', 'identity start');
  return identity;
}

async function approved(now = Date.now(), options = {}) {
  const did = await device.deviceDid();
  const { request } = await link.createLinkRequest(did, now);
  const wallet = randomWallet();
  return { request, response: walletResponse(wallet, request, now, options), accountDid: `did:pkh:eip155:1:${wallet.address}` };
}

test('no session: not linked', async (t) => {
  browser(t);
  const identity = await started();
  assert.equal(identity.state.status, 'ready');
  assert.equal(identity.account, null);
});

test('saved session: linked after a restart', async (t) => {
  const { records, local } = browser(t);
  const { request, response, accountDid } = await approved();
  await device.saveSession(request, response);
  assert.ok(records.get(SESSION_KEY));
  assert.equal(local.has(SESSION_KEY), false);
  const identity = await started();
  assert.equal(identity.state.status, 'linked');
  assert.equal(identity.account.accountDid, accountDid);
});

test('update from the localStorage release: the user stays signed in', async (t) => {
  const { records, local } = browser(t);
  const { request, response, accountDid } = await approved();
  local.set(SESSION_KEY, JSON.stringify({ request, response }));
  for (const start of ['first', 'second']) {
    const identity = await started();
    assert.equal(identity.state.status, 'linked', start);
    assert.equal(identity.account.accountDid, accountDid);
  }
  // Reading does not move or erase the earlier record, so the earlier release can still read it.
  assert.ok(local.has(SESSION_KEY));
  assert.equal(records.has(SESSION_KEY), false);
});

test('a signed-out marker wins over an earlier localStorage session', async (t) => {
  const { local } = browser(t);
  const { request, response } = await approved();
  await device.clearSession();
  local.set(SESSION_KEY, JSON.stringify({ request, response }));
  const identity = await started();
  assert.equal(identity.state.status, 'ready');
  assert.equal(identity.account, null);
});

test('another device\'s session: not linked', async (t) => {
  const { records } = browser(t);
  const { request, response } = await approved();
  await device.saveSession(request, response);
  records.delete('device');
  const identity = await started();
  assert.equal(identity.state.status, 'ready');
  assert.equal(identity.account, null);
});

for (const fault of ['open', 'readSession'] as const) {
  test(`store failure (${fault}): not linked and no crash`, async (t) => {
    const { faults } = browser(t);
    const { request, response } = await approved();
    await device.saveSession(request, response);
    faults[fault] = true;
    const rejections: unknown[] = [];
    const record = (error: unknown) => { rejections.push(error); };
    process.on('unhandledRejection', record);
    t.after(() => { process.off('unhandledRejection', record); });
    const identity = await started();
    assert.equal(identity.state.status, 'storage-error');
    assert.equal(identity.account, null);
    await identity.begin();
    assert.equal(identity.state.status, 'storage-error');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(rejections, []);
  });
}

test('a session that expires while Home is open stops being an account', async (t) => {
  browser(t);
  const { request, response } = await approved(Date.now(), { lifetime: 60_000 });
  await device.saveSession(request, response);
  const identity = await started();
  assert.ok(identity.account);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 61_000);
  assert.equal(identity.account, null);
});

// The phone's approval arrives on the relay stream after Home shows the link.
async function approveOnPhone(identity: any) {
  let send: (text: string) => void = () => {};
  const body = new ReadableStream({ start(controller) { send = (text) => controller.enqueue(new TextEncoder().encode(text)); } });
  (globalThis as any).testBrokerInvoke = async () => ({ ok: true, body });
  const done = identity.begin();
  await until(() => identity.state.status === 'waiting', 'link shown');
  const request = link.parseLinkFragment(new URL(identity.state.url).hash);
  const response = walletResponse(randomWallet(), request, Date.now());
  send(JSON.stringify({ event: 'message', message: await link.sealResponse(request, response) }) + '\n');
  return done;
}

test('phone approval: linked only after the session is saved', async (t) => {
  const { records } = browser(t);
  const identity = await started();
  await approveOnPhone(identity);
  assert.equal(identity.state.status, 'linked');
  assert.ok(identity.account.accountDid);
  assert.ok(records.get(SESSION_KEY));
});

test('phone approval that cannot be saved: not linked', async (t) => {
  const { faults } = browser(t);
  const identity = await started();
  faults.writeSession = true;
  await approveOnPhone(identity);
  assert.equal(identity.state.status, 'unavailable');
  assert.equal(identity.account, null);
});
