// AWAI-4156: every layer of the Store uses the limits of android/store-limits.json, and a build without download
// pins, refused pins and a dead network are told apart.   node --test android/tests/store-limits.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const limits = JSON.parse(read('android/store-limits.json'));
const java = (file: string) => read(`android/shared/src/network/awai/platform/${file}.java`);
// "64 * 1024 * 1024" and "67108864" are the same limit.
const product = (text: string) => text.split('*').reduce((n, part) => n * Number(part.trim()), 1);
const constant = (source: string, name: string) => {
  const found = new RegExp(`${name}\\s*=\\s*([0-9 *]+);`).exec(source);
  assert.ok(found, `${name} is not a plain number any more`);
  return product(found[1]);
};
const NAMES: [string, string, string][] = [
  ['maxPinnedApps', 'MAX_APPS', 'MAX_PINNED_APPS'],
  ['maxPinsBytes', 'MAX_BYTES', 'MAX_PIN_BYTES'],
  ['maxCatalogBytes', 'MAX_CATALOG_BYTES', 'MAX_CATALOG_BYTES'],
  ['maxCatalogSignatureChars', 'MAX_CATALOG_SIGNATURE_CHARS', 'MAX_CATALOG_SIGNATURE_CHARS'],
  ['maxApkBytes', 'MAX_APK_BYTES', 'MAX_APK_BYTES'],
];

test('the host and the browser use the limits of store-limits.json', () => {
  const pins = java('OnlinePins'), online = read('android/client/online.js');
  for (const [key, host, browser] of NAMES) {
    assert.equal(constant(pins, host), limits[key], `OnlinePins.${host}`);
    assert.equal(constant(online, browser), limits[key], `online.js ${browser}`);
  }
  assert.equal(Object.keys(limits).length, NAMES.length + 1, 'a limit without a check');
});

test('no other layer writes a Store limit by hand', () => {
  assert.match(java('LatestPointer'), /MAX_APPS = OnlinePins\.MAX_APPS;/);
  assert.match(java('LatestPointer'), /MAX_CATALOG_BYTES = OnlinePins\.MAX_CATALOG_BYTES;/);
  assert.match(java('HostActivity'), /MAX_ONLINE_PIN_APPS = OnlinePins\.MAX_APPS;/);
  assert.doesNotMatch(java('Catalog'), /131072/);
  for (const path of ['android/build.py', 'android/online-csp.mts']) {
    assert.match(read(path), /store-limits\.json/);
    assert.doesNotMatch(read(path), /= *(32768|131072|64 \* 1024 \* 1024)\b/, path);
  }
});

test('the pins in the repository fit', () => {
  const text = read('android/online-pins.dev.json');
  assert.ok(Buffer.byteLength(text) <= limits.maxPinsBytes);
  assert.ok(Object.keys(JSON.parse(text).apks).length <= limits.maxPinnedApps);
});

test('a build without pins says offline, the same way in the build and on the device', () => {
  const written = /OFFLINE_PINS = '(.*)'/.exec(read('android/build.py'))?.[1];
  const accepted = /OFFLINE_DOCUMENT = "(.*)";/.exec(java('OnlinePins'))?.[1].replaceAll('\\"', '"');
  assert.equal(written, '{"state":"offline"}');
  assert.equal(accepted, written);
});

test('the reasons a download did not happen are told apart', async () => {
  const text = read('android/client/online.js');
  const from = text.indexOf('export const isOffline'), to = text.indexOf('const APP_ID');
  const {isOffline, downloadReason, explainDownload} = await import('data:text/javascript,' + encodeURIComponent(
    text.slice(from, to) + "\nfunction resolveLocale(l){return l==='en'?'en':'ja';}"));
  assert.equal(isOffline({state: 'offline'}), true);
  assert.equal(isOffline(null), true);
  assert.equal(isOffline({state: 'offline', revision: 'x'}), false);
  assert.equal(isOffline({revision: 'x', catalog: {}, apks: {}}), false);
  const blocked = new TypeError('Failed to fetch');
  // The same WebView error, three different causes.
  assert.equal(downloadReason('invalid', blocked), 'pins-invalid');
  assert.equal(downloadReason('offline', blocked), 'offline-build');
  assert.equal(downloadReason('ready', blocked), 'network');
  const signature = Error('カタログの署名を確認できません。');
  assert.equal(explainDownload('ready', signature), signature, 'a catalogue error keeps its own words');
  for (const lang of ['ja', 'en']) {
    const said = new Set(['invalid', 'offline', 'ready'].map(state => explainDownload(state, blocked, lang).message));
    assert.equal(said.size, 3);
    assert.ok(![...said].some(m => /fetch|https?:/i.test(m)));
  }
});

test('a downloaded app stays on the device only if its bytes, package and signer pass', () => {
  assert.match(java('HostActivity'), /Integrity\.stage\(temporary,new File\(getFilesDir\(\),Catalog\.onlineFileFor\(id\)\),\(\)->verifyStaged\(c,id\)\);return "ok";/);
  const out = mkdtempSync(join(tmpdir(), 'staged-')), file = (path: string) => fileURLToPath(new URL(path, root));
  try {
    execFileSync('javac', ['--release', '17', '-encoding', 'UTF-8', '-d', out, file('android/shared/src/network/awai/platform/Integrity.java'), file('android/tests/jvm-pins/StagedFileTest.java')]);
    assert.equal(execFileSync('java', ['-cp', out, 'network.awai.platform.StagedFileTest'], {encoding: 'utf8'}).trim(), 'ok');
  } finally { rmSync(out, {recursive: true, force: true}); }
});
