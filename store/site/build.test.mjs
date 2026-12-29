// AWAI-3730: the static Store entry page lists only what the signed pointer, the signed
// catalog, the pins and the local bytes agree on.
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {buildSite, DEV_SIGNER, renderHtml, repositoryInput, verifyStore} from './build.mjs';
import {ITONAMI_CLOUD_ALLOWED_LINK_RE, ITONAMI_CLOUD_SITES_URL} from './correspondence.mts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const published = () => {
  const input = repositoryInput(root, 0);
  const pointer = JSON.parse(JSON.parse(input.pointerBytes.toString('utf8')).raw);
  return {...input, now: pointer.issuedAt + 60, pointer};
};
const catalogPath = input => /store\/distribution\/.+$/.exec(input.pointer.pins.catalog.url)[0];
const withFile = (input, path, bytes) => ({...input, read: p => p === path ? bytes : input.read(p)});

test('the published pointer and catalog build a page that matches the catalog', async () => {
  const input = published();
  const {store, files} = await buildSite(input);
  const catalog = JSON.parse(JSON.parse(input.read(catalogPath(input)).toString('utf8')).raw);
  assert.equal(store.signer, DEV_SIGNER);
  assert.equal(store.sequence, input.pointer.sequence);
  assert.equal(store.sequence, 9);
  assert.equal(store.revision, catalog.revision);
  assert.equal(store.revision, 118);
  assert.equal(store.apps.length, 20);
  assert.equal(store.trust.sequence, 3);
  assert.equal(store.pointerExpiresAt, 1800757784);
  assert.deepEqual(store.apps.map(a => a.id), catalog.apps.map(a => a.id));
  const html = files['index.html'].toString('utf8');
  assert(html.includes(ITONAMI_CLOUD_SITES_URL));
  assert(html.includes('2027-01-24'));
  assert(html.includes('https://itonami.cloud/app/shirohan/'));
  assert(html.includes('https://itonami.cloud/app/dougaka/'));
  assert(html.includes('https://itonami.cloud/cloud-itonami/cloud-itonami-isic-7810/'));
  assert(!html.includes('network.itonami.soudan'));
  assert(!html.includes('network.itonami.bengoshi'));
  for (const app of catalog.apps) {
    const apk = app.artifacts.find(a => a.platform === 'android' && a.kind === 'apk');
    const pin = input.pointer.pins.apks[app.id];
    assert(html.includes(`id="${app.id}"`));
    if (!pin) continue;
    assert(html.includes(apk.sha256), app.id);
    assert(html.includes(`href="${pin.url}"`), app.id);
    assert(input.read(/store\/distribution\/.+$/.exec(pin.url)[0]), `${app.id} bytes are in the repository`);
  }
  assert(store.apps.filter(a => a.download).every(a => a.download.bytesChecked));
  const manifest = JSON.parse(files['site-manifest.json'].toString('utf8'));
  assert.equal(manifest.schema, 'awai.store-site.v1');
  assert.equal(manifest.development, true);
  assert.equal(manifest.files['index.html'], sha256(files['index.html']));
  assert.equal(manifest.files['style.css'], sha256(files['style.css']));
  assert.equal(manifest.files['logo.png'], sha256(files['logo.png']));
  const dougaka = manifest.apps.find(a => a.id === 'network.itonami.dougaka');
  assert.deepEqual(dougaka?.itonamiCloud, {url: 'https://itonami.cloud/app/dougaka/', relationType: 'exact-match'});
});

