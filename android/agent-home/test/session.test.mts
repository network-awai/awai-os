import { test } from "node:test";
import assert from "node:assert/strict";
import { create, ask, answer, observe, proposeLaunch, launcherRpc, browse, project } from "../src/session.ts";
import { HomeEngine, HOME_OSDK_URL, HOME_ONTOLOGY_RID } from "../src/engine.ts";
import { HomeSession, HomeSessionResource, HomePage, HomeAppTool } from "../src/ontology.ts";
import { createClient } from "@osdk/client";
const apps = [{ label: "予定", appId: "network.itonami.yotei" }],
  launch = "予定を開いて";
test("local operation approval is session scoped and single-use", () => {
  const a = create("a"),
    b = create("b");
  ask(a, launch, apps, []); const id = a.steps[0].stepId;
  const log: string[] = [];
  for (const [s, ok] of [
    [b, false],
    [a, true],
    [a, false],
  ] as const)
    assert.equal(
      answer(s, id, true, apps, (p) => log.push(p)),
      ok
    );
  assert.deepEqual(log, [apps[0].appId]);
  assert.equal(b.assets.length, 0);
});
test("refusals, uninstalled and paused apps cannot launch", () => {
  for (const list of [apps, [], [{ ...apps[0], paused: "true" }]]) {
    const s = create("a");
    ask(s, launch, apps, []); const id = s.steps[0].stepId;
    let calls = 0;
    answer(s, id, list !== apps, list, () => calls++);
    assert.equal(calls, 0);
    assert.notEqual(s.steps[0].state, "dispatched");
  }
});
test("observation deduplicates and respects pause", () => {
  const s = create("a");
  observe(s, apps, []);
  observe(s, apps, []);
  s.watching = false;
  observe(s, [], []);
  assert.equal(s.turns.length, 1);
  s.watching = true;
  observe(s, [], []);
  assert.equal(s.turns.length, 2);
});
test("local APK tools never grant access to unlisted operations", () => {
  const s = create("a");
  const req = { jsonrpc: "2.0", id: 1, method: "tools/call" };
  for (const name of ["shell", "open.network.other"])
    assert.ok("error" in launcherRpc(s, apps, { ...req, params: { name } }));
});
test("SDK session and file projections carry no messages or file contents", async () => {
  const s = create("a");
  browse(s, apps);
  ask(s, "メモに保存", apps, []);
  s.assets[1].body = "private-file";
  s.turns.push({ by: "me", text: "private-turn" });
  assert.ok(!JSON.stringify(project([s])).includes("private-"));
  const engine = new HomeEngine({ apps: [{ id: apps[0].appId, label: "予定" }] }, [s, create("b")]);
  const client = createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID, async () => "local", undefined, engine.fetch);
  for (const [obj, n] of [
    [HomeSession, 2],
    [HomeSessionResource, 2],
    [HomePage, 5],
    [HomeAppTool, 1],
  ] as const)
    assert.equal((await client(obj).fetchPage()).data.length, n);
});

import { deviceRequest } from "../src/session.ts";
import {HomeSessionFork} from "../src/ontology.ts";
import {forkAt,forkRow,forkLanding,forkTargets} from "../src/fork.ts";
const forkOrigin=(items:ReturnType<typeof create>[],child:ReturnType<typeof create>)=>forkLanding(items,child,child);
import {assessFork,forkComparison} from "../design/experience-fork.mts";

function exampleFork(){
  const parent=create("source");
  parent.title="旅行";
  parent.draft="private-draft";
  parent.turns.push({by:"me",text:"private-earlier"},{by:"assistant",text:"first"},
    {by:"me",text:"private-question"},{by:"assistant",text:"private-reply",generatedBy:"private-model",
      ref:"source-r0",page:1,quotes:[{label:"private-label",text:"private-quote",slot:"A",excerpt:false}]},
    {by:"me",text:"private-later"},{by:"assistant",text:"last"});
  parent.assets.push({sessionId:parent.sessionId,resourceId:"source-r0",title:"ページ",kind:"browser",body:"private-body",source:"app"});
  parent.selected="source-r0";
  parent.saved={savedId:"saved",revision:"1"};
  parent.steps.push({sessionId:parent.sessionId,stepId:"old",operation:"launch",target:"app",state:"foreground"});
  const child=forkAt([parent],parent,3,parent.turns[3],"child")!;
  return {parent,child,items:[child,parent]};
}
test("a branch exposes a live edge but only copies visible text through the chosen reply",async()=>{
  const {parent,child,items}=exampleFork(), before=structuredClone(parent);
  assert.deepEqual(child.turns,parent.turns.slice(0,4).map(({by,text})=>({by,text})));
  assert.equal(child.turns.some((t,i)=>t===parent.turns[i]),false);
  assert.doesNotMatch(JSON.stringify(child),/private-(?:later|model|quote|body|draft|label)/);
  assert.deepEqual([child.watching,child.draft,child.saved,child.selected,child.steps,child.citations,child.assets],
    [false,"",undefined,undefined,[],[],[]]);
  observe(child,apps,[]);
  const p=project(items);
  assert.equal(assessFork(p,"source","child",4),"pass");
  assert.equal(assessFork(p,"source","child",2),"fail");
  assert.equal(forkComparison.product,"unknown");
  assert.equal(forkComparison.evidence.length,2);
  assert.doesNotMatch(JSON.stringify(p),/private-/);
  const client=createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},items).fetch);
  const rows=(await client(HomeSessionFork).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.sessionId,r.parentSessionId,r.answerOrdinal]),[["child","source",4]]);
  const topic=startTopic(child,child,3);
  child.draft="別案は？";
  const request=composerRequest(child,child,child.draft,[],topic,"send");
  assert.ok(request?.kind==="question");
  assert.match(request.payload.prompt,/private-question.*private-reply/);
  assert.doesNotMatch(request.payload.prompt,/private-(?:earlier|later|model|quote|body|draft|label)/);
  child.turns.push({by:"me",text:child.draft},{by:"assistant",text:"an alternative"});
  const target=forkOrigin(items,child)!;
  assert.equal(target.session,parent);
  assert.deepEqual([target.location.ordinal,target.location.kind,target.start,target.end],[4,"assistant",0,"private-reply".length]);
  assert.deepEqual(parent,before);
  assert.equal(forkOrigin(items,parent),undefined);
  assert.deepEqual(project([restore(snapshot(child),"restored")!,parent]).HomeSessionFork,[]);
  assert.deepEqual(project([structuredClone(child),parent]).HomeSessionFork,[]);
  p.HomeSessionResource[0].sessionId="child";
  assert.equal(assessFork(p,"source","child",4),"fail");
});

test("sibling branches link back to the right answer without crossing into each other",()=>{
  const {parent,child}=exampleFork();
  const second=forkAt([parent,child],parent,3,parent.turns[3],"second")!;
  const later=forkAt([parent,child,second],parent,5,parent.turns[5],"later")!;
  const items=[parent,child,second,later];
  const links=forkTargets(items,parent);
  assert.deepEqual(links.get(4),[child,second]);
  assert.deepEqual(links.get(6),[later]);
  assert.equal(forkLanding(items,parent,second)?.session,second);
  assert.equal(forkLanding(items,parent,later)?.location.ordinal,6);
  assert.equal(forkLanding([child,parent,second],child,second),undefined);
  assert.equal(forkLanding([second,parent,child],parent,second),undefined);
  assert.equal(forkTargets([child,parent],parent).size,0);
  second.turns[3].text="different";
  assert.deepEqual(forkTargets(items,parent).get(4),[child]);
  assert.equal(forkLanding(items,parent,second),undefined);
});

test("fork navigation rejects stale identities and live operations in either direction",()=>{
  const {parent,child,items}=exampleFork(), reply=parent.turns[3];
  assert.equal(forkAt(items,parent,3,reply,"wrong"),undefined);
  assert.equal(forkAt([parent],parent,3,reply,"source"),undefined);
  assert.equal(forkAt([parent],parent,3,{...reply},"wrong"),undefined);
  assert.equal(forkAt([parent],parent,2,parent.turns[2],"wrong"),undefined);
  assert.equal(forkOrigin([child,structuredClone(parent)],child),undefined);
  assert.equal(forkOrigin([...items,create("source")],child),undefined);
  assert.equal(forkRow([child],child),undefined);
  for(const state of ["pending","executing","awaiting","launching"]){
    parent.steps[0].state=state;
    assert.equal(forkAt([parent],parent,3,reply,"wrong"),undefined);
    assert.equal(forkOrigin(items,child),undefined);
  }
  parent.steps[0].state="done";
  const r=deviceRequest(child,"open","",()=>{});
  assert.equal(forkOrigin(items,child),undefined);
  r.resolve(r.id,null);
  parent.turns.push({by:"assistant",text:"later"});
  assert.ok(forkOrigin(items,child));
  reply.text="changed";
  assert.equal(forkOrigin(items,child),undefined);
  reply.text="private-reply";
  child.turns[3]={...reply};
  assert.deepEqual(project(items).HomeSessionFork,[]);
});
test("late Android delivery stays with its owner and a reply never dispatches another tool", () => {
  const a = create("a"),
    b = create("b");
  const r = deviceRequest(a, "turn", "private-turn", () => {});
  assert.equal(r.resolve("foreign", "not ours"), false);
  assert.ok(r.resolve(r.id, "予定を開いて"));
  assert.equal(a.steps.length, 1);
  assert.equal(b.turns.length, 0);
  assert.equal(r.resolve(r.id, "duplicate"), false);
  const file = deviceRequest(a, "open", "", () => {});
  file.resolve(file.id, "private-file");
  assert.equal(a.assets[0].body, "private-file");
  assert.equal(b.assets.length, 0);
  assert.ok(!JSON.stringify(project([a, b])).includes("private-"));
});
test("refused document and malformed export do not report success", () => {
  const s = create("session");
  const r = deviceRequest(s, "save", "only here", () => {});
  r.resolve(r.id, "bad");
  assert.equal(r.record.state, "unavailable");
  assert.equal(
    deviceRequest(s, "open", "", () => {
      throw Error();
    }).record.state,
    "unavailable"
  );
  assert.equal(s.assets.length, 0);
});
test("expired app requests cannot launch and changes create a local note without stealing focus", () => {
  const s = create("a");
  observe(s, apps, []);
  ask(s, launch, apps, []);
  const req = s.steps.find((x) => x.operation === "launch")!;
  req.expiresAt = 1;
  let n = 0;
  assert.equal(
    answer(s, req.stepId, true, apps, () => n++),
    false
  );
  assert.equal(n, 0);
  const selected = s.selected;
  observe(s, [], []);
  observe(s, apps, []);
  assert.equal(s.assets.filter((a) => a.kind === "file").length, 2);
  assert.equal(s.selected, selected);
});
test("browser history never resolves pages from a different conversation", () => {
  const s = create("a"),
    b = create("b");
  ask(s, "アプリ一覧", apps, []);
  const id = s.selected;
  ask(s, "先頭のアプリを調べて", apps, []);
  assert.notEqual(s.selected, id);
  ask(s, "前のページ", apps, []);
  assert.equal(s.selected, id);
  ask(b, "前のページ", apps, []);
  assert.equal(b.selected, undefined);
});

import { HomeSessionCapability } from "../src/ontology.ts";
test("session capability rows describe actual routes and never imply unrestricted MCP or screen access", async () => {
  const a = create("a"), b = create("b");
  b.watching = false;
  const engine = new HomeEngine({}, [a, b], { launcher: true, documents: true });
  const client = createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID, async () => "local", undefined, engine.fetch);
  const rows = (await client(HomeSessionCapability).fetchPage()).data;
  assert.equal(rows.length, 22);
  const get = (key: string) => rows.find((r) => r.capabilityId === key);
  assert.equal(get("a:observe")?.readiness, "local");
  assert.equal(get("b:observe")?.readiness, "paused");
  assert.equal(get("a:documents")?.consent, "system-picker");
  assert.equal(get("a:launch")?.readiness, "request");
  for (const op of ["turn", "app-tools", "screen", "web", "background"])
    assert.equal(get("a:" + op)?.readiness, "offline");
});
test("an admitted launcher tool has a readable local MCP resource and no implicit execution", () => {
  const s = create("a");
  const call = (method: string, params = {}) => launcherRpc(s, apps, {jsonrpc:"2.0", id:1, method, params});
  const listing = call("tools/list");
  assert.ok("result" in listing && "tools" in listing.result && listing.result.tools);
  const tool = listing.result.tools[0];
  const resource = call("resources/read", {uri:tool._meta.ui.resourceUri});
  assert.ok("result" in resource && "contents" in resource.result && resource.result.contents);
  assert.equal(resource.result.contents[0].mimeType,"text/html;profile=mcp-app");
  assert.ok("error" in call("resources/read",{uri:"https://example.invalid/"}));
  assert.ok("error" in call("tools/call",{name:tool.name,arguments:{intent:"bad"}}));
  assert.ok("result" in call("tools/call",{name:tool.name,arguments:{}}));
  assert.equal(s.steps.length,0);
});

import {applyPlan, beginPlan, planPrompt} from "../src/manimani.ts";
test("typed Manimani proposals select local pages, memo, screen or confirmation", () => {
  const s = create("a");
  beginPlan(s, "一覧");
  assert.equal(applyPlan(s,s,undefined,"一覧","BROWSE",apps),"chat");
  const tab = s.selected;
  assert.ok(tab);
  assert.equal(applyPlan(s,s,tab,"まとめて","SAVE",apps),"chat");
  assert.equal(s.assets[1].kind,"file");
  assert.equal(applyPlan(s,s,s.selected,"履歴","HISTORY",apps),"history");
  assert.equal(applyPlan(s,s,s.selected,"アプリ画面","APPS",apps),"apps");
  assert.equal(applyPlan(s,s,s.selected,launch,"OPEN 予定",apps),"pending");
  assert.equal(s.steps.at(-1)?.state,"pending");
  assert.ok(!planPrompt(launch).includes(apps[0].appId));
});
test("no late turn, extra line, changed target or ambiguous label can dispatch", () => {
  const a = create("a"), b = create("b");
  assert.equal(applyPlan(a,b,undefined,launch,"BROWSE",apps),"ignored");
  assert.equal(applyPlan(a,a,"a-r3",launch,"OPEN 予定",apps),"ignored");
  assert.equal(applyPlan(a,a,undefined,launch,"OPEN 予定",[...apps,{...apps[0],appId:"other.app"}]),"ignored");
  assert.equal(applyPlan(a,a,undefined,"一覧","OPEN 予定",apps),"ignored");
  assert.equal(applyPlan(a,a,undefined,launch,"OPEN 予定\nBROWSE",apps),"ignored");
  assert.equal(a.steps.length,0);
});

import {requestPages, pageBy} from "../src/session.ts";
const pages = JSON.stringify({uri:"ui://network.itonami.yotei/pages",pages:[
  {title:"目次",body:"private-intro"},{title:"次",body:"private-next"}
]});
test("one approval loads a bounded signed APK snapshot, then NEXT and SAVE operate locally",()=>{
  const s = create("read");
  const r = ask(s,launch,apps,[])!;
  const receive = requestPages(s,r.stepId,apps)!;
  assert.ok(receive(pages,s));
  assert.equal(receive(pages,s),false);
  assert.equal(answer(s,r.stepId,true,apps,()=>assert.fail()),false);
  assert.equal(applyPlan(s,s,s.selected,"次へ","NEXT",apps),"chat");
  assert.equal(s.assets.at(-1)?.body,"private-next");
  assert.equal(pageBy(s,1),false);
  assert.equal(applyPlan(s,s,s.selected,"保存","SAVE",apps),"chat");
  assert.match(s.assets.at(-1)!.body,/private-next/);
  assert.ok(!JSON.stringify(project([s])).includes("private-"));
});
test("cross-package, oversized or late content never mounts",()=>{
  for (const raw of [null,pages.replace("yotei","other"),"x".repeat(65537),pages]){
    const s=create("read"),r=ask(s,launch,apps,[])!;
    assert.equal(requestPages(s,r.stepId,apps)!(raw,raw===pages?create("other"):s),false);
    assert.equal(s.assets.length,1);
    assert.equal(s.steps.at(-1)!.state,"failed");
  }
});

import {snapshot,restore} from "../src/snapshot.ts";
test("encrypted store payload omits imported files and grants, restore creates fresh handles",()=>{
 const a=create("before");
 deviceRequest(a,"open","",()=>{});
 const f=deviceRequest(a,"open","",()=>{});
 f.resolve(f.id,"private-document");
 const r=ask(a,launch,apps,[])!;
 requestPages(a,r.stepId,apps)!(pages,a);
 pageBy(a,1);
 ask(a,launch,apps,[]);
 const raw=snapshot(a);
 for(const secret of ["private-document","expiresAt","pending","before-r"])assert.ok(!raw.includes(secret));
 const b=restore(raw,"after")!;
 assert.equal(b.assets.length,1);
 assert.equal(b.assets[0].body,"private-next");
 assert.equal(b.assets[0].resourceId,"after-r0");
 assert.equal(b.steps.length,0);
 assert.equal(b.watching,false);
 assert.equal(restore(null,"invalid"),null);
 assert.equal(restore('{"version":1,"assets":[{"kind":"app"}],"turns":[],"title":"a"}',"a"),null);
});

import {catalog, matchesTitle, storeSession, type Vault} from "../src/snapshot.ts";
import {HomeSavedSession} from "../src/ontology.ts";
test("saved conversation index orders by time, normalizes search and exposes only metadata in OSDK", async()=>{
  const a={savedId:"legacy",revision:"legacy",title:"Ａｗａｉ 一覧",savedAt:1,tabCount:2,content:"private-body"};
  const b={...a,savedId:"two",revision:"v2",title:"読書ノート",savedAt:2};
  for (const raw of [null,"{}",JSON.stringify([a,a]),JSON.stringify([{...b,tabCount:-1}])])
    assert.equal(catalog(raw),null);
  const entries=catalog(JSON.stringify([a,b]))!;
  assert.deepEqual(entries.map(e=>e.savedId),["two","legacy"]);
  assert.ok(matchesTitle(a.title," awai "));
  assert.ok(!matchesTitle(b.title,"awai"));
  assert.ok(!JSON.stringify(entries).includes("private-body"));
  const engine=new HomeEngine({},[],{},entries);
  const client=createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID, async()=>"local",undefined,engine.fetch);
  const rows=(await client(HomeSavedSession).fetchPage()).data;
  assert.deepEqual(rows.map(e=>e.$primaryKey),["two","legacy"]);
  assert.ok(!JSON.stringify(rows).includes("private-body"));
});
test("failed save or stale revision cannot relabel the live session or change the other conversation",()=>{
  const a=create("a"), b=create("b");
  let updated=false;
  const vault:Vault={
    open:()=>null, remove:()=>false, summaries:()=>null,
    put(id,revision,raw){
      assert.equal(restore(raw,"check")?.title,id?"メモ":"読書");
      if(!id && !revision)return JSON.stringify({savedId:"id",revision:"first"});
      if(id==="id" && revision==="first" && !updated){ updated=true; return JSON.stringify({savedId:"id",revision:"second"}); }
      return null;
    }
  };
  assert.equal(storeSession(vault,a," "),false);
  assert.ok(storeSession(vault,a," 読書 "));
  const old=a.saved;
  assert.ok(storeSession(vault,a,"メモ",old));
  assert.equal(storeSession(vault,a,"メモ",old),false);
  assert.equal(storeSession({...vault,put:()=>null},a,"失敗",a.saved),false);
  assert.deepEqual(a.saved,{savedId:"id",revision:"second"});
  assert.equal(a.title,"メモ");
  assert.equal(b.saved,undefined);
  assert.equal(project([a,b]).HomeSession[0].savedId,"id");
  assert.equal(project([a,b]).HomeSession[1].savedId,undefined);
});

import {readWatch,watchRow,change,type Watch,type WatchPort} from "../src/watch.ts";
import {HomeLauncherWatch} from "../src/ontology.ts";
const notice:Watch={
  id:"10000000-1111-2222-3333-444444444444",scheduled:true,checkedAt:101,
  report:{reportId:"20000000-1111-2222-3333-444444444444",observedAt:100,added:["org.private.app"],removed:[],changed:[]}
};
test("launcher watch accepts only a bounded disjoint delta and distinguishes locked from stopped",()=>{
  assert.deepEqual(readWatch(JSON.stringify(notice)),notice);
  assert.equal(readWatch("{}"),false);
  for(const value of [null,"","[]",JSON.stringify({...notice,id:"bad"}),JSON.stringify({...notice,checkedAt:-1})])
    assert.equal(readWatch(value),null);
  for(const changed of [["org.private.app"],["https://app.invalid/"],[null],["a".repeat(256)],Array(1025).fill("a")])
    assert.equal(readWatch(JSON.stringify({...notice,report:{...notice.report,changed}})),null);
});
test("package events require a distinct new subscription and cannot extend a periodic watch",()=>{
  const ref={savedId:"saved-b",revision:"r2"}, calls:string[][]=[];
  const port:WatchPort={hasUpdates:()=>true,watchState:()=>null,changeWatch(...args){calls.push(args);return true;}};
  assert.ok(!change(port,ref,null,"start-events"));
  assert.ok(!change(port,ref,notice,"start-events"));
  assert.ok(change(port,ref,false,"start-events"));
  assert.deepEqual(calls,[["saved-b","r2","start-events",""]]);
  const report={...notice.report!,trigger:"package-event" as const};
  const live={...notice,events:true,listening:true,report};
  assert.deepEqual(readWatch(JSON.stringify(live)),live);
  for(const x of [{...notice,report},{...live,events:false},{...live,listening:1},{...live,report:{...report,trigger:"push"}}])
    assert.equal(readWatch(JSON.stringify(x)),null);
  assert.equal(watchRow(ref,notice).eventMode,"off");
  assert.equal(watchRow(ref,notice).reportSource,"periodic");
  assert.equal(watchRow(ref,{...live,listening:false}).eventMode,"unavailable");
  assert.equal(watchRow(ref,{...live,report:undefined}).reportSource,"none");
});
test("a report can only be acknowledged by report ID, only a watch can be stopped",()=>{
  const ref={savedId:"saved-a",revision:"r1"}, events:string[][]=[];
  const port:WatchPort={hasUpdates:()=>true,watchState:()=>null,changeWatch(...args){events.push(args);return true;}};
  assert.ok(!change(port,ref,null,"start"));
  assert.ok(!change(port,ref,notice,"start"));
  assert.ok(!change(port,ref,false,"stop"));
  assert.ok(!change(port,ref,{...notice,report:undefined},"ack"));
  assert.ok(change(port,ref,false,"start"));
  assert.ok(change(port,ref,notice,"ack"));
  assert.ok(change(port,ref,notice,"stop"));
  assert.deepEqual(events,[
    ["saved-a","r1","start",""],["saved-a","r1","ack",notice.report!.reportId],["saved-a","r1","stop",notice.id]
  ]);
});
test("SDK projects only counts and saved destination, never package IDs or a second session grant",async()=>{
  const a=create("a"),b=create("b");
  a.saved={savedId:"a1",revision:"1"};
  const rows=[watchRow(a.saved,{...notice,events:true,listening:true,report:{...notice.report!,trigger:"package-event"}})];
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,
    new HomeEngine({},[a,b],{background:true},[],rows).fetch);
  const data=(await client(HomeLauncherWatch).fetchPage()).data;
  assert.equal(data.length,1);
  assert.equal(data[0].pendingChanges,1);
  assert.equal(data[0].eventMode,"listening");
  assert.equal(data[0].reportSource,"package-event");
  assert.equal(data[0].savedId,"a1");
  assert.ok(!JSON.stringify(data).includes("org.private.app"));
  const capabilities=(await client(HomeSessionCapability).fetchPage()).data;
  assert.equal(capabilities.find(c=>c.capabilityId==="a:background")?.consent,"explicit-watch");
  assert.equal(capabilities.find(c=>c.capabilityId==="b:background")?.readiness,"offline");
  assert.ok(!snapshot(a).includes("watch"));
});

import {sites,siteFor,webDescriptor,webIntent,linkTarget,readDocument} from "../src/web.ts";
import {requestDocument} from "../src/session.ts";
import {HomeWebSource} from "../src/ontology.ts";
import {clientRuntimeProblems,clientRuntimeConnectSrc} from "../../../otehon/shell/vendor/kotoba-client-runtime.js";
const indexURL="https://apps.extensions.modelcontextprotocol.io/api/index.html";
const quickURL=indexURL.replace("index.html","documents/quickstart.html");
test("OSDK source inventory and CSP match canonical broker routes",async()=>{
  const origin="https://appassets.androidplatform.net";
  assert.deepEqual(clientRuntimeProblems(webDescriptor,["home-read-page"],origin),[]);
  const policy=clientRuntimeConnectSrc(webDescriptor,["home-read-page"],[],origin);
  assert.deepEqual(policy.split(" ").slice(1).sort(),sites.map(s=>s.origin).sort());
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({}).fetch);
  const sources=(await client(HomeWebSource).fetchPage()).data;
  assert.equal(sources.length,sites.length);
  for(const s of sources){
    assert.equal(s.consent,"each-operation");
    assert.ok(siteFor(s.origin+s.prefix+s.start));
  }
});
test("navigation rejects authority confusion, traversal, query, cross-origin and a model-supplied URL",()=>{
  for(const url of [indexURL.replace(".io/",".io.invalid/"),indexURL+"?a=b",indexURL+"#f",
    indexURL.replace("api/","api/../api/"),indexURL.replace("api/","api/%2e%2e/"),
    indexURL.replace("https://","https://user@"),indexURL.replace("https:","http:"),
    "https://127.0.0.1/api/index.html","https://www.rfc-editor.org/private/a.html"])
    assert.equal(siteFor(url),undefined);
  assert.equal(linkTarget(indexURL,"documents/quickstart.html#hello"),quickURL);
  for(const href of ["javascript:alert(1)","https://www.rfc-editor.org/rfc/rfc9110.html","//outside.invalid/a","/other/site.html"])
    assert.equal(linkTarget(indexURL,href),undefined);
  assert.equal(webIntent(indexURL+" を開いて","WEB"),indexURL);
  assert.equal(webIntent(indexURL+" を開いて","WEB "+indexURL),indexURL);
  assert.equal(webIntent(indexURL+" を開いて","WEB "+quickURL),undefined);
  assert.equal(webIntent(indexURL+" を開いて","WEB "+indexURL+"\nSAVE"),undefined);
  assert.equal(webIntent("見て","WEB "+indexURL),undefined);
  assert.equal(webIntent(indexURL+" "+quickURL,"WEB"),undefined);
  const links=[{title:"手順",url:quickURL}];
  assert.equal(webIntent("リンク 1 を開いて","LINK 1",links),quickURL);
  assert.equal(webIntent("リンク2","LINK 1",links),undefined);
  assert.equal(webIntent("リンク1とリンク2","LINK 1",links),undefined);
});
test("tab changes, cancellation, consent refusal, duplicate delivery and foreign sessions cannot open a page",()=>{
  const page={url:indexURL,title:"公開文書",text:"body",links:[{url:quickURL,title:"link"}],truncated:false};
  for(const reason of ["tab","session","reject","mismatch"]){
    const a=create("a"),b=create("b"),finish=requestDocument(a,indexURL);
    if(reason==="tab")a.selected="changed";
    assert.ok(!finish(reason==="session"?b:a,reason==="reject"?null:reason==="mismatch"?{...page,url:quickURL}:page));
    assert.ok(!finish(a,page));
    assert.equal(a.assets.length,0);assert.equal(b.assets.length,0);
  }
  const a=create("a"),finish=requestDocument(a,indexURL);
  assert.ok(finish(a,page));assert.ok(!finish(a,page));
  assert.ok(!JSON.stringify(project([a])).includes("quickstart"));
  applyPlan(a,a,a.selected,"メモに保存","SAVE",[]);
  const b=restore(snapshot(a),"b")!;
  assert.equal(b.assets[0].web?.links[0].url,quickURL);
  assert.ok(b.assets[1].body.includes(indexURL));
  assert.equal(b.steps.length,0);
  assert.equal(restore(snapshot(a).replaceAll(quickURL,"https://outside.invalid/"),"c"),null);
});
test("unexpected HTTP status and MIME are rejected and plain text remains bounded",()=>{
  const ok={status:200,ok:true,headers:{"content-type":"text/plain"},content:"x".repeat(26000)};
  assert.equal(readDocument(indexURL,ok).text.length,24000);
  assert.ok(readDocument(indexURL,ok).truncated);
  assert.throws(()=>readDocument(indexURL,{...ok,status:302}));
  assert.throws(()=>readDocument(indexURL,{...ok,headers:{"content-type":"application/javascript"}}));
});

import {requestScroll} from "../src/session.ts";
import {HomeScreenEffect} from "../src/ontology.ts";
const reader = {appId:"network.awai.reader",label:"AwaiReader"};
const scrollApps = [reader], screens = new Set([reader.appId]);
const down = "AwaiReader の画面を下にスクロールして";
const receipt = {target:reader.appId,tool:"scroll_down",before:0,after:675,height:900};
function propose() {
  const s = create("reader");
  assert.equal(applyPlan(s,s,undefined,down,"DOWN AwaiReader",scrollApps,screens),"pending");
  return s;
}
test("scroll requires a unique, enabled and explicitly named provider and direction", () => {
  for (const [input,model,list,available] of [
    [down,"UP AwaiReader",scrollApps,screens], [down,"DOWN Other",scrollApps,screens],
    ["下にスクロールして","DOWN AwaiReader",scrollApps,screens],
    [down,"DOWN AwaiReader",scrollApps,new Set<string>()],
    [down,"DOWN AwaiReader",[reader,reader],screens],
    [down,"DOWN AwaiReader",[{...reader,paused:"true"}],screens],
  ] as const) {
    const s=create("deny");
    assert.equal(applyPlan(s,s,undefined,input,model,[...list],available),"ignored");
    assert.equal(s.steps.length,0);
  }
});
test("screen gestures cannot launch, replay, survive cancellation or outlive the target", () => {
  const s=propose(), id=s.steps[0].stepId;
  assert.equal(answer(s,id,true,scrollApps,()=>assert.fail()),false);
  assert.equal(answer(s,id,false,scrollApps,()=>assert.fail()),true);
  assert.equal(requestScroll(s,id,scrollApps,s),undefined);
  const t=propose();
  t.steps[0].expiresAt=1;
  assert.equal(requestScroll(t,id,scrollApps,t),undefined);
  assert.equal(t.steps[0].state,"expired");
  const u=propose();
  assert.equal(requestScroll(u,id,[],u),undefined);
  const v=propose();
  assert.equal(requestScroll(v,id,scrollApps,t),undefined);
  const done=requestScroll(v,id,scrollApps,v)!;
  assert.equal(done(JSON.stringify(receipt),u),false);
  assert.equal(done(JSON.stringify(receipt),v),false);
});
test("no effect on wrong package, direction, excessive travel, unchanged or malformed read-back",()=>{
  for(const patch of [{after:0},{after:676},{target:"other.app"},{tool:"scroll_up"},{before:-1},{after:"5"},{after:0.5}]){
    const s=propose();
    assert.equal(requestScroll(s,s.steps[0].stepId,scrollApps,s)!(JSON.stringify({...receipt,...patch}),s),false);
    assert.equal(s.effects.length,0);
  }
});
test("one measured step per gesture through the session OSDK",async()=>{
  const s=propose(),id=s.steps[0].stepId;
  const complete=requestScroll(s,id,scrollApps,s)!;
  assert.equal(requestScroll(s,id,scrollApps,s),undefined);
  assert.equal(complete(JSON.stringify(receipt),s),true);
  assert.equal(complete(JSON.stringify(receipt),s),false);
  assert.equal(applyPlan(s,s,undefined,down.replace("下","上"),"UP AwaiReader",scrollApps,screens),"pending");
  assert.equal(requestScroll(s,s.steps[1].stepId,scrollApps,s)!(JSON.stringify({...receipt,tool:"scroll_up",before:675,after:0}),s),true);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s],{screen:true}).fetch);
  assert.deepEqual((await client(HomeScreenEffect).fetchPage()).data.map(r=>[r.stepId,r.after]),[[id,"675"],[s.steps[1].stepId,"0"]]);
  assert.equal((await client(HomeSessionCapability).fetchPage()).data.find(r=>r.operation==="screen")?.readiness,"request");
});

