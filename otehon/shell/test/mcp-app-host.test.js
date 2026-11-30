import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const chrome = process.env.MCP_APP_TEST_CHROME;

// Functions below run in Chrome. Only the host and synthetic test views can
// participate. The HTTP server serves three fixed files on a kernel-chosen port.
async function view(mode, hostOrigin) {
  const replies = [];
  let port;
  const received = new Map();
  addEventListener('message', (event) => {
    if (event.source !== parent || event.origin !== hostOrigin) return;
    if (event.data.protocol === 'kotoba.client.host.v1') {
      port = event.ports[0];
      return;
    }
    if (event.data.jsonrpc === '2.0') {
      replies.push(event.data.id);
      received.get(event.data.id)?.(event.data);
    }
  });
  const send = (body) => parent.postMessage({ jsonrpc: '2.0', ...body }, hostOrigin);
  const call = (id, method, params, extra = {}) => new Promise((resolve) => {
    received.set(id, resolve);
    send({ id, method, ...(params === undefined ? {} : { params }), ...extra });
  });
  if (mode === 'unmounted') {
    send({ id: 'foreign', method: 'ui/initialize', params: {} });
    await new Promise((resolve) => setTimeout(resolve, 100));
    parent.postMessage({ testDone: mode, replies }, hostOrigin);
    return;
  }

  const initialized = 'ui/notifications/initialized';
  const initialize = 'ui/initialize';
  const valid = {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'synthetic-test', version: '1' },
    appCapabilities: { availableDisplayModes: ['inline'], tools: { listChanged: false } },
  };
  send({ method: initialized });
  const before = await call('before', 'ping');
  const envelope = await call('envelope', initialize, valid, { session: 'other' });
  const bad = await call('bad', initialize, { ...valid, appInfo: { name: 'test', version: [] } });
  const badCapability = await call('bad-capability', initialize, { ...valid, appCapabilities: { tools: 'yes' } });
  const wrongVersion = await call('version', initialize, { ...valid, protocolVersion: '2025-11-21' });
  const init = await call(1, initialize, valid);
  send({ method: initialized, params: { extra: true } });
  const during = await call('during', 'ping');
  send({ method: initialized, params: {} });
  const after = await call('after', 'ping');
  const repeated = await call('repeated', initialize, valid);
  const badPing = await call('bad-ping', 'ping', ['unexpected-array']);
  const tool = await call('tool', 'tools/call', { name: 'undeclared.test', arguments: {} });
  const open = await call('open', 'ui/open-link', { url: hostOrigin + '/undeclared' });

  while (!port) await new Promise((resolve) => setTimeout(resolve, 10));
  const legacy = await new Promise((resolve) => {
    port.onmessage = ({ data }) => resolve(data);
    port.postMessage({ protocol: 'kotoba.client.operation.v1', id: 'legacy',
      selector: { capability: 'test', service: 'test', operation: 'read' },
      payload: { input: hostOrigin + '/undeclared' } });
  });
  let fetchBlocked = false;
  try { await fetch(hostOrigin + '/undeclared', { mode: 'no-cors' }); } catch { fetchBlocked = true; }
  parent.postMessage({ testDone: mode, replies, before, envelope, bad, badCapability, wrongVersion,
    init, during, after, repeated, badPing, tool, open, legacy, fetchBlocked }, hostOrigin);
}

async function host(createConsent, mountView, viewSource) {
  const reports = [];
  const consentHost = createConsent();
  const script = (mode) => `<script>(${viewSource})(${JSON.stringify(mode)}, ${JSON.stringify(location.origin)})</script>`;
  const nextReport = (mode, frame) => new Promise((resolve) => {
    const receive = (event) => {
      if (event.source !== frame() || event.data?.testDone !== mode) return;
      removeEventListener('message', receive);
      resolve(event.data);
    };
    addEventListener('message', receive);
  });
  let badDigest = false;
  try {
    const bytes = new TextEncoder().encode(script('first'));
    await mountView({ bytes, declaration: { revision: '1'.repeat(40), sha256: '0'.repeat(64),
      'max-bytes': bytes.length }, container: document.body, consentHost });
  } catch (error) { badDigest = /digest mismatch/.test(error.message); }

  const mounts = [];
  const sandbox = [];
  for (const mode of ['first', 'second']) {
    const box = document.body.appendChild(document.createElement('div'));
    const report = nextReport(mode, () => box.querySelector('iframe')?.contentWindow);
    const bytes = new TextEncoder().encode(script(mode));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const sha256 = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    mounts.push(await mountView({ bytes, declaration: { revision: '1'.repeat(40), sha256,
      'max-bytes': bytes.length }, container: box, consentHost }));
    const frame = box.querySelector('iframe');
    sandbox.push({ tokens: frame.getAttribute('sandbox'), referrer: frame.referrerPolicy });
    reports.push(await report);
  }

  const other = document.createElement('iframe');
  other.sandbox = 'allow-scripts';
  const foreign = nextReport('unmounted', () => other.contentWindow);
  other.srcdoc = script('unmounted');
  document.body.append(other);
  reports.push(await foreign);
  other.remove();
  for (const mount of mounts) mount.close();
  consentHost.destroy();
  await fetch('/report', { method: 'POST', body: JSON.stringify({ reports, sandbox, badDigest,
    remainingFrames: document.querySelectorAll('iframe').length }) });
}

