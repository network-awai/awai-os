import {msg} from "./messages.ts";
import {command as example,toCommand} from "./commands.ts";
// A plan is a one-turn proposal. Only Home resolves package IDs. No prompt, file,
// history, agenda, screenshot, or application list is concatenated into another turn.
import { appTarget, readIntent, proposeTool, assistantTurn, appsFor, pageBy, browse, save, proposePageNote, proposeLaunch, proposeSequence, proposeScroll, type App, type Session } from "./session.ts";

import { scopedPrompt, agrees, refusesAction, backgroundAnswer } from "../design/turn-policy.mts";
import {describeResult} from "./inference.ts";

export function readPrompt(masked:string){
  return [
    "最後の依頼を分類し、READ（ページの読み込み）、OPEN（アプリ起動）、NONE（それ以外）のどれか1語だけ答えてください。操作は実行しません。",
    "依頼：対象アプリを起動して","回答：OPEN",
    "依頼：対象アプリの資料を読み込んで","回答：READ",
    "依頼：対象アプリの使い方は？","回答：NONE",
    "依頼：対象アプリのページを会話で読んで","回答：READ",
    "依頼："+masked,"回答："
  ].join("\n");
}

// The model sees the requested operation on an alias. Only this closure can
// bind that proposal to the current local provider. Generation grants no read.
export function prepareReadPlan(s:Session,input:string,apps:App[],pages:ReadonlySet<string>) {
  const intent=readIntent(s,input,apps);
  if (!intent || intent.candidates.length!==1 || s.steps.some(r=>r.state==="pending")) return;
  const {appId,label}=intent.candidates[0];
  if (!pages.has(appId)) return;
  const selected=s.selected, index=s.steps.length;
  const launchStepId=intent.contextual ? appTarget(s)?.launchStepId : undefined;
  const prompt=readPrompt(intent.masked);
  let consumed=false;
  return {prompt,finish(active:Session,unchanged:boolean,stepId:string,answer:string,
      current:App[],readable:ReadonlySet<string>) {
    if(consumed) return false;
    consumed=true;
    const turn=s.steps[index], latest=readIntent(s,input,current)?.candidates;
    const reject=(text:string)=>{s.turns.push({by:"assistant",text});return false;};
    if (s!==active || !unchanged || selected!==s.selected || latest?.length!==1 ||
        (intent.contextual && appTarget(s)?.launchStepId!==launchStepId) ||
        latest[0].appId!==appId || latest[0].label!==label || !readable.has(appId))
      return reject(msg("ask.readChanged"));
    if (answer.trim()!=="READ" || !turn || turn.stepId!==stepId ||
        turn.inference?.outcome!=="generated" || turn.inference.tokens<1 ||
        !proposeTool(s,active,current,{pages:readable,screen:new Set()},latest[0],"read_pages",stepId))
      return reject(msg("ask.readUnclear"));
    s.turns.push({by:"assistant",text:msg("ask.readOffer",{app:label}),
      generatedBy:describeResult(turn.inference)});
    return true;
  }};
}
const noteInstruction="最後の依頼から、ページ番号とアプリ名を抜き出し、例と同じ順序で1行だけ答えてください。名前は原文のまま。実行はしません。該当しなければ NONE と答えてください。\n依頼：BookShelf の7ページ目をメモにして\n回答：NOTE 7 BookShelf\n依頼：旅行案内の第5ページをノートに保存して\n回答：NOTE 5 旅行案内\n依頼：";
function pageNumbers(input:string) {
  return [...input.normalize("NFKC").matchAll(/(?:第\s*)?([0-9]+)\s*ページ(?:目)?|(?:^|\s)page\s+([0-9]+)\b/gi)].map(m=>m[1]??m[2]);
}
function pageNoteIntent(input:string){
  return pageNumbers(input).length>0 && /メモ|ノート|\bnote\b/i.test(input) && !/https?:\/\//i.test(input);
}
export const planPrompt = (input: string) => pageNoteIntent(input) ? noteInstruction + input.trim() : scopedPrompt(input);

// Run once after consuming the matching native response, before resolving any
// app aliases, opening a consent prompt, or changing navigation. The generation
// is still observable even when its proposed action is no longer applicable.
export function acceptPlanSelection(s:Session,active:Session,step:Session["steps"][number],
    selected:string|undefined,continuous:boolean,value:string,ordinaryInput?:string){
  if(ordinaryInput!==undefined) ordinaryInput=toCommand(ordinaryInput);
  if(step.operation!=="plan" || step.state!=="done" || step.sessionId!==s.sessionId || !s.steps.includes(step)) return false;
  if(s===active && s.selected===selected && continuous) return true;
  if(ordinaryInput!==undefined && !pageNoteIntent(ordinaryInput) && backgroundAnswer(ordinaryInput,value)){
    const reply=assistantTurn(s,value.trim());
    if(step.inference) reply.generatedBy=describeResult(step.inference);
    s.turns.push(reply);
  } else {
    step.state="superseded";
    s.turns.push(assistantTurn(s,msg("ask.switched")));
  }
  return false;
}
export function destinationPrompt(masked:string) {
  return [
    "最後の依頼から一覧の移動先とアプリ名を抜き出し、例と同じ形式で1行だけ答えてください。先頭は START、末尾は END、不明なら NONE。実行はしません。",
    "依頼：BookShelf の一覧を先頭まで移動して","回答：START BookShelf",
    "依頼：BookShelf を最後までスクロールして","回答：END BookShelf",
    "依頼："+masked,"回答："
  ].join("\n");
}

