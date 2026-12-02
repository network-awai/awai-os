// #425 / App QA #507 (e9294, e9302): Setup and Home use one resolved device locale (labels,
// document language for screen readers, dates), and the bottom actions are laid out so they are
// reachable at narrow and 1280x800 dp widths. Page-level bounds and tap/key evidence comes from
// the headless harness kept with the fixed diff; these tests pin the source contract.
// Run: node --test android/tests/locale-inset.test.ts (Node >= 22.18, type stripping only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

async function loadSetupModule() {
  const source = read('../client/setup.js').replace(
    "import {createIdentity} from './identity.js';",
    "const createIdentity=()=>({state:{status:'idle'},account:null,cancel(){},begin(){},continueHere(){}});");
  return import('data:text/javascript,' + encodeURIComponent(source));
}

class Node {
  tag: string; className: string; textContent: string; children: Node[] = []; dataset: Record<string, string> = {};
  attrs: Record<string, string> = {}; disabled = false; role?: string; id?: string; tabIndex?: number;
  constructor(tag: string, cls = '', text = '') { this.tag = tag; this.className = cls; this.textContent = text; }
  append(...nodes: Node[]) { this.children.push(...nodes); }
  setAttribute(name: string, value: unknown) { this.attrs[name] = String(value); }
  querySelector() { return { focus() {} }; }
}
const texts = (n: Node): string[] => [n.textContent, ...n.children.flatMap(texts)].filter(Boolean);

function renderSetup(createSetup: any, locale: unknown, stage = 7) {
  (globalThis as any).document = { documentElement: { lang: 'ja' } };
  const host = {
    snapshot: () => JSON.stringify({ mode: 'home', motionReduced: true }),
    setupSnapshot: () => JSON.stringify({ stage, locale, timeZone: 'Asia/Tokyo', connected: false, validated: false,
      captive: false, secure: true, account: 'deferred', complete: false }),
    setupTransition: () => true, setupSettings: () => {},
  };
  const root = new Node('main');
  const setup = createSetup({ host, domain: { setupStage: String, setupNext: () => 'finish' }, root,
    button: (label: string, action: () => void, cls = 'button') => Object.assign(new Node('button', cls, label), { action }),
    el: (t: string, c = '', x = '') => new Node(t, c, x), icon: (n: string) => new Node('icon', n),
    notify: () => {}, render: () => {} });
  setup.render();
  return { lang: (globalThis as any).document.documentElement.lang, text: texts(root) };
}

test('resolveLocale: en-US and ja-JP are supported; every other language uses the ja-JP fallback', async () => {
  const { resolveLocale, FALLBACK_LOCALE, SUPPORTED_LOCALES } = await loadSetupModule();
  assert.equal(FALLBACK_LOCALE, 'ja-JP');
  assert.deepEqual({ ...SUPPORTED_LOCALES }, { en: 'en-US', ja: 'ja-JP' });
  const cases: Array<[unknown, string, string, boolean]> = [
    ['en-US', 'en-US', 'en', true], ['en-GB', 'en-US', 'en', true], ['EN_us', 'en-US', 'en', true],
    ['ja-JP', 'ja-JP', 'ja', true], ['ja', 'ja-JP', 'ja', true],
    ['fr-FR', 'ja-JP', 'ja', false], ['zh-Hant-TW', 'ja-JP', 'ja', false], ['', 'ja-JP', 'ja', false],
    [undefined, 'ja-JP', 'ja', false], [null, 'ja-JP', 'ja', false], [42, 'ja-JP', 'ja', false],
  ];
  for (const [device, tag, lang, supported] of cases) {
    const r = resolveLocale(device);
    assert.deepEqual([r.tag, r.lang, r.english, r.supported], [tag, lang, lang === 'en', supported], String(device));
    assert.ok(Object.isFrozen(r));
  }
});

test('Setup labels and document language follow the resolved locale (en-US, ja-JP, fallback)', async () => {
  const { createSetup } = await loadSetupModule();
  const en = renderSetup(createSetup, 'en-US');
  assert.equal(en.lang, 'en');
  assert.ok(en.text.includes('Open Awai') && en.text.includes('Back'));
  const ja = renderSetup(createSetup, 'ja-JP');
  assert.equal(ja.lang, 'ja');
  assert.ok(ja.text.includes('Awai をひらく') && ja.text.includes('戻る'));
  const fr = renderSetup(createSetup, 'fr-FR');
  assert.equal(fr.lang, 'ja');
  assert.deepEqual(fr.text.filter((t) => t !== 'fr-FR · Asia/Tokyo'), ja.text.filter((t) => t !== 'ja-JP · Asia/Tokyo'));
  const broken = renderSetup(createSetup, undefined);
  assert.equal(broken.lang, 'ja', 'a missing locale does not throw and uses the fallback');
});

