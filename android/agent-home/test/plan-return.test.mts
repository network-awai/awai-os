import {test} from "node:test";
import assert from "node:assert/strict";
import {createClient} from "@osdk/client";
import {HomeEngine,HOME_OSDK_URL,HOME_ONTOLOGY_RID} from "../src/engine.ts";
import {HomeSessionStep,HomeReviewSummary,HomeInferenceResult,HomeToolProposal} from "../src/ontology.ts";
import {create,deviceRequest,project} from "../src/session.ts";
import {routeRow} from "../src/inference.ts";
import {acceptPlanSelection,applyPlan,preparePlan} from "../src/manimani.ts";

const metadata={outcome:"generated",model:"qwen",engine:"llama.cpp",tokens:4,generationReview:"approved"};
const app={label:"Reader",appId:"org.example.reader"};
const launch="Reader を開いて";
const open="OPEN Reader";
function receive(value:string){
  const s=create("a");
  const request=deviceRequest(s,"plan","private",()=>{});
  assert.equal(request.resolve("wrong",value,metadata,"reviewed"),false);
  assert.equal(request.resolve(request.id,value,metadata,"reviewed"),true);
  assert.equal(request.resolve(request.id,value,metadata,"reviewed"),false);
  return {s,step:request.record};
}

test("a retired proposal keeps only the original inference and review observations",async()=>{
  const {s,step}=receive(open);
  const other=create("b");
  assert.equal(acceptPlanSelection(s,s,step,undefined,false,open,launch),false);
  assert.equal(acceptPlanSelection(s,s,step,undefined,true,open,launch),false);
  assert.equal(s.turns.length,1);
  assert.match(s.turns[0].text,/実行していません/);
  assert.equal(routeRow(s).lastReply,"received");
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s,other]).fetch);
  const steps=(await api(HomeSessionStep).fetchPage()).data;
  const results=(await api(HomeInferenceResult).fetchPage()).data;
  assert.deepEqual(steps.map(x=>[x.sessionId,x.stepId,x.state]),[["a",step.stepId,"superseded"]]);
  assert.deepEqual(results.map(x=>[x.sessionId,x.stepId,x.model,x.outputTokens]),[["a",step.stepId,"qwen","4"]]);
  assert.equal((await api(HomeToolProposal).fetchPage()).data.length,0);
  const reviews=(await api(HomeReviewSummary).fetchPage()).data;
  assert.deepEqual(reviews.map(x=>[x.sessionId,x.homeApproved,x.generationApproved,x.actionApproved,x.actionDeclined]),
    [["a",1,1,0,0],["b",0,0,0,0]]);
  assert.doesNotMatch(JSON.stringify(project([s,other])),/private|OPEN Reader/);
});

test("no effect after losing selection even when a tab or conversation ID is reused",()=>{
  for(const value of [open,"READ","WEB","LINK 1","SAVE","NOTE 2 Reader","BROWSE","NEXT","PREV",
    "HISTORY","APPS","CLOSE","DOWN Reader","UP Reader","START Reader","END Reader","OPEN DOWN 3"]){
    for(const reason of ["return","tab","session"]){
      const {s,step}=receive(value);
      const active=reason==="session"?create(s.sessionId):s;
      const selected=reason==="tab"?"old":undefined;
      assert.equal(acceptPlanSelection(s,active,step,selected,reason!=="return",value,"質問ですか？"),false);
      assert.equal(step.state,"superseded");
      assert.equal(s.assets.length,0);
      assert.equal(s.steps.length,1);
      assert.equal(s.effects.length,0);
      if(active!==s) assert.equal(active.turns.length,0);
    }
  }
});

test("a background answer is displayed only in its own conversation and cannot switch tabs",()=>{
  const value="桜です。";
  const {s,step}=receive(value),active=create("b");
  active.draft="next";
  assert.equal(acceptPlanSelection(s,active,step,undefined,false,value,"春の花を教えて"),false);
  assert.equal(step.state,"done");
  assert.equal(s.turns[0].text,value);
  assert.match(s.turns[0].generatedBy!,/qwen/);
  assert.equal(active.draft,"next");
  assert.equal(active.turns.length,0);
  assert.equal(active.selected,undefined);
});

test("a native cancellation stays distinct from a superseded reply",()=>{
  const s=create("a"),r=deviceRequest(s,"plan",launch,()=>{});
  r.resolve(r.id,null,{outcome:"cancelled",generationReview:"declined"},"reviewed");
  assert.equal(acceptPlanSelection(s,s,r.record,undefined,false,open,launch),false);
  assert.equal(r.record.state,"unavailable");
  assert.equal(project([s]).HomeReviewSummary[0].generationDeclined,1);
  assert.equal(s.turns.length,1);
});

test("only a still unique app from the originating request can reach the confirmation",()=>{
  const replacement={...app,appId:"org.example.other"};
  const plan=preparePlan(launch,[app],new Set());
  const {s,step}=receive(open);
  assert.ok(acceptPlanSelection(s,s,step,undefined,true,open,launch));
  assert.equal(applyPlan(s,s,undefined,launch,plan.resolve(open,[app]),[app]),"pending");
  assert.equal(s.steps.at(-1)?.target,app.appId);
  for(const [input,value] of [[launch,open],["Reader の2ページをメモにして","NOTE 2 Reader"]]){
    for(const changed of [[],[replacement],[app,replacement],[{...app,paused:"true"}],[{...app,label:"Other"}]]){
      assert.equal(preparePlan(input,[app],new Set()).resolve(value,changed),"NONE");
      assert.equal(preparePlan(input,changed,new Set()).resolve(value,[app]),"NONE");
    }
  }
});