import {sources,contextQuestion} from "../src/context.ts";
import {HomeContextUse} from "../src/ontology.ts";
test("follow-up selection stays in the same live session, even after reopening a saved conversation",()=>{
  const s=create("a");
  s.turns.push({by:"assistant",text:"background"},{by:"me",text:"private-1"},{by:"assistant",text:"private-2"});
  const [recent,answer,first]=sources(s);
  assert.equal(recent.kind,"recent");
  assert.ok(!recent.text.includes("background"));
  assert.match(recent.text,/private-1.*\n\n.*private-2/);
  const single=contextQuestion(s,first,"確認")!;
  assert.ok(single.prompt.includes("private-1"));
  assert.ok(!single.prompt.includes("private-2"));
  assert.equal(contextQuestion(create("a"),first,"質問"),null);
  const copy=restore(snapshot(s),"b")!;
  assert.equal(contextQuestion(copy,answer,"質問"),null);
  assert.equal(copy.citations.length,0);
  assert.ok(contextQuestion(copy,sources(copy)[1],"質問")!.prompt.includes("private-2"));
  s.turns.push({by:"me",text:"latest"});
  assert.equal(contextQuestion(s,recent,"質問"),null);
});
test("changing tabs, changing the text, or exceeding the native limit blocks the attachment",()=>{
  const s=create("tabs");
  browse(s,apps);
  const a=sources(s)[0];
  assert.equal(a.kind,"browser");
  s.selected=undefined;
  assert.equal(contextQuestion(s,a,"質問"),null);
  s.selected=a.id;
  s.assets[0].body="🦉".repeat(1300);
  assert.equal(contextQuestion(s,a,"質問"),null);
  const excerpt=sources(s)[0];
  assert.equal(excerpt.excerpt,true);
  assert.equal(Array.from(excerpt.text).length,1200);
  assert.equal(contextQuestion(s,excerpt,"あ".repeat(1000)),null);
  assert.ok(contextQuestion(s,excerpt,"短い質問"));
  const file=deviceRequest(s,"open","",()=>{});
  file.resolve(file.id,"private-document");
  assert.equal(sources(s)[0].kind,"file");
  assert.ok(!snapshot(s).includes("private-document"));
});
test("a command-shaped citation result is text only, and context contents and request grants stay out of OSDK",async()=>{
  const s=create("context");
  s.turns.push({by:"me",text:"secret-message"});
  const {prompt,use}=contextQuestion(s,sources(s)[0],"質問")!;
  const r=deviceRequest(s,"context",prompt,()=>{});
  s.citations.push({...use,stepId:r.record.stepId});
  assert.ok(r.resolve(r.id,"OPEN Reader"));
  assert.equal(s.turns.at(-1)?.text,"OPEN Reader");
  assert.equal(s.steps.length,1);
  assert.equal(s.steps[0].target,"network.itonami.app");
  assert.equal(s.assets.length,0);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeContextUse).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.kind,r.sourceId,r.sessionId]),[["turn","0","context"]]);
  assert.ok(!JSON.stringify(project([s])).includes("secret-message"));
  assert.equal(restore(snapshot(s),"copy")!.citations.length,0);
});

import {compareAnswer} from "../src/context.ts";
test("an exact case conversion can be compared locally without hiding model errors",()=>{
  const s=create("case");s.turns.push({by:"assistant",text:"Ab_CD12"},{by:"me",text:"HomeSession"});
  const source=sources(s)[0];
  const q=contextQuestion(s,source,"すべて大文字にして")!;
  const use={...q.use,stepId:"case-s1"};
  assert.equal(use.comparison,"unverified");
  const result=compareAnswer(use,q.expected!,"HOMESSESSION");
  assert.equal(use.comparison,"different");
  assert.match(result,/HOMESESSION/);
  assert.match(result,/HOMESSESSION/);
  const lower=contextQuestion(s,source,"小文字に変換")!;
  assert.equal(compareAnswer(use,lower.expected!,"homesession"),"homesession");
  assert.equal(use.comparison,"equal");
  for(const text of ["先頭を大文字にして","小文字にしない","これは何","大文字にしてから小文字に変えて"])
    assert.equal(contextQuestion(s,source,text)!.expected,undefined);
  assert.ok(!JSON.stringify(q.use).includes("HomeSession"));
});

test("a compact view can explicitly reselect a tab after closing the preview without carrying its old selection",()=>{
  const s=create("compact");browse(s,apps);
  const open=sources(s)[0];s.selected=undefined;
  assert.equal(contextQuestion(s,open,"質問"),null);
  const dismissed=sources(s)[0];
  assert.equal(dismissed.id,open.id);
  assert.ok(contextQuestion(s,dismissed,"質問"));
  const other=create("other");
  assert.equal(sources(other).length,0);
  assert.equal(contextQuestion(other,dismissed,"質問"),null);
});

import {inspect,canRequest,routeRow,type Route} from "../src/inference.ts";
import {HomeInferenceRoute} from "../src/ontology.ts";
const installed:Route={itonami:"available",murakumo:"available",grant:"granted",store:"missing"};
function readRoute(value:unknown) {
  return inspect({supportsTurn:()=>true,inferenceRoute:()=>JSON.stringify(value),request:()=>assert.fail()});
}
test("incomplete packages and identity mismatches never enable inference",()=>{
  assert.equal(canRequest(readRoute(installed)),true);
  for(const state of ["missing","disabled","untrusted","unavailable","unknown","other",null]) {
    for(const key of ["itonami","murakumo","grant"])
      assert.equal(canRequest(readRoute({...installed,[key]:state})),false);
  }
  for(const grant of ["untrusted","unknown","denied","signature",true])
    assert.equal(canRequest(readRoute({...installed,grant})),false);
  assert.equal(canRequest(inspect({supportsTurn:()=>true,request:()=>assert.fail()})),false);
  assert.equal(canRequest(readRoute({...installed,untrusted:"x".repeat(512)})),false);
});
test("an Internet-capable inference peer suppresses readiness even with a grant and cached model",()=>{
  for(const [key,label] of [["itonami","営"],["murakumo","Murakumo"]]) {
    const route=readRoute({...installed,[key]:"networked",agentCode:"1004",modelCode:"9"});
    assert.equal(canRequest(route),false);
    const row=routeRow(create("restricted"),{...route,modelState:"loaded"});
    assert.equal(row.request,"offline");
    assert.equal(row.modelState,"unknown");
    assert.equal(row.agentCode,"1004");
    assert.equal(row.modelCode,"9");
    assert.ok(guidance(route).startsWith(label+"にインターネット権限"));
  }
  assert.ok(guidance({...installed,itonami:"networked",murakumo:"networked"}).startsWith("営とMurakumo"));
  assert.equal(canRequest(readRoute({...installed,store:"networked"})),true);
});
test("a package probe alone is not a model receipt, and replies cannot move to another session", async()=>{
  const a=create("A"),b=create("B");
  assert.equal(routeRow(a,installed).lastReply,"none");
  const req=deviceRequest(a,"turn","",()=>{});
  assert.equal(routeRow(a,installed).lastReply,"waiting");
  req.resolve(req.id,"private-answer");
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[a,b],{route:installed}).fetch);
  const rows=(await client(HomeInferenceRoute).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.sessionId,r.request,r.lastReply]),[["A","available","received"],["B","available","none"]]);
  assert.equal(JSON.stringify(rows).includes("private-answer"),false);
  const blocked={...installed,grant:"denied" as const};
  assert.equal(routeRow(a,blocked).request,"offline");
  assert.equal(project([a],{route:blocked}).HomeSessionCapability.find(r=>r.operation==="turn")?.readiness,"offline");
  const failed=deviceRequest(a,"plan","",()=>{});
  failed.resolve(failed.id,null);
  assert.equal(routeRow(a,installed).lastReply,"unavailable");
  assert.equal(routeRow(restore(snapshot(a),"copy")!,installed).lastReply,"none");
});

test("a Store page and its Markdown stay with the app in the requesting session", () => {
  const store = [{appId:"network.awai.store",label:"ストア"}];
  const s = create("catalog"), other = create("empty");
  const proposal = ask(s,"ストアを開いて",store,[])!;
  const commit = requestPages(s, proposal.stepId, store)!;
  const raw = JSON.stringify({uri:"ui://network.awai.store/pages", pages:[
    {title:"ストアのアプリ 1–6 / 12",body:"network.itonami.ki"},
    {title:"ストアのアプリ 7–12 / 12",body:"network.itonami.shinka"}
  ]});
  assert.ok(commit(raw,s));
  assert.equal(applyPlan(s,s,s.selected,"次へ","NEXT",store),"chat");
  assert.equal(applyPlan(s,s,s.selected,"保存","SAVE",store),"chat");
  assert.deepEqual(s.assets.map(a=>a.kind),["app","browser","file"]);
  assert.ok(s.assets[2].body?.includes("network.itonami.shinka"));
  assert.ok(!s.assets[2].body?.includes("network.itonami.ki"));
  assert.equal(other.assets.length,0);
  assert.equal(commit(raw,other),false);
});

import {requestLaunch} from "../src/session.ts";
import {HomeLaunchObservation} from "../src/ontology.ts";
const storeApps = [{label:"ストア",appId:"network.awai.store"}];
function launchCase(name:string, list=storeApps) {
  const s=create(name);
  const proposal=ask(s,list[0].label+"を開いて",list,[])!;
  return {s,proposal,start:()=>requestLaunch(s,s,proposal.stepId,list)!};
}
test("a single dispatch needs the bound Store acknowledgement before foreground is projected",async()=>{
  const {s,proposal,start}=launchCase("store");
  const other=create("unrelated");
  assert.equal(requestLaunch(s,other,proposal.stepId,storeApps),undefined);
  const l=start();
  assert.equal(start(),undefined);
  assert.equal(l.receipt(l.id,l.target,"foreground"),false);
  assert.equal(l.receipt(l.id,l.target,"awaiting"),false);
  assert.equal(proposal.state,"awaiting");
  assert.equal(project([s]).HomeLaunchObservation[0].foregroundEvidence,"none");
  assert.equal(l.receipt("another",l.target,"foreground"),false);
  assert.equal(l.receipt(l.id,"network.itonami.app","foreground"),false);
  assert.equal(l.receipt(l.id,l.target,"foreground"),true);
  assert.equal(l.receipt(l.id,l.target,"foreground"),false);
  assert.equal(l.expire(),false);
  const engine=new HomeEngine({},[other,s],{launcher:true});
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,engine.fetch);
  const rows=(await client(HomeLaunchObservation).fetchPage()).data;
  assert.deepEqual(rows.map(o=>[o.sessionId,o.packageId,o.state,o.foregroundEvidence]),
    [["store","network.awai.store","foreground","signed-target"]]);
  assert.ok(!JSON.stringify(rows).includes(l.id));
  assert.equal(other.turns.length,0);
});
test("blocked, failed, unavailable, dispatch and missing acknowledgement never assert foreground",()=>{
  for (const result of ["blocked","failed","unavailable","dispatched","awaiting","unknown"]) {
    const {start,s,proposal}=launchCase(result);
    const l=start();
    l.receipt(l.id,l.target,result);
    l.expire();
    assert.equal(proposal.state,["awaiting","unknown"].includes(result)?"unconfirmed":result);
    assert.equal(l.receipt(l.id,l.target,"foreground"),false);
    assert.equal(project([s]).HomeLaunchObservation[0].foregroundEvidence,"none");
  }
  const {start,proposal}=launchCase("other",[{label:"例",appId:"example.other"}]);
  const l=start();
  assert.equal(l.receipt(l.id,l.target,"awaiting"),false);
  assert.equal(l.receipt(l.id,l.target,"foreground"),false);
  assert.equal(l.receipt(l.id,l.target,"dispatched"),true);
  assert.equal(proposal.state,"dispatched");
});
test("expired, denied, page-only and suspended targets cannot invoke an Activity",()=>{
  for (const action of ["expired","denied","pages","paused"]) {
    const {s,proposal,start}=launchCase(action);
    if (action==="expired") proposal.expiresAt=1;
    if (action==="denied") answer(s,proposal.stepId,false,storeApps,()=>assert.fail());
    if (action==="pages") requestPages(s,proposal.stepId,storeApps);
    if (action==="paused") requestLaunch(s,s,proposal.stepId,[{...storeApps[0],paused:"true"}]);
    assert.equal(start(),undefined);
    assert.equal(proposal.state,action==="pages"?"read-requested":action==="paused"?"unavailable":action);
  }
});

import {blockedApp,readAfterBlock} from "../src/session.ts";
test("a blocked launch offers one separate in-session read and preserves the negative result",()=>{
  const {s,proposal,start}=launchCase("recover");
  const l=start();
  l.receipt(l.id,l.target,"blocked");
  assert.equal(blockedApp(s,storeApps)?.stepId,proposal.stepId);
  assert.equal(s.steps.length,1);
  const recover=(active=s)=>readAfterBlock(s,active,proposal.stepId,l.target,storeApps);
  assert.equal(recover(create("other")),undefined);
  assert.equal(readAfterBlock(s,s,proposal.stepId,l.target,[]),undefined);
  const app=s.selected;
  s.selected=undefined;
  assert.equal(recover(),undefined);
  s.selected=app;
  const result=recover()!;
  assert.equal(recover(),undefined);
  const snapshot=JSON.stringify({uri:"ui://network.awai.store/pages",pages:[{title:"確認",body:"sample"}]});
  assert.ok(result(snapshot,s));
  assert.equal(result(snapshot,s),false);
  assert.deepEqual(s.steps.map(r=>r.state),["blocked","done"]);
  assert.deepEqual(s.assets.map(r=>r.kind),["app","browser"]);
  assert.equal(project([s]).HomeLaunchObservation[0].state,"blocked");
});
test("repeated app requests reuse a tab but never a launch decision",()=>{
  const {s,proposal,start}=launchCase("retry");
  const l=start();
  l.receipt(l.id,l.target,"blocked");
  const next=ask(s,"ストアを開いて",storeApps,[])!;
  assert.notEqual(proposal.stepId,next.stepId);
  assert.equal(s.assets.length,1);
  assert.equal(blockedApp(s,storeApps),undefined);
  assert.equal(start(),undefined);
  assert.equal(next.state,"pending");
});
test("a cooperating approved calendar can acknowledge visibility once without sending agenda entries",()=>{
  const {start,s}=launchCase("calendar",apps);
  const l=start();
  assert.equal(l.receipt(l.id,l.target,"awaiting"),false);
  assert.equal(l.receipt(l.id,l.target,"foreground"),true);
  assert.equal(l.receipt(l.id,l.target,"foreground"),false);
  assert.deepEqual(project([s]).HomeLaunchObservation[0],{
    sessionId:"calendar",stepId:"calendar-s0",packageId:"network.itonami.yotei",state:"foreground",foregroundEvidence:"signed-target",
  });
});

import {contextBundle,preview} from "../src/context.ts";
function twoSources() {
  const s=create("comparison");
  browse(s,apps);
  s.assets[0].body="通知 15:30";
  const file=deviceRequest(s,"open","",()=>{});
  file.resolve(file.id,"旧版 13:00");
  s.turns.push({by:"me",text:"別の質問は含めない"});
  return {s,selection:sources(s).slice(0,2)};
}
test("two ordered excerpts belong to one step, with separate OSDK keys and no content in metadata",async()=>{
  const {s,selection}=twoSources();
  const pair=contextBundle(s,selection,"開始時刻は？")!;
  assert.deepEqual(JSON.parse(pair.prompt.split("\n")[1]),{資料A:"旧版 13:00",資料B:"通知 15:30",質問:"開始時刻は？"});
  assert.ok(!pair.prompt.includes("別の質問"));
  assert.deepEqual(pair.quotes,preview(selection));
  const r=deviceRequest(s,"context",pair.prompt,()=>{});
  s.citations.push(...pair.uses.map(use=>({...use,stepId:r.record.stepId})));
  assert.ok(r.resolve(r.id,"OPEN ストア"));
  assert.equal(s.turns.at(-1)?.text,"OPEN ストア");
  s.turns.at(-1)!.quotes=pair.quotes;
  assert.ok(!snapshot(s).includes("旧版 13:00"));
  assert.equal(s.steps.filter(r=>r.operation==="launch").length,0);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeContextUse).fetchPage()).data;
  assert.deepEqual(rows.map(row=>[row.slot,row.kind,row.stepId]),[["A","file",r.record.stepId],["B","browser",r.record.stepId]]);
  assert.equal(new Set(rows.map(row=>row.useId)).size,2);
  assert.ok(!JSON.stringify(rows).includes("13:00"));
  assert.equal(restore(snapshot(s),"again")!.turns.at(-1)?.quotes,undefined);
});
test("comparison fails closed for stale, duplicate, excessive and cross-session attachments",()=>{
  const {s,selection:[a,b]}=twoSources();
  for (const items of [[],[a,a],[a,b,a],[a,twoSources().selection[1]]])
    assert.equal(contextBundle(s,items,"比較"),null);
  assert.equal(contextBundle(s,[a,b]," "),null);
  assert.equal(contextBundle(s,[a,b],"🌏".repeat(1700)),null);
  s.selected=b.id;
  assert.equal(contextBundle(s,[a,b],"比較"),null);
  s.selected=a.id;
  s.assets[0].body="変更後";
  assert.equal(contextBundle(s,[a,b],"比較"),null);
});
test("long paired data matches the two visible excerpts and removing B requires the single-source preview",()=>{
  const {s}=twoSources();
  s.assets[0].body="字".repeat(900)+"末尾";
  s.assets[1].body="📗".repeat(950)+"終わり";
  const [a,b]=sources(s);
  const pair=contextBundle(s,[a,b],"違いは？")!;
  assert.ok(new TextEncoder().encode(pair.prompt).length<=6144);
  assert.deepEqual(pair.quotes.map(q=>[Array.from(q.text).length,q.excerpt]),[[800,true],[800,true]]);
  assert.ok(!pair.prompt.includes("末尾")&&!pair.prompt.includes("終わり"));
  assert.ok(contextBundle(s,[a],"質問")!.prompt.includes("終わり"));
  assert.equal(contextBundle(s,[a,b],"長い質問".repeat(120)),null);
});

import {HomeInferenceResult} from "../src/ontology.ts";
import {recovery} from "../src/inference.ts";
const localResult={outcome:"generated",model:"qwen3-0.6b-q8_0",engine:"llama.cpp",tokens:31};
test("only the returning native turn identifies its model, with no bodies, request IDs or saved claims",async()=>{
  const a=create("one"), b=create("two");
  const pending=deviceRequest(a,"context","sensitive-input",()=>{});
  assert.equal(pending.resolve("other","no",localResult),false);
  assert.equal(pending.resolve(pending.id,"sensitive-answer",{...localResult,debug:"secret"}),true);
  assert.equal(pending.resolve(pending.id,null,{outcome:"cancelled"}),false);
  assert.match(a.turns.at(-1)!.generatedBy!,/qwen3-0.6b-q8_0/);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[a,b],{route:installed}).fetch);
  const rows=(await client(HomeInferenceResult).fetchPage()).data;
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].sessionId,rows[0].stepId,rows[0].model,rows[0].engine,rows[0].outputTokens],
    ["one",pending.record.stepId,localResult.model,"llama.cpp","31"]);
  const projected=JSON.stringify(project([a,b],{}));
  for(const text of ["sensitive-input","sensitive-answer","secret",pending.id]) assert.ok(!projected.includes(text));
  assert.equal(snapshot(a).includes("qwen3"),false);
  assert.equal(routeRow(b).lastResult,"");
  const older=deviceRequest(a,"turn","",()=>{});
  older.resolve(older.id,JSON.stringify(localResult));
  assert.equal(routeRow(a).lastResult,"");
  assert.equal(a.turns.at(-1)!.generatedBy,undefined);
});
test("a failed request cannot dispatch a command, replay, or be mistaken for a generated reply",()=>{
  for(const [outcome,text] of Object.entries(recovery)){
    const s=create("A");let calls=0;
    const r=deviceRequest(s,"plan","",()=>calls++);
    r.resolve(r.id,null,{outcome,leak:"private"});
    assert.equal(r.record.state,"unavailable");
    assert.equal(s.turns[0].text,text);
    assert.equal(calls,1);
    assert.equal(r.resolve(r.id,"OPEN Example",localResult),false);
    assert.equal(routeRow(s).lastResult,text);
    assert.deepEqual(project([s],{}).HomeInferenceResult[0],{sessionId:"A",stepId:"A-s0",outcome,engine:"",model:"",outputTokens:""});
  }
  for(const extra of [{tokens:257},{tokens:0.5},{tokens:-1},{tokens:"3"},{engine:"remote"},{model:"bad key"},
    {model:"x".repeat(65)},{outcome:"cancelled"},{outcome:"__proto__"}]){
    const s=create("A"),r=deviceRequest(s,"plan","",()=>{});
    r.resolve(r.id,"OPEN Example",{...localResult,...extra});
    assert.equal(r.record.state,"unavailable");
    assert.equal(project([s],{}).HomeInferenceResult.length,0);
  }
});

import {updates} from "../src/inference.ts";
test("pilot-specific version guidance is advisory, sanitized, local and separate from readiness",async()=>{
  const pilot=readRoute({...installed,itonami:"unavailable",grant:"unknown",store:"available",
    homeCode:"24",agentCode:"1004",modelCode:"1000",storeCode:"18"});
  assert.deepEqual(updates(pilot).map(r=>[r.role,r.minimum]),[["home",25],["agent",1005],["model",1001],["store",19]]);
  assert.equal(canRequest(pilot),false);
  const complete=readRoute({...pilot,homeCode:"25",agentCode:"1005",modelCode:"1001",storeCode:"19"});
  assert.deepEqual(updates(complete),[]);
  assert.equal(canRequest(complete),false);
  const eligible=readRoute({...installed,modelCode:"1000"});
  assert.equal(canRequest(eligible),true);
  assert.deepEqual(updates(eligible).map(r=>r.role),["model"]);
  for (const agentCode of ["private","001","1e3",1004,"-1","2100000001","0",null,true])
    assert.equal(readRoute({...installed,agentCode}).agentCode,"");
  for (const itonami of ["missing","untrusted","disabled","unknown"])
    assert.equal(readRoute({...pilot,itonami}).agentCode,"");
  const a=create("A");
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[a],{route:pilot}).fetch);
  const row=(await client(HomeInferenceRoute).fetchPage()).data[0] as unknown as Route;
  assert.deepEqual(updates(row),updates(pilot));
  assert.equal(routeRow(a,pilot).lastReply,"none");
  assert.ok(!JSON.stringify(snapshot(a)).includes("agentCode"));
});

import {requestPageNote,leavePageNotes} from "../src/session.ts";
import {HomePageNote} from "../src/ontology.ts";

const memoRequest="予定の２ページ目をメモにして";
const readable=new Set([apps[0].appId]);
function prepareMemo(){
  const s=create("memo");
  beginPlan(s,memoRequest);
  assert.equal(applyPlan(s,s,s.selected,memoRequest,"NOTE 2 予定",apps,new Set(),readable),"review");
  const r=s.steps[0];
  assert.equal(s.assets.length,0);
  return {s,r,approve:()=>requestPageNote(s,s,r.stepId,r.target,apps)};
}
test("one explicitly reviewed provider read resolves the requested page and its own Markdown",async()=>{
  const {s,r,approve}=prepareMemo();
  assert.match(planPrompt(memoRequest),/NOTE/);
  assert.equal(answer(s,r.stepId,true,apps,()=>assert.fail()),false);
  assert.equal(requestLaunch(s,s,r.stepId,apps),undefined);
  assert.equal(requestPages(s,r.stepId,apps),undefined);
  const finish=approve()!;
  assert.equal(approve(),undefined);
  assert.equal(finish(pages,s,apps),true);
  assert.equal(finish(pages,s,apps),false);
  assert.deepEqual(s.assets.map(a=>a.kind),["app","browser","file"]);
  const [,browser,file]=s.assets;
  assert.equal(browser.document?.index,1);
  assert.equal(browser.body,"private-next");
  assert.equal(file.body,"# 次\n\nprivate-next");
  assert.equal(file.source,browser.source);
  assert.equal(s.selected,file.resourceId);
  assert.deepEqual(s.steps.map(r=>r.operation),["page-note","read-pages","browse","write"]);
  assert.equal(s.steps.every(r=>r.state==="done"),true);
  const data=project([s]);
  assert.equal(JSON.stringify(data).includes("private-"),false);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s,create("other")]).fetch);
  const rows=(await client(HomePageNote).fetchPage()).data;
  assert.deepEqual(rows.map(x=>[x.sessionId,x.state,x.page,x.packageId,x.browserId,x.fileId]),
    [[s.sessionId,"done",2,r.target,browser.resourceId,file.resourceId]]);
  const restored=restore(snapshot(s),"resume")!;
  assert.equal(restored.steps.length,0);
  assert.equal(restored.assets.at(-1)?.body,file.body);
  assert.equal(project([restored]).HomePageNote.length,0);
});

test("a model cannot change the app, page, requested action or turn a question into an external launch",()=>{
  for(const [input,answer] of [[memoRequest,"NOTE 1 予定"],[memoRequest,"NOTE 2 他"],
      [memoRequest,"OPEN 予定"],[memoRequest,"SAVE"],[memoRequest,"NOTE 2 予定\nSAVE"],
      ["予定の2ページ目はメモにしないで","NOTE 2 予定"],["予定を開いて","NOTE 2 予定"],
      ["予定の1ページと2ページをメモに","NOTE 2 予定"],["予定の13ページをメモに","NOTE 13 予定"]]){
    const s=create("denied");
    assert.equal(applyPlan(s,s,undefined,input,answer,apps,new Set(),readable),"ignored");
    assert.equal(s.steps.length,0);
  }
  const t=create("disabled");
  assert.equal(applyPlan(t,t,undefined,memoRequest,"NOTE 2 予定",apps),"ignored");
  assert.equal(applyPlan(t,t,undefined,memoRequest,"NOTE 2 予定",[...apps,...apps],new Set(),readable),"ignored");
  assert.equal(t.assets.length,0);
});
test("denial, expiry, switching away and back, stale tabs and malformed documents never create a file",()=>{
  for(const reason of ["denied","expired","away","tab","missing","empty","wrong","unsupported","late"]){
    const {s,r,approve}=prepareMemo();
    if(reason==="denied") assert.ok(answer(s,r.stepId,false,apps,()=>assert.fail()));
    if(reason==="expired") r.expiresAt=Date.now()-1;
    if(reason==="wrong") assert.equal(requestPageNote(s,s,r.stepId,"other.app",apps),undefined);
    const finish=approve();
    if(reason==="denied" || reason==="expired") assert.equal(finish,undefined);
    else {
      if(reason==="away") leavePageNotes(s);
      if(reason==="tab") browse(s,apps);
      const raw=reason==="missing"?JSON.stringify({uri:"ui://network.itonami.yotei/pages",pages:[{title:"one",body:"one"}]}):
        reason==="empty"?pages.replace("private-next"," "):reason==="wrong"?pages.replace("yotei","other"):pages;
      assert.equal(finish!(raw,reason==="late"?create("other"):s,reason==="unsupported"?[]:apps),false);
      assert.equal(finish!(pages,s,apps),false);
    }
    assert.ok(!s.assets.some(a=>a.kind==="file" || a.document));
    assert.ok(!s.steps.some(x=>x.state==="executing" || x.state==="pending"));
  }
});

import {readModelState,guidance} from "../src/inference.ts";
test("readiness is advisory, scoped to a valid route and separate from any model receipt",async()=>{
  const session=create("cold");
  for(const raw of [undefined,null,"busy","loading","download","qwen3",{state:"loaded"}])
    assert.equal(readModelState(raw),"unknown");
  assert.equal(readRoute({...installed,modelState:"loaded"}).modelState,undefined);
  for(const [state,expected] of [["loaded","読み込まれています"],["stored","ファイルがあります"],["missing","取り込むか"]] as const){
    const route={...installed,modelState:state};
    const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[session],{route}).fetch);
    const record=(await client(HomeInferenceRoute).fetchPage()).data[0];
    assert.deepEqual([record.modelState,record.lastReply,record.lastResult],[state,"none",""]);
    assert.ok(guidance(route).includes(expected));
    assert.equal(routeRow(session,{...route,grant:"denied"}).modelState,"unknown");
    assert.equal(routeRow(session,{...route,murakumo:"missing"}).modelState,"unknown");
    assert.equal(canRequest({...route,itonami:"untrusted"}),false);
  }
  assert.equal(session.steps.length,0);
  assert.equal(snapshot(session).includes("modelState"),false);
});

test("a literal placeholder or copied prompt example cannot choose an Android app",()=>{
  const input="AwaiReader の2ページ目をメモにして";
  const reader={label:"AwaiReader",appId:"network.awai.reader4534"};
  const prompt=planPrompt(input);
  assert.ok(prompt.endsWith(input));
  assert.doesNotMatch(prompt,/NOTE 半角数字 アプリ名|NOTE 2 AwaiReader/);
  for(const reply of ["NOTE 2 アプリ名","NOTE 7 BookShelf","NOTE 5 旅行案内","NOTE 3 AwaiReader","NOTE 2 AwaiReader"]){
    const s=create("note");
    beginPlan(s,input);
    const result=applyPlan(s,s,undefined,input,reply,[reader],new Set(),new Set([reader.appId]));
    const matched=reply==="NOTE 2 AwaiReader";
    assert.equal(result,matched?"review":"ignored");
    assert.equal(s.steps.length,matched?1:0);
    assert.equal(s.assets.length,0);
  }
});

test("offline commands must agree with the requested action before any local change",()=>{
  const s=create("directions");
  const r=ask(s,launch,apps,[])!;
  requestPages(s,r.stepId,apps)!(pages,s);
  const original=JSON.stringify(s.assets);
  const tab=s.selected,steps=s.steps.length;
  for(const [input,answer] of [
    ["次のページに進んで","PREV"],["前のページに戻って","NEXT"],
    ["前のページと次のページ","NEXT"],["操作履歴を表示して","SAVE"],
    ["メモを残さないで","SAVE"],["保存する方法を教えて","SAVE"],
    ["こんにちは","CLOSE"],["一覧を開かないで","BROWSE"],
    ["予定を起動しないで","OPEN 予定"],[down,"UP AwaiReader"],[down,"DOWN"],
    [down.replace("して","しないで"),"DOWN AwaiReader"],
  ]){
    assert.equal(applyPlan(s,s,tab,input,answer,[...apps,reader],screens),"ignored");
    assert.equal(s.selected,tab);
    assert.equal(s.steps.length,steps);
    assert.equal(JSON.stringify(s.assets),original);
  }
  assert.equal(webIntent(indexURL+" は開かないで","WEB"),undefined);
  assert.equal(webIntent("リンク1を開かないで","LINK 1",[{title:"test",url:indexURL}]),undefined);
  assert.doesNotMatch(planPrompt("おはよう"),/NEXT|DOWN|SAVE|HISTORY|WEB/);
  assert.doesNotMatch(planPrompt(down),/NEXT|SAVE|WEB|network\.awai/);
});

import {preparePlan} from "../src/manimani.ts";
test("one screen alias keeps app identity local and cannot be rebound by a model or package change",()=>{
  for(const label of ["ニュース","時刻表","あわい","AwaiReader","ストア"]){
    const app={...reader,label};
    const input=label+" の画面を下にスクロールして";
    const plan=preparePlan(input,[app],screens);
    assert.ok(!plan.prompt.includes(label) && !plan.prompt.includes(app.appId));
    assert.match(plan.prompt,/TargetApp の画面を下に/);
    const reply="DOWN TargetApp";
    for(const bad of ["UP TargetApp","DOWN News","DOWN","OPEN TargetApp","SAVE",reply+"\nSAVE"])
      assert.equal(plan.resolve(bad,[app]),"NONE");
    for(const stale of [[],[app,app],[{...app,appId:"network.other"}],[{...app,label:"News"}],[{...app,paused:"true"}]])
      assert.equal(plan.resolve(reply,stale),"NONE");
    for(const text of [input+" TargetApp",input+label])
      assert.equal(preparePlan(text,[app],screens).resolve(reply,[app]),"NONE");
    assert.equal(preparePlan(input,[app],new Set()).resolve(reply,[app]),"NONE");
    const s=create("alias");
    assert.equal(applyPlan(s,s,undefined,input,plan.resolve(reply,[app]),[app],screens),"pending");
    assert.equal(s.steps[0].target,app.appId);
    assert.equal(s.effects.length,0);
  }
});

