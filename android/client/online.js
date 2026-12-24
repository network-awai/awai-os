import { clientRuntimeProblems, createClientConsentHost, createClientOperationBroker, clientRuntimeConnectSrc } from './runtime.js';
import { verifyKeyList, authentic, base64Bytes, CATALOG } from './key-list.js';

// Pins: one catalog envelope plus one APK pin per app id. Each pin is an exact immutable URL under
// this repository's pinned revision; per-app byte budgets are enforced again by the host Catalog.
// The values of android/store-limits.json; android/tests/store-limits.test.mts fails when they differ (AWAI-4156).
export const MAX_PINNED_APPS = 64;
export const MAX_PIN_BYTES = 32768;
export const MAX_CATALOG_BYTES = 131072;
export const MAX_CATALOG_SIGNATURE_CHARS = 8192;
export const MAX_APK_BYTES = 67108864;
// Why a download did not happen. The WebView reports a refused request and a dead network with the same
// "Failed to fetch", so the reason is decided from what the host knows, not from that text.
export const isOffline = pins => pins==null || (typeof pins==='object' && !Array.isArray(pins) && Object.keys(pins).length===1 && pins.state==='offline');
const DOWNLOAD_REASON=Object.freeze({
  'pins-invalid':{ja:'このストアに入っている配信先の情報を確認できないため、取得を止めています。',en:'Downloads are stopped because the download details in this Store could not be verified.'},
  'offline-build':{ja:'このストアは端末内のアプリだけを扱います。外からは取得しません。',en:'This Store only handles apps already on the device. It does not download.'},
  'network':{ja:'配信元につながりませんでした。通信の状態を確かめて、もう一度試してください。',en:'The download source could not be reached. Check the connection and try again.'},
  'refused':{ja:'取得を取りやめました。',en:'The download was cancelled.'},
});
export function downloadReason(hostState,error){
  if(hostState==='invalid')return 'pins-invalid';
  if(hostState==='offline')return 'offline-build';
  if(error?.name==='AbortError')return 'refused';
  if(error instanceof TypeError&&/fetch|network|load failed/i.test(error.message))return 'network';
  return 'content'; // signature, size, digest, expiry: the error already says which
}
export function explainDownload(hostState,error,locale='ja'){
  const code=downloadReason(hostState,error);
  if(code==='content')return error;
  const explained=Error(DOWNLOAD_REASON[code][resolveLocale(locale)]);explained.code=code;return explained;
}
const APP_ID=/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){1,5}$/;
const SAFE_REL_PATH=/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
function validPin(entry,revision,ceiling){
  if(!entry||typeof entry!=='object'||Array.isArray(entry)||typeof entry.url!=='string')throw Error('配信先の固定情報を確認できません。');
  const pinKeys=Object.keys(entry);
  if(pinKeys.length!==3||!Object.hasOwn(entry,'url')||!Object.hasOwn(entry,'sha256')||!Object.hasOwn(entry,'maxBytes'))throw Error('配信先の固定情報を確認できません。');
  const prefix=`https://raw.githubusercontent.com/network-awai/awai-os/${revision}/store/distribution/`;
  if(!entry.url.startsWith(prefix)||entry.url.length<=prefix.length)throw Error('配信先の固定情報を確認できません。');
  const rel=entry.url.slice(prefix.length);
  if(!SAFE_REL_PATH.test(rel)||rel.split('/').some(seg=>seg==='.'||seg==='..'))throw Error('配信先の固定情報を確認できません。');
  const u=new URL(entry.url);
  if(u.origin!=='https://raw.githubusercontent.com'||u.port||u.search||u.hash||u.username||u.password||u.href!==entry.url||!entry.sha256?.match(/^[0-9a-f]{64}$/)||!Number.isSafeInteger(entry.maxBytes)||entry.maxBytes<1||entry.maxBytes>ceiling)throw Error('配信先の固定情報を確認できません。');
}
export function validatePins(pins) {
  if (!pins || typeof pins!=='object' || Array.isArray(pins) || !/^[0-9a-f]{40}$/.test(pins.revision) || !pins.catalog || !pins.apks || typeof pins.apks!=='object' || Array.isArray(pins.apks)) throw Error('配信情報が未設定です。');
  const rootKeys=Object.keys(pins);
  if(rootKeys.length!==3||!Object.hasOwn(pins,'revision')||!Object.hasOwn(pins,'catalog')||!Object.hasOwn(pins,'apks'))throw Error('配信先の固定情報を確認できません。');
  const ids=Object.keys(pins.apks);
  if(ids.length<1||ids.length>MAX_PINNED_APPS||!ids.every(id=>APP_ID.test(id)))throw Error('配信先の固定情報を確認できません。');
  validPin(pins.catalog,pins.revision,MAX_CATALOG_BYTES);
  for(const id of ids)validPin(pins.apks[id],pins.revision,MAX_APK_BYTES);
  if(new TextEncoder().encode(JSON.stringify(pins)).length>MAX_PIN_BYTES)throw Error('配信先の固定情報を確認できません。');
  return pins;
}
const pinFor=(pins,kind)=>kind==='catalog'?pins.catalog:Object.hasOwn(pins.apks,kind)?pins.apks[kind]:null;
const operationFor=kind=>kind==='catalog'?'download-catalog':`download-apk-${kind}`;
// AWAI-3881 / AWAI-3729: every operation needs its finding-9 disclosure, in the same shape as
// apps/murakumo/client/download-contract.js (AWAI-3842). The catalog and every pinned
// APK are fetched from raw.githubusercontent.com; nothing but the pinned request leaves.
// Locale defaults to 'ja' matching otehon/shell/vendor/kotoba-client-runtime.js, with 'en' fallback.
const DOWNLOAD_DISCLOSURE=Object.freeze({
  ja:Object.freeze({
    countryName:'アメリカ合衆国',
    withdrawal:'取得が終わる前に中止する',
    note:'固定されたファイルの取得要求だけを送信します。HTTPS 通信には端末の IP アドレスも含まれます。',
    catalogData:Object.freeze(['要求元の IP アドレス','アプリの版','Store カタログの取得要求']),
    apkData:Object.freeze(['要求元の IP アドレス','アプリの版','固定されたアプリ配布物の取得要求']),
    catalogPurpose:'固定された Store カタログを取得する',
    apkPurpose:'Store カタログに固定されたアプリ配布物を取得する',
  }),
  en:Object.freeze({
    countryName:'United States',
    withdrawal:'cancel before it finishes',
    note:'Only the pinned file request is sent. Any HTTPS request also carries your IP address.',
    catalogData:Object.freeze(['request IP address','app version','store catalog request']),
    apkData:Object.freeze(['request IP address','app version','pinned app package request']),
    catalogPurpose:'download the pinned store catalog',
    apkPurpose:'download a pinned app package from the store catalog',
  }),
});
function resolveLocale(locale){
  return typeof locale==='string'&&locale.toLowerCase().startsWith('en')?'en':'ja';
}
// AWAI-4358 D102: the Store shows these reasons after its own prefix; English users got an English prefix and a Japanese
// reason. The checks throw Japanese (the tests and the runbook quote it) and the two entry points below put it into English.
const REASON_EN=Object.freeze({
  '配信先の固定情報を確認できません。':'The pinned download details could not be verified.',
  '配信情報が未設定です。':'No download source is set up.',
  '署名の鍵の一覧がありません。':'The list of signing keys is missing.',
  'カタログの形式を確認できません。':'The catalog format could not be verified.',
  'カタログの署名を確認できません。':'The catalog signature could not be verified.',
  '保存済みのカタログ履歴を確認できません。':'The saved catalog history could not be verified.',
  '有効期限またはカタログの巻き戻しを検出しました。':'The catalog has expired or is older than one already accepted.',
});
export function reasonIn(lang,error){
  const text=error?.message;if(lang!=='en'||typeof text!=='string')return error;
  const key=/^署名の鍵の一覧を確認できません（(.*)）。$/.exec(text);
  const english=key?`The list of signing keys could not be verified (${key[1]}).`:Object.hasOwn(REASON_EN,text)?REASON_EN[text]:null;
  return english?Error(english):error;
}
export function disclosureFor(kind,locale='ja'){
  const copy=DOWNLOAD_DISCLOSURE[resolveLocale(locale)];
  const isCatalog=kind==='catalog';
  return {
    recipient:'GitHub, Inc.',country:'US','country-name':copy.countryName,
    'foreign-info-url':'https://github.com/','special-care':false,frequency:'one-time',
    withdrawal:copy.withdrawal,note:copy.note,
    data:isCatalog?[...copy.catalogData]:[...copy.apkData],
    purpose:isCatalog?copy.catalogPurpose:copy.apkPurpose,
  };
}
export function onlineRuntime(base,pins,locale='ja') {
  validatePins(pins);
  const lang=resolveLocale(locale);
  return {...base,operations:[['catalog',pins.catalog],...Object.entries(pins.apks)].map(([kind,pin])=>({
    capability:'store-download',service:'itonami-distribution',operation:operationFor(kind),
    consent:'each-operation','data-categories':['request-ip','app-version'],
    endpoint:{origin:new URL(pin.url).origin,routes:[{method:'GET',path:new URL(pin.url).pathname,'query-params':[]}]},
    artifact:{revision:pins.revision,sha256:pin.sha256,'max-bytes':pin.maxBytes},
    disclosure:disclosureFor(kind,lang),
  }))};
}
export function createOnline(base,pins,locale='ja') {
  const lang=resolveLocale(locale);
  let runtime;try{runtime=onlineRuntime(base,pins,lang);}catch(error){throw reasonIn(lang,error);}
  if(clientRuntimeProblems(runtime,['store-download'],location.origin).length)throw Error(lang==='en'?'Unable to verify download operation declaration.':'配信操作の宣言を確認できません。');
  const broker=createClientOperationBroker({runtime,requestedCapabilities:['store-download'],approvedOperations:runtime.operations,
    hostSupportedOperations:runtime.operations.map(o=>[o.capability,o.service,o.operation]),consentHost:createClientConsentHost({locale:lang})});
  // Eligibility is a ceiling. Every invoke still requires the canonical trusted user choice.
  return {runtime,connectSrc:clientRuntimeConnectSrc(runtime,['store-download'],[],location.origin),async download(kind){
    const pin=pinFor(pins,kind);if(!pin)throw Error(lang==='en'?'Undeclared download target.':'未宣言の取得です。');
    const result=await broker.invoke({capability:'store-download',service:'itonami-distribution',operation:operationFor(kind)},{input:pin.url,init:{method:'GET'}});
    return new Uint8Array(await result.blob.arrayBuffer());
  }};
}
// trust: {root, raw, signature} (base64): the root public key and the root-signed key list (AWAI-3775).
export async function catalogSigned(trust,data,signature,now=Math.floor(Date.now()/1000)) {
  if(!trust||typeof trust.root!=='string'||typeof trust.raw!=='string'||typeof trust.signature!=='string')throw Error('署名の鍵の一覧がありません。');
  let list;
  try{list=await verifyKeyList(base64Bytes(trust.raw),base64Bytes(trust.signature),base64Bytes(trust.root),now,0);}
  catch(e){throw Error(`署名の鍵の一覧を確認できません（${e.message}）。`);}
  return authentic(list,CATALOG,data,signature);
}
export async function authenticateCatalog(envelope,trust,domain,minimumRevision=1,locale='ja') {
  try{return await checkedCatalog(envelope,trust,domain,minimumRevision);}catch(error){throw reasonIn(resolveLocale(locale),error);}
}
async function checkedCatalog(envelope,trust,domain,minimumRevision) {
  if(!Number.isSafeInteger(minimumRevision)||minimumRevision<1)throw Error('保存済みのカタログ履歴を確認できません。');
  if(!envelope||typeof envelope.raw!=='string'||envelope.raw.length>MAX_CATALOG_BYTES||typeof envelope.signature!=='string'||envelope.signature.length>MAX_CATALOG_SIGNATURE_CHARS)throw Error('カタログの形式を確認できません。');
  if(!await catalogSigned(trust,new TextEncoder().encode(envelope.raw),base64Bytes(envelope.signature)))throw Error('カタログの署名を確認できません。');
  const value=JSON.parse(envelope.raw);
  if(!domain.validCatalog(envelope.raw,Math.floor(Date.now()/1000))||value.revision<minimumRevision)throw Error('有効期限またはカタログの巻き戻しを検出しました。');
  return value;
}
