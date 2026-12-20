import type {Session} from "./session.ts";
import type {ReplyAddress} from "./reply-position.ts";
import {isExchange} from "./context.ts";

// Ordinals are one-based throughout navigation. Keep the underlying transcript,
// message identities and resource references unchanged.
const pageSize=24;
export function transcriptPage(s:Session,ordinal=s.turns.length){
  const total=s.turns.length;
  const boundary=(page:number)=>{
    const start=Math.max(0,total-(page+1)*pageSize);
    if(start===1) return 0;
    // Both neighboring pages use this same boundary. Give a leading
    // answer its question, even when this makes a 25-message page.
    return isExchange(s,start)?start-1:start;
  };
  let page=Number.isSafeInteger(ordinal) && ordinal>=1 && ordinal<=total ?
    Math.floor((total-ordinal)/pageSize) : 0;
  if(page && ordinal>boundary(page-1)) page--;
  const start=boundary(page),end=page?boundary(page-1):total;
  return {start,end,total,older:start||undefined,newer:end<total?end+1:undefined};
}

export type TranscriptCursor={session:Session;total:number;ordinal:number;focus:"match"|"first"|"last"|ReplyAddress};
export function transcriptCursor(session:Session,ordinal:number,focus:TranscriptCursor["focus"]){
  if(!Number.isSafeInteger(ordinal) || ordinal<1 || ordinal>session.turns.length) return;
  return {session,total:session.turns.length,ordinal,focus};
}

export function currentCursor(s:Session,cursor:TranscriptCursor|undefined){
  return cursor?.session===s && cursor.total===s.turns.length ? cursor : undefined;
}
