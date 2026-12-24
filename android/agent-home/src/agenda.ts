import {lang,msg} from "./messages.ts";
import {baseline, describeEvent, display, type Baseline, type EventRow} from "./changes.ts";
import type {Session} from "./session.ts";
import {describeResult, type InferenceResult} from "./inference.ts";

const minute = (at:string) => Math.floor(Date.parse(at) / 60000);
const offsets = [30, 60, 90];
const letters = ["A", "B", "C"];
type Status = "offered" | "no-candidate" | "requested" | "stale" | "rejected" | "cancelled" | "drafted";
export type Review = {
  sourceId:string; event:EventRow; count:number; schedule:string; mask:boolean[];
  status:Status; stepId?:string; draftId?:string;
};
function scheduleKey(calendar:Baseline) {
  return JSON.stringify([...calendar.events.values()].map(e=>JSON.stringify([e.eventId,e.title,e.at])).sort());
}
function choices(event:EventRow, calendar:Baseline) {
  const start = new Date(event.at);
  const occupied = new Set([...calendar.events.values()].map(e=>minute(e.at)));
  return offsets.map(delta=>{
    const next = new Date(start.getTime() + delta * 60000);
    return next.toDateString() === start.toDateString() && next.getTimezoneOffset() === start.getTimezoneOffset()
      && !occupied.has(minute(event.at) + delta);
  });
}

// Only an entry whose own start moved or appeared triggers a suggestion.
// Without durations Home cannot attest to a free interval.
export function findReview(before:Baseline, current:Baseline, sourceId:string, clock=Date.now()) {
  for (const event of current.events.values()) {
    const prior=before.events.get(event.eventId);
    if (Date.parse(event.at)<=clock || (prior && minute(prior.at)===minute(event.at))) continue;
    const peers=[...current.events.values()].filter(e=>e.eventId!==event.eventId && minute(e.at)===minute(event.at));
    if (!peers.length) continue;
    const mask=choices(event,current);
    const review:Review={sourceId,event,count:peers.length+1,schedule:scheduleKey(current),mask,
      status:mask.includes(true)?"offered":"no-candidate"};
    const pair={first:display(event.title),second:display(peers[0].title)};
    const summary=peers.length>1 ? msg("agenda.conflictMore",{...pair,count:peers.length-1}) : msg("agenda.conflict",pair);
    return {review,summary:summary+(review.status==="no-candidate"?" "+msg("agenda.noCandidate"):"")};
  }
}

const option = (ok:boolean,i:number) => letters[i]+" "+offsets[i]+"分後 "+(ok?"○":"×");
export function acceptsChoice(mask:boolean[], answer:string|null) {
  const i=mask.indexOf(true);
  return mask.length===offsets.length && i>=0 && (answer?.trim()===letters[i] || answer?.trim()===option(true,i));
}
export function suggestionPrompt(mask:boolean[]) {
  return "同じ開始時刻の予定が2件以上あります。開始が重ならない最も早い候補を選んでください。"+
    "選択肢のうち ○ だけが候補です。答えは A、B、C の英字1文字だけです。\n"+
    mask.map(option).join("\n");
}
function valid(s:Session, active:Session, r:Review, rows:EventRow[]|undefined) {
  const fresh=rows && baseline([],rows);
  return s===active && s.watching && s.review===r && !!fresh &&
    Date.parse(r.event.at)>Date.now() && r.schedule===scheduleKey(fresh) &&
    choices(r.event,fresh).every((ok,i)=>ok===r.mask[i]);
}

export function startReview(s:Session, active:Session, r:Review, rows:EventRow[]|undefined) {
  if (r.status!=="offered" || !valid(s,active,r,rows)) return;
  r.status="requested";
  if (!s.saved && !s.turns.some(t=>t.by==="me")) s.title=msg("request.rescheduleTitle");
  s.turns.push({by:"me",text:msg("request.reschedule")});
  return suggestionPrompt(r.mask);
}

export function finishReview(s:Session, active:Session, r:Review, rows:EventRow[]|undefined,
    stepId:string, answer:string|null, receipt?:InferenceResult) {
  if (r.status!=="requested" || r.stepId!==stepId || s.review!==r) return;
  if (!valid(s,active,r,rows)) {
    r.status="stale";
    s.turns.push({by:"assistant",text:msg("agenda.stale")});
    return;
  }
  const index=r.mask.indexOf(true);
  if (index<0 || receipt?.outcome!=="generated" || !receipt.tokens || !acceptsChoice(r.mask,answer)) {
    r.status="rejected";
    s.turns.push({by:"assistant",text:msg("agenda.rejected")});
    return;
  }
  const at=new Date(Date.parse(r.event.at)+offsets[index]*60000).toISOString();
  const target=describeEvent({...r.event,at});
  const reason=msg((["agenda.after30","agenda.after60","agenda.after90"] as const)[index]);
  const caveat=msg("agenda.caveat");
  const resourceId=s.sessionId+"-r"+s.assets.length;
  s.assets.push({kind:"file",sessionId:s.sessionId,resourceId,title:msg("agenda.noteTitle")+".md",source:"awai://home/agenda-draft",
    body:["# "+msg("agenda.noteTitle"),"",msg("agenda.current",{event:describeEvent(r.event)}),
      msg("agenda.candidate",{event:target}),"",reason,msg("agenda.noOverlap"),caveat].join("\n")});
  r.status="drafted";
  r.draftId=resourceId;
  s.turns.push({by:"assistant",text:reason+"\n"+msg("agenda.offer",{event:target})+(lang()==="ja"?"":" ")+caveat,ref:resourceId,
    generatedBy:msg("agenda.checked",{origin:describeResult(receipt)})});
}