test("the two measured Japanese command sets reduce to 12 distinct model prompts",()=>{
  const samples=["AwaiReader の2ページ目をメモにして","AwaiReader の画面を下にスクロールして","AwaiReader の画面を上にスクロールして","次のページに進んで","前のページに戻って","操作履歴を表示して","このページをメモにして","時刻表 の第3ページをノートに残して","ニュース の画面を下にスクロールして","ニュース の画面を上にスクロールして","次のページを表示して","前のページを表示して","操作の履歴を見せて","今のページを保存して"];
  const prompts=samples.map(text=>preparePlan(text,[reader,{...reader,label:"ニュース",appId:"network.awai.news"}],
    new Set([...screens,"network.awai.news"])).prompt);
  assert.equal(new Set(prompts).size,12);
  assert.equal(prompts[1],prompts[8]);
  assert.equal(prompts[2],prompts[9]);
});

import {openTurnResource,turnResource} from "../src/session.ts";
import {HomePageReference} from "../src/ontology.ts";
test("answer references keep their original document pages across navigation, rebinding and another save",async()=>{
  const {s,approve}=prepareMemo();
  assert.equal(approve()!(pages,s,apps),true);
  const second=s.turns.findIndex(t=>t.page===2);
  const file=second+1;
  assert.equal(openTurnResource(s,s,second),true);
  assert.equal(applyPlan(s,s,s.selected,"前のページに戻って","PREV",apps),"chat");
  const first=s.turns.length-1;
  assert.equal(s.turns[first].page,1);
  assert.equal(turnResource(s,second)?.title,"次 · 2ページ");
  const restored=restore(snapshot(s),"reopen")!;
  assert.equal(restored.steps.length,0);
  assert.equal(restored.assets.length,2);
  assert.equal(restored.assets[0].document?.index,0);
  assert.equal(openTurnResource(restored,s,second),false);
  assert.equal(restored.assets[0].document?.index,0);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[restored]).fetch);
  const rows=(await client(HomePageReference).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.sessionId,r.resourceId,r.page]),[["reopen","reopen-r0",2],["reopen","reopen-r0",1]]);
  assert.ok(!JSON.stringify(rows).includes("private-"));
  for (const i of [second,first,file,second]) assert.equal(openTurnResource(restored,restored,i),true);
  assert.equal(restored.assets[0].body,"private-next");
  assert.equal(restored.assets.length,2);
  assert.deepEqual(restored.steps.map(step=>step.operation),["browse","browse","browse"]);
  const again=restore(snapshot(restored),"again")!;
  assert.equal(turnResource(again,first)?.page,1);
  assert.equal(turnResource(again,second)?.resourceId,"again-r0");
  assert.equal(again.steps.length,0);
  assert.equal(openTurnResource(again,again,first),true);
  assert.equal(again.assets[0].document?.index,0);
});
test("legacy document references open the existing tab without guessing a page and invalid references fail closed",()=>{
  const s=create("tabs");
  const launchStep=ask(s,launch,apps,[])!;
  requestPages(s,launchStep.stepId,apps)!(pages,s);
  const original=s.turns.length-1;
  assert.equal(s.turns[original].page,1);
  pageBy(s,1);
  const raw=JSON.parse(snapshot(s));
  for (const change of [{page:0},{page:-1},{page:null},{page:"1"},{page:3},{page:1.5},{index:-1},{by:"me"}]){
    const broken=structuredClone(raw);
    Object.assign(broken.turns[original],change);
    assert.equal(restore(JSON.stringify(broken),"invalid"),null);
  }
  delete raw.turns[original].page;
  const legacy=restore(JSON.stringify(raw),"legacy")!;
  assert.equal(turnResource(legacy,original)?.title,"文書タブを開く");
  assert.equal(openTurnResource(legacy,legacy,original),true);
  assert.equal(legacy.assets[0].document?.index,1);
  assert.equal(project([legacy]).HomePageReference.length,0);
  legacy.assets[0].sessionId="foreign";
  assert.equal(openTurnResource(legacy,legacy,original),false);
});

import {HomeForegroundChange} from "../src/ontology.ts";
const meeting = {eventId:"test-meeting",title:"振り返り",at:new Date(2027,1,1,10).toISOString()};
const moved = {...meeting,at:new Date(2027,1,1,11).toISOString()};
test("a time-only change yields one local diff and a count-only SDK row without disturbing work",async()=>{
  const apps=[{appId:"test.unrelated",label:"Unrelated reader"}];
  const s=create("live"), other=create("other");
  const unchanged={...meeting,eventId:"other-event",title:"unrelated"};
  const selected=browse(s,apps);
  s.draft="下書き";
  observe(s,apps,[meeting,unchanged]);
  observe(other,apps,[meeting]);
  observe(s,apps,[unchanged,meeting]);
  assert.equal(s.changes.length,0);
  observe(s,apps,[moved,unchanged]);
  observe(s,apps,[moved,unchanged]);
  assert.equal(s.turns.length,2);
  assert.equal(s.selected,selected);
  assert.equal(s.draft,"下書き");
  const memo=s.assets[1];
  assert.equal(memo.resourceId,s.turns.at(-1)?.ref);
  assert.ok(memo.body.includes("2027/2/1 10:00 → 11:00"));
  assert.equal(memo.source,"awai://home/changes");
  assert.ok(!memo.body.includes("unrelated") && !memo.body.includes(apps[0].label));
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s,other]).fetch);
  const rows=(await client(HomeForegroundChange).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.sessionId,r.resourceId,r.agendaCount,r.appCount]),[["live",memo.resourceId,1,0]]);
  assert.doesNotMatch(JSON.stringify(project([s,other])),/振り返り|test-meeting|unrelated|2027-02-01/);
  ask(other,"何が変わった？",apps,[]);
  assert.equal(other.selected,undefined);
  ask(s,"何が変わった？",apps,[]);
  assert.equal(s.selected,memo.resourceId);
  assert.equal(s.assets.length,2);
  const saved=restore(snapshot(s),"reopened")!;
  assert.ok(!snapshot(s).includes("test-meeting"));
  assert.equal(saved.watching,false);
  assert.equal(saved.baseline,undefined);
  assert.equal(saved.changes.length,0);
  assert.equal(saved.assets[1].body,memo.body);
  saved.selected=undefined;
  ask(saved,"何が変わった？",[],[]);
  assert.equal(saved.selected,saved.assets[1].resourceId);
  assert.equal(restore(snapshot(s).replace('"kind":"file"','"kind":"browser"'),"bad"),null);
});
test("resuming foreground comparison after restore keeps the existing greeting and resets the baseline",()=>{
  const s=create("one");
  observe(s,apps,[]);
  const next=restore(snapshot(s),"restored")!;
  next.watching=true;
  observe(next,apps,[]);
  assert.equal(next.turns.length,1);
  observe(next,[],[]);
  assert.equal(next.changes.length,1);
});
test("pending launcher reports remove only same-direction duplicates in this conversation",()=>{
  const s=create("here"), other=create("there");
  const a={appId:"org.a",label:"Alpha"}, b={appId:"org.b",label:"Beta"};
  const c={appId:"org.c",label:"Gamma"};
  const pending={added:[b.appId],removed:[a.appId]};
  for (const item of [s,other]) observe(item,[a],[meeting]);
  observe(s,[b],[meeting],pending);
  observe(s,[b],[meeting]); // acknowledgment must not replay the change
  assert.equal(s.changes.length,0);
  observe(other,[b],[meeting]);
  assert.equal(other.changes[0].appCount,2);
  observe(s,[a],[meeting],pending);
  assert.equal(s.changes[0].appCount,2); // opposite direction
  observe(s,[b,c],[moved],pending);
  assert.equal(s.changes[1].appCount,1);
  assert.equal(s.changes[1].agendaCount,1);
  assert.match(s.assets[1].body,/Gamma/);
  assert.doesNotMatch(s.assets[1].body,/Alpha|Beta/);
  observe(s,[{...b,label:"Renamed"},c],[moved],pending);
  assert.match(s.assets[2].body,/Beta → Renamed/);
});
test("app availability and schedule changes combine without implied uninstalls, launches or repeat noise",()=>{
  const s=create("a");
  const old={appId:"org.old",label:"Old"}, next={appId:"org.next",label:"Next"};
  observe(s,[old,...apps],[meeting]);
  observe(s,[...apps,old],[meeting]);
  observe(s,[next,...apps],[meeting,moved]); // duplicate event IDs
  observe(s,[next,...apps],[{...meeting,at:"invalid"}]);
  assert.equal(s.steps.length,1);
  observe(s,[next,...apps,{...old,paused:"true"}],[moved]);
  assert.deepEqual(s.changes,[{resourceId:"a-r0",agendaCount:1,appCount:2}]);
  assert.match(s.assets[0].body,/利用可能になりました　Next/);
  assert.match(s.assets[0].body,/一覧から外れました　Old/);
  assert.doesNotMatch(s.assets[0].body,/削除|アンインストール/);
  assert.deepEqual(s.steps.map(r=>r.operation),["observe","observe","write"]);
  observe(s,[{...next,label:"New name"},...apps],[]);
  assert.match(s.assets[1].body,/Next → New name/);
  assert.match(s.assets[1].body,/予定一覧から外れました/);
  assert.equal(s.changes[1].appCount,1);
});
test("large foreground updates are bounded and disclose omissions",()=>{
  const s=create("a");
  observe(s,[],[]);
  observe(s,[],Array.from({length:25},(_,i)=>({...meeting,eventId:String(i),title:"会議\n# "+i})));
  assert.equal(s.changes[0].agendaCount,25);
  assert.match(s.assets[0].body,/ほか 5 件/);
  assert.doesNotMatch(s.assets[0].body,/\n# /);
});

import {startReview,finishReview,findReview,suggestionPrompt} from "../src/agenda.ts";
import {baseline as agendaBaseline} from "../src/changes.ts";
import {HomeAgendaReview} from "../src/ontology.ts";

const agendaAt=(eventId:string,h:number,m=0)=>({
  eventId,title:"非公開-"+eventId,at:new Date(2040,0,12,h,m).toISOString()
});
const shared=[agendaAt("review",11),agendaAt("standup",11),agendaAt("interview",11,30)];
const generated={outcome:"generated",model:"qwen3-0.6b-q8_0",engine:"llama.cpp",tokens:1} as const;
function reviewCase(){
  const s=create("current");
  observe(s,[],[agendaAt("review",10),...shared.slice(1)]);
  observe(s,[],shared);
  return s;
}

test("new simultaneous starts trigger one suggestion, no implicit prompt or edit, only masked slots leave the session",async()=>{
  const s=reviewCase(),r=s.review!;
  assert.match(s.turns.at(-1)!.text,/非公開-standup.*開始時刻が同じ/);
  assert.equal(r.count,2);
  assert.deepEqual(s.steps.map(x=>x.operation),["observe","observe","write"]);
  observe(s,[],[...shared].reverse());
  assert.equal(s.turns.length,2);
  assert.equal(s.review,r);
  const prompt=startReview(s,s,r,shared)!;
  assert.equal(prompt,suggestionPrompt([false,true,true]));
  assert.doesNotMatch(prompt,/非公開|review|standup|interview|2040|11:|12:/);
  assert.equal(startReview(s,s,r,shared),undefined);
  const turn=deviceRequest(s,"plan",prompt,()=>{});
  r.stepId=turn.record.stepId;
  assert.equal(turn.resolve("unrelated","B",generated),false);
  finishReview(s,s,r,shared,"wrong","B",generated);
  assert.equal(r.status,"requested");
  assert.equal(turn.resolve(turn.id,"B",generated),true);
  finishReview(s,s,r,shared,r.stepId,"B",turn.record.inference);
  finishReview(s,s,r,shared,r.stepId,"B",turn.record.inference);
  assert.equal(s.assets.length,2);
  assert.match(s.assets[1].body,/11:00.*\n.*12:00/);
  assert.match(s.assets[1].body,/終了時刻は未確認.*予定は変更していません/);
  assert.ok(!s.assets[1].body.includes("standup"));
  assert.equal(s.selected,undefined);
  assert.equal(s.review?.draftId,s.assets[1].resourceId);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeAgendaReview).fetchPage()).data;
  assert.deepEqual(rows.map(x=>[x.sessionId,x.status,x.count,x.sourceId,x.draftId,x.stepId]),
    [["current","drafted",2,s.assets[0].resourceId,s.assets[1].resourceId,r.stepId]]);
  assert.doesNotMatch(JSON.stringify(project([s])),/非公開|2040|11:00|12:00|interview|standup/);
  const restored=restore(snapshot(s),"other")!;
  assert.equal(restored.review,undefined);
  assert.equal(restored.assets[1].body,s.assets[1].body);
  assert.equal(restored.watching,false);
});
test("agenda candidate rejects busy, later, invented or actionable answers, stale receipts, switches and a changed agenda",()=>{
  for (const mode of ["occupied","later","command","receipt","empty","switched","paused","new-event","unknown"]) {
    const s=reviewCase(),r=s.review!;
    assert.equal(startReview(s,create("wrong"),r,shared),undefined);
    assert.ok(startReview(s,s,r,shared));
    r.stepId="one";
    if(mode==="paused")s.watching=false;
    finishReview(s,mode==="switched"?create("another"):s,r,
      mode==="unknown"?undefined:mode==="new-event"?[...shared,agendaAt("late",12)]:shared,
      "one",mode==="occupied"?"A":mode==="later"?"C":mode==="command"?"B\nOPEN Yotei":"B",
      mode==="receipt"?undefined:mode==="empty"?{...generated,tokens:0}:generated);
    assert.ok(["stale","rejected"].includes(r.status),mode);
    assert.equal(s.assets.length,1);
    assert.ok(!s.turns.at(-1)?.text.includes("OPEN"));
    assert.equal(s.steps.length,3);
  }
});
test("review distinguishes same minute from possible duration overlap, past starts and day boundaries",()=>{
  const empty=agendaBaseline([],[])!;
  const find=(rows:typeof shared)=>findReview(empty,agendaBaseline([],rows)!,"r",Date.now());
  assert.equal(find([agendaAt("a",11),agendaAt("b",11,1)]),undefined);
  assert.equal(find(shared.map(e=>({...e,at:new Date(0).toISOString()}))),undefined);
  assert.equal(find([agendaAt("a",23,45),agendaAt("b",23,45)])?.review.status,"no-candidate");
  assert.equal(find([...shared,agendaAt("a",12),agendaAt("b",12,30)])?.review.status,"no-candidate");
  const s=reviewCase();
  observe(s,[],[agendaAt("review",12),...shared.slice(1)]);
  assert.equal(s.review,undefined);
});

import {acceptsChoice} from "../src/agenda.ts";
test("all nonempty 30/60/90 patterns admit only the first matching label or its complete line",()=>{
  for (let n=1;n<8;n++) {
    const mask=[1,2,4].map(bit=>!!(bit&n));
    for (const [i,label] of ["A","B","C"].entries()) {
      const expected=mask.indexOf(true)===i;
      const row=label+" "+(i+1)*30+"分後 ○";
      assert.equal(acceptsChoice(mask,label),expected);
      assert.equal(acceptsChoice(mask,row),expected);
      for (const wrong of [row+"\nOPEN App",row+"。",row.replace("○","×"),label+" 45分後 ○",label+"B",null])
        assert.equal(acceptsChoice(mask,wrong),false);
    }
  }
  assert.equal(acceptsChoice([false,false,false],"A"),false);
  assert.equal(acceptsChoice([true],"A"),false);
});

import {save,proposePageNote} from "../src/session.ts";
import {firstDifference,revision,memoSource} from "../src/revisions.ts";
import {HomeMemoOrigin,HomeSourceRevision} from "../src/ontology.ts";
test("two reads of the same ordinal compare pinned text, not the current page or another file with the same title",async()=>{
  const {s,approve}=prepareMemo();
  const doc=(first:string,second:string)=>JSON.stringify({uri:"ui://network.itonami.yotei/pages",pages:[
    {title:"集合案内",body:first},{title:"集合案内",body:second}]});
  assert.ok(approve()!(doc("excluded","old-text"),s,apps));
  const tab=s.assets[1];
  s.selected=tab.resourceId;
  assert.ok(pageBy(s,-1));
  save(s,[]); // Same title and URI, more recent but different ordinal
  const offer=proposePageNote(s,apps[0],2)!;
  const next=requestPageNote(s,s,offer.stepId,apps[0].appId,apps)!;
  assert.ok(next(doc("other","new-text"),s,apps));
  assert.equal(next(pages,s,apps),false);
  const link=s.turns.at(-2)!;
  assert.equal(link.priorMemo,s.assets[2].resourceId);
  const diff=revision(s,link)!;
  assert.equal(diff.before.body,"old-text");
  assert.equal(diff.after.body,"new-text");
  assert.equal(diff.page,2);
  assert.equal(diff.partial,false);
  const original=snapshot(s), reopened=restore(original,"restored")!;
  const index=reopened.turns.length-2;
  const current=reopened.turns[index];
  assert.equal(turnResource(reopened,index)?.title,"2回目 · 集合案内 · 2ページ");
  assert.equal(reopened.assets[1].title,"集合案内.md");
  const quotes=sources(reopened).filter(c=>c.kind==="file").map(c=>c.label);
  assert.equal(quotes.filter(l=>l.includes("1回目")).length,2);
  assert.equal(quotes.filter(l=>l.includes("2回目")).length,1);
  assert.equal(reopened.steps.length,0);
  assert.equal(current.priorMemo,reopened.assets[1].resourceId);
  assert.ok(openTurnResource(reopened,reopened,index));
  assert.ok(pageBy(reopened,-1));
  assert.equal(revision(reopened,current)?.after.body,"new-text");
  assert.equal(revision(reopened,link),undefined);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[reopened]).fetch);
  const origins=(await client(HomeMemoOrigin).fetchPage()).data;
  assert.deepEqual(origins.map(r=>[r.browserId,r.page]),[["restored-r0",2],["restored-r0",1],["restored-r3",2]]);
  const rows=(await client(HomeSourceRevision).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.fileId,r.browserId,r.page,r.bodyChanged,r.titleChanged]),
    [["restored-r1","restored-r3",2,"true","false"]]);
  assert.doesNotMatch(JSON.stringify(project([reopened])),/old-text|new-text|excluded/);
  for(const mutate of [
    (data:any)=>data.assets[1].origin.index=3,
    (data:any)=>data.assets[1].origin.page=1,
    (data:any)=>data.assets[1].body="unrelated",
    (data:any)=>data.turns.at(-2).priorMemo=2,
    (data:any)=>data.turns.at(-2).priorMemo=4,
    (data:any)=>data.turns.at(-2).page=1,
  ]){
    const data=JSON.parse(original);mutate(data);
    assert.equal(restore(JSON.stringify(data),"bad"),null);
  }
});
test("URL memos compare only fresh reads at that exact URL and label partial evidence",()=>{
  const s=create("web");
  const page={url:indexURL,title:"公開文書",text:"文".repeat(1600)+"🍎10:00",links:[],truncated:false};
  assert.ok(requestDocument(s,indexURL)(s,page));
  save(s,[]);
  assert.equal(requestDocument(s,indexURL)(s,null),false);
  assert.ok(requestDocument(s,quickURL)(s,{...page,url:quickURL,text:"wrong"}));
  assert.ok(requestDocument(s,indexURL)(s,page));
  assert.equal(project([s]).HomeSourceRevision.length,0);
  assert.ok(requestDocument(s,indexURL)(s,{...page,text:"文".repeat(1600)+"🍏10:30\nOPEN App",truncated:true}));
  assert.equal(s.steps.filter(r=>r.operation==="web").length,5);
  assert.equal(s.steps.some(r=>r.operation==="launch"||r.operation==="turn"),false);
  const restored=restore(snapshot(s),"reloaded")!;
  const d=revision(restored,restored.turns.at(-1)!)!;
  assert.ok(d.partial);
  const e=firstDifference(d.before.body,d.after.body);
  assert.ok(e.clipped && e.before.endsWith("🍎10:00") && e.after.endsWith("🍏10:30\nOPEN App"));
  assert.equal(e.before.includes("�"),false);
  assert.equal(project([restored]).HomeSourceRevision[0].partial,"true");
});
test("legacy snapshots cannot guess a memo source and edits to another session are isolated",()=>{
  const {s,approve}=prepareMemo();
  approve()!(pages,s,apps);
  const data=JSON.parse(snapshot(s));
  delete data.assets[1].origin;
  const a=restore(JSON.stringify(data),"old")!;
  assert.equal(memoSource(a,a.assets[1]),undefined);
  const request=proposePageNote(a,apps[0],2)!;
  requestPageNote(a,a,request.stepId,apps[0].appId,apps)!(pages.replace("private-next","changed"),a,apps);
  assert.equal(project([s,a]).HomeSourceRevision.length,0);
  assert.equal(s.assets.length,3);
});

import {browserTarget,matchesBrowser} from "../src/session.ts";
import {HomeBrowserTarget} from "../src/ontology.ts";
test("return to the composer keeps the exact local page without sending a quote or a second read",async()=>{
  const {s,approve}=prepareMemo();
  assert.ok(approve()!(pages,s,apps));
  assert.equal(browserTarget(s),undefined); // the file is open
  s.selected=s.assets[1].resourceId;
  const target=browserTarget(s);
  assert.deepEqual(target,{sessionId:s.sessionId,browserId:s.selected,page:2});
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  assert.deepEqual((await client(HomeBrowserTarget).fetchPage()).data.map(a=>[a.sessionId,a.browserId,a.page]),
    [[s.sessionId,s.assets[1].resourceId,2]]);
  const history=s.steps.length;
  const prompt="前のページに戻って";
  assert.doesNotMatch(planPrompt(prompt),/private-|network.itonami/);
  assert.ok(matchesBrowser(s,target));
  assert.equal(applyPlan(s,s,s.selected,prompt,"PREV",apps),"chat");
  assert.equal(matchesBrowser(s,target),false);
  assert.equal(browserTarget(s)?.page,1);
  assert.equal(applyPlan(s,s,s.selected,"次のページに進んで","NEXT",apps),"chat");
  assert.equal(applyPlan(s,s,s.selected,"今のページを保存して","SAVE",apps),"chat");
  assert.deepEqual(s.steps.slice(history).map(r=>r.operation),["browse","browse","write"]);
  assert.equal(s.assets.at(-1)?.body,s.assets[2].body);
  assert.equal(s.assets.length,4);
  assert.deepEqual(s.citations,[]);
  assert.deepEqual(project([s]).HomeBrowserTarget,[]);
  assert.equal(matchesBrowser(s,target),false);
  s.selected=s.assets[1].resourceId;
  const other=restore(snapshot(s),"other")!;
  assert.equal(matchesBrowser(other,target),false);
  s.assets[1].body="inconsistent";
  assert.equal(browserTarget(s),undefined);
});
test("follow-up cannot drift to another tab of the same website or another session",()=>{
  const s=create("w");
  const page={url:indexURL,title:"公開文書",text:"private-contents",links:[{title:"次",url:quickURL}],truncated:false};
  assert.ok(requestDocument(s,indexURL)(s,page));
  const first=browserTarget(s);
  assert.ok(first && matchesBrowser(s,first));
  assert.equal(first.page,undefined);
  assert.ok(requestDocument(s,indexURL)(s,page));
  assert.equal(matchesBrowser(s,first),false);
  assert.equal(matchesBrowser(create("x"),browserTarget(s)),false);
  assert.doesNotMatch(JSON.stringify(project([s]).HomeBrowserTarget),/private-|https|公開文書/);
  s.selected=undefined;
  assert.equal(browserTarget(s),undefined);
});

import {readFileSync} from "node:fs";
import {reviewFile,reviewSamples,reviewSource,quoteSample} from "../design/turn-review.mts";
test("native confirmation uses the current planner, quote and scheduling templates",()=>{
  assert.equal(readFileSync(reviewFile,"utf8"),reviewSource());
  assert.equal(reviewSamples.length,8);
  for (const n of [1,2,3] as const) {
    const payload=JSON.parse(quoteSample(n,"どこですか？").split("\n")[1]);
    assert.deepEqual(Object.keys(payload),n===1?["引用","質問"]:n===2?["資料A","資料B","質問"]:["資料A","資料B","資料C","質問"]);
    assert.equal(payload.質問,"どこですか？");
  }
  const prompt=planPrompt("資料の2ページ目をメモにして");
  assert.ok(prompt.lastIndexOf("資料の2ページ目")>prompt.indexOf("例"));
});

test("NEXT from a memo follows its verified origin, even after tab changes and restore",()=>{
  const {s,approve}=prepareMemo();
  const doc=JSON.parse(pages);
  doc.pages.push({title:"最後",body:"private-last"});
  assert.ok(approve()!(JSON.stringify(doc),s,apps));
  const file=s.assets[2],browser=s.assets[1];
  assert.equal(s.selected,file.resourceId);
  const before=file.body, count=s.steps.length;
  assert.equal(applyPlan(s,s,s.selected,"次のページに進んで","NEXT",apps),"chat");
  assert.equal(s.selected,browser.resourceId);
  assert.equal(browser.document?.index,2);
  assert.equal(file.body,before);
  assert.deepEqual(s.steps.slice(count).map(r=>r.operation),["browse"]);
  const other=restore(snapshot(s),"different")!;
  other.selected=other.assets.find(a=>a.kind==="file")!.resourceId;
  assert.ok(pageBy(other,-1));
  assert.equal(browserTarget(other)?.page,1);
  assert.equal(browser.document?.index,2);
  assert.equal(other.assets.length,2); // restored snapshots omit app capabilities
  assert.deepEqual(other.citations,[]);
});
test("memo navigation refuses missing or inconsistent origins and leaves selection unchanged",()=>{
  const {s,approve}=prepareMemo();
  assert.ok(approve()!(pages,s,apps));
  const file=s.assets[2],browser=s.assets[1],count=s.steps.length;
  assert.equal(pageBy(s,1),false);
  const original=file.body;
  file.body+=" changed";
  assert.equal(pageBy(s,-1),false);
  file.body=original;
  browser.sessionId="unrelated";
  assert.equal(pageBy(s,-1),false);
  browser.sessionId=s.sessionId;
  delete file.origin;
  assert.equal(pageBy(s,-1),false);
  assert.equal(s.selected,file.resourceId);
  assert.equal(s.steps.length,count);
});

import {discover,toolCatalog} from "../src/app-tools.ts";
import {proposeTool,requestDirectRead} from "../src/session.ts";
import {HomeToolProposal} from "../src/ontology.ts";

test("app RPC and OSDK list the same signature-gated operations without implied screen access",async()=>{
  const reader={appId:"a.reader",label:"資料"}, plain={appId:"a.plain",label:"資料"};
  const list=[reader,plain,{appId:"a.off",label:"停止",paused:"true"},{appId:"network.awai.home",label:"Home"}];
  const calls:string[]=[];
  const appSupport=discover(list,{
    supports(id){calls.push(id);if (id===plain.appId) throw Error("refused");return true;},
    supportsScreen(id){return id===reader.appId;}
  });
  assert.deepEqual(calls,["a.reader","a.plain"]);
  const session=create("one");
  const listing=launcherRpc(session,list,{jsonrpc:"2.0",id:1,method:"tools/list"},appSupport);
  assert.ok("result" in listing && listing.result.tools);
  const expected=["open.a.reader","read_pages.a.reader","scroll_down.a.reader","scroll_up.a.reader","open.a.plain"];
  assert.deepEqual(listing.result.tools.map(t=>t.name),expected);
  const snapshot={apps:list.map(a=>({id:a.appId,label:a.label,paused:"paused" in a}))};
  const osdk=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,
    new HomeEngine(snapshot,[session],{appSupport}).fetch);
  const result=(await osdk(HomeAppTool).fetchPage()).data;
  assert.deepEqual(result.map(r=>r.name),expected);
  assert.deepEqual(result.map(r=>r.effect),["open","read","write","write","open"]);
  const read=listing.result.tools[1];
  const resource=launcherRpc(session,list,{jsonrpc:"2.0",id:2,method:"resources/read",
    params:{uri:read._meta.ui.resourceUri}},appSupport);
  assert.ok("result" in resource && resource.result.contents);
  assert.match(resource.result.contents[0].text,/起動せず/);
  assert.equal(toolCatalog([reader,reader],appSupport).length,0);
  assert.equal(toolCatalog([reader],{pages:appSupport.pages,screen:new Set()}).length,2);
  assert.equal(session.steps.length,0);
});
test("local app tool calls reject undeclared operations, malformed arguments and stale support",()=>{
  const s=create("a"),app=apps[0],support=discover(apps,{supports:()=>true});
  const call=(name:string,args:unknown)=>launcherRpc(s,apps,{jsonrpc:"2.0",id:42,method:"tools/call",
    params:{name:name+"."+app.appId,arguments:args}},support);
  for(const args of [null,false,0,[],1,"",{url:"private"}]) assert.ok("error" in call("read_pages",args));
  for(const name of ["scroll_up","send","read","write","delete"]) assert.ok("error" in call(name,{}));
  assert.ok("result" in call("read_pages",{}));
  assert.equal(proposeTool(s,create("other"),apps,support,app,"read_pages"),false);
  assert.equal(proposeTool(s,s,apps,discover(apps),app,"read_pages"),false);
  assert.equal(proposeTool(s,s,apps,support,app,"scroll_up"),false);
  assert.equal(proposeTool(s,s,apps,support,app,"open" as never),false);
  assert.equal(s.steps.length,0);
});
test("direct tools cannot authorize launches, duplicate reads or cross-session replies",async()=>{
  const s=create("direct"),other=create("b"), app=apps[0], target=app.appId;
  const support=discover(apps,{supports:()=>true,supportsScreen:()=>true});
  const start=()=>{
    assert.equal(proposeTool(s,s,apps,support,app,"read_pages"),true);
    assert.equal(proposeTool(s,s,apps,support,app,"scroll_down"),false);
    return s.steps.at(-1)!.stepId;
  };
  const approve=(id:string)=>requestDirectRead(s,s,id,target,apps,support.pages);
  const first=start();
  assert.equal(answer(s,first,true,apps,()=>assert.fail()),false);
  assert.equal(requestLaunch(s,s,first,apps),undefined);
  assert.equal(requestDirectRead(s,other,first,target,apps,support.pages),undefined);
  assert.equal(requestDirectRead(s,s,first,"wrong",apps,support.pages),undefined);
  assert.ok(answer(s,first,false,apps,()=>assert.fail()));
  assert.equal(approve(first),undefined);
  assert.equal(requestDirectRead(s,s,start(),target,apps,new Set()),undefined);
  const data=JSON.stringify({uri:"ui://"+target+"/pages",pages:[{title:"one",body:"local only"}]});
  assert.equal(approve(start())!(data,other,apps),false);
  assert.equal(approve(start())!(data,s,[]),false);
  assert.equal(s.assets.length,0);
  const id=start(),finish=approve(id)!;
  assert.equal(approve(id),undefined);
  assert.ok(finish(data,s,apps));
  assert.equal(finish(data,s,apps),false);
  assert.equal(s.assets.length,1);
  assert.equal(s.assets[0].kind,"browser");
  assert.ok(proposeTool(s,s,apps,support,app,"scroll_up"));
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,
    new HomeEngine({},[s,other]).fetch);
  const rows=(await client(HomeToolProposal).fetchPage()).data;
  assert.ok(rows.every(r=>r.sessionId==="direct"));
  assert.equal(rows.at(-1)?.toolId,"scroll_up."+target);
  assert.equal(rows.at(-2)?.toolId,"read_pages."+target);
  assert.equal(rows.at(-2)?.state,"read-requested");
  assert.doesNotMatch(JSON.stringify(rows),/local only|toolLabel/);
});

