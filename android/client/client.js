import './domain.js';
import {createSetup} from './setup.js';
import {createIdentity} from './identity.js';
import './catalog-data.js';
import './online-data.js';
import {createOnline,authenticateCatalog,explainDownload,isOffline} from './online.js';
import { clientRuntimeProblems, createClientOperationBroker, createClientConsentHost } from './runtime.js';
import { createTorihiki, renderTorihiki } from './torihiki.js';
import { visibleApps as storeVisibleApps, categories as storeCategories, featuredAndRest, rowMeta as storeRowMeta,
  actionLabel as storeActionLabel, detailActionLabel, reviewTitle, reviewConfirmLabel, reviewCancelLabel,
  reviewPageTitle, searchKey, versionTransition, artifactBytes, formatSize, catalogStatus, pendingUpdateLine,
  resolveStoreLocale, featuredCategory, storePresentation, storeCopy } from './store-ux.js';

const domain = window.ItonamiDomain;
const root = document.getElementById('app');
const status = document.getElementById('status');
const host = window.AwaiHost;
const problems = clientRuntimeProblems(domain.descriptor, [], location.origin);
if (problems.length) throw new Error('Invalid shared runtime descriptor');
// No external operations or app-origin APIs. The original canonical broker is used unchanged.
let native = host ? JSON.parse(host.snapshot()) : { mode:'store', platform:'nixos', runtime:'browser', apps:[], installed:{}, agenda:[] };
// AWAI-4358 D60: the shared consent host defaults to Japanese. Torihiki's consent dialog (the approval before it fetches
// prices or sends an order) and this broker's dialog were created without a locale, so an English UI asked for approval in
// Japanese. They now use the UI language, as the Store's download consent already does (online.js createOnline).
const broker = createClientOperationBroker({ runtime: domain.descriptor, requestedCapabilities: [],
  approvedOperations: [], hostSupportedOperations: [], consentHost:createClientConsentHost({ locale: uiLocale() }) });
void broker;
let mode = native.mode;
let route = mode === 'home' ? 'home' : mode === 'yotei' ? 'yotei' : mode === 'torihiki' ? 'torihiki' : 'discover';
let torihikiClient = null;
if (mode === 'torihiki') { try { torihikiClient = createTorihiki(domain.descriptor, location.origin, createClientConsentHost({ locale: uiLocale() })); } catch { torihikiClient = null; } }
const torihikiState = {};
let selectedId = 'network.itonami.yotei';
// AWAI-3502: Tauri v3 itonami apps that keep everything on the device (android/local-apps.json).
const localApps = new Set(['network.itonami.ki', 'network.itonami.hakkou', 'network.itonami.koke', 'network.itonami.openossekai', 'network.itonami.otakiage', 'network.itonami.seibutsu', 'network.itonami.shinka', 'network.itonami.kabi', 'network.itonami.kinoko', 'network.itonami.kobo', 'network.itonami.saikin', 'network.itonami.kiyome', 'network.itonami.omikuji', 'network.itonami.moldallergy', 'network.itonami.explorer', 'network.itonami.organismviz', 'network.itonami.icc', 'network.itonami.abaki', 'network.itonami.hibiki', 'network.itonami.wakai', 'network.itonami.tawami', 'network.itonami.yudane', 'network.itonami.minori', 'network.itonami.torifune', 'network.itonami.hiramekietz', 'network.itonami.umisachi', 'network.itonami.tomoshibi', 'network.itonami.tsumugi', 'network.itonami.shirohan', 'network.itonami.paymentdrafts', 'network.itonami.securitiesdrafts', 'network.itonami.publicfunds']);
function uiLocale() {
  const raw = native?.locale || (typeof navigator !== 'undefined' ? navigator.language : '');
  return resolveStoreLocale(raw || 'en');
}
function copy() { return storeCopy(uiLocale()); }
function presentation(app) { return storePresentation(app, uiLocale(), localApps); }
document.documentElement.lang = copy().lang;
let catalog = host ? JSON.parse(host.catalog()) : window.ItonamiCatalog;
let onlineLang = null;
let online = null;
// What the host decided about its download pins at start: ready, offline, invalid, or null (no host, or an older one).
function onlineState() { return host?.onlineState ? host.onlineState() : null; }
function onlineClient() {
  if (isOffline(window.ItonamiOnlinePins) || onlineState() === 'invalid') return null;
  const lang = uiLocale();
  if (!online || onlineLang !== lang) {
    online = createOnline(domain.descriptor, window.ItonamiOnlinePins, lang);
    onlineLang = lang;
  }
  return online;
}
let onlineEnvelope=null;
let query = '';
let filter = featuredCategory(uiLocale());
let statusTimer;
const paths = { search:'android-v2-icon-search.svg', apps:'android-v2-icon-apps.svg', camera:'android-v2-icon-camera.svg',
  phone:'android-v2-icon-phone.svg', wifi:'android-v2-icon-wifi.svg', settings:'android-v2-icon-settings.svg', store:'android-v2-icon-store.svg',
  calendar:'android-v2-icon-calendar.svg', chat:'android-v2-icon-chat.svg', cloud:'store-android-v2-icon-cloud.svg', download:'store-android-v2-icon-download.svg' };

