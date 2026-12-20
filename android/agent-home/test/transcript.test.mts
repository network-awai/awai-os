import {test} from "node:test";
import assert from "node:assert/strict";
import {createClient} from "@osdk/client";
import {HomeEngine,HOME_OSDK_URL,HOME_ONTOLOGY_RID} from "../src/engine.ts";
import {HomeRecentMessage} from "../src/ontology.ts";
import {create,project,turnResource} from "../src/session.ts";
import {isExchange,selectExchange} from "../src/context.ts";
import {lookup} from "../src/lookup.ts";
import {currentCursor,transcriptCursor,transcriptPage} from "../src/transcript.ts";
import {assessRecentHistory,recentHistoryComparison} from "../design/experience-history.mts";

function conversation(id="current"){
  const s=create(id);
  s.draft="private draft";
  s.assets.push({kind:"browser",title:"private title",body:"private body",resourceId:"source",sessionId:id,source:"local",
    document:{index:1,pages:[{title:"one",body:"first"},{title:"two",body:"next"}]}});
  s.selected="source";
  for(let i=0;i<60;i++) s.turns.push({by:"me",text:"question-"+i},
    {by:"assistant",text:"reply-"+i,ref:"source",page:1});
  return s;
}

test("OSDK returns bounded, session-specific addresses with the latest pair first",async()=>{
  const s=conversation(),other=conversation("other");
  const api=createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,async()=>"local",undefined,new HomeEngine({},[s,other]).fetch);
  const read=async(sessionId:string,pageSize:number)=>
    (await api(HomeRecentMessage).where({sessionId}).fetchPage({$pageSize:pageSize})).data;
  const a=await read(s.sessionId,2),b=await read(s.sessionId,4);
  const ids=b.map(r=>r.messageId);
  const probe={small:a.length,large:b.length,distinct:new Set(ids).size,
    sameSession:[...a,...b].every(r=>r.sessionId===s.sessionId),
    prefix:a.every((r,i)=>r.messageId===ids[i]),suffix:a.every((r,i)=>r.messageId===ids[i+2]),
    recentAt:"start" as const,missingRejected:(await read("missing",2)).length===0};
  assert.ok(assessRecentHistory(probe));
  assert.equal(assessRecentHistory({...probe,distinct:3}),false);
  assert.equal(assessRecentHistory({...probe,missingRejected:false}),false);
  assert.equal(assessRecentHistory({...probe,recentAt:"end"}),false);
  assert.deepEqual(recentHistoryComparison.evidence.map(r=>[r.product,r.outcome]),[["Codex","pass"],["Orca","pass"]]);
  assert.equal(recentHistoryComparison.product,"unknown");
  assert.equal((await read(other.sessionId,2)).length,0);
  assert.deepEqual(b.map(r=>r.ordinal),[120,119,118,117]);
  assert.equal(b[0].resourceId,"source");
  assert.equal(b[0].page,1);
  assert.doesNotMatch(JSON.stringify(b),/private|question-|reply-/);
  assert.equal(project([s]).HomeRecentMessage.length,24);
  assert.deepEqual(project([s,s]).HomeRecentMessage,[]);
  assert.equal(project([other,s]).HomeRecentMessage[0].sessionId,"other");
});

test("every ordinal lands on its own page and no exchange straddles a boundary",()=>{
  const s=create("mixed");
  for(let n=0;n<=161;n++){
    const indices:number[]=[];
    let page=transcriptPage(s);
    for(let k=0;k<10;k++){
      assert.ok(page.end-page.start<=25);
      assert.equal(isExchange(s,page.start),false);
      assert.equal(isExchange(s,page.end),false);
      for(let i=page.end-1;i>=page.start;i--){
        assert.deepEqual(transcriptPage(s,i+1),page);
        indices.push(i);
      }
      if(!page.older) break;
      const prev=transcriptPage(s,page.older);
      assert.equal(prev.end,page.start);
      assert.deepEqual(transcriptPage(s,prev.newer),page);
      page=prev;
    }
    assert.deepEqual(indices,Array.from({length:n},(_,i)=>n-i-1));
    s.turns.push({by:n%3===0?"me":"assistant",text:String(n)});
  }
});

test("searching an earlier exchange preserves the absolute topic, tab, draft and page",()=>{
  const s=conversation(),before=structuredClone(s);
  const q=lookup([s],"reply-11")!;
  const hit=q.land([s],q.page(0)[0])!;
  const cursor=transcriptCursor(s,hit.location.ordinal,"match")!;
  const index=cursor.ordinal-1;
  const range=transcriptPage(s,currentCursor(s,cursor)?.ordinal);
  assert.equal(index,23);
  assert.ok(range.start<=index && index<range.end);
  assert.deepEqual(selectExchange(s,s,index,[])?.map(t=>t.text),["question-11","reply-11"]);
  assert.equal(turnResource(s,index)?.page,1);
  assert.equal(currentCursor(conversation(),cursor),undefined);
  assert.deepEqual(s,before);
  s.turns.push({by:"assistant",text:"new reply"});
  assert.equal(currentCursor(s,cursor),undefined);
  assert.equal(transcriptPage(s).end,121);
});
