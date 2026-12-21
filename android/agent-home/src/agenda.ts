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
    const summary="「"+display(event.title)+"」と「"+display(peers[0].title)+"」"+
      (peers.length>1?" ほか"+(peers.length-1)+"件":"")+"は開始時刻が同じです。";
    return {review,summary:summary+(review.status==="no-candidate"?" 当日中の候補が見つかりません。":"")};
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
  if (!s.saved && !s.turns.some(t=>t.by==="me")) s.title="予定の調整";
  s.turns.push({by:"me",text:"開始時刻が重ならない候補を調べて、調整メモを作って。"});
  return suggestionPrompt(r.mask);
}

export function finishReview(s:Session, active:Session, r:Review, rows:EventRow[]|undefined,
    stepId:string, answer:string|null, receipt?:InferenceResult) {
  if (r.status!=="requested" || r.stepId!==stepId || s.review!==r) return;
  if (!valid(s,active,r,rows)) {
    r.status="stale";
    s.turns.push({by:"assistant",text:"予定または会話の状態が変わったため、候補を破棄しました。"});
    return;
  }
  const index=r.mask.indexOf(true);
  if (index<0 || receipt?.outcome!=="generated" || !receipt.tokens || !acceptsChoice(r.mask,answer)) {
    r.status="rejected";
    s.turns.push({by:"assistant",text:"開始時刻と照合できる候補が得られませんでした。予定は変更していません。"});
    return;
  }
  const at=new Date(Date.parse(r.event.at)+offsets[index]*60000).toISOString();
  const target=describeEvent({...r.event,at});
  const reason=index===0?"30分後の開始を提案します。"
    :offsets.slice(0,index).map(n=>n+"分後").join("と")+"は別の予定が始まるため、"+offsets[index]+"分後を提案します。";
  const caveat="終了時刻は未確認です。予定は変更していません。";
  const resourceId=s.sessionId+"-r"+s.assets.length;
  s.assets.push({kind:"file",sessionId:s.sessionId,resourceId,title:"予定の調整案.md",source:"awai://home/agenda-draft",
    body:["# 予定の調整案","","現在　"+describeEvent(r.event),"候補　"+target,"",reason,
      "共有された予定に、候補と同じ開始時刻はありません。",caveat].join("\n")});
  r.status="drafted";
  r.draftId=resourceId;
  s.turns.push({by:"assistant",text:reason+"\n候補は "+target+" です。"+caveat,ref:resourceId,
    generatedBy:describeResult(receipt)+" · 端末の予定と照合済み"});
}
