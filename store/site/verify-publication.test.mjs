import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import {verifyPublication} from './verify-publication.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const html = Buffer.from('<!doctype html><title>Itonami Store</title>');
const css = Buffer.from('body{color:black}');
const logo = Buffer.from('logo');
const apk = Buffer.from('signed APK fixture');
const revision = 'a'.repeat(40);
const appUrl = `https://raw.githubusercontent.com/network-awai/awai-os/${revision}/store/distribution/rel-20261129-r115/itonami.apk`;
const manifest = {
  schema: 'awai.store-site.v1',
  development: false,
  sourceRevision: revision,
  pointerSequence: 6,
  catalogRevision: 115,
  files: {'index.html': hash(html), 'style.css': hash(css), 'logo.png': hash(logo)},
  apps: [{id: 'network.itonami.app', bytes: apk.length, sha256: hash(apk),
    signerSha256: 'b'.repeat(64), url: appUrl}],
};
const manifestBytes = Buffer.from(JSON.stringify(manifest) + '\n');

function response(body, statusCode = 200, headers = {}) {
  return Object.assign(Readable.from([body]), {statusCode, headers});
}

function openFixture(replace = () => null) {
  return async (url, headers) => {
    const extra = replace(url, headers);
    if (extra) return extra;
    if (url === appUrl) return response(apk);
    const path = new URL(url).pathname;
    if (path === '/site-manifest.json') return response(manifestBytes);
    if (path === '/style.css') return response(css);
    if (path === '/logo.png') return response(logo);
    if (path === '/' || path === '/index.html') {
      return headers['accept-encoding'] === 'gzip'
        ? response(gzipSync(html), 200, {'content-encoding': 'gzip'})
        : response(html);
    }
    assert.fail('unexpected URL ' + url);
  };
}

test('checks two HTML paths, four Accept profiles and gzip, plus site assets and all APK bytes', async () => {
  const requests = [];
  const fixture = openFixture((url, headers) => { requests.push([url, headers]); });
  const receipt = await verifyPublication(manifestBytes, {open: fixture});
  assert.equal(receipt.ok, true);
  assert.equal(receipt.mode, 'published');
  assert.equal(receipt.results.length, 14);
  assert.equal(receipt.manifestSha256, hash(manifestBytes));
  assert.equal(receipt.pointerSequence, 6);
  assert.equal(receipt.catalogRevision, 115);
  const htmlRequests = requests.filter(([url]) => ['/', '/index.html'].includes(new URL(url).pathname));
  assert.equal(htmlRequests.length, 10);
  assert.equal(htmlRequests.filter(([, headers]) => !Object.hasOwn(headers, 'accept')).length, 2);
  assert.equal(htmlRequests.filter(([, headers]) => headers['accept-encoding'] === 'gzip').length, 2);
});

test('reports HTML rewriting and a changed remote manifest while retaining separate download evidence', async () => {
  const fixture = openFixture((url, headers) => {
    if (url.endsWith('/site-manifest.json')) return response(Buffer.from('{}'));
    if (url.endsWith('/index.html') && headers.accept === 'text/html' &&
        headers['accept-encoding'] === 'identity') {
      return response(Buffer.concat([html, Buffer.from('<script></script>')]));
    }
  });
  const receipt = await verifyPublication(manifestBytes, {open: fixture});
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.results.filter(result => !result.ok).map(result => [result.target, result.reason]),
    [['/site-manifest.json', 'size'], ['/index.html', 'digest']]);
  assert.equal(receipt.results.at(-1).ok, true);
});

test('download preflight checks only the pin and refuses redirects, short and oversized APKs', async () => {
  for (const [expectedReason, remote] of [
    ['status', () => response(Buffer.alloc(0), 302, {location: 'https://example.invalid'})],
    ['size', () => response(apk.subarray(1))],
    ['size', () => response(Buffer.concat([apk, apk]))],
    ['digest', () => response(Buffer.alloc(apk.length))],
  ]) {
    const open = async url => {
      assert.equal(url, appUrl);
      return remote();
    };
    const receipt = await verifyPublication(manifestBytes, {downloadsOnly: true, open});
    assert.equal(receipt.ok, false);
    assert.equal(receipt.mode, 'downloads');
    assert.equal(receipt.results.length, 1);
    assert.equal(receipt.results[0].reason, expectedReason);
  }
});

test('does not send requests for development manifests or invalid immutable APK URLs', async () => {
  const open = async () => assert.fail('should not make a request');
  const withUrl = url => ({...manifest, apps: [{...manifest.apps[0], url}]});
  for (const invalid of [
    {...manifest, development: true},
    withUrl(appUrl.replace(revision, 'b'.repeat(40))),
    withUrl(appUrl.replace('/rel-20261129-r115/', '/dev-r115/')),
    withUrl(appUrl.replace('/itonami.apk', '/%2e%2e/itonami.apk')),
  ]) {
    await assert.rejects(verifyPublication(Buffer.from(JSON.stringify(invalid)), {open}));
  }
});