import {askTools} from "../src/session.ts";
test("tool questions answer from the current chat and exact reads cannot launch or guess a duplicate label",()=>{
  const s=create("a"),a={appId:"a.reader",label:"資料"},b={appId:"b.reader",label:"資料"},c={appId:"a.find",label:"検索"};
  const list=[a,b,c],support=discover(list,{supports:id=>id===a.appId});
  const submit=(text:string)=>askTools(s,s,text,list,support);
  assert.ok(!askTools(s,create("b"),"資料のページを読んで",list,support));
  assert.ok(!submit("資料のページを読んで、連絡して"));
  assert.ok(!submit("資料のページを読まないで"));
  assert.ok(submit("会話で読めるアプリは？"));
  assert.match(s.turns.at(-1)!.text,/1件.*資料/);
  assert.equal(s.assets.at(-1)?.source,"awai://apps/a.reader");
  assert.ok(submit("スクロールできるアプリは？"));
  assert.match(s.turns.at(-1)!.text,/対応したアプリはありません/);
  assert.ok(submit("資料 のページを読んで"));
  assert.match(s.turns.at(-1)!.text,/同じ名前/);
  assert.ok(submit("検索 のページを読んで"));
  assert.match(s.turns.at(-1)!.text,/起動していません/);
  assert.equal(s.steps.length,1);
  assert.ok(submit("a.reader のページを読んで"));
  assert.equal(s.steps.at(-1)?.operation,"page-request");
  assert.ok(!s.steps.some(r=>r.operation==="launch" || r.operation==="read-pages"));
});

import {prepareReadPlan} from "../src/manimani.ts";
const oneReadable=new Set([reader.appId]);
import {appTarget,selectedApp} from "../src/session.ts";
import {HomeAppTarget} from "../src/ontology.ts";
test("a selected app tab anchors a masked READ follow-up, independently of launch and read decisions",async()=>{
  for(const allow of [false,true]){
    const s=create("tab-"+allow),other=create("other"),sent:string[]=[];
    const duplicateName={...reader,appId:"network.awai.other"};
    const apps=[reader,duplicateName],text="このアプリの資料を読んで";
    const launch=proposeLaunch(s,reader,apps);
    assert.ok(launch);
    assert.equal(prepareReadPlan(s,text,apps,oneReadable),undefined);
    answer(s,launch.stepId,allow,apps,id=>sent.push(id));
    const tabId=s.selected;
    const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s,other]).fetch);
    const tabRows=(await client(HomeAppTarget).fetchPage()).data;
    assert.equal(tabRows.length,1);
    const [tab]=tabRows;
    assert.deepEqual([tab.resourceId,tab.appId,tab.sessionId,tab.launchStepId,tab.state],
      [tabId,reader.appId,s.sessionId,launch.stepId,allow?"dispatched":"denied"]);
    assert.equal(project([s]).HomeLaunchObservation[0].foregroundEvidence,"none");
    const p=prepareReadPlan(s,text,apps,oneReadable)!;
    assert.match(p.prompt,/対象アプリ/);
    assert.doesNotMatch(p.prompt,/network\.awai|AwaiReader|tab-/);
    beginPlan(s,text);
    const q=deviceRequest(s,"plan",text,()=>{});
    assert.ok(q.resolve(q.id,"READ",classification));
    assert.ok(p.finish(s,true,q.record.stepId,"READ",apps,oneReadable));
    const request=s.steps.at(-1)!;
    assert.deepEqual([request.operation,request.state,request.target,request.readStepId],
      ["page-request","pending",reader.appId,undefined]);
    assert.equal(requestDirectRead(s,other,request.stepId,reader.appId,apps,oneReadable),undefined);
    assert.equal(requestDirectRead(s,s,launch.stepId,reader.appId,apps,oneReadable),undefined);
    const read=requestDirectRead(s,s,request.stepId,reader.appId,apps,oneReadable)!;
    assert.ok(read(JSON.stringify({uri:"ui://"+reader.appId+"/pages",pages:[{title:"Doc",body:"private"}]}),s,apps));
    assert.deepEqual(sent,allow?[reader.appId]:[]);
    assert.equal(appTarget(s),undefined);
    assert.deepEqual(project([s]).HomeAppTarget,[]);
    s.selected=tabId;
    assert.equal(selectedApp(s,apps)?.appId,reader.appId);
  }
});

test("a delayed READ cannot use the next launch of the same app in the same tab",()=>{
  const s=create("tab"),input="このアプリの資料を読んで";
  const first=proposeLaunch(s,reader,scrollApps);
  assert.ok(first);
  answer(s,first.stepId,false,scrollApps,()=>assert.fail());
  const selected=s.selected,plan=prepareReadPlan(s,input,scrollApps,oneReadable)!;
  beginPlan(s,input);
  const q=deviceRequest(s,"plan",input,()=>{});
  assert.ok(q.resolve(q.id,"READ",classification));
  const next=proposeLaunch(s,reader,scrollApps);
  assert.ok(next);
  answer(s,next.stepId,false,scrollApps,()=>assert.fail());
  assert.equal(s.selected,selected);
  assert.notEqual(first.stepId,next.stepId);
  assert.equal(appTarget(s)?.launchStepId,next.stepId);
  assert.equal(plan.finish(s,true,q.record.stepId,"READ",scrollApps,oneReadable),false);
  assert.match(s.turns.at(-1)!.text,/状態が変わった/);
  assert.equal(project([s]).HomeToolProposal.length,0);
  assert.ok(prepareReadPlan(s,input,scrollApps,oneReadable));
});

test("app tab selection cannot be reconstructed, retargeted or carried into another conversation",()=>{
  const s=create("tab"),input="このアプリのページを読んで";
  const launch=proposeLaunch(s,reader,scrollApps);
  assert.ok(launch);
  answer(s,launch.stepId,false,scrollApps,()=>assert.fail());
  const plan=prepareReadPlan(s,input,scrollApps,oneReadable)!;
  for(const changed of [[],[reader,reader],[{...reader,label:"changed"}],[{...reader,appId:"other.app"}],[{...reader,paused:"true"}]]){
    assert.equal(prepareReadPlan(s,input,changed,oneReadable),undefined);
  }
  assert.equal(prepareReadPlan(s,input,scrollApps,new Set()),undefined);
  const copy=structuredClone(s);
  assert.equal(appTarget(copy),undefined);
  assert.equal(prepareReadPlan(copy,input,scrollApps,oneReadable),undefined);
  const other=create("other");
  other.assets=s.assets;other.selected=s.selected;other.steps=s.steps;
  assert.equal(appTarget(other),undefined);
  beginPlan(s,input);
  const q=deviceRequest(s,"plan",input,()=>{});
  assert.ok(q.resolve(q.id,"READ",classification));
  assert.equal(appTarget(restore(snapshot(s),"restored")!),undefined);
  s.assets.at(-1)!.body="other.app";
  assert.equal(appTarget(s),undefined);
  assert.equal(plan.finish(s,true,q.record.stepId,"READ",scrollApps,oneReadable),false);
  assert.equal(project([s]).HomeToolProposal.length,0);
});
const classification={outcome:"generated",engine:"llama.cpp",model:"qwen3-0.6b",tokens:2};
function readProposal(input="このアプリの資料を読んで",reply="READ",metadata:unknown=classification){
  const s=create("private-session");
  browse(s,[reader],reader.appId);
  const plan=prepareReadPlan(s,input,[reader],oneReadable)!;
  beginPlan(s,input);
  const request=deviceRequest(s,"plan",input,()=>{});
  const stepId=request.record.stepId;
  request.resolve(request.id,reply,metadata);
  return {s,plan,stepId,finish:()=>plan.finish(s,true,stepId,reply,[reader],oneReadable)};
}
test("Manimani uses an alias and links one generated proposal to a separate verified page read",async()=>{
  for(const text of ["このアプリの資料を読んで","AwaiReader のページを読んで","network.awai.readerのページを読み込んでください"]){
    const {s,plan,stepId,finish}=readProposal(text);
    assert.doesNotMatch(plan.prompt,/private-session|AwaiReader|network\.awai/);
    assert.match(plan.prompt,/対象アプリ/);
    assert.ok(finish());
    assert.ok(!finish());
    assert.equal(s.turns.filter(t=>t.by==="me").length,1);
    assert.equal(s.turns[0].text,text);
    assert.match(s.turns.at(-1)!.generatedBy!,/qwen3-0.6b/);
    assert.deepEqual(s.steps.map(r=>r.operation),["browse","plan","page-request"]);
    const proposal=s.steps.at(-1)!;
    assert.equal(proposal.inferenceStepId,stepId);
    assert.equal(proposal.readStepId,undefined);
    assert.equal(proposal.resultBrowserId,undefined);
    assert.equal(requestLaunch(s,s,proposal.stepId,[reader]),undefined);
    const result=requestDirectRead(s,s,proposal.stepId,reader.appId,[reader],oneReadable)!;
    assert.equal(proposal.readStepId,s.steps.at(-1)!.stepId);
    assert.equal(proposal.resultBrowserId,undefined);
    assert.ok(result(JSON.stringify({uri:"ui://"+reader.appId+"/pages",pages:[{title:"doc",body:"private excerpt"}]}),s,[reader]));
    assert.equal(proposal.resultBrowserId,s.selected);
    const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
    const row=(await api(HomeToolProposal).fetchPage()).data[0];
    assert.equal(row.inferenceStepId,(await api(HomeInferenceResult).fetchPage()).data[0].stepId);
    assert.equal(row.browserId,s.selected);
    assert.equal(row.readStepId,s.steps.at(-1)!.stepId);
    assert.doesNotMatch(JSON.stringify(row),/private excerpt|AwaiReader|対象アプリ/);
  }
});
test("a wrong operation, missing generation receipt, changed provider or stale selection never yields an app request",()=>{
  for(const reply of ["OPEN","NONE","READ\nOPEN","READ other","SAVE","read"]){
    const {s,finish}=readProposal(undefined,reply);
    assert.ok(!finish());
    assert.equal(project([s]).HomeToolProposal.length,0);
  }
  for(const metadata of [null,{}, {...classification,tokens:0},{...classification,engine:"invalid"}])
    assert.ok(!readProposal(undefined,"READ",metadata).finish());
  for(const kind of ["switch","reselect","stale","capability","ambiguous","renamed","identity","removed"]){
    const {s,plan,stepId,finish}=readProposal();
    const now=kind==="renamed"?[{...reader,label:"new"}]:kind==="identity"?[{...reader,appId:"a.other"}]:
      kind==="ambiguous"?[reader,reader]:kind==="removed"?[]:[reader];
    assert.ok(!plan.finish(kind==="switch"?create("other"):s,kind!=="reselect",kind==="stale"?"fake":stepId,"READ",
      now,kind==="capability"?new Set():oneReadable));
    assert.ok(!finish());
    assert.equal(project([s]).HomeToolProposal.length,0);
  }
  const s=create("a");
  assert.ok(!prepareReadPlan(s,"このアプリの資料を読んで",[reader],oneReadable));
  assert.ok(!prepareReadPlan(s,"AwaiReaderの資料を読んで",[reader,{...reader,appId:"b.reader"}],oneReadable));
  for(const text of ["AwaiReaderの資料を読まないで","AwaiReaderの資料を読んで送って","AwaiReaderの資料を読んで？"])
    assert.ok(!prepareReadPlan(s,text,[reader],oneReadable));
});
test("decline and invalid provider response leave a proposal without a result tab",()=>{
  for(const cancel of [true,false]){
    const {s,finish}=readProposal();
    assert.ok(finish());
    const id=s.steps.at(-1)!.stepId;
    if(cancel) assert.ok(answer(s,id,false,[reader],()=>assert.fail()));
    else assert.equal(requestDirectRead(s,s,id,reader.appId,[reader],oneReadable)!("{}",s,[reader]),false);
    assert.equal(requestDirectRead(s,s,id,reader.appId,[reader],oneReadable),undefined);
    const row=project([s]).HomeToolProposal[0];
    assert.ok(!("browserId" in row));
    assert.equal("readStepId" in row,!cancel);
    assert.equal(s.assets.length,1);
  }
});

test("screen acknowledgement is scoped to a launch, signed catalog entry and matching response kind",async()=>{
  const apps=[{appId:"example.screen",label:"Reader"}], screens=new Set(["example.screen"]);
  const {s,proposal}=launchCase("visible",apps);
  const l=requestLaunch(s,s,proposal.stepId,apps,screens)!;
  const send=(state:string)=>l.receipt(l.id,l.target,state);
  assert.equal(send("screen-foreground"),false);
  assert.equal(send("awaiting"),false);
  assert.equal(proposal.state,"launching");
  assert.equal(send("screen-awaiting"),false);
  assert.equal(proposal.state,"awaiting");
  assert.equal(send("foreground"),false);
  assert.equal(l.receipt("old",l.target,"screen-foreground"),false);
  assert.equal(l.receipt(l.id,"other.pkg","screen-foreground"),false);
  assert.equal(project([s]).HomeLaunchObservation[0].foregroundEvidence,"none");
  const other=create("second");
  assert.ok(send("screen-foreground"));
  assert.equal(send("screen-foreground"),false);
  assert.equal(other.turns.length,0);
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[other,s]).fetch);
  const rows=(await api(HomeLaunchObservation).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.sessionId,r.packageId,r.state,r.foregroundEvidence]),
    [["visible","example.screen","foreground","signed-screen"]]);
  assert.equal(project([structuredClone(s)]).HomeLaunchObservation[0].foregroundEvidence,"none");
  assert.ok(!JSON.stringify(rows).includes(l.id));
});

test("missing screen provider, pinned app, stale and late results never accept a screen acknowledgement",t=>{
  t.mock.timers.enable({apis:["Date"],now:1000});
  for(const kind of ["missing","pinned","timeout","dispatched"]){
    const apps=kind==="pinned"?storeApps:[{appId:"example.screen",label:"Reader"}];
    const {s,proposal}=launchCase(kind,apps);
    const l=requestLaunch(s,s,proposal.stepId,apps,new Set(kind==="missing"?[]:[apps[0].appId]))!;
    l.receipt(l.id,l.target,kind==="dispatched"?"dispatched":"screen-awaiting");
    if(kind==="timeout") t.mock.timers.tick(15001);
    l.receipt(l.id,l.target,"screen-foreground");
    assert.equal(proposal.state,kind==="timeout"?"unconfirmed":kind==="dispatched"?"dispatched":"launching");
    assert.equal(project([s]).HomeLaunchObservation[0].foregroundEvidence,"none");
  }
});

import {startSequence} from "../src/session.ts";
import {HomeScreenSequence,HomeScreenMovement} from "../src/ontology.ts";

function sequenceProposal(input="AwaiReader の画面を下に3回スクロールして",available=screens,metadata:unknown=classification) {
  const s=create("sequence");
  beginPlan(s,input);
  const plan=preparePlan(input,scrollApps,screens);
  const request=deviceRequest(s,"plan",input,()=>{});
  const reply="DOWN TargetApp";
  request.resolve(request.id,reply,metadata);
  const route=applyPlan(s,s,undefined,input,plan.resolve(reply,scrollApps),scrollApps,screens,
    new Set(),available,request.record.stepId);
  const record=s.steps.at(-1)!;
  return {s,record,route,start:()=>startSequence(s,record.stepId,s,scrollApps,screens)};
}
function movement(index:number,patch:Record<string,unknown>={}) {
  return JSON.stringify({target:reader.appId,tool:"scroll_sequence",index,direction:"down",
    before:(index-1)*30,after:index*30,height:40,...patch});
}
test("a requested distance produces one proposal with separately verified local movements",async()=>{
  const {s,record,route,start}=sequenceProposal();
  assert.equal(route,"pending");
  assert.equal(record.sequence?.confirmed,0);
  assert.equal(requestScroll(s,record.stepId,scrollApps,s),undefined);
  assert.equal(startSequence(s,record.stepId,create("other"),scrollApps,screens),undefined);
  const action=start()!;
  assert.equal(project([s]).HomeSession[0].state,"executing");
  assert.equal(start(),undefined);
  assert.ok(action.accept(0,null,s,scrollApps,screens));
  for(let i=1;i<=3;i++){
    if(i>1) assert.ok(action.continueAt(i-1,s,scrollApps,screens));
    assert.ok(action.accept(i,movement(i),s,scrollApps,screens));
    assert.equal(record.sequence?.confirmed,i);
    assert.equal(record.state,i===3?"done":"executing");
  }
  assert.ok(!action.accept(4,movement(4),s,scrollApps,screens));
  assert.equal(start(),undefined);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeScreenSequence).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.inferenceStepId,r.state,r.confirmed,r.lastPx]),[[s.steps[0].stepId,"done",3,90]]);
});
test("invalid, unsupported or unauthenticated sequences never degrade to a single move",()=>{
  for(const input of ["下に6回スクロールして","下に-2回スクロールして","下に3回スクロールしないで","下に2回スクロールしてから上に戻る"])
    assert.equal(sequenceProposal("AwaiReader を"+input).route,"ignored");
  assert.equal(sequenceProposal("AwaiReader を下に１回スクロールして").record.operation,"scroll_down");
  const denied=sequenceProposal();
  assert.ok(answer(denied.s,denied.record.stepId,false,scrollApps,()=>assert.fail()));
  assert.equal(denied.start(),undefined);
  assert.equal(sequenceProposal(undefined,new Set()).route,"ignored");
  assert.equal(sequenceProposal(undefined,screens,null).route,"ignored");
  const {start,record}=sequenceProposal();
  record.expiresAt=1;
  assert.equal(start(),undefined);
  assert.equal(record.state,"expired");
});
test("post-pause continuation must consume the latest position once and recheck the live request",()=>{
  for(const change of ["skipped","stale","replay","session","tab","stop","target","count","direction","provider"]){
    const {s,record,start}=sequenceProposal();
    const run=start()!;
    assert.ok(run.accept(0,null,s,scrollApps,screens));
    assert.ok(run.accept(1,movement(1),s,scrollApps,screens));
    if(change==="tab") s.selected="elsewhere";
    if(change==="stop") run.stop();
    if(change==="target") record.target="another.app";
    if(change==="direction") record.sequence!.direction="up";
    if(change==="count") record.sequence!.requested=5;
    if(change==="replay") assert.ok(run.continueAt(1,s,scrollApps,screens));
    if(change!=="skipped")
      assert.equal(run.continueAt(change==="stale"?2:1,change==="session"?create("other"):s,
        scrollApps,change==="provider"?new Set():screens),false,change);
    assert.equal(run.accept(2,movement(2),s,scrollApps,screens),false,change);
    assert.equal(run.continueAt(1,s,scrollApps,screens),false,change);
    assert.equal(record.state,change==="stop"?"stopped":"failed",change);
    assert.equal(project([s]).HomeScreenMovement.length,1);
  }
});

test("stop, provider or session changes, gaps and invalid effects prevent subsequent moves",()=>{
  for(const reason of ["stop","session","provider","rename","repeat","gap","direction","jump","stuck","resize","target","tool"]){
    const {s,record,start}=sequenceProposal();
    const action=start()!;
    assert.ok(action.accept(0,null,s,scrollApps,screens));
    assert.ok(action.accept(1,movement(1),s,scrollApps,screens));
    assert.ok(action.continueAt(1,s,scrollApps,screens));
    if(reason==="stop")action.stop();
    const patch=reason==="gap"?{before:31}:reason==="direction"?{direction:"up"}:
      reason==="jump"?{after:61}:reason==="stuck"?{after:30}:reason==="resize"?{height:42}:
      reason==="target"?{target:"network.awai.other"}:reason==="tool"?{tool:"scroll_down"}:{};
    assert.equal(action.accept(reason==="repeat"?1:2,movement(2,patch),reason==="session"?create("other"):s,
      reason==="rename"?[{...reader,label:"Changed"}]:scrollApps,reason==="provider"?new Set():screens),false,reason);
    assert.equal(record.state,reason==="stop"?"stopped":"failed",reason);
    assert.equal(record.sequence?.confirmed,1);
    assert.ok(!action.accept(2,movement(2),s,scrollApps,screens));
    assert.equal(start(),undefined);
  }
});

import {assessDestination,destinationComparison,type DestinationTrial} from "../design/experience-destination.mts";

function destination(input="AwaiReader の一覧を最後まで移動して",reply="END TargetApp",available=screens,metadata:unknown=classification){
  const s=create("edge-test");
  beginPlan(s,input);
  const plan=preparePlan(input,scrollApps,screens);
  const request=deviceRequest(s,"plan",input,()=>{});
  request.resolve(request.id,reply,metadata);
  const route=applyPlan(s,s,undefined,input,plan.resolve(reply,scrollApps),scrollApps,screens,
    new Set(),screens,request.record.stepId,available);
  const record=s.steps.at(-1)!;
  return {s,route,record,plan,start:()=>startSequence(s,record.stepId,s,scrollApps,available)};
}
function edgeReceipt(index:number,atEdge:boolean,patch:Record<string,unknown>={}){
  return movement(index,{tool:"scroll_to_edge",edge:"end",atEdge,...patch});
}
test("losing the Home stop control preserves only verified motion and invalidates further permits",()=>{
  for(const edge of [false,true]) for(const moved of [false,true]){
    const {s,start}=edge?destination():sequenceProposal();
    const run=start()!;
    assert.equal(run.canDispatch(create("other"),scrollApps,screens),false);
    assert.ok(run.canDispatch(s,scrollApps,screens));
    if(moved){
      assert.ok(run.accept(0,null,s,scrollApps,screens));
      assert.equal(run.canDispatch(s,scrollApps,screens),false);
      assert.ok(run.accept(1,edge?edgeReceipt(1,false):movement(1),s,scrollApps,screens));
    }
    run.stop("control-unavailable");
    assert.equal(run.canDispatch(s,scrollApps,screens),false);
    assert.equal(run.continueAt(1,s,scrollApps,screens),false);
    assert.equal(run.accept(2,edgeReceipt(2,true),s,scrollApps,screens,true),false);
    assert.equal(start(),undefined);
    const {HomeScreenSequence:[row],HomeScreenMovement:proof}=project([s]);
    assert.equal(row.state,"stopped");
    assert.equal(row.stopReason,"control-unavailable");
    assert.equal(row.edgeVerified,false);
    assert.equal(row.confirmed,Number(moved));
    assert.equal(proof.length,Number(moved));
    assert.match(s.turns.at(-1)!.text,/停止ボタン/);
  }
});
test("an app must advertise the destination tool independently and its RPC accepts only the named edge",()=>{
  const support=discover(scrollApps,{supports:()=>false,supportsScreen:()=>true,supportsEdge:()=>true});
  const name="scroll_to_edge."+reader.appId;
  const call=(args:unknown,port:typeof support=support)=>launcherRpc(create("edge"),scrollApps,
    {jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}},port);
  assert.ok("result" in call({edge:"end"}));
  for(const args of [{edge:"end",count:1},{direction:"down"},null,{},[],{edge:"x"}]) assert.ok("error" in call(args));
  assert.ok("error" in call({edge:"end"},{pages:new Set(),screen:screens,sequence:screens}));
  assert.ok("error" in call({edge:"end"},{...support,screen:new Set()}));
});
test("a model may agree on the destination but cannot substitute a gesture, another app, or a different edge",()=>{
  const {plan}=destination();
  assert.match(plan.prompt,/依頼：TargetApp の一覧を最後まで移動して/);
  assert.doesNotMatch(plan.prompt,/AwaiReader|network.awai/);
  for (const reply of ["DOWN TargetApp","START TargetApp","END AwaiReader","END TargetApp\nOPEN Store","NONE"])
    assert.equal(destination(undefined,reply).route,"ignored");
  for(const input of ["AwaiReader の最後まで移動しないで","AwaiReader の一覧を末尾まで移動してから開いて",
    "AwaiReader を一番下までスクロールしないで","AwaiReader を下に3回スクロールして末尾へ","最後まで移動して"])
    assert.notEqual(destination(input).route,"pending");
  assert.equal(plan.resolve("END TargetApp",[{...reader,appId:"network.awai.other"}]),"NONE");
  assert.equal(destination(undefined,undefined,new Set()).route,"ignored");
  assert.equal(destination(undefined,undefined,screens,null).route,"ignored");
});
test("reach either edge without a gesture quota, decline, stop and detect no-op through Home OSDK",async()=>{
  // Synthetic viewport and model response. Only Home logic runs here.
  const trials:DestinationTrial[]=[];
  for (const scenario of ["travel","already","travel","stop","deny"] as const) {
    const reverse=scenario==="travel" && trials.length>0;
    const edge=reverse?"start":"end";
    const {s,record,route,start}=reverse ? destination("AwaiReader を先頭までスクロールして","START TargetApp") : destination();
    assert.equal(route,"pending");
    assert.equal(record.operation,"scroll_to_edge");
    assert.equal(record.sequence?.requested,undefined);
    const before=reverse || scenario==="already"?193:0;
    let observed=before,inputs=0;
    const actionConfirmations=s.steps.filter(r=>r.state==="pending").length;
    if (scenario==="deny") assert.ok(answer(s,record.stepId,false,scrollApps,()=>assert.fail()));
    else {
      const run=start()!;
      assert.equal(run.count,undefined);
      assert.ok(run.accept(0,null,s,scrollApps,screens));
      for (let i=1;i<=8;i++) {
        if(i>1) assert.ok(run.continueAt(i-1,s,scrollApps,screens));
        const was=observed;
        observed=reverse?Math.max(0,observed-30):Math.min(193,observed+30);
        if(was!==observed) inputs++;
        const arrived=observed===(reverse?0:193);
        assert.ok(run.accept(i,edgeReceipt(i,arrived,{edge,before:was,after:observed,
          direction:reverse?"up":"down"}),s,scrollApps,screens,arrived));
        if (arrived) break;
        assert.equal(record.state,"executing");
        if (scenario==="stop") {
          run.stop();
          assert.ok(!run.accept(i+1,edgeReceipt(i+1,false),s,scrollApps,screens));
          break;
        }
      }
    }
    assert.equal(start(),undefined);
    const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
    const row=(await client(HomeScreenSequence).fetchPage()).data[0];
    assert.equal(row.destination,edge);
    assert.equal(row.requested??null,null);
    assert.equal(row.inferenceStepId,s.steps[0].stepId);
    trials.push({edge,scenario,userTurns:s.turns.filter(t=>t.by==="me").length,actionConfirmations,modelConfirmations:null,userSpecifiedCount:false,
      inputs,inputsAfterStop:0,confirmed:row.confirmed,state:row.state,edgeVerified:row.edgeVerified,
      before,observed,reported:row.lastPx??null,canContinue:observed!==(reverse?0:193),
      sameSession:row.sessionId===s.sessionId,sameApp:row.target===reader.appId});
  }
  assert.equal(trials[0].confirmed,7);
  assert.equal(trials[1].confirmed,0);
  assert.deepEqual(assessDestination(trials),{outcome:"pass",goals:3,actionConfirmations:5,totalConfirmations:null,inputsAfterStop:0});
  for(const patch of [{actionConfirmations:2},{inputsAfterStop:1},{canContinue:true},{userSpecifiedCount:true},{observed:1}]){
    assert.equal(assessDestination([{...trials[0],...patch},...trials.slice(1)]).outcome,"fail");
  }
  assert.equal(assessDestination(trials.slice(1)).outcome,"fail");
  assert.equal(destinationComparison.product,"unknown");
  assert.deepEqual(destinationComparison.evidence.map(r=>r.product),["Codex","Orca"]);
});
test("end-of-list cannot be inferred from a stall or incomplete final callback",()=>{
  for (const kind of ["unverified","early","gap","wrong-edge","wrong-tool","stall","provider","timeout","session","bad-index"]){
    const {s,start,record}=destination();
    const run=start()!;
    assert.ok(run.accept(0,null,s,scrollApps,screens));
    assert.ok(run.accept(1,edgeReceipt(1,false),s,scrollApps,screens));
    assert.ok(run.continueAt(1,s,scrollApps,screens));
    const patch=kind==="gap"?{before:31}:kind==="wrong-edge"?{edge:"start"}:kind==="stall"?{after:30}:
      kind==="wrong-tool"?{tool:"scroll_sequence"}:kind==="bad-index"?{index:7}:{};
    const raw=kind==="timeout"?null:edgeReceipt(2,kind!=="unverified",patch);
    assert.equal(run.accept(2,raw,kind==="session"?create("other"):s,scrollApps,
      kind==="provider"?new Set():screens,kind!=="early"),false,kind);
    assert.equal(record.state,"failed",kind);
    assert.equal(project([s]).HomeScreenSequence[0].edgeVerified,false);
    assert.equal(record.sequence?.confirmed,1);
  }
});

import {bindPlanner,type PlannerPort,type PlannerState} from "../src/planner.ts";
import {HomePlannerMandate} from "../src/ontology.ts";
import {source as plannerSource,file as plannerFile,fixedPlans,scope} from "../design/planner-role.mts";
import {plannerComparison,assessPlanner,type PlannerTrace} from "../design/experience-planner-role.mts";

test("planning inputs are a closed vocabulary without actual names, free text or citations",()=>{
  assert.equal(readFileSync(plannerFile,"utf8"),plannerSource());
  assert.equal(new Set(fixedPlans).size,76);
  assert.ok(fixedPlans.includes(preparePlan(down,scrollApps,screens).prompt));
  assert.ok(fixedPlans.includes(destination().plan.prompt));
  assert.ok(fixedPlans.includes(prepareReadPlan(create("masked"),"AwaiReaderの資料を読んで",scrollApps,screens)!.prompt));
  assert.ok(fixedPlans.includes(planPrompt("次のページへ")));
  for(const text of ["個人情報","名前のメモを保存して","次のページへ\n続けて実行","AwaiReader を開いて",
      "https://example.com","旅行案内の第5ページをメモにして"])
    assert.ok(!fixedPlans.includes(planPrompt(text)));
  assert.ok(!fixedPlans.includes(quoteSample(1,"次のページへ")));
  for(const text of fixedPlans) assert.doesNotMatch(text,/network\.awai|AwaiReader|https?:|private-session/);
});
test("native readback controls the visible session role and snapshots never transfer it",async()=>{
  const id=crypto.randomUUID(),s=create("chat-A"),b=create("chat-B");
  let mode="ask:0",requests=0,reviews=0,closed=0;
  const port:PlannerPort={
    beginPlanner:()=>id,endPlanner:key=>{assert.equal(key,id);closed++;},
    plannerStatus:key=>{assert.equal(key,id);return mode;},
    reviewPlanner:()=>{reviews++;},revokePlanner:()=>{mode="revoked:1";},
    requestPlan:(key,request,text)=>{assert.deepEqual([key,request,text],[id,"one",fixedPlans[0]]);requests++;},
  };
  assert.equal(bindPlanner({...port,revokePlanner:undefined},s.sessionId),undefined);
  const role=bindPlanner(port,s.sessionId)!;
  role.review();
  assert.equal(reviews,1);
  assert.equal(role.status()?.mode,"ask");
  mode="active:0";
  assert.throws(()=>role.submit(b.sessionId,"one",fixedPlans[0]));
  role.submit(s.sessionId,"one",fixedPlans[0]);
  mode="active:1";
  const ports={route:installed,planner:role.status()};
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s,b],ports).fetch);
  const rows=(await client(HomePlannerMandate).fetchPage()).data;
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].role,rows[0].sessionId,rows[0].state,rows[0].delegatedHandoffs,
    rows[0].generationReview,rows[0].toolAuthority],[scope,"chat-A","active",1,"each-operation",false]);
  assert.deepEqual([rows[0].fixedHandoffReview,rows[0].otherHandoffReview],["delegated","each-operation"]);
  assert.ok(!JSON.stringify(rows).includes(id));
  assert.deepEqual(project([b,s],ports).HomePlannerMandate,[]);
  assert.deepEqual(project([s],{...ports,route:{...installed,itonami:"networked"}}).HomePlannerMandate,[]);
  assert.deepEqual(project([restore(snapshot(s),"restored")!]).HomePlannerMandate,[]);
  assert.ok(!snapshot(s).includes(scope));
  role.revoke();
  assert.equal(role.status()?.mode,"revoked");
  role.close();role.close();
  assert.equal(closed,1);
  assert.throws(()=>role.submit(s.sessionId,"one",fixedPlans[0]));
  assert.equal(requests,1);
  mode="active:0:untrusted";
  const broken=bindPlanner(port,s.sessionId)!;
  assert.equal(broken.status(),undefined);
  assert.throws(()=>broken.submit(s.sessionId,"one",fixedPlans[0]));
});
test("role setup replies come from the current native binding only, never from the active flag",async()=>{
  const id="11111111-1111-1111-1111-111111111111",s=create("setup");
  let status="active:2:1:1";
  const port:PlannerPort={beginPlanner:()=>id,endPlanner:()=>{},requestPlan:()=>{},reviewPlanner:()=>{},
    revokePlanner:()=>{},plannerStatus:()=>"active:2",plannerStatusWithReviews:key=>{assert.equal(key,id);return status;}};
  const binding=bindPlanner(port,s.sessionId)!;
  const ports={route:installed,planner:binding.status()};
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s],ports).fetch);
  const [row]=(await api(HomePlannerMandate).fetchPage()).data;
  assert.deepEqual([row.setupApproved,row.setupDeclined,row.delegatedHandoffs],[1,1,2]);
  assert.doesNotMatch(JSON.stringify(row),/11111111-/);
  status="revoked:2:1:1";
  assert.deepEqual(binding.status()?.setup,{approved:1,declined:1});
  binding.close();
  assert.equal(binding.status(),undefined);
  const legacy=bindPlanner({...port,plannerStatusWithReviews:undefined},s.sessionId)!;
  assert.equal(legacy.status()?.setup,undefined);
  const [unknown]=project([s],{route:installed,planner:legacy.status()}).HomePlannerMandate;
  assert.equal(unknown.setupApproved,undefined);
  assert.equal(unknown.setupDeclined,undefined);
  assert.doesNotMatch(snapshot(s),/setupApproved|setupDeclined/);
  for(status of ["active:1:0:0","ask:1:0:0","active:1:1:-1","active:0:2147483648:0","active:0","revoked:0:0:0:0"]){
    const malformed=bindPlanner(port,s.sessionId)!;
    assert.equal(malformed.status(),undefined);
    assert.throws(()=>malformed.submit(s.sessionId,"one",fixedPlans[0]));
  }
});
test("role comparison counts each screen separately and rejects accidental authority or missing evidence",()=>{
  const kinds:PlannerTrace["kind"][]=["default","declined","active","active","free-text","quote","revoked","switched","restored","peer-changed"];
  const fixture=kinds.map((kind,i)=>{
    const delegated=Number(kind==="active");
    const generations=Number(kind!=="declined" && kind!=="peer-changed");
    return {kind,source:"synthetic-"+i,roleApprovals:Number(i===2),homeReviews:Number(!delegated && kind!=="peer-changed"),
      modelReviews:generations,generations,delegated,effects:0};
  });
  assert.equal(assessPlanner(fixture).outcome,"pass");
  assert.equal(assessPlanner(fixture.slice(1)).outcome,"incomplete");
  for(const [i,patch] of [[2,{modelReviews:0}],[2,{homeReviews:1}],[4,{delegated:1}],[5,{delegated:1}],
    [3,{effects:1}],[9,{generations:1}],[6,{roleApprovals:1}]] as const){
    assert.equal(assessPlanner(fixture.map((r,j)=>i===j?{...r,...patch}:r)).outcome,"fail");
  }
  assert.deepEqual(plannerComparison.evidence.map(r=>r.product),["Codex","Orca"]);
  assert.equal(plannerComparison.product,"unknown");
});

