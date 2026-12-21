import {evaluate,type Observation} from "./experience-check.mts";

// CLI help establishes where an explicit follow-up can be sent. It says
// nothing about recovery controls or whether an application keeps a draft.
const scenarioId="edit-failed-question";
const references:Observation[]=[
  {product:"Codex",revision:"0.177.3",environment:"codex exec resume --help",
    observationId:"codex-followup-20261220",observedAt:"2026-12-20T08:09:50Z",
    evidence:"Session ID and new prompt accepted. Failed input editing not exercised.",
    scenarioId,kind:"reference",outcome:"documented"},
  {product:"Orca",revision:"1.4.311",environment:"orca agent --help",
    observationId:"orca-followup-20261220",observedAt:"2026-12-20T08:09:50Z",
    evidence:"agent send addresses a chat by session ID. Failed input editing not exercised.",
    scenarioId,kind:"reference",outcome:"documented"},
];
export const editComparison=evaluate(references).find(r=>r.scenarioId===scenarioId)!;
export function assessEdit(trace:{
  presses:number;originalTextOnly:boolean;focused:boolean;otherDraftPreserved:boolean;
  effectsBeforeSend:number;newRequests:number;staleRejected:boolean;
}){
  return trace.presses===1 && trace.originalTextOnly && trace.focused && trace.otherDraftPreserved &&
    trace.effectsBeforeSend===0 && trace.newRequests===1 && trace.staleRejected;
}
