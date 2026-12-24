// The page itself in jsdom, in Japanese and in English: a post record typed by the user, the list for the lawyer,
// the public contact points, and what is left on the device after a record is removed (AWAI-3505).
import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import {translator} from '../src/messages.ts';

const app = fileURLToPath(new URL('../', import.meta.url));
const STORAGE = 'awai.shell.host.v1:network.itonami.soudan';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PNG_SHA = createHash('sha256').update(PNG).digest('hex');
const POST = {url: 'https://sns.example/post/3505', at: '2026-11-20T21:15', name: 'Check Name', id: 'check_3505'};
let script = '';

before(async () => {
  execFileSync('node', ['scripts/build.mts', '--target', 'tauri'], {cwd: app, stdio: 'pipe'});
  const out = await build({
    entryPoints: [resolve(app, 'dist-tauri/app.js')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false,
  });
  script = out.outputFiles[0].text;
});

async function until(what, check) {
  for (let i = 0; i < 200; i++) {
    const value = check();
    if (value) return value;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.fail('not on the screen: ' + what);
}

// Opens the page as the Android app does: with the Tauri bridge, so a share would arrive in `shared`.
async function open(locale, saved = null) {
  const html = readFileSync(resolve(app, 'dist-tauri/index.html'), 'utf8').replace(/<script[^>]*src="app\.js"[^>]*><\/script>/, '');
  const dom = new JSDOM(html, {url: 'http://tauri.localhost/', runScripts: 'outside-only', pretendToBeVisual: true});
  const {window} = dom, shared = [], requests = [];
  Object.defineProperty(window.navigator, 'languages', {value: [locale]});
  Object.defineProperty(window.navigator, 'locks', {value: {request: async (name, options, run) => (run ?? options)({name})}});
  Object.defineProperty(window, 'crypto', {value: globalThis.crypto});
  Object.assign(window, {
    TextEncoder, TextDecoder, TransformStream, ReadableStream, WritableStream, structuredClone, Response, Request, Headers,
    matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
    fetch: (...args) => { requests.push(args); return Promise.reject(Error('no network')); },
    __TAURI__: {core: {invoke: async (command, args) => { shared.push([command, args]); return {}; }}},
  });
  window.File.prototype.arrayBuffer ??= function () {
    return new Promise((done, failed) => {
      const reader = new window.FileReader();
      reader.onload = () => done(reader.result); reader.onerror = () => failed(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
  if (saved) window.localStorage.setItem(STORAGE, saved);
  window.eval(script);
  const t = translator(locale.slice(0, 2)), {document} = window;
  const button = text => [...document.querySelectorAll('button')].find(b => b.textContent === text);
  const press = async text => (await until(text, () => button(text))).click();
  const type = (id, value) => {
    const field = document.getElementById(id);
    field.value = value;
    field.dispatchEvent(new window.Event(field.tagName === 'SELECT' ? 'change' : 'input', {bubbles: true}));
  };
  await until('form', () => document.getElementById('summary'));
  return {window, document, t, button, press, type, shared, requests, stored: () => window.localStorage.getItem(STORAGE) ?? ''};
}

async function addRecord(page) {
  const {document, window, t, press, type} = page;
  type('jurisdiction', 'JPN'); type('category', 'other'); type('summary', 'Summary 3505');
  type('wish', 'Wish 3505'); type('name', 'Person 3505'); type('contact', 'person@example.com');
  await press(t('evidence.add'));
  await until('record', () => document.getElementById('ev-url-0'));
  type('ev-url-0', POST.url); type('ev-posted-0', POST.at); type('ev-name-0', POST.name); type('ev-id-0', POST.id);
  const picker = document.getElementById('ev-shot-0');
  Object.defineProperty(picker, 'files', {value: [new window.File([new window.Uint8Array(PNG)], 'post.png', {type: 'image/png'})]});
  picker.dispatchEvent(new window.Event('change'));
  await until('SHA-256', () => document.getElementById('view').textContent.includes(PNG_SHA));
}

for (const locale of ['ja-JP', 'en-US']) {
  test(`${locale}: a picked screenshot is recorded by name, size, time and SHA-256`, async () => {
    const page = await open(locale), {document, t} = page;
    assert.equal(document.documentElement.lang, locale.slice(0, 2));
    await addRecord(page);
    const row = document.getElementById('ev-shot-0').parentElement.textContent;
    assert.match(row, new RegExp(`post\\.png \\(${PNG.length} ${t('evidence.f.bytes')}\\) / ${t('evidence.f.capturedAt')}: \\d{4}-\\d\\d-\\d\\dT[0-9:.]+Z / SHA-256: ${PNG_SHA}$`));
  });

  test(`${locale}: the memo repeats the record in the list for the lawyer and judges nothing`, async () => {
    const page = await open(locale), {document, t, press} = page;
    await addRecord(page);
    await press(t('assemble'));
    const memo = await until('memo', () => document.querySelector('article.memo'));
    const heading = [...memo.querySelectorAll('h4')].find(h => h.textContent === t('memo.evidence'));
    assert.equal(heading?.textContent, locale === 'ja-JP' ? '弁護士に見せるための一覧' : 'List for your lawyer');
    const list = heading.nextElementSibling.textContent;
    for (const word of [POST.url, POST.at, POST.name, POST.id, 'post.png', PNG_SHA]) assert.ok(list.includes(word), word);
    assert.doesNotMatch(memo.textContent, /明らか|正当な理由|申立て|clearly|justifiable|petition/i);
    // The shipped descriptor declares no operation, so there is nothing to send with and nothing was handed over.
    assert.equal(page.button(t('send')), undefined);
    assert.deepEqual(page.shared.filter(([command]) => /share/.test(command)), []);
    assert.deepEqual(page.requests, []);
  });

  test(`${locale}: six public contact points with a rough guide and dated sources, no investigation portal, no day count`, async () => {
    const {document, t} = await open(locale);
    const guide = document.querySelector('section[aria-labelledby="guide-h"]');
    assert.equal(guide.querySelector('h3').textContent, t('guide.title'));
    assert.deepEqual([...guide.querySelectorAll('.route-list li')].map(li => li.textContent), [1, 2, 3, 4, 5, 6].map(n => t('guide.route.' + n)));
    assert.match(guide.textContent, locale === 'ja-JP' ? /目安.*2026-11-22 取得/s : /rough guide.*retrieved 2026-11-22/s);
    assert.doesNotMatch(document.body.textContent, /Government Request|law ?enforcement portal|捜査機関向け|残り\s*\d+\s*日|\d+ days (?:left|remaining)/i);
    if (locale === 'en-US') assert.doesNotMatch(document.getElementById('view').textContent, /[ぁ-んァ-ヶ一-龠]/);
  });

  test(`${locale}: a removed record stays removed after save and reload, and the image is never stored`, async () => {
    const page = await open(locale), {document, t, press, stored} = page;
    await addRecord(page);
    await press(t('save'));
    await until('saved', () => document.getElementById('status').textContent === t('saved'));
    assert.ok(stored().includes(PNG_SHA));
    assert.ok(!stored().includes(PNG.toString('base64').slice(0, 40)) && !stored().includes('data:image'));
    const again = await open(locale, stored());
    await until('restored record', () => again.document.getElementById('ev-url-0')?.value === POST.url);
    await again.press(t('evidence.remove'));
    await until('record gone', () => !again.document.getElementById('ev-url-0'));
    await again.press(t('save'));
    await until('saved', () => again.document.getElementById('status').textContent === t('saved'));
    assert.ok(!again.stored().includes(PNG_SHA) && !again.stored().includes(POST.url));
    const last = await open(locale, again.stored());
    assert.equal(last.document.getElementById('summary').value, 'Summary 3505');
    assert.equal(last.document.getElementById('ev-url-0'), null);
  });
}
