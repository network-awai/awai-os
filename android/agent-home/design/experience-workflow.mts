import {integrated} from "./experience-integrated.mts";
import type {project} from "../src/session.ts";
import {evaluate,type Observation} from "./experience-check.mts";

// Reference controls are useful for designing this task. No app runs or
// timing data for either reference product were collected.
const controls:Observation[]=[
  {product:"Codex" as const,revision:"0.177.3",evidence:"codex exec --help lists --output-schema and --sandbox separately. Constrain the proposed goal independently of execution."},
  {product:"Orca" as const,revision:"1.4.311",evidence:"orca computer wait --help scopes a condition to an app and session. Scroll is a separate command."}
].map(r=>({...r,scenarioId:"launch-sequence",observationId:"launch-sequence-help-"+r.product,
  observedAt:"2026-12-20T04:04:00Z",environment:"CLI help only",kind:"reference",outcome:"documented"}));
export const launchSequenceComparison=evaluate(controls).find(s=>s.scenarioId==="launch-sequence")!;
export const followUpComparison=evaluate(controls.map(r=>({...r,scenarioId:"motion-follow-up" as const,
  observationId:"motion-follow-up-help-"+r.product}))).find(s=>s.scenarioId==="motion-follow-up")!;

// Isolated two-turn trial on a scrollable list. Neither successful dispatch
// nor the prior offset can substitute for either app-side observation.
type EdgeReadback={stepId:string;sessionId:string;appId:string;edge:"start"|"end";offset:number};
export function assessMotionFollowUp(p:ReturnType<typeof project>,screens:EdgeReadback[]){
  return assessMovements(p,screens,2);
}
function assessMovements(p:ReturnType<typeof project>,screens:EdgeReadback[],turns:2|3){
  const [first]=p.HomeScreenSequence,[launch]=p.HomeLaunchObservation,[tab]=p.HomeAppTarget,
    [review]=p.HomeReviewSummary,[flow]=p.HomeActionPlan;
  if(!first || p.HomeScreenSequence.length<turns || !launch || !tab || !flow || !review || screens.length<turns) return "incomplete";
  const id=tab.sessionId, app=tab.appId, steps=p.HomeSessionStep.filter(r=>r.operation!=="observe");
  if(!id || !app || !tab.resourceId || screens.length!==turns || p.HomeScreenSequence.length!==turns ||
     p.HomeAppTarget.length!==1 || p.HomeActionPlan.length!==1 || p.HomeLaunchObservation.length!==1 ||
     p.HomeInferenceResult.length!==turns || p.HomeReviewSummary.length!==1 || p.HomeScreenEffect.length ||
     steps.length!==2*turns+1 || new Set(steps.map(r=>r.stepId)).size!==steps.length ||
     [launch,review,flow,...steps].some(r=>r.sessionId!==id) ||
     launch.packageId!==app || launch.state!=="foreground" || tab.state!=="foreground" ||
     !["signed-target","signed-screen"].includes(launch.foregroundEvidence) ||
     tab.launchStepId!==launch.stepId ||
     flow.appId!==app || flow.state!=="done" || flow.destination!=="end" || flow.scrollStepId!==first.stepId ||
     flow.launchStepId!==launch.stepId || flow.planId!==first.inferenceStepId ||
     steps[1].operation!=="launch" || steps[1].stepId!==launch.stepId || steps[1].target!==app ||
     steps[1].state!=="foreground" || review.actionApproved!==turns+1 || review.actionDeclined!==0) return "fail";
  let movements=0;
  for(const [i,m] of p.HomeScreenSequence.entries()){
    const previous=p.HomeScreenSequence[i-1],up=i%2===1;
    if(i && (m.launchStepId!==launch.stepId || m.appTabId!==tab.resourceId ||
       m.priorStepId!==previous.stepId || m.priorOffset!==previous.lastPx)) return "fail";
    const model=p.HomeInferenceResult[i],screen=screens[i],turn=steps[i?2*i+1:0],move=steps[2*i+2];
    if(turn.operation!=="plan" || turn.state!=="done" || turn.target!=="network.itonami.app" ||
       model.stepId!==turn.stepId || model.sessionId!==id || model.outcome!=="generated" ||
       model.engine!=="llama.cpp" || !(Number(model.outputTokens)>0) || m.inferenceStepId!==model.stepId ||
       move.operation!=="scroll_to_edge" || move.state!=="done" || move.target!==app || move.stepId!==m.stepId ||
       m.sessionId!==id || m.target!==app || m.state!=="done" || !m.edgeVerified || m.requested!=null ||
       m.direction!==(up?"up":"down") || m.destination!==(up?"start":"end") ||
       screen.sessionId!==id || screen.appId!==app || screen.stepId!==m.stepId || screen.edge!==m.destination ||
       screen.offset!==m.lastPx || !Number.isSafeInteger(screen.offset) || (up?screen.offset!==0:screen.offset<=0))
      return "fail";
    const rows=p.HomeScreenMovement.filter(r=>r.stepId===m.stepId);
    movements+=rows.length;
    if(!rows.length || rows.length!==m.confirmed || rows.at(-1)?.afterPx!==screen.offset ||
       rows.some((r,j)=>r.sessionId!==id || r.ordinal!==j+1 || r.beforePx!==(j?rows[j-1].afterPx:m.startPx) ||
         ![r.beforePx,r.afterPx,r.heightPx].every(n=>Number.isSafeInteger(n) && n>=0) ||
         r.heightPx!==rows[0].heightPx || r.heightPx>32768 || (r.afterPx-r.beforePx)*(up?-1:1)<=0 ||
         Math.abs(r.afterPx-r.beforePx)>Math.floor(r.heightPx*3/4))) return "fail";
  }
  return first.startPx===0 && p.HomeScreenMovement.length===movements?"pass":"fail";
}
// Count observed replies within two completed tasks. The delegated trial
// starts after setup. This cannot measure taps, setup cost or elapsed time.
type MotionTrial={p:ReturnType<typeof project>;screens:EdgeReadback[]};
function motionReplies({p,screens}:MotionTrial,turns:2|3,active:boolean){
  const delegated=active?turns-1:0;
  const motion=assessMovements(p,screens,turns);
  if(motion!=="pass") return motion;
  const [role]=p.HomePlannerMandate,[r]=p.HomeReviewSummary;
  const plans=p.HomeSessionStep.filter(s=>s.operation==="plan");
  if(!role) return "incomplete";
  if(p.HomeSession.length!==1 || p.HomeSession[0].sessionId!==r.sessionId ||
     p.HomePlannerMandate.length!==1 || role.sessionId!==r.sessionId || role.actor!=="network.itonami.app" ||
     role.role!=="home.local-planner.v1" || role.resource!=="fixed-offline-templates" ||
     role.lifetime!=="foreground-conversation" || role.toolAuthority!==false ||
     role.state!==(delegated?"active":"ask") || role.delegatedHandoffs!==delegated ||
     role.fixedHandoffReview!==(delegated?"delegated":"each-operation") ||
     role.generationReview!=="each-operation" || role.otherHandoffReview!=="each-operation" ||
     r.homeDeclined!==0 || r.generationDeclined!==0 ||
     p.HomeInferenceResult.some(m=>!m.model || !/^[1-9]\d*$/.test(m.outputTokens))) return "fail";
  if(r.homeUnknown || r.generationUnknown || plans.some(p=>!p.handoff)) return "incomplete";
  if(r.homeUnknown!==0 || r.generationUnknown!==0 || r.delegated!==delegated ||
     r.homeApproved!==turns-delegated || r.generationApproved!==turns ||
     plans[0].handoff!=="reviewed" || plans.slice(1).some(p=>p.handoff!==(active?"delegated":"reviewed"))) return "fail";
  return {home:r.homeApproved,generation:r.generationApproved,action:r.actionApproved,
    replies:r.homeApproved+r.generationApproved+r.actionApproved};
}

