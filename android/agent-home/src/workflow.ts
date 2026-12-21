import {
  appTarget,selectedApp,recentMotion,appsFor,currentSource,launcherRpc,proposeLaunch,proposePageNote,proposeScroll,proposeWorkflowSequence,
  sourceApp,toolName,verifiedForeground,workflowStatus,type App,type Session,type Workflow
} from "./session.ts";
import {describeResult} from "./inference.ts";
import type {AppSupport} from "./app-tools.ts";

export function workflowPrompt(masked:string) {
  return [
    "依頼された手順を順に1行で答えてください。メモは NOTE とページ番号、起動は OPEN、下へは DOWN、上へは UP。実行しません。該当しなければ NONE。",
    "依頼：TargetApp の5ページ目をメモにして、アプリを開いて上にスクロールして","回答：NOTE 5 OPEN UP",
    "依頼：TargetApp を開いて下にスクロールして","回答：OPEN DOWN",
    "依頼：TargetApp を開いて上にスクロールして","回答：OPEN UP",
    "依頼：TargetApp の3ページ目をメモにして、アプリを開いて下にスクロールして","回答：NOTE 3 OPEN DOWN",
    "依頼："+masked,"回答："
  ].join("\n");
}

export function sequenceWorkflowPrompt(masked:string){
  return [
    "依頼された手順を順に1行で答えてください。メモは NOTE とページ番号、起動は OPEN、上下は UP または DOWN と指定回数、先頭は START、末尾は END。実行しません。不明なら NONE。",
    "依頼：TargetApp を開いて下に3回スクロールして","回答：OPEN DOWN 3",
    "依頼：TargetApp を開いて上に2回スクロールして","回答：OPEN UP 2",
    "依頼：TargetApp を開いて末尾までスクロールして","回答：OPEN END",
    "依頼：TargetApp の3ページ目をメモにして、アプリを開いて先頭までスクロールして","回答：NOTE 3 OPEN START",
    "依頼："+masked,"回答："
  ].join("\n");
}

function eligible(app:App,apps:App[],tools:AppSupport,needsRead:boolean,goal?:Workflow["goal"]){
  const matches=appsFor(apps).filter(a=>a.appId===app.appId || a.label===app.label);
  return matches.length===1 && matches[0].appId===app.appId && matches[0].label===app.label &&
    (goal===undefined || (typeof goal==="number"?tools.sequence:tools.edge)?.has(app.appId)===true) &&
    tools.screen.has(app.appId) && tools.screenLaunch?.has(app.appId)===true && (!needsRead || tools.pages.has(app.appId));
}
function idle(s:Session){
  return !s.steps.some(r=>["pending","executing","launching","awaiting"].includes(r.state));
}
function offerLaunch(s:Session,flow:Workflow,apps:App[],source?:ReturnType<typeof sourceApp>) {
  const row=proposeLaunch(s,flow,apps);
  if(!row) return false;
  // In a new conversation the named app is the first resource. Retain its
  // tab for the next turn without displacing an existing page or memo.
  if(flow.goal!==undefined && flow.selected===undefined) flow.selected=s.selected;
  s.selected=flow.selected;
  flow.launchId=row.stepId;
  row.workflow=flow;
  row.sourceRef=source?.ref;
  row.toolLabel=flow.label;
  row.inferenceStepId=flow.planId;
  return true;
}

