import {integrated} from "./experience-integrated.mts";
import type {project} from "../src/session.ts";

// This one recorded path also selected the page and made a local memo.
// The separate page-note shortcut already combines those first three turns.
const recorded=integrated.turns.slice(1,6);
export const workflowBaseline={
  sessionRecording:integrated.session,
  operations:recorded.map(t=>t.operation),requests:recorded.length,
  handoffAndGenerationReviews:recorded.reduce((n,t)=>n+t.modelChecks,0),
  actionReviews:recorded.reduce((n,t)=>n+t.actionChecks,0),
  previousShortcut:["NOTE 2","OPEN","DOWN"],
  target:{requests:1,generations:1,handoffReviews:1,modelReviews:1,actionReviews:3},
  actual:null
};

// Assess the isolated 2nd-page + launch + down trial, not an arbitrary chat.
// The planner result and handoff are not proof of any provider operation.
// Visible confirmations, denied trials and video require independent evidence.
export function assessWorkflow(p:ReturnType<typeof project>){
  const [flow]=p.HomeActionPlan,[note]=p.HomePageNote,[launch]=p.HomeLaunchObservation,
    [move]=p.HomeScreenEffect,[generation]=p.HomeInferenceResult,[origin]=p.HomeMemoOrigin;
  if(!flow || !note || !launch || !move || !generation || !origin || p.HomeSourceAction.length<2)
    return "incomplete";
  if([p.HomeActionPlan,p.HomePageNote,p.HomeLaunchObservation,p.HomeScreenEffect,p.HomeInferenceResult,
      p.HomeMemoOrigin].some(list=>list.length!==1) || p.HomeSourceAction.length!==2) return "fail";
  const {appId,sessionId,planId,launchStepId,scrollStepId,noteStepId}=flow;
  if(!sessionId || !appId || !planId || !launchStepId || !scrollStepId || !noteStepId ||
     flow.total!==3 || flow.completed!==3 || flow.direction!=="down" || flow.state!=="done" || flow.page!==2 ||
     origin.page!==2 || !origin.fileId || !origin.browserId || origin.fileId!==note.fileId ||
     origin.browserId!==note.browserId || note.page!==2 || note.packageId!==appId || note.state!=="done" ||
     note.stepId!==noteStepId || generation.stepId!==planId || generation.outcome!=="generated" ||
     !/^[1-9]\d*$/.test(generation.outputTokens) || launch.stepId!==launchStepId || launch.packageId!==appId ||
     launch.state!=="foreground" || !["signed-screen","signed-target"].includes(launch.foregroundEvidence) ||
     move.stepId!==scrollStepId || move.tool!=="scroll_down" || move.target!==appId ||
     [origin,note,launch,move,generation].some(x=>x.sessionId!==sessionId)) return "fail";
  const [open,down]=p.HomeSourceAction;
  if(open.stepId!==launchStepId || open.state!=="foreground" || open.operation!=="launch" ||
     down.stepId!==scrollStepId || down.state!=="done" || down.operation!=="scroll_down" ||
     [open,down].some(r=>r.appId!==appId || r.sessionId!==sessionId || r.page!==2 ||
       r.resourceId!==origin.fileId || r.browserId!==origin.browserId ||
       r.inferenceStepId!==planId || r.readStepId!==open.readStepId)) return "fail";
  const steps=p.HomeSessionStep.filter(r=>r.operation!=="observe");
  const sequence=["plan","page-note","read-pages","browse","write","launch","scroll_down"];
  if(steps.length!==sequence.length || new Set(steps.map(r=>r.stepId)).size!==steps.length ||
     steps.some((r,i)=>r.sessionId!==sessionId || r.state!==(i===5?"foreground":"done") || r.operation!==sequence[i]) ||
     steps[0].stepId!==planId || steps[0].target!=="network.itonami.app" || steps[1].stepId!==noteStepId ||
     steps[2].stepId!==open.readStepId || steps[3].target!=="ui://"+appId+"/pages#2" ||
     steps[5].stepId!==launchStepId || steps[6].stepId!==scrollStepId ||
     [1,2,5,6].some(i=>steps[i].target!==appId)) return "fail";
  const delta=Number(move.after)-Number(move.before);
  if(![move.before,move.after,move.height].every(v=>/^\d+$/.test(v) && Number.isSafeInteger(Number(v))) ||
     delta<=0 || delta>Number(move.height)*0.75 || Number(move.height)>32768) return "fail";
  return "pass";
}

