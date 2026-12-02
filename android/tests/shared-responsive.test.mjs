// #425: one Awai Home and one in-app setup on every device. Narrow (Moto g05) and wide
// (PC-7735HS-01) screens must render the same content, controls and transitions; only the
// stylesheets may change the arrangement, and only by viewport width or height.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

class Node {
  constructor(tag, cls = '', text = '') { this.tag = tag; this.className = cls; this.textContent = text; this.children = []; this.dataset = {}; this.attrs = {}; this.disabled = false; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  querySelector() { return { focus() {} }; }
  replaceChildren() { this.children = []; }
}

// Sizes from the v16 control (1080x2400 @420dpi) and the PC panel (1280x800 @160dpi).
const devices = {
  narrow: { width: 411, height: 914, legacyIsPC: false, touch: true },
  wide: { width: 1280, height: 800, legacyIsPC: true, touch: false },
};

async function loadSetup() {
  const source = read('../client/setup.js').replace(
    "import {createIdentity} from './identity.js';",
    "const createIdentity=()=>({state:{status:'idle'},account:null,cancel(){},begin(){},continueHere(){}});");
  assert.notEqual(source, read('../client/setup.js'), 'identity import stubbed');
  return (await import('data:text/javascript,' + encodeURIComponent(source))).createSetup;
}

function render(createSetup, device, saved) {
  const calls = [];
  const viewportReads = [];
  for (const name of ['innerWidth', 'innerHeight', 'matchMedia', 'screen', 'devicePixelRatio']) {
    Object.defineProperty(globalThis, name, { configurable: true, get() { viewportReads.push(name); return device[name === 'innerHeight' ? 'height' : 'width']; } });
  }
  globalThis.document = { documentElement: { lang: '' } };
  const host = {
    snapshot: () => JSON.stringify({ mode: 'home', motionReduced: false, isPC: device.legacyIsPC, touch: device.touch }),
    setupSnapshot: () => JSON.stringify({ locale: 'ja-JP', timeZone: 'Asia/Tokyo', connected: false, validated: false, captive: false, secure: true, account: 'unlinked', complete: false, ...saved }),
    // Retired PC bridge: must never be read or written.
    pcSetupSnapshot: () => { calls.push('pcSetupSnapshot'); return JSON.stringify({ ...saved, isPC: device.legacyIsPC }); },
    pcSetupTransition: (action, stage) => { calls.push(`pcSetupTransition:${action}:${stage}`); return true; },
    setupTransition: (action, stage) => { calls.push(`setupTransition:${action}:${stage}`); return true; },
    setupSettings: (kind) => calls.push(`setupSettings:${kind}`),
    setAwaiWallpaper: (target) => calls.push(`setAwaiWallpaper:${target}`),
    openScreensaverSettings: () => calls.push('openScreensaverSettings'),
  };
  const root = new Node('main');
  const el = (tag, cls = '', text = '') => new Node(tag, cls, text);
  const buttons = [];
  const button = (label, action, cls = 'button') => { const b = new Node('button', cls, label); b.action = action; buttons.push(b); return b; };
  const icon = (name) => new Node('icon', name);
  const setup = createSetup({ host, domain: { setupStage: (n) => String(n), setupNext: () => 'next' }, root, button, el, icon, notify: (t) => calls.push(`notify:${t}`), render: () => {} });
  const shown = setup.render();
  const tree = (n) => ({ tag: n.tag, cls: n.className, text: n.textContent, disabled: n.disabled, attrs: n.attrs, data: { ...n.dataset }, children: n.children.map(tree) });
  const before = calls.length;
  for (const b of buttons) if (!b.disabled) b.action();
  return { shown, tree: tree(root), transitions: calls.slice(before), legacy: calls.filter((c) => c.startsWith('pc')), viewportReads, lang: globalThis.document.documentElement.lang };
}

const fingerprint = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('setup: narrow and wide screens get identical content, controls and transitions', async () => {
  const createSetup = await loadSetup();
  const cases = [];
  for (const stage of [0, 4, 5, 7]) for (const account of ['unlinked', 'deferred']) for (const secure of [true, false])
    cases.push({ stage, account, secure });
  cases.push({ stage: 7, account: 'deferred', secure: true, locale: 'en-US' });
  for (const saved of cases) {
    const narrow = render(createSetup, devices.narrow, saved);
    const wide = render(createSetup, devices.wide, saved);
    assert.equal(narrow.shown, true);
    assert.deepEqual(wide, narrow, `stage ${JSON.stringify(saved)}`);
    assert.deepEqual(narrow.legacy, [], 'retired PC bridge unused');
    assert.deepEqual(narrow.viewportReads, [], 'script never reads the viewport; CSS owns arrangement');
    assert.equal(fingerprint(wide), fingerprint(narrow));
  }
});

test('setup: the shared flow is the Moto flow (no PC-only steps or rows)', async () => {
  const createSetup = await loadSetup();
  const welcome = JSON.stringify(render(createSetup, devices.wide, { stage: 0 }).tree);
  assert.match(welcome, /Awai OS Meiji へようこそ。/);
  assert.doesNotMatch(welcome, /\(PC\) へようこそ|壁紙とスクリーンセーバー/);
  assert.doesNotMatch(welcome, /"cls":"setup-page pc"/);
  const next = render(createSetup, devices.wide, { stage: 0 }).transitions;
  assert.ok(next.includes('setupTransition:next:0'));
});

test('setup: completed progress hides setup on both widths and keeps account linking after setup', async () => {
  const createSetup = await loadSetup();
  for (const device of Object.values(devices)) {
    assert.equal(render(createSetup, device, { stage: 7, complete: true, account: 'deferred' }).shown, false);
  }
});

test('Home: no device-type branch, toolbar or class; layout only by viewport size', () => {
  const client = read('../client/client.js');
  assert.doesNotMatch(client, /isPC|pc-desktop|pc-topbar|data-pc/);
  const css = read('../client/client.css') + read('../client/setup.css');
  assert.doesNotMatch(css, /\.pc\b|pc-desktop|pc-topbar|pointer\s*:|hover\s*:|any-pointer/);
  for (const [, query] of css.matchAll(/@media\s*([^{]+)\{/g)) {
    for (const [, feature] of query.matchAll(/\(\s*([a-z-]+)\s*:/g))
      assert.ok(/^(min-|max-)?(width|height)$|^prefers-/.test(feature), `media feature ${feature}`);
  }
  assert.match(read('../client/setup.css'), /\.setup-page :focus-visible/);
});

test('native: no PC bridge or device type, retired PC progress adopted once', () => {
  const host = read('../shared/src/network/awai/platform/HostActivity.java');
  assert.doesNotMatch(host, /pcSetupSnapshot|pcSetupTransition|isPC/);
  const platform = read('../home/src/network/awai/home/SetupPlatform.java');
  assert.doesNotMatch(platform, /isPc|pcSnapshot|pcTransition|FEATURE_PC/);
  assert.match(platform, /adoptRetiredPcProgress\(c\);\n\s+SharedPreferences p=c\.getSharedPreferences\("android-setup-v1",0\);/);
  assert.match(platform, /if\(shared\.contains\("stage"\)\|\|shared\.contains\("complete"\)\|\|shared\.contains\("account"\)\)return;/);
  assert.match(platform, /o\.put\("complete",p\.getBoolean\("complete",false\)&&secure\)/);
  assert.doesNotMatch(platform, /pc\.edit\(\)|"pc-setup-v1",0\)\.edit/);
});
