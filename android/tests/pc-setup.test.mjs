import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const context={window:{},console};vm.createContext(context);
vm.runInContext(fs.readFileSync(new URL('../client/generated/domain.js',import.meta.url),'utf8'),context);
const domain=context.window.ItonamiDomain;
// PC stages are visible (not retired) on PC; mobile retired them in AWAI-3049.
test('PC stage projection covers language/network/datetime',()=>{
  assert.equal(domain.pcSetupStage(0),'welcome');
  assert.equal(domain.pcSetupStage(1),'language');
  assert.equal(domain.pcSetupStage(2),'network');
  assert.equal(domain.pcSetupStage(3),'datetime');
  assert.equal(domain.pcSetupStage(4),'account');
  assert.equal(domain.pcSetupStage(7),'done');
});
test('PC transports are hardware-adaptive',()=>{
  const transports=domain.pcSetupTransports(JSON.stringify({hasEthernet:true,hasWifi:true,hasTethering:true}));
  // available-transports returns vector; normalize to array check
  assert.deepEqual([...transports].slice(0,3),['ethernet','wifi','tethering'].slice(0,Math.min(3,transports.length)));
});
test('profile transfer honest unavailable',()=>{
  assert.ok(domain.pcProfileUnavailable().includes('まだ'));
});
test('PC next gates: settings-owned readback decides',()=>{
  const next=s=>domain.pcSetupNext(JSON.stringify(s));
  assert.equal(next({stage:1,locale:'ja-JP'}),'next');
  assert.equal(next({stage:2,validated:true}),'next');
  assert.equal(next({stage:4}),'account-required');
  assert.equal(next({stage:7,secure:false,account:'deferred'}),'refused');
  assert.equal(next({stage:7,secure:true,account:'deferred'}),'finish');
});
test('PC wizard surfaces wallpaper/screensaver + keyboard focus',()=>{
  const src=fs.readFileSync(new URL('../client/setup.js',import.meta.url),'utf8');
  assert.match(src,/壁紙とスクリーンセーバー/);
  assert.match(src,/openScreensaverSettings/);
  assert.match(src,/setAwaiWallpaper/);
});
test('Awai Home setup welcome rows use distinct semantic icons and clean logo mask',()=>{
  const src=fs.readFileSync(new URL('../client/setup.js',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../client/setup.css',import.meta.url),'utf8');
  for(const [key,file] of [['language','setup-language.svg'],['accessibility','setup-accessibility.svg'],['wallpaper','setup-wallpaper.svg']]){
    assert.ok(src.includes(`${key}:'${file}'`), `missing icon mapping for ${key}`);
    const svg=fs.readFileSync(new URL(`../client/assets/${file}`,import.meta.url),'utf8');
    assert.match(svg,/<svg[^>]+viewBox="0 0 24 24"/);
  }
  assert.match(src,/settings\('language'\),'language'/);
  assert.match(src,/settings\('accessibility'\),'accessibility'/);
  assert.match(src,/settings\('wallpaper'\)\),'wallpaper'/);
  assert.match(css,/\.setup-mark[\s\S]*mask-image:radial-gradient/);
});
test('PC desktop is not blank: topbar + dock + apps always visible',()=>{
  const client=fs.readFileSync(new URL('../client/client.js',import.meta.url),'utf8');
  assert.match(client,/pc-desktop/);
  assert.match(client,/pc-topbar/);
  assert.match(client,/ホームに設定|pc-topbar-btn/);
});
test('Awai Home localizes desktop, drawer, setup transfer note, and AppearanceActivity for en-US and ja-JP',()=>{
  const client=fs.readFileSync(new URL('../client/client.js',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../client/client.css',import.meta.url),'utf8');
  const setupJs=fs.readFileSync(new URL('../client/setup.js',import.meta.url),'utf8');
  const appearance=fs.readFileSync(new URL('../home/src/network/awai/home/AppearanceActivity.java',import.meta.url),'utf8');
  const setupPlatform=fs.readFileSync(new URL('../home/src/network/awai/home/SetupPlatform.java',import.meta.url),'utf8');
  const enStrings=fs.readFileSync(new URL('../home/res/values/strings.xml',import.meta.url),'utf8');
  const jaStrings=fs.readFileSync(new URL('../home/res/values-ja/strings.xml',import.meta.url),'utf8');

  // client.js provides full en-US dictionary for Home desktop & drawer
  for(const phrase of ['How can I help?','Find Itonami in Store','Set Awai as Home','Screensaver','Search this device','All apps']){
    assert.ok(client.includes(phrase), `client.js missing en-US home string: ${phrase}`);
  }
  assert.doesNotMatch(client,/Intl\.DateTimeFormat\('ja-JP'/,'Home clock/date must use locale-aware intlLocale, not hardcoded ja-JP');
  // Home cards and actions are wrapped in non-overlapping containers in desktop grid
  assert.match(client,/home-cards/);
  assert.match(client,/home-actions/);
  assert.match(css,/\.home > \.pc-topbar\s*\{[^}]*grid-row:1/);
  assert.match(css,/\.home > \.home-cards\s*\{[^}]*grid-row:4/);
  assert.match(css,/\.home > \.home-actions\s*\{[^}]*grid-row:4/);

  // AppearanceActivity uses localized string resources and shared SystemBars (no hardcoded Japanese)
  const jpRe=/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;
  assert.ok(!jpRe.test(appearance), 'AppearanceActivity.java must not hardcode Japanese UI copy');
  assert.match(appearance,/SystemBars\.applyForUiMode/);
  assert.match(appearance,/Strings\.get/);
  assert.ok(!jpRe.test(enStrings), 'android/home/res/values/strings.xml must contain zero Japanese characters');
  assert.ok(jpRe.test(jaStrings), 'android/home/res/values-ja/strings.xml must contain Japanese translations');

  // SetupPlatform & setup.js localize profileTransferNote
  assert.match(setupPlatform,/home_setup_profile_transfer_note/);
  assert.match(setupJs,/Profile transfer is not available yet/);
});
