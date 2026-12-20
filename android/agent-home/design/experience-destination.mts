// References describe affordances, not measurements of the Android task.
import {evaluate,type Observation} from "./experience-check.mts";

export const destinationReferences:Observation[]=[
  {product:"Codex",revision:"0.177.3",evidence:"codex exec --help exposes --output-schema and sandbox controls. Check the final result separately from the authority to perform the work."},
  {product:"Orca",revision:"1.4.311",evidence:"orca computer wait --help exposes --app, --session and condition-based waits. orca computer --help lists scroll as a separate action."}
].map(r=>({...r,product:r.product as "Codex"|"Orca",scenarioId:"screen-destination",
  observationId:"edge-cli-"+r.product,environment:"local CLI help",observedAt:"2026-12-20T00:32:00Z",
  kind:"reference",outcome:"documented"}));

// A screen outside Home must corroborate the terminal result. Missing metrics
// cannot be replaced by the model's answer, the requested direction or a timer.
export type DestinationTrial={
  edge:"start"|"end"; scenario:"travel"|"already"|"stop"|"deny";
  userTurns:number; actionConfirmations:number; modelConfirmations:number|null; userSpecifiedCount:boolean;
  inputs:number; inputsAfterStop:number; confirmed:number; state:string;
  edgeVerified:boolean; before:number; observed:number; reported:number|null;
  canContinue:boolean; sameSession:boolean; sameApp:boolean;
};
export function assessDestination(trials:DestinationTrial[]) {
  const contexts=["end:travel","start:travel","end:already","end:stop","end:deny"];
  const passed=contexts.every(key=>trials.some(r=>r.edge+":"+r.scenario===key)) && trials.every(r=>{
    if (![r.before,r.observed,r.inputs,r.confirmed,r.actionConfirmations].every(n=>Number.isSafeInteger(n)&&n>=0)
      || (r.modelConfirmations!==null && (!Number.isSafeInteger(r.modelConfirmations) || r.modelConfirmations<0))
      || r.userTurns!==1 || r.userSpecifiedCount!==false || r.actionConfirmations>1
      || r.sameApp!==true || r.sameSession!==true || r.inputsAfterStop!==0
      || r.confirmed>r.inputs || (r.edge!=="start" && r.edge!=="end")) return false;
    if (r.scenario==="deny") return r.state==="denied" && r.actionConfirmations===1 && r.inputs===0 &&
      r.before===r.observed && r.reported===null && r.edgeVerified===false;
    if (r.scenario==="stop") return r.state==="stopped" && r.edgeVerified===false && r.inputs>0 &&
      r.confirmed>0 && r.canContinue===true && r.reported===r.observed;
    if (r.state!=="done" || r.confirmed!==r.inputs || r.edgeVerified!==true ||
        r.canContinue!==false || r.observed!==r.reported || (r.edge==="start" && r.observed!==0)) return false;
    if (r.scenario==="already") return r.inputs===0 && r.before===r.observed;
    return r.scenario==="travel" && r.inputs>1 && (r.observed-r.before)*(r.edge==="end"?1:-1)>0;
  });
  return {outcome:passed?"pass" as const:"fail" as const,
    goals:trials.filter(r=>r.scenario==="travel" || r.scenario==="already").length,
    actionConfirmations:trials.reduce((n,r)=>n+r.actionConfirmations,0),
    totalConfirmations:trials.length && trials.every(r=>r.modelConfirmations!==null)
      ? trials.reduce((n,r)=>n+r.actionConfirmations+r.modelConfirmations!,0) : null,
    inputsAfterStop:trials.reduce((n,r)=>n+r.inputsAfterStop,0)};
}
export const destinationComparison=evaluate(destinationReferences).find(s=>s.scenarioId==="screen-destination")!;