export function compareMotionReplies(baseline:MotionTrial,delegated:MotionTrial,turns:2|3=2){
  const a=motionReplies(baseline,turns,false),b=motionReplies(delegated,turns,true);
  if(a==="fail" || b==="fail") return {outcome:"fail"} as const;
  if(a==="incomplete" || b==="incomplete") return {outcome:"incomplete"} as const;
  const path=({p}:MotionTrial)=>JSON.stringify([p.HomeAppTarget[0].appId,
    p.HomeInferenceResult.map(m=>m.model),
    p.HomeScreenMovement.map(m=>[m.ordinal,m.beforePx,m.afterPx,m.heightPx])]);
  if(baseline.p.HomeSession[0].sessionId===delegated.p.HomeSession[0].sessionId ||
     path(baseline)!==path(delegated)) return {outcome:"fail"} as const;
  return {outcome:"pass",baseline:a,delegated:b,fewerRepliesAfterSetup:a.replies-b.replies} as const;
}

// Isolated trials start on a fresh binding and never leave the conversation.
// Include answered setup dialogs, not taps, dismissals, revocations or time.
export function compareWithSetup(baseline:MotionTrial,delegated:MotionTrial,turns:2|3){
  const pair=compareMotionReplies(baseline,delegated,turns);
  if(pair.outcome!=="pass") return pair;
  const [a]=baseline.p.HomePlannerMandate,[b]=delegated.p.HomePlannerMandate;
  if(a.setupApproved==null || a.setupDeclined==null || b.setupApproved==null || b.setupDeclined==null)
    return {outcome:"incomplete"} as const;
  if(a.setupApproved!==0 || b.setupApproved<1 ||
     ![a.setupDeclined,b.setupApproved,b.setupDeclined].every(n=>Number.isSafeInteger(n) && n>=0 && n<=2147483647))
    return {outcome:"fail"} as const;
  const ordinary=pair.baseline.replies+a.setupDeclined;
  const withRole=pair.delegated.replies+b.setupApproved+b.setupDeclined;
  return {outcome:"pass",ordinary,withRole,fewerReplies:ordinary-withRole} as const;
}

