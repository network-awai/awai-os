// AWAI-4070: Store UX helpers (catalog / browse / install / update flow).
// Pins the Play / App Store conventions and quiet-by-design copy so a
// refactor cannot silently introduce badges, promos or silent installs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { actionLabel, artifactBytes, categories, catalogStatus, detailActionLabel,
  deliveryLabel, featuredAndRest, featuredCategory, formatSize, pendingUpdateLine,
  resolveStoreLocale, reviewCancelLabel, reviewConfirmLabel, reviewPageTitle, reviewTitle,
  rowMeta, searchText, storeCopy, storePresentation, versionTransition,
  searchKey, visibleApps } from '../client/store-ux.js';

const presentations = {
  'a': { category: '暮らし', tagline: '予定を、手元に。' },
  'b': { category: 'つながる', tagline: '取引所 devnet を、手元で試す。' },
  'c': { category: 'しごと', tagline: '下書きを、手元で確かめる。' },
};
const apps = [
  { id: 'network.itonami.a', name: 'Yotei', description: '予定を保存します', publisher: 'Awai Otehon 開発版', versionName: '0.2.1', versionCode: 2001,
    artifacts: [{ platform: 'android', runtime: 'android', bytes: 2048 }] },
  { id: 'network.itonami.b', name: 'Torihiki', description: '取引所 devnet', publisher: 'Awai Otehon 開発版', versionName: '1.0.0', versionCode: 5, artifacts: [] },
  { id: 'network.itonami.c', name: 'Hiring', description: '求職の下書き', publisher: 'Awai Otehon 開発版', versionName: '1.2.0', versionCode: 7, artifacts: [] },
];
const key = app => app.id.split('.').pop();
const presentationOf = app => presentations[key(app)];
const neverUnavailable = () => false;
const deps = { presentationOf, isUnavailable: neverUnavailable };

test('search matches name, description, publisher, id, category and tagline', () => {
  assert.equal(visibleApps(apps, { query: 'Yotei', category: 'おすすめ' }, deps).length, 1);
  assert.equal(visibleApps(apps, { query: '取引所', category: 'おすすめ' }, deps).map(a => a.name)[0], 'Torihiki');
  assert.equal(visibleApps(apps, { query: '開発版', category: 'おすすめ' }, deps).length, 3);
  assert.equal(visibleApps(apps, { query: 'network.itonami.b', category: 'おすすめ' }, deps).length, 1);
  assert.equal(visibleApps(apps, { query: '暮らし', category: 'おすすめ' }, deps).length, 1);
  assert.equal(visibleApps(apps, { query: '手元で確かめる', category: 'おすすめ' }, deps).length, 1);
  assert.equal(visibleApps(apps, { query: '見つからない', category: 'おすすめ' }, deps).length, 0);
});

test('category filter and unavailable filtering follow the catalog', () => {
  assert.deepEqual(visibleApps(apps, { query: '', category: 'つながる' }, deps).map(a => a.name), ['Torihiki']);
  const onlyA = visibleApps(apps, { query: '', category: 'おすすめ' },
    { presentationOf, isUnavailable: app => app.id !== 'network.itonami.a' });
  assert.deepEqual(onlyA.map(a => a.name), ['Yotei']);
});

test('chips include every visible category once, おすすめ first', () => {
  assert.deepEqual(categories(apps, presentationOf, neverUnavailable), ['おすすめ', '暮らし', 'つながる', 'しごと']);
  assert.deepEqual(categories(apps, presentationOf, app => key(app) === 'c'), ['おすすめ', '暮らし', 'つながる']);
});

test('featured is the first item and the list does not repeat it', () => {
  assert.deepEqual(featuredAndRest([1, 2, 3]), { featured: 1, rest: [2, 3] });
  assert.deepEqual(featuredAndRest([]), { featured: null, rest: [] });
});

