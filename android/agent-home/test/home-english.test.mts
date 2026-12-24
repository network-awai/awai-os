// AWAI-168: the conversation Home follows the system language. Japanese stays as it was; every other locale is English.
import assert from "node:assert/strict";
import fs from "node:fs";
import {afterEach,test} from "node:test";
import {formatLocale,lang,msg,setLocale,tables,untitled} from "../src/messages.ts";
import {command,toCommand} from "../src/commands.ts";
import {ask,create,project,sessionTitle} from "../src/session.ts";
import {snapshot} from "../src/snapshot.ts";
import {setupLang} from "../src/setup-state.ts";
import {homeScenes} from "./home-scenes.mts";

const japanese=/[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uffee]/;
// The mark at the top of the navigation is Itonami's logo, not a word.
const brandMark="<strong>営</strong>";
type Entry=string|{one:string;other:string};
const variants=(entry:Entry)=>typeof entry==="string"?[entry]:Object.values(entry);
const slots=(text:string)=>[...new Set(text.match(/\{\w+\}/g)??[])].sort();
const keys=Object.keys(tables.ja) as (keyof typeof tables.ja)[];
const read=(file:string)=>fs.readFileSync(new URL("../src/"+file,import.meta.url),"utf8");
const files=fs.readdirSync(new URL("../src/",import.meta.url)).filter(f=>/\.tsx?$/.test(f));

afterEach(()=>{setLocale("ja-JP");});

test("both languages have the same keys and the same placeholders",()=>{
  assert.deepEqual(Object.keys(tables.en).sort(),[...keys].sort());
  for(const key of keys) for(const text of variants(tables.en[key])) {
    assert.ok(text,key);
    assert.doesNotMatch(text,japanese,key);
    assert.deepEqual(slots(text),slots(variants(tables.ja[key])[0]),key);
  }
});

test("every message the code names exists, and every message is used",()=>{
  const code=files.filter(f=>f!=="messages.ts").map(read).join("\n");
  const known=new Set<string>(keys), groups=new Set(keys.map(key=>key.split(".")[0]));
  const named=[...code.matchAll(/"([a-z]+\.[A-Za-z]+)"/g)].map(m=>m[1]).filter(key=>groups.has(key.split(".")[0]));
  assert.deepEqual(named.filter(key=>!known.has(key)),[]);
  // commands.ts walks the "command." messages by prefix.
  assert.deepEqual(keys.filter(key=>!key.startsWith("command.") && !code.includes('"'+key+'"')),[]);
});

test("the language follows the same rule as Setup",()=>{
  for(const locale of ["ja","ja-JP","en-US","en-GB","fr-FR","zh-Hans-CN"]) assert.equal(setLocale(locale),setupLang(locale),locale);
  setLocale("en-GB");
  assert.equal(formatLocale(),"en-GB");
  assert.equal(msg("history.messages",{count:1}),"1 message");
  assert.equal(msg("history.messages",{count:1200}),"1,200 messages");
  setLocale("fr-FR");
  assert.equal(formatLocale(),"en-US");
  assert.equal(lang(),"en");
  // The engine and the app tools build text, so mount sets the language before them.
  const entry=read("entry.tsx");
  const mount=entry.slice(entry.indexOf("export function mount("));
  const at=mount.indexOf("document.documentElement.lang = setLocale(snapshot.locale)");
  assert.ok(at>0 && at<mount.indexOf("discover(") && at<mount.indexOf("new HomeEngine("));
});

test("each English example is read as its Japanese request, and only in English",()=>{
  const params={app:"Awai Store",count:3,page:2};
  for(const key of keys.filter(key=>key.startsWith("command.") && !["command.thisApp","command.sourceApp"].includes(key))) {
    setLocale("ja-JP");
    const wanted=command(key,params);
    setLocale("en-US");
    const typed=command(key,params);
    assert.notEqual(typed,wanted,key);
    assert.equal(toCommand(typed),wanted,key);
    assert.equal(toCommand("Please explain: "+typed),"Please explain: "+typed);
    setLocale("ja-JP");
    assert.equal(toCommand(typed),typed);
  }
});

test("an unnamed conversation keeps its stored title and only its display is translated",()=>{
  setLocale("en-US");
  const s=create("home-1");
  assert.equal(s.title,untitled);
  assert.equal(untitled,"新しい会話");
  assert.equal(sessionTitle(s),"New conversation");
  assert.equal(project([s]).HomeSession[0].title,"New conversation");
  assert.equal(JSON.parse(snapshot(s)).title,untitled);
  ask(s,untitled,[],[]);
  assert.equal(sessionTitle(s),untitled,"a title the person typed is never translated");
});

test("Home shows no Japanese in an English locale",async()=>{
  const {scenes}=await homeScenes("en-US");
  assert.ok(Object.keys(scenes).length>80);
  for(const [name,html] of Object.entries(scenes)) {
    const left=html.replace(brandMark,"").match(new RegExp('[^<>"]*'+japanese.source+'[^<>"]*',"g"));
    assert.deepEqual(left??[],[],name);
  }
  assert.match(scenes["first screen"],/<h1>What would you like to do today\?<\/h1>/);
  assert.match(scenes["first screen"],/aria-label="Send"/);
});

test("the Japanese Home keeps its labels",async()=>{
  const {scenes}=await homeScenes("ja-JP");
  const has=(name:string,...texts:string[])=>{for(const text of texts) assert.ok(scenes[name].includes(text),name+": "+text);};
  has("first screen",">営<",">会話<",">アプリ<",">履歴<",">設定<",">新しい会話<","<h1>今日は何をしましょう？</h1>",
    "Manimani · 発言 0 件 · タブ 0 件",'placeholder="アプリや予定を調べる"','aria-label="送信"',"アプリを調べる","一覧をメモに","予定を確認");
  has("connected","Manimani の接続状況　モデル未確認",'placeholder="Manimani に頼む"',"会話の保存と復元","操作履歴");
  has("review: launch","このアプリを開きますか？","network.awai.store · 今回のみ","許可して開く","やめる");
  has("review: scroll down three times","Awai Store を下に 3 回スクロールしますか？","スクロールを開始");
  has("review: scrolling down","確認済み 1 / 3 回",">停止<");
  has("long conversation","全120件のうち 97〜120件目","先頭 12,345 文字","この話題を続ける");
});

test("components hold no Japanese of their own",()=>{
  // AgentHome and Setup keep their own ja/en tables. The one pattern recognises a typed request.
  const typed=/^\s*if \(!app && \/\^\(アプリ画面\|/;
  for(const file of files.filter(f=>f.endsWith(".tsx") && !["AgentHome.tsx","AgentSetup.tsx"].includes(f)))
    assert.deepEqual(read(file).split("\n").filter(line=>japanese.test(line) && !typed.test(line) && !line.includes(brandMark)),[],file);
});
