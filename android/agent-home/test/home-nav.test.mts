// AWAI-4358 (D9): Home keeps its loaded objects across a return from another route and across a host refresh that
// only adds a transient field (a launch-failure message). Before, both showed Home's loading state again.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { HOME_SNAPSHOT_FIELDS, homeSnapshotKey } from "../src/engine.ts";

const base = { platform: "android", locale: "en-US", apps: [{ id: "a", label: "A" }], isPC: true };

test("a transient message does not change Home's snapshot identity", () => {
  assert.equal(homeSnapshotKey({ ...base, message: "Unable to open this app." }), homeSnapshotKey(base));
});

test("a field Home reads does change it", () => {
  assert.notEqual(homeSnapshotKey({ ...base, apps: [] }), homeSnapshotKey(base));
  assert.notEqual(homeSnapshotKey({ ...base, locale: "ja-JP" }), homeSnapshotKey(base));
  assert.ok(HOME_SNAPSHOT_FIELDS.includes("agenda"));
});

test("entry keys the OSDK client by homeSnapshotKey, and leaving Home does not unmount it", () => {
  const entry = fs.readFileSync(new URL("../src/entry.tsx", import.meta.url), "utf8");
  assert.match(entry, /const snapshotKey = homeSnapshotKey\(snapshot\);/);
  const client = fs.readFileSync(new URL("../../client/client.js", import.meta.url), "utf8");
  // The render body up to the point where it clears the root (a fixed 200 characters stopped short once D40 added a line).
  const start = client.indexOf("function renderView(){");
  const head = client.slice(start, client.indexOf("root.replaceChildren()", start));
  assert.ok(start >= 0 && head.length > 0);
  assert.doesNotMatch(head, /AwaiAgentHome\.unmount\(\)/);
  assert.match(head, /unmountSetup\?\.\(\)/);
});

test("Store and Settings tiles have icons (D11)", () => {
  const css = fs.readFileSync(new URL("../agent-home.css", import.meta.url), "utf8");
  for (const [cls, file] of [["ah-icon-store", "network.awai.store.svg"], ["ah-icon-settings", "com.android.wallpaper.svg"]]) {
    assert.match(css, new RegExp(`\\.${cls} \\{ background-image:url\\("assets/app-icons/${file}"\\)`));
    assert.ok(fs.existsSync(new URL(`../../client/assets/app-icons/${file}`, import.meta.url)), file);
  }
});

test("Awai's appearance tile is not labelled like the system Settings app (D12)", () => {
  const src = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");
  assert.match(src, /settings: "外観"/);
  assert.match(src, /settings: "Appearance"/);
});

test("Home leaves itself out of its app list (D13)", () => {
  const host = fs.readFileSync(new URL("../../shared/src/network/awai/platform/HostActivity.java", import.meta.url), "utf8");
  assert.match(host, /if\("home"\.equals\(mode\(\)\)&&getPackageName\(\)\.equals\(id\)\)continue;/);
});

test("the Apps grid lists the Store once: its own tile, not the installed package as well (D14)", () => {
  const home = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");
  assert.match(home, /a\.appId !== STORE_PACKAGE/);
  assert.match(home, /onClick=\{actions\.openStore\}/);
  const host = fs.readFileSync(new URL("../../shared/src/network/awai/platform/HostActivity.java", import.meta.url), "utf8");
  assert.match(host, /openStore\(\)\{runOnUiThread\(\(\)->launchPackage\("network\.awai\.store"\)\)/);
});

test("All apps closes on Escape and returns focus to the control that opened it (D15)", () => {
  const client = fs.readFileSync(new URL("../../client/client.js", import.meta.url), "utf8");
  assert.match(client, /if\(from==='home'&&next!=='home'\)homeOpener=document\.activeElement/);
  assert.match(client, /homeOpener\.isConnected&&root\.contains\(homeOpener\)/);
  assert.match(client, /e\.key!=='Escape'.*route!=='apps'/);
  assert.match(client, /e\.target\.type==='search'&&e\.target\.value\)return/);
});

