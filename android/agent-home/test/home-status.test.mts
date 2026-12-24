// AWAI-4357: Home shows this device, its apps and its bots, and says so where nobody measured a value.
import assert from "node:assert/strict";
import {test} from "node:test";
import {loadHome} from "./render-home.mts";

const panel=(html:string,title:string)=>{
  const text=html.split("<details").find(part=>part.includes(title)) ?? "";
  return text.slice(0,text.indexOf("</details>")).replace(/<[^>]+>/g,"|").replace(/\|+/g,"|");
};
const itonami={id:"network.itonami.app",label:"Itonami"}, memo={id:"network.awai.memo",label:"Memo"};

test("the conversation page lists the unit, its apps and its bots",async()=>{
  const {render}=await loadHome();
  const full=panel(await render({locale:"ja-JP",isPC:true,storageKind:"persistent",apps:[itonami,memo]}),"この端末と bot");
  for(const pair of ["この端末と bot　PC","データの保存|再起動後も残る","アプリ|2件","Manimani|インストール済み","Manimani の直近の実行|計測なし","ほかの bot|計測なし"])
    assert.ok(full.includes(pair),pair+" in "+full);
});

test("a value the device did not report is not guessed",async()=>{
  const {render}=await loadHome();
  const bare=panel(await render({locale:"en-US",apps:[]}),"This device and bots");
  for(const pair of ["This device and bots Not measured","Apps|Not measured","Data|Not measured","Manimani|Not installed","Other bots|Not measured"])
    assert.ok(bare.includes(pair),pair+" in "+bare);
});

test("the list of dangerous sites is fetched only after the person turned it on",async()=>{
  const {render}=await loadHome();
  const at=(host:unknown)=>render({locale:"ja-JP",apps:[memo]},{host});
  const box=(html:string)=>/<label class="ms-consent">.*?<\/label>/s.exec(html)?.[0] ?? "";
  const off=box(await at({getThreatListUpdates:()=>false,setThreatListUpdates:()=>true}));
  assert.match(off,/yataverse\.com/);
  assert.match(off,/IP アドレス/);
  assert.doesNotMatch(off,/checked/);
  assert.match(box(await at({getThreatListUpdates:()=>true,setThreatListUpdates:()=>true})),/checked/);
  assert.equal(box(await at({})),"","an older host has no setting to show");
});
