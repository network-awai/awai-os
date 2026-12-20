import {contextBundle, isExchange, quotePrompt, type Citation, type ContextUse, type QuestionBundle, type SubmittedQuote} from "./context.ts";
import {currentMaterial,type Material} from "./topic-material.ts";
import type {Session, Turn} from "./session.ts";

function capture(s:Session,i:number) {
  const question=s.turns[i-1], answer=s.turns[i];
  return {i, question, answer, q:question.text, a:answer.text};
}
type Exchange=ReturnType<typeof capture>;
export type Topic={owner:Session; anchor:Exchange; latest?:Exchange};

export function startTopic(active:Session,s:Session,i:number):Topic|undefined {
  if (active===s && isExchange(s,i)) return {owner:s,anchor:capture(s,i)};
}

function matches(s:Session,p:Exchange) {
  return isExchange(s,p.i) && s.turns[p.i-1]===p.question && s.turns[p.i]===p.answer &&
    p.question.text===p.q && p.answer.text===p.a;
}

// Reserve room for both speakers even when the first answer is long.
// The exact excerpts below are also the ones displayed before and after review.
export function topicSources(active:Session,topic:Topic,material?:Material) {
  const {owner,anchor,latest}=topic;
  if (owner!==active || !matches(active,anchor) || (latest && !matches(active,latest))) return null;
  const quotes:SubmittedQuote[]=[], uses:Omit<ContextUse,"stepId">[]=[];
  for (const p of latest?[anchor,latest]:[anchor]) {
    const slot=p===anchor?"A":"B", title=p===anchor?"話題の起点":"直前のやりとり";
    const q=Array.from(p.q), a=Array.from(p.a);
    const limit=material ? (latest?160:320) : latest?330:540;
    const excerpt=q.length>limit || a.length>limit;
    const clip=(chars:string[])=>chars.slice(0,limit).join("")+(chars.length>limit?"…":"");
    quotes.push({slot,perSpeakerLimit:limit,label:title+" · "+p.i+"–"+(p.i+1),excerpt,
      text:title+"\nあなた　"+clip(q)+"\nManimani　"+clip(a)});
    uses.push({sessionId:owner.sessionId,kind:"exchange",sourceId:(p.i-1)+"-"+p.i,slot,
      exchangeRole:p===anchor?"anchor":"latest",excerpt:String(excerpt),comparison:"none"});
  }
  if (material) {
    const source=currentMaterial(active,topic,material);
    if (!source || !source.text.trim()) return null;
    const slot=latest?"C":"B";
    quotes.push({slot,label:source.label,excerpt:source.excerpt,text:source.text,
      range:(source.start+1)+"–"+source.end+" 文字目"});
    uses.push({sessionId:active.sessionId,kind:source.kind,slot,sourceId:source.id,exchangeRole:"none",
      rangeStart:source.start,rangeEnd:source.end,...(source.page?{sourcePage:source.page}:{}),
      excerpt:String(source.excerpt),comparison:"none"});
  }
  return {quotes,uses};
}
export function topicBundle(active:Session,topic:Topic,question:string,material?:Material):QuestionBundle|null {
  const sources=topicSources(active,topic,material);
  if (!question.trim() || !sources) return null;
  const prompt=quotePrompt(sources.quotes[0].text,question,sources.quotes[1]?.text,sources.quotes[2]?.text);
  if (new TextEncoder().encode(prompt).length>6144) return null;
  return {...sources,prompt,expected:undefined};
}

// Enter and the ordinary submit button can only ask a question while an
// exchange is selected. Only the separate action button can take the draft
// to the existing planner. A retained topic is an address, never its text.
export function composerRequest(active:Session,s:Session,draft:string,attached:Citation[],
    topic:Topic|undefined,intent:"send"|"action",material?:Material) {
  if (active!==s || !draft.trim() || draft!==s.draft || (material && material.topic!==topic)) return null;
  if (intent==="action") {
    if (!topic || attached.length || !topicSources(active,topic) ||
        s.steps.some(r=>["pending","executing","launching","awaiting"].includes(r.state))) return null;
    return {kind:"request" as const,input:draft,retainedTopic:(topic.anchor.i-1)+"-"+topic.anchor.i};
  }
  if (!topic && !attached.length) return {kind:"request" as const,input:draft};
  if (topic && attached.length) return null;
  const payload=topic ? topicBundle(active,topic,draft,material) : contextBundle(active,attached,draft);
  return payload ? {kind:"question" as const,input:draft,payload} : null;
}

// Bind the continuation to this pending reviewed request. No scan of the tail
// for "some assistant reply": unrelated operations may also append turns.
export function trackTopic(topic:Topic,request:Session["steps"][number],question:Turn) {
  const s=topic.owner, index=s.turns.length-1, text=question.text;
  if (s.steps.at(-1)!==request || request.sessionId!==s.sessionId || request.state!=="pending" ||
      request.operation!=="context" || s.turns[index]!==question || question.by!=="me") return;
  return (active:Session,current:Topic|undefined) => {
    if (current!==topic || active!==s || request.state!=="done" || request.handoff!=="reviewed" ||
        request.inference?.outcome!=="generated" || request.inference.tokens<=0 || s.turns.length!==index+2 ||
        s.turns[index]!==question || question.text!==text || !isExchange(s,index+1) ||
        !topicSources(active,topic)) return current;
    return {...topic,latest:capture(s,index+1)};
  };
}