test('local Chrome isolates each MCP App handshake and refuses undeclared egress', {
  timeout: 30000,
}, async (context) => {
  assert.ok(chrome, 'set MCP_APP_TEST_CHROME to a local Chrome binary');
  const modules = new Map(await Promise.all(['mcp-app-host.js', 'vendor-runtime.gen.js'].map(async (name) => [
    `/${name}`, await readFile(new URL(`../src/${name}`, import.meta.url)),
  ])));
  const hostScript = `
    import { mountLocalMcpAppHandshake } from '/mcp-app-host.js';
    import { createClientConsentHost } from '/vendor-runtime.gen.js';
    (${host})(createClientConsentHost, mountLocalMcpAppHandshake, ${JSON.stringify(String(view))})
      .catch((error) => fetch('/report', { method: 'POST', body: JSON.stringify({ hostError: String(error) }) }));`;
  const { promise: report, resolve } = Promise.withResolvers();
  let egressRequests = 0;
  const server = createServer(async (req, res) => {
    if (req.url === '/report' && req.method === 'POST') {
      let data = '';
      for await (const chunk of req) data += chunk;
      res.writeHead(204).end();
      resolve(JSON.parse(data));
    } else if (req.url === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end('<!doctype html><body><script type="module" src="/test-host.js"></script>');
    } else if (req.url === '/test-host.js' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(hostScript);
    } else if (modules.has(req.url) && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(modules.get(req.url));
    } else {
      if (req.url === '/undeclared') egressRequests += 1;
      res.writeHead(404).end();
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  let profile;
  let child;
  let childExit;
  try {
    profile = await mkdtemp(fileURLToPath(new URL('../../../.agent-output/mcp-app-chrome-', import.meta.url)));
    child = spawn(chrome, ['--headless', '--no-first-run', '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${profile}`,
      `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
    childExit = once(child, 'close');
    const result = await Promise.race([report, childExit.then(([code]) => {
      throw new Error(`Chrome exited before the browser report (${code})`);
    }), once(context.signal, 'abort').then(() => { throw new Error('Browser report timed out'); })]);
    assert.equal(result.hostError, undefined);
    assert.equal(result.badDigest, true);
    assert.equal(result.remainingFrames, 0);
    assert.deepEqual(result.sandbox, Array(2).fill({ tokens: 'allow-scripts', referrer: 'no-referrer' }));
    assert.deepEqual(result.reports.at(-1), { testDone: 'unmounted', replies: [] });
    for (const session of result.reports.slice(0, 2)) {
      assert.deepEqual(session.replies, ['before', 'envelope', 'bad', 'bad-capability', 'version',
        1, 'during', 'after', 'repeated', 'bad-ping', 'tool', 'open']);
      for (const field of ['before', 'during', 'repeated']) assert.equal(session[field].error.code, -32000);
      for (const field of ['envelope', 'badPing']) assert.equal(session[field].error.code, -32600);
      for (const field of ['bad', 'badCapability', 'wrongVersion']) assert.equal(session[field].error.code, -32602);
      for (const field of ['tool', 'open']) assert.equal(session[field].error.code, -32601);
      assert.equal(session.init.result.protocolVersion, '2026-01-26');
      assert.deepEqual(session.init.result.hostCapabilities, {});
      assert.deepEqual(session.after.result, {});
      assert.equal(session.legacy.ok, false);
      assert.equal(session.fetchBlocked, true);
    }
    assert.equal(egressRequests, 0);
  } finally {
    child?.kill();
    await childExit?.catch(() => {});
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (profile) await rm(profile, { recursive: true, force: true });
  }
});
