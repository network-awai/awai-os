import {evaluate,type Observation} from "./experience-check.mts";
import {baseline} from "./experience-baseline.mts";

// These are related client surfaces only. Neither reference measured this workflow.
const references:Observation[]=[
  {product:"Codex",revision:"0.177.3",evidence:"exec resume --help addresses a resumed session with a prompt and optional images."},
  {product:"Orca",revision:"1.4.311",evidence:"agent send --help targets a chat ID. file open --help addresses a workspace tab."}
].map(r=>({...r,product:r.product as "Codex"|"Orca",scenarioId:"page-note",kind:"reference",outcome:"documented",
  environment:"local CLI help",observedAt:"2026-12-19T18:30:25Z",observationId:r.product+"-page-note"}));

type Trace={modelPlan:string;requests:number;confirmations:number;tabsBefore:number;tabsAfter:number;
  title:string;pageMarker:string;browserPage?:number};
export function checkNote(trace:Trace) {
  return trace.modelPlan==="NOTE 2 AwaiReader" && trace.requests===1 && trace.confirmations===1 &&
    trace.tabsBefore===0 && trace.tabsAfter===3 && trace.title==="ブラウザとファイル.md" &&
    trace.pageMarker==="HomeSessionResource" && (trace.browserPage===undefined || trace.browserPage===2);
}
const revision="2602eeee27413e458476698d6a3338155c8cf7e2aa94c26ca1d05183828c2c45";
const trace:Trace={modelPlan:"NOTE 2 AwaiReader",requests:1,confirmations:1,tabsBefore:0,tabsAfter:3,
  title:"ブラウザとファイル.md",pageMarker:"HomeSessionResource"};
function observe(display:string,observationId:string,observedAt:string,video:string,modelMs:number,result:Trace){
  const environment="Android 17 x86_64 private display "+display+", QA adapter and sample provider";
  const row:Observation={scenarioId:"page-note",product:"Awai",kind:"fixture",environment,revision,observationId,
    observedAt,outcome:checkNote(result)?"pass":"fail",evidence:"sha256:"+video+" / "+JSON.stringify(result)};
  return {display,modelMs,result,scenario:evaluate([...references,row],{environment,revision}).find(r=>r.scenarioId==="page-note")!};
}
const before=baseline.core.turns.slice(0,3);
export const pageNoteReport={
  scope:"qwen4-35b-a3b via /v1/chat/turn. Each capture used a fresh session and a synthetic request. Desktop also reopened both tabs. No system boot, external web request or release signature check.",
  provider:"sha256:c40b7b66934e683df5f39209a4e2a749c1cea2ddc4138f86b22a303f70d4058e",
  before:{operations:before.map(r=>r.operation),requests:before.length,confirmations:1,
    modelMs:before.reduce((sum,t)=>sum+t.durationMs,0),source:baseline.scenarios.find(s=>s.scenarioId==="file")!.evidence},
  // Durations are individual model timings, not end-to-end or paired speed tests.
  desktop:observe("1440x900","home4534-capture-2602eeee2741-9d3f53fc9.20261219193230248993","2026-12-19T19:32:50Z",
    "c5907fcb14913adf6f137648c6ba2bc10036a9636b0d7fab6e8787fd08803de7",3921,{...trace,browserPage:2}),
  phone:observe("412x914","home4534-capture-2602eeee2741-b951066a0.20261219193257696999","2026-12-19T19:33:17Z",
    "9bfa9a71db2d0b2c338dc2b690b2015432fd1255b6fee466f737cea1cb5d2df5",4906,trace)
};
if(import.meta.main)console.log(JSON.stringify(pageNoteReport,null,2));
