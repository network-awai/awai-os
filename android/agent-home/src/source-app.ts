import {msg} from "./messages.ts";
import {command,sourceAppName,toCommand} from "./commands.ts";
import {sourceApp,proposeLaunch,proposeTool,proposeSequence,proposeFollowUp,recentMotion,type Session,type App} from "./session.ts";
import type {AppSupport} from "./app-tools.ts";
import {planPrompt,destinationPrompt} from "./manimani.ts";
import {describeResult} from "./inference.ts";

const commands={
  OPEN:"を開いて",DOWN:"を下にスクロールして",UP:"を上にスクロールして",
  START:"を先頭までスクロールして",END:"を末尾までスクロールして",
} as const;
type Verb=keyof typeof commands;
export const sourceExample=()=>command("command.scrollDownTimes",{app:sourceAppName(),count:3});
export const sourceScrollExample=sourceExample();

// A previous receipt identifies the subject. The next destination or count
// must be present in this message, even when a draft helper supplied it.
function prepareMotionFollowUp(s:Session,input:string,apps:App[],support:AppSupport) {
  const text=toCommand(input).trim().normalize("NFKC");
  if(!/^(?:今度は|続けて|次は|このアプリ(?:の一覧)?を)/u.test(text) ||
     !/(?:先頭|末尾|スクロール|[上下](?:に|へ)[0-9]+回)/u.test(text)) return;
  const match=/^(?:今度は|続けて|次は|このアプリ(?:の一覧)?を)[ 、,]*(?:(先頭|末尾)まで|(下|上)(?:に|へ)([2-5])回)(?:スクロールして|移動して)?(?:ください)?[。!]?$/u.exec(text);
  if(!match) return {error:msg("source.thenInvalid",
    {first:command("command.thenStart"),second:command("command.thenDownTimes",{count:3})})};
  const prior=recentMotion(s,apps);
  if(!prior) return {error:msg("source.noPrior")};
  const edge=match[1]==="先頭"?"start":match[1]==="末尾"?"end":undefined;
  const direction=edge==="start" || match[2]==="上"?"up":"down";
  const goal=edge??Number(match[3]);
  const supported=(tools:AppSupport)=>tools.screen.has(prior.appId) &&
    (edge?tools.edge:tools.sequence)?.has(prior.appId);
  if(!supported(support)) return {error:msg("source.noMove")};
  const prompt=edge ? destinationPrompt("TargetAppを"+match[1]+"までスクロールして") :
    planPrompt("TargetAppを"+match[2]+"に"+match[3]+"回スクロールして");
  const expected=(edge??direction).toUpperCase()+" TargetApp";
  let used=false;
  return {prompt,finish(active:Session,unchanged:boolean,stepId:string,answer:string,current:App[],tools:AppSupport){
    if(used) return false;
    used=true;
    const plan=s.steps.at(-1),question=s.turns.at(-1);
    if(active!==s || !unchanged || !supported(tools) || question?.by!=="me" || question.text!==input.trim() ||
       plan?.stepId!==stepId || !plan.inference || answer.trim()!==expected ||
       !proposeFollowUp(s,prior,current,tools,direction,goal,stepId)){
      s.turns.push({by:"assistant",text:msg("source.thenRefused")});
      return false;
    }
    s.turns.push({by:"assistant",text:msg("source.thenOffer",{app:prior.label}),
      generatedBy:describeResult(plan.inference)});
    return true;
  }};
}

// A source-relative command must not fall through to label matching when
// the app is unknown. Do not pass the user's document or provider to Manimani.
export function prepareSourceAction(s:Session,input:string,apps:App[],support:AppSupport) {
  const follow=prepareMotionFollowUp(s,input,apps,support);
  if(follow) return follow;
  const text=toCommand(input).trim().normalize("NFKC");
  const prefix=/^(元のアプリ|この資料のアプリ|このページのアプリ|このメモの元のアプリ)/u.exec(text);
  if(!prefix) return;
  const suffix=text.slice(prefix[0].length).replace(/ +/g,"").replace(/(?:ください)?[。!]?$/u,"");
  const batch=/^を(下|上)(?:に|へ)([2-5])回スクロールして$/u.exec(suffix);
  const count=batch ? Number(batch[2]) : undefined;
  const verb:Verb|undefined=batch ? (batch[1]==="下"?"DOWN":"UP") :
    (Object.keys(commands) as Verb[]).find(key=>commands[key]===suffix) ??
    (suffix==="を起動して"?"OPEN":undefined);
  if(!verb) return {error:msg("source.invalid",
    {first:sourceExample(),second:command("command.scrollEnd",{app:sourceAppName()})})};
  const source=sourceApp(s,apps);
  if(!source || (prefix[0].includes("メモ") && source.item.kind!=="file") ||
     (prefix[0].includes("ページ") && source.item.kind!=="browser"))
    return {error:msg("source.noPage")};
  const {app,ref}=source;
  const edge=verb==="START"?"start":verb==="END"?"end":undefined;
  function supported(tools:AppSupport) {
    return tools.pages.has(app.appId) && (verb==="OPEN" || (tools.screen.has(app.appId) &&
      (!edge || tools.edge?.has(app.appId)) && (!count || tools.sequence?.has(app.appId))));
  }
  const idle=()=>!s.steps.some(r=>r.state==="pending" || r.state==="executing");
  if(!idle()) return {error:msg("source.busy")};
  if(!supported(support)) return {error:msg("source.noSupport")};
  // Keep the requested count in the masked prompt. Reusing the single-move
  // template here would misclassify this as an already delegated handoff.
  const prompt=(edge?destinationPrompt:planPrompt)("TargetApp"+(batch?suffix:commands[verb]));
  const index=s.steps.length;
  let used=false;
  return {prompt,finish(active:Session,unchanged:boolean,stepId:string,answer:string,current:App[],tools:AppSupport){
    if(used) return false;
    used=true;
    const now=sourceApp(s,current), plan=s.steps[index];
    const refuse=(text:string)=>{s.turns.push({by:"assistant",text});return false;};
    if(active!==s || !unchanged || !idle() || !supported(tools) || !now ||
       now.tab!==source.tab || now.item!==source.item || now.ref.page!==ref.page ||
       now.ref.readStepId!==ref.readStepId || now.app.appId!==app.appId || now.app.label!==app.label)
      return refuse(msg("source.changed"));
    if(!plan || plan!==s.steps.at(-1) || plan.sessionId!==s.sessionId || plan.stepId!==stepId ||
       plan.operation!=="plan" || plan.state!=="done" || plan.inference?.outcome!=="generated" ||
       plan.inference.tokens<1 || answer.trim()!==verb+" TargetApp")
      return refuse(msg("source.mismatch"));
    if(verb==="OPEN") {
      const request=proposeLaunch(s,app,current);
      if(!request) return false;
      s.selected=ref.resourceId;
    } else {
      const goal=edge??count;
      const ok=goal ? proposeSequence(s,app,current,tools,verb==="UP" || verb==="START"?"up":"down",goal,stepId)
        : proposeTool(s,s,current,tools,app,verb==="DOWN"?"scroll_down":"scroll_up",stepId);
      if(!ok) return refuse(msg("source.unavailable"));
      s.turns.push({by:"assistant",text:msg("source.offer",{app:app.label})});
    }
    const request=s.steps.at(-1)!;
    request.sourceRef=ref;
    request.toolLabel=app.label;
    request.inferenceStepId=plan.stepId;
    s.turns.at(-1)!.generatedBy=describeResult(plan.inference);
    return true;
  }};
}