function el(tag, cls, text) { const n=document.createElement(tag); if(cls)n.className=cls; if(text!==undefined)n.textContent=text; return n; }
function icon(name, feature=false) { const n=el('img','static-icon'); n.alt=''; n.src='assets/'+(feature&&name==='calendar'?'store-android-v2-icon-calendar.svg':paths[name]); n.width=feature?64:24; n.height=feature?64:24; return n; }
const appCrests = new Map([
  ['app.aozora', 'app.aozora.awai.preview.svg'],
  ['app.aozora.awai.preview', 'app.aozora.awai.preview.svg'],
  ['com.android.browser', 'org.lineageos.jelly.svg'],
  ['com.android.calculator2', 'com.android.calculator2.svg'],
  ['com.android.camera2', 'org.lineageos.aperture.svg'],
  ['com.android.contacts', 'com.android.contacts.svg'],
  ['com.android.deskclock', 'com.android.deskclock.svg'],
  ['com.android.dialer', 'com.android.dialer.svg'],
  ['com.android.documentsui', 'com.android.documentsui.svg'],
  ['com.android.gallery3d', 'org.lineageos.glimpse.svg'],
  ['com.android.messaging', 'network.awai.yoro.svg'],
  ['com.android.music', 'org.lineageos.twelve.svg'],
  ['com.android.settings', 'com.android.settings.svg'],
  ['com.android.terminal', 'com.android.terminal.svg'],
  ['com.android.wallpaper', 'com.android.wallpaper.svg'],
  ['network.awai.agentaccess', 'network.awai.agentaccess.svg'],
  ['network.awai.bunsho', 'network.awai.bunsho.svg'],
  ['network.awai.burauza', 'org.lineageos.jelly.svg'],
  ['network.awai.chosei', 'network.awai.chosei.svg'],
  ['network.awai.deai.dev.debug', 'network.awai.deai.dev.debug.svg'],
  ['network.awai.drive', 'network.awai.drive.svg'],
  ['network.awai.fairu', 'com.android.documentsui.svg'],
  ['network.awai.gaka', 'network.awai.gaka.svg'],
  ['network.awai.home', 'network.awai.home.svg'],
  ['network.awai.hozon', 'network.awai.drive.svg'],
  ['network.awai.kekkai', 'network.awai.kekkai.svg'],
  ['network.awai.kensaku', 'network.awai.kensaku.svg'],
  ['network.awai.memo', 'network.awai.memo.svg'],
  ['network.awai.murakumo', 'network.awai.murakumo.svg'],
  ['network.awai.murakumo.net', 'network.awai.murakumo.net.svg'],
  ['network.awai.ongaku', 'org.lineageos.twelve.svg'],
  ['network.awai.otegami', 'network.awai.otegami.svg'],
  ['network.awai.physai', 'network.awai.physai.svg'],
  ['network.awai.renrakusaki', 'com.android.contacts.svg'],
  ['network.awai.shashin', 'org.lineageos.glimpse.svg'],
  ['network.awai.store', 'network.awai.store.svg'],
  ['network.awai.suji', 'network.awai.suji.svg'],
  ['network.awai.yataverse', 'network.itonami.yataverse.preview.svg'],
  ['network.awai.yoro', 'network.awai.yoro.svg'],
  ['network.awai.yotei', 'network.itonami.yotei.svg'],
  ['network.itonami.app', 'itonami.svg'],
  ['network.itonami.client.preview', 'itonami.svg'],
  ['network.itonami.deai', 'network.awai.deai.dev.debug.svg'],
  ['network.itonami.dougaka', 'network.itonami.dougaka.preview.svg'],
  ['network.itonami.dougaka.preview', 'network.itonami.dougaka.preview.svg'],
  ['network.itonami.hiring', 'network.itonami.hiring.svg'],
  ['network.itonami.kaisha', 'network.itonami.kaisha.svg'],
  ['network.itonami.ongakuka.preview', 'network.itonami.ongakuka.preview.svg'],
  ['network.itonami.registry.assoc', 'network.itonami.registry.assoc.svg'],
  ['network.itonami.reuse', 'network.itonami.reuse.svg'],
  ['network.itonami.shakai', 'network.itonami.shakai.svg'],
  ['network.itonami.yataverse.preview', 'network.itonami.yataverse.preview.svg'],
  ['network.itonami.yotei', 'network.itonami.yotei.svg'],
  ['org.lineageos.aperture', 'org.lineageos.aperture.svg'],
  ['org.lineageos.customization', 'com.android.wallpaper.svg'],
  ['org.lineageos.etar', 'network.itonami.yotei.svg'],
  ['org.lineageos.glimpse', 'org.lineageos.glimpse.svg'],
  ['org.lineageos.jelly', 'org.lineageos.jelly.svg'],
  ['org.lineageos.recorder', 'org.lineageos.recorder.svg'],
  ['org.lineageos.twelve', 'org.lineageos.twelve.svg'],
  ['org.lineageos.updater', 'org.lineageos.updater.svg'],
]);
function storeAppIcon(app, feature=false) {
  const crest = appCrests.get(app.id);
  if (!crest) return icon(presentation(app).icon, feature);
  const image = el('img', 'app-crest');
  image.alt = '';
  image.src = 'assets/app-icons/' + crest;
  image.width = image.height = feature ? 64 : 40;
  return image;
}
function button(label, action, cls='button') { const n=el('button',cls,label); n.type='button'; n.addEventListener('click',e=>{if(e.isTrusted)action(e);}); return n; }
// AWAI-4358 D53: a modal dialog (showModal) sits in the top layer and makes the rest of the page inert, so #status in the
// body was drawn behind the open form and could not be announced. The message goes inside the open dialog, and back to
// the body when none is open.
function notify(text,persistent=false) { const at=document.querySelector('dialog[open]')||document.body; if(status.parentNode!==at)at.append(status); status.textContent=text; clearTimeout(statusTimer); if(!persistent)statusTimer=setTimeout(()=>status.textContent='',6000); }
function readLocal(key,fallback) { try { const v=localStorage.getItem(key); return v?JSON.parse(v):fallback; } catch { notify(copy().readLocalError); return fallback; } }
function writeLocal(key,data) { localStorage.setItem(key,JSON.stringify(data)); }
function refresh() { if(host){native=JSON.parse(host.snapshot()); catalog=JSON.parse(host.catalog());} }
// AWAI-4358 D15: Home keeps its React tree (homeHost), so the control that left Home still exists on return;
// focus goes back to it instead of the clock heading.
let homeOpener=null;
// AWAI-4358 D94: the second click of a double click on All apps landed on the tile drawn in its place and opened that app
// (at 1024x600, Phone). A click made in a new page's first half second was not meant for it. It is judged by its own
// time; a keyboard press (detail 0) is let through, as focus has moved by then.
let pageShownAt=-Infinity;
document.addEventListener('click',e=>{if(e.isTrusted&&e.detail>0&&e.timeStamp-pageShownAt<500){e.preventDefault();e.stopImmediatePropagation();}},true);
function navigate(next) { const from=route; if(next!==from)pageShownAt=performance.now(); if(from==='home'&&next!=='home')homeOpener=document.activeElement; route=next; query=''; render();
  const back=next==='home'&&homeOpener&&homeOpener.isConnected&&root.contains(homeOpener)?homeOpener:null; homeOpener=next==='home'?null:homeOpener;
  if(back)back.focus(); else root.querySelector('h1')?.focus(); if(!back)window.scrollTo(0,0); }
// Escape leaves All apps like the back button; in a search field that has text it only clears the text (the browser does that).
document.addEventListener('keydown',e=>{if(e.key!=='Escape'||e.defaultPrevented||mode!=='home'||route!=='apps'||document.querySelector('dialog[open]'))return;
  if(e.target instanceof HTMLInputElement&&e.target.type==='search'&&e.target.value)return; e.preventDefault(); navigate('home');});
// AWAI-4358 D105: Home scrolls inside .ah-root, not the document, so PageDown, PageUp, Home and End did nothing there until
// a control in it had focus (and never from the dock, which is fixed to the viewport). Send them to .ah-root in those cases.
document.addEventListener('keydown',e=>{if(!['PageDown','PageUp','Home','End'].includes(e.key)||e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||mode!=='home'||route!=='home'||document.querySelector('dialog[open]'))return;
  const s=root.querySelector('.ah-root');if(!s||s.scrollHeight<=s.clientHeight||(s.contains(e.target)&&!e.target.closest('.ah-dock')))return;
  e.preventDefault();const step=s.clientHeight*.875;s.scrollTo({top:e.key==='Home'?0:e.key==='End'?s.scrollHeight:s.scrollTop+(e.key==='PageDown'?step:-step)});});