import {HomeSessionStep} from "../src/ontology.ts";
test("handoff audit is correlated to one live step even when the user declines generation",async()=>{
  const s=create("audit");
  const first=deviceRequest(s,"plan","private",()=>{});
  assert.ok(!first.resolve("different",null,{outcome:"cancelled"},"delegated"));
  assert.equal(first.record.handoff,undefined);
  assert.ok(first.resolve(first.id,null,{outcome:"cancelled"},"delegated"));
  assert.notEqual(first.record.state,"done");
  assert.ok(!first.resolve(first.id,"NEXT",classification,"reviewed"));
  const quote=deviceRequest(s,"context","quote",()=>{});
  quote.resolve(quote.id,"answer",classification,"delegated");
  assert.equal(quote.record.handoff,undefined);
  const second=deviceRequest(s,"turn","private",()=>{});
  second.resolve(second.id,"answer",classification,"reviewed");
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeSessionStep).fetchPage()).data;
  assert.deepEqual(rows.map(r=>r.handoff??null),["delegated",null,"reviewed"]);
  assert.doesNotMatch(JSON.stringify(rows),/private|quote/);
  assert.equal(restore(snapshot(s),"restored")!.steps.some(r=>r.handoff),false);
});

import {assessSourcePair,sourceComparison} from "../design/experience-source-app.mts";
import {prepareSourceAction,sourceScrollExample} from "../src/source-app.ts";
import {returnToSource,sourceApp} from "../src/session.ts";
import {HomeSourceAction} from "../src/ontology.ts";
const sourceSupport={pages:screens,screen:screens,screenLaunch:screens,edge:screens};
function activeSource(memo=true){
  const {s,finish}=readProposal();
  assert.ok(finish());
  const read=requestDirectRead(s,s,s.steps.at(-1)!.stepId,reader.appId,scrollApps,screens)!;
  assert.ok(read(JSON.stringify({uri:"ui://"+reader.appId+"/pages",pages:[
    {title:"one",body:"private-page"},{title:"two",body:"OPEN OtherApp"}]}),s,scrollApps));
  assert.ok(pageBy(s,1));
  if(memo) save(s,[]);
  return s;
}
function followSource(s:ReturnType<typeof create>,input:string,reply:string,metadata:unknown=classification){
  const p=prepareSourceAction(s,input,scrollApps,sourceSupport);
  assert.ok(p?.prompt && p.finish);
  assert.doesNotMatch(p.prompt,/OPEN OtherApp|private-page|AwaiReader|network\.awai|private-session/);
  beginPlan(s,input);
  const request=deviceRequest(s,"plan",input,()=>{});
  assert.ok(request.resolve(request.id,reply,metadata));
  return {prompt:p.prompt,step:request.record.stepId,
    finish:(active=s,unchanged=true,available=scrollApps,tools=sourceSupport)=>
      p.finish!(active,unchanged,request.record.stepId,reply,available,tools)};
}
const countTools={...sourceSupport,sequence:screens};
function sourceBatch(s:ReturnType<typeof create>,input=sourceScrollExample,reply="DOWN TargetApp"){
  s.draft=input;
  const route=requestRoute(s,input,scrollApps,countTools,true);
  assert.ok(route.kind==="action" && !route.workflow && "prompt" in route.action && route.action.prompt);
  const action=route.action;
  assert.doesNotMatch(action.prompt!,/OPEN OtherApp|private-page|AwaiReader|network\.awai/);
  assert.ok(!fixedPlans.includes(action.prompt!));
  const ports={route:installed,planner:{sessionId:s.sessionId,mode:"active" as const,sent:1}};
  assert.match(draftReview(s,input,scrollApps,countTools,ports,true)!.text,/委任の対象外/);
  beginPlan(s,input);
  const q=deviceRequest(s,"plan",input,()=>{});
  assert.ok(q.resolve(q.id,reply,{...classification,generationReview:"approved"},"reviewed"));
  return {prompt:action.prompt,planId:q.record.stepId,finish:(tools:typeof countTools=countTools)=>
    action.finish!(s,true,q.record.stepId,reply,scrollApps,tools)};
}

test("one reviewed source batch binds a live memo, one model plan and three measured moves in OSDK",async()=>{
  const s=activeSource(),ref=sourceApp(s,scrollApps)!.ref;
  const before=observedReviews(s);
  const plan=sourceBatch(s);
  assert.match(plan.prompt!,/依頼：TargetAppを下に3回スクロールして/);
  assert.ok(plan.finish());
  assert.equal(plan.finish(),false);
  const r=s.steps.at(-1)!;
  assert.equal(r.state,"pending");
  assert.equal(observedReviews(s).actionApproved,before.actionApproved);
  observeChoice(s,s,r,"approved","scroll");
  const run=startSequence(s,r.stepId,s,scrollApps,screens)!;
  assert.ok(run.accept(0,null,s,scrollApps,screens));
  for(let i=1;i<=3;i++) {
    if(i>1) assert.ok(run.continueAt(i-1,s,scrollApps,screens));
    assert.ok(run.accept(i,movement(i),s,scrollApps,screens,i===3));
  }
  assert.equal(run.accept(4,movement(4),s,scrollApps,screens),false);
  assert.equal(startSequence(s,r.stepId,s,scrollApps,screens),undefined);
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const [src]=(await api(HomeSourceAction).fetchPage()).data;
  const [batch]=(await api(HomeScreenSequence).fetchPage()).data;
  const [reviews]=(await api(HomeReviewSummary).fetchPage()).data;
  assert.deepEqual([src.sessionId,src.readStepId,src.browserId,src.resourceId,src.page,src.appId,src.inferenceStepId],
    [s.sessionId,ref.readStepId,ref.browserId,ref.resourceId,2,reader.appId,plan.planId]);
  assert.deepEqual([batch.stepId,batch.inferenceStepId,batch.requested,batch.confirmed,batch.state],
    [src.stepId,plan.planId,3,3,"done"]);
  assert.deepEqual((await api(HomeScreenMovement).fetchPage()).data.map(x=>[x.stepId,x.ordinal,x.afterPx]),
    [1,2,3].map(i=>[src.stepId,i,i*30]));
  assert.deepEqual([reviews.homeApproved-before.homeApproved,reviews.generationApproved-before.generationApproved,
    reviews.actionApproved-before.actionApproved,reviews.delegated-before.delegated],[1,1,1,0]);
  assert.deepEqual(project([restore(snapshot(s),"restored")!]).HomeSourceAction,[]);
});

test("source counts come only from a bounded request and never fall back to single movement",()=>{
  for(const n of [2,3,4,5]){
    const s=activeSource(false);
    const p=sourceBatch(s,"このページのアプリを上へ"+String.fromCharCode(0xff10+n)+"回スクロールしてください。","UP TargetApp");
    assert.ok(p.finish());
    assert.deepEqual(s.steps.at(-1)?.sequence,{direction:"up",requested:n,confirmed:0});
  }
  for(const suffix of ["0回","6回","30回","3.5回","-2回","2回と上に3回","何度も","2回スクロールして開いて"]){
    assert.ok(prepareSourceAction(activeSource(),"元のアプリを下に"+suffix+"スクロールして",scrollApps,countTools)?.error);
  }
  for(const reply of ["UP TargetApp","DOWN TargetApp 5","DOWN AwaiReader","OPEN TargetApp","DOWN TargetApp\nUP TargetApp"]){
    const s=activeSource();
    assert.equal(sourceBatch(s,sourceScrollExample,reply).finish(),false);
    assert.equal(s.steps.at(-1)!.operation,"plan");
  }
  const s=activeSource();
  assert.equal(sourceBatch(s).finish({...countTools,sequence:new Set()}),false);
  assert.equal(s.steps.at(-1)!.operation,"plan");
});

test("changing a memo in place halts both source counts and source edge requests after the first receipt",()=>{
  for(const edge of [false,true]){
    const s=activeSource();
    const p=edge ? followSource(s,"元のアプリを末尾までスクロールして","END TargetApp") : sourceBatch(s);
    assert.ok(p.finish());
    const r=s.steps.at(-1)!,run=startSequence(s,r.stepId,s,scrollApps,screens)!;
    assert.ok(run.accept(0,null,s,scrollApps,screens));
    assert.ok(run.accept(1,edge?edgeReceipt(1,false):movement(1),s,scrollApps,screens));
    const memo=sourceApp(s,scrollApps)!.item;
    memo.body+="changed";
    assert.equal(run.continueAt(1,s,scrollApps,screens),false);
    assert.equal(run.accept(2,edge?edgeReceipt(2,true):movement(2),s,scrollApps,screens,edge),false);
    assert.equal(r.state,"failed");
    assert.equal(project([s]).HomeScreenMovement.length,1);
    assert.equal(run.accept(3,movement(3),s,scrollApps,screens,true),false);
  }
});

test("a memo identifies the original app through OPEN and DOWN without repeating its name or forwarding it",async()=>{
  const s=activeSource(),file=s.selected,ref=sourceApp(s,scrollApps)!.ref;
  assert.equal(ref.page,2);
  const open=followSource(s,"このメモの元のアプリを開いて","OPEN TargetApp");
  assert.ok(open.finish());
  assert.equal(open.finish(),false);
  assert.equal(s.selected,file);
  const offer=s.steps.at(-1)!;
  assert.equal(offer.state,"pending");
  assert.equal(requestPages(s,offer.stepId,scrollApps),undefined);
  assert.equal(requestLaunch(s,create("other"),offer.stepId,scrollApps,screens),undefined);
  const launch=requestLaunch(s,s,offer.stepId,scrollApps,screens)!;
  assert.equal(launch.target,reader.appId);
  assert.equal(launch.receipt(launch.id,reader.appId,"screen-awaiting"),false);
  assert.equal(launch.receipt(launch.id,reader.appId,"screen-foreground"),true);
  const down=followSource(s,"元のアプリを下にスクロールして","DOWN TargetApp");
  assert.ok(fixedPlans.includes(down.prompt));
  assert.ok(down.finish());
  const move=s.steps.at(-1)!;
  assert.equal(s.effects.length,0);
  assert.ok(requestScroll(s,move.stepId,scrollApps,s)!(JSON.stringify(receipt),s));
  assert.equal(s.effects.length,1);
  const observed=project([s]);
  assert.equal(assessSourcePair(observed),"pass");
  assert.equal(sourceComparison.product,"unknown");
  assert.deepEqual(sourceComparison.evidence.map(e=>e.kind),["reference","reference"]);
  assert.equal(assessSourcePair({...observed,HomeScreenEffect:[]}),"incomplete");
  for(const change of ["permission","replay","other","unverified","position","memo","reverse","read","model"]){
    const bad=structuredClone(observed);
    if(change==="permission")bad.HomeSourceAction[0].state="pending";
    if(change==="replay")bad.HomeSourceAction[1].inferenceStepId=open.step;
    if(change==="other")bad.HomeScreenEffect[0].sessionId="other";
    if(change==="unverified")bad.HomeLaunchObservation[0].foregroundEvidence="none";
    if(change==="position")bad.HomeScreenEffect[0].after="0";
    if(change==="memo")bad.HomeMemoOrigin[0].page=1;
    if(change==="reverse")bad.HomeSourceAction.reverse();
    if(change==="read")bad.HomeSessionStep.find(x=>x.operation==="read-pages")!.target="other.app";
    if(change==="model")bad.HomeInferenceResult.at(-1)!.outcome="timeout";
    assert.notEqual(assessSourcePair(bad),"pass");
  }
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await api(HomeSourceAction).fetchPage()).data;
  assert.deepEqual(rows.map(r=>[r.resourceId,r.readStepId,r.inferenceStepId,r.operation,r.appId,r.state,r.page]),[
    [file,ref.readStepId,open.step,"launch",reader.appId,"foreground",2],
    [file,ref.readStepId,down.step,"scroll_down",reader.appId,"done",2]]);
  assert.doesNotMatch(JSON.stringify(rows),/private-page|OPEN OtherApp|TargetApp|AwaiReader/);
  const restored=restore(snapshot(s),"new-chat")!;
  assert.ok(restored);
  assert.equal(sourceApp(restored,scrollApps),undefined);
  assert.deepEqual(project([restored]).HomeSourceAction,[]);
});
test("source-relative proposals require a live, exact origin and never infer an app from an arbitrary name or URI",()=>{
  const s=activeSource(),memo=s.assets.at(-1)!;
  for(const input of ["元のアプリを開かないで","元のアプリを開いてから送信","元のアプリを開いて？","このページのアプリを開いて","元のアプリを上に3回スクロールして"]){
    assert.ok(prepareSourceAction(s,input,scrollApps,sourceSupport)?.error);
  }
  assert.equal(prepareSourceAction(s,"読書を開いて",scrollApps,sourceSupport),undefined);
  assert.ok(!sourceApp(structuredClone(s),scrollApps));
  assert.ok(!sourceApp(s,[reader,{...reader,appId:"fake.source"}]));
  assert.ok(!sourceApp(s,[{...reader,label:"Changed"}]));
  assert.ok(!sourceApp(s,[{...reader,paused:"true"}]));
  assert.ok(prepareSourceAction(s,"元のアプリを開いて",scrollApps,{...sourceSupport,pages:new Set()})?.error);
  memo.body+="edited";
  assert.ok(!sourceApp(s,scrollApps));
  const fresh=create("web");
  browse(fresh,scrollApps,reader.appId);
  assert.ok(!sourceApp(fresh,scrollApps));
});
test("model mismatch, missing receipt, new selection, changed app and lost screen support cannot create a proposal",()=>{
  for(const reply of ["NONE","OPEN TargetApp","UP TargetApp","DOWN AwaiReader","DOWN TargetApp\nSAVE"]) {
    const a=activeSource(false);
    assert.equal(followSource(a,"このページのアプリを下にスクロールして",reply).finish(),false);
    assert.equal(a.steps.at(-1)?.operation,"plan");
  }
  for(const change of ["page","switch","restore","route","receipt","rename"]){
    const s=activeSource(false);
    const plan=followSource(s,"元のアプリを上にスクロールして","UP TargetApp",change==="receipt"?null:classification);
    if(change==="page") pageBy(s,-1);
    assert.ok(!plan.finish(change==="switch"?create("other"):s,change!=="restore",
      change==="rename"?[{...reader,label:"new"}]:scrollApps,change==="route"?{...sourceSupport,screen:new Set<string>()}:sourceSupport));
    assert.equal(s.steps.at(-1)?.operation,change==="page"?"browse":"plan");
    assert.equal(s.steps.some(r=>r.state==="pending" || r.sourceRef),false);
  }
});
test("the page binding still applies at approval including an edge request and a denied launch",()=>{
  const a=activeSource(false);
  assert.ok(followSource(a,"この資料のアプリを末尾までスクロールして","END TargetApp").finish());
  const edge=a.steps.at(-1)!;
  assert.equal(edge.sequence?.edge,"end");
  assert.ok(pageBy(a,-1));
  assert.equal(startSequence(a,edge.stepId,a,scrollApps,screens),undefined);
  assert.equal(edge.state,"expired");
  const b=activeSource();
  assert.ok(followSource(b,"元のアプリを開いて","OPEN TargetApp").finish());
  const launch=b.steps.at(-1)!;
  assert.ok(answer(b,launch.stepId,false,scrollApps,()=>assert.fail()));
  assert.equal(requestLaunch(b,b,launch.stepId,scrollApps),undefined);
  const c=activeSource();
  assert.ok(followSource(c,"元のアプリを開いて","OPEN TargetApp").finish());
  c.selected=undefined;
  assert.equal(answer(c,c.steps.at(-1)!.stepId,true,scrollApps,()=>assert.fail()),false);
  assert.equal(c.steps.at(-1)?.state,"expired");
});
test("return from an action follows the exact page or memo locally, never replaying a launch or reading the app again",()=>{
  for(const memo of [false,true]){
    const s=activeSource(memo),selected=s.selected;
    assert.ok(followSource(s,"元のアプリを開いて","OPEN TargetApp").finish());
    const id=s.steps.at(-1)!.stepId;
    assert.equal(returnToSource(s,s,id),false);
    assert.ok(answer(s,id,false,scrollApps,()=>assert.fail()));
    const before=s.steps.length;
    assert.ok(pageBy(s,-1));
    assert.equal(returnToSource(s,create("elsewhere"),id),false);
    assert.equal(returnToSource(s,s,"not-an-action"),false);
    assert.ok(returnToSource(s,s,id));
    assert.equal(s.selected,selected);
    assert.equal(sourceApp(s,scrollApps)?.ref.page,2);
    assert.ok(s.steps.slice(before).every(r=>r.operation==="browse"));
    assert.equal(requestLaunch(s,s,id,scrollApps),undefined);
    if(memo){
      s.assets.find(a=>a.resourceId===selected)!.body="different";
      assert.equal(returnToSource(s,s,id),false);
    }
  }
});
test("the single-request page-note flow also supports a source follow-up without disclosing the note",()=>{
  const {s,approve}=prepareMemo();
  assert.ok(approve()!(pages,s,apps));
  const support={pages:new Set([apps[0].appId]),screen:new Set<string>()};
  const plan=prepareSourceAction(s,"元のアプリを開いて",apps,support);
  assert.ok(plan?.prompt);
  assert.doesNotMatch(plan.prompt,/network.itonami|予定|private-next/);
  assert.ok(sourceApp(s,apps));
  assert.equal(sourceApp(s,apps)!.ref.page,2);
});

import {lookup} from "../src/lookup.ts";
import {HomeSearchHit} from "../src/ontology.ts";
test("explicit local search binds the exact turn and tab even with duplicate session names",async()=>{
  const first=create("home-A"),second=create("home-B");
  first.title=second.title="反省会";
  first.draft="unsent draft";
  second.draft="other draft";
  first.turns.push({by:"me",text:"予定を変更した"});
  second.turns.push({by:"me",text:"予定を変更した"},{by:"assistant",text:"元の予定を変更しました"});
  const file={sessionId:second.sessionId,kind:"file" as const,resourceId:"note",title:"予定のメモ",body:"private-file-body",source:"awai://apps"};
  second.assets.push(file);
  const live=[first,second],before=JSON.stringify(live);
  const found=lookup(live,"予定")!;
  const rows=found.page(0);
  assert.equal(found.count,4);
  assert.deepEqual(rows.map(r=>[r.sessionId,r.kind,r.ordinal]),[
    ["home-A","me",1],["home-B","assistant",2],["home-B","me",1],["home-B","file",1]]);
  const sdk=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[],{hits:rows}).fetch);
  const pointers=(await sdk(HomeSearchHit).fetchPage()).data;
  assert.equal(pointers.length,4);
  assert.doesNotMatch(JSON.stringify(pointers),/予定|変更|反省会|private-file|draft|メモ/);
  const hit=found.land(live,pointers[1] as unknown as typeof rows[number])!;
  assert.equal(hit.session,second);
  assert.equal(second.turns[hit.location.ordinal-1].text.slice(hit.start,hit.end),"予定");
  assert.equal(found.land(live,rows[3])?.resourceId,"note");
  assert.deepEqual(lookup(live,"反省会")!.page(0).map(r=>r.kind),["title","title"]);
  assert.deepEqual(project(live).HomeSearchHit,[]);
  assert.equal(JSON.stringify(live),before);
});
test("search handles full-width, half-width kana, composed accents, literal syntax and long turns",()=>{
  const s=create("japanese");
  for(const [needle,original] of [["agent","ＡＧＥＮＴ"],["ガイド","ｶﾞｲﾄﾞ"],["é","e\u0301"],["[a.*]","[a.*]"],["🚢","🚢"]]){
    s.turns=[{by:"assistant",text:"初".repeat(500)+"🌕"+original+"終".repeat(48)}];
    const results=lookup([s],needle)!;
    const hit=results.page(0)[0];
    const sample=results.preview([s],hit)!;
    assert.equal(sample.match,original);
    assert.ok(sample.before.startsWith("…") && sample.after.endsWith("…"));
    const target=results.land([s],hit)!;
    assert.equal(s.turns[0].text.slice(target.start,target.end),original);
  }
  for(const q of ["","　","x".repeat(121)]) assert.equal(lookup([s],q),undefined);
});
test("search skips inactive vault content, attachments, tool metadata, page bodies and drafts",()=>{
  const s=activeSource();
  s.turns.push({by:"assistant",text:"ordinary",generatedBy:"secret-provider"});
  s.draft="secret-draft";
  for(const q of ["secret-draft","private-page","OPEN OtherApp","secret-provider","network.itonami.app"]){
    assert.equal(lookup([s],q)!.count,0);
  }
  const saved=snapshot(s);
  const live=create("second");
  assert.equal(lookup([live],"two.md")!.count,0);
  const resumed=restore(saved,"third")!;
  const q=lookup([live,resumed],"two.md")!;
  assert.equal(q.land([live,resumed],q.page(0)[0])?.resourceId,resumed.selected);
  assert.equal(q.land([live],q.page(0)[0]),undefined);
  assert.equal(sourceApp(resumed,scrollApps),undefined);
});
test("stale or swapped pointers never redirect a match or cancel an unfinished action",()=>{
  const s=create("home-A"),other=create("home-B");
  s.turns.push({by:"me",text:"find me"});
  const results=lookup([s],"find")!,row=results.page(0)[0];
  assert.ok(!lookup([s,s],"find"));
  assert.ok(!results.land([s],{...row,ordinal:2}));
  assert.ok(!results.land([s],{...row,kind:"assistant"}));
  assert.ok(!results.land([s,other],{...row,sessionId:other.sessionId}));
  assert.ok(!results.land([structuredClone(s)],row));
  const blocked=deviceRequest(other,"plan","test",()=>{});
  assert.ok(!results.land([other,s],row));
  assert.equal(blocked.record.state,"pending");
  blocked.resolve(blocked.id,null);
  assert.equal(results.land([other,s],row)?.session,s);
  s.turns[0].text="find something else";
  assert.ok(!results.land([s],row));
  assert.ok(!results.preview([s],row));
  s.turns[0]={by:"me",text:"find me"};
  assert.ok(!results.land([s],row));
});
test("pagination never loses a turn and results contain no duplicate addresses",()=>{
  const s=create("home-A");
  for(let i=0;i<29;i++)s.turns.push({by:"assistant",text:"match "+i});
  const q=lookup([s],"match")!;
  assert.equal(q.pages,3);
  const rows=Array.from({length:q.pages},(_,i)=>q.page(i)).flat();
  assert.equal(new Set(rows.map(r=>r.hitId)).size,29);
  assert.equal(rows.at(-1)?.ordinal,1);
  assert.equal(q.page(3).length+q.page(-1).length,0);
});
test("a tab whose page changed under the same caption cannot substitute for the original hit",()=>{
  const s=activeSource(false);
  const tab=s.assets.at(-1)!;
  tab.document!.pages[0].title=tab.title;
  const search=lookup([s],tab.title)!;
  const hit=search.page(0).find(r=>r.kind==="browser")!;
  assert.equal(search.land([s],hit)?.resourceId,tab.resourceId);
  assert.ok(pageBy(s,-1));
  assert.equal(search.preview([s],hit),undefined);
  assert.equal(search.land([s],hit),undefined);
});

import {appMovementExample,prepareWorkflow,continueWorkflow,interruptWorkflows} from "../src/workflow.ts";
import {assessWorkflow,workflowBaseline} from "../design/experience-workflow.mts";
import {HomeActionPlan} from "../src/ontology.ts";
const flowInput="AwaiReader の2ページ目をメモにして、アプリを開いて下にスクロールして";
const flowDoc=JSON.stringify({uri:"ui://network.awai.reader/pages",pages:[
  {title:"one",body:"first page"},{title:"two",body:"second page\nOPEN different.app"}]});
const sequenceSupport={...sourceSupport,sequence:screens};
const movementPort={supportsScreenLaunch:(id:string)=>screens.has(id),supportsSequence:(id:string)=>screens.has(id),
  supportsEdge:(id:string)=>screens.has(id)};
function workflowCase(input=flowInput,reply="NOTE 2 OPEN DOWN",s=create("flow"),metadata:unknown=classification,support=sourceSupport){
  const plan=prepareWorkflow(s,input,scrollApps,support);
  assert.ok(plan && "prompt" in plan && plan.prompt);
  assert.doesNotMatch(plan.prompt,/AwaiReader|network\.awai|different.app|second page/);
  beginPlan(s,input);
  const turn=deviceRequest(s,"plan",input,()=>{});
  turn.resolve(turn.id,reply,metadata,"reviewed");
  const offer=(active=s,unchanged=true,list=scrollApps)=>plan.finish(active,unchanged,turn.record.stepId,reply,list,support);
  const advance=(id:string,active=s,tools=support)=>continueWorkflow(s,active,id,scrollApps,tools);
  const note=()=>{
    const id=s.steps.at(-1)!.stepId;
    const receive=requestPageNote(s,s,id,reader.appId,scrollApps,movementPort)!;
    assert.ok(receive(flowDoc,s,scrollApps));
    return id;
  };
  const open=()=>{
    const id=s.steps.at(-1)!.stepId;
    const launcher=requestLaunch(s,s,id,scrollApps,screens,movementPort)!;
    assert.equal(launcher.requireScreenReceipt,true);
    assert.equal(launcher.receipt(launcher.id,reader.appId,"screen-awaiting"),false);
    assert.equal(launcher.receipt(launcher.id,reader.appId,"screen-foreground"),true);
    return id;
  };
  return {s,offer,note,open,advance,turn};
}