function homeSource() {
  const src = read('../client/client.js');
  const start = src.indexOf('function home() {');
  const end = src.indexOf('\nfunction drawer()', start);
  assert.ok(start > 0 && end > start);
  return { src, home: src.slice(start, end), drawer: src.slice(end, src.indexOf('\n', end + 1)) };
}

test('Home uses the Setup resolver: same source (setupSnapshot().locale), lang and Intl tag', () => {
  const { src, home, drawer } = homeSource();
  assert.match(src, /import \{createSetup,resolveLocale\} from '\.\/setup\.js';/);
  assert.match(src, /function uiLocale\(\)\{[\s\S]*?resolveLocale\(JSON\.parse\(host\.setupSnapshot\(\)\)\.locale\)/);
  assert.match(home, /const L=uiLocale\(\),tr=\(ja,en\)=>L\.english\?en:ja;document\.documentElement\.lang=L\.lang;/);
  assert.doesNotMatch(home + drawer, /'ja-JP'/, 'no fixed Japanese date locale on Home');
  assert.equal((home.match(/Intl\.DateTimeFormat\(L\.tag,/g) || []).length, 3, 'date, clock and next event');
  assert.match(src, /c\.textContent=new Intl\.DateTimeFormat\(uiLocale\(\)\.tag,/, 'clock refresh keeps the locale');
});

test('Home and the app drawer have no Japanese literal outside a ja/en pair', () => {
  const { home, drawer } = homeSource();
  const jp = /[぀-ヿ㐀-鿿！-～]/;
  for (const body of [home, drawer]) {
    const literals = [...body.matchAll(/'([^'\\]|\\.)*'/g)];
    for (const m of literals) {
      if (!jp.test(m[0])) continue;
      const before = body.slice(Math.max(0, m.index! - 3), m.index);
      assert.equal(before, 'tr(', `untranslated literal ${m[0]}`);
    }
  }
});

test('wide Home: each child has its own cell and the Home actions sit beside the cards', () => {
  const css = read('../client/client.css');
  const wide = css.slice(css.indexOf('@media (min-width:70em)'));
  const rule = (sel: string) => {
    const m = wide.match(new RegExp(sel.replace(/[.>]/g, (c) => '\\' + c) + ' \\{([^}]*)\\}'));
    assert.ok(m, sel); return m![1];
  };
  const cell = (sel: string) => { const r = rule(sel); return [r.match(/grid-column:([^;]+);/)![1].trim(), r.match(/grid-row:([^;]+);/)![1].trim()]; };
  const cells = ['.home > .home-heading', '.home > .clock', '.home > .card.primary', '.home > .yotei-card',
    '.home > .home-choose', '.home > .home-link', '.home > .app-grid', '.home > .space', '.home > .home-bottom'].map(cell);
  const occupied = new Set<string>();
  for (const [col, row] of cells) {
    const cols = col === '1 / -1' ? [1, 2] : [Number(col)];
    const [a, b] = row.includes('/') ? row.split('/').map((v) => Number(v.trim())) : [Number(row), Number(row) + 1];
    for (const c of cols) for (let r = a; r < b; r++) {
      const key = `${c}:${r}`; assert.ok(!occupied.has(key), `cell ${key} shared`); occupied.add(key);
    }
  }
  assert.doesNotMatch(wide, /\.home > \.button \{/, 'no catch-all row after the dock');
  const { home } = homeSource();
  assert.match(home, /'button tonal home-action home-choose'/);
  assert.match(home, /'button tonal home-action home-link'/);
  assert.match(home, /'card yotei-card'/);
});

test('Setup actions stay in the inset WebView viewport; focus is not hidden under them', () => {
  const css = read('../client/setup.css');
  assert.match(css, /\.setup-actions \{ position:sticky; inset-block-end:0;[^}]*background:var\(--surface\);/);
  assert.match(css, /:root:has\(\.setup-page\) \{ scroll-padding-block-end:7rem; \}/);
  assert.match(read('../client/client.css'), /html \{ scroll-padding-block:1rem 5rem; \}/);
  // The host keeps the real system bar / taskbar insets outside the WebView (unchanged contract).
  const host = read('../shared/src/network/awai/platform/HostActivity.java');
  assert.match(host, /insets\.getInsets\(WindowInsets\.Type\.systemBars\(\) \| WindowInsets\.Type\.displayCutout\(\)\)/);
  assert.match(host, /view\.setPadding\(bars\.left,bars\.top,bars\.right,Math\.max\(bars\.bottom,ime\.bottom\)\)/);
});
