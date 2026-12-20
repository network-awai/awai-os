import {test} from "node:test";
import assert from "node:assert/strict";
import {createClient} from "@osdk/client";
import {HOME_OSDK_URL,HOME_ONTOLOGY_RID,HomeEngine} from "../src/engine.ts";
import {HomeBrowserTarget} from "../src/ontology.ts";
import {create,ask,pageBy,project,requestDocument,turnResource,type Session,type Asset} from "../src/session.ts";
import {applyPlan} from "../src/manimani.ts";
import {snapshot,restore,storeSession,type Vault} from "../src/snapshot.ts";
import {assessWebHistory,webHistoryComparison} from "../design/experience-web-history.mts";

const root="https://apps.extensions.modelcontextprotocol.io/api/";
const index=root+"index.html",quick=root+"documents/quickstart.html",other=root+"other.html";
const page=(url:string)=>({title:"同じ見出し",url,text:"PRIVATE_TEXT",truncated:false,
  links:url===index?[quick,other].map(url=>({url,title:"同じリンク"})):[]});
function open(s:Session,url:string,parent?:Asset){
  assert.ok(requestDocument(s,url,parent)(s,page(url)));
  return s.assets.at(-1)!;
}
function setup(){
  const s=create("fixture"),a=open(s,index),b=open(s,quick,a);
  return {s,a,b};
}
test("OSDK exposes tab neighbors without document contents and legacy snapshots never infer visits",async()=>{
  const {s,a,b}=setup();
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeBrowserTarget).fetchPage()).data;
  assert.equal(rows.length,1);
  assert.equal(rows[0].browserId,b.resourceId);
  assert.equal(rows[0].previousBrowserId,a.resourceId);
  assert.equal(rows[0].previousRestored,false);
  assert.equal(rows[0].nextBrowserId,undefined);
  assert.doesNotMatch(JSON.stringify(project([s]).HomeBrowserTarget),/PRIVATE_TEXT|https:|同じ/);
  const {webVisits,...legacy}=JSON.parse(snapshot(s));
  assert.deepEqual(webVisits,[[0,1,true]]);
  const saved=JSON.stringify(legacy);
  assert.doesNotMatch(saved,/previousBrowserId|nextBrowserId/);
  const restored=restore(saved,s.sessionId)!;
  assert.equal(restored.assets.length,2);
  assert.equal(pageBy(restored,-1),false);
  assert.ok(pageBy(s,-1));
  const current=project([s]).HomeBrowserTarget[0];
  assert.ok("nextBrowserId" in current);
  assert.equal(current.nextBrowserId,b.resourceId);
});

test("saving through the vault keeps the chosen branch across filtering, rename, reopen and update",async()=>{
  const s=create("original");
  s.assets.push({sessionId:s.sessionId,resourceId:"device",kind:"file",source:"Android Documents",title:"private",body:"localonly"});
  const parent=open(s,index);
  const older=open(s,quick,parent);
  s.selected=parent.resourceId;
  const newer=open(s,quick,parent);
  open(s,index);
  s.selected=older.resourceId;
  assert.ok(pageBy(s,-1)); // Prefer the older of two indistinguishable destinations.
  s.draft="draftonly";s.watching=true;
  let raw="",revision=0;
  const vault:Vault={
    put(id,expected,data){
      if(id!==(revision?"saved":"") || expected!==(revision?String(revision):"")) return null;
      raw=data;
      return JSON.stringify({savedId:"saved",revision:String(++revision)});
    },
    open:(id,r)=>id==="saved" && r===String(revision)?raw:null,
    summaries:()=>null,remove:()=>false
  };
  assert.ok(storeSession(vault,s,"  renamed  "));
  assert.deepEqual(JSON.parse(raw).webVisits,[[0,1,true],[0,2,false]]);
  assert.doesNotMatch(raw,/original-r|draftonly|localonly|previousBrowserId|nextBrowserId|previousRestored|nextRestored/);
  const r=restore(vault.open("saved","1"),"resumed")!;
  r.saved={savedId:"saved",revision:"1"};
  assert.equal(r.title,"renamed");assert.equal(r.selected,"resumed-r0");
  assert.equal(r.watching,false);assert.equal(r.draft,"");assert.equal(r.steps.length,0);
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[r]).fetch);
  const [row]=(await client(HomeBrowserTarget).fetchPage()).data;
  assert.equal(row.nextRestored,true);
  assert.equal(row.nextBrowserId,"resumed-r1");
  assert.equal(row.previousRestored,undefined);
  assert.equal(applyPlan(r,r,r.selected,"次のページへ","NEXT",[]),"chat");
  assert.equal(r.selected,"resumed-r1");
  ask(r,"前のページへ",[],[]);
  assert.equal(r.selected,"resumed-r0");
  r.selected="resumed-r2";assert.ok(pageBy(r,-1));
  assert.deepEqual(r.steps.map(x=>x.operation),["browse","browse","browse"]);
  assert.equal(r.assets.length,4);
  assert.equal(storeSession(vault,r,"ignored",{savedId:"saved",revision:"stale"}),false);
  assert.equal(r.title,"renamed");
  assert.ok(storeSession(vault,r,"updated",{savedId:"saved",revision:"1"}));
  assert.deepEqual(JSON.parse(raw).webVisits,[[0,1,false],[0,2,true]]);
  const again=restore(vault.open("saved","2"),"again")!;
  assert.ok(pageBy(again,1));
  assert.equal(again.selected,"again-r2");
  assert.ok(pageBy(s,1));
  assert.equal(s.selected,older.resourceId);
  assert.notEqual(s.selected,newer.resourceId);
});

