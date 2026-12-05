import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clientRuntimeConnectSrc,
  clientRuntimeProblems,
  createClientConsentHost,
  createClientOperationBroker,
} from '../../otehon/shell/vendor/kotoba-client-runtime.js';

// Model names, route and error codes are fixture values. Fetch is always mocked.
const models = ['fixture-model-a', 'fixture-model-b'];
const origin = 'https://127.0.0.1:14443';
const path = '/fixture/complete';
const url = origin + path;
const selector = { capability: 'fixture.inference', service: 'fixture.inference', operation: 'generate' };
const operation = {
  ...selector,
  endpoint: { origin, routes: [{ method: 'POST', path, 'query-params': [] }] },
  scope: 'lan',
  consent: 'each-operation',
  'data-categories': ['synthetic-fixture-text'],
  disclosure: {
    recipient: 'Local fixture process', country: 'JP', data: ['Fixed synthetic text'],
    'special-care': false,
    purpose: 'Exercise fixture-only model routing', frequency: 'one-time',
    withdrawal: 'Cancel the pending operation',
  },
};
const descriptor = {
  schema: 'kotoba.app.client-runtime.v1', target: 'browser', profile: 'trusted-page-v1',
  entry: 'index.html', 'local-state': { adapter: 'memory', schema: 'fixture.inference.v1', version: 1 },
  workers: [], operations: [operation],
};
const capabilities = [selector.capability];
const syntheticInput = 'Reply with the fixed fixture marker.';
const appOrigin = 'https://tauri.localhost';

// A DOM double drives the real broker's consent path. It generates no browser input or traffic.
function mockConsentDocument() {
  let now = 0;
  let onDialog;
  class MouseEvent {
    isTrusted = true;
  }
  function element(tag) {
    const listeners = new Map();
    return {
      tag, isConnected: true, children: [], open: false,
      setAttribute() {}, focus() {}, remove() {},
      append(...children) { this.children.push(...children); },
      addEventListener(type, handler) {
        listeners.set(type, [...(listeners.get(type) ?? []), handler]);
      },
      fire(type, event) {
        event.currentTarget = this;
        for (const handler of listeners.get(type) ?? []) handler(event);
      },
      showModal() {
        this.open = true;
        onDialog?.(this);
        onDialog = undefined;
      },
      close() {
        this.open = false;
        this.fire('close', {});
      },
    };
  }
  return {
    document: { body: element('body'), createElement: element, defaultView: { MouseEvent, performance: { now: () => now } } },
    nextDialog() { return new Promise(resolve => { onDialog = resolve; }); },
    respond(dialog, choice) {
      const buttons = dialog.children.flatMap(child => child.children).filter(child => child.tag === 'button');
      if (choice === 'deny') {
        buttons.at(-2).fire('click', {});
        return;
      }
      now += 1000;
      const allow = buttons.at(-1);
      allow.fire('pointerdown', { isTrusted: true });
      allow.fire('click', new MouseEvent());
    },
  };
}

function fixture(t) {
  const dom = mockConsentDocument();
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: dom.document, configurable: true });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });

  const transport = { mode: 'success', attempts: 0, backend: [] };
  t.mock.method(globalThis, 'fetch', async request => {
    transport.attempts += 1;
    assert.equal(request.url, url);
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.headers.has('authorization'), false);
    const { model, messages, stream } = await request.json();
    assert.deepEqual(messages, [{ role: 'user', content: syntheticInput }]);
    assert.equal(stream, false);
    if (transport.mode === 'unreachable') throw new TypeError('fixture-unreachable');
    const response = (body, status, headers) => {
      const result = Response.json(body, { status, headers });
      Object.defineProperty(result, 'url', { value: url });
      return result;
    };
    if (transport.mode === 'redirect') return response({}, 302);
    transport.backend.push(model);
    if (transport.mode === 'flat-capacity') {
      return response({ error: 'fixture-flat-capacity', executed: false }, 503, { 'retry-after': '1' });
    }
    if (transport.mode === 'nested-capacity') {
      return response({ error: { code: 'fixture-nested-capacity', executed: false } }, 503);
    }
    if (transport.mode === 'execution-unknown') {
      return response({ error: { code: 'fixture-unknown-execution', retryable: false } }, 502);
    }
    if (transport.mode === 'unproven-capacity') {
      return response({ error: { code: 'fixture-nested-capacity', detail: 'fixture-body-must-stay-hidden' } }, 503);
    }
    const choices = [{ message: { content: 'FIXTURE_MARKER' } }];
    if (transport.mode === 'missing-model') return response({ choices }, 200);
    const returnedModel = transport.mode === 'mismatched-model' ? models.find(id => id !== model) : model;
    return response({ model: returnedModel, choices }, 200);
  });

  const consentHost = createClientConsentHost({ locale: 'en' });
  t.after(() => consentHost.destroy());
  const broker = createClientOperationBroker({
    runtime: descriptor,
    requestedCapabilities: capabilities,
    approvedOperations: [operation],
    hostSupportedOperations: [[selector.capability, selector.service, selector.operation]],
    consentHost,
  });
  async function generate(model, { mockAuth = 'approved', inputUrl = url, signal, selected = selector } = {}) {
    if (mockAuth !== 'approved') throw new Error(`fixture-auth-${mockAuth}`);
    if (!models.includes(model)) throw new Error('fixture-undeclared-model');
    const response = await broker.invoke(selected, {
      input: inputUrl,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: syntheticInput }], stream: false }),
      },
    }, { signal });
    const reply = await response.json();
    const flatCapacity = reply.error === 'fixture-flat-capacity'
      && reply.executed === false && response.headers.get('retry-after') === '1';
    const nestedCapacity = reply.error?.code === 'fixture-nested-capacity' && reply.error.executed === false;
    if (response.status === 503 && (flatCapacity || nestedCapacity)) throw new Error('fixture-no-capacity');
    if (response.status === 502 && reply.error?.code === 'fixture-unknown-execution' && reply.error.retryable === false) {
      throw new Error('fixture-execution-unknown');
    }
    if (!response.ok) throw new Error('fixture-response-refused');
    if (!reply.model) throw new Error('fixture-response-model-missing');
    if (reply.model !== model) throw new Error('fixture-response-model-mismatch');
    return { model: reply.model, output: reply.choices[0].message.content };
  }
  async function withConsent(model, choice, options) {
    const shown = dom.nextDialog();
    const before = transport.attempts;
    const result = generate(model, options);
    const dialog = await Promise.race([shown, result.then(() => assert.fail('Consent did not open'))]);
    assert.equal(dialog.open, true);
    assert.equal(transport.attempts, before);
    dom.respond(dialog, choice);
    return result;
  }
  return { dom, transport, generate, withConsent };
}

