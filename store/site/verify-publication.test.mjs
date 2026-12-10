import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import test from 'node:test';
import {brotliCompressSync, deflateSync, gzipSync, zstdCompressSync} from 'node:zlib';
import {verifyPublication} from './verify-publication.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const html = Buffer.from('<!doctype html><title>Itonami Store</title>');
const css = Buffer.from('body{color:black}');
const logo = Buffer.from('logo');
const apk = Buffer.from('signed APK fixture');
const localFiles = {'index.html': html, 'style.css': css, 'logo.png': logo};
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
    const path = new URL(url).pathname;
    const type = path === '/site-manifest.json' ? 'application/json' :
      path === '/style.css' ? 'text/css' : path === '/logo.png' ? 'image/png' : 'text/html; charset=UTF-8';
    const received = {'content-type': type, 'cache-control': 'public, max-age=300, No-Transform',
      ...(type.startsWith('text/html') ? {vary: 'Accept, Accept-Encoding'} : {})};
    const extra = replace(url, headers);
    if (extra) {
      extra.headers = {...received, ...extra.headers};
      return extra;
    }
    if (url === appUrl) return response(apk);
    if (path === '/site-manifest.json') return response(manifestBytes, 200, received);
    if (path === '/style.css') return response(css, 200, received);
    if (path === '/logo.png') return response(logo, 200, received);
    if (path === '/' || path === '/index.html') {
      return headers['accept-encoding'] === 'gzip'
        ? response(gzipSync(html), 200, {...received, 'content-encoding': 'gzip'})
        : response(html, 200, received);
    }
    assert.fail('unexpected URL ' + url);
  };
}

test('checks two paths and every Accept and encoding pair, plus site assets and APK bytes', async () => {
  const requests = [];
  const fixture = openFixture((url, headers) => { requests.push([url, headers]); });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, true);
  assert.equal(receipt.mode, 'published');
  assert.equal(receipt.results.length, 25);
  assert.equal(receipt.manifestSha256, hash(manifestBytes));
  assert.equal(receipt.pointerSequence, 6);
  assert.equal(receipt.catalogRevision, 115);
  const htmlRequests = requests.filter(([url, headers]) =>
    ['/', '/index.html'].includes(new URL(url).pathname) && !headers['cache-control']);
  assert.equal(requests.filter(([, headers]) => headers['cache-control'] === 'no-cache').length, 24);
  assert.equal(requests.filter(([url]) => url === appUrl).length, 1);
  assert.equal(receipt.results.filter(result => result.revalidation?.ok && result.revalidation.status === 200).length, 24);
  assert.equal(htmlRequests.length, 18);
  for (const path of ['/site-manifest.json', '/style.css', '/logo.png']) {
    assert.deepEqual(receipt.results.filter(row => row.target === path).map(row => row.requestedEncoding),
      ['identity', 'gzip']);
  }
  const chrome = htmlRequests.filter(([, headers]) => headers['accept-encoding'] === 'gzip, deflate, br, zstd');
  assert.equal(chrome.length, 2);
  assert(chrome.every(([, headers]) => headers.accept.includes('image/avif,image/webp') &&
    headers.accept.includes('application/signed-exchange')));
  assert.equal(htmlRequests.filter(([, headers]) => !Object.hasOwn(headers, 'accept')).length, 4);
  assert.equal(htmlRequests.filter(([, headers]) => headers['accept-encoding'] === 'gzip').length, 8);
  assert.equal(receipt.results.filter(result => result.profile && result.contentEncoding === 'gzip').length, 8);
});

