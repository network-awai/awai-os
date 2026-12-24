import { clientRuntimeProblems, createClientConsentHost, createClientOperationBroker } from './runtime.js';
// AWAI-4358 D44: UI text follows the page language that client.js sets on <html lang>; Japanese when there is none.
const L = (ja, en) => (typeof document !== 'undefined' && document.documentElement?.lang && !/^ja/i.test(document.documentElement.lang) ? en : ja);

// Torihiki devnet client (AWAI-3100 reads, AWAI-491 orders).
// The node is a single sequencer with unbacked devnet collateral; it is not a
// market for real assets. Every request is its own operation with its own
// trusted user choice through the canonical broker; denial sends nothing.
// Nothing is signed unless the node's /head chain id, read in this session,
// names a devnet.
export const TORIHIKI_NODE = 'https://torihiki-node.04-feasts-minded.workers.dev';
export const TORIHIKI_MARKET = '1';
const READ = 'torihiki-read';
const TRADE = 'torihiki-devnet-trade';
const SERVICE = 'torihiki-devnet';
const MAX_RESPONSE_BYTES = 65536;
// AWAI-4358 D97: true while the mouse button (or the tap the browser turns into one) is down.
let pressing = false;
if (typeof window !== 'undefined') {
  window.addEventListener('mousedown', () => { pressing = true; }, true);
  window.addEventListener('mouseup', () => { pressing = false; }, true);
}
const MARKET_ID = Number(TORIHIKI_MARKET);

// torihiki.auth/tx-fields has this many positions (f0..f49) at the engine the
// node is pinned to (kotoba-lang/torihiki 6f3a28d, torihiki-node main). A node
// on another engine computes a different payload and answers 401
// bad-signature, which changes nothing on the node.
export const FIELD_COUNT = 50;
// What the node actually running at TORIHIKI_NODE signs over, keyed by /head
// "code-version". Measured against the live devnet on 2026-11-18 (AWAI-3442):
// code-version 12 accepts f0..f15 only (the engine before the appended :credit
// and later fields) and has no cancel-all (400 unknown-tx). The engine pin
// above (50 fields) is what the node's repository names, not what is deployed.
// An unknown version is refused rather than guessed: a wrong guess is a
// bad-signature, a right guess made silently is a format nobody checked.
export const NODE_PROTOCOLS = Object.freeze({ '12': Object.freeze({ fields: 16, txs: Object.freeze(['deposit', 'order']) }) });
export function protocolFor(head) {
  const p = head && Object.hasOwn(NODE_PROTOCOLS, head.codeVersion ?? '') ? NODE_PROTOCOLS[head.codeVersion] : null;
  if (!p) throw Error(L(`このノードの版（${head?.codeVersion ?? '不明'}）の署名形式を確認できていないため、署名しません。`, `The signing format for this node version (${head?.codeVersion ?? 'unknown'}) is not confirmed, so nothing is signed.`));
  return p;
}
export const supports = (head, kind) => { try { return protocolFor(head).txs.includes(kind); } catch { return false; } };
// torihiki.address: ids below FLOOR are genesis roles; ids live in 2^45.
const FLOOR = 100000, SPACE = 35184372088832;

// Candle spans the node accepts (blocks per candle). Each span is its own declared read.
export const CANDLE_SPANS = ['1', '10', '50'];
const tx = { method: 'POST', path: '/tx', 'query-params': [] };
const operations = [
  [READ, 'read-head', { method: 'GET', path: '/head', 'query-params': [] }, ['request-ip']],
  [READ, 'read-market', { method: 'GET', path: '/market', 'query-params': ['id'], 'query-values': { id: TORIHIKI_MARKET } }, ['request-ip', 'market-id']],
  [READ, 'read-book', { method: 'GET', path: '/book', 'query-params': ['market', 'depth'], 'query-values': { market: TORIHIKI_MARKET, depth: '15' } }, ['request-ip', 'market-id']],
  [READ, 'read-account', { method: 'GET', path: '/account', 'query-params': ['id'] }, ['request-ip', 'account-id']],
  [READ, 'read-trades', { method: 'GET', path: '/trades', 'query-params': ['market'], 'query-values': { market: TORIHIKI_MARKET } }, ['request-ip', 'market-id']],
  ...CANDLE_SPANS.map((span) => [READ, `read-candles-${span}`, { method: 'GET', path: '/candles', 'query-params': ['market', 'span'], 'query-values': { market: TORIHIKI_MARKET, span } }, ['request-ip', 'market-id']]),
  [TRADE, 'request-devnet-funds', tx, ['request-ip', 'account-id', 'public-key', 'signed-transaction']],
  [TRADE, 'submit-order', tx, ['request-ip', 'account-id', 'public-key', 'signed-transaction', 'order']],
  [TRADE, 'cancel-all', tx, ['request-ip', 'account-id', 'public-key', 'signed-transaction', 'market-id']],
];
export const torihikiUrls = {
  'read-head': `${TORIHIKI_NODE}/head`,
  'read-market': `${TORIHIKI_NODE}/market?id=${TORIHIKI_MARKET}`,
  'read-book': `${TORIHIKI_NODE}/book?market=${TORIHIKI_MARKET}&depth=15`,
  'read-trades': `${TORIHIKI_NODE}/trades?market=${TORIHIKI_MARKET}`,
  ...Object.fromEntries(CANDLE_SPANS.map((span) => [`read-candles-${span}`, `${TORIHIKI_NODE}/candles?market=${TORIHIKI_MARKET}&span=${span}`])),
};
export const accountUrl = (id) => `${TORIHIKI_NODE}/account?id=${accountId(id)}`;
export const TX_URL = `${TORIHIKI_NODE}/tx`;

// AWAI-3881: finding-9 disclosure for every operation (same shape as
// apps/murakumo/client/download-contract.js, AWAI-3842). The recipient is the
// operator that decides what the data is used for, not the host that carries
// the request (AGENTS.md, AWAI-3883): the node is Awai's own Worker
// (network-awai/app-itonami-torihiki) and Cloudflare is its processor.
// The operator is a Delaware LLC, so no country code is written until its
// foreign-information page exists (AWAI-3886).
const NODE_DISCLOSURE = { recipient: 'Awai Network LLC (devnet node)', country: null, countryStatus: 'pending',
  confirmCondition: 'the foreign-information page for the operator is published (Legal)',
  'special-care': false, frequency: 'one-time',
  note: 'Registered in the United States (Delaware); its foreign-information page is in preparation. Devnet only: no real assets. A signed transaction is public to the node once sent.' };
const DATA_WORDS = { 'request-ip': 'request IP address', 'market-id': 'market id', 'account-id': 'account id',
  'public-key': 'public key', 'signed-transaction': 'signed transaction', order: 'order details' };
const disclosureFor = (capability, categories) => ({ ...NODE_DISCLOSURE,
  data: categories.map((c) => DATA_WORDS[c] ?? c),
  purpose: capability === READ ? 'read devnet market data from the node' : 'submit a signed devnet transaction to the node',
  withdrawal: capability === READ ? 'cancel the request before it is sent' : 'do not sign; a sent transaction cannot be unsent' });

export function torihikiRuntime(base) {
  return { ...base, operations: operations.map(([capability, operation, route, categories]) => ({
    capability, service: SERVICE, operation, consent: 'each-operation',
    'data-categories': categories,
    endpoint: { origin: TORIHIKI_NODE, routes: [route] },
    disclosure: disclosureFor(capability, categories),
  })) };
}

const int = (x) => Number.isSafeInteger(x);
const optionalInt = (x) => x === null || x === undefined || int(x);
const inRange = (x, lo, hi) => int(x) && x >= lo && x <= hi;
function accountId(id) { if (!inRange(id, FLOOR, FLOOR + SPACE - 1)) throw Error(L('口座番号を確認できません。', 'The account number could not be confirmed.')); return id; }

export function isDevnet(chainId) { return typeof chainId === 'string' && /devnet/i.test(chainId); }

// ── signing (torihiki.auth/signing-payload, torihiki.address/derive) ─────────
// Written out because this page has no engine; checked against vectors the
// engine produced (android/tests/torihiki-vectors.json).

const enc = new TextEncoder();
export function b64(buffer) { let s = ''; for (const b of new Uint8Array(buffer)) s += String.fromCharCode(b); return btoa(s); }