function page(title, back) { const p=el('section','page'); const bar=el('header','app-bar'); if(back){const b=button('‹',back,'back'); b.setAttribute('aria-label',copy().backAria);bar.append(b);} const h=el('h1','',title); h.tabIndex=-1;bar.append(h);p.append(bar);root.append(p);return p; }
function search(parent,label,onInput) { const box=el('search','search-box'); const id='search-'+Math.random().toString(36).slice(2); const input=el('input');input.id=id;input.name='query';input.type='search';input.placeholder=label;input.setAttribute('aria-label',label);input.enterKeyHint='search';input.spellcheck=false;input.autocapitalize='none';input.value=query;input.addEventListener('input',()=>onInput(input.value));box.append(icon('search'),input);box.addEventListener('click',e=>{if(e.target!==input)input.focus();});parent.append(box);return input; }
// AWAI-4358 D75: an All apps tile carries its package, so focus can follow the same app when its label changes and
// the list re-sorts (an update renamed Yotei to "Aaa Yotei"; focus went to the app that took its old place).
// AWAI-4358 D77: a paused (suspended) app is grey with a "Paused" line in All apps too, as launchers show it.
function appTile(a){const n=appButton(a.label,'apps',()=>launch(a.id),a.icon);n.dataset.app=a.id;if(a.paused===true){n.classList.add('paused');n.append(el('span','app-paused',homeCopy(uiLocale()).appPaused));}return n;}
// AWAI-4358 D81: every app change rebuilds the page, and new <img> elements load again (the host answers no-store), so all
// icons blinked when one app was updated. The icon URL names the installed version, so a loaded element that the rebuild
// took out of the page is put back instead.
const appIcons=new Map();
function appIcon(src){let i=appIcons.get(src);if(!i||i.isConnected||!i.complete||!i.naturalWidth){i=el('img','system-app-icon');i.src=src;i.alt='';i.width=32;i.height=32;i.decoding='sync';appIcons.set(src,i);}return i;}
function appButton(label,name,action,realIcon) { const b=button('',action,'app-button');const box=el('span','icon-box'); if(realIcon){box.append(appIcon(realIcon));}else box.append(icon(name));b.append(box,el('span','app-label',label));return b; }
function launch(id) { if(host){host.launch(id);return;} if(isYotei(id))navigate('yotei');else notify(copy().androidHostRequired); }
function homeCopy(lang) {
  if (lang === 'en') {
    return {
      intlLocale: 'en-US',
      androidActionNote: 'Android device action.',
      androidSettingsNote: 'Android device settings.',
      motionSaveErr: 'Applied for this session. Settings could not be saved.',
      motionReduced: 'Background still',
      motionPause: 'Pause background',
      motionPlay: 'Play background',
      setDefaultHome: 'Set Awai as Home',
      desktopToolbar: 'Desktop',
      settings: 'Settings',
      wallpaper: 'Wallpaper',
      screensaver: 'Screensaver',
      convHeading: 'How can I help?',
      askManimani: 'Ask Manimani',
      findItonami: 'Find Itonami in Store',
      apps: 'Apps',
      nextEvent: 'Next event',
      scheduleTitle: 'Keep your schedule close.',
      // AWAI-4358 D43: Yotei's own screen and event form follow the UI language.
      yoteiAdd: 'Add event',
      yoteiDelete: 'Delete event',
      yoteiDeleteConfirm: 'Delete this event?',
      yoteiDeleteYes: 'Delete',
      yoteiKeep: 'Keep',
      yoteiPast: 'Past',
      yoteiEmpty: 'No events yet. Events you add are saved on this device.',
      yoteiNoSync: 'This version does not send notifications or sync with other services.',
      yoteiName: 'Event name',
      yoteiWhen: 'Date and time',
      yoteiSave: 'Save',
      yoteiCancel: 'Cancel',
      yoteiCheckInput: 'Check the event name and date.',
      yoteiLimit: 'Yotei keeps up to 200 events. Delete past events to add this one.',
      yoteiSaved: 'Event saved.',
      yoteiSaveFailed: 'Could not save. Your earlier events are kept.',
      noEvents: 'No upcoming events',
      addYoteiHint: 'Add Yotei from Store',
      atYourPace: 'At your own pace.',
      localOnlyNote: 'Stored on this device. Never sent externally.',
      addYotei: 'Add Yotei',
      allAppsShort: 'All',
      linkAccount: 'Link Awai account',
      dockAria: 'Pinned apps',
      phone: 'Phone',
      browser: 'Browser',
      camera: 'Camera',
      searchDevice: 'Search this device',
      allAppsTitle: 'All apps',
      appPaused: 'Paused',
      searchAppsPlaceholder: 'Search apps',
      noMatchingApps: 'No matching apps.',
    };
  }
  return {
    intlLocale: 'ja-JP',
    androidActionNote: 'Android の端末操作です。',
    androidSettingsNote: 'Android の端末設定です。',
    motionSaveErr: 'この回の設定を反映しました。設定の保存はできませんでした。',
    motionReduced: '背景は静止',
    motionPause: '背景を停止',
    motionPlay: '背景を再生',
    setDefaultHome: 'Awai をホームに設定',
    desktopToolbar: 'デスクトップ',
    settings: '設定',
    wallpaper: '壁紙',
    screensaver: 'スクリーンセーバー',
    convHeading: '何を手伝いましょうか？',
    askManimani: 'Manimani に相談する',
    findItonami: 'Itonami を Store で探す',
    apps: 'アプリ',
    nextEvent: '次の予定',
    scheduleTitle: '予定を、手元に。',
    yoteiAdd: '予定を追加',
    yoteiDelete: '予定を削除',
    yoteiDeleteConfirm: 'この予定を削除しますか？',
    yoteiDeleteYes: '削除',
    yoteiKeep: '残す',
    yoteiPast: '終了',
    yoteiEmpty: 'まだ予定はありません。追加した予定はこの端末に保存されます。',
    yoteiNoSync: '通知の配信・外部同期は、この版では行いません。',
    yoteiName: '予定の名前',
    yoteiWhen: '日時',
    yoteiSave: '保存',
    yoteiCancel: 'キャンセル',
    yoteiCheckInput: '予定の名前と日時を確認してください。',
    yoteiLimit: '予定は 200 件まで保存できます。過ぎた予定を削除すると、この予定を追加できます。',
    yoteiSaved: '予定を保存しました。',
    yoteiSaveFailed: '保存できませんでした。元の予定は保持しています。',
    noEvents: 'まだ予定はありません',
    addYoteiHint: 'Yotei を Store から追加できます',
    atYourPace: 'あとで、自分のペースで。',
    localOnlyNote: 'この端末に保存。外部には送信しません。',
    addYotei: 'Yotei を追加',
    allAppsShort: 'すべて',
    linkAccount: 'Awai アカウントを連携',
    dockAria: 'よく使うアプリ',
    phone: '電話',
    browser: 'ブラウザ',
    camera: 'カメラ',
    searchDevice: 'この端末を検索',
    allAppsTitle: 'すべてのアプリ',
    appPaused: '一時停止中',
    searchAppsPlaceholder: 'アプリを検索',
    noMatchingApps: '一致するアプリはありません。',
  };
}
function launchCategory(category) { if(host)host.launchCategory(category);else notify(homeCopy(uiLocale()).androidActionNote); }
// codex:awai-app-android-pkg-wamei: Yotei moved to network.awai.yotei; the retired ID stays usable while its handover build is installed.
function isYotei(id){return id==='network.awai.yotei'||id==='network.itonami.yotei';}
function installedYotei(){return native.installed['network.awai.yotei']?'network.awai.yotei':native.installed['network.itonami.yotei']?'network.itonami.yotei':null;}
function openYotei(){if(native.platform==='nixos'&&readLocal('itonami.store.enabled.v1',{})['network.itonami.yotei'])navigate('yotei');else if(installedYotei())launch(installedYotei());else mode==='home'&&host?host.openStore():navigate('detail');}
function nextEvent() { const events=mode==='yotei'?readLocal('itonami.yotei.events.v1',[]):(native.agenda||[]);return domain.nextEvent(JSON.stringify(events),Date.now()); }
let firstHomeAppearance=true;
let motionEnabled=readLocal('awai.home.motion.v1',true)!==false;
let hostHidden=false;
function syncMotion(){
  document.documentElement.dataset.homeMotion=String(motionEnabled&&!native.motionReduced&&!hostHidden&&!document.hidden&&route==='home');
}
document.addEventListener('visibilitychange',syncMotion);
window.awaiVisibility=hidden=>{hostHidden=hidden;syncMotion();};
const isPC = ()=> !!(native && native.isPC);
// AWAI-4358: keep one host element per React root. A new element on every render made React unmount and remount,
// so images and icons reloaded and flashed on each setup step and Home refresh.
let homeHost=null;
function home() {
  // Agent home v1 (AWAI-4357): React + @osdk/react over the on-device Home ontology (android/agent-home).
  // The Home APK loads agent-home.js before this script; the classic view below stays for the other runtimes.
  if(mode==='home'&&window.AwaiAgentHome){
    const ht=homeCopy(uiLocale());if(!homeHost)homeHost=el('div','agent-home');const p=homeHost;root.append(p);
    window.AwaiAgentHome.mount(p,native,{launch,launchCategory,dock:native.dock,openStore:()=>host?host.openStore():navigate('discover'),openAgenda:openYotei,
      openSettings:()=>host?host.openAppearance():notify(ht.androidSettingsNote),openAllApps:()=>navigate('apps'),
      chooseHome:host&&!native.isDefaultHome?()=>host.chooseHome():undefined,linkAccount:setup.canLinkAccount()?()=>setup.openAccountLink():undefined});
    return;
  }
  const ht=homeCopy(uiLocale());
  const p=el('section','page home'+(isPC()?' pc-desktop':' '));p.setAttribute('data-pc',String(isPC()));root.append(p);
  if(firstHomeAppearance&&!native.motionReduced){p.classList.add('first-appearance');firstHomeAppearance=false;}
  const atmosphere=el('div','home-atmosphere');atmosphere.setAttribute('aria-hidden','true');
  const artwork=el('img');artwork.src='assets/awai-original-source-wallpaper.png';artwork.alt='';atmosphere.append(artwork);p.append(atmosphere);
  // PC desktop: permanent top strip so the desktop never looks blank (AWAI-4072).
  if(isPC()){
    const bar=el('div','pc-topbar');bar.setAttribute('role','toolbar');bar.setAttribute('aria-label',ht.desktopToolbar);
    bar.append(button(ht.settings,()=>host.openAppearance(),'pc-topbar-btn'),button(ht.wallpaper,()=>host.setAwaiWallpaper&&host.setAwaiWallpaper('both'),'pc-topbar-btn'),button(ht.screensaver,()=>host.openScreensaverSettings&&host.openScreensaverSettings(),'pc-topbar-btn'));
    p.append(bar);
  }
  const date=el('p','date',new Intl.DateTimeFormat(ht.intlLocale,{month:'long',day:'numeric',weekday:'long'}).format(new Date()));
  const time=el('h1','clock',new Intl.DateTimeFormat(ht.intlLocale,{hour:is24h()?'2-digit':'numeric',minute:'2-digit',...hourOpts()}).format(new Date()));time.tabIndex=-1;
  const heading=el('div','home-heading');const motion=button('',()=>{
    motionEnabled=!motionEnabled;
    try{writeLocal('awai.home.motion.v1',motionEnabled);}catch{notify(ht.motionSaveErr);}
    labelMotion();syncMotion();
  },'motion-control');
  function labelMotion(){motion.textContent=native.motionReduced?ht.motionReduced:motionEnabled?ht.motionPause:ht.motionPlay;motion.disabled=!!native.motionReduced;}
  labelMotion();heading.append(date,motion);p.append(heading,time);
  const cards=el('div','home-cards');
  const conversation=el('section','card primary');
  conversation.append(el('h2','',ht.convHeading));
  const itonamiInstalled=native.apps.some(app=>app.id==='network.itonami.app');
  conversation.append(button(itonamiInstalled?ht.askManimani:ht.findItonami,
    ()=>itonamiInstalled?launch('network.itonami.app'):host?host.openStore():navigate('discover')));
  conversation.append(button(ht.apps,()=>navigate('apps'),'button tonal'));
  const w=button('',openYotei,'card');const event=nextEvent();w.append(el('span','caption primary-text',event?ht.nextEvent:ht.scheduleTitle),el('span','',event?`${new Intl.DateTimeFormat(ht.intlLocale,{month:'numeric',day:'numeric',hour:is24h()?'2-digit':'numeric',minute:'2-digit',...hourOpts()}).format(new Date(event.at))}  ${event.title}`:installedYotei()?ht.noEvents:ht.addYoteiHint),el('span','caption muted',event?ht.atYourPace:ht.localOnlyNote));
  cards.append(conversation,w);p.append(cards,el('div','space'));
  const apps=el('div','app-grid');apps.append(appButton('Store','store',()=>host?host.openStore():navigate('discover')),appButton(installedYotei()?'Yotei':ht.addYotei,'calendar',openYotei),appButton(ht.settings,'settings',()=>host?host.openAppearance():notify(ht.androidSettingsNote)),appButton(ht.allAppsShort,'apps',()=>navigate('apps')));p.append(apps);
  const actions=el('div','home-actions');
  if(host&&!native.isDefaultHome){actions.append(button(ht.setDefaultHome,()=>host.chooseHome(),'button tonal'));}
  if(setup.canLinkAccount())actions.append(button(ht.linkAccount,()=>setup.openAccountLink(),'button tonal'));
  if(actions.children.length)p.append(actions);
  const bottom=el('div','home-bottom');const dock=el('nav','app-grid dock');dock.setAttribute('aria-label',ht.dockAria);dock.append(...(native.dock?.phone===false?[]:[appButton(ht.phone,'phone',()=>launchCategory('phone'))]),appButton(ht.browser,'search',()=>launchCategory('browser')),...(native.dock?.camera===false?[]:[appButton(ht.camera,'camera',()=>launchCategory('camera'))]),appButton(ht.allAppsShort,'apps',()=>navigate('apps')));bottom.append(dock);
  const sb=button('',()=>navigate('apps'),'search-box home-search');sb.append(icon('search'),el('span','muted',ht.searchDevice));bottom.append(sb);p.append(bottom);
  let sy; p.addEventListener('touchstart',e=>sy=e.changedTouches[0].clientY,{passive:true});p.addEventListener('touchend',e=>{if(sy-e.changedTouches[0].clientY>90&&!e.target.closest('button'))navigate('apps');},{passive:true});
}
// AWAI-4358 D34: typing in the search rebuilt every app button and re-requested every icon (no-store) per keystroke;
// with ~120 apps the draw stalled the UI thread past 5 s (input ANR, keystrokes lost). Build the tiles once, filter by hiding.
function drawer(){const ht=homeCopy(uiLocale());const p=page(ht.allAppsTitle,()=>navigate('home'));let grid;const input=search(p,ht.searchAppsPlaceholder,q=>{query=q;keepView();fill();});grid=el('div','app-grid');p.append(grid);const tiles=native.apps.map(a=>({id:a.id,key:searchKey(a.label),node:appTile(a)}));
// AWAI-4358 D35: Enter in the search (enterKeyHint search) did nothing; it opens the first match, as launchers do.
// Android keyboards send the action Enter with isComposing true (keyCode 13); a CJK conversion Enter is keyCode 229.
input.addEventListener('keydown',e=>{if(e.key!=='Enter'||e.keyCode===229||!e.isTrusted||!searchKey(query))return;const t=tiles.find(t=>t.node.style.display!=='none');if(t){e.preventDefault();launch(t.id);}});const none=el('p','muted',ht.noMatchingApps);grid.append(...tiles.map(t=>t.node),none);function fill(){const q=searchKey(query);let shown=0;for(const t of tiles){const on=t.key.includes(q);t.node.style.display=on?'':'none';if(on)shown++;}none.style.display=shown?'none':'';}fill();}
function onlineDelivery(app){return !(host && app.bundledDelivery) && (onlineEnvelope || native.catalogOnline);}
function storeApps(){
  if(!Array.isArray(catalog?.apps))return [];
  if(!host)return catalog.apps;
  const eligible=new Set(native.eligibleApps||[]);
  return catalog.apps.filter(app=>eligible.has(app.id));
}
function currentApp(){const apps=storeApps();return apps.find(a=>a.id===selectedId)||apps[0];}
function choose(app,next='detail'){selectedId=app.id;navigate(next);}
function openApp(app){if(isYotei(app.id))openYotei();else launch(app.id);}
function installedVersion(app){return native.platform==='android'?native.installed[app.id]??null:readLocal('itonami.store.enabled.v1',{})[app.id]??null;}
function appState(app){return domain.appState(JSON.stringify(app),native.platform,native.runtime,installedVersion(app));}
function nav(parent,selected){const t=copy();parent.classList.add('with-nav');const n=el('nav','store-nav');n.setAttribute('aria-label','Store');for(const [key,label,name]of [['discover',t.navDiscover,'store'],['library',t.navLibrary,'apps'],['updates',t.navUpdates,'download']]){const b=button('',()=>navigate(key),'nav-item');if(key===selected)b.setAttribute('aria-current','page');const i=el('span','nav-icon');i.append(icon(name));b.append(i,el('span','',label));n.append(b);}parent.append(n);}
function appRow(app,desc,action){const r=button('',action,'app-row');const box=el('span','icon-box');box.append(storeAppIcon(app));const copy=el('span','copy');copy.append(el('span','app-name',app.name),el('span','caption muted',desc));r.append(box,copy);return r;}
// Play-style row: the row opens detail, a quiet inline action goes straight to
// the review screen (install/update) or opens the app. No nesting, no badges.
function storeRow(app){const lang=uiLocale(),state=appState(app),viaOnline=onlineDelivery(app);const row=el('div','store-row');const main=button('',()=>choose(app),'app-row');const box=el('span','icon-box');box.append(storeAppIcon(app));const cp=el('span','copy');cp.append(el('span','app-name',app.name),el('span','caption muted',storeRowMeta(app,state,viaOnline,lang)));main.append(box,cp);row.append(main);const label=storeActionLabel(state,lang);if(label)row.append(button(label,()=>state==='installed'?openApp(app):choose(app,'review'),'store-action'));return row;}
function discover(){const lang=uiLocale(),t=copy(),p=page(t.storeTitle);
  if(host?.productRepository?.('network.awai.store')) {
    p.append(button(t.checkSignedCatalog,()=>host.refreshProductCatalog(),'button tonal'));
  } else if(onlineClient()) {
    p.append(button(t.checkOnlineCatalog,()=>updateOnline(),'button tonal'));
  } else if(onlineState()==='invalid') {
    const notice=el('p','muted',explainDownload('invalid',null,lang).message);notice.setAttribute('role','status');p.append(notice);
  }
  const brand=el('img','static-icon');brand.src='assets/store-android-v2-icon-store1.svg';brand.alt='';brand.width=28;brand.height=28;p.querySelector('header').prepend(brand);let results;search(p,t.searchPlaceholder,q=>{query=q;fill();});const chips=el('div','categories');const chipsLabels=storeCategories(storeApps(),presentation,app=>appState(app)==='unavailable',lang);if(!chipsLabels.includes(filter))filter=featuredCategory(lang);for(const label of chipsLabels){const c=button(label,()=>{filter=label;for(const s of chips.children)s.setAttribute('aria-pressed',String(s===c));fill();},'chip');c.setAttribute('aria-pressed',String(label===filter));chips.append(c);}p.append(chips);results=el('section','review');p.append(results);function fill(){results.replaceChildren();const apps=storeVisibleApps(storeApps(),{query,category:filter},{presentationOf:presentation,isUnavailable:app=>appState(app)==='unavailable',locale:lang});if(!apps.length){results.append(el('p','empty muted',t.noMatchingApps));return;}const {featured,rest}=featuredAndRest(apps),info=presentation(featured);const feature=el('article','card primary');const h=el('div','feature-head');const cp=el('div','copy');cp.append(el('h2','',featured.name),el('p','',info.tagline));h.append(storeAppIcon(featured,true),cp);feature.append(h,el('p','',info.lead),button(t.viewFeatured(featured.name),()=>choose(featured)));results.append(feature,el('h2','label muted',t.availableSection));for(const app of rest)results.append(storeRow(app));results.append(el('p','caption muted',t.discoverFootnote));}fill();if(catalog?.revision)p.append(el('p','caption muted store-status',catalogStatus(catalog.revision,catalog.expiresAt,lang)));nav(p,'discover');}