export const tabSequenceComparison=evaluate(controls.map(r=>({...r,scenarioId:"tab-sequence" as const,
  observationId:"tab-sequence-help-"+r.product}))).find(s=>s.scenarioId==="tab-sequence")!;

// One isolated trial after declining a launch. Capture the selected tab before
// submitting the next turn. Its latest launch is replaced when Home proposes a new one.
export function assessTabSequence(p:ReturnType<typeof project>,goal:3|"end",
    before?:typeof p.HomeAppTarget[number],screen?:Parameters<typeof assessStoreSequence>[2]){
  const [tab]=p.HomeAppTarget,[plan]=p.HomeActionPlan,[prior]=p.HomeLaunchObservation,
    [move]=p.HomeScreenSequence,[first]=p.HomeSessionStep.filter(r=>r.operation!=="observe");
  if(!before || !tab || !plan || !prior || !move || !first || !screen) return "incomplete";
  const session=plan.sessionId,app=plan.appId,resource=before.resourceId;
  if(!resource || !before.launchStepId || p.HomeAppTarget.length!==1 || p.HomeLaunchObservation.length!==2 ||
     before.state!=="denied" || first.operation!=="launch" || first.state!=="denied" ||
     prior.state!=="denied" || prior.foregroundEvidence!=="none" || tab.state!=="foreground" ||
     [before,tab,prior,first].some(r=>r.sessionId!==session) ||
     [before.appId,tab.appId,prior.packageId,first.target].some(id=>id!==app) ||
     plan.appTabId!==resource || tab.resourceId!==resource ||
     [prior.stepId,first.stepId,plan.priorLaunchStepId].some(id=>id!==before.launchStepId) ||
     tab.launchStepId!==plan.launchStepId ||
     [plan.launchStepId,plan.planId,plan.scrollStepId].includes(before.launchStepId)) return "fail";
  const rows=p.HomeScreenMovement;
  if(rows.length!==move.confirmed || rows.some((m,i)=>
      m.sessionId!==session || m.stepId!==move.stepId || m.ordinal!==i+1 ||
      m.beforePx!==(i?rows[i-1].afterPx:move.startPx) || !Number.isSafeInteger(m.afterPx) ||
      !Number.isSafeInteger(m.heightPx) || m.heightPx<=0 || m.heightPx>32768 ||
      m.afterPx<=m.beforePx || m.afterPx-m.beforePx>Math.floor(m.heightPx*3/4)) ||
      (rows.at(-1)?.afterPx??move.startPx)!==screen.offset) return "fail";
  return assessStoreSequence({...p,HomeLaunchObservation:p.HomeLaunchObservation.slice(1),
    HomeSessionStep:p.HomeSessionStep.filter(r=>r!==first)},goal,screen);
}