/** torihiki.address/derive: first six bytes of SHA-256 over the base64 text of the raw key. */
export async function deriveAccount(pubB64) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(pubB64)));
  let acc = 0; for (let i = 0; i < 6; i++) acc = acc * 256 + d[i];
  return FLOOR + (acc % SPACE);
}

/** The only transactions this client builds, with exactly these fields. */
export function buildTx(kind, fields = {}) {
  if (kind === 'order') {
    const { side, level, qty, flags = 0 } = fields;
    if (!inRange(side, 0, 1)) throw Error(L('売買の別を確認してください。', 'Check whether this is a buy or a sell.'));
    if (!inRange(level, 1, 1048575)) throw Error(L('価格（レベル）は 1〜1048575 の整数です。', 'The price (level) must be a whole number from 1 to 1048575.'));
    if (!inRange(qty, 1, 1e9) || qty > Math.floor(9007199254740991 / level)) throw Error(L('数量を確認してください。', 'Check the quantity.'));
    if (![0, 1, 2, 4, 5, 6].includes(flags)) throw Error(L('注文条件を確認してください。', 'Check the order conditions.'));
    return { tx: 'order', market: MARKET_ID, side, level, qty, flags };
  }
  if (kind === 'cancel-all') return { tx: 'cancel-all', market: MARKET_ID };
  if (kind === 'deposit') {
    if (!inRange(fields.amount, 1, 1e12)) throw Error(L('受け取る量は 1〜1,000,000,000,000 の整数です。', 'The amount must be a whole number from 1 to 1,000,000,000,000.'));
    return { tx: 'deposit', amount: fields.amount };
  }
  throw Error(L('この版で扱わない取引です。', 'This version does not handle this transaction.'));
}

/** torihiki.auth/signing-payload for the transactions buildTx makes. */
export function signingPayload(chainId, account, nonce, t, fieldCount = FIELD_COUNT) {
  if (!inRange(fieldCount, 16, FIELD_COUNT)) throw Error(L('署名の形式を確認できません。', 'The signature format could not be confirmed.'));
  if (typeof chainId !== 'string' || !/^[\x21-\x7e]{1,80}$/.test(chainId) || !int(account) || !inRange(nonce, 1, 9007199254740991)) throw Error(L('署名の前提を確認できません。', 'The signing preconditions could not be confirmed.'));
  const allowed = { order: ['tx', 'market', 'side', 'level', 'qty', 'flags'], 'cancel-all': ['tx', 'market'], deposit: ['tx', 'amount'] }[t?.tx];
  if (!allowed || Object.keys(t).some((k) => !allowed.includes(k))) throw Error(L('この版で扱わない取引です。', 'This version does not handle this transaction.'));
  const f = Array(fieldCount).fill('');
  const put = (i, v) => { if (v !== undefined) f[i] = String(v); };
  // f0 tx, f1 market, f2 side, f3 level, f4 qty, f5 flags, f6 oid, f7 amount
  put(0, t.tx); put(1, t.market); put(2, t.side); put(3, t.level); put(4, t.qty); put(5, t.flags); put(7, t.amount);
  return `torihiki/tx/v1\nchain=${chainId}\naccount=${account}\nnonce=${nonce}\n${f.map((v, i) => `f${i}=${v}`).join('\n')}\n`;
}

export async function signEnvelope(key, chainId, nonce, t, fieldCount = FIELD_COUNT) {
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, key.privateKey, enc.encode(signingPayload(chainId, key.account, nonce, t, fieldCount)));
  return { tx: t, account: key.account, nonce, pubkey: key.pubkey, sig: b64(sig) };
}

// ── session key: Ed25519, private half non-extractable, kept in IndexedDB ────

const DB = 'itonami.torihiki.v1', STORE = 'keys', SLOT = 'session';
function idb(run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, t = db.transaction(STORE, 'readwrite'), req = run(t.objectStore(STORE));
      t.oncomplete = () => { db.close(); resolve(req?.result); };
      t.onerror = t.onabort = () => { db.close(); reject(t.error); };
    };
  });
}
export async function loadKey(store = idb) {
  const k = await store((s) => s.get(SLOT));
  if (!k || !(k.privateKey instanceof CryptoKey) || k.privateKey.extractable || typeof k.pubkey !== 'string') return null;
  if (await deriveAccount(k.pubkey) !== k.account) return null;
  return k;
}
export async function createKey(store = idb) {
  let pair;
  try { pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']); }
  catch { throw Error(L('この端末のブラウザ部品は Ed25519 署名に対応していないため、発注できません。', 'This device\'s browser component does not support Ed25519 signatures, so orders cannot be placed.')); }
  const pubkey = b64(await crypto.subtle.exportKey('raw', pair.publicKey));
  const key = { privateKey: pair.privateKey, pubkey, account: await deriveAccount(pubkey), created: Date.now() };
  await store((s) => s.put(key, SLOT));
  return key;
}
export const deleteKey = (store = idb) => store((s) => s.delete(SLOT));

// ── response views ───────────────────────────────────────────────────────────

export function headView(v) {
  if (!v || typeof v !== 'object' || !int(v.height) || v.height < 0 || typeof v['chain-id'] !== 'string' || v['chain-id'].length > 80
      || typeof v['state-root'] !== 'string' || !/^[0-9a-f]{64}$/.test(v['state-root'])) throw Error(L('ノードの応答を確認できません。', 'The node response could not be confirmed.'));
  return { height: v.height, chainId: v['chain-id'], stateRoot: v['state-root'],
    codeVersion: typeof v['code-version'] === 'string' && /^[0-9]{1,6}$/.test(v['code-version']) ? v['code-version'] : null,
    consensus: typeof v.consensus === 'string' ? v.consensus.slice(0, 120) : L('不明', 'unknown') };
}
export function marketView(v) {
  if (!v || typeof v !== 'object' || String(v.id) !== TORIHIKI_MARKET
      || ![v.mark, v.oracle, v.last, v['open-interest'], v['funding-rate']].every(int)
      || !optionalInt(v['max-leverage']) || typeof v['oracle-stale'] !== 'boolean') throw Error(L('市場の応答を確認できません。', 'The market response could not be confirmed.'));
  return { id: v.id, mark: v.mark, oracle: v.oracle, last: v.last, openInterest: v['open-interest'],
    fundingRate: v['funding-rate'], maxLeverage: v['max-leverage'] ?? null, oracleStale: v['oracle-stale'],
    // Rates are integers scaled by RATE_SCALE (initial margin 25000000 = 2.5% = 40x); absent rates stay null.
    initialMarginRate: rate(v['initial-margin-rate']), takerFeeRate: rate(v['taker-fee-rate']), makerFeeRate: rate(v['maker-fee-rate']) };
}
export const RATE_SCALE = 1e9;
function rate(x) { if (x === undefined || x === null) return null; if (!inRange(x, 0, RATE_SCALE)) throw Error(L('市場の応答を確認できません。', 'The market response could not be confirmed.')); return x; }
/** /trades: newest first, side 0 = buy (lifted the ask), 1 = sell (hit the bid). */
export function tradesView(v) {
  if (!v || typeof v !== 'object' || String(v.market) !== TORIHIKI_MARKET || !Array.isArray(v.trades) || v.trades.length > 200) throw Error(L('約定の応答を確認できません。', 'The trades response could not be confirmed.'));
  return v.trades.map((r) => {
    if (!r || !inRange(r.level, 1, 1048575) || !inRange(r.qty, 1, 9007199254740991) || ![0, 1].includes(r.side) || !inRange(r.h, 0, 9007199254740991)) throw Error(L('約定の応答を確認できません。', 'The trades response could not be confirmed.'));
    return { level: r.level, qty: r.qty, side: r.side, height: r.h };
  });
}
/** /candles: block-span candles, oldest first. */
export function candlesView(v) {
  if (!v || typeof v !== 'object' || v.unit !== 'blocks' || !Array.isArray(v.candles) || v.candles.length > 500) throw Error(L('チャートの応答を確認できません。', 'The chart response could not be confirmed.'));
  const candles = v.candles.map((c) => {
    const nums = [c?.open, c?.high, c?.low, c?.close, c?.volume, c?.['buy-volume'], c?.['sell-volume'], c?.h];
    if (!c || !nums.every((x) => inRange(x, 0, 9007199254740991)) || c.low > Math.min(c.open, c.close) || c.high < Math.max(c.open, c.close)) throw Error(L('チャートの応答を確認できません。', 'The chart response could not be confirmed.'));
    return { height: c.h, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, buy: c['buy-volume'], sell: c['sell-volume'] };
  });
  return { candles, truncated: typeof v['truncated-because'] === 'string' };
}
export function bookView(v) {
  const side = (rows) => {
    if (!Array.isArray(rows) || rows.length > 15) throw Error(L('板の応答を確認できません。', 'The order book response could not be confirmed.'));
    return rows.map((r) => {
      if (!r || !int(r.level) || !int(r.qty) || r.qty < 0) throw Error(L('板の応答を確認できません。', 'The order book response could not be confirmed.'));
      return { level: r.level, qty: r.qty };
    });
  };
  if (!v || typeof v !== 'object' || String(v.market) !== TORIHIKI_MARKET) throw Error(L('板の応答を確認できません。', 'The order book response could not be confirmed.'));
  return { bids: side(v.bids), asks: side(v.asks) };
}
export function accountView(v, id) {
  if (!v || typeof v !== 'object' || v.account !== id || !inRange(v['next-nonce'], 1, 9007199254740991)
      || ![v.collateral, v.equity, v['free-collateral']].every(int) || typeof v.liquidatable !== 'boolean'
      || !(v['bound-key'] === null || typeof v['bound-key'] === 'string')
      || !v.positions || typeof v.positions !== 'object' || Object.keys(v.positions).length > 16) throw Error(L('口座の応答を確認できません。', 'The account response could not be confirmed.'));
  const positions = Object.entries(v.positions).map(([market, p]) => {
    if (!p || !int(p.size) || !int(p.entry ?? 0) || !int(p.unrealized ?? 0)) throw Error(L('口座の応答を確認できません。', 'The account response could not be confirmed.'));
    return { market: market.slice(0, 12), size: p.size, entry: p.entry ?? 0, unrealized: p.unrealized ?? 0 };
  });
  return { account: v.account, nextNonce: v['next-nonce'], boundKey: v['bound-key'], collateral: v.collateral, equity: v.equity,
    freeCollateral: v['free-collateral'], liquidatable: v.liquidatable, positions };
}
const REASONS = /^[a-z][a-z0-9-]{0,40}$/;
/** /tx answers 200 accepted, 400 refused after authenticating (nonce spent), 401 not authenticated (nothing changed). */
export function txView(status, v) {
  if (![200, 400, 401].includes(status) || !v || typeof v !== 'object' || typeof v.ok !== 'boolean') throw Error(L(`ノードが ${status} を返しました。`, `The node returned ${status}.`));
  if (v.reason !== undefined && !(typeof v.reason === 'string' && REASONS.test(v.reason))) throw Error(L('取引の応答を確認できません。', 'The transaction response could not be confirmed.'));
  if (status === 200 && (v.ok !== true || !int(v.height))) throw Error(L('取引の応答を確認できません。', 'The transaction response could not be confirmed.'));
  return { ok: status === 200, nonceSpent: status !== 401, height: int(v.height) ? v.height : null, reason: v.reason ?? null };
}

async function boundedText(response) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw Error(L('応答が大きすぎます。', 'The response is too large.'));
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) throw Error(L('応答が大きすぎます。', 'The response is too large.'));
  return text;
}
async function boundedJson(response) {
  if (!response.ok) throw Error(L(`ノードが ${response.status} を返しました。`, `The node returned ${response.status}.`));
  return JSON.parse(await boundedText(response));
}