function detail(){const lang=uiLocale(),t=copy(),app=currentApp(),p=page(t.detailTitle,()=>navigate('discover'));if(!app){p.append(el('p','empty muted',t.appNotFound));return;}const info=presentation(app);const h=el('div','feature-head'),cp=el('div','copy');cp.append(el('h2','',app.name),el('p','muted',info.tagline));h.append(storeAppIcon(app,true),cp);p.append(h,el('span','badge',info.badge));
  const preview=el('section','card');preview.append(el('p','caption primary-text',info.previewCaption),el('h2','',app.name),el('p','',info.previewText));const state=appState(app);const viaOnline=onlineDelivery(app);const size=formatSize(artifactBytes(app,native.platform,native.runtime));const source=viaOnline?(host?.productRepository?.(app.id)?t.sourceSignedRepo:t.sourceOnlinePinned):t.sourceBundled;p.append(preview,el('h2','',t.aboutHeading),el('p','muted',info.about||app.description),el('p','caption muted',t.versionPublisher(app.versionName,app.publisher)),el('p','caption muted',t.detailSourceLine({source,size,installed:state==='update'?installedVersion(app):null})));const actions=el('div','actions');if(state==='unavailable')actions.append(el('p','muted',t.noDeviceArtifact));else actions.append(button(detailActionLabel(state,app.name,lang),()=>state==='installed'?openApp(app):navigate('review')));p.append(actions);}
