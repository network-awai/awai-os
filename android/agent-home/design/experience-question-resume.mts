import {evaluate,type Observation} from "./experience-check.mts";

// A CLI session identifier proves the destination only. Do not infer that
// either GUI retains an unsent question, its sources or its submit intent.
const scenarioId="resume-question";
const references:Observation[]=[
  {product:"Codex",revision:"0.177.3",environment:"codex exec resume --help",
    observationId:"codex-draft-address-20261220",observedAt:"2026-12-20T08:30:40Z",
    evidence:"A conversation ID or name and a new prompt select a continuation. No interrupted draft measured.",
    scenarioId,kind:"reference",outcome:"documented"},
  {product:"Orca",revision:"1.4.311",environment:"orca agent send --help",
    observationId:"orca-draft-address-20261220",observedAt:"2026-12-20T08:30:40Z",
    evidence:"Sending text targets an Orca session ID. No interrupted draft measured.",
    scenarioId,kind:"reference",outcome:"documented"},
];
export const questionComparison=evaluate(references).find(r=>r.scenarioId===scenarioId)!;

export function assessQuestionResume(trace:{
  historyNotice:boolean;draftRetained:boolean;topicActiveOnReturn:boolean;callsBeforeSend:number;
  actions:number;focused:boolean;quotedRequests:number;otherDraftRetained:boolean;
}){
  return trace.historyNotice && trace.draftRetained && !trace.topicActiveOnReturn &&
    trace.callsBeforeSend===0 && trace.actions===0 && trace.focused &&
    trace.quotedRequests===1 && trace.otherDraftRetained;
}