// The utterance fixes the destination. Manimani must agree on the edge and
// cannot choose a different edge, invent a target or supply a gesture budget.
function edgeIntent(input:string,apps:App[]) {
  const text=input.trim();
  const named=appsFor(apps).filter(a=>a.label && text.includes(a.label));
  if (named.length!==1 || !text.startsWith(named[0].label) || refusesAction(text)) return;
  const app=named[0];
  const rest=text.slice(app.label.length).normalize("NFKC").replace(/\s/g,"");
  const match=/^(?:の)?(?:画面|一覧|リスト)?(?:を|の)?(先頭|最初|一番上|いちばん上|末尾|最後|一番下|いちばん下)(?:まで|へ|に)(?:スクロール|移動|進んで|戻って|行って)(?:して(?:ください)?|する|ください)?[。!]?$/u.exec(rest);
  if (!match) return;
  const start=/^(先頭|最初|一番上|いちばん上)$/.test(match[1]);
  return {app,edge:start?"start" as const:"end" as const,verb:start?"START":"END"};
}

// Only the originating turn can map a masked name back to its unchanged app.
export function preparePlan(input:string, apps:App[], screens:ReadonlySet<string>) {
  input=toCommand(input);
  // A label can change owners during generation, even without a tab switch.
  // Only keep local identifiers for labels that appeared in this request.
  const original=appsFor(apps).filter(a=>a.label && input.includes(a.label)).map(({label,appId})=>({label,appId}));
  const unchanged={prompt:planPrompt(input),resolve:(answer:string,current:App[])=>{
    const label=/^(?:OPEN|NOTE [0-9]+) (.+)$/u.exec(answer.trim())?.[1];
    if(label){
      const before=original.filter(a=>a.label===label);
      const after=appsFor(current).filter(a=>a.label===label);
      if(before.length!==1 || after.length!==1 || before[0].appId!==after[0].appId) return "NONE";
    }
    return answer;
  }};
  const goal=edgeIntent(input,apps);
  if ((!goal && !input.includes("スクロール")) || pageNoteIntent(input) || refusesAction(input) ||
      /https?:\/\//i.test(input)) return unchanged;
  const alias="TargetApp";
  const named=(list:App[])=>appsFor(list).filter(app=>app.label && input.includes(app.label));
  const candidates=named(apps);
  const reject={prompt:unchanged.prompt,resolve:()=>"NONE"};
  if (candidates.length!==1 || input.includes(alias)) return reject;
  const {appId,label}=candidates[0];
  if (!screens.has(appId) || input.indexOf(label)!==input.lastIndexOf(label) ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label)) return reject;
  return {
    prompt:goal ? destinationPrompt(input.trim().replace(label,alias)) : planPrompt(input.replace(label,alias)),
    resolve(answer:string,current:App[]) {
      const matches=named(current);
      if (matches.length!==1 || matches[0].label!==label || matches[0].appId!==appId) return "NONE";
      const value=answer.trim();
      if (goal) return value===goal.verb+" "+alias ? goal.verb+" "+label : "NONE";
      if ((value!=="DOWN "+alias && value!=="UP "+alias) || !agrees(input,value)) return "NONE";
      return value.replace(alias,()=>label);
    },
  };
}
export function beginPlan(s: Session, input: string) {
  const text = input.trim();
  if (!s.saved && !s.turns.some((t) => t.by === "me")) s.title = Array.from(text).slice(0, 28).join("");
  s.turns.push({ by: "me", text });
  s.draft = "";
}

