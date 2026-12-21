import type {Session, Turn} from "./session.ts";
import {locked} from "./lookup.ts";

type Step=Session["steps"][number];
type Entry={ordinal:number;turn:Turn;step:Step};
type Queue={revision:string;entries:Entry[]};
// These are navigation hints for one unlocked Home instance. Copying a
// transcript, forking, or restoring a vault entry never copies its queue.
const queues=new WeakMap<Session,Queue>();
const seen=new WeakSet<Step>();
let revision=0;
const nextRevision=()=>"reply-"+(++revision);

export function noticeReply(owner:Session,active:Session,step:Step,previousLength:number){
  const turn=owner.turns[previousLength];
  if(owner===active || owner.sessionId===active.sessionId || seen.has(step) ||
     step.sessionId!==owner.sessionId || !owner.steps.includes(step) ||
     step.target!=="network.itonami.app" || !["plan","turn","context"].includes(step.operation) ||
     step.state!=="done" || step.inference?.outcome!=="generated" || step.inference.tokens<1 ||
     owner.turns.length!==previousLength+1 || turn?.by!=="assistant" || !turn.generatedBy) return;
  seen.add(step);
  const entries=queues.get(owner)?.entries??[];
  entries.push({turn,step,ordinal:previousLength+1});
  queues.set(owner,{revision:nextRevision(),entries});
}

export function replyPosition(s:Session){
  const queue=queues.get(s),first=queue?.entries[0];
  if(!queue || !first || s.turns[first.ordinal-1]!==first.turn || first.step.sessionId!==s.sessionId ||
     first.step.state!=="done" || !s.steps.includes(first.step)) return {unreadCount:0};
  return {unreadCount:queue.entries.length,firstUnread:first.ordinal,readRevision:queue.revision};
}

export type ReplyAddress={sessionId:string;firstUnread:number;readRevision:string};
export function replyDestination(items:Session[],address:ReplyAddress){
  const matches=items.filter(s=>s.sessionId===address.sessionId);
  if(matches.length!==1 || locked(items[0]) || locked(matches[0])) return;
  const current=replyPosition(matches[0]);
  if(current.unreadCount && current.readRevision===address.readRevision &&
     current.firstUnread===address.firstUnread) return matches[0];
}

// Call only after an explicit history jump has focused the exact answer.
export function acknowledgeReply(items:Session[],address:ReplyAddress){
  const s=replyDestination(items,address);
  if(!s || s!==items[0]) return false;
  const queue=queues.get(s)!;
  queue.entries.shift();
  if(queue.entries.length) queue.revision=nextRevision();
  else queues.delete(s);
  return true;
}