test('synthetic descriptor binds HTTPS, method/path/query, disclosure and explicit LAN scope', () => {
  assert.deepEqual(clientRuntimeProblems(descriptor, capabilities, appOrigin), []);
  assert.equal(clientRuntimeConnectSrc(descriptor, capabilities, [], appOrigin), `connect-src ${origin}`);
  const withoutScope = structuredClone(descriptor);
  delete withoutScope.operations[0].scope;
  assert.equal(clientRuntimeProblems(withoutScope, capabilities, appOrigin)[0].error, 'internal-address-requires-lan-scope');
});

for (const model of models) {
  test(`${model} preserves the explicit selection and requires fresh consent each time`, async t => {
    const { transport, withConsent } = fixture(t);
    assert.deepEqual(await withConsent(model, 'allow'), { model, output: 'FIXTURE_MARKER' });
    await assert.rejects(withConsent(model, 'deny'), /not approved/);
    assert.equal(transport.attempts, 1);
    assert.deepEqual(transport.backend, [model]);
  });
}

test('missing/refused mock auth, undeclared selection/route and cancel send nothing', async t => {
  const { dom, transport, generate } = fixture(t);
  const [model] = models;
  for (const mockAuth of ['missing', 'refused']) {
    await assert.rejects(generate(model, { mockAuth }), new RegExp(`fixture-auth-${mockAuth}`));
  }
  await assert.rejects(generate('fixture/unknown'), /fixture-undeclared-model/);
  await assert.rejects(generate(model, { selected: { ...selector, operation: 'unknown' } }), /not eligible/);
  for (const inputUrl of [origin + '/other', url + '?unknown=1', 'https://127.0.0.1:14444' + path]) {
    await assert.rejects(generate(model, { inputUrl }), /method\/path\/query/);
  }
  const controller = new AbortController();
  const shown = dom.nextDialog();
  const pending = generate(model, { signal: controller.signal });
  const refused = assert.rejects(pending, /cancelled/);
  await Promise.race([shown, pending]);
  controller.abort();
  await refused;
  assert.equal(transport.attempts, 0);
  assert.deepEqual(transport.backend, []);
});

for (const [mode, error, reachesBackend] of [
  ['flat-capacity', /^Error: fixture-no-capacity$/, true],
  ['nested-capacity', /^Error: fixture-no-capacity$/, true],
  ['execution-unknown', /^Error: fixture-execution-unknown$/, true],
  ['unproven-capacity', /^Error: fixture-response-refused$/, true],
  ['unreachable', /fixture-unreachable/, false],
  ['redirect', /redirect could not be verified/, false],
  ['mismatched-model', /fixture-response-model-mismatch/, true],
  ['missing-model', /fixture-response-model-missing/, true],
]) {
  test(`${mode} is surfaced without fallback`, async t => {
    const { transport, withConsent } = fixture(t);
    for (const [index, model] of models.entries()) {
      transport.mode = mode;
      await assert.rejects(withConsent(model, 'allow'), error);
      assert.equal(transport.attempts, index + 1);
      assert.deepEqual(transport.backend, reachesBackend ? models.slice(0, index + 1) : []);
    }
  });
}