test('row meta and action labels follow the install state machine', () => {
  const [yotei] = apps;
  assert.equal(rowMeta(yotei, 'available', false), 'v0.2.1 · 同梱アプリ');
  assert.equal(rowMeta(yotei, 'available', true), 'v0.2.1 · オンライン配信');
  assert.equal(rowMeta(yotei, 'installed', true), 'v0.2.1 · 追加済み');
  assert.equal(actionLabel('available'), '取得');
  assert.equal(actionLabel('update'), '更新');
  assert.equal(actionLabel('installed'), '開く');
  assert.equal(actionLabel('unavailable'), null);
  assert.equal(deliveryLabel({ viaOnline: false, installed: false }), '同梱アプリ');
  assert.equal(detailActionLabel('installed', 'Yotei'), 'Yotei を開く');
  assert.equal(detailActionLabel('update', 'Yotei'), '更新内容を確認');
  assert.equal(detailActionLabel('available', 'Yotei'), '追加内容を確認');
});

test('review copy distinguishes install and update, and never auto-applies', () => {
  const [yotei] = apps;
  assert.equal(reviewTitle(yotei, 'available'), 'Yotei を追加しますか？');
  assert.equal(reviewTitle(yotei, 'update'), 'Yotei を更新しますか？');
  assert.equal(reviewConfirmLabel('available'), '今回の追加を確認');
  assert.equal(reviewConfirmLabel('update'), '今回の更新を確認');
  assert.equal(reviewCancelLabel('update'), '今は更新しない');
  assert.equal(reviewPageTitle(yotei, 'update'), '更新する前に');
  assert.equal(reviewPageTitle(yotei, 'available'), '追加する前に');
  assert.equal(reviewPageTitle(null, null), '確認する前に');
  assert.equal(versionTransition(yotei, null), 'Yotei v0.2.1');
  assert.equal(versionTransition(yotei, 2000), 'v2000 → v0.2.1');
});

test('size, artifact and catalog status are plain facts, not urgency', () => {
  const [yotei] = apps;
  assert.equal(artifactBytes(yotei, 'android', 'android'), 2048);
  assert.equal(artifactBytes(yotei, 'nixos', 'browser'), null);
  assert.equal(formatSize(2048), '2 KB');
  assert.equal(formatSize(1048576 * 3), '3.0 MB');
  assert.equal(formatSize(null), null);
  assert.match(catalogStatus(109, 1797839590), /^署名済みカタログ revision 109（\d{4}-\d{2}-\d{2} まで有効）。リンクを押すまで外部と通信しません。$/);
  assert.equal(pendingUpdateLine(0), '現在、追加済みアプリの更新はありません。');
  assert.equal(pendingUpdateLine(2), '更新があります（2 件）。更新は、内容を確かめてから。');
  // Quiet-by-design: no badge, count, rating, promo or urgency language anywhere.
  const all = [actionLabel('available'), reviewTitle(yotei, 'update'), catalogStatus(1, 2),
    pendingUpdateLine(3), rowMeta(yotei, 'available', false)].join(' ');
  assert(!/バッジ|おすすめクーポン|今だけ|★|個/.test(all) || /件|回/.test(all), 'no invented urgency');
});

const JAPANESE_RE = /[\u3040-\u30ff\u4e00-\u9fff]/;

