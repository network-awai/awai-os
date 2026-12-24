// node --test store/site/identity.test.mts
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import {filesOfRoot} from './identity.mts';
import {readbackAll, storeChecks} from './verify-publication.mjs';

const sha = (b: Buffer) => createHash('sha256').update(b).digest();
const FILES: Record<string, Buffer> = {
  'index.html': Buffer.from('<!doctype html><title>Itonami Store</title>'), 'logo.png': Buffer.from('logo'),
  'site-manifest.json': Buffer.from('{"schema":"awai.store-site.v1"}'), 'style.css': Buffer.from('body{color:black}'),
};
const TYPES: Record<string, string> = {'index.html': 'text/html; charset=utf-8', 'logo.png': 'image/png',
  'site-manifest.json': 'application/json', 'style.css': 'text/css'};
const field = (n: number, b: Buffer) => Buffer.concat([Buffer.from([n << 3 | 2, b.length]), b]);
const link = (name: string, body: Buffer, codec = 0x55) => field(2, Buffer.concat([
  field(1, Buffer.concat([Buffer.from([1, codec, 0x12, 0x20]), sha(body)])), field(2, Buffer.from(name)),
  Buffer.from([3 << 3, body.length])]));
const directory = (files: Record<string, Buffer>, codec?: number) => Buffer.concat([
  ...Object.entries(files).map(([name, body]) => link(name, body, codec)), field(1, Buffer.from([8, 1]))]);
function cid(block: Buffer) {
  let bits = 0, value = 0, out = 'b';
  for (const b of Buffer.concat([Buffer.from([1, 0x70, 0x12, 0x20]), sha(block)])) {
    value = (value << 8 | b) & 0xffff; bits += 8;
    while (bits >= 5) { bits -= 5; out += 'abcdefghijklmnopqrstuvwxyz234567'[value >> bits & 31]; }
  }
  return bits ? out + 'abcdefghijklmnopqrstuvwxyz234567'[value << 5 - bits & 31] : out;
}
const block = directory(FILES), root = cid(block);

test('the expected bytes come from the root, and only from the root', () => {
  const files = filesOfRoot(root, block);
  assert.equal(files['index.html'].sha256, sha(FILES['index.html']).toString('hex'));
  assert.equal(files['index.html'].bytes, FILES['index.html'].length);
  const other = directory({...FILES, 'index.html': Buffer.from('other')});
  assert.throws(() => filesOfRoot(root, other), /root-digest/);
  const {'logo.png': _, ...missing} = FILES;
  assert.throws(() => filesOfRoot(cid(directory(missing)), directory(missing)), /root-file logo\.png/);
  assert.throws(() => filesOfRoot(cid(directory(FILES, 0x70)), directory(FILES, 0x70)), /cid-kind/);
  assert.throws(() => filesOfRoot('QmNotVersion1', block), /root-cid/);
});

type Answer = {body?: Buffer; status?: number; headers?: Record<string, string>};
const serve = (change: (file: string, gzip: boolean) => Answer | null = () => null) => async (url: string, headers: Record<string, string>) => {
  const file = new URL(url).pathname.slice(1) || 'index.html', gzip = headers['accept-encoding'] === 'gzip';
  const answer = change(file, gzip) ?? {};
  const body = answer.body ?? (gzip ? gzipSync(FILES[file]) : FILES[file]);
  return Object.assign(Readable.from([body]), {statusCode: answer.status ?? 200, headers: {'content-type': TYPES[file],
    'cache-control': 'public, max-age=300, no-transform', vary: 'Accept-Encoding',
    ...(gzip ? {'content-encoding': 'gzip'} : {}), ...answer.headers}});
};
const run = (change?: (file: string, gzip: boolean) => Answer | null) => readbackAll(storeChecks(filesOfRoot(root, block)), serve(change) as never);
const page = (results: any[]) => results.filter(r => r.target === '/' || r.target === '/index.html');

test('two paths, four Accept values and two encodings return the published bytes', async () => {
  const results = await run();
  assert.ok(results.every((r: any) => r.ok), JSON.stringify(results.find((r: any) => !r.ok)));
  const sixteen = page(results).filter(r => ['identity', 'gzip'].includes(r.requestedEncoding));
  assert.equal(new Set(sixteen.map(r => [r.target, r.profile, r.requestedEncoding].join())).size, 16);
});

const tagged = Buffer.concat([FILES['index.html'], Buffer.from('<script src="https://static.cloudflareinsights.com/beacon.min.js"></script>')]);
const damaged = gzipSync(FILES['index.html']); damaged[damaged.length - 6] ^= 1;
const html = (answer: (gzip: boolean) => Answer | null) => (file: string, gzip: boolean) => file === 'index.html' ? answer(gzip) : null;
for (const [name, change, reason] of [
  ['a tag added under the same root', html(gzip => ({body: gzip ? gzipSync(tagged) : tagged})), 'analytics-tag'],
  ['a damaged gzip body', html(gzip => gzip ? {body: damaged} : null), 'readback'],
  ['an old page from a cache', html(gzip => { const old = Buffer.from('<!doctype html><title>Itonami Stare</title>');
    return {body: gzip ? gzipSync(old) : old, headers: {age: '86400'}}; }), 'digest'],
  ['a redirect', html(() => ({status: 302, headers: {location: 'https://example.invalid/'}})), 'status'],
  ['a partial answer (206)', html(() => ({status: 206, headers: {'content-range': 'bytes 0-9/43'}})), 'status'],
  ['another release\'s manifest', (file: string, gzip: boolean) => { const m = Buffer.from('{"schema":"awai.store-site.v2"}');
    return file === 'site-manifest.json' ? {body: gzip ? gzipSync(m) : m} : null; }, 'digest'],
  ['no-transform missing', html(() => ({headers: {'cache-control': 'public, max-age=300'}})), 'cache-control-no-transform'],
] as [string, (file: string, gzip: boolean) => Answer | null, string][])
  test(`refuses ${name}`, async () => {
    const bad = (await run(change)).filter((r: any) => !r.ok);
    assert.ok(bad.length > 0);
    assert.ok(bad.every((r: any) => r.reason === reason), JSON.stringify(bad.map((r: any) => r.reason)));
  });