// Resolve only in the originating foreground session, against the observed tab.
// Never infer an approval from the answer, even if the model says it has one.
export function applyPlan(
  s: Session, active: Session, selected: string | undefined, input: string, result: string, apps: App[], screens: ReadonlySet<string> = new Set(),
  readable: ReadonlySet<string> = new Set(), sequences:ReadonlySet<string> = new Set(), inferenceId?:string, edges:ReadonlySet<string> = new Set()
): "apps" | "history" | "chat" | "pending" | "review" | "ignored" {
  input = toCommand(input);
  const say = (text: string, ref?: string) => s.turns.push(assistantTurn(s,text,ref));
  if (active !== s || selected !== s.selected) {
    say(msg("ask.changed"));
    return "ignored";
  }
  const value = result.trim();
  const goal=edgeIntent(input,apps);
  if (goal) {
    if (value!==goal.verb+" "+goal.app.label || !proposeSequence(s,goal.app,apps,
        {screen:screens,edge:edges,pages:readable},goal.edge==="start"?"up":"down",goal.edge,inferenceId)) {
      say(msg("ask.edgeUnclear"));
      return "ignored";
    }
    return "pending";
  }
  if (pageNoteIntent(input) || /^NOTE\b/.test(value)) {
    const parsed=/^NOTE ([1-9]|1[0-2]) ([^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,100})$/u.exec(value);
    const pages=pageNumbers(input);
    const candidates=appsFor(apps).filter(a=>a.label && input.includes(a.label));
    const app=candidates[0];
    if (!pageNoteIntent(input) || !parsed || pages.length!==1 || parsed[1]!==pages[0] ||
        refusesAction(input) ||
        candidates.length!==1 || app.label!==parsed[2]) {
      say(msg("ask.noteUnclear"));
      return "ignored";
    }
    if(!readable.has(app.appId)){
      say(msg("ask.notReadable",{app:app.label}));
      return "ignored";
    }
    proposePageNote(s,app,Number(parsed[1]));
    return "review";
  }

  if (value==="NONE" || /^(?:START|END)(?:\s|$)/.test(value) || (/^(?:NEXT|PREV|SAVE|HISTORY|APPS|BROWSE|CLOSE|DOWN|UP|OPEN)(?:\s|$)/.test(value) && !agrees(input,value))) {
    say(msg("ask.mismatch"));
    return "ignored";
  }
  if (/^(DOWN|UP)( |$)/.test(value)) {
    const down = value.startsWith("DOWN");
    const matches = appsFor(apps).filter(a => a.label && input.includes(a.label));
    const app = matches[0];
    if (matches.length !== 1 || !screens.has(app.appId) || /[\x00-\x1f\x7f]/.test(app.label)
        || value !== (down ? "DOWN " : "UP ") + app.label
        || !input.includes("スクロール") || !input.includes(down ? "下" : "上") || input.includes(down ? "上" : "下")) {
      say(msg("ask.scrollUnclear"));
      return "ignored";
    }
    const command=input.replace(app.label,"").normalize("NFKC").replace(/\s/g,"");
    if (/回|度|連続|繰り返|ずっと|何度|まで|複数|先頭|末尾|最後|最初|一番|いちばん/.test(command)) {
      const match=/^(?:の)?(?:画面|一覧)?(?:を)?(?:下|上)(?:に|へ)?(?:([1-5])回スクロール|スクロール(?:を)?([1-5])回)(?:して(?:ください)?|する)?[。!]?$/u.exec(command);
      const count=match ? Number(match[1]??match[2]) : undefined;
      if (count===1) {
        proposeScroll(s,app,down?"scroll_down":"scroll_up");
        return "pending";
      }
      if (!count || !proposeSequence(s,app,apps,{screen:screens,sequence:sequences,pages:readable},
          down?"down":"up",count,inferenceId)) {
        say(!count ? msg("ask.countUnclear",{example:example("command.scrollDownTimes",{app:app.label,count:3})}) :
            msg("ask.sequenceFailed"));
        return "ignored";
      }
      return "pending";
    }
    proposeScroll(s, app, down ? "scroll_down" : "scroll_up");
    return "pending";
  }
  if (value === "NEXT" || value === "PREV") {
    const ok = pageBy(s, value === "NEXT" ? 1 : -1);
    say(msg(ok ? "ask.pageMoved" : "ask.noPage"), ok ? s.selected : undefined);
    return ok ? "chat" : "ignored";
  }
  if (value === "BROWSE") {
    say(msg("ask.appsOpened"), browse(s, apps));
  } else if (value === "SAVE") {
    if (!s.assets.some(a => a.kind === "browser" && a.resourceId === selected)) {
      say(msg("ask.openPageFirst"));
      return "ignored";
    }
    say(msg("ask.pageSaved"), save(s, apps));
  } else if (value === "HISTORY" || value === "APPS" || value === "CLOSE") {
    s.selected = undefined;
    say(msg(value === "HISTORY" ? "ask.history" : value === "APPS" ? "ask.apps" : "ask.closed"));
    return value === "HISTORY" ? "history" : value === "APPS" ? "apps" : "chat";
  } else if (value.startsWith("OPEN ")) {
    const label = value.slice(5);
    const match = appsFor(apps).filter(a => a.label === label && !!label && input.includes(label));
    if (match.length !== 1 || /[\u0000-\u001f\u007f]/.test(label)) {
      say(msg("ask.appUnclear"));
      return "ignored";
    }
    if (proposeLaunch(s, match[0], apps)) return "pending";
    return "ignored";
  } else {
    say(value || msg("ask.noAnswer"));
    return "ignored";
  }
  return "chat";
}
