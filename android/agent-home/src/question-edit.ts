import type {Session,Turn} from "./session.ts";
import {describeResult} from "./inference.ts";
import {locked} from "./lookup.ts";

type Step=Session["steps"][number];
type Address={sessionId:string;stepId:string;questionOrdinal:number;resultOrdinal:number;outcome:string};
type Candidate={address:Address;step:Step;question:Turn;failure:Turn;text:string;reply:string};
const candidates=new WeakMap<Session,Candidate>();

// Called only by the composer. Neither a planner prompt nor the text of an
// assistant response is a source of user input. Do not serialize this binding.
export function trackQuestion(s:Session,step:Step,submitted:string){
  const questionOrdinal=s.turns.length, question=s.turns.at(-1);
  const {sessionId,stepId}=step;
  const text=submitted.trim();
  if(!text || text.length>1500 || /[\r\n]/.test(text) || question?.by!=="me" ||
     question.text!==text || step.sessionId!==s.sessionId || s.steps.at(-1)!==step ||
     step.state!=="pending" || !["plan","context"].includes(step.operation)) return;
  return ()=>{
    const failure=s.turns[questionOrdinal], result=step.inference;
    if(step.state!=="unavailable" || !result ||
       !["busy","timeout","model-needed","model-failed","too-long"].includes(result.outcome) ||
       s.turns.length!==questionOrdinal+1 || failure?.by!=="assistant" ||
       failure.text!==describeResult(result) || s.turns[questionOrdinal-1]!==question ||
       s.steps.at(-1)!==step) return;
    const address=Object.freeze({sessionId,stepId,questionOrdinal,resultOrdinal:questionOrdinal+1,outcome:result.outcome});
    // Keep the shown result: its wording may differ if the system language changes later.
    candidates.set(s,{address,step,question,failure,text,reply:failure.text});
  };
}

export function questionEdit(s:Session){
  const candidate=candidates.get(s);
  if(!candidate) return;
  const {address,step,question,failure,text,reply}=candidate;
  if(s.sessionId!==address.sessionId || step.sessionId!==s.sessionId || step.stepId!==address.stepId ||
     step.state!=="unavailable" || step.inference?.outcome!==address.outcome ||
     s.steps.findLast(r=>["plan","context","turn"].includes(r.operation))!==step ||
     s.turns[address.questionOrdinal-1]!==question || question.by!=="me" || question.text!==text ||
     s.turns[address.resultOrdinal-1]!==failure || failure.by!=="assistant" ||
     failure.text!==reply) return;
  return address;
}

export function editQuestion(active:Session,s:Session,address:Address){
  if(active!==s || s.draft!=="" || locked(s) || questionEdit(s)!==address) return false;
  s.draft=s.turns[address.questionOrdinal-1].text;
  candidates.delete(s);
  return true;
}