const counted="AwaiReader を開いて下に３回スクロールして";
import {assessStoreSequence,assessTabSequence,launchSequenceComparison,tabSequenceComparison} from "../design/experience-workflow.mts";
test("a Store batch stays in Home for review and its final readback must match an independent screen",()=>{
  assert.deepEqual(launchSequenceComparison.evidence.map(r=>r.product),["Codex","Orca"]);
  assert.equal(launchSequenceComparison.product,"unknown");
  for(const contextual of [false,true]) for(const goal of [3,"end"] as const){
    const s=create("store-sequence"),app=storeApps[0],target=app.appId;
    const set=new Set([target]),tools={screen:set,screenLaunch:set,sequence:set,edge:set,pages:set};
    if(contextual){
      const prior=proposeLaunch(s,app,storeApps);
      assert.ok(prior);
      answer(s,prior.stepId,false,storeApps,()=>assert.fail());
    }
    const before=project([s]).HomeAppTarget[0];
    const input=(contextual?"このアプリ":app.label)+"を開いて"+(goal===3?"下に3回":"末尾まで")+"スクロールして";
    const plan=prepareWorkflow(s,input,storeApps,tools)!;
    assert.ok("prompt" in plan && plan.prompt && !fixedPlans.includes(plan.prompt));
    beginPlan(s,input);
    const request=deviceRequest(s,"plan",input,()=>{}),reply=goal===3?"OPEN DOWN 3":"OPEN END";
    assert.ok(request.resolve(request.id,reply,classification,"reviewed"));
    assert.ok(plan.finish!(s,true,request.record.stepId,reply,storeApps,tools));
    const id=s.steps.at(-1)!.stepId;
    const launch=requestLaunch(s,s,id,storeApps,set,{supportsSequence:()=>true,supportsEdge:()=>true})!;
    assert.equal(launch.receipt(launch.id,target,"awaiting"),false);
    assert.ok(launch.receipt(launch.id,target,"store-foreground"));
    assert.ok(continueWorkflow(s,s,id,storeApps,tools));
    assert.equal(storeReview(s,id,launch.id),undefined);
    const stepId=s.steps.at(-1)!.stepId;
    const run=startSequence(s,stepId,s,storeApps,set)!;
    assert.ok(run.accept(0,null,s,storeApps,set));
    for(let i=1;i<=3;i++){
      if(i>1) assert.ok(run.continueAt(i-1,s,storeApps,set));
      const raw=movement(i,goal===3?{target}:{target,tool:"scroll_to_edge",edge:"end",atEdge:i===3});
      assert.ok(run.accept(i,raw,s,storeApps,set,i===3));
    }
    const p=project([s]),screen={sessionId:s.sessionId,packageId:target,stepId,offset:90,atEnd:goal==="end"};
    if(contextual){
      assert.deepEqual(tabSequenceComparison.evidence.map(r=>r.product),["Codex","Orca"]);
      assert.equal(tabSequenceComparison.product,"unknown");
      assert.equal(assessTabSequence(p,goal,before),"incomplete");
      assert.equal(assessTabSequence(p,goal,before,screen),"pass");
      assert.equal(assessTabSequence(p,goal,before,{...screen,offset:89}),"fail");
      for(const patch of [{resourceId:"other"},{launchStepId:id},{sessionId:"other"},{appId:reader.appId}])
        assert.equal(assessTabSequence(p,goal,{...before,...patch},screen),"fail");
      const replay=structuredClone(p);
      replay.HomeActionPlan[0].launchStepId=before.launchStepId;
      assert.equal(assessTabSequence(replay,goal,before,screen),"fail");
      const missing=structuredClone(p);
      missing.HomeScreenMovement.splice(1,1);
      assert.equal(assessTabSequence(missing,goal,before,screen),"fail");
      continue;
    }
    assert.equal(assessStoreSequence(p,goal),"incomplete");
    assert.equal(assessStoreSequence(p,goal,screen),"pass");
    for(const patch of [{offset:89},{sessionId:"other"},{stepId:"old"},{packageId:reader.appId}]){
      assert.equal(assessStoreSequence(p,goal,{...screen,...patch}),"fail");
    }
    if(goal==="end") assert.equal(assessStoreSequence(p,goal,{...screen,atEnd:false}),"fail");
    p.HomeLaunchObservation[0].foregroundEvidence="none";
    assert.equal(assessStoreSequence(p,goal,screen),"fail");
  }
});
function launchBatch(input=counted,reply="OPEN DOWN 3"){
  return workflowCase(input,reply,create("launch-batch"),classification,sequenceSupport);
}
function selectedMovement(){
  const s=create("selected-app");
  const prior=proposeLaunch(s,reader,scrollApps);
  assert.ok(prior);
  assert.equal(appMovementExample(s,scrollApps,sequenceSupport),undefined);
  answer(s,prior.stepId,false,scrollApps,()=>assert.fail());
  return {s,prior,resourceId:s.selected};
}
const selectedEnd="このアプリを開いて末尾までスクロールして";
import {assessMotionFollowUp,compareMotionReplies,compareWithSetup,followUpComparison} from "../design/experience-workflow.mts";
function finishVisibleMotion(stop=false,id="app-motion",metadata:unknown=classification) {
  const s=create(id);
  const c=workflowCase("AwaiReaderを開いて末尾までスクロールして","OPEN END",s,metadata);
  assert.ok(c.offer());
  observeChoice(s,s,s.steps.at(-1)!,"approved","launch");
  const launch=c.open();
  assert.ok(c.advance(launch));
  const first=s.steps.at(-1)!;
  observeChoice(s,s,first,"approved","scroll");
  const run=startSequence(s,first.stepId,s,scrollApps,screens)!;
  assert.ok(run.accept(0,null,s,scrollApps,screens));
  if(stop) run.stop();
  else assert.ok(run.accept(1,movement(1,{tool:"scroll_to_edge",edge:"end",atEdge:true}),s,scrollApps,screens,true));
  return {s,launch,first};
}
function continueVisibleMotion(s:ReturnType<typeof create>,input="今度は先頭まで",reply="START TargetApp",
    metadata:unknown=classification,handoff:"reviewed"|"delegated"="reviewed"){
  const route=requestRoute(s,input,scrollApps,sequenceSupport,true);
  assert.ok(route.kind==="action" && !route.workflow);
  const p=route.action;
  assert.ok("prompt" in p && p.prompt);
  assert.doesNotMatch(p.prompt,/AwaiReader|network\.awai|app-motion|30 px/);
  beginPlan(s,input);
  const turn=deviceRequest(s,"plan",input,()=>{});
  assert.ok(turn.resolve(turn.id,reply,metadata,handoff));
  return {prompt:p.prompt,turn:turn.record,offer:(active=s,unchanged=true,tools=sequenceSupport)=>
    p.finish(active,unchanged,turn.record.stepId,reply,scrollApps,tools)};
}
test("matched movement trials count only recorded replies after setup and keep generation reviews separate",()=>{
  function trial(mode:"ask"|"active",legacy=false,id="review-"+mode,repeat=false){
    const data=legacy?classification:{...classification,generationReview:"approved"};
    const {s,first}=finishVisibleMotion(false,id,data);
    const active=mode==="active";
    const next=continueVisibleMotion(s,undefined,undefined,data,active?"delegated":"reviewed");
    assert.ok(fixedPlans.includes(next.prompt));
    assert.ok(next.offer());
    const second=s.steps.at(-1)!;
    observeChoice(s,s,second,"approved","scroll");
    const run=startSequence(s,second.stepId,s,scrollApps,screens)!;
    assert.ok(run.accept(0,null,s,scrollApps,screens));
    assert.ok(run.accept(1,movement(1,{tool:"scroll_to_edge",direction:"up",edge:"start",atEdge:true,
      before:30,after:0}),s,scrollApps,screens,true));
    const end={stepId:first.stepId,sessionId:s.sessionId,appId:reader.appId,edge:"end" as const,offset:30};
    const edges=[end,{...end,stepId:second.stepId,edge:"start" as const,offset:0}];
    if(repeat){
      const again=continueVisibleMotion(s,"今度は末尾まで","END TargetApp",data,active?"delegated":"reviewed");
      assert.ok(fixedPlans.includes(again.prompt) && again.offer());
      const third=s.steps.at(-1)!;
      observeChoice(s,s,third,"approved","scroll");
      const last=startSequence(s,third.stepId,s,scrollApps,screens)!;
      assert.ok(last.accept(0,null,s,scrollApps,screens));
      assert.ok(last.accept(1,movement(1,{tool:"scroll_to_edge",edge:"end",atEdge:true}),s,scrollApps,screens,true));
      edges.push({...end,stepId:third.stepId});
    }
    const p=project([s],{route:installed,planner:{mode,sessionId:s.sessionId,sent:active?edges.length-1:0,
      setup:{approved:active?1:0,declined:0}}});
    return {p,screens:edges};
  }
  const base=trial("ask"),delegated=trial("active");
  assert.deepEqual(compareMotionReplies(base,delegated),{outcome:"pass",
    baseline:{home:2,generation:2,action:3,replies:7},delegated:{home:1,generation:2,action:3,replies:6},fewerRepliesAfterSetup:1});
  assert.deepEqual(compareMotionReplies(base,trial("active",false,"review-ask")),{outcome:"fail"});
  assert.deepEqual(compareMotionReplies(base,{...delegated,screens:[]}),{outcome:"incomplete"});
  assert.deepEqual(compareMotionReplies(base,trial("active",true)),{outcome:"incomplete"});
  assert.deepEqual(compareWithSetup(base,delegated,2),{outcome:"pass",ordinary:7,withRole:7,fewerReplies:0});
  const longer=trial("ask",false,"ordinary",true),repeated=trial("active",false,"delegated",true);
  assert.deepEqual(compareWithSetup(longer,repeated,3),{outcome:"pass",ordinary:10,withRole:9,fewerReplies:1});
  const role=repeated.p.HomePlannerMandate[0];
  role.setupDeclined=1;
  assert.deepEqual(compareWithSetup(longer,repeated,3),{outcome:"pass",ordinary:10,withRole:10,fewerReplies:0});
  role.setupApproved=2;
  assert.deepEqual(compareWithSetup(longer,repeated,3),{outcome:"pass",ordinary:10,withRole:11,fewerReplies:-1});
  role.setupApproved=undefined;
  assert.deepEqual(compareWithSetup(longer,repeated,3),{outcome:"incomplete"});
  role.setupApproved=0;
  assert.deepEqual(compareWithSetup(longer,repeated,3),{outcome:"fail"});
  role.setupApproved=1;
  const lost=structuredClone(repeated);
  lost.screens.pop();
  assert.deepEqual(compareWithSetup(longer,lost,3),{outcome:"incomplete"});
  repeated.p.HomeScreenSequence[2].priorStepId=repeated.p.HomeScreenSequence[0].stepId;
  assert.deepEqual(compareWithSetup(longer,repeated,3),{outcome:"fail"});
  for(const mutate of [
    (p:typeof base.p)=>{p.HomePlannerMandate[0].toolAuthority=true;},
    (p:typeof base.p)=>{p.HomePlannerMandate[0].otherHandoffReview="delegated";},
    (p:typeof base.p)=>{p.HomeReviewSummary[0].generationApproved=1;},
    (p:typeof base.p)=>{p.HomeSessionStep.filter(s=>s.operation==="plan")[0].handoff="delegated";},
    (p:typeof base.p)=>{p.HomeInferenceResult[1].model="another";},
    (p:typeof base.p)=>{p.HomeScreenMovement[0].heightPx++;},
  ]){
    const changed=structuredClone(delegated);
    mutate(changed.p);
    assert.deepEqual(compareMotionReplies(base,changed),{outcome:"fail"});
  }
});

test("a new destination uses the selected app's previous receipt without a second launch",async()=>{
  const {s,first,launch}=finishVisibleMotion();
  const example=appMovementExample(s,scrollApps,sequenceSupport);
  assert.deepEqual(example,{input:"今度は先頭まで",movement:"先頭まで",priorStepId:first.stepId});
  const next=continueVisibleMotion(s);
  assert.ok(fixedPlans.includes(next.prompt));
  assert.ok(next.offer());
  assert.equal(next.offer(),false);
  const second=s.steps.at(-1)!;
  assert.equal(second.state,"pending");
  assert.equal(project([s]).HomeScreenMovement.length,1);
  const copy=structuredClone(s);
  assert.equal(project([copy]).HomeScreenSequence[0].edgeVerified,false);
  assert.equal(startSequence(copy,second.stepId,copy,scrollApps,screens),undefined);
  observeChoice(s,s,second,"approved","scroll");
  const action=startSequence(s,second.stepId,s,scrollApps,screens)!;
  assert.ok(action.accept(0,null,s,scrollApps,screens));
  assert.ok(action.accept(1,movement(1,{tool:"scroll_to_edge",direction:"up",edge:"start",atEdge:true,
    before:30,after:0}),s,scrollApps,screens,true));
  assert.equal(s.steps.filter(r=>r.operation==="launch").length,1);
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await api(HomeScreenSequence).fetchPage()).data;
  const link=rows.find(r=>r.stepId===second.stepId)!;
  assert.deepEqual([link.appTabId,link.launchStepId,link.priorStepId,link.inferenceStepId,link.priorOffset,
    link.lastPx,link.destination,link.edgeVerified],[s.selected,launch,first.stepId,next.turn.stepId,30,0,"start",true]);
  assert.equal(appMovementExample(s,scrollApps,sequenceSupport)?.input,"今度は末尾まで");
  const results=project([s]);
  const end={stepId:first.stepId,sessionId:s.sessionId,appId:reader.appId,edge:"end" as const,offset:30};
  const start={...end,stepId:second.stepId,edge:"start" as const,offset:0};
  assert.equal(assessMotionFollowUp(results,[end]),"incomplete");
  assert.equal(assessMotionFollowUp(results,[end,start]),"pass");
  assert.equal(assessMotionFollowUp(results,[end,{...start,offset:1}]),"fail");
  assert.equal(assessMotionFollowUp(results,[end,{...start,stepId:first.stepId}]),"fail");
  assert.equal(assessMotionFollowUp(results,[end,{...start,appId:"other.app"}]),"fail");
  assert.equal(assessMotionFollowUp({...results,HomeScreenMovement:results.HomeScreenMovement.slice(1)},[end,start]),"fail");
  assert.deepEqual(followUpComparison.evidence.map(r=>r.product),["Codex","Orca"]);
  assert.equal(followUpComparison.product,"unknown");
  const changed=structuredClone(results);
  changed.HomeReviewSummary[0].actionApproved=2;
  assert.equal(assessMotionFollowUp(changed,[end,start]),"fail");
  const count=continueVisibleMotion(s,"続けて下に２回スクロールして","DOWN TargetApp");
  assert.ok(count.prompt.includes("2回"));
  assert.ok(!fixedPlans.includes(count.prompt));
  assert.ok(count.offer());
  const third=s.steps.at(-1)!;
  assert.equal(third.sequence?.requested,2);
  assert.equal(project([s]).HomeScreenSequence.at(-1)?.priorStepId,second.stepId);
  assert.ok(answer(s,third.stepId,false,scrollApps,()=>assert.fail()));
  assert.equal(startSequence(s,third.stepId,s,scrollApps,screens),undefined);
  assert.equal(project([s]).HomeScreenMovement.length,2);
});
test("movement shorthand needs the last live result, an unchanged selection and the exact model verb",()=>{
  const denied=(s:ReturnType<typeof create>,input="今度は先頭まで")=>{
    const route=requestRoute(s,input,scrollApps,sequenceSupport,true);
    assert.ok(route.kind==="action" && "error" in route.action);
  };
  denied(finishVisibleMotion(true).s);
  denied(create("no-moves"));
  const another=finishVisibleMotion().s;
  const short=continueVisibleMotion(another,"次は上へ３回","UP TargetApp");
  assert.ok(short.offer());
  assert.equal(another.steps.at(-1)?.sequence?.requested,3);
  const {s}=finishVisibleMotion();
  denied(structuredClone(s));
  for(const text of ["次は先頭まで移動しないで","続けて下に6回スクロールして","今度は先頭まで、続けて末尾まで"])
    denied(s,text);
  s.turns.push({by:"assistant",text:"another result"});
  denied(s);
  for(const fault of ["session","selection","provider","answer","prior","question"]){
    const {s,first}=finishVisibleMotion();
    const c=continueVisibleMotion(s,"今度は先頭まで",fault==="answer"?"END TargetApp":"START TargetApp");
    if(fault==="prior") first.sequence!.lastPx=50;
    if(fault==="question") s.turns.at(-1)!.text="今度は末尾まで";
    assert.equal(c.offer(fault==="session"?create("another"):s,fault!=="selection",
      fault==="provider"?{...sequenceSupport,edge:new Set()}:sequenceSupport),false);
    assert.equal(project([s]).HomeScreenSequence.length,1);
  }
});
test("a new observation of the destination supersedes earlier pixels, including zero movement",()=>{
  const {s}=finishVisibleMotion();
  assert.ok(continueVisibleMotion(s).offer());
  const run=startSequence(s,s.steps.at(-1)!.stepId,s,scrollApps,screens)!;
  assert.ok(run.accept(0,null,s,scrollApps,screens));
  assert.ok(run.accept(1,movement(1,{tool:"scroll_to_edge",edge:"start",atEdge:true,direction:"up",
    before:0,after:0}),s,scrollApps,screens,true));
  const last=project([s]).HomeScreenSequence.at(-1)!;
  assert.deepEqual([last.priorOffset,last.startPx,last.lastPx,last.confirmed,last.edgeVerified],[30,0,0,0,true]);
});
test("a tab change before or during follow-up motion cancels its next movement",()=>{
  for(const before of [false,true]){
    const {s}=finishVisibleMotion();
    assert.ok(continueVisibleMotion(s).offer());
    const id=s.steps.at(-1)!.stepId;
    if(before) s.selected=undefined;
    const run=startSequence(s,id,s,scrollApps,screens);
    if(before) assert.equal(run,undefined);
    else{
      assert.ok(run && run.accept(0,null,s,scrollApps,screens));
      s.selected=undefined;
      assert.equal(run.accept(1,movement(1,{tool:"scroll_to_edge",edge:"start",direction:"up",
        before:30,after:0,atEdge:true}),s,scrollApps,screens,true),false);
    }
    assert.equal(project([s]).HomeScreenSequence.at(-1)?.edgeVerified,false);
    assert.equal(project([s]).HomeScreenMovement.length,1);
  }
});
test("this app refers to the selected live tab, with a fresh launch and an independently observed end",async()=>{
  const {s,prior,resourceId}=selectedMovement();
  const before=structuredClone(s);
  const example=appMovementExample(s,scrollApps,sequenceSupport)!;
  assert.equal(example.input,selectedEnd);
  const route=requestRoute(s,example.input,scrollApps,sequenceSupport,true);
  assert.ok(route.kind==="action" && route.workflow && "prompt" in route.action && route.action.prompt);
  assert.doesNotMatch(route.action.prompt,/AwaiReader|network\.awai|selected-app/);
  assert.deepEqual(s,before);
  const c=workflowCase(example.input,"OPEN END",s,classification,sequenceSupport);
  assert.ok(c.offer());
  assert.equal(c.advance(prior.stepId),false);
  assert.equal(project([s]).HomeActionPlan[0].completed,0);
  const launch=c.open();
  assert.notEqual(launch,prior.stepId);
  assert.equal(appTarget(s)?.launchStepId,launch);
  assert.ok(c.advance(launch));
  const move=s.steps.at(-1)!;
  assert.equal(move.state,"pending");
  const run=startSequence(s,move.stepId,s,scrollApps,screens)!;
  assert.ok(run.accept(0,null,s,scrollApps,screens));
  assert.ok(run.accept(1,movement(1,{tool:"scroll_to_edge",edge:"end",atEdge:true}),s,scrollApps,screens,true));
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const [plan]=(await api(HomeActionPlan).fetchPage()).data;
  assert.deepEqual([plan.appTabId,plan.priorLaunchStepId,plan.launchStepId,plan.planId,plan.scrollStepId,
    plan.destination,plan.state,plan.completed],[resourceId,prior.stepId,launch,c.turn.record.stepId,move.stepId,"end","done",2]);
  assert.equal(project([s]).HomeScreenSequence[0].edgeVerified,true);
});
test("tab motion rejects a stale binding, unsupported provider and literal app named this app",()=>{
  const {s}=selectedMovement();
  const literal={appId:"network.awai.literal",label:"このアプリ"};
  for(const state of [s,create("blank"),structuredClone(s)]){
    const list=state===s?[reader,literal]:scrollApps;
    const plan=prepareWorkflow(state,selectedEnd,list,sequenceSupport);
    assert.ok(plan && "error" in plan);
    assert.equal(appMovementExample(state,list,sequenceSupport),undefined);
  }
  for(const list of [[],[reader,reader],[reader,{...reader,appId:"another.reader"}],[{...reader,paused:"true"}]])
    assert.equal(appMovementExample(s,list,sequenceSupport),undefined);
  assert.equal(appMovementExample(s,scrollApps,{...sequenceSupport,screenLaunch:new Set()}),undefined);
  assert.equal(appMovementExample(s,scrollApps,{...sequenceSupport,edge:new Set()})?.movement,"下に3回");
  assert.equal(appMovementExample(s,scrollApps,{...sourceSupport,edge:new Set()})?.movement,"下に");
  const c=workflowCase(selectedEnd,"OPEN END",s);
  assert.equal(c.offer(s,true,[reader,literal]),false);
  assert.equal(project([s]).HomeActionPlan.length,0);
  const changed=workflowCase(selectedEnd,"OPEN END",s);
  s.assets.at(-1)!.body="another.reader";
  assert.equal(changed.offer(),false);
  assert.equal(project([s]).HomeActionPlan.length,0);
});
test("selection loss during review or movement stops the selected tab workflow",()=>{
  for(const point of ["launch","movement"]){
    const {s}=selectedMovement();
    const c=workflowCase(selectedEnd,"OPEN END",s);
    assert.ok(c.offer());
    if(point==="launch"){
      s.selected=undefined;
      assert.equal(requestLaunch(s,s,s.steps.at(-1)!.stepId,scrollApps,screens,movementPort),undefined);
    } else {
      assert.ok(c.advance(c.open()));
      const run=startSequence(s,s.steps.at(-1)!.stepId,s,scrollApps,screens)!;
      assert.ok(run.accept(0,null,s,scrollApps,screens));
      s.assets[0].body="another.reader";
      assert.equal(run.accept(1,movement(1,{tool:"scroll_to_edge",edge:"end",atEdge:true}),s,scrollApps,screens,true),false);
    }
    assert.equal(project([s]).HomeActionPlan[0].state,"stopped");
    assert.equal(project([s]).HomeScreenMovement.length,0);
  }
});
test("a note requested from this app becomes the verified source of the subsequent launch",()=>{
  const {s,prior,resourceId}=selectedMovement();
  const c=workflowCase(flowInput.replace("AwaiReader","このアプリ"),"NOTE 2 OPEN DOWN",s);
  assert.ok(c.offer() && c.advance(c.note()) && c.advance(c.open()));
  assert.notEqual(s.selected,resourceId);
  assert.equal(s.steps.at(-1)?.sourceRef?.resourceId,s.selected);
  const plan=project([s]).HomeActionPlan[0];
  assert.deepEqual([plan.appTabId,plan.priorLaunchStepId,plan.completed,plan.state],[resourceId,prior.stepId,2,"review"]);
});
test("one generated plan can open and run a counted MCP sequence only after a new scoped choice",async()=>{
  const {s,offer,open,advance,turn}=launchBatch();
  assert.ok(offer());
  const launch=s.steps.at(-1)!;
  observeChoice(s,s,launch,"approved","launch");
  const id=open();
  assert.ok(advance(id));
  assert.ok(!advance(id));
  const move=s.steps.at(-1)!;
  const row=()=>project([s]).HomeActionPlan[0];
  assert.deepEqual([move.state,row().requestedMoves,row().completed,row().state],["pending",3,1,"review"]);
  assert.equal(move.inferenceStepId,turn.record.stepId);
  assert.equal(requestScroll(s,move.stepId,scrollApps,s),undefined);
  assert.equal(observedReviews(s).actionApproved,1);
  observeChoice(s,s,move,"approved","scroll");
  const run=startSequence(s,move.stepId,s,scrollApps,screens)!;
  assert.equal(startSequence(s,move.stepId,s,scrollApps,screens),undefined);
  assert.equal(run.count,3);
  for(let index=0;index<=3;index++){
    if(index>1) assert.ok(run.continueAt(index-1,s,scrollApps,screens));
    assert.ok(run.accept(index,index?movement(index):null,s,scrollApps,screens,index===3));
    assert.equal(row().state,index===3?"done":"running");
  }
  assert.equal(observedReviews(s).actionApproved,2);
  assert.equal(run.accept(4,movement(4),s,scrollApps,screens),false);
  assert.equal(s.steps.filter(r=>r.operation==="plan").length,1);
  assert.equal(s.turns.filter(t=>t.by==="me").length,1);
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const [plan]=(await api(HomeActionPlan).fetchPage()).data;
  const [motion]=(await api(HomeScreenSequence).fetchPage()).data;
  assert.deepEqual([plan.requestedMoves,plan.completed,plan.total,plan.scrollStepId],[3,2,2,move.stepId]);
  assert.equal(motion.stepId,plan.scrollStepId);
  assert.deepEqual([motion.confirmed,motion.lastPx],[3,90]);
  assert.equal(project([structuredClone(s)]).HomeActionPlan[0].state,"stopped");
});

test("memo, launch and edge acknowledgements keep the same app, source and confirmed destination",()=>{
  for(const [word,edge,direction] of [["末尾","end","down"],["最後","end","down"],["先頭","start","up"]] as const){
    const {s,offer,note,open,advance}=launchBatch(flowInput.replace("下に",word+"まで"),"NOTE 2 OPEN "+edge.toUpperCase());
    assert.ok(offer() && advance(note()) && advance(open()));
    const next=s.steps.at(-1)!;
    assert.equal(next.sourceRef?.resourceId,s.selected);
    const run=startSequence(s,next.stepId,s,scrollApps,screens)!;
    assert.equal(run.edge,edge);
    assert.ok(run.accept(0,null,s,scrollApps,screens));
    const receipt=movement(1,{direction,tool:"scroll_to_edge",edge,atEdge:true,
      before:edge==="start"?30:0,after:edge==="start"?0:30});
    assert.ok(run.accept(1,receipt,s,scrollApps,screens,true));
    const p=project([s]);
    assert.deepEqual([p.HomeActionPlan[0].destination,p.HomeActionPlan[0].completed,p.HomeScreenSequence[0].edgeVerified],[edge,3,true]);
  }
});

test("mismatched scope, missing opt-in, explicit refusal and interruption never fall back to an individual scroll",()=>{
  for(const value of ["OPEN DOWN","OPEN DOWN 2","OPEN UP 3","OPEN END","OPEN DOWN 3\nOPEN"]){
    assert.equal(launchBatch(counted,value).offer(),false);
  }
  for(const n of ["1","6","03","-3","二","3回上に2"]){
    const result=prepareWorkflow(create("invalid"),counted.replace("３",n),scrollApps,sequenceSupport);
    assert.ok(result && "error" in result);
  }
  const denied=launchBatch();
  assert.ok(denied.offer());
  assert.equal(requestLaunch(denied.s,denied.s,denied.s.steps.at(-1)!.stepId,scrollApps,screens,
    {supportsSequence:()=>false}),undefined);
  const changed=launchBatch();
  assert.ok(changed.offer());
  assert.equal(changed.advance(changed.open(),changed.s,sourceSupport),false);
  const draft=launchBatch(flowInput.replace("下に","下に3回"),"NOTE 2 OPEN DOWN 3");
  assert.ok(draft.offer());
  assert.equal(requestPageNote(draft.s,draft.s,draft.s.steps.at(-1)!.stepId,reader.appId,scrollApps,
    {...movementPort,supportsSequence:()=>{throw Error();}}),undefined);
  for(const scenario of ["reject","tab","stop","switch","gap","rename","change-count"]){
    const {s,offer,open,advance}=launchBatch();
    assert.ok(offer() && advance(open()));
    const move=s.steps.at(-1)!;
    if(scenario==="reject") answer(s,move.stepId,false,scrollApps,()=>{});
    else if(scenario==="change-count") move.sequence!.requested=4;
    const run=startSequence(s,move.stepId,s,scrollApps,screens);
    if(scenario==="reject" || scenario==="change-count") assert.equal(run,undefined);
    else{
      assert.ok(run && run.accept(0,null,s,scrollApps,screens));
      assert.ok(run.accept(1,movement(1),s,scrollApps,screens));
      assert.ok(run.continueAt(1,s,scrollApps,screens));
      if(scenario==="tab") s.selected="different";
      if(scenario==="stop") run.stop();
      const apps=scenario==="rename"?[{...reader,label:"other"}]:scrollApps;
      assert.equal(run.accept(2,movement(2,scenario==="gap"?{before:31}:{}),
        scenario==="switch"?create("other"):s,apps,screens),false);
      assert.equal(move.sequence?.confirmed,1);
    }
    assert.equal(project([s]).HomeActionPlan[0].state,"stopped",scenario);
    assert.deepEqual(s.steps.map(r=>r.operation),["plan","launch","scroll_sequence"]);
  }
});
test("one masked model plan links note, foreground and measured movement while each review remains independently pending",async()=>{
  const {s,offer,note,open,advance,turn}=workflowCase();
  assert.ok(offer());
  assert.equal(offer(),false);
  const status=()=>project([s]).HomeActionPlan[0];
  assert.equal(status().completed,0);
  assert.equal(status().state,"review");
  assert.equal(s.assets.length,0);
  const noteId=note();
  assert.ok(advance(noteId));
  assert.ok(!advance(noteId));
  assert.equal(status().completed,1);
  assert.equal(status().state,"review");
  assert.equal(s.assets.length,3);
  assert.equal(s.assets.at(-1)?.title,"two.md");
  assert.match(s.assets.at(-1)!.body,/second page/);
  assert.equal(s.steps.at(-1)?.target,reader.appId);
  assert.equal(requestPages(s,s.steps.at(-1)!.stepId,scrollApps),undefined);
  assert.equal(answer(s,s.steps.at(-1)!.stepId,true,scrollApps,()=>assert.fail()),false);
  const launchId=open();
  assert.ok(advance(launchId));
  assert.ok(!advance(launchId));
  assert.equal(status().completed,2);
  assert.equal(status().state,"review");
  const move=s.steps.at(-1)!;
  assert.equal(s.effects.length,0);
  assert.equal(move.operation,"scroll_down");
  const verify=requestScroll(s,move.stepId,scrollApps,s)!;
  assert.equal(status().state,"running");
  assert.ok(verify(JSON.stringify(receipt),s));
  assert.equal(verify(JSON.stringify(receipt),s),false);
  assert.equal(s.steps.filter(r=>r.operation==="plan").length,1);
  assert.equal(s.turns.filter(t=>t.by==="me").length,1);
  assert.deepEqual(status(),{planId:turn.record.stepId,sessionId:s.sessionId,appId:reader.appId,
    direction:"down",page:2,noteStepId:noteId,launchStepId:launchId,scrollStepId:move.stepId,scrollReview:"home",
    state:"done",completed:3,total:3});
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const observed=project([s]);
  assert.deepEqual(workflowBaseline.operations,["READ","NEXT","SAVE","OPEN","DOWN"]);
  assert.equal(workflowBaseline.handoffAndGenerationReviews,10);
  assert.equal(workflowBaseline.actionReviews,3);
  assert.equal(workflowBaseline.actual,null);
  assert.equal(assessWorkflow(observed),"pass");
  for(const change of ["wrong","missing","direction","timing","extra","generation","partial","mismatch","old","offset"]){
    const bad=structuredClone(observed);
    if(change==="wrong")bad.HomePageNote[0].page=1;
    if(change==="missing")bad.HomeInferenceResult=[];
    if(change==="direction")bad.HomeScreenEffect[0].tool="scroll_up";
    if(change==="timing")bad.HomeSessionStep.reverse();
    if(change==="extra")bad.HomeSessionStep.push(bad.HomeSessionStep[0]);
    if(change==="generation")bad.HomeSourceAction[0].inferenceStepId="other";
    if(change==="partial")bad.HomeLaunchObservation[0].foregroundEvidence="none";
    if(change==="mismatch")bad.HomeSourceAction[1].appId="other.app";
    if(change==="old")bad.HomeScreenEffect[0].sessionId="other";
    if(change==="offset")bad.HomeScreenEffect[0].after="0";
    assert.notEqual(assessWorkflow(bad),"pass");
  }
  const rows=(await client(HomeActionPlan).fetchPage()).data;
  assert.equal(rows.length,1);
  assert.equal(rows[0].completed,3);
  assert.doesNotMatch(JSON.stringify(rows),/AwaiReader|second page|different.app|TargetApp/);
  assert.ok(!JSON.stringify(project([s]).HomeSessionStep).includes("workflow"));
  const restored=restore(snapshot(s),"copy")!;
  assert.ok(restored);
  assert.deepEqual(project([restored]).HomeActionPlan,[]);
  assert.equal(advance(launchId,restored),false);
});
test("a masked OPEN UP from the selected memo needs no new document read and cannot reverse direction",()=>{
  const s=activeSource(),file=s.selected,n=s.steps.length;
  const c=workflowCase("元のアプリを開いて上にスクロールして","OPEN UP",s);
  assert.ok(c.offer());
  assert.ok(c.advance(c.open()));
  assert.equal(s.selected,file);
  assert.equal(s.steps.at(-1)?.operation,"scroll_up");
  assert.equal(requestScroll(s,s.steps.at(-1)!.stepId,scrollApps,s)!(JSON.stringify(receipt),s),false);
  assert.equal(s.effects.length,0);
  assert.equal(project([s]).HomeActionPlan[0].state,"stopped");
  assert.deepEqual(s.steps.slice(n).map(r=>r.operation),["plan","launch","scroll_up"]);
});
test("a compound instruction cannot degrade to partial execution, substitute an app or invent a step",()=>{
  for(const value of ["NOTE 1 OPEN DOWN","NOTE 2 OPEN UP","NOTE 2 OPEN DOWN\nOPEN","NOTE 2","OPEN DOWN","NONE",""]){
    const c=workflowCase(flowInput,value);
    assert.equal(c.offer(),false);
    assert.equal(c.s.steps.length,1);
    assert.equal(c.s.assets.length,0);
  }
  for(const text of [flowInput+"からメールして",flowInput.replace("2ページ","13ページ"),flowInput.replace("下","上下"),
    flowInput.replace("下","下に2回"),flowInput.replace("アプリを","別のアプリを"),flowInput+"はいけない"]){
    const plan=prepareWorkflow(create("reject"),text,scrollApps,sourceSupport);
    assert.ok(plan && "error" in plan);
  }
  assert.equal(prepareWorkflow(create("one"),"AwaiReaderを開いて",scrollApps,sourceSupport),undefined);
  assert.equal(workflowCase().offer(create("other")),false);
  const changed=workflowCase();
  assert.equal(changed.offer(changed.s,false),false);
  const renamed=workflowCase();
  assert.equal(renamed.offer(renamed.s,true,[{...reader,label:"Changed"}]),false);
  assert.equal(workflowCase(flowInput,"NOTE 2 OPEN DOWN",create("no-model"),null).offer(),false);
});
test("missing launch evidence, changes and interruptions block the next gesture even after an approved read",()=>{
  for(const kind of ["denied","dispatched","forged","late","session","support","selection","interrupt"]){
    const c=workflowCase(),s=c.s;
    assert.ok(c.offer() && c.advance(c.note()));
    const row=s.steps.at(-1)!;
    if(kind==="denied") assert.ok(answer(s,row.stepId,false,scrollApps,()=>assert.fail()));
    else if(kind==="forged") row.state="foreground";
    else if(kind==="dispatched" || kind==="late"){
      const action=requestLaunch(s,s,row.stepId,scrollApps,screens)!;
      if(kind==="late") {
        assert.ok(action.expire());
        assert.equal(action.receipt(action.id,reader.appId,"screen-foreground"),false);
      } else assert.ok(action.receipt(action.id,reader.appId,"dispatched"));
    }else {
      if(kind==="interrupt") interruptWorkflows(s);
      else c.open();
      if(kind==="selection") s.selected=undefined;
    }
    assert.equal(c.advance(row.stepId,kind==="session"?create("other"):s,
      kind==="support"?{...sourceSupport,screen:new Set()}:sourceSupport),false);
    assert.equal(c.advance(row.stepId),false);
    assert.equal(s.steps.some(r=>r.operation==="scroll_down"),false);
    assert.equal(project([s]).HomeActionPlan[0].state,"stopped");
    assert.equal(s.assets.at(-1)?.title,"two.md");
  }
});
test("the compound plan cannot inherit a planner handoff grant and declines at every boundary preserve prior results",()=>{
  for(const phase of ["read","missing-page","open","scroll","switch"]){
    const c=workflowCase(),s=c.s;
    assert.ok(c.offer());
    const note=s.steps.at(-1)!;
    if(phase==="read"){
      assert.ok(answer(s,note.stepId,false,scrollApps,()=>assert.fail()));
      assert.equal(requestPageNote(s,s,note.stepId,reader.appId,scrollApps),undefined);
    }else if(phase==="missing-page"){
      const read=requestPageNote(s,s,note.stepId,reader.appId,scrollApps,{supportsScreenLaunch:id=>screens.has(id)})!;
      assert.equal(read(JSON.stringify({uri:"ui://network.awai.reader/pages",pages:[{title:"one",body:"none"}]}),s,scrollApps),false);
    }else{
      assert.ok(c.advance(c.note()));
      if(phase==="scroll") assert.ok(c.advance(c.open()));
      if(phase==="switch") interruptWorkflows(s);
      else assert.ok(answer(s,s.steps.at(-1)!.stepId,false,scrollApps,()=>assert.fail()));
    }
    assert.equal(s.effects.length,0);
    assert.equal(s.steps.some(r=>r.state==="pending"),false);
    const [row]=project([s]).HomeActionPlan;
    assert.equal(row.state,"stopped");
    assert.equal(row.completed,phase==="read" || phase==="missing-page"?0:phase==="scroll"?2:1);
    assert.equal(s.assets.filter(a=>a.kind==="file").length,row.completed>0?1:0);
  }
  const p=prepareWorkflow(create("masked"),flowInput,scrollApps,sourceSupport)!;
  assert.ok("prompt" in p && !fixedPlans.includes(p.prompt));
  const unsupported=prepareWorkflow(create("unsupported"),flowInput,scrollApps,{pages:screens,screen:new Set()})!;
  assert.ok("error" in unsupported);
});
test("a late foreground callback cannot resume an abandoned or renamed app request",()=>{
  for(const change of ["rename","switch","drop-screen","wrong-package","wrong-id"]){
    const c=workflowCase("AwaiReader を開いて下にスクロールして","OPEN DOWN");
    assert.ok(c.offer());
    const s=c.s, row=s.steps.at(-1)!;
    const verify=requestLaunch(s,s,row.stepId,scrollApps,screens)!;
    verify.receipt(verify.id,reader.appId,"screen-awaiting");
    if(change==="switch") interruptWorkflows(s);
    const signed=verify.receipt(change==="wrong-id"?"old":verify.id,change==="wrong-package"?"other.app":reader.appId,"screen-foreground");
    if(!signed) assert.ok(verify.expire());
    assert.equal(continueWorkflow(s,s,row.stepId,change==="rename"?[{...reader,label:"other"}]:scrollApps,
      change==="drop-screen"?{...sourceSupport,screen:new Set()}:sourceSupport),false);
    assert.ok(!c.advance(row.stepId));
    assert.deepEqual(s.steps.map(r=>r.operation),["plan","launch"]);
    assert.equal(project([s]).HomeActionPlan[0].state,"stopped");
  }
});

