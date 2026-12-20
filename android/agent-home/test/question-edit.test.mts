import {test} from "node:test";
import assert from "node:assert/strict";
import {createClient} from "@osdk/client";
import {HomeEngine,HOME_OSDK_URL,HOME_ONTOLOGY_RID} from "../src/engine.ts";
import {HomeQuestionEdit} from "../src/ontology.ts";
import {create,deviceRequest,project} from "../src/session.ts";
import {beginPlan} from "../src/manimani.ts";
import {editQuestion,questionEdit,trackQuestion} from "../src/question-edit.ts";
import {restore,snapshot} from "../src/snapshot.ts";
import {assessEdit,editComparison} from "../design/experience-question-edit.mts";

const text="比較してほしい項目";
function failure(outcome="busy",op:"context"|"plan"|"open"="plan"){
  const s=create("a");
  beginPlan(s,text);
  const r=deviceRequest(s,op,"private planner instructions and quotes",()=>{});
  const track=trackQuestion(s,r.record,text);
  assert.equal(questionEdit(s),undefined);
  assert.equal(r.resolve("stale",null,{outcome}),false);
  assert.ok(r.resolve(r.id,null,{outcome},"reviewed"));
  track?.();
  return {s,r};
}

test("local OSDK exposes only a correlated failure address, editing returns visible text once",async()=>{
  for(const outcome of ["busy","timeout","model-needed","model-failed","too-long"]){
    const {s}=failure(outcome,"context"),other=create("b");
    other.draft="other";
    const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[other,s]).fetch);
    const rows=(await client(HomeQuestionEdit).fetchPage()).data;
    const address=questionEdit(s)!;
    assert.deepEqual(address,{sessionId:"a",stepId:"a-s0",questionOrdinal:1,resultOrdinal:2,outcome});
    assert.equal(rows.length,1);
    assert.equal(rows[0].resultOrdinal,2);
    assert.doesNotMatch(JSON.stringify(rows),/private|比較して/);
    assert.ok(!editQuestion(other,s,address));
    assert.ok(!editQuestion(s,s,{...address}));
    s.draft=" ";
    assert.ok(!editQuestion(s,s,address));
    assert.equal(s.draft," ");
    s.draft="";
    const history=structuredClone(s);
    assert.ok(editQuestion(s,s,address));
    assert.deepEqual(s,{...history,draft:text});
    assert.equal(other.draft,"other");
    s.draft="";
    assert.ok(!editQuestion(s,s,address));
    assert.equal(project([s]).HomeQuestionEdit.length,0);
  }
});

test("no recovery from an old, duplicated, replaced, declined or unrelated request",()=>{
  for(const outcome of ["not-sent","cancelled","generated","unknown"])
    assert.equal(questionEdit(failure(outcome).s),undefined);
  assert.equal(questionEdit(failure("busy","open").s),undefined);
  const {s,r}=failure();
  const a=questionEdit(s)!;
  assert.ok(a);
  assert.ok(!r.resolve(r.id,null,{outcome:"timeout"}));
  for(const copy of [restore(snapshot(s),"a")!,structuredClone(s)]){
    assert.equal(questionEdit(copy),undefined);
    assert.ok(!editQuestion(copy,copy,a));
  }
  const op=deviceRequest(s,"open","",()=>{});
  assert.ok(!editQuestion(s,s,a));
  op.resolve(op.id,null);
  assert.equal(questionEdit(s),a);
  deviceRequest(s,"plan","next",()=>{});
  assert.ok(!editQuestion(s,s,a));
  for(const index of [0,1]){
    const {s}=failure();
    const a=questionEdit(s)!;
    s.turns[index]={...s.turns[index]};
    assert.ok(!editQuestion(s,s,a));
  }
});

test("no successful, unrelated or injected turn can manufacture an edit",()=>{
  for(const change of ["success","interleave","mismatch"]){
    const s=create("a");
    beginPlan(s,text);
    const r=deviceRequest(s,"plan","private",()=>{});
    const track=trackQuestion(s,r.record,change==="mismatch"?"private":text);
    if(change==="interleave") s.turns.push({by:"me",text});
    if(change==="success") r.resolve(r.id,"busy",{outcome:"generated",model:"qwen",engine:"llama.cpp",tokens:2});
    else r.resolve(r.id,null,{outcome:"busy"});
    track?.();
    assert.equal(questionEdit(s),undefined);
  }
});

test("documented destinations do not establish recovery or guest acceptance",()=>{
  assert.equal(editComparison.product,"unknown");
  assert.deepEqual(editComparison.evidence.map(r=>[r.product,r.kind]),[["Codex","reference"],["Orca","reference"]]);
  const trace={presses:1,originalTextOnly:true,focused:true,otherDraftPreserved:true,effectsBeforeSend:0,newRequests:1,staleRejected:true};
  assert.ok(assessEdit(trace));
  for(const [k,v] of Object.entries(trace))
    assert.ok(!assessEdit({...trace,[k]:typeof v==="number"?v+1:false}));
});
