import {evaluate,type Observation} from "./experience-check.mts";
import type {project} from "../src/session.ts";

const refs:Observation[]=[
  {product:"Codex" as const,revision:"0.177.3",evidence:"codex exec resume --help accepts a session ID or thread name followed by a prompt."},
  {product:"Orca" as const,revision:"1.4.311",evidence:"orca computer wait --help scopes snapshots by session and separately selects app or window, then waits for a UI condition."}
].map(x=>({...x,environment:"CLI help only",kind:"reference",outcome:"documented",scenarioId:"source-app",
  observationId:"source-app-cli-"+x.product,observedAt:"2026-12-20T01:00:32Z"}));
export const sourceComparison=evaluate(refs).find(r=>r.scenarioId==="source-app")!;

// One isolated trial. Check the projected read → memo → plan → effect joins.
// Independent video and prompt inspection are still needed for live acceptance.
export function assessSourcePair(p:ReturnType<typeof project>){
  const [open,down]=p.HomeSourceAction;
  if(!open || !down || !p.HomeLaunchObservation.length || !p.HomeScreenEffect.length) return "incomplete";
  const {appId,sessionId,readStepId,browserId,resourceId,page}=open;
  if(p.HomeSourceAction.length!==2 || page!==2 || resourceId===browserId ||
     open.operation!=="launch" || open.state!=="foreground" || down.operation!=="scroll_down" || down.state!=="done" ||
     down.sessionId!==sessionId || down.appId!==appId || down.readStepId!==readStepId ||
     down.page!==page || down.resourceId!==resourceId || down.browserId!==browserId) return "fail";
  const origin=p.HomeMemoOrigin.filter(m=>m.sessionId===sessionId && m.fileId===resourceId);
  if(origin.length!==1 || origin[0].browserId!==browserId || origin[0].page!==page) return "fail";
  const steps=p.HomeSessionStep;
  const ids=[readStepId,open.inferenceStepId,open.stepId,down.inferenceStepId,down.stepId];
  const operations=["read-pages","plan","launch","plan","scroll_down"];
  let last=-1;
  for(const [i,id] of ids.entries()){
    const at=steps.findIndex(r=>r.stepId===id);
    const r=steps[at];
    if(!id || at<=last || steps.findLastIndex(x=>x.stepId===id)!==at || r.sessionId!==sessionId ||
       r.operation!==operations[i] || r.state!==(i===2?"foreground":"done") ||
       r.target!==(i%2===1?"network.itonami.app":appId)) return "fail";
    if(i%2===1){
      const results=p.HomeInferenceResult.filter(x=>x.stepId===id);
      if(results.length!==1 || results[0].sessionId!==sessionId || results[0].outcome!=="generated" ||
         !/^[1-9]\d*$/.test(results[0].outputTokens)) return "fail";
    }
    last=at;
  }
  const [launch]=p.HomeLaunchObservation,[move]=p.HomeScreenEffect;
  if(p.HomeLaunchObservation.length!==1 || p.HomeScreenEffect.length!==1 ||
     launch.sessionId!==sessionId || launch.stepId!==open.stepId || launch.packageId!==appId ||
     launch.state!=="foreground" || !["signed-screen","signed-target"].includes(launch.foregroundEvidence) ||
     move.sessionId!==sessionId || move.stepId!==down.stepId || move.target!==appId ||
     move.tool!=="scroll_down" || ![move.before,move.after,move.height].every(v=>/^\d+$/.test(v) && Number.isSafeInteger(Number(v)))) return "fail";
  const delta=Number(move.after)-Number(move.before);
  return delta>0 && Number(move.height)<=32768 && delta<=Number(move.height)*0.75 ? "pass":"fail";
}