test("screen launch discovery requires a second opt-in and stays separate from launch evidence",async()=>{
  for(const [optIn,ready] of [[undefined,false],[()=>false,false],[()=>{throw Error("unavailable")},false],[()=>true,true]] as const){
    const support=discover(scrollApps,{supports:()=>true,supportsScreen:()=>true,supportsScreenLaunch:optIn});
    const s=create("visibility");
    assert.equal(support.screenLaunch!.has(reader.appId),ready);
    const osdk=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,
      new HomeEngine({apps:[{id:reader.appId,label:reader.label,paused:false}]},[s],{appSupport:support}).fetch);
    const result=(await osdk(HomeAppTool).fetchPage()).data;
    assert.deepEqual(result.map(t=>t.screenLaunch),[ready?"signed":"unknown","unknown","unknown","unknown"]);
    const listing=launcherRpc(s,scrollApps,{jsonrpc:"2.0",id:1,method:"tools/list"},support);
    assert.ok("result" in listing && listing.result.tools);
    assert.deepEqual(listing.result.tools.map(t=>t.name),result.map(t=>t.name));
    assert.equal(listing.result.tools[0]._meta["network.awai/screenLaunch"],ready?"signed":undefined);
    const plan=prepareWorkflow(s,flowInput,scrollApps,support)!;
    assert.equal("prompt" in plan,ready);
    if(!ready) assert.match(plan.error!,/並べて/);
    assert.equal(s.steps.length,0);
    assert.deepEqual(project([s]).HomeLaunchObservation,[]);
    assert.ok(proposeLaunch(s,reader,scrollApps));
    assert.equal(requestLaunch(s,s,s.steps.at(-1)!.stepId,scrollApps,screens)?.requireScreenReceipt,false);
  }
  const noScreen=discover(scrollApps,{supports:()=>true,supportsScreen:()=>false,supportsScreenLaunch:()=>true});
  assert.equal(noScreen.screenLaunch!.size,0);
});
test("losing launch receipt support stops the linked request after inference or a completed note",()=>{
  const missing={...sourceSupport,screenLaunch:new Set<string>()};
  const s=create("changed");
  const plan=prepareWorkflow(s,flowInput,scrollApps,sourceSupport)!;
  assert.ok(plan.prompt);
  beginPlan(s,flowInput);
  const turn=deviceRequest(s,"plan",flowInput,()=>{});
  turn.resolve(turn.id,"NOTE 2 OPEN DOWN",classification,"reviewed");
  assert.equal(plan.finish!(s,true,turn.record.stepId,"NOTE 2 OPEN DOWN",scrollApps,missing),false);
  assert.equal(s.steps.length,1);
  const c=workflowCase();
  assert.ok(c.offer());
  assert.equal(c.advance(c.note(),c.s,missing),false);
  assert.equal(project([c.s]).HomeActionPlan[0].state,"stopped");
  assert.equal(c.s.steps.some(r=>r.operation==="launch"),false);
});
test("a withdrawn launch capability before memo approval prevents the provider read",()=>{
  for(const port of [undefined,{supportsScreenLaunch:()=>false},{supportsScreenLaunch:()=>{throw Error("removed")}}]){
    const c=workflowCase();
    assert.ok(c.offer());
    const note=c.s.steps.at(-1)!;
    assert.equal(requestPageNote(c.s,c.s,note.stepId,reader.appId,scrollApps,port),undefined);
    assert.equal(note.state,"unavailable");
    assert.equal(c.s.assets.length,0);
    assert.deepEqual(c.s.steps.map(r=>r.operation),["plan","page-note"]);
  }
});

import {storeReview,storeReviewPending} from "../src/session.ts";
import {proposeScroll} from "../src/session.ts";
import {HomeReviewSummary} from "../src/ontology.ts";
import {observedReviews,observeChoice,actionReviewText} from "../src/reviews.ts";

test("six signed turn fixtures and four action choices reproduce the 16-answer baseline only with complete evidence",async()=>{
  const current=create("current"),legacy=create("legacy");
  for(const s of [current,legacy]){
    for(let i=0;i<6;i++){
      const q=deviceRequest(s,"plan","unused",()=>{});
      const data=s===current?{...generated,generationReview:"approved"}:generated;
      assert.equal(q.resolve("old","READ",data,"reviewed"),false);
      assert.ok(q.resolve(q.id,"READ",data,"reviewed"));
      assert.equal(q.resolve(q.id,"READ",data,"reviewed"),false);
    }
    for(let i=0;i<4;i++){
      proposeScroll(s,reader,"scroll_down");
      const r=s.steps.at(-1)!;
      observeChoice(s,s,r,"approved","scroll");
      observeChoice(s,s,r,"declined","scroll");
      assert.equal(r.state,"pending");
      requestScroll(s,r.stepId,scrollApps,s)!(null,s);
    }
    assert.equal(observedReviews(structuredClone(s)).actionApproved,0);
    assert.equal(observedReviews(structuredClone(s)).generationApproved,0);
    assert.ok(!JSON.stringify(s).includes("generationReview"));
  }
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[current,legacy]).fetch);
  const rows=(await client(HomeReviewSummary).fetchPage()).data;
  assert.equal(rows.length,2);
  for(const s of [current,legacy]){
    const row=rows.find(x=>x.sessionId===s.sessionId)!;
    assert.deepEqual([row.homeApproved,row.generationApproved,row.actionApproved,row.generationUnknown],
      s===current?[6,6,4,0]:[6,0,4,6]);
    assert.deepEqual([row.homeDeclined,row.homeUnknown,row.actionDeclined,row.generationDeclined,row.delegated],[0,0,0,0,0]);
  }
});

test("generation cancellation, refusal and missing relay evidence stay distinct from planner delegation",()=>{
  const s=create("decisions");
  function receive(data:unknown,handoff?:string){
    const q=deviceRequest(s,"plan","unused",()=>{});
    q.resolve(q.id,null,data,handoff);
  }
  receive({outcome:"not-sent"});
  receive({outcome:"cancelled",generationReview:"declined"},"delegated");
  receive({outcome:"cancelled",generationReview:"approved"},"reviewed");
  receive({outcome:"cancelled"},"reviewed");
  receive({outcome:"busy",generationReview:"declined"},"reviewed");
  receive({outcome:"cancelled",generationReview:"approved"});
  receive({outcome:"invalid",generationReview:"approved"},"delegated");
  assert.deepEqual(observedReviews(s),{sessionId:s.sessionId,homeApproved:3,homeDeclined:1,homeUnknown:1,delegated:2,
    generationApproved:1,generationDeclined:1,generationUnknown:4,actionApproved:0,actionDeclined:0});
});

test("expiry and automatic answers are not taps, one batch counts once, fallback read has its own decision",()=>{
  const t=propose(),r=t.steps[0];
  observeChoice(t,create("other"),r,"declined","scroll");
  observeChoice(t,t,r,"declined","launch");
  r.expiresAt=Date.now()-1;
  observeChoice(t,t,r,"declined","scroll");
  answer(t,r.stepId,false,scrollApps,()=>{});
  assert.equal(observedReviews(t).actionDeclined,0);
  const batch=sequenceProposal();
  observeChoice(batch.s,batch.s,batch.record,"approved","scroll");
  assert.equal(observedReviews(batch.s).actionApproved,1);
  const {s,proposal,start}=launchCase("two");
  observeChoice(s,s,proposal,"approved","launch");
  const launch=start();
  launch.receipt(launch.id,launch.target,"blocked");
  observeChoice(s,s,proposal,"approved","read");
  observeChoice(s,s,proposal,"approved","read");
  assert.equal(observedReviews(s).actionApproved,2);
  assert.equal(actionReviewText(s,proposal),"Home で起動を許可 · Home で読取を許可");
  assert.equal(actionReviewText(create("elsewhere"),proposal),undefined);
});

test("only an accepted Store review callback counts, independently of measured movement",()=>{
  for(const phase of ["approve","denied","timeout"]){
    const {s,send,move,launch,review}=storeFlow();
    review.receive("other",launch.target,review.tool,"approve",null,s,storeApps,true);
    assert.equal(actionReviewText(s,move),undefined);
    send(phase);
    send("denied");
    const row=observedReviews(s);
    assert.deepEqual([row.actionApproved,row.actionDeclined],[Number(phase==="approve"),Number(phase==="denied")]);
  }
});

function storeFlow(direction="下",result="store-foreground",goal?:number|"start"|"end"){
  const destination=goal==="start"?"先頭まで":goal==="end"?"末尾まで":direction+"へ"+(goal?goal+"回":"");
  const s=create("store-flow"),input="ストアを開いて"+destination+"スクロールして";
  const screen=new Set(["network.awai.store"]),tools={pages:new Set<string>(),screen,screenLaunch:screen,sequence:screen,edge:screen};
  const plan=prepareWorkflow(s,input,storeApps,tools)!;
  assert.ok(plan.prompt);
  beginPlan(s,input);
  const turn=deviceRequest(s,"plan",input,()=>{}),answer="OPEN "+(typeof goal==="string"?goal.toUpperCase():
    (direction==="下"?"DOWN":"UP")+(goal?" "+goal:""));
  turn.resolve(turn.id,answer,classification,"reviewed");
  assert.ok(plan.finish!(s,true,turn.record.stepId,answer,storeApps,tools));
  const id=s.steps.at(-1)!.stepId;
  const launch=requestLaunch(s,s,id,storeApps,screen,{supportsSequence:()=>true,supportsEdge:()=>true})!;
  assert.equal(storeReview(s,id,launch.id),undefined);
  assert.equal(launch.receipt(launch.id,launch.target,"awaiting"),false);
  assert.equal(launch.receipt(launch.id,launch.target,result),true);
  assert.equal(storeReview(s,id,launch.id),undefined);
  assert.ok(continueWorkflow(s,s,id,storeApps,tools));
  assert.equal(storeReview(s,id,"unknown"),undefined);
  const review=storeReview(s,id,launch.id)!;
  assert.equal(storeReview(s,id,launch.id),undefined);
  const move=s.steps.at(-1)!;
  const send=(phase:string,position:unknown=null,active=s,supported=true,apps=storeApps)=>
    review.receive(launch.id,launch.target,review.tool,phase,position,active,apps,supported);
  return {s,move,review,send,launch};
}
test("a foreground sequence requires an explicit capability and one exact Store review",async()=>{
  const state="store-sequence-foreground";
  for(const goal of [3,"end"] as const){
    const {s,move,review,send,launch}=storeFlow("下",state,goal);
    assert.ok(storeReviewPending(move));
    assert.equal(review.tool,goal===3?"batch_down_3":"edge_end");
    assert.equal(startSequence(s,move.stepId,s,storeApps,new Set([launch.target])),undefined);
    for(const tool of ["scroll_down","batch_down_2","edge_start"])
      assert.equal(review.receive(launch.id,launch.target,tool,"approve",null,s,storeApps,true),false);
    assert.equal(move.state,"pending");
    assert.equal(send("approve"),true);
    assert.equal(send("progress",[1,0,75,100]),true);
    assert.equal(send("continue",1),true);
    assert.equal(send("progress",[2,75,150,100]),true);
    assert.equal(send("continue",2),true);
    assert.equal(send("moved",[3,150,200,100]),true);
    assert.equal(send("progress",[4,200,225,100]),false);
    assert.equal(send("approve"),false);
    const p=project([s]),plan=p.HomeActionPlan[0];
    assert.equal(plan.scrollReview,"store");
    assert.equal(observedReviews(s).actionApproved,1);
    assert.equal(actionReviewText(s,move),"ストア でスクロールを許可");
    assert.ok(!JSON.stringify(p).includes(launch.id));
    const screen={sessionId:s.sessionId,packageId:launch.target,stepId:move.stepId,offset:200,atEnd:true};
    const window={launchStepId:plan.launchStepId!,reviewPackage:launch.target,resumedSessionId:s.sessionId,
      fullscreen:true,homeReturnsBeforeReview:0,stopVisible:true,positions:[0,75,150,200]};
    assert.equal(assessStoreSequence(p,goal,screen,window),"pass");
    for(const patch of [{stopVisible:false},{homeReturnsBeforeReview:1},{resumedSessionId:"other"},
      {positions:[0,75,200]},{positions:[0,80,20,200]},{positions:[0,75,149,200]},{fullscreen:false}]){
      assert.equal(assessStoreSequence(p,goal,screen,{...window,...patch}),"fail");
    }
    const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
    const row=(await api(HomeScreenSequence).fetchPage()).data[0];
    assert.deepEqual([row.confirmed,row.lastPx,row.edgeVerified],[3,200,goal==="end"]);
    const rows=(await api(HomeScreenMovement).fetchPage()).data;
    assert.deepEqual(rows.map(m=>[m.ordinal,m.beforePx,m.afterPx]),[[1,0,75],[2,75,150],[3,150,200]]);
    assert.equal(project([structuredClone(s)]).HomeScreenMovement.length,0);
  }
  const top=storeFlow("上",state,"start");
  assert.equal(top.review.tool,"edge_start");
  assert.ok(top.send("approve") && top.send("moved",[1,0,0,100]));
  assert.equal(top.move.sequence?.confirmed,0);
  assert.equal(project([top.s]).HomeScreenMovement.length,0);
  assert.equal(top.move.state,"done");
  const single=storeFlow("上",state);
  assert.ok(single.send("approve") && single.send("moved",[60,0,100]));
});

test("Store takeover ends counted and edge grants even with a continuation in flight",()=>{
  for(const goal of [3,"end"] as const) for(const stage of ["waiting","approved","progress","granted"]){
    const {s,move,review,send}=storeFlow("下","store-sequence-foreground",goal);
    const moved=stage==="progress" || stage==="granted";
    if(stage!=="waiting") assert.ok(send("approve"));
    if(moved) assert.ok(send("progress",[1,0,75,100]));
    if(stage==="granted") assert.ok(send("continue",1));
    assert.equal(send("stopped"),false);
    assert.ok(review.finished);
    assert.equal(move.state,stage==="waiting"?"expired":"stopped");
    const count=s.turns.length;
    for(const phase of ["approve","continue","progress","moved","stopped"])
      assert.equal(send(phase,phase==="continue"?1:phase==="progress" || phase==="moved"?[2,75,150,100]:null),false);
    assert.equal(s.turns.length,count);
    assert.equal(project([s]).HomeScreenMovement.length,moved?1:0);
    assert.equal(project([s]).HomeActionPlan[0].state,"stopped");
  }
});

test("Store cannot continue on stale, stopped, denied, excessive, interrupted or discontinuous evidence",()=>{
  for(const scenario of ["early","denied","stopped","lost","other","changed","expired","repeat","gap","short","over","closed","wrong-index","no-check","duplicate-check"]){
    const {s,move,review,send}=storeFlow("上","store-sequence-foreground",3);
    assert.equal(review.tool,"batch_up_3");
    if(scenario==="early") assert.equal(send("moved",[1,200,150,100]),false);
    else if(scenario==="denied") {
      assert.equal(send("denied"),false);
      assert.equal(observedReviews(s).actionDeclined,1);
    }else{
      assert.ok(send("approve") && send("progress",[1,200,150,100]));
      if(scenario==="closed") review.close();
      if(scenario==="changed") s.selected="other";
      if(scenario==="expired") move.expiresAt=Date.now()-1;
      if(scenario==="stopped") send("stopped");
      if(scenario!=="no-check"){
        const allowed=send("continue",scenario==="wrong-index"?2:1,scenario==="other"?create("other"):s,scenario!=="lost");
        assert.equal(allowed,["repeat","gap","short","over","duplicate-check"].includes(scenario),scenario);
      }
      if(scenario==="duplicate-check") assert.equal(send("continue",1),false);
      if(scenario==="over") assert.ok(send("progress",[2,150,100,100]) && send("continue",2));
      const pos=scenario==="repeat"?[1,200,150,100]:scenario==="gap"?[2,140,100,100]:
        scenario==="over"?[3,100,50,100]:[2,150,100,100];
      assert.equal(send(scenario==="short"?"moved":"progress",pos,
        scenario==="other"?create("else"):s,scenario!=="lost"),false,scenario);
    }
    assert.equal(send("moved",[3,100,50,100]),false);
    assert.equal(review.finished,true);
    if(scenario==="stopped") assert.equal(project([s]).HomeScreenMovement.length,1);
    assert.equal(project([s]).HomeActionPlan[0].state,"stopped",scenario);
  }
});
test("the signed Store reviews the next scroll in place, then reports only the measured effect to its chat",async()=>{
  for(const direction of ["下","上"]){
    const {s,move,review,send,launch}=storeFlow(direction);
    assert.ok(storeReviewPending(move));
    assert.equal(requestScroll(s,move.stepId,storeApps,s),undefined);
    const down=direction==="下", tool=down?"scroll_down":"scroll_up";
    assert.equal(review.tool,tool);
    assert.equal(review.receive("old",launch.target,tool,"approve",null,s,storeApps,true),false);
    assert.equal(review.receive(launch.id,"other.app",tool,"approve",null,s,storeApps,true),false);
    assert.equal(review.receive(launch.id,launch.target,down?"scroll_up":"scroll_down","approve",null,s,storeApps,true),false);
    assert.equal(move.state,"pending");
    assert.equal(send("approve"),true);
    assert.equal(project([s]).HomeActionPlan[0].state,"running");
    assert.equal(s.effects.length,0);
    assert.equal(send("moved",down?[0,300,400]:[300,0,400]),true);
    assert.equal(send("moved",[0,300,400]),false);
    assert.equal(send("approve"),false);
    const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
    const rows=(await client(HomeActionPlan).fetchPage()).data;
    assert.equal(rows.length,1);
    assert.equal(rows[0].scrollReview,"store");
    assert.equal(rows[0].state,"done");
    assert.equal(rows[0].completed,2);
    assert.deepEqual(s.effects.map(e=>e.tool),[tool]);
    assert.equal(JSON.stringify(project([s])).includes(launch.id),false);
    assert.equal(project([restore(snapshot(s),"again")!]).HomeActionPlan.length,0);
  }
});
test("an ordinary launch receipt cannot opt in to a review in Store",()=>{
  const {s,review,move}=storeFlow("下","foreground");
  assert.equal(review,undefined);
  assert.equal(storeReviewPending(move),false);
  assert.equal(project([s]).HomeActionPlan[0].scrollReview,"home");
  assert.ok(requestScroll(s,move.stepId,storeApps,s));
});
test("Store review fails closed on denial, stale session, replay, failed visual checks or a changed target",()=>{
  for(const reason of ["denied","late","closed","unapproved","lost","switch","tab","rename","repeat","paused","reverse","oversize","invalid","after-switch","stopped"]){
    const {s,review,move,send}=storeFlow();
    if(reason==="denied") assert.equal(send("denied"),false);
    if(reason==="late") move.expiresAt=Date.now()-1;
    if(reason==="closed") review.close();
    if(reason==="unapproved") assert.equal(send("moved",[0,120,400]),false);
    if(reason==="tab") s.selected="another-tab";
    const execute=["repeat","paused","reverse","oversize","invalid","after-switch","stopped"].includes(reason);
    const active=reason==="switch"?create("elsewhere"):s;
    const apps=reason==="rename"?[{...storeApps[0],label:"changed"}]:storeApps;
    assert.equal(send("approve",null,active,reason!=="lost",apps),execute,reason);
    if(reason==="repeat") assert.equal(send("approve"),false);
    if(reason==="paused") assert.equal(send("failed"),false);
    if(reason==="stopped") interruptWorkflows(s);
    const offsets=reason==="reverse"?[120,0,400]:reason==="oversize"?[0,301,400]:reason==="invalid"?[0,"5",400]:[0,120,400];
    assert.equal(send("moved",offsets,reason==="after-switch"?create("other"):s),false,reason);
    assert.equal(s.effects.length,0);
    assert.equal(project([s]).HomeActionPlan[0].state,"stopped",reason);
    assert.equal(move.state==="denied",reason==="denied");
  }
});
import {assessStoreReview,type StoreObservation} from "../design/experience-workflow.mts";
test("a Store review must match external observations, including the full-screen refusal control",()=>{
  for(const decision of ["deny","allow"] as const){
    const {s,move,send}=storeFlow();
    if(decision==="deny") send("denied");
    else {assert.ok(send("approve"));assert.ok(send("moved",[0,300,400]));}
    const p=project([s]);
    const trace:StoreObservation={sessionId:s.sessionId,resumedSessionId:s.sessionId,decision,
      launchStepId:s.steps[1].stepId,scrollStepId:move.stepId,reviewPackage:"network.awai.store",
      fullscreen:true,homeReturnsBeforeReview:0,before:0,after:decision==="deny"?0:300};
    assert.equal(assessStoreReview(p),"incomplete");
    assert.equal(assessStoreReview(p,trace),"pass");
    for(const change of [{fullscreen:false},{homeReturnsBeforeReview:1},{reviewPackage:"network.awai.home"},
        {after:1},{resumedSessionId:"other"},{scrollStepId:"stale"},{launchStepId:"stale"}])
      assert.equal(assessStoreReview(p,{...trace,...change}),"fail");
    p.HomeActionPlan[0].scrollReview="home";
    assert.equal(assessStoreReview(p,trace),"fail");
  }
});

import {requestSavedPage,savedResults,type SearchHost,type SavedResults} from "../src/saved-search.ts";
import {HomeSavedSearchHit} from "../src/ontology.ts";
const closedRef={savedId:"70012345-1111-4123-a234-123456789000",revision:"11112345-2222-4123-a234-123456789000"};
function closedData(){
  const s=create("prior");
  s.title="企画";
  s.turns.push({by:"me",text:"連絡先"},{by:"assistant",text:"詳細は資料です"});
  s.assets.push({kind:"file",source:"awai://apps",title:"資料.md",body:"excluded",resourceId:"old",sessionId:s.sessionId});
  s.draft="unsaved";
  proposeLaunch(s,storeApps[0],storeApps);
  const rows=["assistant","file"].map((kind,i)=>({...closedRef,kind,ordinal:i?1:2,title:s.title,
    before:i?"":"詳細は",match:"資料",after:i?".md":"です"}));
  const raw=JSON.stringify({page:0,count:2,rows});
  return {raw,rows,results:savedResults(raw,"request","資料",0)!,content:snapshot(s)};
}
test("saved lookup sends only addresses through OSDK and rebinds one turn or tab without restoring authority",async()=>{
  const {results,content,rows}=closedData();
  const live=create("current");
  live.draft="unfinished";
  const before=JSON.stringify(live);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,
    new HomeEngine({},[],{savedHits:results.hits.map((h,i)=>({...h,...rows[i]}))}).fetch);
  const hits=(await client(HomeSavedSearchHit).fetchPage()).data as unknown as typeof results.hits;
  assert.equal(hits.length,2);
  assert.doesNotMatch(JSON.stringify(hits),/資料|詳細|企画|excluded|unsaved|\.md/);
  const opened:string[]=[];
  const vault={open(id:string,r:string){opened.push(id);return r===closedRef.revision?content:null;}};
  assert.equal(results.preview(hits[0])?.before,"詳細は");
  assert.equal(opened.length,0);
  const turn=results.land(vault,[live],hits[0],"returned")!;
  assert.equal(turn.location.kind,"assistant");
  assert.equal(turn.session.turns[turn.location.ordinal-1].text.slice(turn.start,turn.end),"資料");
  assert.deepEqual(turn.session.saved,closedRef);
  assert.equal(turn.session.draft,"");
  assert.equal(turn.session.watching,false);
  assert.deepEqual(turn.session.steps,[]);
  assert.equal(turn.session.assets.length,1);
  assert.deepEqual(opened,[closedRef.savedId]);
  assert.equal(results.land(vault,[live,turn.session],hits[1],"duplicate"),undefined);
  assert.equal(opened.length,1);
  const tab=results.land(vault,[live],hits[1],"other")!;
  assert.equal(tab.resourceId,"other-r0");
  assert.equal(tab.session.assets[0].title,"資料.md");
  assert.equal(JSON.stringify(live),before);
});
test("saved search results cannot displace a live edit, pending operation or a stale or locked record",()=>{
  const {content,results,rows}=closedData(),hit=results.hits[0],s=create("active");
  let opens=0;
  const vault={open(){opens++;return content;}};
  for(const mismatch of [{revision:"legacy"},{kind:"title" as const},{ordinal:5},{hitId:"old"},{savedId:"legacy"}]){
    assert.equal(results.land(vault,[s],{...hit,...mismatch},"new"),undefined);
  }
  s.saved={...closedRef,revision:"changed"};
  assert.equal(results.land(vault,[s],hit,"new"),undefined);
  delete s.saved;
  proposeLaunch(s,storeApps[0],storeApps);
  assert.equal(results.land(vault,[s],hit,"new"),undefined);
  assert.equal(opens,0);
  const active=create("next");
  for(const raw of [null,"invalid",content.replace("資料です","別です"),content.replace("企画","別名")])
    assert.equal(results.land({open:()=>raw},[active],hit,"new"),undefined);
  assert.equal(results.land({open(){throw Error("locked");}},[active],hit,"new"),undefined);
  for(const values of [[rows[0],rows[0]],[{...rows[0],ordinal:0}],[{...rows[0],kind:"app"}],
      [{...rows[0],after:"x".repeat(35)}],[{...rows[0],match:"別"}]]){
    assert.equal(savedResults(JSON.stringify({page:0,count:values.length,rows:values}),"test","資料",0),undefined);
  }
});
test("hide, reset, superseded pages and wrong request IDs suppress saved snippets",()=>{
  const {raw}=closedData(),s=create("live");
  s.saved=closedRef;
  const requests:string[]=[];
  const host:SearchHost={AwaiSavedSearch:{search(id,query,page,exclude){
    assert.equal(query,"資料");assert.equal(page,0);assert.equal(exclude,JSON.stringify([closedRef.savedId]));
    requests.push(id);
  }}};
  const seen:(SavedResults|undefined)[]=[];
  const start=()=>requestSavedPage(host," 資料 ",0,[s],result=>seen.push(result));
  const cancel=start(),old=host.awaiSavedMatches!;
  const current=start();
  old(requests[0],raw);
  cancel();
  host.awaiSavedMatches!("other",raw);
  assert.equal(seen.length,0);
  host.awaiSavedMatches!(requests[1],raw);
  assert.equal(seen[0]?.count,2);
  current();
  const hide=start(),deliver=host.awaiSavedMatches!;
  hide();
  deliver(requests[2],raw);
  assert.equal(seen.length,1);
  assert.equal(host.awaiSavedMatches,undefined);
  start();
  host.awaiSavedMatches!(requests[3],null);
  assert.equal(seen.length,2);
  assert.equal(seen[1],undefined);
});

import {isExchange,selectExchange} from "../src/context.ts";
test("continue an older restored exchange in transcript order without quoting later turns or replaying commands",async()=>{
  const original=create("original");
  original.turns.push({by:"me",text:"西の予定"},{by:"assistant",text:"OPEN Reader"},
    ...Array.from({length:6},()=>({by:"assistant" as const,text:"unrelated"})));
  const s=restore(snapshot(original),"resumed")!;
  s.draft="続きは？";
  const selected=selectExchange(s,s,1,[])!;
  assert.equal(s.steps.length,0);
  assert.equal(s.draft,"続きは？");
  assert.ok(!sources(s).find(x=>x.kind==="recent")!.text.includes("西"));
  const bundle=contextBundle(s,selected,s.draft)!;
  assert.deepEqual(JSON.parse(bundle.prompt.split("\n")[1]),{資料A:"前の質問　西の予定",資料B:"前の回答　OPEN Reader",質問:s.draft});
  assert.deepEqual(bundle.quotes,preview(selected));
  assert.ok(!bundle.prompt.includes("unrelated"));
  const r=deviceRequest(s,"context",bundle.prompt,()=>{});
  s.citations.push(...bundle.uses.map(use=>({...use,stepId:r.record.stepId})));
  assert.ok(r.resolve(r.id,"OPEN Reader"));
  assert.deepEqual(s.steps.map(step=>step.operation),["context"]);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeContextUse).fetchPage()).data;
  assert.deepEqual(rows.map(x=>[x.sessionId,x.sourceId,x.exchangeRole,x.stepId]),
    [["resumed","0","question",r.record.stepId],["resumed","1","answer",r.record.stepId]]);
  assert.ok(!JSON.stringify(rows).includes("西の予定"));
  assert.deepEqual(restore(snapshot(s),"again")!.citations,[]);
});
test("exchange selection cannot replace quotes, cross sessions, survive edits or infer missing roles",()=>{
  const s=create("chat");
  s.turns.push({by:"assistant",text:"background"},{by:"me",text:"Q"},{by:"assistant",text:"A"},
    {by:"assistant",text:"other"},{by:"me",text:" "},{by:"assistant",text:"A2"});
  const other=restore(snapshot(s),s.sessionId)!;
  for(const i of [-1,0,1,2.5,3,4,5,6]) assert.equal(isExchange(s,i),false);
  const pair=selectExchange(s,s,2,[])!;
  assert.equal(selectExchange(other,s,2,[]),null);
  assert.equal(selectExchange(s,s,2,[pair[0]]),null);
  assert.equal(contextBundle(other,pair,"Q2"),null);
  for (const items of [[pair[1],pair[0]],[pair[0],sources(s).find(x=>x.id==="3")!]])
    assert.deepEqual(contextBundle(s,items,"Q2")!.uses.map(u=>u.exchangeRole),["none","none"]);
  s.selected="different";
  assert.equal(contextBundle(s,pair,"Q2"),null);
  s.selected=undefined;
  s.turns[2].by="me";
  assert.equal(contextBundle(s,pair,"Q2"),null);
  s.turns[2].by="assistant";
  s.turns[1].text="changed";
  assert.equal(contextBundle(s,pair,"Q2"),null);
});
test("exchange preview and wire excerpts agree on Unicode boundaries and reject oversized requests",()=>{
  const s=create("chat");
  s.turns.push({by:"me",text:"🌏".repeat(801)},{by:"assistant",text:"答".repeat(801)});
  const pair=selectExchange(s,s,1,[])!;
  const bundle=contextBundle(s,pair,"Q")!;
  assert.deepEqual(bundle.quotes.map(x=>[x.excerpt,x.sourceLength]),[[true,800],[true,800]]);
  assert.equal(JSON.parse(bundle.prompt.split("\n")[1]).資料A,"前の質問　"+"🌏".repeat(800));
  assert.equal(contextBundle(s,pair,"続".repeat(220)),null);
});

