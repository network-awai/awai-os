import {evaluate,type Observation} from "./experience-check.mts";

// Observed help text only. No competing client ran this Android task.
const anchors:Observation[]=[
  {product:"Codex",revision:"0.177.3",evidence:"codex exec resume --help: a prompt and optional images can accompany a resumed session."},
  {product:"Orca",revision:"1.4.311",evidence:"orca agent send --help targets an Orca chat ID. orca file open --help addresses a workspace tab."},
].map(({product,revision,evidence})=>({
  scenarioId:"compare-sources",product:product as "Codex"|"Orca",revision,evidence,kind:"reference",outcome:"documented",
  environment:"local CLI help",observedAt:"2026-12-19T18:30:25Z",observationId:"compare-sources-cli-"+product,
}));

export type PairTrace={
  slots:string[]; tabs:number; previewVisible:boolean; answerVisible:boolean;
  approvedInputMatched:boolean; answer:string; automaticActions:number;
};
export function checkPair(trace:PairTrace) {
  const association=trace.slots.join(",")==="file,browser" && trace.tabs===3 && trace.approvedInputMatched;
  const visible=trace.previewVisible && trace.answerVisible;
  const correct=trace.answer.trim()==="13:00 → 15:30";
  return {association,visible,correct,pass:association && visible && correct && trace.automaticActions===0};
}
const revision="794e4b4c72328645e1feef659c9a8f55db09a3d69c3d4fbe2bd798ff242579b9"+
  ".904a6ad105eb0635999cdb9808dab0bee47e79bab685179238c17e7401db7969";
const base:PairTrace={slots:["file","browser"],tabs:3,previewVisible:true,answerVisible:true,
  approvedInputMatched:true,answer:"13:00 → 15:30",automaticActions:0};
function observed(display:string, path:string, run:string, observedAt:string, clip:string, modelMs:number[], trace:PairTrace) {
  const environment="Android 17 x86_64 private display "+display+", test adapter and sample documents";
  const checks=checkPair(trace);
  const row:Observation={scenarioId:"compare-sources",product:"Awai",revision,environment,observedAt,
    kind:"fixture",outcome:checks.pass?"pass":"fail",observationId:run,
    evidence:"sha256:"+clip+" / "+path,latencyMs:modelMs[modelMs.length-1]};
  return {display,trace,checks,modelMs,scenario:evaluate([...anchors,row],{revision,environment})
    .find(s=>s.scenarioId==="compare-sources")!};
}
export const comparisonReport={
  model:"qwen4-35b-a3b via VM Itonami /v1/chat/turn. Fresh model session for each allowlisted synthetic input.",
  bounds:"Two slots in one live Home session, one answer-only request. DOM ranges for both times checked within preview and expanded answer. No product Activity, ARM64 or external browser acceptance.",
  earlierFailure:"132d2b374d4e: both nodes existed but the composer obscured the excerpts. Kept as a failed visual observation.",
  phone:observed("412x914","OPEN, manual save and next, compare",
    "home4534-capture-794e4b4c7232-9483f97a2.20261219183019253356","2026-12-19T18:30:57Z",
    "22d251ee8f1bebd6abd7768b46a4d90b93784f030458b003960a40495d421998",[5426,1139],base),
  desktop:observed("1440x900","OPEN, SAVE, tab select, NEXT, compare",
    "home4534-capture-794e4b4c7232-006550842.20261219183109434230","2026-12-19T18:31:55Z",
    "debbc5508c1abd7d2f8791783e704ebcc80685f96821b9ae16b2ba7852ba19e8",[476,258,481,2459],base),
};
if (import.meta.main) console.log(JSON.stringify(comparisonReport,null,2));
