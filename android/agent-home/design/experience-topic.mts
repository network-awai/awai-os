import {evaluate,type Observation} from "./experience-check.mts";
import type {project} from "../src/session.ts";

// These CLI contracts address a session. They do not tell us what history
// the model saw or how accurately either product answers a follow-up.
const references:Observation[]=[
  {product:"Codex",revision:"0.177.3",environment:"codex exec resume --help",
    evidence:"A prompt may be supplied after a session ID or thread name."},
  {product:"Orca",revision:"1.4.311",environment:"orca agent send --help",
    evidence:"The command accepts a message and a chat agent session ID."}
].map(({product,...fields})=>({...fields,product:product as "Codex"|"Orca",
  scenarioId:"topic",observationId:"topic-cli-"+product,observedAt:"2026-12-20T02:04:18Z",
  kind:"reference",outcome:"documented"}));
export const topicComparison=evaluate(references).find(r=>r.scenarioId==="topic")!;

// Isolated trial: two existing pairs, three more reviewed answers. Verify the
// source addresses and receipts only. No prompt, answer or selection count is
// available in this projection. A recording and answer check remain separate.
export function assessTopicLinks(p:ReturnType<typeof project>){
  const {HomeSessionStep:steps,HomeInferenceResult:results,HomeContextUse:uses}=p;
  if (steps.length<3 || results.length<3 || uses.length<5) return "incomplete";
  const id=steps[0].sessionId;
  if (!id || steps.length!==3 || results.length!==3 || uses.length!==5 ||
      new Set(steps.map(r=>r.stepId)).size!==3) return "fail";
  for(const [i,step] of steps.entries()){
    const valid=results.some(r=>r.stepId===step.stepId && r.sessionId===id && r.outcome==="generated" &&
      r.engine==="llama.cpp" && !!r.model && Number(r.outputTokens)>0);
    if(!valid || !step.stepId || step.sessionId!==id || step.operation!=="context" ||
      step.state!=="done" || step.handoff!=="reviewed" || step.target!=="network.itonami.app") return "fail";
    const matches=(slot:string,role:string,source:string)=>uses.some(u=>u.sessionId===id &&
      u.stepId===step.stepId && u.slot===slot && u.kind==="exchange" && u.sourceId===source && u.exchangeRole===role);
    if(!matches("A","anchor","0-1") || (i && !matches("B","latest",i===1?"4-5":"6-7"))) return "fail";
  }
  return "pass";
}