// The host's current key list (bundled or a newer fetched one) when it has one; otherwise the list built into this page.
function catalogTrust(){try{const t=host&&host.keyList?JSON.parse(host.keyList()):null;if(t&&t.root)return t;}catch{}return window.ItonamiKeyList;}
// The host's refusal codes (HostActivity.admitOnlineCatalog), in words. Unknown codes are shown as they are.
function refusalText(result){const t=copy();const code=String(result||'').replace(/^refused:?/,'');return code?(t.refusalCodes[code]?`${t.refusalCodes[code]}: ${code}`:code):t.unknownReason;}
// The canonical consent runtime reports a denial in English; localize it for the active Store language. Nothing was sent.
function failureText(prefix,failure){const t=copy();const error=failure&&failure.message!=='client operation was not approved'?explainDownload(onlineState(),failure,uiLocale()):failure;return error&&error.message==='client operation was not approved'?prefix+t.notApprovedSuffix:prefix+(error?.message||'');}
async function updateOnline(){const t=copy();try{const bytes=await onlineClient().download('catalog');const envelope=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));const savedFloor=Number(localStorage.getItem('itonami.catalog.highest.v1')||1);if(!Number.isSafeInteger(savedFloor)||savedFloor<1)throw Error(t.onlineFloorError);const floor=Math.max(catalog?.revision||1,savedFloor);const value=await authenticateCatalog(envelope,catalogTrust(),domain,floor,uiLocale());if(host){const admitted=host.admitOnlineCatalog(envelope.raw,envelope.signature);if(admitted!=='ok')throw Error(t.onlineAdmitError(refusalText(admitted)));}onlineEnvelope=envelope;catalog=value;if(!host)localStorage.setItem('itonami.catalog.envelope.v1',JSON.stringify(envelope));localStorage.setItem('itonami.catalog.highest.v1',String(value.revision));render();notify(t.onlineVerified);}catch(error){notify(failureText(t.onlineFailedPrefix,error),true);}}
async function prepareAddition(app){const t=copy();try{if(host&&onlineDelivery(app)&&!host.productRepository?.(app.id)&&!host.hasOnlineApk(app.id)){const artifact=app.artifacts.find(a=>a.platform==='android');const client=onlineClient();if(!client||!artifact||artifact.sha256!==window.ItonamiOnlinePins?.apks?.[app.id]?.sha256)throw Error(t.onlineNotPinned);const bytes=await client.download(app.id);let raw='';for(let start=0;start<bytes.length;start+=16384)raw+=String.fromCharCode(...bytes.subarray(start,start+16384));if(host.stageOnlineApk(app.id,btoa(raw))!=='ok')throw Error(t.onlineStageVerifyError);}host.prepareInstall(app.id);}catch(error){notify(failureText(t.installStoppedPrefix,error));}}
function review(){const lang=uiLocale(),t=copy(),app=currentApp(),state=app?appState(app):null,p=page(reviewPageTitle(app,state,lang),()=>navigate('detail'));if(!app)return;const info=presentation(app),viaOnline=onlineDelivery(app),repository=host?.productRepository?.(app.id),size=formatSize(artifactBytes(app,native.platform,native.runtime));const card=el('section','card review');card.append(el('h2','',reviewTitle(app,state,lang)));const data=el('dl');for(const [k,v]of [[t.reviewPublisher,app.publisher],[t.reviewSource,repository||(viaOnline?t.sourceOnlineShort:t.sourceBundled)],[t.reviewVersion,versionTransition(app,installedVersion(app))],...(size?[[t.reviewSize,size]]:[]),[t.reviewSends,repository?t.reviewSendsRepo:viaOnline?info.sendsOnline:info.sends],[t.reviewScope,t.reviewScopeValue(state==='update')]])data.append(el('dt','',k),el('dd','',v));card.append(data,el('p','muted',info.note));p.append(card);const a=el('div','actions');a.append(button(reviewConfirmLabel(state,lang),()=>{if(host){prepareAddition(app);}else{const values=readLocal('itonami.store.enabled.v1',{});values[app.id]=app.versionCode;writeLocal('itonami.store.enabled.v1',values);navigate('library');notify(t.browserEditionEnabled);}}),button(reviewCancelLabel(state,lang),()=>navigate('detail'),'button tonal'));p.append(a);}
// AWAI-3661: the standing update approval. The page only reads it, stops or narrows it, or asks the
// host to show its native confirmation; turning it on or widening it happens in that native dialog.
function autoUpdateCard(p){if(!host||!host.autoUpdateState)return;const t=copy();let st={};try{st=JSON.parse(host.autoUpdateState());}catch{st={};}if(st.supported===false)return;const c=el('section','card');c.append(el('h2','',t.autoUpdateHeading));
  if(st.active){const until=new Intl.DateTimeFormat(t.intlLocale,{dateStyle:'long'}).format(new Date(st.expiresAt*1000));c.append(el('p','',t.autoUpdateActiveLine(until,st.unmeteredOnly)),button(t.autoUpdateStop,()=>host.revokeAutoUpdate(),'button tonal'));}
  else{c.append(el('p','muted',st.enabled?t.autoUpdateExpired:t.autoUpdateOff),button(t.autoUpdateEnableWifi,()=>host.requestAutoUpdate(true)),button(t.autoUpdateEnableAny,()=>host.requestAutoUpdate(false),'button tonal'));}
  c.append(el('p','caption muted',t.autoUpdatePolicy));if(st.developmentKey)c.append(el('p','caption muted',t.autoUpdateDevKey));
  const log=Array.isArray(st.log)?st.log:[];const lastFor=id=>[...log].reverse().find(e=>e.id===id);
  const added=storeApps().filter(a=>['installed','update'].includes(appState(a)));if(st.active&&added.length){c.append(el('h3','label muted',t.autoUpdatePerApp));for(const app of added){const ex=(st.excluded||[]).includes(app.id);const last=lastFor(app.id);const why=!ex&&last&&['refused','needs-approval','failed'].includes(last.kind)?t.autoUpdateLastReason(reasonText(last.detail)):'';c.append(el('p','',`${app.name}: ${ex?t.autoUpdateAskEach:t.autoUpdateModeOn}${why}`),button(ex?t.autoUpdateIncludeBtn(app.name):t.autoUpdateExcludeBtn(app.name),()=>ex?host.requestAutoUpdateFor(app.id):host.excludeFromAutoUpdate(app.id),'button text'));}}
  if(st.active)c.append(el('p','caption muted',st.running?t.autoUpdateScheduled:t.autoUpdateNotScheduled));
  if(log.length){const d=document.createElement('details');d.append(el('summary','',t.autoUpdateLogSummary));const ul=el('ul','events');const at=new Intl.DateTimeFormat(t.intlLocale,{dateStyle:'short',timeStyle:'short',...hourOpts()});for(const e of log.slice(-10).reverse()){const name=e.id?(storeApps().find(a=>a.id===e.id)?.name||e.id):'';ul.append(el('li','caption',`${at.format(new Date(e.at*1000))} ${name} ${kindText(e.kind)}${e.detail&&e.kind!=='installing'?`: ${reasonText(e.detail)}`:''}`));}d.append(ul);c.append(d);}
  p.append(c);}