// Isolated Store trial. Correlate the terminal position with an independent
// screen readback. This does not measure latency or prove consent coverage.
export function assessStoreSequence(p:ReturnType<typeof project>,goal:3|"end",
    screen?:{sessionId:string;packageId:string;stepId:string;offset:number;atEnd:boolean},
    foreground?:{launchStepId:string;reviewPackage:string;resumedSessionId:string;fullscreen:boolean;
      homeReturnsBeforeReview:number;stopVisible:boolean;positions:number[]}){
  const [plan]=p.HomeActionPlan,[launch]=p.HomeLaunchObservation,[move]=p.HomeScreenSequence,
    [model]=p.HomeInferenceResult;
  if(!plan || !launch || !move || !model || !screen) return "incomplete";
  const steps=p.HomeSessionStep.filter(r=>r.operation!=="observe");
  const app="network.awai.store",id=plan.sessionId;
  if([p.HomeActionPlan,p.HomeLaunchObservation,p.HomeScreenSequence,p.HomeInferenceResult].some(rows=>rows.length!==1) ||
     p.HomeScreenEffect.length || steps.length!==3 || !id || steps.some(s=>s.sessionId!==id) ||
     [launch,move,model,screen].some(r=>r.sessionId!==id) ||
     [plan.appId,launch.packageId,move.target,screen.packageId,steps[1].target,steps[2].target].some(x=>x!==app) ||
     plan.state!=="done" || plan.total!==2 || plan.completed!==2 || plan.scrollReview!==(foreground?"store":"home") ||
     plan.direction!=="down" || plan.planId!==model.stepId || plan.launchStepId!==launch.stepId ||
     plan.scrollStepId!==move.stepId || move.stepId!==screen.stepId || move.inferenceStepId!==model.stepId ||
     model.outcome!=="generated" || model.engine!=="llama.cpp" || !(Number(model.outputTokens)>0) ||
     launch.state!=="foreground" || launch.foregroundEvidence!=="signed-target" ||
     move.state!=="done" || move.direction!=="down" || move.lastPx!==screen.offset ||
     !Number.isSafeInteger(screen.offset) || screen.offset<0 || typeof move.startPx!=="number" ||
     !Number.isSafeInteger(move.startPx) || move.startPx<0 ||
     !Number.isSafeInteger(move.confirmed) || move.confirmed<0) return "fail";
  const expected=[["plan",model.stepId,"done"],["launch",launch.stepId,"foreground"],
    [goal==="end"?"scroll_to_edge":"scroll_sequence",move.stepId,"done"]];
  if(steps[0].target!=="network.itonami.app" || new Set(steps.map(s=>s.stepId)).size!==3 ||
      steps.some((s,i)=>s.operation!==expected[i][0] || s.stepId!==expected[i][1] || s.state!==expected[i][2])) return "fail";
  const travel=screen.offset-move.startPx;
  if(foreground){
    const {positions}=foreground;
    const trace=p.HomeScreenMovement;
    if(trace.length!==move.confirmed || trace.some((m,i)=>m.sessionId!==id || m.stepId!==move.stepId ||
      m.ordinal!==i+1 || m.beforePx!==positions[i] || m.afterPx!==positions[i+1] ||
      m.heightPx!==trace[0].heightPx || !Number.isSafeInteger(m.heightPx) || m.heightPx<=0 ||
      m.heightPx>32768 || m.afterPx-m.beforePx>Math.floor(m.heightPx*3/4))) return "fail";
    if(foreground.launchStepId!==launch.stepId || foreground.reviewPackage!==app ||
       foreground.resumedSessionId!==id || foreground.fullscreen!==true ||
       foreground.homeReturnsBeforeReview!==0 || foreground.stopVisible!==true ||
       positions.length!==move.confirmed+1 || positions[0]!==move.startPx || positions.at(-1)!==screen.offset ||
       positions.some((v,i)=>!Number.isSafeInteger(v) || (i>0 && v<=positions[i-1]))) return "fail";
  }
  if(goal==="end") return screen.atEnd===true && plan.destination==="end" && plan.requestedMoves==null &&
    move.destination==="end" && move.requested==null && move.edgeVerified &&
    (move.confirmed===0?travel===0:travel>0) ? "pass":"fail";
  return plan.requestedMoves===3 && plan.destination==null && move.destination==="count" &&
    move.requested===3 && move.confirmed===3 && !move.edgeVerified && travel>0 ? "pass":"fail";
}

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