// AWAI-4358 D87: what a failure says. The browser's own text ("Failed to fetch", a JSON parse error) was shown as is,
// in English on a Japanese screen too.
const NOT_SENT = /not approved|awaiting consent/;
export function failureText(e) {
  const m = e?.message || '';
  if (/awaiting consent/.test(m)) return L('別の確認画面が開いています。', 'Another confirmation is open.');
  if (e?.name === 'TypeError' && /fetch|network/i.test(m)) return L('ノードに接続できません。ネットワーク接続を確認してください。', 'The node could not be reached. Check the network connection.');
  if (e?.name === 'SyntaxError') return L('ノードの応答を確認できません。', 'The node response could not be confirmed.');
  return m || L('理由は不明です。', 'The reason is unknown.');
}
// AWAI-4358 D88: after a POST leaves, a lost connection or an unreadable answer does not show whether the node took it.
export function markSendFailure(e) { if (e && !NOT_SENT.test(e.message || '')) e.outcomeUnknown = true; return e; }
export function sendFailureNotice(e) {
  return e?.outcomeUnknown
    ? { tone: 'error', title: L('送信の結果を確認できません', 'It is not known whether this was sent'), body: L(`${failureText(e)} ノードに届いた可能性があります。もう一度送る前に、口座を取得して確認してください。`, `${failureText(e)} The node may have received it. Get the account and check before sending again.`) }
    : { tone: 'error', title: L('送信できませんでした', 'Could not send'), body: failureText(e) };
}

export function createTorihiki(base, appOrigin = location.origin, consentHost = createClientConsentHost()) {
  const runtime = torihikiRuntime(base);
  if (clientRuntimeProblems(runtime, [READ, TRADE], appOrigin).length) throw Error(L('Torihiki の通信宣言を確認できません。', 'Torihiki\'s network declaration could not be confirmed.'));
  const broker = createClientOperationBroker({ runtime, requestedCapabilities: [READ, TRADE], approvedOperations: runtime.operations,
    hostSupportedOperations: runtime.operations.map((o) => [o.capability, o.service, o.operation]), consentHost });
  const capability = (operation) => runtime.operations.find((o) => o.operation === operation)?.capability;
  // Eligibility is a ceiling. Each request still needs the canonical trusted user choice.
  async function read(operation, account) {
    const url = operation === 'read-account' ? accountUrl(account) : torihikiUrls[operation];
    if (!url) throw Error(L('未宣言の操作です。', 'This operation is not declared.'));
    const body = await boundedJson(await broker.invoke({ capability: READ, service: SERVICE, operation }, { input: url, init: { method: 'GET' } }));
    return operation === 'read-head' ? headView(body) : operation === 'read-market' ? marketView(body)
      : operation === 'read-book' ? bookView(body) : operation === 'read-trades' ? tradesView(body)
      : operation.startsWith('read-candles-') ? candlesView(body) : accountView(body, account);
  }
  /** Sign and send one transaction. A failure once the request may have left carries `outcomeUnknown`. `head` must be this session's /head read and name a devnet. */
  async function submit(operation, key, head, nonce, t) {
    const kind = { 'request-devnet-funds': 'deposit', 'submit-order': 'order', 'cancel-all': 'cancel-all' }[operation];
    if (!kind || capability(operation) !== TRADE || t?.tx !== kind) throw Error(L('未宣言の操作です。', 'This operation is not declared.'));
    if (!head || !isDevnet(head.chainId)) throw Error(L('devnet と確認できないノードには署名しません。', 'Nothing is signed for a node that is not confirmed as devnet.'));
    const protocol = protocolFor(head);
    if (!protocol.txs.includes(kind)) throw Error(L('このノードはこの取引に対応していません。何も送信していません。', 'This node does not support this transaction. Nothing was sent.'));
    const envelope = await signEnvelope(key, head.chainId, nonce, t, protocol.fields);
    try {
      const response = await broker.invoke({ capability: TRADE, service: SERVICE, operation },
        { input: TX_URL, init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(envelope) } });
      return txView(response.status, JSON.parse(await boundedText(response)));
    } catch (e) { throw markSendFailure(e); }
  }
  return { runtime, read, submit };
}

// ── page (AWAI-3415: Figma 315:2, docs/design/awai-design-system.md) ─────────
// Tabs 取引 / チャート / 口座 and an order ticket. Every read and transaction is
// still its own canonical-broker operation; denial sends nothing and keeps the
// last values with their fetch time. Nothing refreshes automatically.

