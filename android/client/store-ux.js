// AWAI-4070 / AWAI-4258: pure Store UX & i18n helpers for the catalog / browse / install / update flow.
//
// Conventions referenced:
// - Google Play: top search (name + developer + category), category chips,
//   an install/update/open action on each row, a detail page with version,
//   developer and size.
// - App Store: a quiet single featured item (no autoplay, no rotation), a
//   plain list below, and a per-app update action.
// - Quiet-by-design (Awai Setup 241:3 flow): no badge counts, no promo or
//   urgency copy, no rating stars (the catalog carries no rating data —
//   none is invented), no silent installs, tonal actions, text over color,
//   and nothing leaves the device until the user confirms on the review
//   screen. These helpers stay DOM-free so node tests can pin the copy and
//   the filtering without a browser.

export const FEATURED = 'おすすめ';
export const FEATURED_EN = 'Featured';

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u4e00-\u9fff]/;

// Resolves a BCP-47 locale tag to 'en' or 'ja'.
// Omitted/empty defaults to 'ja' for backward compatibility with direct helper callers;
// non-Japanese tags (such as 'en-US' or 'fr-FR') resolve to 'en' matching Android's values/strings.xml default.
export function resolveStoreLocale(locale) {
  if (typeof locale !== 'string' || !locale.trim()) return 'ja';
  return locale.trim().toLowerCase().startsWith('ja') ? 'ja' : 'en';
}

export function featuredCategory(locale = 'ja') {
  return resolveStoreLocale(locale) === 'en' ? FEATURED_EN : FEATURED;
}

export function isFeaturedCategory(category, locale = 'ja') {
  return category === featuredCategory(locale) || category === FEATURED || category === FEATURED_EN;
}

export function searchText(app, presentation) {
  return [app.name, app.description, app.publisher, app.id,
    presentation?.category, presentation?.tagline, presentation?.about]
    .filter((x) => typeof x === 'string' && x.length)
    .join(' ')
    .toLocaleLowerCase();
}

/** AWAI-4358 D90: the form in which a search and a name are compared. People type a space after the word (Android keyboards
 *  add one after a suggestion), full-width letters, or hiragana for a katakana name, and none of those matched. Case folding
 *  does not follow the locale: in Turkish "I" would become "ı". */
export function searchKey(text) {
  return String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFKC').toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/\s+/g, '');
}

export function visibleApps(apps, { query = '', category = FEATURED } = {}, { presentationOf, isUnavailable, locale = 'ja' }) {
  const q = searchKey(query);
  return apps.filter((app) => !isUnavailable(app)
    && (isFeaturedCategory(category, locale) || presentationOf(app).category === category)
    && searchKey(searchText(app, presentationOf(app))).includes(q));
}

export function categories(apps, presentationOf, isUnavailable, locale = 'ja') {
  const ordered = [featuredCategory(locale)];
  for (const app of apps) {
    if (isUnavailable(app)) continue;
    const category = presentationOf(app).category;
    if (typeof category === 'string' && category && !ordered.includes(category)) ordered.push(category);
  }
  return ordered;
}

// Featured is the first filtered app; the list below excludes it so the
// App Store / Play "first item is featured, then a plain list" shape does
// not duplicate an entry.
export function featuredAndRest(apps) {
  return apps.length ? { featured: apps[0], rest: apps.slice(1) } : { featured: null, rest: [] };
}

export function deliveryLabel({ viaOnline, installed }, locale = 'ja') {
  const lang = resolveStoreLocale(locale);
  if (lang === 'en') {
    if (installed) return 'Installed';
    return viaOnline ? 'Online' : 'Bundled';
  }
  if (installed) return '追加済み';
  return viaOnline ? 'オンライン配信' : '同梱アプリ';
}

export function rowMeta(app, state, viaOnline, locale = 'ja') {
  return `v${app.versionName} · ${deliveryLabel({ viaOnline, installed: state === 'installed' }, locale)}`;
}

export function actionLabel(state, locale = 'ja') {
  const lang = resolveStoreLocale(locale);
  if (lang === 'en') {
    switch (state) {
      case 'installed': return 'Open';
      case 'update': return 'Update';
      case 'available': return 'Get';
      case 'unavailable': return null;
      default: return 'Get';
    }
  }
  switch (state) {
    case 'installed': return '開く';
    case 'update': return '更新';
    case 'available': return '取得';
    case 'unavailable': return null;
    default: return '取得';
  }
}

export function detailActionLabel(state, appName, locale = 'ja') {
  const lang = resolveStoreLocale(locale);
  if (lang === 'en') {
    switch (state) {
      case 'installed': return `Open ${appName}`;
      case 'update': return 'Review update';
      case 'unavailable': return null;
      default: return 'Review install';
    }
  }
  switch (state) {
    case 'installed': return `${appName} を開く`;
    case 'update': return '更新内容を確認';
    case 'unavailable': return null;
    default: return '追加内容を確認';
  }
}

export function reviewTitle(app, state, locale = 'ja') {
  const lang = resolveStoreLocale(locale);
  if (lang === 'en') {
    return state === 'update' ? `Update ${app.name}?` : `Install ${app.name}?`;
  }
  return state === 'update' ? `${app.name} を更新しますか？` : `${app.name} を追加しますか？`;
}

export function reviewConfirmLabel(state, locale = 'ja') {
  const lang = resolveStoreLocale(locale);
  if (lang === 'en') {
    return state === 'update' ? 'Confirm this update' : 'Confirm this install';
  }
  return state === 'update' ? '今回の更新を確認' : '今回の追加を確認';
}

export function reviewCancelLabel(state, locale = 'ja') {
  const lang = resolveStoreLocale(locale);
  if (lang === 'en') {
    return state === 'update' ? 'Don’t update now' : 'Don’t install now';
  }
  return state === 'update' ? '今は更新しない' : '今は追加しない';
}

export function reviewPageTitle(app, state, locale = 'ja') {
  const lang = resolveStoreLocale(locale);
  if (lang === 'en') {
    if (!app) return 'Before you confirm';
    return state === 'update' ? 'Before updating' : 'Before installing';
  }
  if (!app) return '確認する前に';
  return state === 'update' ? '更新する前に' : '追加する前に';
}