test('the page is a document: no script, one same-origin image, strict CSP', async () => {
  const {files} = (await buildSite(published()));
  const html = files['index.html'].toString('utf8');
  assert(!/<script|<iframe|<form|<object|<embed|\son[a-z]+=|\sstyle=|javascript:/i.test(html));
  assert(html.includes(`content="default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'"`));
  assert.deepEqual([...html.matchAll(/<link[^>]*href="([^"]+)"/g)].map(m => m[1]), ['style.css']);
  assert.deepEqual([...html.matchAll(/<img[^>]*src="([^"]+)"/g)].map(m => m[1]), ['logo.png']);
  assert(files['logo.png'].subarray(1, 4).toString('latin1') === 'PNG');
  assert(!/url\(|@import|@font-face/i.test(files['style.css'].toString('utf8')));
  assert(html.includes('開発版です'));
  for (const [, href] of html.matchAll(/<a[^>]*href="([^"]+)"/g))
    assert(href === 'site-manifest.json'
      || /^#/.test(href)
      || ITONAMI_CLOUD_ALLOWED_LINK_RE.test(href)
      || /^https:\/\/raw\.githubusercontent\.com\/network-awai\/awai-os\/[0-9a-f]{40}\/store\/distribution\//.test(href), href);
});

test('the build is deterministic', async () => {
  const a = (await buildSite(published())).files, b = (await buildSite(published())).files;
  for (const name of Object.keys(a)) assert(a[name].equals(b[name]), name);
});

// AWAI-4070: browse anchors, one quiet featured card, then the plain list.
test('browse is anchored, featured once, quiet footer on the page', async () => {
  const {files} = (await buildSite(published()));
  const html = files['index.html'].toString('utf8');
  const anchors = [...html.matchAll(/<a[^>]*href="([^"]+)"/g)].map(m => m[1]).filter(h => h.startsWith('#'));
  assert.deepEqual(anchors, ['#apps', '#how', '#verify', '#record']);
  for (const id of ['apps', 'how', 'verify', 'record']) assert(html.includes(`id="${id}"`), id);
  assert.equal((html.match(/class="card app featured"/g) || []).length, 1);
  assert(html.includes('おすすめ') && html.includes('すべてのアプリ'));
  assert(html.includes('広告や追跡はなく'));
  // featured app appears exactly once in the whole page (featured + list split)
  const store = (await buildSite(published())).store;
  for (const app of store.apps) {
    const count = html.split(`id="${app.id}"`).length - 1;
    assert.equal(count, 1, `${app.id} appears ${count} times`);
  }
});

test('catalog text is escaped', async () => {
  const store = (await buildSite(published())).store;
  store.apps[0] = {...store.apps[0], name: '<b>x</b>', description: '"quoted" & <i>tagged</i>'};
  const html = renderHtml(store);
  assert(html.includes('&lt;b&gt;x&lt;/b&gt;') && html.includes('&quot;quoted&quot; &amp; &lt;i&gt;tagged&lt;/i&gt;'));
  assert(!html.includes('<b>') && !html.includes('<i>'));
});

// AWAI-3882: the per-app detail view renders the catalog publisher as 配布元, and the
// manifest carries the same value — a defined-but-not-displayed publisher would be caught here.
test('the detail view renders each app publisher', async () => {
  const input = published();
  const {files} = await buildSite(input);
  const catalog = JSON.parse(JSON.parse(input.read(catalogPath(input)).toString('utf8')).raw);
  const html = files['index.html'].toString('utf8');
  assert(html.includes('配布元'));
  for (const app of catalog.apps) assert(html.includes(app.publisher), `publisher rendered for ${app.id}`);
  const manifest = JSON.parse(files['site-manifest.json'].toString('utf8'));
  assert.deepEqual(manifest.apps.map(a => a.publisher), catalog.apps.map(a => a.publisher));
});

const rejects = (name, change, code) => test(`rejects ${name}`, async () => {
  await assert.rejects(verifyStore(change(published())), code instanceof RegExp ? code : {message: code});
});

rejects('a pointer whose content was changed after signing', input => {
  const envelope = JSON.parse(input.pointerBytes.toString('utf8'));
  envelope.raw = envelope.raw.replace(`"sequence":${input.pointer.sequence}`, `"sequence":${input.pointer.sequence + 1}`);
  return {...input, pointerBytes: Buffer.from(JSON.stringify(envelope))};
}, 'pointer-signature');

rejects('a catalog whose content was changed after signing', input => {
  // The digest pin catches changed bytes first.
  const path = catalogPath(input);
  const envelope = JSON.parse(input.read(path).toString('utf8'));
  envelope.raw = envelope.raw.replace('Yotei', 'Yotel');
  return withFile(input, path, Buffer.from(JSON.stringify(envelope)));
}, 'catalog-digest');

rejects('a missing catalog', input => withFile(input, catalogPath(input), null), 'catalog-missing');

rejects('an APK whose bytes differ from the catalog', input => {
  const [id] = Object.keys(input.pointer.pins.apks).slice(-1);
  const path = /store\/distribution\/.+$/.exec(input.pointer.pins.apks[id].url)[0];
  const bytes = Buffer.from(input.read(path));
  bytes[bytes.length - 1] ^= 1;
  return withFile(input, path, bytes);
}, 'apk-digest');

rejects('an expired pointer', input => ({...input, now: input.pointer.expiresAt}), 'pointer-expired');
rejects('the published pointer checked against another root', input => ({...input,
  rootDer: generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'})}), 'keys-signature');
rejects('no key list', input => ({...input, keysBytes: null}), 'keys-missing');



// AWAI-3775: the root-signed key list. Synthetic pointer and catalog, read from memory.
// AWAI-3882: publisher defaults to the single-definition value; pass publisher: null to omit it
// (fail-closed test) or any string to use it verbatim.
const keyListInput = ({
  signPointer, signCatalog, signList, listRoot, publisher = 'Awai Network LLC',
  appId = 'network.itonami.yotei', name = 'Fixture app', description, apkBytes = null,
  distribution = 'dev-test', apkSigner = DEV_SIGNER, apkRevision = 'a'.repeat(40),
  apkAsset = 'packages/yotei.apk', maxBytes, mutatePins = raw => raw,
} = {}) => {
  const rsa = () => generateKeyPairSync('rsa', {modulusLength: 2048});
  const root = rsa(), cat = rsa(), ptr = rsa(), other = rsa();
  const k = {root, cat, ptr, other};
  const spki = key => key.publicKey.export({type: 'spki', format: 'der'});
  const now = 1_800_000_000;
  const list = `itonami.store.keys.v1\nsequence 2\nissued ${now - 60}\nexpires ${now + 90 * 86400}\nkey catalog ${spki(cat).toString('base64')}\nkey pointer ${spki(ptr).toString('base64')}\n`;
  const env = (raw, key) => Buffer.from(JSON.stringify({raw, signature: sign('sha256', Buffer.from(raw), key.privateKey).toString('base64')}));
  const rev = 'a'.repeat(40), path = `store/distribution/${distribution}/`;
  const github = 'https://raw.githubusercontent.com/network-awai/awai-os/';
  const app = {id: appId, name, description, versionName: '1', versionCode: 1, artifacts: []};
  if (publisher !== null) app.publisher = publisher;
  const apkPath = path + 'fixture.apk';
  const apks = {};
  if (apkBytes) {
    const digest = sha256(apkBytes);
    app.artifacts.push({platform: 'android', runtime: 'android', kind: 'apk', asset: apkAsset, sha256: digest,
      bytes: apkBytes.length, signerSha256: apkSigner});
    apks[appId] = {url: github + apkRevision + '/' + apkPath, sha256: digest, maxBytes: maxBytes ?? apkBytes.length};
  }
  const catalog = env(JSON.stringify({schema: 'itonami.store.bundled.v1', revision: 110, expiresAt: now + 86400,
    apps: [app]}), k[signCatalog ?? 'cat']);
  const pointer = env(mutatePins(JSON.stringify({schema: 'itonami.store.latest.v1', sequence: 4, issuedAt: now - 60, expiresAt: now + 86400,
    pins: {revision: rev, catalog: {url: github + rev + '/' + path + 'catalog-envelope.json', sha256: sha256(catalog), maxBytes: 131072}, apks}})), k[signPointer ?? 'ptr']);
  const published = published0();
  const files = new Map([[path + 'catalog-envelope.json', catalog], [apkPath, apkBytes]]);
  return {...published, now, pointerBytes: pointer, rootDer: spki(k[listRoot ?? 'root']), keysBytes: env(list, k[signList ?? 'root']),
    read: path => files.get(path) ?? null,
    keys: {cat: spki(cat), root: spki(root)}};
};
const published0 = () => repositoryInput(root, 0);

test('key list: listed pointer and catalog keys build the page', async () => {
  const input = keyListInput();
  const {store, files} = await buildSite(input);
  assert.equal(store.trust.mode, 'key-list');
  assert.equal(store.trust.sequence, 2);
  assert.deepEqual(store.trust.catalogKeys, [sha256(input.keys.cat)]);
  assert.equal(store.trust.rootSha256, sha256(input.keys.root));
  assert.equal(store.revision, 110);
  const html = files['index.html'].toString('utf8');
  assert(html.includes('鍵の一覧') && html.includes('本番の署名鍵はまだありません。'));
  assert.equal(JSON.parse(files['site-manifest.json'].toString('utf8')).trust.mode, 'key-list');
});
for (const [name, change, code] of [
  ['a pointer signed by the catalog key', {signPointer: 'cat'}, 'pointer-signature'],
  ['a pointer signed by the root', {signPointer: 'root'}, 'pointer-signature'],
  ['a catalog signed by the pointer key', {signCatalog: 'ptr'}, 'catalog-signature'],
  ['a catalog signed by the root', {signCatalog: 'root'}, 'catalog-signature'],
  ['a list not signed by the root', {signList: 'other'}, 'keys-signature'],
  ['a list checked against another root', {listRoot: 'other'}, 'keys-signature'],
]) test(`key list: rejects ${name}`, async () => {
  await assert.rejects(verifyStore(keyListInput(change)), {message: code});
});
test('key list: a root without a list is refused', async () => {
  await assert.rejects(verifyStore({...keyListInput(), keysBytes: null}), {message: 'keys-missing'});
});

test('the signed Aozora package is rendered without a download when no APK is pinned', async () => {
  const {store, files} = await buildSite(keyListInput({appId: 'app.aozora'}));
  assert.equal(store.apps[0].id, 'app.aozora');
  assert.equal(store.apps[0].download, null);
  assert.match(files['index.html'].toString('utf8'), /id="app\.aozora"/);
});

test('a pinned Aozora download is rendered only with its signed digest', async () => {
  const apk = Buffer.from('Aozora fixture');
  const input = keyListInput({appId: 'app.aozora', apkBytes: apk});
  const {store, files} = await buildSite(input);
  const {download} = store.apps[0];
  assert.equal(download.sha256, sha256(apk));
  assert.equal(download.bytesChecked, true);
  assert(files['index.html'].toString('utf8').includes(`href="${download.url}"`));
  await assert.rejects(verifyStore(withFile(input, 'store/distribution/dev-test/fixture.apk', Buffer.from('changed'))),
    {message: 'apk-digest'});
});

test('a similarly named package outside the supported namespaces is refused', async () => {
  await assert.rejects(verifyStore(keyListInput({appId: 'app.aozora.awai.preview'})), {message: 'app-id'});
});

// AWAI-3882: fail closed — a catalog entry whose publisher does not resolve (missing or
// blank) aborts the build instead of rendering a blank 配布元.
test('publisher: a catalog entry without a publisher fails closed', async () => {
  await assert.rejects(verifyStore(keyListInput({publisher: null})), {message: 'publisher'});
});
test('publisher: a catalog entry with a blank publisher fails closed', async () => {
  await assert.rejects(verifyStore(keyListInput({publisher: '   '})), {message: 'publisher'});
});

const releaseFixture = (options = {}) => {
  const signer = 'b'.repeat(64), appId = options.appId ?? 'network.itonami.yotei';
  const input = keyListInput({distribution: 'rel-20261129-r110', apkSigner: signer,
    apkBytes: Buffer.from('closed APK test fixture'), ...options});
  const approvals = {schema: 'awai.store-site.approvals.v1', rootSha256: sha256(input.rootDer),
    apkSigners: {[appId]: signer}};
  return {...input, release: {approvals, inspectApk: () =>
    ({packageId: appId, versionCode: 1, versionName: '1', minSdkVersion: 35,
      nativeAbis: ['arm64-v8a', 'x86_64'], signerSha256: signer, debuggable: false})}};
};

test('production page and manifest require an independent root, approved signer and inspected APK', async () => {
  const {store, files} = await buildSite(releaseFixture());
  const html = files['index.html'].toString();
  assert.equal(store.development, false);
  assert.equal(store.apps[0].download.bytesChecked, true);
  assert.match(html, /正式リリース/);
  assert.doesNotMatch(html, /開発版です|本番の署名鍵はまだありません/);
  const manifest = JSON.parse(files['site-manifest.json']);
  assert.equal(manifest.development, false);
  assert.equal(Object.hasOwn(manifest, 'signer'), false);
  assert.equal(manifest.apps[0].signerSha256, store.apps[0].download.signerSha256);
  assert.equal(manifest.apps[0].bytes, store.apps[0].download.bytes);
  assert.equal(manifest.apps[0].versionName, store.apps[0].versionName);
  assert.equal(manifest.apps[0].minSdkVersion, 35);
  assert.deepEqual(manifest.apps[0].nativeAbis, ['arm64-v8a', 'x86_64']);
  assert.match(html, /Android 15 以降（API 35）/);
  assert.match(html, /arm64-v8a, x86_64/);
  assert.doesNotMatch(html, /Android 13 以降が必要です/);
});

test('production refuses the checked-in development root even when listed as approved', async () => {
  const input = published();
  input.release = releaseFixture().release;
  input.release.approvals.rootSha256 = sha256(input.rootDer);
  await assert.rejects(buildSite(input), {message: 'release-root'});
});

test('production refuses a different root fingerprint', async () => {
  const input = releaseFixture();
  input.release.approvals.rootSha256 = 'd'.repeat(64);
  await assert.rejects(buildSite(input), {message: 'release-root'});
});

test('production requires release artifact paths and the signed revision on every pin', async () => {
  await assert.rejects(buildSite(releaseFixture({distribution: 'dev-test'})), {message: 'release-pin-path'});
  await assert.rejects(buildSite(releaseFixture({apkRevision: 'c'.repeat(40)})), /pins-url/);
});

test('production requires every APK file and refuses changed bytes', async () => {
  const input = releaseFixture();
  const name = 'store/distribution/rel-20261129-r110/fixture.apk';
  await assert.rejects(buildSite(withFile(input, name, null)), {message: 'release-apk-missing'});
  await assert.rejects(buildSite(withFile(input, name, Buffer.from('different APK'))), {message: 'apk-digest'});
});

test('production does not make an APK link for a mismatched or known development signer', async () => {
  const input = releaseFixture();
  input.release.approvals.apkSigners['network.itonami.yotei'] = 'c'.repeat(64);
  await assert.rejects(buildSite(input), {message: 'release-apk-approval'});
  const dev = releaseFixture({apkSigner: DEV_SIGNER});
  dev.release.approvals.apkSigners['network.itonami.yotei'] = DEV_SIGNER;
  await assert.rejects(buildSite(dev), {message: 'release-apk-approval'});
});

test('production refuses approvals with no corresponding catalog app', async () => {
  const input = releaseFixture();
  input.release.approvals.apkSigners['network.itonami.absent'] = 'b'.repeat(64);
  await assert.rejects(buildSite(input), {message: 'release-app-set'});
});

test('production compares verified archive identity, version, signer and debuggability', async () => {
  for (const mismatch of [{packageId: 'app.aozora'}, {versionCode: 2}, {versionName: 'old'},
    {signerSha256: 'c'.repeat(64)}, {debuggable: true}]) {
    const input = releaseFixture();
    const good = input.release.inspectApk();
    input.release.inspectApk = () => ({...good, ...mismatch});
    await assert.rejects(buildSite(input), {message: 'release-apk-identity'});
  }
});

test('production refuses a catalog artifact mapped to another APK', async () => {
  await assert.rejects(buildSite(releaseFixture({apkAsset: 'packages/other.apk'})), {message: 'catalog-artifact'});
});

test('production shares the Android Store pin limits and exact app IDs', async () => {
  await assert.rejects(buildSite(releaseFixture({maxBytes: 64 * 1024 * 1024 + 1})), /pins-budget/);
  await assert.rejects(buildSite(releaseFixture({appId: 'network.awai.unimplemented'})), /unknown-app/);
  await assert.rejects(buildSite(releaseFixture({mutatePins: raw =>
    raw.replace('"maxBytes":131072', '"maxBytes":131072,"maxBytes":131072')})), /pins-duplicate-key/);
});

test('production enforces each Android catalog APK size ceiling', async () => {
  for (const [appId, asset, mib] of [
    ['network.itonami.agenttrace', 'packages/agent-trace.apk', 2],
    ['network.itonami.torihiki', 'packages/torihiki.apk', 20],
    ['network.itonami.yotei', 'packages/yotei.apk', 40],
    ['network.itonami.ki', 'packages/ki.apk', 40],
    ['network.itonami.isco2423', 'packages/isco2423.apk', 64],
  ]) {
    const limit = mib * 1024 * 1024;
    const fixture = {appId, apkAsset: asset, maxBytes: 64 * 1024 * 1024};
    const {store} = await buildSite(releaseFixture({...fixture, apkBytes: Buffer.alloc(limit)}));
    assert.equal(store.apps[0].download.bytes, limit, appId);
    await assert.rejects(buildSite(releaseFixture({...fixture, apkBytes: Buffer.alloc(limit + 1)})),
      {message: 'catalog-apk-size'}, appId);
  }
});

test('production accepts the exact Aozora package but refuses an unlisted similar ID', async () => {
  const good = await buildSite(releaseFixture({appId: 'app.aozora', apkAsset: 'packages/aozora.apk'}));
  assert.equal(good.store.apps[0].id, 'app.aozora');
  await assert.rejects(buildSite(releaseFixture({appId: 'app.aozora.similar', apkAsset: 'packages/aozora.apk'})), /unknown-app/);
});

// AWAI-3889: Public Funds is registered in android/local-apps.json. No APK of it is released, so the text comes
// from the table and the APK bytes below are a fixture.
const publicFunds = () => {
  const json = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
  const row = json('android/local-apps.json').apps.find(app => app.suffix === 'publicfunds');
  assert(row, 'publicfunds is registered');
  assert.equal(row.repo, 'apps/public-funds');
  assert.equal(json('apps/public-funds/src-tauri/tauri.conf.json').identifier, `network.itonami.${row.suffix}`);
  for (const field of ['publisher', 'versionCode', 'sha256']) assert(!Object.hasOwn(row, field), field);
  return {appId: `network.itonami.${row.suffix}`, name: row.name, apkAsset: `packages/${row.suffix}.apk`,
    description: row.description + 'Android development debug 署名（本番鍵ではない）。',
    publisher: json('store/catalog-source/series-apps.json').publisher};
};
const card = (html, id) => html.slice(html.indexOf(`id="${id}"`)).split('</article>')[0];

test('Public Funds: the detail shows the publisher and that the build is debug, not released', async () => {
  const app = publicFunds();
  const without = await buildSite(keyListInput(app));
  assert.equal(without.store.apps[0].download, null);
  const waiting = card(without.files['index.html'].toString('utf8'), app.appId);
  assert(waiting.includes(`<dt>配布元</dt><dd>${app.publisher}</dd>`));
  assert(waiting.includes('Android 向けの APK は公開していません。') && !waiting.includes('download>'));

  const debug = await buildSite(keyListInput({...app, apkBytes: Buffer.from('Public Funds fixture')}));
  assert.equal(debug.store.development, true);
  const shown = card(debug.files['index.html'].toString('utf8'), app.appId);
  assert(shown.includes(`<dt>配布元</dt><dd>${app.publisher}</dd>`));
  assert(shown.includes('Android development debug 署名（本番鍵ではない）。'));
  assert(shown.includes(`${DEV_SIGNER}（開発用の鍵）`));
});

test('Public Funds: no publisher, or a debug signature in a release, stops the build', async () => {
  const app = publicFunds();
  await assert.rejects(buildSite(keyListInput({...app, publisher: null})), {message: 'publisher'});
  const release = releaseFixture({...app, apkSigner: DEV_SIGNER});
  release.release.approvals.apkSigners[app.appId] = DEV_SIGNER;
  await assert.rejects(buildSite(release), {message: 'release-apk-approval'});
});