test("new links after restore have separate provenance from a restored parent link",()=>{
  const {s,b}=setup();
  b.web!.links.push({url:other,title:"more"});
  const reopened=restore(snapshot(s),"second")!;
  open(reopened,other,reopened.assets[1]);
  assert.ok(pageBy(reopened,-1));
  const [row]=project([reopened]).HomeBrowserTarget;
  assert.ok("previousRestored" in row && "nextRestored" in row);
  assert.equal(row.previousRestored,true);
  assert.equal(row.nextRestored,false);
  const third=restore(snapshot(reopened),"third")!;
  assert.ok(pageBy(third,-1));assert.ok(pageBy(third,1));assert.ok(pageBy(third,1));
  assert.equal(third.selected,"third-r2");
});

test("reject ambiguous, cyclic, disconnected and malformed saved trails as a whole",()=>{
  const {s,a}=setup();
  s.selected=a.resourceId;open(s,quick,a);open(s,root+"unlinked.html");
  const data=JSON.parse(snapshot(s));
  for(const rows of [null,{},[],[null],[[0,1]],[[0,1,true,"extra"]],[[0,1,"true"]],
    [["0",1,true]],[[-1,1,true]],[[0,1.5,true]],[[0,4,true]],[[0,0,true]],[[1,0,true]],
    [[0,1,false]],[[0,1,true],[0,2,true]],[[0,1,true],[0,1,false]],[[0,1,true],[0,3,false]]]){
    assert.equal(restore(JSON.stringify({...data,webVisits:rows}),"new"),null,JSON.stringify(rows));
  }
  data.assets[1]={kind:"file",title:"same",body:"text",source:quick};
  assert.equal(restore(JSON.stringify(data),"new"),null);
  assert.equal(pageBy(s,-1),false);
});
test("conversation returns to the exact parent, follows the chosen branch and never reopens the URL",()=>{
  const {s,a,b}=setup(),c=open(s,index);
  const selected:string[]=[];
  function pair(from:Asset){
    s.selected=from.resourceId;
    for(const [prompt,op] of [["前のページへ","PREV"],["次のページへ","NEXT"]]){
      assert.equal(applyPlan(s,s,s.selected,prompt,op,[]),"chat");
      assert.equal(turnResource(s,s.turns.length-1)?.resourceId,s.selected);
      selected.push(s.selected!);
    }
  }
  pair(b);
  s.selected=a.resourceId;
  const d=open(s,other,a);
  pair(d);pair(b);
  const trace={parent:a.resourceId,child:b.resourceId,unrelated:c.resourceId,branch:d.resourceId,selected,
    newTabs:s.assets.length-4,newReads:s.steps.filter(x=>x.operation==="web").length-4,
    autoAttachments:s.turns.filter(t=>t.text.includes("PRIVATE_TEXT")).length,
    foreignMoves:Number(pageBy(create(s.sessionId),-1))};
  assert.equal(assessWebHistory(trace),"pass");
  assert.equal(assessWebHistory({...trace,newReads:1}),"fail");
  assert.equal(assessWebHistory({...trace,selected:[]}),"blocked");
  assert.equal(assessWebHistory({...trace,selected:[c.resourceId,...selected.slice(1)]}),"fail");
  assert.equal(webHistoryComparison.product,"unknown");
  assert.deepEqual(webHistoryComparison.evidence.map(x=>x.product).sort(),["Codex","Orca"]);
});
test("offline requests cannot guess by URL, duplicate title, recency or declined links",()=>{
  const {s,a,b}=setup();
  const duplicate=open(s,quick);
  ask(s,"前のページへ",[],[]);
  assert.equal(s.selected,duplicate.resourceId);
  s.selected=b.resourceId;
  ask(s,"前のページに戻らないで",[],[]);
  assert.equal(s.selected,b.resourceId);
  ask(s,"前のページへ",[],[]);
  assert.equal(s.selected,a.resourceId);
  assert.equal(requestDocument(s,other,a)(s,null),false);
  ask(s,"次のページへ",[],[]);
  assert.equal(s.selected,b.resourceId);
  assert.equal(pageBy(s,1),false);
});
test("abandoned reads, broken links and stale sessions cannot create a trail",()=>{
  const {s,a,b}=setup();
  assert.throws(()=>requestDocument(s,quick,a));
  s.selected=a.resourceId;
  const request=requestDocument(s,other,a);
  s.selected=b.resourceId;
  assert.equal(request(s,page(other)),false);
  s.selected=a.resourceId;
  assert.equal(request(s,page(other)),false);
  assert.equal(requestDocument(s,other,a)(create(s.sessionId),page(other)),false);
  assert.equal(requestDocument(s,other,a)(s,page(quick)),false);
  assert.throws(()=>requestDocument(s,root+"missing.html",a));
  assert.ok(pageBy(s,1));
  assert.equal(s.selected,b.resourceId);
  const copy=structuredClone(s);
  assert.equal(pageBy(copy,-1),false);
  assert.equal(applyPlan(s,copy,s.selected,"前のページへ","PREV",[]),"ignored");
  assert.equal(applyPlan(s,s,s.selected,"前のページへ","NEXT",[]),"ignored");
  assert.equal(s.selected,b.resourceId);
  s.assets[0]={...a};
  assert.equal(pageBy(s,-1),false);
});
