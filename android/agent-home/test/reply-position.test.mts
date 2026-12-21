import {test} from "node:test";
import assert from "node:assert/strict";
import {createClient} from "@osdk/client";
import {HomeEngine,HOME_OSDK_URL,HOME_ONTOLOGY_RID} from "../src/engine.ts";
import {HomeSession} from "../src/ontology.ts";
import {create,deviceRequest,project,type Session} from "../src/session.ts";
import {acceptPlanSelection} from "../src/manimani.ts";
import {acknowledgeReply,noticeReply,replyDestination,replyPosition} from "../src/reply-position.ts";
import {transcriptPage} from "../src/transcript.ts";
import {lookup} from "../src/lookup.ts";
import {forkAt} from "../src/fork.ts";
import {restore,snapshot} from "../src/snapshot.ts";
import {assessPosition,assessReplyJump,positionComparison} from "../design/experience-replies.mts";

const generation={outcome:"generated",model:"qwen",engine:"llama.cpp",tokens:4};
function deliver(owner:Session,active:Session,op:"turn"|"context"|"plan"="plan",text="private reply"){
  owner.turns.push({by:"me",text:"private question"});
  const r=deviceRequest(owner,op,"private input",()=>{});
  const before=owner.turns.length;
  assert.ok(r.resolve(r.id,text,generation,"reviewed"));
  if(op==="plan") acceptPlanSelection(owner,active,r.record,undefined,false,text,"質問ですか？");
  noticeReply(owner,active,r.record,before);
  noticeReply(owner,active,r.record,before);
  return r;
}
function position(s:Session){
  const {firstUnread,readRevision}=replyPosition(s);
  assert.ok(firstUnread && readRevision);
  return {sessionId:s.sessionId,firstUnread,readRevision};
}
test("OSDK returns a stable earliest position, distinct from session completion or a new grant",async()=>{
  const a=create("a"),b=create("b");
  b.draft="private draft";
  deliver(a,b);
  const read=async()=>{
    const client=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[b,a]).fetch);
    const rows=(await client(HomeSession).fetchPage()).data;
    assert.doesNotMatch(JSON.stringify(rows),/private/);
    assert.equal(rows[0].unreadCount,0);
    assert.equal(rows[0].firstUnread,undefined);
    return rows[1];
  };
  const x=await read(),y=await read();
  assert.equal(x.state,"waiting");
  assert.equal(assessPosition({matched:x.sessionId==="a" && x.sessionId===y.sessionId,
    hasPosition:x.firstUnread===2,hasRevision:!!x.readRevision,
    stablePosition:x.firstUnread===y.firstUnread,stableRevision:x.readRevision===y.readRevision}),"pass");
  assert.deepEqual(positionComparison.evidence.map(r=>[r.product,r.outcome]),[["Codex","pass"],["Orca","blocked"]]);
  assert.equal(positionComparison.product,"unknown");
  assert.equal(project([b,a]).HomeToolProposal.length,0);
  assert.equal(b.draft,"private draft");
  assert.equal(b.turns.length,0);
});

test("one focused reply at a time, including older pages, with stale and cross-session acknowledgements rejected",()=>{
  const a=create("a"),b=create("b");
  deliver(a,b);
  const first=position(a);
  for(let i=0;i<30;i++) a.turns.push({by:"assistant",text:"update"});
  deliver(a,b,"context","second");
  const next=position(a);
  assert.notEqual(first.readRevision,next.readRevision);
  assert.equal(replyPosition(a).unreadCount,2);
  assert.equal(replyDestination([b,a],first),undefined);
  assert.equal(replyDestination([b,a,create("a")],next),undefined);
  assert.equal(replyDestination([b,a],next),a);
  assert.equal(acknowledgeReply([b,a],next),false);
  assert.equal(acknowledgeReply([a,b],{...next,firstUnread:34}),false);
  assert.equal(transcriptPage(a,next.firstUnread).start,0);
  assert.ok(acknowledgeReply([a,b],next));
  assert.equal(acknowledgeReply([a,b],next),false);
  assert.equal(replyPosition(a).unreadCount,1);
  assert.equal(position(a).firstUnread,34);
  assert.ok(acknowledgeReply([a,b],position(a)));
  assert.deepEqual(replyPosition(a),{unreadCount:0});
});

test("search, snapshots, copies, forks, pending actions and replaced answers never consume or transfer a notice",()=>{
  const a=create("a"),b=create("b");
  deliver(a,b,"turn");
  const address=position(a);
  const result=lookup([b,a],"private reply")!;
  assert.ok(result.land([b,a],result.page(0)[0]));
  const child=forkAt([a,b],a,1,a.turns[1],"child")!;
  const raw=snapshot(a);
  assert.doesNotMatch(raw,/readRevision|firstUnread|unreadCount/);
  for(const copy of [child,restore(raw,"a")!,structuredClone(a)]){
    assert.equal(replyPosition(copy).unreadCount,0);
    assert.equal(replyDestination([copy],address),undefined);
  }
  const pending=deviceRequest(b,"turn","next",()=>{});
  assert.equal(replyDestination([b,a],address),undefined);
  pending.resolve(pending.id,null,{outcome:"cancelled"});
  assert.deepEqual(position(a),address);
  a.turns[1]={...a.turns[1]};
  assert.equal(acknowledgeReply([a],address),false);
});

test("only delivered model answers in a different conversation qualify",()=>{
  const a=create("a"),b=create("b");
  deliver(a,a,"context");
  deliver(a,b,"plan","OPEN Reader");
  for(const metadata of [undefined,{outcome:"cancelled"},{...generation,tokens:0}]){
    const r=deviceRequest(a,"turn","other",()=>{});
    const before=a.turns.length;
    r.resolve(r.id,metadata?.outcome==="cancelled"?null:"answer",metadata);
    noticeReply(a,b,r.record,before);
  }
  assert.equal(replyPosition(a).unreadCount,0);
  const trace={hasNotice:true,autoSwitched:false,revealedInOtherChat:false,firstOrdinal:2,focusedOrdinal:2,
    before:2,after:1,draftRetained:true,effects:0};
  assert.equal(assessReplyJump(trace),true);
  for(const bad of [{autoSwitched:true},{revealedInOtherChat:true},{hasNotice:false},{focusedOrdinal:4},
    {after:0},{draftRetained:false},{effects:1}]) assert.equal(assessReplyJump({...trace,...bad}),false);
});