test('reports HTML rewriting and a changed remote manifest while retaining separate download evidence', async () => {
  const fixture = openFixture((url, headers) => {
    if (url.endsWith('/site-manifest.json')) return response(Buffer.from('{}'));
    if (url.endsWith('/index.html') && headers.accept === 'text/html' &&
        headers['accept-encoding'] === 'identity') {
      const changed = Buffer.from(html);
      changed[1] ^= 1;
      return response(changed);
    }
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.results.filter(result => !result.ok).map(result => [result.target, result.reason]),
    [['/site-manifest.json', 'size'], ['/site-manifest.json', 'size'], ['/index.html', 'digest']]);
  assert.equal(receipt.results.at(-1).ok, true);
});

test('distinguishes edge-injected analytics and a broken gzip, and permits identity fallback', async () => {
  const fixture = openFixture((url, headers) => {
    if (url.endsWith('/index.html') && !Object.hasOwn(headers, 'accept') &&
        headers['accept-encoding'] === 'gzip') {
      const content = Buffer.concat([html, Buffer.from('<script src="https://static.cloudflareinsights.com/beacon.min.js"></script>')]);
      return response(gzipSync(content), 200, {'content-encoding': 'gzip'});
    }
    if (url.endsWith('/index.html') && headers.accept === 'text/html' &&
        headers['accept-encoding'] === 'gzip') {
      return response(Buffer.from('broken'), 200, {'content-encoding': 'gzip'});
    }
    if (url.endsWith('/index.html') && headers.accept === '*/*' &&
        headers['accept-encoding'] === 'gzip') return response(html);
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, false);
  const [tagged, broken] = receipt.results.filter(result => !result.ok);
  assert.equal(tagged.reason, 'analytics-tag');
  assert.equal(tagged.rumTag, true);
  assert.equal(tagged.contentEncoding, 'gzip');
  assert.equal(broken.profile, 'html-accept');
  assert.equal(broken.reason, 'readback');
  assert(receipt.results.some(result => result.target === '/index.html' && result.accept === '*/*' &&
    result.requestedEncoding === 'gzip' && result.contentEncoding === 'identity' && result.ok));
});

test('decodes the Chrome navigation response and its recheck across supported codings', async () => {
  const fixture = openFixture((url, headers) => {
    if (headers['accept-encoding'] !== 'gzip, deflate, br, zstd') return null;
    const index = url.endsWith('/index.html');
    const [encoding, compress] = headers['cache-control']
      ? index ? ['gzip', gzipSync] : ['deflate', deflateSync]
      : index ? ['br', brotliCompressSync] : ['zstd', zstdCompressSync];
    return response(compress(html), 200, {'content-encoding': encoding});
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, true);
  const browser = receipt.results.filter(row => row.profile === 'chrome-navigation');
  assert.deepEqual(browser.map(row => [row.contentEncoding, row.revalidation.contentEncoding]),
    [['zstd', 'deflate'], ['br', 'gzip']]);
  assert(browser.every(row => row.sha256 === hash(html) && row.revalidation.sha256 === hash(html)));
});

test('reports altered decoded zstd and corrupt Brotli on browser navigation', async () => {
  const fixture = openFixture((url, headers) => {
    if (headers['accept-encoding'] !== 'gzip, deflate, br, zstd') return null;
    const changed = Buffer.from(html);
    changed[1] ^= 1;
    return url.endsWith('/index.html')
      ? response(Buffer.from('invalid Brotli'), 200, {'content-encoding': 'br'})
      : response(zstdCompressSync(changed), 200, {'content-encoding': 'zstd'});
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.results.filter(row => !row.ok).map(row =>
    [row.profile, row.contentEncoding, row.reason]), [
    ['chrome-navigation', 'zstd', 'digest'],
    ['chrome-navigation', 'br', 'readback'],
  ]);
});

test('requires fixed local output and rejects an unexpected public media type', async () => {
  const open = async () => assert.fail('should not make a request for unpinned local files');
  await assert.rejects(verifyPublication(manifestBytes, {
    localFiles: {...localFiles, 'index.html': Buffer.from('other')}, open,
  }), /local production file differs from manifest/);

  const fixture = openFixture(url => url.endsWith('/logo.png')
    ? response(logo, 200, {'content-type': 'text/html; charset=utf-8'}) : null);
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.results.filter(result => !result.ok).map(result =>
    [result.target, result.requestedEncoding, result.reason]), [
    ['/logo.png', 'identity', 'content-type'],
    ['/logo.png', 'gzip', 'content-type'],
  ]);
});

test('requires a real no-transform directive for Store files even when the bytes match', async () => {
  const fixture = openFixture(url => {
    if (url.endsWith('/style.css')) return response(css, 200, {'cache-control': 'public, max-age=300'});
    if (url.endsWith('/logo.png')) return response(logo, 200, {'cache-control': 'private="first,no-transform,last"'});
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, false);
  const failures = receipt.results.filter(row => !row.ok);
  assert.deepEqual(failures.map(row => [row.target, row.requestedEncoding, row.reason, row.noTransform, row.sha256]), [
    ['/style.css', 'identity', 'cache-control-no-transform', false, hash(css)],
    ['/style.css', 'gzip', 'cache-control-no-transform', false, hash(css)],
    ['/logo.png', 'identity', 'cache-control-no-transform', false, hash(logo)],
    ['/logo.png', 'gzip', 'cache-control-no-transform', false, hash(logo)],
  ]);
});

test('requires Vary on both negotiated representations and honors identity-only requests', async () => {
  const fixture = openFixture((url, headers) => {
    const path = new URL(url).pathname;
    if (!['/', '/index.html'].includes(path)) return null;
    const encoding = headers['accept-encoding'];
    if (headers.accept === '*/*' && path === '/') {
      if (encoding === 'identity') return response(html, 200, {vary: 'Accept'});
    } else if (headers.accept === 'text/html' && path === '/index.html' && encoding === 'gzip') {
      return response(gzipSync(html), 200, {'content-encoding': 'gzip', vary: ''});
    } else if (headers.accept === 'text/html' && path === '/' && encoding === 'identity') {
      return response(gzipSync(html), 200, {'content-encoding': 'gzip'});
    } else if (headers.accept === '*/*' && path === '/index.html') {
      return response(html, 200, {vary: undefined});
    }
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.results.filter(row => !row.ok).map(row =>
    [row.target, row.accept, row.requestedEncoding, row.reason, row.sha256]), [
    ['/', '*/*', 'identity', 'vary-accept-encoding', hash(html)],
    ['/', 'text/html', 'identity', 'encoding-negotiation', hash(html)],
    ['/index.html', '*/*', 'identity', 'vary-accept-encoding', hash(html)],
    ['/index.html', '*/*', 'gzip', 'vary-accept-encoding', hash(html)],
    ['/index.html', 'text/html', 'gzip', 'vary-accept-encoding', hash(html)],
  ]);
  const identityOnly = openFixture(url => ['/', '/index.html'].includes(new URL(url).pathname)
    ? response(html, 200, {vary: undefined}) : null);
  const identityReceipt = await verifyPublication(manifestBytes, {localFiles, open: identityOnly});
  assert.equal(identityReceipt.ok, true);
  assert.equal(identityReceipt.results.filter(row => row.profile && row.contentEncoding === 'identity').length, 18);
});

test('checks compressed companion files, including conditional cache responses', async () => {
  const fixture = openFixture((url, headers) => {
    const path = new URL(url).pathname;
    const gzip = headers['accept-encoding'] === 'gzip';
    if (path === '/site-manifest.json') {
      if (!gzip) return response(manifestBytes, 200, {vary: 'Accept-Encoding'});
      const changed = Buffer.from(manifestBytes);
      changed[1] ^= 1;
      return response(gzipSync(changed), 200, {'content-encoding': 'gzip', vary: 'Accept-Encoding'});
    }
    if (path === '/style.css') {
      if (headers['cache-control'] && gzip) {
        return response(Buffer.alloc(0), 304, {etag: '"style-gzip"'});
      }
      return gzip
        ? response(gzipSync(css), 200, {'content-encoding': 'gzip', vary: 'Accept-Encoding', etag: '"style-gzip"'})
        : response(css, 200, {vary: 'Accept-Encoding'});
    }
    if (path === '/logo.png' && gzip) {
      return response(gzipSync(logo), 200, {'content-encoding': 'gzip', vary: 'Accept-Encoding'});
    }
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.results.filter(result => !result.ok).map(result =>
    [result.target, result.requestedEncoding, result.reason, result.revalidation?.reason]), [
    ['/site-manifest.json', 'gzip', 'digest', undefined],
    ['/style.css', 'gzip', 'cache-revalidation', 'vary-accept-encoding'],
    ['/logo.png', 'identity', 'vary-accept-encoding', 'vary-accept-encoding'],
  ]);
  const compressedLogo = receipt.results.find(row => row.target === '/logo.png' && row.requestedEncoding === 'gzip');
  assert.equal(compressedLogo.ok, true);
  assert.equal(compressedLogo.sha256, hash(logo));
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

test('revalidates matching ETags and accepts a newly verified full response without a validator', async () => {
  const fixture = openFixture((url, headers) => {
    if (!url.endsWith('/index.html') || headers.accept !== '*/*') return null;
    if (headers['cache-control']) {
      assert.equal(headers['cache-control'], 'no-cache');
      assert.equal(headers['if-none-match'], 'W/"index-r115"');
      return response(Buffer.alloc(0), 304, {etag: '"index-r115"', age: '0'});
    }
    return response(html, 200, {etag: 'W/"index-r115"'});
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, true);
  const matches = receipt.results.filter(row => row.revalidation?.status === 304);
  assert.equal(matches.length, 2);
  assert(matches.every(row => row.revalidation.reusedSha256 === hash(html)));
  assert(matches.every(row => row.revalidation.ifNoneMatch === 'W/"index-r115"'));
  const fallback = receipt.results.find(row => row.target === '/style.css').revalidation;
  assert.equal(fallback.status, 200);
  assert.equal(fallback.sha256, hash(css));
  assert.equal(fallback.ifNoneMatch, undefined);
});

test('rejects stale or invalid cache revalidation even when the original bytes match', async () => {
  const fixture = openFixture((url, headers) => {
    if (!url.endsWith('/index.html') || headers['accept-encoding'] !== 'identity') return null;
    const etag = '"index-r115"';
    if (!headers['cache-control']) {
      return headers.accept === '*/*' ? response(html) : response(html, 200, {etag});
    }
    if (!Object.hasOwn(headers, 'accept')) return response(Buffer.alloc(0), 304, {etag: '"index-r114"'});
    if (headers.accept === '*/*') return response(Buffer.alloc(0), 304, {etag});
    if (headers.accept === 'text/html') return response(Buffer.alloc(0), 304, {etag, vary: 'Accept'});
    return response(Buffer.alloc(html.length), 200, {etag: '"index-r114"'});
  });
  const receipt = await verifyPublication(manifestBytes, {localFiles, open: fixture});
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.results.filter(row => !row.ok).map(row =>
    [row.profile, row.sha256, row.reason, row.revalidation.reason]), [
    ['default-accept', hash(html), 'cache-revalidation', 'revalidation-etag'],
    ['no-accept', hash(html), 'cache-revalidation', 'revalidation-etag'],
    ['browser-accept', hash(html), 'cache-revalidation', 'digest'],
    ['html-accept', hash(html), 'cache-revalidation', 'vary-accept-encoding'],
  ]);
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