const REASON_TEXT_OF = () => ({
  'bad-nonce': L('順番番号が古くなっています。口座を取得し直してください。', 'The nonce is out of date. Get the account again.'), 'bad-signature': L('署名をノードが受け付けませんでした（ノードの版が違う可能性）。', 'The node did not accept the signature (the node version may differ).'),
  'wrong-key': L('この口座は別の鍵に結び付いています。', 'This account is bound to a different key.'), 'not-your-account': L('この鍵の口座ではありません。', 'This is not the account for this key.'),
  'insufficient-margin': L('証拠金が足りません。数量を減らすか、口座で devnet 資金を受け取ってください。', 'Not enough margin. Lower the quantity, or get devnet funds in Account.'), 'bad-price-level': L('価格（レベル）を確認してください。', 'Check the price (level).'),
  'bad-quantity': L('数量を確認してください。', 'Check the quantity.'), 'bad-amount': L('量を確認してください。', 'Check the amount.'), 'not-the-bridge': L('このノードでは資金を受け取れません。', 'This node cannot give funds.'),
});
const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  trade: [['path', { d: 'M7 4v13l-3-3M17 20V7l3 3' }]],
  chart: [['path', { d: 'M6 3v4M6 14v7M12 6v3M12 17v4M18 3v3M18 13v8' }], ['rect', { x: 4, y: 7, width: 4, height: 7, rx: 1 }], ['rect', { x: 10, y: 9, width: 4, height: 8, rx: 1 }], ['rect', { x: 16, y: 6, width: 4, height: 7, rx: 1 }]],
  account: [['circle', { cx: 12, cy: 8, r: 4 }], ['path', { d: 'M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6' }]],
};
// AWAI-4358 D71: a modal dialog had no accessible name (TalkBack said only "dialog"); it is named by its first heading.
function nameDialog(d) { const h = d.querySelector('h1,h2,h3'); if (h && !d.hasAttribute('aria-labelledby') && !d.hasAttribute('aria-label')) { h.id ||= `dlg-${Math.random().toString(36).slice(2)}`; d.setAttribute('aria-labelledby', h.id); } return d; }
// AWAI-4358 D91: the second tap of a double tap on Delete landed on the confirmation's own Delete, which had just appeared
// under it, and the event was gone unasked. A press in a dialog's first half second was not meant for it. The press is
// judged by its own time, so one that waited for a busy page is not taken for a later one.
function settleDialog(d){const opened=performance.now();d.addEventListener('click',e=>{if(e.timeStamp-opened<500){e.preventDefault();e.stopImmediatePropagation();}},true);return d;}
function svg(tag, attrs = {}, cls) { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); if (cls) n.setAttribute('class', cls); return n; }
function icon(name) { const s = svg('svg', { viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true' }, 'tk-icon'); for (const [t, a] of ICONS[name]) s.append(svg(t, a)); return s; }

/** 1, 2 or 5 × 10^n at or above x: readable axis steps. */
export function niceStep(x) { const e = 10 ** Math.floor(Math.log10(Math.max(x, 1e-9))); return [1, 2, 5, 10].map((m) => m * e).find((v) => v >= x); }
/** Candles as SVG: wick + body per candle, optional volume, right price axis, last-price line. */
export function candleChart(candles, { width = 360, height = 160, volume = false } = {}) {
  const s = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': L(`ローソク足 ${candles.length} 本`, `${candles.length} candles`) }, 'tk-chart');
  if (!candles.length) return s;
  const axis = 52, plotW = width - axis, volH = volume ? Math.round(height * 0.22) : 0, plotH = height - volH - 8;
  let max = Math.max(...candles.map((c) => c.high)), min = Math.min(...candles.map((c) => c.low));
  // A flat devnet series must not look like a crash: show at least 0.2% of the price.
  const minSpan = Math.max(20, candles[candles.length - 1].close * 0.002);
  if (max - min < minSpan) { const mid = (max + min) / 2; max = mid + minSpan / 2; min = mid - minSpan / 2; }
  const step = niceStep((max - min) / 4); max = Math.ceil(max / step) * step; min = Math.floor(min / step) * step;
  const y = (v) => ((max - v) / (max - min)) * plotH;
  const fmt = (n) => new Intl.NumberFormat('ja-JP').format(Math.round(n));
  const lastY = y(candles[candles.length - 1].close);
  for (let v = min; v <= max + step / 2; v += step) { s.append(svg('line', { x1: 0, x2: plotW, y1: y(v), y2: y(v) }, 'tk-grid')); if (Math.abs(y(v) - lastY) < 14) continue; const t = svg('text', { x: plotW + 6, y: Math.min(plotH, Math.max(10, y(v) + 4)) }, 'tk-axis'); t.textContent = fmt(v); s.append(t); }
  const slot = plotW / Math.max(candles.length, 12), bw = Math.max(3, slot * 0.6), vmax = Math.max(1, ...candles.map((c) => c.volume));
  candles.forEach((c, i) => {
    const up = c.close >= c.open, cls = up ? 'up' : 'down', cx = i * slot + slot / 2;
    s.append(svg('line', { x1: cx, x2: cx, y1: y(c.high), y2: y(c.low) }, `tk-wick ${cls}`));
    s.append(svg('rect', { x: cx - bw / 2, y: Math.min(y(c.open), y(c.close)), width: bw, height: Math.max(2, Math.abs(y(c.open) - y(c.close))), rx: 1 }, `tk-body ${cls}`));
    if (volume) { const vh = Math.max(2, (c.volume / vmax) * (volH - 4)); s.append(svg('rect', { x: cx - bw / 2, y: height - vh, width: bw, height: vh }, `tk-vol ${cls}`)); }
  });
  const last = candles[candles.length - 1];
  s.append(svg('line', { x1: 0, x2: plotW, y1: y(last.close), y2: y(last.close) }, 'tk-last'));
  const tag = svg('text', { x: plotW + 6, y: Math.max(10, y(last.close) + 4) }, 'tk-axis tk-last-label'); tag.textContent = fmt(last.close); s.append(tag);
  return s;
}

/** AWAI-4358 D31: Android text zoom (font scale) grows the bars' text but not the rem offsets of the fixed bars, so at
 * 200% the buy/sell bar slid under the tab bar and the page's last control stayed under both. Stack the bars and pad the
 * page from their measured heights instead. */
export function fitDock(root, p) {
  const nav = root.querySelector('.tk-tabs'), act = root.querySelector('.tk-actions'); if (!nav) return;
  const fit = () => {
    const n = nav.offsetHeight; if (act) act.style.insetBlockEnd = `${n}px`;
    const end = `${n + (act ? act.offsetHeight : 0) + 16}px`; p.style.paddingBlockEnd = end;
    // D106: the browser scrolls a focused control just into the window, which left it behind the bars in a short window.
    p.ownerDocument?.documentElement.style.setProperty('--tk-dock', end);
  };
  fit(); if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(fit); ro.observe(nav); if (act) ro.observe(act); }
}

export function renderTorihiki({ root, page, el, button, notify, client, state, keyStore, timeFormat }) {
  const p = page(state.view === 'ticket' ? L('注文', 'Order') : 'BTC-PERP', state.view === 'ticket' ? () => { state.view = null; draw(); } : undefined);
  p.classList.add('tk-page');
  const titleBar = p.querySelector('.app-bar'); titleBar.append(el('span', 'caption muted tk-sub', state.view === 'ticket' ? 'BTC-PERP · devnet' : L('Torihiki · 市場 #1', 'Torihiki · Market #1')));
  const main = el('div', 'tk-main'); p.append(main);
  state.tab ??= 'trade'; state.list ??= 'book'; state.span ??= '10'; state.side ??= 0; state.flags ??= 0; state.qty ??= 1; state.candles ??= {};
  // A new tab or view starts at the top; re-renders inside the same view keep the scroll position.
  // AWAI-4358 D79: after the defaults above. Before them the first key was 'undefined/undefined', so the redraw after the
  // key lookup looked like a new view and jumped the page to the top.
  const viewKey = `${state.tab}/${state.view}`; if (state.viewKey !== undefined && state.viewKey !== viewKey) queueMicrotask(() => window.scrollTo(0, 0)); state.viewKey = viewKey;
  const fmt = (n) => new Intl.NumberFormat('ja-JP').format(n);
  // AWAI-4358 D50: the fetch time was always formatted as ja-JP (24-hour, Japanese order) even in an English UI and under
  // Android's 12-hour setting. client.js passes a formatter with the UI locale and native.is24Hour.
  const time = timeFormat ?? ((d) => new Intl.DateTimeFormat(document.documentElement.lang || 'ja-JP', { timeStyle: 'medium' }).format(d));
  const chip = (text, tone = 'neutral') => el('span', `tk-chip ${tone}`, text);
  const stat = (label, value) => { const d = el('div', 'tk-stat'); d.append(el('span', 'caption muted', label), el('strong', '', value)); return d; };
  const banner = (n) => { const b = el('section', `tk-banner ${n.tone}`); b.setAttribute('role', n.tone === 'error' ? 'alert' : 'status'); b.append(el('strong', '', n.title), el('p', '', n.body)); if (n.retry) b.append(button(L('再試行', 'Retry'), n.retry, 'button tonal tk-retry')); return b; };
  const segs = (items, current, pick, label) => { const g = el('div', 'tk-segs'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', label); for (const [v, t] of items) { const b = button(t, () => { pick(v); draw(); }, 'tk-seg'); b.setAttribute('aria-pressed', String(v === current)); g.append(b); } return g; };
  const denied = (e) => /not approved/.test(e?.message || '');
  if (!client) { main.append(banner({ tone: 'error', title: L('通信の宣言を確認できません', 'Network declaration could not be confirmed'), body: L('この端末では取得も発注もできません。何も送信していません。', 'This device can neither get data nor place orders. Nothing was sent.') })); return; }
  if (state.key === undefined) { state.key = null; loadKey(keyStore).then((k) => { state.key = k; draw(); }).catch(() => { state.key = null; }); }

  // AWAI-4358 D65: every control (tabs, Buy/Sell, segments, chips) calls draw(), which rebuilds the page, so a keyboard
  // user's focus fell to <body> after each activation (7 of 7 controls measured). draw() now puts focus back on the
  // same control in the new page (by id, else by tag, text and position); when the control is gone (a new view), on
  // the page heading so the change is announced.
  function draw() {
    const a = document.activeElement, keep = a && a !== document.body && root.contains(a) ? focusKey(a) : null;
    root.replaceChildren(); renderTorihiki({ root, page, el, button, notify, client, state, keyStore, timeFormat });
    if (keep && document.activeElement === document.body) restoreFocus(keep);
  }
  function focusKey(a) { const text = (a.getAttribute('aria-label') || a.textContent || '').trim(); const same = [...root.querySelectorAll(a.tagName)].filter((x) => (x.getAttribute('aria-label') || x.textContent || '').trim() === text); return { id: a.id, tag: a.tagName, text, n: Math.max(0, same.indexOf(a)) }; }
  function restoreFocus(k) {
    const byId = k.id ? root.querySelector(`#${CSS.escape(k.id)}`) : null;
    const same = byId ? [byId] : [...root.querySelectorAll(k.tag)].filter((x) => (x.getAttribute('aria-label') || x.textContent || '').trim() === k.text);
    const t = same[Math.min(k.n, same.length - 1)];
    if (t && !t.disabled) { t.focus({ preventScroll: true }); return; }
    const h = root.querySelector('h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  }
  function noticeFor(e, retry) {
    return denied(e) ? { tone: 'info', title: L('拒否しました', 'Declined'), body: state.at ? L(`拒否した取得は送信していません。表示中の値は ${time(state.at)} の取得のままです。`, `The declined request was not sent. The values shown are from ${time(state.at)}.`) : L('何も送信していません。必要なときにもう一度取得できます。', 'Nothing was sent. You can get the data again when you need it.') }
      : { tone: 'error', title: L('取得できませんでした', 'Could not get the data'), body: L(`${failureText(e)} 値は推測しません。`, `${failureText(e)} Values are not guessed.`), retry };
  }
  /** Run reads one after another; each is its own consent. Stops at the first denial or error. */
  async function fetchAll(ops) {
    state.busy = true; state.notice = null; draw();
    try {
      for (const [op, keyName, arg] of ops) {
        const v = await client.read(op, arg);
        if (keyName === 'head') { const prev = state.head; if (prev && prev.height === v.height && state.headAt && Date.now() - state.headAt > 60000) state.stale = { height: v.height, since: state.headAt }; else if (!prev || prev.height !== v.height) state.stale = null; state.headAt = state.headAt && prev?.height === v.height ? state.headAt : Date.now(); }
        if (keyName.startsWith('candles:')) state.candles[keyName.slice(8)] = v; else state[keyName] = v;
        state.at = new Date();
      }
    } catch (e) { state.notice = noticeFor(e, () => fetchAll(ops)); }
    finally { state.busy = false; draw(); }
  }
  const fetchButton = (label, ops, cls = 'button') => { const b = button(state.busy ? L('取得しています…', 'Getting…') : label, () => fetchAll(ops), cls); b.disabled = !!state.busy; return b; };

  // ── shared header ──
  const chips = el('div', 'tk-chips'); chips.append(chip(L('devnet・デモ専用', 'devnet · demo only'), 'warning'), chip(L('単一シーケンサー', 'Single sequencer')), chip(L('担保の裏付けなし', 'No collateral backing')));
  if (state.view !== 'ticket') main.append(chips);
  if (state.notice) main.append(banner(state.notice));
  if (state.stale && state.view !== 'ticket') main.append(banner({ tone: 'warning', title: L('チェーンが進んでいない可能性', 'The chain may have stopped'), body: L(`ブロック高は ${fmt(state.stale.height)} のまま（${time(new Date(state.stale.since))} から）。表示中の価格は最新とは限りません。`, `The block height has stayed at ${fmt(state.stale.height)} (since ${time(new Date(state.stale.since))}). The prices shown may not be current.`) }));
  if (state.lastTx && state.view !== 'ticket' && state.tab === 'trade') {
    const t = state.lastTx;
    main.append(banner(t.ok ? { tone: 'info', title: L('devnet に送信しました', 'Sent to devnet'), body: L(`${t.summary}。ノードが受け付けた高さ ${fmt(t.height)}。約定は「口座」で確認できます。`, `${t.summary}. Accepted by the node at height ${fmt(t.height)}. Check fills in Account.`) }
      : { tone: 'error', title: L('受け付けられませんでした', 'Not accepted'), body: L(`${REASON_TEXT_OF()[t.reason] || t.reason || '理由不明'}${t.nonceSpent ? '' : ' ノードでは何も変わっていません。'}`, `${REASON_TEXT_OF()[t.reason] || t.reason || 'Unknown reason'}${t.nonceSpent ? '' : ' Nothing changed on the node.'}`) }));
  }

  const marketOps = [['read-market', 'market'], ['read-book', 'book']];
  function priceHeader() {
    const m = state.market, h = el('div', 'tk-price');
    h.append(el('span', 'caption muted', L('マーク価格', 'Mark price')));
    const row = el('div', 'tk-price-row'); row.append(el('strong', 'tk-mark', m ? fmt(m.mark) : '—'));
    if (m) row.append(chip(L(`${m.last >= m.mark ? '▲' : '▼'} 直近 ${fmt(m.last)}`, `${m.last >= m.mark ? '▲' : '▼'} Last ${fmt(m.last)}`), m.last >= m.mark ? 'up' : 'down'));
    else row.append(chip(L('未取得', 'Not fetched')));
    h.append(row); return h;
  }
  function chartCard(span, big) {
    const c = state.candles[span];
    const wrap = el('div', big ? 'tk-chart-wrap big' : 'tk-chart-wrap');
    if (c) {
      wrap.append(candleChart(c.candles, big ? { height: 300, volume: true } : { height: 150 }));
      if (c.truncated) wrap.append(el('p', 'caption muted', L(`ノードに古いブロックがないため ${c.candles.length} 本です。`, `Only ${c.candles.length} candles: the node has no older blocks.`)));
    } else wrap.append(el('p', 'caption muted', L('チャートはまだ取得していません。', 'The chart has not been fetched yet.')), fetchButton(L('チャートを取得', 'Get chart'), [[`read-candles-${span}`, `candles:${span}`]], 'button tonal'));
    return wrap;
  }

  if (state.view === 'ticket') return ticket();
  ({ trade, chart, account }[state.tab] || trade)();
  tabs();
  fitDock(root, p);

  function trade() {
    if (!state.market) {
      main.append(priceHeader());
      const card = el('section', 'card tk-empty'); card.append(el('h2', '', L('まだ何も取得していません', 'Nothing fetched yet')), el('p', 'muted', L('取得するときに、接続先と送る情報を確認する画面が開きます。自動では通信しません。', 'When you get data, a screen shows where it connects and what it sends. Nothing connects automatically.')), fetchButton(L('価格と板を取得', 'Get prices and order book'), marketOps));
      main.append(card);
    } else {
      const m = state.market; main.append(priceHeader());
      const stats = el('div', 'tk-stats'); stats.append(stat(L('オラクル', 'Oracle'), fmt(m.oracle) + (m.oracleStale ? L('（古い）', ' (stale)') : '')), stat(L('建玉', 'Open interest'), fmt(m.openInterest)), stat(L('資金調達率（生値）', 'Funding rate (raw)'), String(m.fundingRate)), stat(L('最大', 'Max'), m.maxLeverage === null ? '—' : `${m.maxLeverage}×`));
      main.append(stats);
      main.append(segs([['1', L('1 ブロック', '1 block')], ['10', L('10 ブロック', '10 blocks')], ['50', L('50 ブロック', '50 blocks')]], state.span, (v) => { state.span = v; }, L('ローソク足の幅', 'Candle width')), chartCard(state.span, false));
      main.append(segs([['book', L('板', 'Order book')], ['trades', L('約定', 'Trades')]], state.list, (v) => { state.list = v; }, L('表示', 'View')));
      main.append(state.list === 'book' ? bookList() : tradeList());
      main.append(el('p', 'caption muted', L(`最終取得 ${time(state.at)} · 自動更新しません`, `Last fetched ${time(state.at)} · does not refresh automatically`)), fetchButton(L('価格と板を更新', 'Refresh prices and order book'), marketOps, 'button tonal'));
    }
    const act = el('div', 'tk-actions');
    const best = (s) => state.book?.[s]?.[0]?.level;
    for (const [label, side, cls, lvl] of [[L('買う', 'Buy'), 0, 'up', best('asks')], [L('売る', 'Sell'), 1, 'down', best('bids')]]) {
      const b = button('', () => { state.view = 'ticket'; state.side = side; state.level = lvl ?? state.market?.mark ?? state.level; draw(); }, `tk-big ${cls}`);
      b.append(el('strong', '', label), el('span', 'caption', lvl ? L(`${fmt(lvl)} で`, `at ${fmt(lvl)}`) : L('価格を選ぶ', 'Pick a price'))); act.append(b);
    }
    root.append(act);
  }
  function bookList() {
    const b = state.book; const box = el('div', 'tk-book');
    if (!b) { box.append(el('p', 'caption muted', L('板はまだ取得していません。', 'The order book has not been fetched yet.'))); return box; }
    const head = el('div', 'tk-row tk-head'); head.append(el('span', '', L('価格', 'Price')), el('span', '', L('数量', 'Quantity'))); box.append(head);
    const asks = [...b.asks].reverse(), all = [...b.asks, ...b.bids];
    const cum = (rows) => { let t = 0; return rows.map((r) => (t += r.qty)); };
    const maxCum = Math.max(1, ...cum(b.asks), ...cum(b.bids));
    const row = (r, c, side) => { const d = el('div', `tk-row tk-level ${side}`); d.style.setProperty('--depth', `${Math.round((c / maxCum) * 100)}%`); d.append(el('span', 'tk-px', fmt(r.level)), el('span', '', fmt(r.qty))); return d; };
    const askCum = cum(b.asks).reverse();
    asks.forEach((r, i) => box.append(row(r, askCum[i], 'ask')));
    const spread = b.asks[0] && b.bids[0] ? b.asks[0].level - b.bids[0].level : null;
    const mid = el('div', 'tk-row tk-spread'); mid.append(el('span', '', spread === null ? L('スプレッド —', 'Spread —') : L(`スプレッド ${fmt(spread)}`, `Spread ${fmt(spread)}`)), el('span', '', L(`売り ${b.asks.length} 段 · 買い ${b.bids.length} 段`, `${b.asks.length} asks · ${b.bids.length} bids`))); box.append(mid);
    const bidCum = cum(b.bids); b.bids.forEach((r, i) => box.append(row(r, bidCum[i], 'bid')));
    if (!all.length) box.append(el('p', 'caption muted', L('注文はありません。', 'No orders.')));
    return box;
  }
  function tradeList() {
    const box = el('div', 'tk-book');
    if (!state.trades) { box.append(el('p', 'caption muted', L('約定はまだ取得していません。', 'Trades have not been fetched yet.')), fetchButton(L('約定を取得', 'Get trades'), [['read-trades', 'trades']], 'button tonal')); return box; }
    const head = el('div', 'tk-row tk-head tk-trade'); head.append(el('span', '', L('売買', 'Side')), el('span', '', L('価格', 'Price')), el('span', '', L('数量', 'Quantity')), el('span', '', L('高さ', 'Height'))); box.append(head);
    for (const t of state.trades.slice(0, 20)) { const r = el('div', 'tk-row tk-trade'); r.append(el('span', t.side === 0 ? 'up' : 'down', t.side === 0 ? L('▲ 買い', '▲ Buy') : L('▼ 売り', '▼ Sell')), el('span', '', fmt(t.level)), el('span', '', fmt(t.qty)), el('span', 'muted', `#${t.height}`)); box.append(r); }
    if (!state.trades.length) box.append(el('p', 'caption muted', L('約定はありません。', 'No trades.')));
    box.append(fetchButton(L('約定を更新', 'Refresh trades'), [['read-trades', 'trades']], 'button text'));
    return box;
  }
  function chart() {
    const c = state.candles[state.span], last = c?.candles.at(-1);
    const stats = el('div', 'tk-stats'); for (const [l, k] of [[L('始値', 'Open'), 'open'], [L('高値', 'High'), 'high'], [L('安値', 'Low'), 'low'], [L('終値', 'Close'), 'close']]) stats.append(stat(l, last ? fmt(last[k]) : '—'));
    main.append(stats, segs([['1', L('1 ブロック', '1 block')], ['10', L('10 ブロック', '10 blocks')], ['50', L('50 ブロック', '50 blocks')]], state.span, (v) => { state.span = v; }, L('ローソク足の幅', 'Candle width')), chartCard(state.span, true));
    const legend = el('div', 'tk-chips'); legend.append(chip(L('▲ 上昇の足', '▲ Up candle'), 'up'), chip(L('▼ 下落の足', '▼ Down candle'), 'down'), chip(L('下段: 出来高', 'Bottom: volume'))); main.append(legend);
    if (c) main.append(el('p', 'caption muted', L(`1 本 = ${state.span} ブロック · 最終取得 ${time(state.at)} · 自動更新しません`, `1 candle = ${state.span} blocks · last fetched ${time(state.at)} · does not refresh automatically`)), fetchButton(L('チャートを更新', 'Refresh chart'), [[`read-candles-${state.span}`, `candles:${state.span}`]], 'button tonal'));
  }
  function account() {
    const k = state.key, a = k && state.account?.account === k.account ? state.account : null;
    if (!k) {
      const card = el('section', 'card tk-key'); card.append(el('h2', '', L('この端末の鍵', 'This device\'s key')), el('p', '', L('発注にはこの端末の鍵が必要です。秘密鍵は端末の外へ出せない形で保存し、送るのは公開鍵と署名だけです。', 'Placing orders needs a key on this device. The private key is stored so it cannot leave the device; only the public key and signatures are sent.')),
        button(L('鍵を作成', 'Create key'), async () => { try { state.key = await createKey(keyStore); state.account = null; notify(L('鍵を作成しました。通信はしていません。', 'Key created. Nothing was sent.')); } catch (e) { state.notice = { tone: 'error', title: L('鍵を作れませんでした', 'Could not create the key'), body: e.message }; } draw(); }));
      main.append(card); return;
    }
    const eq = el('div', 'tk-price'); eq.append(el('span', 'caption muted', L('評価額（生値）', 'Value (raw)')), el('strong', 'tk-mark', a ? fmt(a.equity) : '—')); main.append(eq);
    if (a) {
      const stats = el('div', 'tk-stats'); stats.append(stat(L('担保', 'Collateral'), fmt(a.collateral)), stat(L('使える担保', 'Free collateral'), fmt(a.freeCollateral)), stat(L('清算対象', 'Liquidatable'), a.liquidatable ? L('はい', 'Yes') : L('いいえ', 'No'))); main.append(stats);
      main.append(el('h2', 'tk-h', L('ポジション', 'Positions')));
      if (!a.positions.length) main.append(el('p', 'caption muted', L('ポジションはありません。', 'No positions.')));
      for (const x of a.positions) {
        const card = el('section', 'card tk-pos'); const top = el('div', 'tk-pos-top');
        top.append(el('strong', '', L(`市場 #${x.market}`, `Market #${x.market}`)), chip(L(`${x.size > 0 ? '▲ 買い' : '▼ 売り'} ${fmt(Math.abs(x.size))}`, `${x.size > 0 ? '▲ Buy' : '▼ Sell'} ${fmt(Math.abs(x.size))}`), x.size > 0 ? 'up' : 'down'), el('strong', x.unrealized >= 0 ? 'up' : 'down', `${x.unrealized >= 0 ? '+' : '−'}${fmt(Math.abs(x.unrealized))}`));
        const s = el('div', 'tk-stats'); s.append(stat(L('建値', 'Entry'), fmt(x.entry)), stat(L('未実現損益', 'Unrealized P&L'), `${x.unrealized >= 0 ? '+' : '−'}${fmt(Math.abs(x.unrealized))}`));
        card.append(top, s); main.append(card);
      }
      main.append(el('p', 'caption muted', L(`最終取得 ${time(state.at)} · 注文の一覧はノードが返さないため、取消は「全注文を取消」だけです。`, `Last fetched ${time(state.at)} · the node does not list orders, so the only cancel is Cancel all orders.`)));
    }
    main.append(fetchButton(a ? L('口座を更新', 'Refresh account') : L('口座を取得', 'Get account'), [['read-account', 'account', k.account]], a ? 'button tonal' : 'button'));
    const key = el('section', 'card tk-key'); key.append(el('h2', '', L('この端末の鍵', 'This device\'s key')), el('p', 'caption', L(`口座 ${k.account} · 公開鍵 ${k.pubkey.slice(0, 12)}… · 秘密鍵は端末の外へ出しません。`, `Account ${k.account} · public key ${k.pubkey.slice(0, 12)}… · the private key never leaves this device.`))); main.append(key);
    const cancelButton = (go) => { const b = button(L('全注文を取消', 'Cancel all orders'), go, 'button danger-fill'); if (state.head && !supports(state.head, 'cancel-all')) { b.disabled = true; b.title = L('このノードは未対応', 'Not supported by this node'); } return b; };
    const acts = el('div', 'tk-pair');
    acts.append(button(L('devnet 資金を受け取る', 'Get devnet funds'), () => withPrereq(() => { const t = buildTx('deposit', { amount: 1000000 }); confirmSign(L('devnet 資金を受け取る', 'Get devnet funds'), [[L('口座', 'Account'), String(k.account)], [L('量', 'Amount'), fmt(t.amount)], [L('チェーン', 'Chain'), state.head.chainId]], () => send('request-devnet-funds', t, L('devnet 資金 1,000,000 を受け取り', 'Get 1,000,000 in devnet funds'))); }), 'button tonal'),
      cancelButton(() => withPrereq(() => { if (!supports(state.head, 'cancel-all')) throw Error(L(`このノード（版 ${state.head.codeVersion ?? '不明'}）は全注文の取消に対応していません。何も送信していません。`, `This node (version ${state.head.codeVersion ?? 'unknown'}) does not support cancelling all orders. Nothing was sent.`)); const t = buildTx('cancel-all'); confirmSign(L('市場 #1 の注文をすべて取り消しますか？', 'Cancel all orders in market #1?'), [[L('口座', 'Account'), String(k.account)], [L('チェーン', 'Chain'), state.head.chainId]], () => send('cancel-all', t, L('全注文の取消', 'Cancel all orders'))); })));
    main.append(acts);
    if (state.head && !supports(state.head, 'cancel-all')) main.append(el('p', 'caption muted', L(`接続中のノード（版 ${state.head.codeVersion ?? '不明'}）は全注文の取消に対応していません。`, `The connected node (version ${state.head.codeVersion ?? 'unknown'}) does not support cancelling all orders.`)));
    const node = el('section', 'card tk-node'); node.append(el('h2', '', L('ノード', 'Node')));
    if (state.head) { const s = el('div', 'tk-stats'); s.append(stat(L('チェーン', 'Chain'), state.head.chainId), stat(L('高さ', 'Height'), fmt(state.head.height)), stat(L('合意', 'Consensus'), state.head.consensus.startsWith('none') ? L('単一シーケンサー', 'Single sequencer') : state.head.consensus)); node.append(s); }
    node.append(fetchButton(state.head ? L('ノードを更新', 'Refresh node') : L('ノードの状態を取得', 'Get node status'), [['read-head', 'head']], 'button text')); main.append(node);
    main.append(button(L('この端末の鍵を削除', 'Delete this device\'s key'), () => {
      const d = document.createElement('dialog');
      d.append(el('h2', '', L('この端末の鍵を削除しますか？', 'Delete this device\'s key?')), el('p', 'muted', L(`口座 ${k.account} には、この鍵なしでは二度と署名できません（devnet のみ）。取り消せません。`, `Without this key, account ${k.account} can never be signed for again (devnet only). This cannot be undone.`)),
        button(L('削除', 'Delete'), async () => { d.close(); await deleteKey(keyStore); state.key = null; state.account = null; notify(L('鍵を削除しました。', 'Key deleted.')); draw(); }, 'button danger'), button(L('残す', 'Keep'), () => d.close(), 'button tonal'));
      d.lastChild.autofocus = true; // AWAI-4358 D66: the dialog opens on Keep, not on the irreversible Delete.
      d.addEventListener('close', () => d.remove(), { once: true }); document.body.append(d); settleDialog(nameDialog(d)).showModal();
    }, 'button text'));
  }
  function ticket() {
    const m = state.market, b = state.book;
    main.append(segs([[0, L('買い', 'Buy')], [1, L('売り', 'Sell')]], state.side, (v) => { state.side = v; }, L('売買', 'Side')));
    main.lastChild.classList.add('tk-side', state.side === 0 ? 'buy' : 'sell');
    main.append(segs([[0, L('指値', 'Limit')], [1, L('成行（すぐ約定・IOC）', 'Market (fill now, IOC)')]], state.flags, (v) => { state.flags = v; }, L('注文の種類', 'Order type')));
    const field = (label, id, value, unit, min, max, set) => { const f = el('div', 'field tk-field'), l = el('label', '', label), box = el('div', 'tk-input'), i = el('input'); i.id = id; i.type = 'number'; i.inputMode = 'numeric'; i.step = '1'; i.min = String(min); i.max = String(max); i.value = value === undefined ? '' : String(value);
      // AWAI-4358 D64: an out-of-range or fractional entry (0, -5, 1.5) went into the order silently: the field looked
      // normal and the summary used it; only buildTx refused it, after the user had consented to two network reads.
      // Now the entry stays as typed with a message, the value is cleared, and Sign and send is disabled. Every change
      // re-renders the ticket, so focus goes back to this field (it fell to <body> after Enter).
      const bad = state.bad?.[id], err = el('p', 'caption tk-error'); err.id = `${id}-error`;
      if (bad !== undefined) { i.value = bad; i.setAttribute('aria-invalid', 'true'); i.setAttribute('aria-describedby', err.id); err.setAttribute('role', 'alert'); err.textContent = L(`${fmt(min)}〜${fmt(max)} の整数を入れてください。`, `Enter a whole number from ${fmt(min)} to ${fmt(max)}.`); } else err.hidden = true;
      i.addEventListener('change', () => { state.bad ??= {}; if (i.value !== '' && i.checkValidity()) { delete state.bad[id]; set(i.valueAsNumber); } else { state.bad[id] = i.value; set(undefined); }
        // D97: what commits the entry is usually a press on another control or Tab, and it is not finished yet. Redrawing
        // here removed the pressed control, so the click was lost (type 3, press Sell: still Buy), and took the focus
        // back from Tab. Redraw afterwards; draw() keeps the focus where it then is.
        const redraw = () => setTimeout(() => { if (i.isConnected) draw(); });
        if (pressing) window.addEventListener('mouseup', redraw, { once: true }); else redraw(); });
      l.htmlFor = id; box.append(i, el('span', 'muted', unit)); f.append(l, box, err); return f; };
    state.level ??= m?.mark;
    main.append(field(L('価格（レベル）', 'Price (level)'), 'tk-level', state.level, L('生値', 'Raw'), 1, 1048575, (v) => { state.level = v; }));
    const quick = el('div', 'tk-chips'); for (const [l, v] of [[L('最良売り', 'Best ask'), b?.asks[0]?.level], [L('マーク', 'Mark'), m?.mark], [L('最良買い', 'Best bid'), b?.bids[0]?.level]]) if (v) quick.append(button(`${l} ${fmt(v)}`, () => { state.level = v; if (state.bad) delete state.bad['tk-level']; draw(); }, 'tk-chip neutral tk-pick')); main.append(quick);
    main.append(field(L('数量', 'Quantity'), 'tk-qty', state.qty, L('ロット', 'Lots'), 1, 1e9, (v) => { state.qty = v; }));
    const qq = el('div', 'tk-chips'); for (const v of [1, 2, 5, 10]) qq.append(button(String(v), () => { state.qty = v; if (state.bad) delete state.bad['tk-qty']; draw(); }, 'tk-chip neutral tk-pick')); main.append(qq);
    const notional = Number.isSafeInteger(state.level) && Number.isSafeInteger(state.qty) ? state.level * state.qty : null;
    const sum = el('section', 'card tk-summary');
    const line = (k, v) => { const r = el('div', 'tk-line'); r.append(el('span', 'muted', k), el('strong', '', v)); sum.append(r); };
    line(L('注文額（生値）', 'Order value (raw)'), notional === null ? '—' : fmt(notional));
    line(L(`必要証拠金（${m?.initialMarginRate ? (m.initialMarginRate / RATE_SCALE * 100).toFixed(2) + '%' : '—'}）`, `Required margin (${m?.initialMarginRate ? (m.initialMarginRate / RATE_SCALE * 100).toFixed(2) + '%' : '—'})`), notional !== null && m?.initialMarginRate ? fmt(Math.ceil(notional * m.initialMarginRate / RATE_SCALE)) : '—');
    line(L(`手数料（テイカー ${m?.takerFeeRate ? (m.takerFeeRate / RATE_SCALE * 100).toFixed(3) + '%' : '—'}）`, `Fee (taker ${m?.takerFeeRate ? (m.takerFeeRate / RATE_SCALE * 100).toFixed(3) + '%' : '—'})`), notional !== null && m?.takerFeeRate ? fmt(Math.ceil(notional * m.takerFeeRate / RATE_SCALE)) : '—');
    line(L('清算価格', 'Liquidation price'), L('送信前は計算しません', 'Not calculated before sending')); main.append(sum);
    if (!state.key) { main.append(banner({ tone: 'warning', title: L('この端末の鍵がありません', 'No key on this device'), body: L('「口座」で鍵を作成すると発注できます。', 'Create a key in Account to place orders.') })); return; }
    const side = state.side === 0 ? L('買い', 'Buy') : L('売り', 'Sell');
    const shown = [state.qty, state.level];
    const order = () => withPrereq(() => {
      const t = buildTx('order', { side: state.side, level: state.level, qty: state.qty, flags: state.flags });
      confirmSign(L('この注文を送信しますか？', 'Send this order?'), [[L('市場', 'Market'), '#1 BTC-PERP'], [L('売買', 'Side'), side], [L('価格（レベル）', 'Price (level)'), fmt(t.level)], [L('数量', 'Quantity'), fmt(t.qty)], [L('種類', 'Type'), t.flags === 1 ? L('成行（IOC）', 'Market (IOC)') : L('指値', 'Limit')], [L('口座', 'Account'), String(state.key.account)], [L('チェーン', 'Chain'), state.head.chainId]],
        () => send('submit-order', t, `${side} ${fmt(t.qty)} @ ${fmt(t.level)}`, true));
    });
    // D97: never act on a button that still shows the order as it was before the last entry; show the new one first.
    const go = button('', () => { if (shown[0] !== state.qty || shown[1] !== state.level) draw(); else order(); }, `tk-big ${state.side === 0 ? 'up' : 'down'} tk-submit`);
    if (Object.keys(state.bad ?? {}).length || !Number.isSafeInteger(state.qty) || !Number.isSafeInteger(state.level)) go.disabled = true;
    go.append(el('strong', '', L(`${side} ${state.qty ?? '—'} を署名して送る`, `Sign and send ${side} ${state.qty ?? '—'}`)), el('span', 'caption', L('送信先と内容を確認する画面が続きます', 'A screen to check the destination and contents comes next')));
    main.append(go, el('p', 'caption muted', L('devnet・デモ専用。実際の資産は動きません。署名にはこの端末の鍵を使い、秘密鍵は端末の外へ出ません。', 'devnet · demo only. No real assets move. Signing uses this device\'s key, and the private key never leaves the device.')));
  }
  function tabs() {
    const nav = el('nav', 'tk-tabs'); nav.setAttribute('aria-label', 'Torihiki');
    // AWAI-4358 D58: the tabs are navigation, marked like the Store's nav (aria-current=page on the selected one). With
    // aria-pressed TalkBack read each tab as a toggle button ("Chart, toggle button, not pressed").
    for (const [k, l] of [['trade', L('取引', 'Trade')], ['chart', L('チャート', 'Chart')], ['account', L('口座', 'Account')]]) { const b = button('', () => { state.tab = k; state.view = null; draw(); }, 'tk-tab'); if (state.tab === k) b.setAttribute('aria-current', 'page'); const pill = el('span', 'tk-pill'); pill.append(icon(k)); b.append(pill, el('span', '', l)); nav.append(b); }
    root.append(nav);
  }
  /** Signing needs this session's devnet /head and the account's next nonce; each read is its own consent. */
  async function withPrereq(go) {
    try {
      const k = state.key; if (!k) throw Error(L('先に「口座」で鍵を作成してください。', 'Create a key in Account first.'));
      const ops = []; if (!state.head) ops.push(['read-head', 'head']); if (!state.account || state.account.account !== k.account) ops.push(['read-account', 'account', k.account]);
      for (const [op, key, arg] of ops) { state[key] = await client.read(op, arg); state.at = new Date(); }
      if (!isDevnet(state.head.chainId)) throw Error(L(`接続先のチェーン（${state.head.chainId}）は devnet ではないため署名しません。`, `The connected chain (${state.head.chainId}) is not devnet, so nothing is signed.`));
      protocolFor(state.head);
      go();
    } catch (e) { state.notice = denied(e) ? noticeFor(e) : { tone: 'error', title: L('送信できません', 'Cannot send'), body: failureText(e) }; draw(); }
  }
  // The person checks what will be signed here; the broker's trusted consent then decides whether it is sent.
  function confirmSign(title, lines, go) {
    const d = document.createElement('dialog');
    const dl = el('dl'); for (const [k, v] of lines) dl.append(el('dt', '', k), el('dd', '', v));
    d.append(el('h2', '', title), dl, el('p', 'caption muted', L('次の確認画面で送信を許可すると、この内容を端末の鍵で署名して devnet ノードへ送ります。', 'If you allow sending on the next screen, this is signed with the device key and sent to the devnet node.')),
      button(L('署名して送信へ', 'Continue to sign and send'), () => { d.close(); go(); }), button(L('やめる', 'Cancel'), () => d.close(), 'button tonal'));
    d.addEventListener('close', () => d.remove(), { once: true }); document.body.append(d); settleDialog(nameDialog(d)).showModal();
  }
  async function send(operation, t, summary, toTrade) {
    try {
      const r = await client.submit(operation, state.key, state.head, state.account.nextNonce, t);
      if (r.nonceSpent) state.account = { ...state.account, nextNonce: state.account.nextNonce + 1 };
      state.lastTx = { operation, summary, ...r, at: new Date() }; state.notice = null;
      if (toTrade) { state.view = null; state.tab = 'trade'; }
      notify(r.ok ? L(`${summary}を送信しました（ブロック ${r.height}）`, `Sent ${summary} (block ${r.height})`) : L(`受け付けられませんでした: ${REASON_TEXT_OF()[r.reason] || r.reason || '理由不明'}`, `Not accepted: ${REASON_TEXT_OF()[r.reason] || r.reason || 'Unknown reason'}`), !r.ok);
    } catch (e) { state.notice = denied(e) ? { tone: 'info', title: L('送信をやめました', 'Sending cancelled'), body: L('何も送信していません。署名は破棄しました。', 'Nothing was sent. The signature was discarded.') } : sendFailureNotice(e); }
    draw();
  }
}
