import {evaluate,type Observation} from "./experience-check.mts";
import {assessScreen,screen} from "./experience-screen.mts";
import {checkNote} from "./experience-note.mts";

const controller="f21e58fb58dd47ce9987011a0974b0a0d5b9c85f967d43849a0a95affa279d1c";
const target="f57ad68720451424e0441c5af35c34fecd6f4f23097222292b295a908925ee80";
const revision=controller+"."+target;
const video="e1898b198442406150b75170a9af6b850947a7967223e3349cbe3e0ed6ad7a7e";
const commandRun="home4534-capture-f21e58fb58dd-3bbd36e67.20261219202342064227";
const displayRun="home4534-show-reader-f57ad6872045-5d16cc646.20261219202341961375";
const expected=["NOTE 2 AwaiReader","DOWN AwaiReader","UP AwaiReader","NEXT","PREV","HISTORY","SAVE"];
const variants=["NOTE 3 時刻表","DOWN ニュース","UP ニュース",...expected.slice(3)];
export function scorePlans(want:string[],actual:string[]) {
  if (!want.length || want.length!==actual.length) throw Error("Incomplete plan sample");
  const errors=want.flatMap((label,i)=>label===actual[i]?[]:[{index:i,expected:label,actual:actual[i]}]);
  return {exact:want.length-errors.length,total:want.length,errors};
}
// The screen alias collapses two differently named requests to the same model
// input. These two sets contain 12 distinct prompts after alias binding.
const bound=["NOTE 2 AwaiReader","DOWN TargetApp","UP TargetApp","NEXT","PREV","HISTORY","SAVE"];
// These are measurements of the same fixed prompts, not general accuracy.
const samples=[
  {run:"home4534-capture-f619d31e0ea9-7b3dc2977.20261219201106757717",
    result:scorePlans(expected,[expected[0],"DOWN","UP","APP","APPs","WEB","WEB"])},
  {run:"home4534-capture-769b9bbb343d-7b3dc2977.20261219201244756491",
    result:scorePlans(expected,[expected[0],"NONE",expected[2],"NONE","NONE","NONE","NONE"])},
  {run:"home4534-capture-6de84514b907-7b3dc2977.20261219201320950194",
    result:scorePlans(expected,[expected[0],"UP AwaiReader","UP AwaiReader","PREV","PREV","HISTORY","SAVE"])},
  {run:"home4534-capture-d91fae42b72c-7b3dc2977.20261219201502255678",
    result:scorePlans(expected,["NOTE 2 AwaiReader","DOWN AwaiReader","UP AwaiReader","NEXT","PREV","HISTORY","SAVE"]),
    alternate:scorePlans(variants,["NOTE 3 時刻表","UP News","UP News","NEXT","PREV","HISTORY","SAVE"])},
  {run:"home4534-capture-9f0c81763b3c-7b3dc2977.20261219202152010347",
    result:scorePlans(bound,["NOTE 2 AwaiReader","DOWN TargetApp","UP TargetApp","NEXT","PREV","HISTORY","SAVE"]),
    alternate:scorePlans(["NOTE 3 時刻表",...bound.slice(1)],["NOTE 3 時刻表","DOWN TargetApp","UP TargetApp","NEXT","PREV","HISTORY","SAVE"])},
];

type SessionTrace={
  note:Parameters<typeof checkNote>[0];pages:number[];gestures:Parameters<typeof assessScreen>[0];
  tabCounts:number[];reopened:string;history:boolean;
};
export function checkLocalSession(t:SessionTrace){
  return checkNote(t.note) && t.pages.join(",")==="2,3,2" && assessScreen(t.gestures,900)==="pass" &&
    t.tabCounts.length===12 && t.tabCounts.every(count=>count===3) && t.reopened==="HomeSessionResource" && t.history;
}
const trace:SessionTrace={
  note:{modelPlan:"NOTE 2 AwaiReader",requests:1,confirmations:1,tabsBefore:0,tabsAfter:3,
    title:"ブラウザとファイル.md",pageMarker:"HomeSessionResource",browserPage:2},
  pages:[2,3,2],gestures:[
    {tool:"scroll_down",decision:"deny",modelMs:2337,readback:null,observed:0},
    {tool:"scroll_down",decision:"allow",modelMs:2066,readback:675,observed:675},
    {tool:"scroll_up",decision:"allow",modelMs:2489,readback:0,observed:0},
  ],
  tabCounts:[3,3,3,3,3,3,3,3,3,3,3,3],reopened:"HomeSessionResource",history:true,
};
const row:Observation={scenarioId:"local-session",revision,environment:"Android 17 x86_64 QA displays, Qwen3 0.6B Q8_0 via JNI",
  kind:"fixture",product:"Awai",outcome:checkLocalSession(trace)?"pass":"fail",observationId:commandRun,
  observedAt:"2026-12-19T20:24:37Z",evidence:[commandRun,displayRun,"sha256:"+video].join(" / ")};
const refs=screen.scenarios.find(s=>s.scenarioId==="cross-app")!.evidence.filter(r=>r.kind==="reference");
export const localSession={
  samples,trace,controller,target,video,
  scope:"One continuous Home session. Synthetic questions, QA host and same-signer sample reader. Two private WebViews synchronized by Android timestamps. No system boot, product focus, external browsing or user consent claim.",
  referenceScope:"Codex and Orca references describe screen tooling only. Neither ran this sequence.",
  scenario:evaluate([row,...refs.map(r=>({...r,scenarioId:row.scenarioId}))],row).find(r=>r.scenarioId===row.scenarioId)!
};
if(import.meta.main) console.log(JSON.stringify(localSession,null,2));