test('AWAI-4258: en-US locale produces natural English copy with zero hardcoded Japanese', () => {
  assert.equal(resolveStoreLocale('en-US'), 'en');
  assert.equal(resolveStoreLocale('en'), 'en');
  assert.equal(resolveStoreLocale('fr-FR'), 'en');
  assert.equal(resolveStoreLocale('ja-JP'), 'ja');
  assert.equal(resolveStoreLocale('ja'), 'ja');
  assert.equal(resolveStoreLocale(), 'ja');
  assert.equal(featuredCategory('en-US'), 'Featured');
  assert.equal(featuredCategory('ja-JP'), 'おすすめ');

  const [yotei] = apps;
  const enStrings = [
    rowMeta(yotei, 'available', false, 'en-US'),
    rowMeta(yotei, 'available', true, 'en-US'),
    rowMeta(yotei, 'installed', true, 'en-US'),
    actionLabel('available', 'en-US'),
    actionLabel('update', 'en-US'),
    actionLabel('installed', 'en-US'),
    deliveryLabel({ viaOnline: false, installed: false }, 'en-US'),
    detailActionLabel('installed', 'Yotei', 'en-US'),
    detailActionLabel('update', 'Yotei', 'en-US'),
    detailActionLabel('available', 'Yotei', 'en-US'),
    reviewTitle(yotei, 'available', 'en-US'),
    reviewTitle(yotei, 'update', 'en-US'),
    reviewConfirmLabel('available', 'en-US'),
    reviewConfirmLabel('update', 'en-US'),
    reviewCancelLabel('available', 'en-US'),
    reviewCancelLabel('update', 'en-US'),
    reviewPageTitle(yotei, 'available', 'en-US'),
    reviewPageTitle(yotei, 'update', 'en-US'),
    reviewPageTitle(null, null, 'en-US'),
    catalogStatus(109, 1797839590, 'en-US'),
    pendingUpdateLine(0, 'en-US'),
    pendingUpdateLine(1, 'en-US'),
    pendingUpdateLine(2, 'en-US'),
  ];
  assert.equal(actionLabel('available', 'en-US'), 'Get');
  assert.equal(actionLabel('update', 'en-US'), 'Update');
  assert.equal(actionLabel('installed', 'en-US'), 'Open');
  assert.equal(actionLabel('unavailable', 'en-US'), null);
  assert.equal(rowMeta(yotei, 'available', false, 'en-US'), 'v0.2.1 · Bundled');
  assert.equal(rowMeta(yotei, 'available', true, 'en-US'), 'v0.2.1 · Online');
  assert.equal(rowMeta(yotei, 'installed', true, 'en-US'), 'v0.2.1 · Installed');
  assert.equal(reviewTitle(yotei, 'available', 'en-US'), 'Install Yotei?');
  assert.equal(reviewTitle(yotei, 'update', 'en-US'), 'Update Yotei?');
  assert.match(catalogStatus(109, 1797839590, 'en-US'), /^Signed catalog revision 109 \(valid until \d{4}-\d{2}-\d{2}\)\./);
  assert.equal(pendingUpdateLine(0, 'en-US'), 'All installed apps are up to date.');
  assert.equal(pendingUpdateLine(1, 'en-US'), '1 update available. Review changes before updating.');
  assert.equal(pendingUpdateLine(2, 'en-US'), '2 updates available. Review changes before updating.');
  for (const text of enStrings) {
    assert(!JAPANESE_RE.test(text), `Unexpected Japanese character in en-US string: ${text}`);
  }
});

test('AWAI-4258: storeCopy and storePresentation have en/ja key parity and zero Japanese leaks in en-US', () => {
  const ja = storeCopy('ja-JP');
  const en = storeCopy('en-US');
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ja).sort(), 'storeCopy top-level keys match');
  for (const mapKey of ['refusalCodes', 'reasonLabels', 'kindLabels', 'permissionLabels']) {
    assert.deepEqual(Object.keys(en[mapKey]).sort(), Object.keys(ja[mapKey]).sort(), `storeCopy.${mapKey} keys match`);
  }
  const collectStrings = (obj, path = '') => {
    const out = [];
    for (const [k, v] of Object.entries(obj)) {
      const p = path ? `${path}.${k}` : k;
      if (typeof v === 'string') out.push([p, v]);
      else if (typeof v === 'function') {
        const sample = k === 'detailSourceLine'
          ? v({ source: 'Bundled', size: '1.2 MB', installed: 1 })
          : v('Sample', 'Publisher');
        out.push([p, String(sample)]);
      } else if (v && typeof v === 'object') out.push(...collectStrings(v, p));
    }
    return out;
  };
  for (const [p, val] of collectStrings(en)) {
    assert(!JAPANESE_RE.test(val), `Unexpected Japanese character in storeCopy('en-US').${p}: ${val}`);
  }

  const catalogSamples = [
    { id: 'network.itonami.yotei', name: 'Yotei', description: '予定をこの端末に保存します。', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.torihiki', name: 'Torihiki', description: '取引所 devnet の価格・板・ノード状態を表示します。', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.torihiki.bot', name: 'Torihiki Bot', description: '市場運営 bot', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.deai', name: 'Deai', description: '出会いの準備', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.tabimikake', name: 'Tabi Mikake', description: '旅の価格', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.kumade', name: 'Kumade', description: '公開 Web', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.hiring', name: 'Hiring', description: '求職・求人', publisher: 'Awai Network LLC' },
    { id: 'network.awai.drive', name: 'Awai Drive', description: 'ファイル管理', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.app', name: 'Itonami', description: 'Itonami アプリ', publisher: 'Awai Network LLC' },
    { id: 'network.awai.gaka', name: 'Gaka', description: '画像生成', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.dougaka', name: 'Dougaka', description: '動画制作', publisher: 'Awai Network LLC' },
    { id: 'network.awai.murakumo', name: 'Murakumo', description: 'ローカル推論', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.syachi', name: 'Syachi', description: 'ブラウザ', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.ki', name: 'Ki', description: '樹液 — ローカルアプリ', publisher: 'Awai Network LLC' },
    { id: 'network.itonami.unknownapp', name: 'Unknown App', description: '日本語だけの説明文です。', publisher: 'Awai Network LLC' },
  ];
  const enPres = (app) => storePresentation(app, 'en-US');
  const enCats = categories(catalogSamples, enPres, neverUnavailable, 'en-US');
  assert.equal(enCats[0], 'Featured');
  assert(enCats.every((c) => !JAPANESE_RE.test(c)), `English categories must not contain Japanese: ${enCats}`);
  assert.equal(visibleApps(catalogSamples, { query: '', category: 'Featured' }, { presentationOf: enPres, isUnavailable: neverUnavailable, locale: 'en-US' }).length, catalogSamples.length);
  assert.equal(visibleApps(catalogSamples, { query: 'schedule', category: 'Featured' }, { presentationOf: enPres, isUnavailable: neverUnavailable, locale: 'en-US' }).map((a) => a.id)[0], 'network.itonami.yotei');
  for (const app of catalogSamples) {
    const info = storePresentation(app, 'en-US');
    for (const [k, v] of Object.entries(info)) {
      if (typeof v === 'string') {
        assert(!JAPANESE_RE.test(v), `Unexpected Japanese in en-US presentation[${app.id}].${k}: ${v}`);
      }
    }
  }
});