test("the PC layout stacks into one column below 720px (D16)", () => {
  const css = fs.readFileSync(new URL("../agent-home.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /@media \(max-width:719px\) \{ \.ah-root\.ah-pc \{ display:flex; \} \}/);
  // the base .ah-root is the phone flex column whose children keep their content size
  assert.match(css, /\.ah-root > \* \{ flex-shrink:0; \}/);
});

test("a host refresh keeps focus on the same control (D17)", () => {
  const client = fs.readFileSync(new URL("../../client/client.js", import.meta.url), "utf8");
  const i = client.indexOf("window.awaiRefresh=");
  const body = client.slice(i, client.indexOf("};", i) + 2);
  assert.match(body, /const focused=document\.activeElement;try\{render\(\)/);
  assert.match(body, /focused\.isConnected&&document\.activeElement!==focused\)focused\.focus\(\{preventScroll:true\}\)/);
});

test("a host refresh keeps the search text and caret in the rebuilt search box (D20)", () => {
  const client = fs.readFileSync(new URL("../../client/client.js", import.meta.url), "utf8");
  const s = client.indexOf("function search(");
  assert.match(client.slice(s, client.indexOf("\n", s)), /input\.value=query;/);
  const i = client.indexOf("window.awaiRefresh=");
  const body = client.slice(i, client.indexOf("};", i) + 2);
  assert.match(body, /else if\(focused instanceof HTMLInputElement&&focused\.type==='search'&&!focused\.isConnected\)/);
  assert.match(body, /root\.querySelector\('input\[type=search\]'\)/);
  assert.match(body, /setSelectionRange\(/);
});

test("the clock wakes just after each minute boundary (D18)", async () => {
  const { msToNextMinute } = await import("../src/engine.ts");
  assert.equal(msToNextMinute(new Date(2026, 11, 9, 4, 35, 0, 0)), 60_020);
  assert.equal(msToNextMinute(new Date(2026, 11, 9, 4, 35, 59, 990)), 30);
  assert.equal(msToNextMinute(new Date(2026, 11, 9, 4, 35, 4, 260)), 55_760);
  const home = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(home, /setInterval\(\(\) => setNow/);
  assert.match(home, /setTimeout\(\(\) => \{ setNow\(new Date\(\)\); schedule\(\); \}, msToNextMinute\(new Date\(\)\)\)/);
});

test("Home controls show hover and pressed feedback (D19)", () => {
  const css = fs.readFileSync(new URL("../agent-home.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.ah-root \.ah-agenda:hover, \.ah-root \.ah-tonal:hover \{ background:var\(--container\); \}/);
  assert.match(css, /\.ah-root \.ah-primary:hover \{ filter:brightness\(1\.1\); \}/);
  assert.match(css, /\.ah-root :is\(\.ah-card, \.ah-app, \.ah-dock-item, \.ah-button\):not\(:disabled\):active \{ filter:brightness\(\.9\); \}/);
});

test("a locale Awai has no copy for gets English, as the host does (D22)", async () => {
  const { setupLang } = await import("../src/setup-state.ts");
  assert.equal(setupLang("ar"), "en");
  assert.equal(setupLang("fr-FR"), "en");
  assert.equal(setupLang("en-US"), "en");
  assert.equal(setupLang("ja-JP"), "ja");
  assert.equal(setupLang(undefined), "ja");
  const home = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");
  assert.match(home, /export function homeLang\(locale: string\): "ja" \| "en" \{ return String\(locale\)\.toLowerCase\(\)\.startsWith\("ja"\) \? "ja" : "en"; \}/);
  assert.match(home, /const lang: Lang = forced \?\? homeLang\(d\?\.locale \?\? pageLocale\(\)\);/);
  const ux = fs.readFileSync(new URL("../../client/store-ux.js", import.meta.url), "utf8");
  assert.match(ux, /startsWith\('ja'\) \? 'ja' : 'en'/);
});

test("the clock follows the Android 12/24-hour setting and redraws on a time change (D24)", async () => {
  const { formatClock, HOME_SNAPSHOT_FIELDS, rowsFromSnapshot } = await import("../src/engine.ts");
  const at = new Date(2026, 11, 8, 17, 20);
  assert.equal(formatClock(at, "en-US", "true"), "17:20");
  assert.equal(formatClock(at, "en-US", "false"), "5:20");
  assert.equal(formatClock(at, "ja-JP", "false"), "5:20");
  assert.equal(formatClock(at, "en-US", "unknown"), "17:20");
  assert.equal(formatClock(at, "en-US", undefined), "17:20");
  assert.ok((HOME_SNAPSHOT_FIELDS as readonly string[]).includes("is24Hour"));
  assert.equal(rowsFromSnapshot({ is24Hour: false }).HomeDevice[0].is24Hour, "false");
  const home = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");
  assert.match(home, /formatClock\(now, t\.locale, is24Hour\)/);
  assert.match(home, /window\.addEventListener\("awai:time", changed\)/);
  const host = fs.readFileSync(new URL("../../shared/src/network/awai/platform/HostActivity.java", import.meta.url), "utf8");
  const adapter = fs.readFileSync(new URL("../../shared/src/network/awai/platform/HomeObjects.java", import.meta.url), "utf8");
  assert.match(adapter, /\.is24Hour\(tri\(s\.get\("is24Hour"\)\)\)/);
  assert.match(adapter, /putTri\(m, "is24Hour", d\.is24Hour\(\)\.orElse\("unknown"\)\)/);
  assert.match(host, /HomeObjects\.deviceWire\(HomeObjects\.device\(device\)\)\.entrySet\(\)\)o\.put\(f\.getKey\(\),f\.getValue\(\)\)/);
  assert.match(host, /device\.put\("is24Hour",android\.text\.format\.DateFormat\.is24HourFormat\(HostActivity\.this\)\)/);
  assert.match(host, /Intent\.ACTION_TIMEZONE_CHANGED\);tf\.addAction\(Intent\.ACTION_TIME_CHANGED\)/);
  assert.match(host, /new Event\('awai:time'\)/);
});

// AWAI-4358 D45: the Next event card ran the time and the title together ("12/9, 11:18 PM Title"); the title now
// has its own line and the time is a <time> below it.
test("Next event card shows the title and the time on separate lines", () => {
  const src = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");
  assert.match(src, /<span className="ah-agenda-title">\{nextEvent\.title\}<\/span>/);
  assert.match(src, /<time className="ah-small" dateTime=/);
  assert.doesNotMatch(src, /\.format\(new Date\(nextEvent\.at\)\)\}\s+\$\{nextEvent\.title\}/);
  const css = fs.readFileSync(new URL("../agent-home.css", import.meta.url), "utf8");
  assert.match(css, /\.ah-agenda-title \{[^}]*overflow-wrap:anywhere/);
  assert.match(css, /\.ah-root \.ah-agenda \{ min-block-size:auto; \}/);
  // D51: a 160-character title is clamped to two lines on the glance card.
  assert.match(css, /\.ah-agenda-title \{[^}]*-webkit-line-clamp:2; -webkit-box-orient:vertical; \}/);
});

test("Next event time follows the 24-hour setting like the clock (AWAI-4358 D48)", async () => {
  const { formatEventTime } = await import("../src/engine.ts");
  const at = new Date(2026, 11, 10, 1, 55);
  assert.equal(formatEventTime(at, "en-US", "true"), "12/10, 01:55");
  assert.equal(formatEventTime(at, "en-US", "false"), "12/10, 1:55 AM");
  assert.doesNotMatch(formatEventTime(at, "ja-JP", "true"), /午前|午後/);
  const home = fs.readFileSync(new URL("../src/AgentHome.tsx", import.meta.url), "utf8");
  assert.match(home, /formatEventTime\(new Date\(nextEvent\.at\), t\.locale, d\.is24Hour\)/);
});

// AWAI-168: at Android font size 150 % the session Home kept its text size on WebView 157. HostActivity leaves the text
// zoom alone from WebView 146 on, and there only rem follows the system font size.
test("text sizes are never fixed in px, so they follow the Android font size", () => {
  const css = fs.readFileSync(new URL("../agent-home.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.deepEqual([...css.matchAll(/font(?:-size)?:[^;}]*\dpx[^;}]*/g)].map((m) => m[0]), []);
});