function reasonText(d){const t=copy();return String(d||'').split(',').map(x=>t.reasonLabels[x]||x).join(t.listSeparator);}
function kindText(k){const t=copy();return t.kindLabels[k]||k;}
// Permission text comes from the installed app and the verified catalog APK, never from a fixed sentence (AWAI-3653).
const permissionCache=new Map();
function permissionNote(app){if(native.platform!=='android')return '';const t=copy();if(!host||!host.permissionChanges)return t.permFallbackAndroid;const key=app.id+'@'+app.versionCode+'@'+installedVersion(app);if(!permissionCache.has(key)){let ch={};try{ch=JSON.parse(host.permissionChanges(app.id));}catch{ch={};}permissionCache.set(key,ch);}const ch=permissionCache.get(key);if(!ch.known||ch.versionCode!==app.versionCode||!Array.isArray(ch.added))return t.permPending;return ch.added.length?t.permAddedPrefix(ch.added.map(p=>t.permissionLabels[p]?t.permFormat(t.permissionLabels[p],p):p).join(t.listSeparator)):t.permNoneAdded;}
function library(updates=false){const lang=uiLocale(),t=copy(),p=page(updates?t.updatesTitle:t.libraryTitle);const apps=storeApps();if(updates){autoUpdateCard(p);const pending=apps.filter(a=>appState(a)==='update');p.append(el('p','muted',pendingUpdateLine(pending.length,lang)));for(const app of pending){p.append(appRow(app,t.updateAvailableDesc(app.versionName),()=>choose(app)),el('p','',presentation(app).updateNote));const perms=permissionNote(app);if(perms)p.append(el('p','muted',perms));p.append(button(t.reviewUpdateButton,()=>choose(app,'review')));}}else{const added=apps.filter(a=>['installed','update'].includes(appState(a)));for(const app of added){p.append(appRow(app,t.installedDesc(installedVersion(app)),()=>choose(app)),button(t.openAppButton(app.name),()=>openApp(app)));if(presentation(app).libraryNote)p.append(el('p','muted',presentation(app).libraryNote));}if(!added.length)p.append(el('p','empty muted',t.libraryEmpty),button(t.browseAppsButton,()=>navigate('discover')));}nav(p,updates?'updates':'library');}
function saveEvents(events){writeLocal('itonami.yotei.events.v1',events);if(host&&mode==='yotei')host.persistEvents(JSON.stringify(events));}
// AWAI-4358 D49: times follow Android's 24-hour setting (native.is24Hour, HostActivity D24) with the same rule as Home's
// formatClock: unknown counts as 24-hour. Yotei's list and the Store log used the locale's cycle (2:03 AM under 24-hour).
function is24h(){return native.is24Hour!==false;}
function hourOpts(){return is24h()?{hourCycle:'h23'}:{hour12:true};}
// AWAI-4358 D54: one Intl.DateTimeFormat per list, not per row. In the emulator's WebView 200 constructions took 20 ms
// warm and 1-5 s in the busy seconds after a cold start, when this list is built
// (one shared formatter: 0-13 ms). The list is also rebuilt after every delete.
// AWAI-4358 D55: the delete confirmation removes itself on close, like the event form; Android BACK (cancel) used to
// leave a closed <dialog> in the page until Yotei restarted.
// AWAI-4358 D68: a past event looked the same as the upcoming ones and was listed first. It is marked Past and muted,
// as the domain already treats it (next-event skips it).
// AWAI-4358 D80: with the page open, an event whose time arrived still looked upcoming until the next refresh. Mark it in
// place at that time (no re-render, so focus and scroll stay); the hour cap keeps setTimeout within its range.
let pastTimer;
function markPast(list,events,marks){const now=Date.now(),next=Math.min(...events.map(e=>e.at).filter(t=>t>=now));if(!Number.isFinite(next))return;
  pastTimer=setTimeout(()=>{if(!list.isConnected)return;for(const mark of marks)mark();markPast(list,events,marks);},Math.min(next-now+50,3600000));}