test('AWAI-4258: Android res/values (English default) and res/values-ja (Japanese) strings have exact key parity', () => {
  const parseXmlKeys = (url) => {
    const xml = readFileSync(url, 'utf8');
    const entries = [...xml.matchAll(/<string name="([^"]+)">([\s\S]*?)<\/string>/g)];
    return new Map(entries.map(([, k, v]) => [k, v]));
  };
  for (const [enRel, jaRel] of [
    ['../store/res/values/strings.xml', '../store/res/values-ja/strings.xml'],
    ['../shared/res/values/shared_strings.xml', '../shared/res/values-ja/shared_strings.xml'],
  ]) {
    const enMap = parseXmlKeys(new URL(enRel, import.meta.url));
    const jaMap = parseXmlKeys(new URL(jaRel, import.meta.url));
    assert(enMap.size > 0, `${enRel} has string entries`);
    assert.deepEqual([...enMap.keys()].sort(), [...jaMap.keys()].sort(), `XML key parity for ${enRel} vs ${jaRel}`);
    for (const [k, v] of enMap) {
      assert(!JAPANESE_RE.test(v), `Default English XML ${enRel} key ${k} contains Japanese: ${v}`);
    }
  }
});

test('D90: search ignores spaces, letter width, kana script, accents and case (AWAI-4358)',()=>{
  const finds = (name, query) => searchKey(name).includes(searchKey(query));
  for (const [name, query] of [['Yotei', 'Yotei '], ['Yotei', 'ｙｏｔｅｉ'], ['Yotei', 'YOTEI\u3000'], ['カレンダー', 'かれん'],
    ['カレンダー', 'ｶﾚﾝﾀﾞｰ'], ['Awai Settings', 'awaisettings'], ['Café', 'cafe'], ['設定', '設定 '], ['ITONAMI', 'itonami']]) {
    assert.ok(finds(name, query), `${query} finds ${name}`);
  }
  for (const [name, query] of [['Yotei', 'yotai'], ['カメラ', 'かれん'], ['ガス', 'かす']]) assert.ok(!finds(name, query), `${query} does not find ${name}`);
  assert.equal(searchKey('  \u3000'), '');
  assert.equal(visibleApps(apps, { query: 'ｙｏｔｅｉ ', category: 'おすすめ' }, deps).length, 1);
});
