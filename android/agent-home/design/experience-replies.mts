import {evaluate,type Observation} from "./experience-check.mts";

// A comparable read position need not use the same addressing system.
// Do not store the actual conversation, message ID, or revision token here.
type Probe={matched:boolean;hasPosition:boolean;hasRevision:boolean;stablePosition?:boolean;stableRevision?:boolean};
export function assessPosition(probe:Probe){
  if(!probe.matched || !probe.hasPosition || !probe.hasRevision ||
     probe.stablePosition===undefined || probe.stableRevision===undefined) return "blocked";
  return probe.stablePosition && probe.stableRevision?"pass":"fail";
}

const observations:Observation[]=[
  {product:"Codex",revision:"0.177.3",observedAt:"2026-12-20T07:09:32.643Z",
    observationId:"codex-read-position-20261220-0709",scenarioId:"unread-position",kind:"product",
    environment:"local app-server stdio, experimental API, thread/read, includeTurns=false",
    evidence:"Two metadata reads matched the thread. Same firstUnread turn ID and readState revision.",
    outcome:assessPosition({matched:true,hasPosition:true,hasRevision:true,stablePosition:true,stableRevision:true})},
  {product:"Orca",revision:"1.4.311",observedAt:"2026-12-20T07:09:38Z",
    observationId:"orca-agent-position-20261220-0709",scenarioId:"unread-position",kind:"product",
    environment:"local agent show by session ID",
    evidence:"Matched session, place state done. No read position or revision on this surface. Other surfaces untested.",
    outcome:assessPosition({matched:true,hasPosition:false,hasRevision:false})},
];
export const positionComparison=evaluate(observations).find(r=>r.scenarioId==="unread-position")!;

// A metadata probe is never sufficient evidence for the UI task.
export function assessReplyJump(result:{
  hasNotice:boolean; autoSwitched:boolean; revealedInOtherChat:boolean; firstOrdinal:number;
  focusedOrdinal:number; before:number; after:number; draftRetained:boolean; effects:number
}){
  return result.hasNotice && !result.autoSwitched && !result.revealedInOtherChat &&
    Number.isSafeInteger(result.firstOrdinal) && result.firstOrdinal>0 && result.focusedOrdinal===result.firstOrdinal &&
    Number.isSafeInteger(result.before) && result.before>0 && result.after===result.before-1 &&
    result.draftRetained && result.effects===0;
}
