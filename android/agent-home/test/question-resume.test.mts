import {test} from "node:test";
import assert from "node:assert/strict";
import {createClient} from "@osdk/client";
import {HOME_OSDK_URL,HOME_ONTOLOGY_RID,HomeEngine} from "../src/engine.ts";
import {HomeSession} from "../src/ontology.ts";
import {create,ask,project,type Session} from "../src/session.ts";
import {contextBundle,selectExchange,sources} from "../src/context.ts";
import {chooseMaterial} from "../src/topic-material.ts";
import {startTopic,topicBundle,pauseQuestion,pausedQuestion,resumeQuestion,dismissQuestion,
  canResumeQuestion,composerRequest} from "../src/topic.ts";
import {snapshot,restore} from "../src/snapshot.ts";
import {forkAt} from "../src/fork.ts";
import {assessQuestionResume,questionComparison} from "../design/experience-question-resume.mts";

function question(){
  const s=create("a");
  s.turns.push({by:"me",text:"private question"},{by:"assistant",text:"private answer"});
  s.draft="次のページへ";
  const topic=startTopic(s,s,1)!;
  return {s,topic};
}
function documentTab(s:Session){
  const tab={kind:"file" as const,resourceId:"memo",sessionId:s.sessionId,
    title:"資料",source:"Android Documents",body:"private memo"};
  s.assets.push(tab);
  return tab;
}

test("a paused question has an OSDK marker, no input or authority and no default planner path",async()=>{
  const {s,topic}=question(), other=create("b");
  const material=chooseMaterial(s,topic,documentTab(s),0)!;
  other.draft="other draft";
  const original=topicBundle(s,topic,s.draft,material);
  pauseQuestion(s,{topic,material,attached:[]});
  const token=pausedQuestion(s)!;
  pauseQuestion(s,{attached:[]});
  const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[other,s]).fetch);
  const rows=(await client(HomeSession).fetchPage()).data;
  assert.equal(rows[0].pausedQuestion,undefined);
  assert.equal(rows[1].pausedQuestion,"topic");
  assert.doesNotMatch(JSON.stringify(rows),/private|次のページ|memo|other draft/);
  assert.equal(composerRequest(s,s,s.draft,[],undefined,"send"),null);
  assert.equal(composerRequest(s,s,s.draft,[],topic,"action"),null);
  assert.equal(resumeQuestion(other,s,token),undefined);
  assert.equal(dismissQuestion(other,s,token),false);
  assert.equal(resumeQuestion(s,s,{...token}),undefined);
  assert.equal(other.draft,"other draft");
  const selection=resumeQuestion(s,s,token)!;
  assert.equal(pausedQuestion(s),undefined);
  assert.equal(resumeQuestion(s,s,token),undefined);
  assert.deepEqual(composerRequest(s,s,s.draft,selection.attached,selection.topic,"send",selection.material),
    {kind:"question",input:s.draft,payload:original});
  assert.equal(s.steps.length,0);
  assert.equal(s.citations.length,0);
});

test("live references cannot follow an ID collision, a fork, restore or replacement",()=>{
  const {s,topic}=question();
  pauseQuestion(s,{topic,attached:[]});
  const token=pausedQuestion(s)!;
  const raw=snapshot(s);
  assert.doesNotMatch(raw,/pausedQuestion|次のページ/);
  for(const copy of [restore(raw,"a")!,structuredClone(s),forkAt([s],s,1,s.turns[1],"child")!]){
    assert.equal(pausedQuestion(copy),undefined);
    assert.equal(resumeQuestion(copy,copy,token),undefined);
  }
  s.turns[1]={...s.turns[1]};
  assert.equal(canResumeQuestion(s,token),false);
  assert.equal(resumeQuestion(s,s,token),undefined);
  assert.equal(composerRequest(s,s,s.draft,[],undefined,"send"),null);
  assert.ok(dismissQuestion(s,s,token));
  assert.equal(s.draft,"次のページへ");
  assert.equal(s.steps.length,0);
  assert.equal(composerRequest(s,s,s.draft,[],undefined,"send")?.kind,"request");
});

test("quotes are all or nothing, including a recent group and replaced tabs with identical content",()=>{
  for(const kind of ["exchange","recent","file","mixed"]){
    for(const replace of [false,true]){
      const {s}=question();
      const tab=documentTab(s);
      const file=sources(s).find(c=>c.kind==="file")!;
      const recent=sources(s).find(c=>c.kind==="recent")!;
      const attached=kind==="exchange"?selectExchange(s,s,1,[])!:kind==="file"?[file]:kind==="recent"?[recent]:[file,recent];
      const expected=contextBundle(s,attached,s.draft);
      assert.ok(expected);
      pauseQuestion(s,{attached});
      const token=pausedQuestion(s)!;
      assert.equal(project([s]).HomeSession[0].pausedQuestion,"quotes");
      if(replace){
        if(kind==="exchange" || kind==="recent") s.turns[0]={...s.turns[0]};
        else s.assets[0]={...tab};
        assert.equal(resumeQuestion(s,s,token),undefined);
        assert.equal(composerRequest(s,s,s.draft,[],undefined,"send"),null);
      }else{
        const resumed=resumeQuestion(s,s,token)!;
        assert.deepEqual(contextBundle(s,resumed.attached,s.draft),expected);
      }
    }
  }
});

test("changed material cannot be reattached, empty drafts and shortcuts do not create or consume questions",()=>{
  const {s,topic}=question();
  const tab=documentTab(s);
  const material=chooseMaterial(s,topic,tab)!;
  pauseQuestion(s,{topic,material,attached:[]});
  const token=pausedQuestion(s)!;
  tab.body="other memo";
  assert.equal(resumeQuestion(s,s,token),undefined);
  ask(s,"予定を確認して",[],[],undefined,"shortcut");
  assert.equal(s.draft,"次のページへ");
  assert.equal(pausedQuestion(s),token);
  s.draft="";
  pauseQuestion(s,{topic,attached:[]});
  assert.equal(pausedQuestion(s),undefined);
  s.draft="普通の依頼";
  pauseQuestion(s,{attached:[]});
  assert.equal(composerRequest(s,s,s.draft,[],undefined,"send")?.kind,"request");
  assert.equal(dismissQuestion(s,s,token),false);
  ask(s,"予定を確認して",[],[]);
  assert.equal(s.draft,"");
});

test("destination references never establish safe resumption or product acceptance",()=>{
  assert.equal(questionComparison.product,"unknown");
  assert.deepEqual(questionComparison.evidence.map(r=>[r.product,r.kind]),[["Codex","reference"],["Orca","reference"]]);
  const trace={historyNotice:true,draftRetained:true,topicActiveOnReturn:false,callsBeforeSend:0,
    actions:0,focused:true,quotedRequests:1,otherDraftRetained:true};
  assert.ok(assessQuestionResume(trace));
  for(const [k,v] of Object.entries(trace))
    assert.ok(!assessQuestionResume({...trace,[k]:typeof v==="number"?v+1:!v}));
});