function yotei(){const yt=homeCopy(uiLocale());const p=page('Yotei',mode==='yotei'?null:()=>navigate('library'));const add=button(yt.yoteiAdd,()=>eventForm());add.id='yotei-add';p.append(el('p','muted',yt.scheduleTitle),add);const events=readLocal('itonami.yotei.events.v1',[]);const list=el('ul','events');const at=new Intl.DateTimeFormat(yt.intlLocale,{dateStyle:'medium',timeStyle:'short',...hourOpts()});const marks=[];for(const [i,event] of events.entries()){const li=el('li'),when=el('p');const mark=()=>{const past=event.at<Date.now();li.className=past?'event past':'event';when.className=past?'label muted':'label primary-text';when.textContent=past?`${yt.yoteiPast} · ${at.format(new Date(event.at))}`:at.format(new Date(event.at));};mark();marks.push(mark);li.append(when,el('h2','',event.title),button(yt.yoteiDelete,()=>{const d=document.createElement('dialog');d.append(el('h2','',yt.yoteiDeleteConfirm),el('p','muted',event.title),button(yt.yoteiDeleteYes,()=>{saveEvents(events.filter(x=>x.id!==event.id));d.close();d.remove();render();refocus(i);},'button danger'),button(yt.yoteiKeep,()=>{d.close();d.remove();},'button tonal'));d.lastChild.autofocus=true;document.body.append(d);d.addEventListener('close',()=>d.remove());settleDialog(nameDialog(d)).showModal();},'button text'));list.append(li);}if(!events.length)p.append(el('p','empty muted',yt.yoteiEmpty));p.append(list,el('p','caption muted',yt.yoteiNoSync));clearTimeout(pastTimer);markPast(list,events,marks);}
// AWAI-4358 D46: with the on-screen keyboard up, a tap on Save or Cancel first moved focus off the name field; committing the
// keyboard's composing text then scrolled the dialog by about 84px before the click, so the click hit the form and the first
// tap did nothing (any name with a space). Keeping focus in the field until the click lands makes the first tap work.
// AWAI-4358 D59: Save and Delete re-render Yotei, so the button the dialog hands focus back to is gone and focus fell to
// <body>; a keyboard user had to Tab from the top again. After a delete, focus goes to the delete button now in the
// deleted event's place (or the last one); otherwise, and after a save, to Add event.
// AWAI-4358 D66: the delete confirmation opened with focus on Delete (the first button), so one more Enter deleted the
// event. It opens on Keep (autofocus on the last, non-destructive button).
function refocus(i){const del=[...document.querySelectorAll('.event .button.text')];const t=(i!==undefined&&del.length?del[Math.min(i,del.length-1)]:null)||document.getElementById('yotei-add');t?.focus({preventScroll:true});}
function eventForm(draft){const yt=homeCopy(uiLocale());const d=document.createElement('dialog'),f=el('form');f.method='dialog';const heading=el('h2','',yt.yoteiAdd);f.append(heading);const title=el('input');title.id='event-title';title.name='title';title.required=true;title.maxLength=160;const tf=el('div','field'),tl=el('label','',yt.yoteiName);tl.htmlFor=title.id;tf.append(tl,title);const date=el('input');date.type='datetime-local';date.id='event-date';date.name='date';date.required=true;date.value=new Date(Date.now()+3600000-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16);if(draft){title.value=String(draft.title||'').slice(0,160);if(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(draft.date||''))date.value=draft.date;}const df=el('div','field'),dl=el('label','',yt.yoteiWhen);dl.htmlFor=date.id;df.append(dl,date);const submit=el('button','button',yt.yoteiSave);submit.type='submit';f.append(tf,df,submit,button(yt.yoteiCancel,()=>{d.close();d.remove();},'button tonal'));f.addEventListener('submit',e=>{e.preventDefault();if(!f.reportValidity())return;const entry={id:crypto.randomUUID(),title:title.value.trim(),at:new Date(date.value).getTime()};const result=JSON.parse(domain.saveEvent(JSON.stringify(readLocal('itonami.yotei.events.v1',[])),JSON.stringify(entry)));if(result.error){notify(result.error==='event-limit'?yt.yoteiLimit:yt.yoteiCheckInput);return;}try{saveEvents(result.events);d.close();d.remove();render();refocus();notify(yt.yoteiSaved);}catch{notify(yt.yoteiSaveFailed);}});f.addEventListener('mousedown',e=>{if(e.target.closest('button'))e.preventDefault();});d.append(f);d.addEventListener('close',()=>d.remove(),{once:true});document.body.append(d);settleDialog(nameDialog(d)).showModal();title.focus();}
// AWAI-4358: choose React setup vs legacy setup.js via an explicit flag (no silent fallback).
// build.py sets data-setup-engine: "react" by default, "legacy" with --setup-engine legacy.
// A Home page without the flag uses the build default (react); a missing React bundle throws instead of falling back.
const setupEngine = document.documentElement.dataset.setupEngine || 'react';
function createReactSetup() {
  if (!window.AwaiAgentHome?.mountSetup || !window.AwaiAgentHome?.unmountSetup || !window.AwaiAgentHome?.createSetupController) {
    throw new Error('React setup selected (data-setup-engine=react) but window.AwaiAgentHome.mountSetup is missing');
  }
  const identity = host && mode === 'home' ? createIdentity(() => render()) : null;
  const controller = window.AwaiAgentHome.createSetupController({
    host,
    domain,
    identity,
    notify,
    requestRender: () => render(),
  });
  let container = null;
  return {
    render() {
      const view = controller.evaluateView();
      if (!view.show) {
        window.AwaiAgentHome.unmountSetup();
        container = null;
        return false;
      }
      window.AwaiAgentHome.unmount();
      if (!container) container = el('div', 'agent-setup');
      root.append(container);
      window.AwaiAgentHome.mountSetup(container, {
        controller,
        identity,
        motionReduced: Boolean(native?.motionReduced),
      });
      return true;
    },
    canLinkAccount: () => controller.canLinkAccount(),
    openAccountLink: () => controller.openAccountLink(),
    back: () => controller.back(),
  };
}
const setup = mode !== 'home' || setupEngine === 'legacy'
  ? createSetup({host,domain,root,button,el,icon,notify,render:()=>render()})
  : setupEngine === 'react'
    ? createReactSetup()
    : (() => { throw new Error(`Unsupported setup engine: ${setupEngine}`); })();
// AWAI-4358 (D9): leaving Home for another route keeps Home's React root (homeHost is only detached), so coming back
// shows the loaded Home instead of its loading state. Setup still unmounts.
// AWAI-4358 D63: Home re-renders on its own after the page loads (identity and setup call render()), which replaces the
// search box; a relaunch (font size, language) restored the query and focused the search, then the next render dropped
// focus to <body>. Any render on the same route now moves focus and the caret to the new search box (D20 did this only
// for awaiRefresh).
// AWAI-4358 D63/D69: render() rebuilds the page (awaiRefresh on rotation, time zone, power saver, app changes). Any
// focused control that was replaced on the same route gets focus (and a text field its caret) back in the new page:
// a search box by type (its id is new on every render), else by id, else by tag, text and position. Before D69 only the search box was handled, so
// Torihiki's quantity field lost focus on every rotation.
// AWAI-4358 D71: a modal dialog had no accessible name (TalkBack said only "dialog"); it is named by its first heading.
function nameDialog(d){const h=d.querySelector('h1,h2,h3');if(h&&!d.hasAttribute('aria-labelledby')&&!d.hasAttribute('aria-label')){h.id||=`dlg-${Math.random().toString(36).slice(2)}`;d.setAttribute('aria-labelledby',h.id);}return d;}
// AWAI-4358 D91: the second tap of a double tap on Delete landed on the confirmation's own Delete, which had just appeared
// under it, and the event was gone unasked. A press in a dialog's first half second was not meant for it. The press is
// judged by its own time, so one that waited for a busy page is not taken for a later one.
// AWAI-4358 D108: the field has focus before the on-screen keyboard shrinks the dialog, so in a short window it was left
// half below the dialog's edge. Bring it back each time the dialog changes size.
function settleDialog(d){if(typeof ResizeObserver==='function')new ResizeObserver(()=>{const e=document.activeElement;if(e instanceof HTMLInputElement&&d.contains(e))e.scrollIntoView({block:'nearest'});}).observe(d);const opened=performance.now();d.addEventListener('click',e=>{if(e.timeStamp-opened<500){e.preventDefault();e.stopImmediatePropagation();}},true);return d;}
function focusKey(a){const text=(a.getAttribute('aria-label')||a.textContent||'').trim();const same=[...root.querySelectorAll(a.tagName)].filter(x=>(x.getAttribute('aria-label')||x.textContent||'').trim()===text);let st=null,en=null;try{st=a.selectionStart;en=a.selectionEnd;}catch{}return{id:a.id,app:a.dataset?.app,tag:a.tagName,search:a instanceof HTMLInputElement&&a.type==='search',text,n:Math.max(0,same.indexOf(a)),cls:a.className,pos:[...root.querySelectorAll(a.tagName)].filter(x=>x.className===a.className).indexOf(a),st,en};}
// AWAI-4358 D74: when the focused control itself is gone (an app uninstalled while its tile in All apps had focus),
// focus fell to <body>. Fall back to the control of the same kind that now holds its position (the next tile, or the
// last one when it was last).
function nearKey(k){if(k.pos<0)return null;const same=[...root.querySelectorAll(k.tag)].filter(x=>x.className===k.cls);return same.length?same[Math.min(k.pos,same.length-1)]:null;}
function refocusKey(k){const t=(k.search&&root.querySelector('input[type=search]'))||(k.app&&root.querySelector(`[data-app="${CSS.escape(k.app)}"]`))||(k.id&&root.querySelector(`#${CSS.escape(k.id)}`))||[...root.querySelectorAll(k.tag)].filter(x=>(x.getAttribute('aria-label')||x.textContent||'').trim()===k.text)[k.n]||nearKey(k);if(!t||t.disabled||document.activeElement===t)return;t.focus({preventScroll:true});try{const n=t.value.length;if(k.st!==null)t.setSelectionRange(Math.min(k.st,n),Math.min(k.en??n,n));}catch{}}
// AWAI-4358 D72: Home's React layer commits after render() returns. An app install, update or removal gives Home a new
// snapshot, its queries reload, and React swaps the tree about 20 ms later, so the control that render() or awaiRefresh
// kept focused was removed and focus fell to <body>. For 1.5 s after a render on the same route, when the focused control
// is removed and focus is on <body>, put it back on the matching control as soon as it is in the page again.
let focusWatch=null;
// AWAI-4358 D76: render() detaches and re-attaches Home's React host, so focus is on <body> when settleFocus starts
// (awaiRefresh puts it back without a focusin the watcher could see). Start from the control that had focus before the
// render; otherwise a Home grid tile that an app update pushes out of the grid is removed later and nothing restores focus.
function settleFocus(k,r,a){focusWatch?.();let last=a?.isConnected?a:document.activeElement;const onIn=e=>{last=e.target;};document.addEventListener('focusin',onIn,true);
  const mo=new MutationObserver(()=>{const ae=document.activeElement;if(route===r&&(!ae||ae===document.body)&&last&&!last.isConnected)refocusKey(k);});mo.observe(root,{childList:true,subtree:true});
  const t=setTimeout(()=>focusWatch?.(),1500);focusWatch=()=>{mo.disconnect();document.removeEventListener('focusin',onIn,true);clearTimeout(t);focusWatch=null;};}
