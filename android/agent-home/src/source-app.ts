import {sourceApp,proposeLaunch,proposeTool,proposeSequence,type Session,type App} from "./session.ts";
import type {AppSupport} from "./app-tools.ts";
import {planPrompt,destinationPrompt} from "./manimani.ts";
import {describeResult} from "./inference.ts";

const commands={
  OPEN:"を開いて",DOWN:"を下にスクロールして",UP:"を上にスクロールして",
  START:"を先頭までスクロールして",END:"を末尾までスクロールして",
} as const;
type Verb=keyof typeof commands;
export const sourceScrollExample="元のアプリを下に3回スクロールして";

// A source-relative command must not fall through to label matching when
// the app is unknown. Do not pass the user's document or provider to Manimani.
export function prepareSourceAction(s:Session,input:string,apps:App[],support:AppSupport) {
  const text=input.trim().normalize("NFKC");
  const prefix=/^(元のアプリ|この資料のアプリ|このページのアプリ|このメモの元のアプリ)/u.exec(text);
  if(!prefix) return;
  const suffix=text.slice(prefix[0].length).replace(/ +/g,"").replace(/(?:ください)?[。!]?$/u,"");
  const batch=/^を(下|上)(?:に|へ)([2-5])回スクロールして$/u.exec(suffix);
  const count=batch ? Number(batch[2]) : undefined;
  const verb:Verb|undefined=batch ? (batch[1]==="下"?"DOWN":"UP") :
    (Object.keys(commands) as Verb[]).find(key=>commands[key]===suffix) ??
    (suffix==="を起動して"?"OPEN":undefined);
  if(!verb) return {error:"操作を一つ指定してください。連続移動は2〜5回です。例「"+sourceScrollExample+"」「元のアプリを末尾までスクロールして」"};
  const source=sourceApp(s,apps);
  if(!source || (prefix[0].includes("メモ") && source.item.kind!=="file") ||
     (prefix[0].includes("ページ") && source.item.kind!=="browser"))
    return {error:"この会話でアプリから読み込んだページか、そのメモを選んでください。保存した会話では資料を読み直してください。"};
  const {app,ref}=source;
  const edge=verb==="START"?"start":verb==="END"?"end":undefined;
  function supported(tools:AppSupport) {
    return tools.pages.has(app.appId) && (verb==="OPEN" || (tools.screen.has(app.appId) &&
      (!edge || tools.edge?.has(app.appId)) && (!count || tools.sequence?.has(app.appId))));
  }
  const idle=()=>!s.steps.some(r=>r.state==="pending" || r.state==="executing");
  if(!idle()) return {error:"先に進行中の操作を完了するか、取り消してください。"};
  if(!supported(support)) return {error:"元のアプリでこの操作を利用できるか確認できませんでした。"};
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
      return refuse("資料か元のアプリが変わったため、操作を見送りました。");
    if(!plan || plan!==s.steps.at(-1) || plan.sessionId!==s.sessionId || plan.stepId!==stepId ||
       plan.operation!=="plan" || plan.state!=="done" || plan.inference?.outcome!=="generated" ||
       plan.inference.tokens<1 || answer.trim()!==verb+" TargetApp")
      return refuse("依頼と操作案が一致しないため、元のアプリは操作していません。");
    if(verb==="OPEN") {
      const request=proposeLaunch(s,app,current);
      if(!request) return false;
      s.selected=ref.resourceId;
    } else {
      const goal=edge??count;
      const ok=goal ? proposeSequence(s,app,current,tools,verb==="UP" || verb==="START"?"up":"down",goal,stepId)
        : proposeTool(s,s,current,tools,app,verb==="DOWN"?"scroll_down":"scroll_up",stepId);
      if(!ok) return refuse("元のアプリでこの操作は利用できません。");
      s.turns.push({by:"assistant",text:"元のアプリは「"+app.label+"」です。スクロールの対象を確認してください。"});
    }
    const request=s.steps.at(-1)!;
    request.sourceRef=ref;
    request.toolLabel=app.label;
    request.inferenceStepId=plan.stepId;
    s.turns.at(-1)!.generatedBy=describeResult(plan.inference);
    return true;
  }};
}
