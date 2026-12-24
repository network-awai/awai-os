import {msg} from "./messages.ts";
import {create,sessionTitle,type Session,type Turn} from "./session.ts";
import {isExchange} from "./context.ts";
import {locked,type Landing} from "./lookup.ts";

// Identity, not a title or a restored session ID, connects two live chats.
// Do not persist this link or reconstruct it from untrusted transcript text.
type Origin={
  parent:Session; parentId:string; childId:string; index:number;
  question:Turn; answer:Turn; childQuestion:Turn; childAnswer:Turn;
  q:string; a:string;
};
const origins=new WeakMap<Session,Origin>();
const unique=(items:readonly Session[],s:Session)=>!!s.sessionId &&
  items.includes(s) && items.filter(item=>item.sessionId===s.sessionId).length===1;

export function forkAt(items:readonly Session[],parent:Session,index:number,answer:Turn,id:string){
  if(items[0]!==parent || !unique(items,parent) || locked(parent) || !id || items.some(s=>s.sessionId===id) ||
     !isExchange(parent,index) || parent.turns[index]!==answer) return;
  const question=parent.turns[index-1];
  const child=create(id,parent.botId);
  // Session titles are projected. Never promote a later private question.
  child.title=msg("branch.title",{title:Array.from(sessionTitle(parent)).slice(0,28).join("")});
  child.watching=false;
  // Deliberate allowlist: no resource IDs, attached excerpts, tool results,
  // model provenance, pending actions, drafts, vault bindings or watches.
  child.turns=parent.turns.slice(0,index+1).map(({by,text})=>({by,text}));
  origins.set(child,{parent,parentId:parent.sessionId,childId:id,index,question,answer,
    childQuestion:child.turns[index-1],childAnswer:child.turns[index],q:question.text,a:answer.text});
  return child;
}

export function forkRow(items:readonly Session[],child:Session){
  const o=origins.get(child);
  if(!o || child.sessionId!==o.childId || o.parent.sessionId!==o.parentId ||
     !unique(items,child) || !unique(items,o.parent)) return;
  const {parent,index}=o;
  if(!isExchange(parent,index) || !isExchange(child,index) ||
     parent.turns[index]!==o.answer || parent.turns[index-1]!==o.question ||
     child.turns[index]!==o.childAnswer || child.turns[index-1]!==o.childQuestion ||
     o.answer.text!==o.a || o.question.text!==o.q || o.childAnswer.text!==o.a || o.childQuestion.text!==o.q) return;
  return {sessionId:o.childId,parentSessionId:o.parentId,answerOrdinal:index+1};
}

// Landing always targets the same answer on either side of the split.
export function forkLanding(items:readonly Session[],active:Session,child:Session):Landing|undefined{
  const row=forkRow(items,child);
  if(!row || items[0]!==active || locked(child)) return;
  const parent=origins.get(child)!.parent;
  if((active!==child && active!==parent) || locked(parent)) return;
  const session=active===child ? parent : child;
  const ordinal=row.answerOrdinal;
  return {session,location:{hitId:"fork-"+child.sessionId,sessionId:session.sessionId,kind:"assistant",ordinal},
    start:0,end:session.turns[ordinal-1].text.length};
}

export function forkTargets(items:readonly Session[],parent:Session){
  const targets=new Map<number,Session[]>();
  if(items[0]!==parent) return targets;
  for(const child of items){
    if(origins.get(child)?.parent!==parent) continue;
    const row=forkRow(items,child);
    if(!row) continue;
    const list=targets.get(row.answerOrdinal)??[];
    list.push(child);
    targets.set(row.answerOrdinal,list);
  }
  return targets;
}
