import {msg} from "./messages.ts";
import type {Session} from "./session.ts";
import type {InferenceResult} from "./inference.ts";

type Step=Session["steps"][number];
type Decision="approved"|"declined";
type Action="launch"|"read"|"scroll";
type Choice={action:Action;decision:Decision;surface:"home"|"store"};
// A failed launch may be followed by a separate offer to read. Neither
// choice is a capability, and neither survives copying or restoring a log.
const choices=new WeakMap<Step,{owner:Session;first:Choice;fallback?:Choice}>();
const turns=new WeakMap<Step,{owner:Session;handoff?:Decision|"delegated";generation?:Decision}>();

export function observeTurn(s:Session,r:Step,result:InferenceResult|undefined,raw:unknown){
  if(turns.has(r) || r.sessionId!==s.sessionId || r.target!=="network.itonami.app") return;
  const handoff=result?.outcome==="not-sent" ? (r.handoff?undefined:"declined") :
    r.handoff==="reviewed"?"approved":r.handoff==="delegated" && r.operation==="plan"?"delegated":undefined;
  const review=raw && typeof raw==="object" && Object.hasOwn(raw,"generationReview")
    ? (raw as {generationReview:unknown}).generationReview : undefined;
  const generation=!handoff || handoff==="declined" || !result ? undefined :
    review==="approved" ? "approved" :
    review==="declined" && result.outcome==="cancelled" ? "declined" : undefined;
  turns.set(r,{owner:s,handoff,generation});
}

// Called from trusted user clicks, never answer(), timers or session teardown.
export function observeChoice(s:Session,active:Session,r:Step,decision:Decision,action:Action,
                              surface:"home"|"store"="home"){
  if(s!==active || r.sessionId!==s.sessionId || !s.steps.includes(r)) return;
  const old=choices.get(r);
  const choice={action,decision,surface};
  if(surface==="store" && (action!=="scroll" || r.target!=="network.awai.store")) return;
  if(r.operation==="launch" && (r.state==="blocked" || r.state==="failed") &&
     action==="read" && decision==="approved" && surface==="home" && old?.owner===s &&
     old.first.action==="launch" && old.first.decision==="approved" && !old.fallback){
    old.fallback=choice;
    return;
  }
  if(old || r.state!=="pending" || !r.expiresAt || Date.now()>=r.expiresAt) return;
  const valid=r.operation==="launch" ? action==="launch" || action==="read" :
    r.operation==="page-request" || r.operation==="page-note" ? action==="read" :
    ["scroll_down","scroll_up","scroll_sequence","scroll_to_edge"].includes(r.operation) && action==="scroll";
  if(valid) choices.set(r,{owner:s,first:choice});
}

export function observedReviews(s:Session){
  const summary={sessionId:s.sessionId,homeApproved:0,homeDeclined:0,delegated:0,homeUnknown:0,
    generationApproved:0,generationDeclined:0,generationUnknown:0,actionApproved:0,actionDeclined:0};
  for(const r of new Set(s.steps)){
    if(r.sessionId!==s.sessionId) continue;
    const turn=turns.get(r);
    if(turn?.owner===s){
      if(turn.handoff==="approved") summary.homeApproved++;
      else if(turn.handoff==="declined") summary.homeDeclined++;
      else if(turn.handoff==="delegated") summary.delegated++;
      else summary.homeUnknown++;
      if(turn.generation==="approved") summary.generationApproved++;
      else if(turn.generation==="declined") summary.generationDeclined++;
      else if(turn.handoff!=="declined") summary.generationUnknown++;
    }
    const items=choices.get(r);
    if(items?.owner===s) for(const item of [items.first,items.fallback]){
      if(item?.decision==="approved") summary.actionApproved++;
      if(item?.decision==="declined") summary.actionDeclined++;
    }
  }
  return summary;
}

function choiceText({action,decision,surface}:Choice){
  const yes=decision==="approved";
  if(surface==="store") return msg(yes?"review.storeScrollYes":"review.storeScrollNo");
  return msg(action==="read" ? yes?"review.homeReadYes":"review.homeReadNo" :
    action==="launch" ? yes?"review.homeLaunchYes":"review.homeLaunchNo" :
    yes?"review.homeScrollYes":"review.homeScrollNo");
}
export function actionReviewText(s:Session,r:Step){
  const items=choices.get(r);
  if(items?.owner!==s) return;
  return [items.first,items.fallback].map(item=>item ?
    choiceText(item) : "").filter(Boolean).join(" · ");
}

export type ReviewSummary=ReturnType<typeof observedReviews>;