// The user fixes one provider, an optional exact page and the movement goal.
// The model receives only the masked command and no provider data.
export function prepareWorkflow(s:Session,input:string,apps:App[],tools:AppSupport) {
  const text=input.trim();
  if(!/(開いて|起動して)/.test(text) || !text.includes("スクロール")) return;
  const invalid={error:"アプリを一つ指定し、上下の方向と回数（2〜5回）、または先頭・末尾を指定できます。例「元のアプリを開いて下にスクロールして」"};
  if(text.length>300 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return invalid;
  const match=/^(.+?)(?:\s*の(?:第)?([0-9０-９]{1,2})ページ(?:目)?をメモにして[、,，]?\s*(?:元の|その)?アプリ)?\s*を(?:開いて|起動して)[、,，]?\s*(?:画面を|一覧を)?(?:(下|上)(?:に|へ)(?:([2-5２-５])回)?|(先頭|末尾|最後)まで)スクロールして(?:ください)?[。！!]?$/u.exec(text);
  if(!match) return invalid;
  const label=match[1].trim(),page=match[2] ? Number(match[2].normalize("NFKC")) : undefined;
  if(page!==undefined && (page<1 || page>12 || /^0/.test(match[2].normalize("NFKC")))) return invalid;
  const relative=label==="元のアプリ";
  const source=relative ? sourceApp(s,apps) : undefined;
  const named=appsFor(apps).filter(a=>a.label===label);
  const contextual=label==="このアプリ";
  const tab=contextual ? appTarget(s) : undefined;
  const provider=contextual ? selectedApp(s,apps) : relative ? source?.app : named.length===1 ? named[0] : undefined;
  if(contextual && (!tab || !provider || named.length))
    return {error:"対象を特定できません。操作するアプリのタブを選び直してください。"};
  if(provider && tools.screen.has(provider.appId) && !tools.screenLaunch?.has(provider.appId))
    return {error:"このアプリは起動後の表示を確認できません。Home とアプリを並べてから、スクロールだけを依頼してください。"};
  if(!provider || (relative && (page || named.length)) || !eligible(provider,apps,tools,!!page || relative))
    return {error:"対象のアプリと、資料の読み取り・画面操作への対応を確認してください。"};
  if(!idle(s)) return {error:"進行中の操作を完了するか、取り消してから依頼してください。"};
  const app={appId:provider.appId,label:provider.label};
  const edge=match[5] ? (match[5]==="先頭"?"start":"end") : undefined;
  const count=match[4] ? Number(match[4].normalize("NFKC")) : undefined;
  const goal=count??edge;
  if(goal!==undefined && !eligible(app,apps,tools,!!page || relative,goal))
    return {error:"このアプリでは指定した連続スクロールに対応していないため、起動も行いません。"};
  const direction=match[3]==="下" || edge==="end"?"down":"up";
  const action=edge ? edge.toUpperCase() : direction.toUpperCase()+(count?" "+count:"");
  const expected=(page ? "NOTE "+page+" " : "")+"OPEN "+action;
  const destination=edge ? (edge==="start"?"先頭":"末尾")+"まで" : match[3]+"に"+(count?count+"回":"");
  const masked="TargetApp "+(page ? "の"+page+"ページ目をメモにして、アプリ" : "")+"を開いて"+destination+"スクロールして";
  const index=s.steps.length,selected=s.selected;
  let consumed=false;
  return {prompt:goal===undefined?workflowPrompt(masked):sequenceWorkflowPrompt(masked),finish(active:Session,unchanged:boolean,stepId:string,answer:string,current:App[],available:AppSupport){
    if(consumed) return false;
    consumed=true;
    const plan=s.steps[index],live=relative ? sourceApp(s,current) : undefined;
    const now=tab && appTarget(s);
    if(active!==s || !unchanged || s.selected!==selected || !idle(s) ||
       (tab && (!now || now.resourceId!==tab.resourceId || now.launchStepId!==tab.launchStepId ||
          now.appId!==app.appId || appsFor(current).some(a=>a.label===label))) ||
       !eligible(app,current,available,!!page || relative,goal) ||
       (source && (!live || source.tab!==live.tab || source.item!==live.item || source.ref.page!==live.ref.page)) ||
       !plan || plan!==s.steps.at(-1) || plan.stepId!==stepId || plan.sessionId!==s.sessionId ||
       plan.operation!=="plan" || plan.state!=="done" || plan.inference?.outcome!=="generated" ||
       plan.inference.tokens<1 || answer.trim()!==expected) {
      s.turns.push({by:"assistant",text:"対象または手順が依頼と一致しないため、操作は始めていません。"});
      return false;
    }
    const flow:Workflow={...app,planId:stepId,page,direction,selected,goal};
    if(tab) flow.appTab={resourceId:tab.resourceId,launchStepId:tab.launchStepId};
    if(page){
      const note=proposePageNote(s,app,page)!;
      flow.noteId=note.stepId;
      note.workflow=flow;
      note.inferenceStepId=stepId;
    } else if(!offerLaunch(s,flow,current,source)) return false;
    s.turns.at(-1)!.generatedBy=describeResult(plan.inference);
    return true;
  }};
}

// A draft example is available only if the same request would be plannable.
export function appMovementExample(s:Session,apps:App[],tools:AppSupport) {
  const target=appTarget(s);
  if(!target) return;
  const prior=recentMotion(s,apps);
  if(prior && tools.screen.has(target.appId) && tools.edge?.has(target.appId)){
    const movement=prior.move.sequence?.direction==="down"?"先頭まで":"末尾まで";
    return {input:"今度は"+movement,movement,priorStepId:prior.stepId};
  }
  const movement=tools.edge?.has(target.appId) ? "末尾まで" :
    tools.sequence?.has(target.appId) ? "下に3回" : "下に";
  const input="このアプリを開いて"+movement+"スクロールして";
  const route=prepareWorkflow(s,input,apps,tools);
  if(route && "prompt" in route) return {input,movement};
}

// Only a verified completion callback can prepare the next review. This
// function never invokes a device adapter and never consumes a user decision.
export function continueWorkflow(s:Session,active:Session,id:string,apps:App[],tools:AppSupport){
  const row=s.steps.find(r=>r.sessionId===s.sessionId && r.stepId===id);
  const flow=row?.workflow;
  if(!row || !flow || flow.stopped || flow.scrollId || id!==(flow.launchId??flow.noteId)) return false;
  const stop=()=>{
    flow.stopped=true;
    s.turns.push({by:"assistant",text:"次の操作に必要な結果か対象を確認できなかったため、ここで止めました。"});
    return false;
  };
  if(s!==active || !idle(s) || !eligible(flow,apps,tools,!!(flow.page || row.sourceRef),flow.goal)) return stop();
  if(row.operation==="page-note"){
    const source=sourceApp(s,apps);
    const after=s.steps.slice(s.steps.indexOf(row)+1);
    if(row.state!=="done" || !source || source.app.appId!==flow.appId || source.ref.page!==flow.page ||
       source.ref.resourceId!==row.note?.file || source.ref.browserId!==row.note?.browser ||
       after.length!==3 || after[0].stepId!==source.ref.readStepId || after[1].operation!=="browse" ||
       after[2].operation!=="write" || after.some(r=>r.state!=="done")) return stop();
    flow.selected=s.selected;
    return offerLaunch(s,flow,apps,source) || stop();
  }
  if(!verifiedForeground(row)) return stop();
  if(!currentSource(s,row,apps)) {flow.stopped=true;return false;}
  if(flow.goal!==undefined) return proposeWorkflowSequence(s,row,apps,tools) || stop();
  const tool=flow.direction==="down"?"scroll_down":"scroll_up";
  const packet=launcherRpc(s,apps,{jsonrpc:"2.0",id:s.steps.length,method:"tools/call",
    params:{name:toolName(flow,tool),arguments:{}}},tools);
  if(!("result" in packet) || packet.result.structuredContent?.appId!==flow.appId ||
     packet.result.structuredContent.operation!==tool) return stop();
  proposeScroll(s,flow,tool);
  const next=s.steps.at(-1)!;
  flow.scrollId=next.stepId;
  next.workflow=flow;
  next.sourceRef=row.sourceRef;
  next.toolLabel=flow.label;
  next.inferenceStepId=flow.planId;
  s.turns.push({by:"assistant",text:flow.label+" を"+(flow.direction==="down"?"下":"上")+"にスクロールできます。"});
  return true;
}

export function interruptWorkflows(s:Session){
  for(const r of s.steps){
    const flow=r.workflow;
    if(!flow || flow.stopped || !["review","running"].includes(workflowStatus(s,flow).state)) continue;
    flow.stopped=true;
    s.turns.push({by:"assistant",text:"会話かタブが変わったため、後続の操作を取りやめました。"});
    for(const step of s.steps) if(step.workflow===flow && step.state==="pending") step.state="expired";
  }
}
