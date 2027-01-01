// AWAI-4953: the buttons at the bottom of Home lead somewhere. A PC usually has no app for calls and no camera.
import assert from "node:assert/strict";
import fs from "node:fs";
import {test} from "node:test";
import {loadHome} from "./render-home.mts";

const read=(f:string)=>fs.readFileSync(new URL(f,import.meta.url),"utf8");
const labels=(html:string)=>[...html.matchAll(/class="ah-dock-item">([^<]+)</g)].map(m=>m[1]);

test("Home shows the phone and the camera button only when the device has an app for calls and a camera",async()=>{
  const {home,html}=await loadHome();
  const shown=async(dock:unknown)=>labels(await html(home.createElement(home.Dock,{t:home.COPY.ja,actions:{dock}})));
  assert.deepEqual(await shown({phone:true,camera:true}),["電話","ブラウザ","カメラ","すべてのアプリ"]);
  assert.deepEqual(await shown({phone:false,camera:true}),["ブラウザ","カメラ","すべてのアプリ"]);
  assert.deepEqual(await shown({phone:true,camera:false}),["電話","ブラウザ","すべてのアプリ"]);
  assert.deepEqual(await shown({phone:false,camera:false}),["ブラウザ","すべてのアプリ"]);
  assert.deepEqual(await shown(undefined),["電話","ブラウザ","カメラ","すべてのアプリ"]); // a host that does not say
});

test("the buttons that are left share the width",()=>{
  const dock=/\n  \.ah-dock \{ position[^}]*\}/.exec(read("../agent-home.css"))![0];
  assert.match(dock,/grid-auto-flow:column; grid-auto-columns:minmax\(0,1fr\)/);
  assert.doesNotMatch(dock,/repeat\(4/);
});

test("Android is asked what the button opens, and a camera that is plugged in shows its button at once",()=>{
  const dock=read("../../shared/src/network/awai/platform/DockApps.java"),host=read("../../shared/src/network/awai/platform/HostActivity.java"),client=read("../../client/client.js");
  assert.match(dock,/put\("phone", app\(c, "phone"\)\)\.put\("camera", camera\(c\) && app\(c, "camera"\)\)/);
  assert.match(dock,/getCameraIdList\(\)\.length > 0/);
  assert.match(dock,/if \(has == had\) return;\s+had = has;\s+changed\.run\(\);/);
  assert.match(host,/o\.put\("dock",DockApps\.shown\(HostActivity\.this\)\)/);
  // Started and stopped with the other receivers of a page in front.
  assert.match(host,/timeChangedRegistered=true;if\("home"\.equals\(mode\(\)\)\)cameraWatch\.start\(\);/);
  assert.match(host,/if\(timeChangedRegistered\)\{if\("home"\.equals\(mode\(\)\)\)cameraWatch\.stop\(\);/);
  assert.match(client,/launchCategory,dock:native\.dock,/);
  assert.match(client,/native\.dock\?\.phone===false\?\[\]/); assert.match(client,/native\.dock\?\.camera===false\?\[\]/);
});