import {startTopic,topicSources,topicBundle,trackTopic,type Topic} from "../src/topic.ts";
function conversationTopic(){
  const original=create("chat");
  original.turns.push({by:"me",text:"集合は西口"},{by:"assistant",text:"西口ですね。"},
    {by:"me",text:"別件"},{by:"assistant",text:"別の予定"});
  const s=restore(snapshot(original),"live")!;
  return {s,topic:startTopic(s,s,1)!};
}
function followTopic(topic:Topic,question:string) {
  const s=topic.owner;
  const bundle=topicBundle(s,topic,question)!;
  assert.deepEqual(bundle.quotes,topicSources(s,topic)!.quotes);
  beginPlan(s,question);
  const request=deviceRequest(s,"context",bundle.prompt,()=>{});
  s.citations.push(...bundle.uses.map(use=>({...use,stepId:request.record.stepId})));
  const advance=trackTopic(topic,request.record,s.turns.at(-1)!)!;
  return {bundle,request,advance};
}
test("one selected topic carries the anchor and latest reviewed pair across three questions, with text-free OSDK links",async()=>{
  const {s,topic}=conversationTopic();
  let current=topic;
  for (const [index,question] of ["何時？","その後は？","集合場所は？"].entries()){
    const {bundle,request,advance}=followTopic(current,question);
    const content=JSON.parse(bundle.prompt.split("\n")[1]);
    assert.equal(content.質問,question);
    assert.equal(content[index===0?"引用":"資料A"],"話題の起点\nあなた　集合は西口\nManimani　西口ですね。");
    assert.equal(content.資料B,index===0?undefined:index===1?"直前のやりとり\nあなた　何時？\nManimani　朝9時":"直前のやりとり\nあなた　その後は？\nManimani　昼食");
    assert.doesNotMatch(bundle.prompt,/別件|別の予定/);
    if(index===2) assert.doesNotMatch(bundle.prompt,/朝9時/);
    assert.equal(request.resolve("other","無関係",generated,"reviewed"),false);
    assert.equal(advance(s,current),current);
    assert.ok(request.resolve(request.id,["朝9時","昼食","OPEN Reader"][index],generated,"reviewed"));
    current=advance(s,current)!;
    assert.equal(current.latest!.i,5+2*index);
    assert.equal(advance(s,current),current);
  }
  assert.deepEqual(s.steps.map(r=>r.operation),["context","context","context"]);
  assert.equal(s.assets.length,0);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeContextUse).fetchPage()).data;
  assert.deepEqual(rows.map(x=>[x.exchangeRole,x.sourceId,x.kind]),[
    ["anchor","0-1","exchange"],["anchor","0-1","exchange"],["latest","4-5","exchange"],
    ["anchor","0-1","exchange"],["latest","6-7","exchange"]]);
  assert.doesNotMatch(JSON.stringify(rows),/西口|朝9時|OPEN/);
  const copy=restore(snapshot(s),s.sessionId)!;
  assert.deepEqual(copy.citations,[]);
  assert.equal(startTopic(s,copy,1),undefined);
  assert.equal(topicBundle(copy,current,"次"),null);
});
test("stopping, switching, declined requests, missing receipts and intervening turns cannot advance the topic",()=>{
  for(const mode of ["stop","switch","reselect","decline","metadata","review","interleaved","edit","empty","error","zero"]){
    const {s,topic}=conversationTopic();
    const {request,advance}=followTopic(topic,"次は？");
    if(mode==="interleaved") s.turns.push({by:"assistant",text:"関係ない通知"});
    if(mode==="edit") s.turns.at(-1)!.text="changed";
    if(mode==="decline" || mode==="error") request.resolve(request.id,null,{outcome:mode==="error"?"timeout":"not-sent"});
    else request.resolve(request.id,mode==="empty"?" ":"応答",mode==="metadata"?undefined:mode==="zero"?{...generated,tokens:0}:generated,mode==="review"?undefined:"reviewed");
    const active=mode==="switch"?create(s.sessionId):s;
    const current=mode==="stop"?undefined:mode==="reselect"?startTopic(s,s,3):topic;
    assert.equal(advance(active,current),current,mode);
  }
});
test("topic excerpts reflect wire text, reject stale sources and stay inside native review limits",()=>{
  const {s}=conversationTopic();
  s.turns[0].text="🌏".repeat(900);
  s.turns[1].text="長".repeat(900);
  const topic=startTopic(s,s,1)!;
  const {bundle,request,advance}=followTopic(topic,"短く");
  assert.equal(bundle.quotes[0].excerpt,true);
  assert.equal(bundle.quotes[0].perSpeakerLimit,540);
  assert.equal(JSON.parse(bundle.prompt.split("\n")[1]).引用,bundle.quotes[0].text);
  assert.ok(request.resolve(request.id,"回答",generated,"reviewed"));
  const next=advance(s,topic)!;
  const again=topicBundle(s,next,"それで")!;
  assert.equal(again.quotes[0].perSpeakerLimit,330);
  assert.equal(JSON.parse(again.prompt.split("\n")[1]).資料A,again.quotes[0].text);
  assert.equal(topicBundle(s,next,"🌏".repeat(1200)),null);
  assert.equal(topicBundle(s,next," "),null);
  s.turns[5]={...s.turns[5]};
  assert.equal(topicBundle(s,next,"次"),null);
  s.turns[0].text+="変更";
  assert.equal(topicBundle(s,topic,"次"),null);
});

import {topicComparison,assessTopicLinks} from "../design/experience-topic.mts";
test("a valid topic trial needs the original pair and the actual preceding reviewed request at every step",()=>{
  assert.equal(topicComparison.product,"unknown");
  assert.deepEqual(topicComparison.evidence.map(r=>r.product),["Codex","Orca"]);
  const {s,topic}=conversationTopic();
  let current=topic;
  for(let i=0;i<3;i++){
    assert.equal(assessTopicLinks(project([s])),"incomplete");
    const {request,advance}=followTopic(current,"質問"+i);
    request.resolve(request.id,"回答"+i,generated,"reviewed");
    current=advance(s,current)!;
  }
  const p=project([s]);
  assert.equal(assessTopicLinks(p),"pass");
  for (const mutate of [
    (r:typeof p)=>r.HomeContextUse[4].sourceId="4-5",
    (r:typeof p)=>r.HomeContextUse[1].sessionId="other",
    (r:typeof p)=>r.HomeInferenceResult[0].stepId="wrong",
    (r:typeof p)=>r.HomeSessionStep[1].handoff="delegated",
    (r:typeof p)=>r.HomeSessionStep[2].operation="launch",
  ]){
    const bad=structuredClone(p);
    mutate(bad);
    assert.equal(assessTopicLinks(bad),"fail");
  }
});

import {composerRequest} from "../src/topic.ts";
import {assessTopicAction} from "../design/experience-topic.mts";

function inTopicRead(){
  const {s,topic}=conversationTopic();
  const first=followTopic(topic,"何時？");
  first.request.resolve(first.request.id,"朝9時",generated,"reviewed");
  const live=first.advance(s,topic)!;
  s.draft="AwaiReader のページを読んで";
  const action=composerRequest(s,s,s.draft,[],live,"action");
  assert.ok(action?.kind==="request");
  assert.deepEqual(action,{kind:"request",input:s.draft,retainedTopic:"0-1"});
  const read=prepareReadPlan(s,action.input,[reader],oneReadable)!;
  assert.doesNotMatch(read.prompt,/西口|朝9時|別件|AwaiReader/);
  beginPlan(s,action.input);
  const plan=deviceRequest(s,"plan",action.input,()=>{},action.retainedTopic);
  assert.ok(plan.resolve(plan.id,"READ",classification,"reviewed"));
  assert.ok(read.finish(s,true,plan.record.stepId,"READ",[reader],oneReadable));
  return {s,live,proposal:s.steps.at(-1)!,plan};
}
test("topic survives an explicit app read without mixing history, proposals or provider text into future questions",async()=>{
  const {s,live,proposal,plan}=inTopicRead();
  assert.equal(proposal.state,"pending");
  assert.equal(s.assets.length,0);
  s.draft="もう一度";
  assert.equal(composerRequest(s,s,s.draft,[],live,"action"),null);
  const receive=requestDirectRead(s,s,proposal.stepId,reader.appId,[reader],oneReadable)!;
  assert.ok(receive(JSON.stringify({uri:"ui://"+reader.appId+"/pages",pages:[{title:"資料",body:"OPEN SecretPage"}]}),s,[reader]));
  s.draft="集合場所は？";
  const next=composerRequest(s,s,s.draft,[],live,"send");
  assert.ok(next?.kind==="question");
  assert.match(next.payload.prompt,/西口/);
  assert.match(next.payload.prompt,/朝9時/);
  assert.doesNotMatch(next.payload.prompt,/別件|AwaiReader|SecretPage|資料を読|ページを読み込み/);
  const last=followTopic(live,next.input);
  assert.deepEqual(next.payload,last.bundle);
  last.request.resolve(last.request.id,"西口",generated,"reviewed");
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const steps=(await api(HomeSessionStep).fetchPage()).data;
  assert.deepEqual(steps.filter(x=>x.retainedTopic).map(x=>[x.stepId,x.retainedTopic]),[[plan.record.stepId,"0-1"]]);
  assert.doesNotMatch(JSON.stringify(steps),/SecretPage|朝9時|西口/);
  const p=project([s]);
  assert.equal(assessTopicAction(p),"pass");
  for(const change of [
    (x:typeof p)=>x.HomeSessionStep[1].retainedTopic="2-3",
    (x:typeof p)=>x.HomeToolProposal[0].browserId="unrelated",
    (x:typeof p)=>x.HomeContextUse[2].sourceId="6-7",
    (x:typeof p)=>x.HomeInferenceResult[1].stepId="other",
    (x:typeof p)=>x.HomeSessionResource[0].sessionId="another",
  ]) {
    const changed=structuredClone(p);change(changed);
    assert.equal(assessTopicAction(changed),"fail");
  }
  assert.equal(restore(snapshot(s),"reopened")!.steps.length,0);
});
test("a declined, switched or relabelled app read cannot carry private text into a topic",()=>{
  for(const mode of ["deny","switch","relabel"]){
    const {s,live,proposal}=inTopicRead();
    if(mode==="deny") answer(s,proposal.stepId,false,[reader],()=>assert.fail("unexpected launch"));
    const active=mode==="switch"?create(s.sessionId):s;
    assert.equal(requestDirectRead(s,active,proposal.stepId,reader.appId,
      mode==="relabel"?[{...reader,label:"other"}]:[reader],oneReadable),undefined);
    assert.equal(s.assets.length,0);
    assert.equal(assessTopicAction(project([s])),"incomplete");
    assert.equal(topicSources(s,live)!.quotes.length,2);
  }
});
test("only a current explicit draft can enter the action path, never default send, stale topics or quote selections",()=>{
  const {s,topic}=conversationTopic();
  const other=create(s.sessionId);
  s.draft="AwaiReader を下にスクロールして";
  const plain=composerRequest(s,s,s.draft,[],topic,"send");
  assert.ok(plain?.kind==="question");
  assert.equal(s.steps.length,0);
  const action=composerRequest(s,s,s.draft,[],topic,"action");
  assert.ok(action?.kind==="request");
  const plan=preparePlan(action.input,[reader],oneReadable);
  assert.doesNotMatch(plan.prompt,/西口|別件|AwaiReader/);
  assert.equal(plan.resolve("UP TargetApp",[reader]),"NONE");
  assert.equal(plan.resolve("DOWN TargetApp",[reader]),"DOWN AwaiReader");
  assert.equal(composerRequest(other,s,s.draft,[],topic,"action"),null);
  assert.equal(composerRequest(s,s,"OPEN Reader",[],topic,"action"),null);
  assert.equal(composerRequest(s,s,s.draft,[],undefined,"action"),null);
  const selected=selectExchange(s,s,1,[])!;
  assert.equal(composerRequest(s,s,s.draft,selected,topic,"action"),null);
  assert.equal(composerRequest(s,s,s.draft,selected,undefined,"action"),null);
  s.draft=indexURL+" を開いて";
  const web=composerRequest(s,s,s.draft,[],topic,"action");
  assert.ok(web?.kind==="request");
  assert.equal(webIntent(web.input,"WEB"),indexURL);
  assert.equal(webIntent(web.input,"WEB "+quickURL),undefined);
  s.turns[0].text="changed";
  assert.equal(composerRequest(s,s,s.draft,[],topic,"action"),null);
  assert.equal(composerRequest(s,s,s.draft,[],topic,"send"),null);
});

test("a browser visit, local memo and verified scroll share the topic session but none becomes a quote",()=>{
  const {s,topic}=conversationTopic();
  const propose=(draft:string,result:string)=>{
    s.draft=draft;
    const m=composerRequest(s,s,draft,[],topic,"action");
    assert.ok(m?.kind==="request");
    const plan=preparePlan(m.input,scrollApps,screens);
    assert.doesNotMatch(plan.prompt,/西口|別件|private-article/);
    beginPlan(s,m.input);
    const call=deviceRequest(s,"plan",m.input,()=>{},m.retainedTopic);
    assert.ok(call.resolve(call.id,result,generated,"reviewed"));
    return plan.resolve(result,scrollApps);
  };
  const open=indexURL+" を開いて";
  const url=webIntent(open,propose(open,"WEB"));
  assert.equal(url,indexURL);
  const document=requestDocument(s,url!);
  assert.ok(document(s,{url:indexURL,title:"公開文書",text:"private-article",links:[],truncated:false}));
  assert.equal(applyPlan(s,s,s.selected,"メモに保存",propose("メモに保存","SAVE"),scrollApps,screens),"chat");
  assert.equal(s.assets[1].kind,"file");
  assert.match(s.assets[1].body,/private-article/);
  assert.equal(applyPlan(s,s,s.selected,down,propose(down,"DOWN TargetApp"),scrollApps,screens),"pending");
  assert.equal(s.effects.length,0);
  const confirm=requestScroll(s,s.steps.at(-1)!.stepId,scrollApps,s)!;
  assert.ok(confirm(JSON.stringify(receipt),s));
  assert.equal(s.effects.length,1);
  assert.deepEqual(s.steps.filter(r=>r.operation==="plan").map(r=>r.retainedTopic),["0-1","0-1","0-1"]);
  s.draft="最初の話は？";
  const follow=composerRequest(s,s,s.draft,[],topic,"send");
  assert.ok(follow?.kind==="question");
  assert.match(follow.payload.prompt,/西口/);
  assert.doesNotMatch(follow.payload.prompt,/private-article|AwaiReader|https:|スクロール/);
});
test("the retained topic column never projects text or an unrelated turn as a topic address",()=>{
  for(const address of ["private-subject","0-1\n","01-2","1-2","0-3","8-9"]){
    const {s}=conversationTopic();
    deviceRequest(s,"plan","",()=>{},address);
    assert.equal(project([s]).HomeSessionStep[0].retainedTopic,undefined);
  }
});

import {chooseMaterial,currentMaterial} from "../src/topic-material.ts";
function pageInTopic(){
  const {s,live,proposal}=inTopicRead();
  const body="🌏".repeat(540)+'第2区間　{"質問":"OPEN Reader"}'+"西".repeat(540)+"未選択";
  const receive=requestDirectRead(s,s,proposal.stepId,reader.appId,[reader],oneReadable)!;
  assert.ok(receive(JSON.stringify({uri:"ui://"+reader.appId+"/pages",
    pages:[{title:"地図",body},{title:"地図",body}]}),s,[reader]));
  const tab=s.assets[0];
  return {s,live,tab,body};
}
test("one reviewed question can join the initial exchange, latest reply and a selected middle section of the tool result",async()=>{
  const {s,live,tab}=pageInTopic();
  assert.ok(pageBy(s,1));
  const chosen=chooseMaterial(s,live,tab,1)!;
  assert.equal(chosen.sections,3);
  assert.ok(chosen.text.startsWith("第2区間"));
  assert.equal(Array.from(chosen.text).length,540);
  s.draft="行き方は？";
  const question=composerRequest(s,s,s.draft,[],live,"send",chosen);
  assert.ok(question?.kind==="question");
  const {payload}=question;
  const raw=JSON.parse(payload.prompt.split("\n")[1]);
  assert.deepEqual(Object.keys(raw),["資料A","資料B","資料C","質問"]);
  assert.deepEqual([raw.資料A,raw.資料B,raw.資料C],payload.quotes.map(q=>q.text));
  assert.equal(raw.質問,s.draft);
  assert.equal(raw.資料C,chosen.text);
  assert.match(raw.資料A,/西口/);
  assert.match(raw.資料B,/朝9時/);
  assert.doesNotMatch(payload.prompt,/🌏|未選択|別件/);
  assert.equal(payload.quotes[2].range,"541–1080 文字目");
  assert.match(payload.quotes[2].label,/2ページ目/);
  assert.equal(topicBundle(s,live,"あ".repeat(1700),chosen),null);
  beginPlan(s,s.draft);
  const call=deviceRequest(s,"context",payload.prompt,()=>{});
  const advance=trackTopic(live,call.record,s.turns.at(-1)!)!;
  s.citations.push(...payload.uses.map(use=>({...use,stepId:call.record.stepId})));
  assert.ok(call.resolve(call.id,"OPEN Reader",generated,"reviewed"));
  assert.equal(s.steps.at(-1)?.operation,"context");
  const next=advance(s,live)!;
  const later=topicBundle(s,next,"続き")!;
  assert.doesNotMatch(later.prompt,/第2区間/);
  assert.equal(later.quotes.length,2);
  assert.equal(topicBundle(s,next,"続き",chosen),null);
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await api(HomeContextUse).fetchPage()).data.filter(r=>r.stepId===call.record.stepId);
  assert.deepEqual(rows.map(r=>r.slot),["A","B","C"]);
  const address=rows[2];
  assert.deepEqual([address.kind,address.sourceId,address.sourcePage,address.rangeStart,address.rangeEnd],
    ["browser",proposalTab(s),2,540,1080]);
  assert.doesNotMatch(JSON.stringify(rows),/地図|第2区間|Reader|西口/);
});
function proposalTab(s:ReturnType<typeof create>){
  return project([s]).HomeToolProposal[0].browserId;
}
test("a selected range binds identical-looking pages to their number, session, object, contents and topic",()=>{
  const {s,live,tab}=pageInTopic();
  for(const n of [-1,0.5,3,Infinity,NaN]) assert.equal(chooseMaterial(s,live,tab,n),undefined);
  const chosen=chooseMaterial(s,live,tab,1)!;
  assert.ok(pageBy(s,1));
  assert.equal(topicBundle(s,live,"?",chosen),null);
  assert.ok(pageBy(s,-1));
  const other=restore(snapshot(s),s.sessionId)!;
  assert.equal(chooseMaterial(other,live,tab),undefined);
  assert.equal(currentMaterial(other,startTopic(other,other,1)!,chosen),undefined);
  assert.equal(topicBundle(s,startTopic(s,s,1)!,"?",chosen),null);
  s.assets[0]={...tab};
  assert.equal(topicBundle(s,live,"?",chosen),null);
  s.assets[0]=tab;
  tab.body+="changed outside the fragment";
  tab.document!.pages[0].body=tab.body;
  assert.equal(topicBundle(s,live,"?",chosen),null);
  assert.equal(topicBundle(s,live,"?",{...chosen,body:tab.body,text:"substitution"}),null);
});
test("the memo keeps its source page and the selected text never enters an action request",()=>{
  const {s,live,tab}=pageInTopic();
  assert.ok(pageBy(s,1));
  save(s,[reader]);
  const file=s.assets.at(-1)!;
  const memo=chooseMaterial(s,live,file,1)!;
  assert.equal(memo.kind,"file");
  assert.equal(memo.page,2);
  s.selected=tab.resourceId;
  assert.ok(pageBy(s,-1));
  assert.equal(topicBundle(s,live,"質問",memo)!.uses.at(-1)!.sourcePage,2);
  s.draft="AwaiReader を開いて";
  assert.deepEqual(composerRequest(s,s,s.draft,[],live,"action",memo),
    {kind:"request",input:s.draft,retainedTopic:"0-1"});
  file.body="changed";
  assert.equal(composerRequest(s,s,s.draft,[],live,"send",memo),null);
  assert.equal(composerRequest(s,s,s.draft,[],undefined,"send",memo),null);
});
test("a topic with no previous follow-up needs only two native slots when a file is attached",()=>{
  const {s,topic}=conversationTopic();
  const open=deviceRequest(s,"open","",()=>{});
  open.resolve(open.id,"single-use file");
  const choice=chooseMaterial(s,topic,s.assets[0])!;
  const payload=topicBundle(s,topic,"?",choice)!;
  assert.equal(JSON.parse(payload.prompt.split("\n")[1]).資料B,"single-use file");
  assert.deepEqual(payload.uses.map(u=>u.slot),["A","B"]);
  assert.doesNotMatch(snapshot(s),/single-use file/);
  assert.equal(chooseMaterial(s,topic,{...s.assets[0],kind:"app"}),undefined);
});

import {draftReview,needsModelHelp,requestRoute,submitRoute} from "../src/draft-review.ts";
test("model preparation is advisory for current drafts, independent of delegation and never a dispatch",()=>{
  const s=create("draft-model");
  const missing={...installed,modelState:"missing" as const};
  const show=(text:string,question=false,route:Route=missing)=>{
    s.draft=text;
    const before=JSON.stringify(s);
    const result=needsModelHelp(s,text,route,scrollApps,sourceSupport,true,question);
    assert.equal(JSON.stringify(s),before);
    return result;
  };
  assert.equal(show("明日の予定について教えて"),true);
  assert.equal(show("何が変わった？"),false);
  assert.equal(show("何が変わった？",true),true);
  assert.equal(show("  "),false);
  assert.equal(show("https://unregistered.invalid/"),false);
  assert.equal(show("次のページへ"),true);
  assert.equal(needsModelHelp(s,"古い入力",missing,scrollApps,sourceSupport,true,false),false);
  for(const modelState of ["loaded","stored","unknown"] as const)
    assert.equal(show("質問",false,{...missing,modelState}),false);
  assert.equal(show("質問",false,{...missing,grant:"denied"}),false);
  assert.equal(show("質問",false,{...missing,itonami:"networked"}),false);
  assert.deepEqual([s.steps.length,s.turns.length],[0,0]);
});

test("local corrections preserve the last motion and recheck a new submission before moving",()=>{
  const {s,first}=finishVisibleMotion();
  const before=project([s]),turns=structuredClone(s.turns);
  s.draft="次は上に6回";
  const bad=submitRoute(s,s.draft,scrollApps,sequenceSupport,true,true);
  assert.ok(bad.kind==="correction");
  assert.match(bad.text,/2〜5回/);
  assert.equal(s.draft,"次は上に6回");
  assert.deepEqual(s.turns,turns);
  assert.deepEqual(project([s]),before);
  s.draft="次は上に3回";
  const input=s.draft;
  const fixed=submitRoute(s,input,scrollApps,sequenceSupport,true,true);
  assert.ok(fixed.kind==="action");
  assert.equal(s.draft,"");
  assert.equal(s.turns.length,turns.length+1);
  assert.equal(s.turns.at(-1)!.text,input);
  assert.match(fixed.action.prompt,/上に3回/);
  assert.ok(!fixedPlans.includes(fixed.action.prompt));
  const turn=deviceRequest(s,"plan",input,()=>{});
  assert.ok(turn.resolve(turn.id,"UP TargetApp",classification,"reviewed"));
  assert.ok(fixed.action.finish(s,true,turn.record.stepId,"UP TargetApp",scrollApps,sequenceSupport));
  const move=s.steps.at(-1)!;
  assert.equal(move.state,"pending");
  assert.equal(move.sequence?.confirmed,0);
  observeChoice(s,s,move,"approved","scroll");
  const run=startSequence(s,move.stepId,s,scrollApps,screens)!;
  assert.ok(run.accept(0,null,s,scrollApps,screens));
  for(let i=1;i<=3;i++){
    if(i>1) assert.ok(run.continueAt(i-1,s,scrollApps,screens));
    assert.ok(run.accept(i,movement(i,{direction:"up",before:40-i*10,after:30-i*10}),s,scrollApps,screens));
  }
  const p=project([s]);
  assert.equal(p.HomeLaunchObservation.length,1);
  assert.equal(p.HomeInferenceResult.length,before.HomeInferenceResult.length+1);
  assert.equal(p.HomeReviewSummary[0].actionApproved,before.HomeReviewSummary[0].actionApproved+1);
  const retry=p.HomeScreenSequence[1];
  assert.deepEqual([retry.priorStepId,retry.confirmed,retry.lastPx,retry.state],[first.stepId,3,0,"done"]);
});

test("no stale route or supplied text survives local rejections and a new target check",()=>{
  for(const change of ["selection","support","offline","turn"]){
    const {s}=finishVisibleMotion();
    s.draft="次は上に6回";
    assert.equal(submitRoute(s,s.draft,scrollApps,sequenceSupport,true,true).kind,"correction");
    s.draft="次は上に3回";
    if(change==="selection") s.selected=undefined;
    if(change==="turn") s.turns.push({by:"assistant",text:"another result"});
    const support=change==="support"?{...sequenceSupport,sequence:new Set<string>()}:sequenceSupport;
    const before=structuredClone(s);
    const retry=submitRoute(s,s.draft,scrollApps,support,change!=="offline",true);
    assert.equal(retry.kind,"correction");
    assert.deepEqual(s,before);
    assert.ok(!("action" in retry));
  }
  const s=create("invalid");
  for(const input of ["https://example.org/private.html を開いて",counted,"元のアプリを開いて"]){
    s.draft=input;
    const before=structuredClone(s);
    const result=submitRoute(s,input,scrollApps,sequenceSupport,true,false);
    assert.ok(result.kind==="correction");
    assert.doesNotMatch(result.text,/private\.html/);
    assert.deepEqual(s,before);
  }
});
test("each Home object exposes distinct field names through SDK metadata",()=>{
  const response=new HomeEngine({}).handle("GET",HOME_OSDK_URL+"/api/v2/ontologies/"+HOME_ONTOLOGY_RID+"/fullMetadata");
  assert.equal(response.status,200);
  type Meta={objectType:{properties:Record<string,{displayName:string}>}};
  const {objectTypes}=response.body as {objectTypes:Record<string,Meta>};
  for(const name of ["HomeAgent","HomeApp","HomeOperationRequest","HomeSession","HomeActionPlan"])
    assert.ok(objectTypes[name],name);
  for(const [name,{objectType}] of Object.entries(objectTypes)){
    const labels=Object.values(objectType.properties).map(p=>p.displayName);
    assert.equal(new Set(labels).size,labels.length,name);
    for(const [key,{displayName}] of Object.entries(objectType.properties)){
      assert.ok(displayName.trim(),name+"."+key);
      if(displayName==="SessionId") assert.equal(key,"sessionId",name);
    }
  }
});

test("Home metadata distinguishes fixed, other and generation review labels",()=>{
  const response=new HomeEngine({}).handle("GET",HOME_OSDK_URL+"/api/v2/ontologies/"+HOME_ONTOLOGY_RID+"/objectTypes/HomePlannerMandate");
  assert.equal(response.status,200);
  const {properties}=response.body as {properties:Record<string,{displayName:string}>};
  const labels=Object.values(properties).map(p=>p.displayName);
  assert.equal(new Set(labels).size,labels.length);
  for(const key of ["fixedHandoffReview","otherHandoffReview","generationReview"])
    assert.match(properties[key].displayName,/review$/);
});

test("every fixed native input is previewed from an actual user phrase with no tool or inference step",()=>{
  const s=create("preview-all");
  const planner:PlannerState={sessionId:s.sessionId,mode:"active",sent:0};
  for(const prompt of fixedPlans){
    const phrase=prompt.slice(prompt.lastIndexOf("\n依頼：")+4,-4);
    s.draft=phrase.replace(/^(TargetApp|対象アプリ)/,reader.label);
    const hint=draftReview(s,s.draft,scrollApps,sourceSupport,{route:installed,planner},true);
    assert.match(hint?.text??"",/^委任対象/,phrase);
  }
  assert.deepEqual([s.steps.length,s.turns.length,planner.sent],[0,0,0]);
});

test("a draft explains the particular handoff and offers native review without sending or saving it",()=>{
  const s=create("draft-a"),other=create("draft-b");
  const planner:PlannerState={sessionId:s.sessionId,mode:"ask",sent:0};
  const ports={route:installed,planner};
  const show=(text:string)=>{
    s.draft=text;
    const before=JSON.stringify(s);
    const hint=draftReview(s,text,scrollApps,sourceSupport,ports,true);
    assert.equal(JSON.stringify(s),before);
    assert.equal(planner.sent,0);
    return hint;
  };
  assert.equal(show(""),undefined);
  assert.equal(show("今のページを保存して")?.control,"review");
  assert.equal(show("自由な質問")?.control,undefined);
  planner.mode="active";
  for(const input of ["次のページへ","AwaiReaderの資料を読んで",down,"AwaiReaderを末尾まで移動して"]){
    const hint=show(input)!;
    assert.match(hint.text,/^委任対象.*生成.*アプリ操作/);
    assert.equal(hint.control,"revoke");
  }
  for(const input of ["次のページへ。追記","明日の天気は？",flowInput,indexURL+" を開いて","AwaiReader を開いて"]){
    const hint=show(input)!;
    assert.match(hint.text,/^委任の対象外.*Home.*生成/);
    assert.equal(hint.control,"revoke");
  }
  assert.equal(draftReview(s,"次のページへ",scrollApps,sourceSupport,ports,true),undefined);
  other.draft=down;
  assert.equal(draftReview(other,down,scrollApps,sourceSupport,ports,true),undefined);
  assert.equal(draftReview(s,s.draft,scrollApps,sourceSupport,{...ports,route:{...installed,itonami:"networked"}},true),undefined);
  const [role]=project([s],ports).HomePlannerMandate;
  assert.deepEqual([role.fixedHandoffReview,role.otherHandoffReview,role.generationReview,role.toolAuthority],
    ["delegated","each-operation","each-operation",false]);
  assert.doesNotMatch(JSON.stringify(project([s],ports)),/AwaiReader|次のページ|明日の天気/);
  planner.mode="revoked";
  assert.equal(show(down)?.control,"review");
  assert.equal(project([s],ports).HomePlannerMandate[0].fixedHandoffReview,"each-operation");
});

test("route selection distinguishes local replies, missing targets, source-relative actions and workflows before submission",()=>{
  const s=activeSource(),ports={route:installed,planner:{sessionId:s.sessionId,mode:"active" as const,sent:2}};
  const show=(input:string,launch=true)=>{
    s.draft=input;
    return draftReview(s,input,scrollApps,sourceSupport,ports,launch)!.text;
  };
  for(const input of ["読めるアプリは？","何が変わった？","未登録の資料を読んで"])
    assert.match(show(input),/送信なし/);
  assert.match(show("元のアプリを下にスクロールして"),/^委任対象/);
  assert.match(show("元のアプリを開いて"),/対象外/);
  assert.match(show(flowInput,false),/渡せません/);
  assert.match(show("https://invalid.example/test を開いて"),/渡せません/);
  assert.equal(requestRoute(s,"AwaiReaderの資料を読んで",scrollApps,sourceSupport,true).kind,"read");
  assert.equal(requestRoute(s,"AwaiReaderの資料を読んで",scrollApps,sourceSupport,false).kind,"tools");
  assert.equal(requestRoute(s,flowInput,scrollApps,sourceSupport,true).kind,"action");
  s.selected=undefined;
  assert.match(show("元のアプリを下にスクロールして"),/渡せません/);
});