function render(){const before=route,a=document.activeElement,k=a&&a!==document.body&&root.contains(a)?focusKey(a):null;renderView();
  if(k&&!a.isConnected&&route===before)refocusKey(k);if(k)settleFocus(k,before,a);}
function renderView(){refresh();document.documentElement.style.setProperty('--awai-font-weight-adjust',String(Math.max(0,Math.min(500,Number(native.fontWeightAdjustment)||0))));if(window.AwaiAgentHome&&route!=='home'){window.AwaiAgentHome.unmountSetup?.();}const t=copy();document.documentElement.lang=t.lang;syncMotion();root.replaceChildren();if(native.temporaryStorage){const notice=el('p','session-notice',t.temporaryStorageNotice);notice.setAttribute('role','status');root.append(notice);}if(mode==='home'&&setup.render())return;if(mode==='store'&&!domain.validCatalog(JSON.stringify(catalog),Math.floor(Date.now()/1000))){const p=page(t.invalidCatalogTitle);p.append(el('p','',t.invalidCatalogBody));if(host?.productRepository?.('network.awai.store')){p.append(button(t.checkSignedCatalog,()=>host.refreshProductCatalog(),'button tonal'));}else if(onlineClient()){p.append(button(t.checkOnlineCatalog,()=>updateOnline(),'button tonal'));}return;}({home,apps:drawer,discover,detail,review,library,updates:()=>library(true),yotei,torihiki:()=>renderTorihiki({root,page,el,button,notify,client:torihikiClient,state:torihikiState,timeFormat:(d)=>new Intl.DateTimeFormat(homeCopy(uiLocale()).intlLocale,{timeStyle:'medium',...hourOpts()}).format(d)})}[route]||discover)();keepView();}
// AWAI-4358 D38: report the page's route and query to the host so they survive an activity relaunch (palette change).
function keepView(){try{host?.keepView?.(route,query);}catch{}keepState();}
const RESTORABLE_ROUTES=new Set(['home','apps','discover','library','updates','yotei','torihiki']);
function restoreView(){try{const v=JSON.parse(host?.takeRestoredView?.()||'null');if(v&&RESTORABLE_ROUTES.has(v.route)){route=v.route;query=typeof v.query==='string'?v.query:'';try{restoredState=JSON.parse(v.state||'null');}catch{restoredState=null;}if(restoredState&&['trade','chart','account'].includes(restoredState.tab))torihikiState.tab=restoredState.tab;return true;}}catch{}return false;}
// AWAI-4358 D62: a font-size or language change relaunches the activity (fontScale and locale stay out of configChanges);
// the page then lost Torihiki's tab and Yotei's open Add event form with its draft. After each interaction the page hands
// the host that small UI state with the route (D38); after the relaunch it reapplies the tab and reopens the form.
let restoredState=null;
function uiState(){const s={};if(route==='torihiki'&&torihikiState.tab)s.tab=torihikiState.tab;const t=document.getElementById('event-title'),d=document.getElementById('event-date');if(route==='yotei'&&t&&t.closest('dialog[open]'))s.draft={title:t.value,date:d?.value||''};return JSON.stringify(s);}
function keepState(){try{host?.keepState?.(uiState());}catch{}}
for(const type of ['click','input','change'])document.addEventListener(type,()=>setTimeout(keepState,0),true);
// AWAI-4358 D17: the host refreshes on every resume (HostActivity.onResume). render() takes Home's kept tree out of the page
// and puts it back, which blurs the focused control, so a keyboard user came back from a system dialog or another app with
// focus on <body>. Keep focus on the same control when it is still in the page.
window.awaiRefresh=()=>{const focused=document.activeElement;try{render();if(native.message)notify(native.message);}catch{notify(copy().refreshError);}
  if(focused&&focused!==document.body&&focused.isConnected&&document.activeElement!==focused)focused.focus({preventScroll:true});
  // AWAI-4358 D20: render() replaces the search box (rotation, resume); put focus and the caret back in the new one.
  else if(focused instanceof HTMLInputElement&&focused.type==='search'&&!focused.isConnected){const s=root.querySelector('input[type=search]');if(s){s.focus({preventScroll:true});const n=s.value.length;s.setSelectionRange(Math.min(focused.selectionStart??n,n),Math.min(focused.selectionEnd??n,n));}}};
// AWAI-181: an app that needs an age group leads a person without an account to the account step of the setup.
window.awaiLinkAccount=()=>{if(mode!=='home'||!setup.canLinkAccount())return false;setup.openAccountLink();return true;};
window.awaiGoHome=()=>{window.awaiSessionHome?.();navigate('home');};
// AWAI-4358 D67: system Back on Torihiki's Chart or Account tab closed the app; it returns to the start tab (Trade)
// first, as Android's navigation principles ask for top-level destinations.
window.awaiBack=()=>{if(mode==='home'&&route==='home'&&window.awaiSessionBack?.())return true;if(mode==='home'&&setup.back())return true;const dialog=document.querySelector('dialog[open]');if(dialog){dialog.close();return true;}if(mode==='torihiki'&&torihikiState.view){torihikiState.view=null;render();return true;}if(mode==='torihiki'&&torihikiState.tab&&torihikiState.tab!=='trade'){torihikiState.tab='trade';render();return true;}if(route==='home'||(mode==='store'&&route==='discover')||(mode==='yotei'&&route==='yotei')||(mode==='torihiki'&&route==='torihiki'))return false;navigate(mode==='home'?'home':mode==='yotei'?'yotei':mode==='torihiki'?'torihiki':'discover');return true;};
async function bootstrap(){
  if(!host){
    try{
      const stored=localStorage.getItem('itonami.catalog.envelope.v1');
      const envelope=stored?JSON.parse(stored):{raw:window.ItonamiCatalogRaw,signature:window.ItonamiCatalogSignature};
      const floor=Number(localStorage.getItem('itonami.catalog.highest.v1')||1);
      catalog=await authenticateCatalog(envelope,catalogTrust(),domain,floor);
      if(stored)onlineEnvelope=envelope;
    }catch{catalog={};}
  }
  const restored=restoreView();
  render();
  if(restored&&route==='yotei'&&restoredState?.draft){eventForm(restoredState.draft);keepState();}
  if(restored&&query){const s=root.querySelector('input[type=search]');if(s){s.focus({preventScroll:true});s.setSelectionRange(query.length,query.length);}}
}
bootstrap();setInterval(()=>{if(route==='home'){const c=root.querySelector('.clock');if(c)c.textContent=new Intl.DateTimeFormat(homeCopy(uiLocale()).intlLocale,{hour:is24h()?'2-digit':'numeric',minute:'2-digit',...hourOpts()}).format(new Date());}},15000);
