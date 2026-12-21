import {fixedPlans} from "./fixed-plans.ts";
import {routeRow,type Route} from "./inference.ts";
import {beginPlan,preparePlan,prepareReadPlan} from "./manimani.ts";
import {prepareSourceAction} from "./source-app.ts";
import {prepareWorkflow} from "./workflow.ts";
import {changeQuestion,toolIntent,plannerMandate,type App,type Asset,type Providers,type Session} from "./session.ts";
import {webIntent} from "./web.ts";
import type {AppSupport} from "./app-tools.ts";

const exact=new Set(fixedPlans);

// No dispatch, classification request, I/O or writes. Recompute on submit:
// a route prepared for a draft must never carry a callback into another turn.
export function requestRoute(s:Session,input:string,apps:App[],tools:AppSupport,turnAvailable:boolean,asset?:Asset){
  const flow=prepareWorkflow(s,input,apps,tools);
  const action=flow??prepareSourceAction(s,input,apps,tools);
  if(action) return {kind:"action",action,workflow:!!flow} as const;
  const read=turnAvailable && prepareReadPlan(s,input,apps,tools.pages);
  if(read) return {kind:"read",read} as const;
  if(toolIntent(s,input,apps)) return {kind:"tools"} as const;
  if(changeQuestion(input)) return {kind:"changes"} as const;
  const urlInput=/https?:\/\//i.test(input);
  const linkInput=!!asset?.web && /(?:リンク|link)\s*[0-9０-９]/i.test(input);
  const local=webIntent(input,urlInput?"WEB":"LINK "+input.normalize("NFKC").match(/(?:リンク|link)\s*(\d+)/i)?.[1],asset?.web?.links);
  if ((urlInput || linkInput) && !local) return {kind:"invalid"} as const;
  return {kind:"ordinary",local} as const;
}

// A rejected draft isn't a new turn. In particular, appending an error to
// the transcript would invalidate the last observed movement on correction.
// Called only after composerRequest validates the active session and draft.
export function submitRoute(s:Session,input:string,apps:App[],tools:AppSupport,turnAvailable:boolean,
                            canLaunch:boolean,asset?:Asset){
  const request=requestRoute(s,input,apps,tools,turnAvailable,asset);
  const correct=(text:string)=>({kind:"correction" as const,text});
  if(request.kind==="invalid")
    return correct("MCP Apps、RFC Editor、W3C の登録文書の URL か、表示中のリンク番号を指定してください。");
  if(request.kind!=="action") return request;
  const {action,workflow}=request;
  if("error" in action && action.error) return correct(action.error);
  if(workflow && !canLaunch) return correct("アプリの起動結果を確認できません。起動の依頼を外してください。");
  if(!turnAvailable || !("prompt" in action) || !action.prompt)
    return correct("営に接続してからもう一度お試しください。");
  beginPlan(s,input);
  return {kind:"action" as const,action};
}

// Advisory only. A missing standard file does not rule out another loaded
// model by the time the user sends. Never prepare or queue a turn here.
export function needsModelHelp(s:Session,draft:string,route:Route,apps:App[],tools:AppSupport,
                               canLaunch:boolean,question:boolean,asset?:Asset) {
  if(route.modelState!=="missing" || !draft.trim() || s.draft!==draft ||
     routeRow(s,route).modelState!=="missing") return false;
  if(question) return true;
  const request=requestRoute(s,draft.trim(),apps,tools,true,asset);
  if(request.kind==="action")
    return (!request.workflow || canLaunch) && "prompt" in request.action && !!request.action.prompt;
  return request.kind==="ordinary" || request.kind==="read";
}

// Return display text and a possible settings control only. No authorization,
// content, identifiers or prepared requests leave this function.
export function draftReview(s:Session,draft:string,apps:App[],tools:AppSupport,ports:Providers,canLaunch:boolean,asset?:Asset){
  const [role]=plannerMandate(s,ports);
  if(!role || s.draft!==draft) return;
  const active=role.fixedHandoffReview==="delegated";
  const control=active?"revoke" as const:undefined;
  if(!draft.trim()) return active ? {control,text:"定型依頼を委任中 · 生成とアプリ操作は別に確認"} : undefined;
  const route=requestRoute(s,draft,apps,tools,true,asset);
  if(route.kind==="tools" || route.kind==="changes") return {control,text:"Home で対応 · 営への送信なし"};
  const prompt=route.kind==="invalid" ? undefined :
    route.kind==="action" ? ("prompt" in route.action && (!route.workflow || canLaunch) ? route.action.prompt : undefined) :
    route.kind==="read" ? route.read.prompt : preparePlan(draft,apps,tools.screen).prompt;
  if(!prompt) return {control,text:"このままでは営に渡せません"};
  if(exact.has(prompt)){
    return active ? {control,text:"委任対象 · 生成とアプリ操作は別に確認"} :
      {control:"review" as const,text:"定型依頼 · Home と生成時に確認"};
  }
  return {control,text:active?"委任の対象外 · Home と生成時に確認":"Home と生成時に確認"};
}