export function versionTransition(app, installedVersion) {
  return installedVersion == null
    ? `${app.name} v${app.versionName}`
    : `v${installedVersion} → v${app.versionName}`;
}

export function artifactBytes(app, platform, runtime) {
  const artifact = (app.artifacts || []).find(
    (a) => a.platform === platform && a.runtime === runtime);
  return artifact?.bytes ?? null;
}

export function formatSize(bytes) {
  if (bytes == null) return null;
  return bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function catalogStatus(revision, expiresAt, locale = 'ja') {
  const date = new Date(expiresAt * 1000).toISOString().slice(0, 10);
  if (resolveStoreLocale(locale) === 'en') {
    return `Signed catalog revision ${revision} (valid until ${date}). No network requests are made until you choose an action.`;
  }
  return `署名済みカタログ revision ${revision}（${date} まで有効）。リンクを押すまで外部と通信しません。`;
}

export function pendingUpdateLine(count, locale = 'ja') {
  if (resolveStoreLocale(locale) === 'en') {
    if (!count) return 'All installed apps are up to date.';
    return count === 1
      ? '1 update available. Review changes before updating.'
      : `${count} updates available. Review changes before updating.`;
  }
  return count ? `更新があります（${count} 件）。更新は、内容を確かめてから。`
    : '現在、追加済みアプリの更新はありません。';
}

// AWAI-3502: Tauri v3 itonami apps that keep everything on the device (android/local-apps.json).
export const LOCAL_APPS = new Set([
  'network.itonami.ki', 'network.itonami.hakkou', 'network.itonami.koke', 'network.itonami.openossekai',
  'network.itonami.otakiage', 'network.itonami.seibutsu', 'network.itonami.shinka', 'network.itonami.kabi',
  'network.itonami.kinoko', 'network.itonami.kobo', 'network.itonami.saikin', 'network.itonami.kiyome',
  'network.itonami.omikuji', 'network.itonami.moldallergy', 'network.itonami.explorer', 'network.itonami.organismviz',
  'network.itonami.icc', 'network.itonami.abaki', 'network.itonami.hibiki', 'network.itonami.wakai',
  'network.itonami.tawami', 'network.itonami.yudane', 'network.itonami.minori', 'network.itonami.torifune',
  'network.itonami.hiramekietz', 'network.itonami.umisachi', 'network.itonami.tomoshibi', 'network.itonami.tsumugi',
  'network.itonami.shirohan', 'network.itonami.paymentdrafts', 'network.itonami.securitiesdrafts',
  'network.itonami.publicfunds',
]);

const PRESENTATIONS_JA = {
  'network.itonami.yotei': {
    icon: 'calendar', category: '暮らし', tagline: '予定を、手元に。',
    lead: '大切な時間を、自分のペースで。予定の作成・表示はこの端末で。',
    badge: '端末内で使える', previewCaption: '予定を作成・表示',
    previewText: '自分の予定を、この端末に保存します。',
    sends: '外部への送信なし',
    sendsOnline: '配信先に IP・要求 URL 等（予定・連絡先は送信なし）',
    note: '予定・連絡先は送信しません。同期や遠隔推論の許可は含みません。',
    libraryNote: '同期先は未設定です。予定は外部に送信されていません。',
    updateNote: '予定データを保持して更新します。',
  },
  'network.itonami.torihiki': {
    icon: 'cloud', category: 'つながる', tagline: '取引所 devnet を、手元で試す。',
    lead: 'devnet の価格と板を表示し、端末の鍵で署名して devnet に発注できます。実際の資産は扱いません。',
    badge: 'devnet・デモ専用', previewCaption: '価格・板・発注',
    previewText: '通信のたびに確認画面が開き、拒否すると何も送信しません。',
    sends: '追加時の送信なし。使用時は devnet ノードへ読み取り要求と、署名した devnet 取引（口座番号・公開鍵・注文内容。毎回確認）',
    sendsOnline: '配信先に IP・要求 URL 等。使用時は devnet ノードへ読み取り要求と、署名した devnet 取引（毎回確認）',
    note: '実際の資産は扱いません。鍵の秘密部分は端末から出しません。通信は毎回確認し、拒否すると送信しません。',
    libraryNote: 'devnet ノードへの通信は、毎回確認します。',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.itonami.torihiki.bot': {
    icon: 'apps', category: 'しごと', tagline: '市場運営 bot を、見守る。',
    lead: 'Torihiki の市場運営 bot（ISIC 6611）の profile と稼働状況、devnet の価格と板を読み取り専用で表示します。発注・鍵・入出金はありません。',
    badge: '読み取り専用・devnet', previewCaption: 'bot・価格・板',
    previewText: '通信のたびに確認画面が開き、拒否すると何も送信しません。',
    sends: '追加時の送信なし。使用時は bot 一覧・活動記録（bots.itonami.cloud）と devnet ノードへの読み取り要求のみ（毎回確認）',
    sendsOnline: '配信先に IP・要求 URL 等。使用時は bot 一覧と devnet ノードへの読み取り要求のみ（毎回確認）',
    note: '発注・署名・入出金・bot の起動はできません。通信は毎回確認し、拒否すると送信しません。',
    libraryNote: 'bot 一覧と devnet ノードへの通信は、毎回確認します。',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.itonami.deai': {
    icon: 'apps', category: '暮らし', tagline: '出会いの準備を、手元で。',
    lead: 'プロフィールの下書きを作り、自分で入力した候補を関心ごとの重なりで並べて、その理由を示します。すべてこの端末の中で行います。',
    badge: '端末内で使える', previewCaption: 'プロフィール・候補の並び順',
    previewText: '候補はあなたがこの端末で入力したものだけです。誰にも送信されず、ほかの利用者の情報は使いません。',
    sends: '外部への送信なし',
    sendsOnline: '配信先に IP・要求 URL 等（プロフィール・候補は送信なし）',
    note: '利用者どうしの連絡はまだ提供していません。外部への送信や遠隔推論はなく、ネットワークの権限もありません。',
    libraryNote: '外部への送信はありません。',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.itonami.tabimikake': {
    icon: 'apps', category: '暮らし', tagline: '旅の価格を、手元で比べる。',
    lead: '航空券と宿の価格を、この端末で比べます。並び順は価格だけで、報酬のあるリンクには広告と表示します。予約・支払いは予約先のサイトで行い、このアプリは予約しません。',
    badge: '端末内で使える・架空データ', previewCaption: '比較・監視',
    previewText: 'この版は架空のデータだけを使います。値下がりの監視の条件は、この端末にだけ保存します。',
    sends: '外部への送信なし',
    sendsOnline: '配信先に IP・要求 URL 等（検索条件・監視の条件は送信なし）',
    note: '予約・支払い・個人情報の入力はしません。外部への送信はなく、ネットワークの権限もありません。',
    libraryNote: '外部への送信はありません。',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.itonami.kumade': {
    icon: 'apps', category: 'しらべる', tagline: '公開 Web を、手元で読み解く。',
    lead: '貼り付けた HTML から本文・見出し・リンクを取り出し、snapshot としてこの端末に保存します。Common Crawl の過去のアーカイブを検索して取り込み、端末内の索引で検索できます。',
    badge: '通信は毎回確認', previewCaption: '抽出・アーカイブ・端末内の検索',
    previewText: '通信のたびに確認画面が開き、拒否すると何も送信しません。索引と検索は端末の中だけで行います。',
    sends: '追加時の送信なし。使用時は Common Crawl の索引（index.commoncrawl.org）と記録（data.commoncrawl.org）への読み取り要求のみ（毎回確認）',
    sendsOnline: '配信先に IP・要求 URL 等。使用時は Common Crawl への読み取り要求のみ（毎回確認）',
    note: '任意の URL の取得とクロールは、取得用サービスが止まっているため使えません。通信は毎回確認し、拒否すると送信しません。',
    libraryNote: 'Common Crawl への通信は、毎回確認します。',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.itonami.hiring': {
    icon: 'apps', category: 'しごと', tagline: '求職・求人の下書きを、手元で確かめる。',
    lead: 'bot が作った応募文と求人告知の下書きを、この端末で確かめます。本文が bot の記録と一致したときだけ承認でき、差し戻すときは理由を残します。応募・投稿・送信はしません。',
    badge: '端末内で使える・送信なし', previewCaption: '確認・承認・差し戻し',
    previewText: '下書きと本文は、この端末にだけ保存します。応募は自分で応募先に行います。',
    sends: '外部への送信なし',
    sendsOnline: '配信先に IP・要求 URL 等（下書き・応募の記録は送信なし）',
    note: '応募・投稿・メッセージの送信はしません。外部への送信はなく、ネットワークの権限もありません。',
    libraryNote: '外部への送信はありません。',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.awai.drive': {
    icon: 'cloud', category: '暮らし', tagline: 'ファイルを、手元で守る。',
    lead: 'Awai Drive でこの端末と AwaiFS のファイルを整理・管理します。',
    badge: '標準アプリ', previewCaption: 'ファイルと保管庫',
    previewText: 'ファイルはこの端末を中心に扱い、共有や同期は明示的な操作で行います。',
    sends: '追加時の送信なし',
    sendsOnline: '配信先に IP・要求 URL 等',
    note: '追加後の通信や権限は、アプリの説明を確認してください。',
    libraryNote: '',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.itonami.app': {
    icon: 'chat', category: '暮らし', tagline: 'Manimani と、日々の営みを。',
    lead: 'Itonami の bot 実行環境と Manimani との会話画面です。',
    badge: '標準アプリ', previewCaption: '会話と bot',
    previewText: 'Manimani や bot との対話と作業を、この端末で進めます。',
    sends: '追加時の送信なし',
    sendsOnline: '配信先に IP・要求 URL 等',
    note: '追加後の通信や権限は、アプリの説明を確認してください。',
    libraryNote: '',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.awai.gaka': {
    icon: 'apps', category: 'つくる', tagline: '画像を、手元でつくる。',
    lead: '端末内の推論や Murakumo と連携して画像を生成・編集します。',
    badge: '標準アプリ', previewCaption: '画像生成・編集',
    previewText: '生成した画像はこの端末に保存されます。',
    sends: '追加時の送信なし',
    sendsOnline: '配信先に IP・要求 URL 等',
    note: '追加後の通信や権限は、アプリの説明を確認してください。',
    libraryNote: '',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.itonami.dougaka': {
    icon: 'apps', category: 'つくる', tagline: '動画を、手元でつくる。',
    lead: '動画の編集と生成をこの端末で進めます。',
    badge: '標準アプリ', previewCaption: '動画制作',
    previewText: '編集した動画と素材はこの端末に保存されます。',
    sends: '追加時の送信なし',
    sendsOnline: '配信先に IP・要求 URL 等',
    note: '追加後の通信や権限は、アプリの説明を確認してください。',
    libraryNote: '',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.awai.murakumo': {
    icon: 'apps', category: 'しごと', tagline: 'ローカル推論を、手元に。',
    lead: '端末内のモデル管理とローカル推論を提供します。',
    badge: '標準アプリ', previewCaption: 'ローカル推論',
    previewText: '許可されたアプリからの推論要求をこの端末で処理します。',
    sends: '追加時の送信なし',
    sendsOnline: '配信先に IP・要求 URL 等',
    note: '追加後の通信や権限は、アプリの説明を確認してください。',
    libraryNote: '',
    updateNote: '更新内容を確認してから追加します。',
  },
  'network.itonami.syachi': {
    icon: 'apps', category: 'しらべる', tagline: 'Web を、静かにひらく。',
    lead: 'Awai OS 向けのブラウザです。',
    badge: '標準アプリ', previewCaption: 'Web 閲覧',
    previewText: '閲覧履歴や設定はこの端末で管理します。',
    sends: '追加時の送信なし',
    sendsOnline: '配信先に IP・要求 URL 等',
    note: '追加後の通信や権限は、アプリの説明を確認してください。',
    libraryNote: '',
    updateNote: '更新内容を確認してから追加します。',
  },
};

const PRESENTATIONS_EN = {
  'network.itonami.yotei': {
    icon: 'calendar', category: 'Daily life', tagline: 'Keep your schedule on your device.',
    lead: 'Manage your time at your own pace. Create and view events locally on this device.',
    about: 'Stores your schedule on this device. No external data transfer, cloud sync, or push notifications.',
    badge: 'On-device', previewCaption: 'Create & view events',
    previewText: 'Your events stay stored privately on this device.',
    sends: 'No external data sent',
    sendsOnline: 'IP address and request URL sent to the download host (events and contacts are never sent)',
    note: 'Events and contacts are never sent. No sync or remote inference permissions are included.',
    libraryNote: 'No sync destination is configured. Events stay on this device.',
    updateNote: 'Updates while keeping your saved events.',
  },
  'network.itonami.torihiki': {
    icon: 'cloud', category: 'Connect', tagline: 'Try the exchange devnet from your device.',
    lead: 'View devnet prices and order books, sign with a device key, and place devnet orders. No real assets are handled.',
    about: 'Shows devnet prices, order book, and node status, and lets you sign devnet orders with a device key. Demo/devnet only with no real assets. Every network request asks for confirmation.',
    badge: 'Devnet · Demo only', previewCaption: 'Prices · Order book · Orders',
    previewText: 'A confirmation screen opens before each request. Declining sends nothing.',
    sends: 'Nothing sent on install. During use: read requests and signed devnet orders to the devnet node (account ID, public key, order details; confirmed each time)',
    sendsOnline: 'IP address and request URL sent to the download host. During use: read requests and signed devnet orders to the devnet node (confirmed each time)',
    note: 'No real assets are handled. Private keys never leave this device. Every request asks for confirmation and declining sends nothing.',
    libraryNote: 'Connections to the devnet node ask for confirmation each time.',
    updateNote: 'Review update details before installing.',
  },
  'network.itonami.torihiki.bot': {
    icon: 'apps', category: 'Work', tagline: 'Monitor the market-operations bot.',
    lead: 'Read-only view of the Torihiki market-operations bot (ISIC 6611) profile, status, and devnet prices and order book. No orders, keys, or transfers.',
    about: 'Read-only viewer for the Torihiki market-operations bot (ISIC 6611) profile, status, and devnet market data. No order placement, signing, or transfers. Every request asks for confirmation.',
    badge: 'Read-only · Devnet', previewCaption: 'Bot · Prices · Order book',
    previewText: 'A confirmation screen opens before each request. Declining sends nothing.',
    sends: 'Nothing sent on install. During use: read-only requests to the bot directory (bots.itonami.cloud) and devnet node (confirmed each time)',
    sendsOnline: 'IP address and request URL sent to the download host. During use: read-only requests to the bot directory and devnet node (confirmed each time)',
    note: 'Cannot place orders, sign, transfer funds, or start bots. Every request asks for confirmation.',
    libraryNote: 'Connections to the bot directory and devnet node ask for confirmation each time.',
    updateNote: 'Review update details before installing.',
  },
  'network.itonami.deai': {
    icon: 'apps', category: 'Daily life', tagline: 'Prepare introductions locally.',
    lead: 'Draft your profile and sort candidates you entered by shared interests with clear reasons. Everything runs on this device.',
    about: 'Prepares profile drafts and ranks self-entered candidates by shared interests on this device. No external transfer, remote inference, or messaging.',
    badge: 'On-device', previewCaption: 'Profile & candidate ranking',
    previewText: 'Only candidates you enter on this device are used. Nothing is sent to anyone.',
    sends: 'No external data sent',
    sendsOnline: 'IP address and request URL sent to the download host (profiles and candidates are never sent)',
    note: 'Direct messaging is not included. No external transfer, remote inference, or network permission.',
    libraryNote: 'No external data is sent.',
    updateNote: 'Review update details before installing.',
  },
  'network.itonami.tabimikake': {
    icon: 'apps', category: 'Daily life', tagline: 'Compare travel prices locally.',
    lead: 'Compare flight and hotel prices on this device. Results are ordered strictly by price, and sponsored links are labeled. Booking and payment happen on the provider site.',
    about: 'Compares flight and lodging prices locally using sample data only. Does not book or process payments, and sends no data off-device.',
    badge: 'On-device · Sample data', previewCaption: 'Compare & watch',
    previewText: 'This build uses sample data only. Price-drop watch rules stay on this device.',
    sends: 'No external data sent',
    sendsOnline: 'IP address and request URL sent to the download host (searches and watch rules are never sent)',
    note: 'No bookings, payments, or personal details are collected. No external transfer or network permission.',
    libraryNote: 'No external data is sent.',
    updateNote: 'Review update details before installing.',
  },
  'network.itonami.kumade': {
    icon: 'apps', category: 'Research', tagline: 'Read and index public web pages locally.',
    lead: 'Extract text, headings, and links from pasted HTML and save snapshots on this device. Search Common Crawl archives and index them locally.',
    about: 'Extracts text and links from pasted HTML, searches Common Crawl archives with per-request consent, and indexes snapshots locally on this device.',
    badge: 'Confirmed per request', previewCaption: 'Extract · Archive · Local search',
    previewText: 'A confirmation screen opens before each request. Indexing and search stay on this device.',
    sends: 'Nothing sent on install. During use: read-only requests to Common Crawl index (index.commoncrawl.org) and data (data.commoncrawl.org), confirmed each time',
    sendsOnline: 'IP address and request URL sent to the download host. During use: read-only requests to Common Crawl (confirmed each time)',
    note: 'Arbitrary URL fetching and crawling are disabled. Every request asks for confirmation and declining sends nothing.',
    libraryNote: 'Connections to Common Crawl ask for confirmation each time.',
    updateNote: 'Review update details before installing.',
  },
  'network.itonami.hiring': {
    icon: 'apps', category: 'Work', tagline: 'Review job and application drafts locally.',
    lead: 'Review bot-prepared application and job posting drafts on this device. Approve only when the text matches the bot record, or return with a reason. Nothing is submitted or sent.',
    about: 'Reviews and approves or returns bot-prepared application and hiring drafts locally on this device. Never submits applications or sends messages.',
    badge: 'On-device · No network', previewCaption: 'Review · Approve · Return',
    previewText: 'Drafts and records stay on this device. Submit applications directly on your own.',
    sends: 'No external data sent',
    sendsOnline: 'IP address and request URL sent to the download host (drafts and records are never sent)',
    note: 'Does not submit applications, post listings, or send messages. No network permission.',
    libraryNote: 'No external data is sent.',
    updateNote: 'Review update details before installing.',
  },
  'network.awai.drive': {
    icon: 'cloud', category: 'Daily life', tagline: 'Keep your files under your control.',
    lead: 'Organize and manage your local files and AwaiFS storage in Awai Drive.',
    about: 'Awai Drive manages files on this device and AwaiFS storage with explicit user control.',
    badge: 'Standard app', previewCaption: 'Files & vault',
    previewText: 'Files stay centered on this device; sharing and sync happen only when you choose.',
    sends: 'Nothing sent on install',
    sendsOnline: 'IP address and request URL sent to the download host',
    note: 'Review the app details for permissions and any network features used after install.',
    libraryNote: '',
    updateNote: 'Review update details before installing.',
  },
  'network.itonami.app': {
    icon: 'chat', category: 'Daily life', tagline: 'Daily work with Manimani and your bots.',
    lead: 'The Itonami bot runtime and conversation workspace with Manimani.',
    about: 'Itonami provides the bot runtime and conversation interface with Manimani on Awai OS.',
    badge: 'Standard app', previewCaption: 'Conversation & bots',
    previewText: 'Converse with Manimani and manage your bots from this device.',
    sends: 'Nothing sent on install',
    sendsOnline: 'IP address and request URL sent to the download host',
    note: 'Review the app details for permissions and any network features used after install.',
    libraryNote: '',
    updateNote: 'Review update details before installing.',
  },
  'network.awai.gaka': {
    icon: 'apps', category: 'Create', tagline: 'Create images on your device.',
    lead: 'Generate and edit images locally with on-device inference and Murakumo.',
    about: 'Gaka creates and edits images on this device using local inference and Murakumo.',
    badge: 'Standard app', previewCaption: 'Image creation',
    previewText: 'Generated images are saved directly on this device.',
    sends: 'Nothing sent on install',
    sendsOnline: 'IP address and request URL sent to the download host',
    note: 'Review the app details for permissions and any network features used after install.',
    libraryNote: '',
    updateNote: 'Review update details before installing.',
  },
  'network.itonami.dougaka': {
    icon: 'apps', category: 'Create', tagline: 'Create videos on your device.',
    lead: 'Edit and generate video projects locally on this device.',
    about: 'Dougaka creates and edits video projects locally on this device.',
    badge: 'Standard app', previewCaption: 'Video creation',
    previewText: 'Video projects and assets stay stored on this device.',
    sends: 'Nothing sent on install',
    sendsOnline: 'IP address and request URL sent to the download host',
    note: 'Review the app details for permissions and any network features used after install.',
    libraryNote: '',
    updateNote: 'Review update details before installing.',
  },
  'network.awai.murakumo': {
    icon: 'apps', category: 'Work', tagline: 'Local inference on your device.',
    lead: 'Manage local AI models and serve on-device inference for approved apps.',
    about: 'Murakumo manages local models and serves on-device inference to authorized Awai apps.',
    badge: 'Standard app', previewCaption: 'Local inference',
    previewText: 'Handles inference requests from authorized apps locally on this device.',
    sends: 'Nothing sent on install',
    sendsOnline: 'IP address and request URL sent to the download host',
    note: 'Review the app details for permissions and any network features used after install.',
    libraryNote: '',
    updateNote: 'Review update details before installing.',
  },
  'network.itonami.syachi': {
    icon: 'apps', category: 'Research', tagline: 'Browse the web quietly.',
    lead: 'The web browser built for Awai OS.',
    about: 'Syachi is the Awai OS web browser with local history and settings management.',
    badge: 'Standard app', previewCaption: 'Web browsing',
    previewText: 'Browsing history and settings are managed on this device.',
    sends: 'Nothing sent on install',
    sendsOnline: 'IP address and request URL sent to the download host',
    note: 'Review the app details for permissions and any network features used after install.',
    libraryNote: '',
    updateNote: 'Review update details before installing.',
  },
};
// codex:awai-app-android-pkg-wamei: Yotei's new application ID shares the presentation of the retired one.
PRESENTATIONS_JA['network.awai.yotei'] = PRESENTATIONS_JA['network.itonami.yotei'];
PRESENTATIONS_EN['network.awai.yotei'] = PRESENTATIONS_EN['network.itonami.yotei'];

function englishSafeDescription(app) {
  const raw = typeof app?.description === 'string' ? app.description.trim() : '';
  if (raw && !JAPANESE_CHAR_RE.test(raw)) return raw;
  const publisher = app?.publisher && !JAPANESE_CHAR_RE.test(app.publisher) ? app.publisher : 'Awai Network LLC';
  return `Signed catalog app (${app?.id || app?.name || 'app'}) published by ${publisher}.`;
}

export function storePresentation(app, locale = 'ja', localApps = LOCAL_APPS) {
  const lang = resolveStoreLocale(locale);
  if (lang === 'en') {
    const known = PRESENTATIONS_EN[app.id];
    if (known) return known;
    if (localApps.has(app.id)) {
      const about = `${app.name} runs entirely on this device. Your entries and records stay local, with no external data transfer or network permission.`;
      return {
        icon: 'apps', category: 'On-device', tagline: `${app.name} — runs on this device.`,
        lead: about, about, badge: 'On-device', previewCaption: app.name,
        previewText: 'Your entries and records remain stored only on this device.',
        sends: 'No external data sent',
        sendsOnline: 'IP address and request URL sent to the download host (your entries and records are never sent)',
        note: 'No external transfer, remote inference, or network permission.',
        libraryNote: 'No external data is sent.',
        updateNote: 'Review update details before installing.',
      };
    }
    const desc = englishSafeDescription(app);
    return {
      icon: 'apps', category: 'Daily life', tagline: desc, lead: desc, about: desc,
      badge: 'Development build', previewCaption: app.name, previewText: desc,
      sends: 'Nothing sent on install',
      sendsOnline: 'IP address and request URL sent to the download host',
      note: 'Review the app description for permissions and network activity after installing.',
      libraryNote: '',
      updateNote: 'Review update details before installing.',
    };
  }
  const known = PRESENTATIONS_JA[app.id];
  if (known) return { ...known, about: app.description || known.lead };
  if (localApps.has(app.id)) {
    return {
      icon: 'apps', category: '端末内', tagline: `${app.name} — この端末で動きます。`,
      lead: app.description, about: app.description, badge: '端末内で使える', previewCaption: app.name,
      previewText: '入力した内容と記録は、この端末の中だけに残ります。',
      sends: '外部への送信なし',
      sendsOnline: '配信先に IP・要求 URL 等（入力した内容・記録は送信なし）',
      note: '外部への送信や遠隔推論はなく、ネットワークの権限もありません。',
      libraryNote: '外部への送信はありません。',
      updateNote: '更新内容を確認してから追加します。',
    };
  }
  return {
    icon: 'apps', category: '暮らし', tagline: app.description, lead: app.description, about: app.description,
    badge: '開発版', previewCaption: app.name, previewText: app.description,
    sends: '追加時の送信なし', sendsOnline: '配信先に IP・要求 URL 等',
    note: '追加後の通信や権限は、アプリの説明を確認してください。',
    libraryNote: '', updateNote: '更新内容を確認してから追加します。',
  };
}

const STORE_COPY = {
  ja: {
    lang: 'ja',
    intlLocale: 'ja-JP',
    backAria: '戻る',
    storeTitle: 'itonami Store',
    navDiscover: '見つける',
    navLibrary: 'ライブラリ',
    navUpdates: '更新',
    checkSignedCatalog: '署名付きカタログを確認',
    checkOnlineCatalog: 'オンラインカタログを確認',
    searchPlaceholder: 'アプリ・できることを検索',
    noMatchingApps: '現在、この条件で追加できるアプリはありません。',
    viewFeatured: (name) => `${name} を見る`,
    availableSection: 'この端末で使える',
    discoverFootnote: '同梱アプリはオフラインで追加できます。オンライン確認では取得ごとに確認画面が開きます。',
    detailTitle: 'アプリの詳細',
    appNotFound: 'アプリが見つかりません。',
    aboutHeading: 'このアプリについて',
    versionPublisher: (versionName, publisher) => `v${versionName} · 配布: ${publisher}`,
    sourceSignedRepo: '署名付きリポジトリ',
    sourceOnlinePinned: 'オンライン配信（GitHub / 固定リビジョン）',
    sourceOnlineShort: 'GitHub / 固定リビジョン',
    sourceBundled: 'この Store に同梱',
    detailSourceLine: ({ source, size, installed }) =>
      `取得方法: ${source}${size ? ` · 大きさ: ${size}` : ''}${installed != null ? ` · 現在: v${installed}` : ''}`,
    noDeviceArtifact: 'この端末向けの配布物はありません。',
    reviewPublisher: '配布元',
    reviewSource: '取得先',
    reviewVersion: '版',
    reviewSize: '大きさ',
    reviewSends: '送る情報',
    reviewScope: '許可の範囲',
    reviewSendsRepo: '取得先へ IP 等が伝わります。',
    reviewScopeValue: (isUpdate) => (isUpdate ? '今回の端末への更新1回' : '今回の端末への追加1回'),
    browserEditionEnabled: '同梱のブラウザ版を有効にしました。',
    libraryTitle: 'ライブラリ',
    updatesTitle: 'アプリの更新',
    updateAvailableDesc: (versionName) => `v${versionName} に更新できます`,
    reviewUpdateButton: '更新内容を確認',
    installedDesc: (version) => `追加済み · v${version}`,
    openAppButton: (name) => `${name} を開く`,
    libraryEmpty: '追加したアプリがここに表示されます。',
    browseAppsButton: 'アプリを見つける',
    autoUpdateHeading: '自動更新',
    autoUpdateActiveLine: (until, unmeteredOnly) =>
      `有効 · ${until} まで · ${unmeteredOnly ? 'Wi-Fi など従量制でない回線のみ' : 'すべての回線'}`,
    autoUpdateStop: '自動更新を止める',
    autoUpdateExpired: '期限が切れました。続けるには、もう一度有効にしてください。',
    autoUpdateOff: 'オフ。更新は毎回確認します。',
    autoUpdateEnableWifi: '自動更新を有効にする（Wi-Fi のみ）',
    autoUpdateEnableAny: 'すべての回線で有効にする',
    autoUpdatePolicy: '同じ配布元の署名で、新しい権限や通信先を追加しない更新だけが対象です。それ以外は毎回確認します。',
    autoUpdateDevKey: '開発用の署名鍵による配布です。',
    autoUpdatePerApp: 'アプリごと',
    autoUpdateAskEach: '毎回確認',
    autoUpdateModeOn: '自動更新',
    autoUpdateLastReason: (reason) => `（前回: ${reason}）`,
    autoUpdateIncludeBtn: (name) => `${name} を自動更新の対象に戻す`,
    autoUpdateExcludeBtn: (name) => `${name} は毎回確認にする`,
    autoUpdateScheduled: '1 日 1 回、条件を満たす回線のときに確認します。',
    autoUpdateNotScheduled: '確認の予定がありません。この版はオンラインの確認に対応していません。',
    autoUpdateLogSummary: '自動更新の記録',
    listSeparator: '、',
    permFallbackAndroid: '権限の変化は、Android のインストール画面で確認できます。',
    permPending: '権限の変化は、更新ファイルを確かめた後に表示します。',
    permNoneAdded: 'この更新で新たに求める権限はありません。',
    permAddedPrefix: (list) => `この更新で新たに求める権限: ${list}`,
    permFormat: (label, raw) => `${label}（${raw}）`,
    readLocalError: '保存した内容を読み取れません。元のデータは保持しています。',
    androidHostRequired: 'この操作には Android のホストが必要です。',
    temporaryStorageNotice: 'この起動セッションのデータです。再起動すると、この端末のアプリデータは失われます。',
    invalidCatalogTitle: '追加を停止しました',
    invalidCatalogBody: 'カタログの有効期限または内容を確認できません。署名済みの Store を更新してください。',
    refreshError: '表示を更新できません。端末の戻る操作でやり直してください。',
    notApprovedSuffix: '許可しなかったため、何も送信していません。',
    onlineFloorError: '保存済みのカタログ履歴を確認できません。データは保持しています。',
    onlineAdmitError: (reason) => `端末でカタログを検証できません（${reason}）。`,
    onlineVerified: '署名済みオンラインカタログを確認しました。',
    onlineFailedPrefix: '取得を完了できません。',
    onlineNotPinned: 'このアプリはオンライン配信の固定対象ではありません。',
    onlineStageVerifyError: '端末でファイルを検証できません。',
    installStoppedPrefix: '追加を停止しました。',
    unknownReason: '理由不明',
    refusalCodes: {
      'catalog-signature': '署名が信頼する鍵と一致しない',
      'catalog-expired': 'カタログの期限切れ',
      'catalog-rollback': '今より古いカタログ',
      'catalog-app': '掲載の内容が正しくない',
      'catalog-artifact': '配布物の記載が正しくない',
      'catalog-version': '版の記載が正しくない',
      'unknown-app': 'この Store が扱わないアプリを含む',
      'preview-offline-only': 'オフライン専用のアプリを含む',
      'unpinned-artifact': '配布物が固定情報と一致しない',
      'catalog-store': '端末に保存できない',
      input: '受け取った内容が大きすぎるか空',
    },
    reasonLabels: {
      'approval-off': '自動更新がオフ',
      'approval-expired': '期限切れ',
      'app-excluded': '毎回確認にしたアプリ',
      'catalog-signature': 'カタログの署名を確認できない',
      'catalog-rollback': '古いカタログ',
      'catalog-expired': 'カタログの期限切れ',
      'package-changed': '別のアプリ',
      'not-installed-by-store': 'この Store で入れたアプリではない',
      'signer-changed': '署名が変わった',
      'not-newer': '新しい版ではない',
      digest: 'ファイルが一致しない',
      'new-permission': '新しい権限を求めている',
      'new-operation': '新しい通信先や送る情報がある',
      'operations-unknown': '通信の内容が宣言されていない',
      'app-budget': 'ファイルが大きすぎる',
      'daily-budget': '今日の取得量の上限',
      'network-metered': '従量制の回線',
      'not-in-pointer': '配信先に含まれていない',
      'android-asked': 'Android が確認を求めた',
      'fdroid-confirmation-required': '署名付きリポジトリの確認が必要',
      'no updates': '更新なし',
    },
    kindLabels: {
      skip: '確認しませんでした',
      catalog: 'カタログを確認',
      current: 'すべて最新',
      refused: '自動では入れませんでした',
      installing: '更新中',
      installed: '更新しました',
      'needs-approval': '確認が必要',
      failed: '更新できませんでした',
      error: '確認できませんでした',
    },
    permissionLabels: {
      'android.permission.INTERNET': 'インターネット接続',
      'android.permission.POST_NOTIFICATIONS': '通知',
      'android.permission.CAMERA': 'カメラ',
      'android.permission.RECORD_AUDIO': 'マイク',
      'android.permission.ACCESS_FINE_LOCATION': '正確な位置情報',
      'android.permission.ACCESS_COARSE_LOCATION': 'おおよその位置情報',
      'android.permission.READ_CONTACTS': '連絡先の読み取り',
      'android.permission.READ_CALENDAR': 'カレンダーの読み取り',
      'android.permission.WRITE_CALENDAR': 'カレンダーの書き込み',
      'android.permission.NEARBY_WIFI_DEVICES': '付近の Wi-Fi 機器',
      'android.permission.BLUETOOTH_CONNECT': '付近の Bluetooth 機器',
    },
  },
  en: {
    lang: 'en',
    intlLocale: 'en-US',
    backAria: 'Back',
    storeTitle: 'itonami Store',
    navDiscover: 'Discover',
    navLibrary: 'Library',
    navUpdates: 'Updates',
    checkSignedCatalog: 'Check signed catalog',
    checkOnlineCatalog: 'Check online catalog',
    searchPlaceholder: 'Search apps and features',
    noMatchingApps: 'No apps match your search or filter.',
    viewFeatured: (name) => `View ${name}`,
    availableSection: 'Available for this device',
    discoverFootnote: 'Bundled apps can be installed offline. Online checks ask for your confirmation before each download.',
    detailTitle: 'App details',
    appNotFound: 'App not found.',
    aboutHeading: 'About this app',
    versionPublisher: (versionName, publisher) => `v${versionName} · Publisher: ${publisher}`,
    sourceSignedRepo: 'Signed repository',
    sourceOnlinePinned: 'Online delivery (GitHub / pinned revision)',
    sourceOnlineShort: 'GitHub / pinned revision',
    sourceBundled: 'Bundled in this Store',
    detailSourceLine: ({ source, size, installed }) =>
      `Source: ${source}${size ? ` · Size: ${size}` : ''}${installed != null ? ` · Installed: v${installed}` : ''}`,
    noDeviceArtifact: 'No package is available for this device.',
    reviewPublisher: 'Publisher',
    reviewSource: 'Source',
    reviewVersion: 'Version',
    reviewSize: 'Size',
    reviewSends: 'Data sent',
    reviewScope: 'Scope',
    reviewSendsRepo: 'Your IP address and request details are sent to the repository host.',
    reviewScopeValue: (isUpdate) => (isUpdate ? 'One-time update on this device' : 'One-time install on this device'),
    browserEditionEnabled: 'Enabled the bundled browser edition.',
    libraryTitle: 'Library',
    updatesTitle: 'App updates',
    updateAvailableDesc: (versionName) => `Update available: v${versionName}`,
    reviewUpdateButton: 'Review update',
    installedDesc: (version) => `Installed · v${version}`,
    openAppButton: (name) => `Open ${name}`,
    libraryEmpty: 'Installed apps will appear here.',
    browseAppsButton: 'Browse apps',
    autoUpdateHeading: 'Automatic updates',
    autoUpdateActiveLine: (until, unmeteredOnly) =>
      `On · until ${until} · ${unmeteredOnly ? 'Unmetered networks only (such as Wi-Fi)' : 'Any network'}`,
    autoUpdateStop: 'Turn off automatic updates',
    autoUpdateExpired: 'Expired. Enable again to resume automatic updates.',
    autoUpdateOff: 'Off. You will be asked before each update.',
    autoUpdateEnableWifi: 'Enable automatic updates (Wi-Fi only)',
    autoUpdateEnableAny: 'Enable on any network',
    autoUpdatePolicy: 'Applies only to updates from the same signer that add no new permissions or network destinations. All other updates still ask every time.',
    autoUpdateDevKey: 'Distributed with a development signing key.',
    autoUpdatePerApp: 'Per app',
    autoUpdateAskEach: 'Ask each time',
    autoUpdateModeOn: 'Automatic',
    autoUpdateLastReason: (reason) => ` (last: ${reason})`,
    autoUpdateIncludeBtn: (name) => `Include ${name} in automatic updates`,
    autoUpdateExcludeBtn: (name) => `Ask each time for ${name}`,
    autoUpdateScheduled: 'Checks once a day when a matching network is available.',
    autoUpdateNotScheduled: 'No checks scheduled. This build does not support online checks.',
    autoUpdateLogSummary: 'Automatic update log',
    listSeparator: ', ',
    permFallbackAndroid: 'You can review permission changes on Android’s installer screen.',
    permPending: 'Permission changes will appear after verifying the update package.',
    permNoneAdded: 'No new permissions are requested by this update.',
    permAddedPrefix: (list) => `New permissions requested by this update: ${list}`,
    permFormat: (label, raw) => `${label} (${raw})`,
    readLocalError: 'Unable to read saved data. Existing data has been kept.',
    androidHostRequired: 'This action requires the Android host.',
    temporaryStorageNotice: 'Temporary session storage. App data on this device will be cleared on restart.',
    invalidCatalogTitle: 'Installation paused',
    invalidCatalogBody: 'Unable to verify the catalog expiration or contents. Update the signed Store app.',
    refreshError: 'Unable to refresh the view. Press Back and try again.',
    notApprovedSuffix: 'You did not approve the request, so nothing was sent.',
    onlineFloorError: 'Unable to verify saved catalog history. Existing data has been kept.',
    onlineAdmitError: (reason) => `Unable to verify the catalog on this device (${reason}).`,
    onlineVerified: 'Verified the signed online catalog.',
    onlineFailedPrefix: 'Download did not complete. ',
    onlineNotPinned: 'This app is not pinned for online delivery.',
    onlineStageVerifyError: 'Unable to verify the downloaded package on this device.',
    installStoppedPrefix: 'Install stopped. ',
    unknownReason: 'Unknown reason',
    refusalCodes: {
      'catalog-signature': 'Signature does not match a trusted key',
      'catalog-expired': 'Catalog has expired',
      'catalog-rollback': 'Catalog is older than the current revision',
      'catalog-app': 'Invalid app entry in catalog',
      'catalog-artifact': 'Invalid package entry in catalog',
      'catalog-version': 'Invalid version entry in catalog',
      'unknown-app': 'Contains an app not handled by this Store',
      'preview-offline-only': 'Contains an offline-only preview app',
      'unpinned-artifact': 'Package digest does not match pinned metadata',
      'catalog-store': 'Unable to save catalog on this device',
      input: 'Catalog input is empty or too large',
    },
    reasonLabels: {
      'approval-off': 'Automatic updates are off',
      'approval-expired': 'Approval expired',
      'app-excluded': 'Set to ask each time',
      'catalog-signature': 'Unable to verify catalog signature',
      'catalog-rollback': 'Older catalog revision',
      'catalog-expired': 'Catalog expired',
      'package-changed': 'Different package',
      'not-installed-by-store': 'Not installed through this Store',
      'signer-changed': 'App signer changed',
      'not-newer': 'Not a newer version',
      digest: 'Package digest mismatch',
      'new-permission': 'Requests new permissions',
      'new-operation': 'Adds new network destinations or data',
      'operations-unknown': 'Network activity is not declared',
      'app-budget': 'Package exceeds size limit',
      'daily-budget': 'Daily download limit reached',
      'network-metered': 'Metered network',
      'not-in-pointer': 'Not listed in the latest pointer',
      'android-asked': 'Android requested confirmation',
      'fdroid-confirmation-required': 'Signed repository confirmation required',
      'no updates': 'No updates',
    },
    kindLabels: {
      skip: 'Skipped',
      catalog: 'Checked catalog',
      current: 'Up to date',
      refused: 'Skipped automatic install',
      installing: 'Updating',
      installed: 'Updated',
      'needs-approval': 'Confirmation required',
      failed: 'Update failed',
      error: 'Check failed',
    },
    permissionLabels: {
      'android.permission.INTERNET': 'Internet access',
      'android.permission.POST_NOTIFICATIONS': 'Notifications',
      'android.permission.CAMERA': 'Camera',
      'android.permission.RECORD_AUDIO': 'Microphone',
      'android.permission.ACCESS_FINE_LOCATION': 'Precise location',
      'android.permission.ACCESS_COARSE_LOCATION': 'Approximate location',
      'android.permission.READ_CONTACTS': 'Read contacts',
      'android.permission.READ_CALENDAR': 'Read calendar',
      'android.permission.WRITE_CALENDAR': 'Write calendar',
      'android.permission.NEARBY_WIFI_DEVICES': 'Nearby Wi-Fi devices',
      'android.permission.BLUETOOTH_CONNECT': 'Nearby Bluetooth devices',
    },
  },
};

export function storeCopy(locale = 'ja') {
  return STORE_COPY[resolveStoreLocale(locale)];
}
