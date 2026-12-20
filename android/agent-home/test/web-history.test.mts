import {test} from "node:test";
import assert from "node:assert/strict";
import {createClient} from "@osdk/client";
import {HOME_OSDK_URL,HOME_ONTOLOGY_RID,HomeEngine} from "../src/engine.ts";
import {HomeBrowserTarget} from "../src/ontology.ts";
import {create,ask,pageBy,project,requestDocument,turnResource,type Session,type Asset} from "../src/session.ts";
import {applyPlan} from "../src/manimani.ts";
import {snapshot,restore} from "../src/snapshot.ts";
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
test("OSDK exposes only live tab neighbors, not document contents, links or restored permissions",async()=>{
  const {s,a,b}=setup();
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s]).fetch);
  const rows=(await client(HomeBrowserTarget).fetchPage()).data;
  assert.equal(rows.length,1);
  assert.equal(rows[0].browserId,b.resourceId);
  assert.equal(rows[0].previousBrowserId,a.resourceId);
  assert.equal(rows[0].nextBrowserId,undefined);
  assert.doesNotMatch(JSON.stringify(project([s]).HomeBrowserTarget),/PRIVATE_TEXT|https:|同じ/);
  const saved=snapshot(s);
  assert.doesNotMatch(saved,/previousBrowserId|nextBrowserId/);
  const restored=restore(saved,s.sessionId)!;
  assert.equal(restored.assets.length,2);
  assert.equal(pageBy(restored,-1),false);
  assert.ok(pageBy(s,-1));
  const current=project([s]).HomeBrowserTarget[0];
  assert.ok("nextBrowserId" in current);
  assert.equal(current.nextBrowserId,b.resourceId);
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