// Single-request, full-screen Store trial. Correlate the observed session and
// displacement with an independent observation. A projected "done" alone
// does not establish the arrangement of windows or even a visible motion.
export type StoreObservation={
  sessionId:string; launchStepId:string; scrollStepId:string;
  resumedSessionId:string; reviewPackage:string; decision:"allow"|"deny";
  fullscreen:boolean; homeReturnsBeforeReview:number; before:number; after:number;
};
export function assessStoreReview(p:ReturnType<typeof project>,observed?:StoreObservation){
  const [plan]=p.HomeActionPlan,[launch]=p.HomeLaunchObservation,[model]=p.HomeInferenceResult;
  if(!observed || !plan || !launch || !model || !plan.scrollStepId) return "incomplete";
  const pkg="network.awai.store";
  const steps=p.HomeSessionStep.filter(r=>r.operation!=="observe");
  const [first,open,scroll]=steps;
  if(p.HomeSession.length!==1 || p.HomeActionPlan.length!==1 || p.HomeLaunchObservation.length!==1 ||
     p.HomeInferenceResult.length!==1 || steps.length!==3 || new Set(steps.map(r=>r.stepId)).size!==3 ||
     !plan.sessionId || p.HomeSession[0].sessionId!==plan.sessionId ||
     [observed,launch,model,...steps].some(row=>row.sessionId!==plan.sessionId) ||
     observed.resumedSessionId!==plan.sessionId || observed.reviewPackage!==pkg || observed.fullscreen!==true ||
     observed.homeReturnsBeforeReview!==0 || ![observed.before,observed.after].every(n=>Number.isSafeInteger(n)&&n>=0) ||
     plan.appId!==pkg || plan.direction!=="down" || plan.total!==2 || plan.scrollReview!=="store" ||
     first.operation!=="plan" || first.state!=="done" || first.target!=="network.itonami.app" ||
     first.stepId!==plan.planId || model.stepId!==plan.planId || model.outcome!=="generated" ||
     model.engine!=="llama.cpp" || !/^[1-9]\d*$/.test(model.outputTokens) ||
     open.operation!=="launch" || open.target!==pkg || open.state!=="foreground" ||
     open.stepId!==plan.launchStepId || launch.stepId!==open.stepId || launch.packageId!==pkg ||
     launch.foregroundEvidence!=="signed-target" || launch.state!=="foreground" ||
     observed.launchStepId!==open.stepId || scroll.operation!=="scroll_down" || scroll.target!==pkg ||
     observed.scrollStepId!==scroll.stepId || scroll.stepId!==plan.scrollStepId) return "fail";
  if(observed.decision==="deny") return observed.before===observed.after && plan.completed===1 &&
    plan.state==="stopped" && scroll.state==="denied" && !p.HomeScreenEffect.length ? "pass" : "fail";
  const [move]=p.HomeScreenEffect;
  if(!move) return "incomplete";
  const delta=observed.after-observed.before;
  return observed.decision==="allow" && p.HomeScreenEffect.length===1 && move.target===pkg &&
    move.tool===scroll.operation && move.sessionId===plan.sessionId && move.stepId===scroll.stepId &&
    move.before===String(observed.before) && move.after===String(observed.after) &&
    /^[1-9]\d*$/.test(move.height) && Number(move.height)<=32768 && delta>0 && delta<=Number(move.height)*0.75 &&
    plan.completed===2 && plan.state==="done" && scroll.state==="done" ? "pass" : "fail";
}
