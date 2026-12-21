import {evaluate,type Observation} from "./experience-check.mts";
import type {project} from "../src/session.ts";

// The CLI contracts describe entry points only, not transcript isolation.
const references:Observation[]=[
  {product:"Codex",revision:"0.177.3",environment:"codex fork --help",
    evidence:"Fork addresses an existing interactive session by ID with an optional new prompt."},
  {product:"Orca",revision:"1.4.311",environment:"orca agent --help",
    evidence:"Launch, read and send address chats. This command list does not establish a fork at a reply."}
].map(({product,...row})=>({...row,product:product as "Codex"|"Orca",scenarioId:"fork",
  observationId:"fork-cli-"+product,observedAt:"2026-12-20T04:48:51Z",kind:"reference",outcome:"documented"}));
export const forkComparison=evaluate(references).find(r=>r.scenarioId==="fork")!;

// Before sending anything, verify a single live branch in a two-chat trial.
// The parent can have its own resources and receipts. Body equality, visible
// focus and the answer to the follow-up require separate observations.
export function assessFork(p:ReturnType<typeof project>,source:string,child:string,ordinal:number){
  if(!p.HomeSessionFork.length) return "incomplete";
  const [row]=p.HomeSessionFork;
  if(!source || !child || source===child || !Number.isSafeInteger(ordinal) || ordinal<2 ||
     p.HomeSessionFork.length!==1 || row.parentSessionId!==source || row.sessionId!==child ||
     row.answerOrdinal!==ordinal || p.HomeSession.length!==2 ||
     !p.HomeSession.some(s=>s.sessionId===source) ||
     !p.HomeSession.some(s=>s.sessionId===child && !s.savedId && s.state==="waiting")) return "fail";
  const watch=p.HomeSessionCapability.filter(r=>r.sessionId===child && r.operation==="observe");
  if(watch.length!==1 || watch[0].readiness!=="paused") return "fail";
  const inherited=[...p.HomeSessionResource,...p.HomeSessionStep,...p.HomeContextUse,
    ...p.HomePlannerMandate,...p.HomeInferenceResult,...p.HomeScreenEffect,...p.HomeToolProposal];
  return inherited.some(r=>r.sessionId===child)?"fail":"pass";
}
