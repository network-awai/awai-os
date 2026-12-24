import {msg,names,untitled} from "./messages.ts";
import {toCommand} from "./commands.ts";
import {isCurrentLink,recordVisit,revisit,webNeighbors} from "./web-history.ts";
import {resourceTitle, memoSource, checkedRead, revision, memoText, type Origin} from "./revisions.ts";
import {findReview, type Review} from "./agenda.ts";
import {observedReviews,observeChoice,observeTurn} from "./reviews.ts";
import {forkRow} from "./fork.ts";
import {transcriptPage} from "./transcript.ts";
import {replyPosition} from "./reply-position.ts";
import {questionEdit} from "./question-edit.ts";
import {pausedQuestion} from "./topic.ts";
import {changeSource, baseline, changes, describeEvent, type Baseline, type EventRow} from "./changes.ts";
import {routeRow,canRequest,readInference,resultRow,describeResult,type InferenceResult,type Route} from "./inference.ts";
// The local assistant has no network, shell or arbitrary-intent capability. Its observations
// are bounded to the launcher snapshot. An Itonami provider owns any free-form inference.
export type App = { appId: string; label: string; paused?: string; icon?: string };
export type Asset = {
  resourceId: string;
  sessionId: string;
  kind: "file" | "browser" | "app";
  title: string;
  source: string;
  body: string;
  origin?: Origin;
  web?: {links:import("./web.ts").WebLink[]; truncated:boolean};
  document?: { pages: {title: string; body: string}[]; index: number };
};
type ScreenEffect = {stepId:string; sessionId:string; target:string; tool:string; before:string; after:string; height:string};
type Sequence = {
  stopReason?:"control-unavailable";
  priorStepId?:string;
  direction:"up"|"down"; requested?:number; edge?:"start"|"end"; confirmed:number; startPx?:number; lastPx?:number; height?:number;
};
type SourceRef={resourceId:string;browserId:string;readStepId:string;page:number};
export type Workflow = {
  planId:string; appId:string; label:string; direction:"up"|"down"; page?:number;
  appTab?:{resourceId:string;launchStepId:string};
  goal?:number|"start"|"end";
  selected?:string; noteId?:string; launchId?:string; scrollId?:string; stopped?:boolean;
};
type MovementSupport={
  supportsSequence?(id:string):boolean;supportsEdge?(id:string):boolean;
};
function supportsMovement(flow:Workflow,port?:MovementSupport){
  if(flow.goal===undefined) return true;
  try{
    return (typeof flow.goal==="number" ? port?.supportsSequence?.(flow.appId) : port?.supportsEdge?.(flow.appId))===true;
  }catch{return false;}
}
type Request = {
  workflow?:Workflow;
  sourceRef?:SourceRef;
  sequence?:Sequence;
  handoff?:"delegated"|"reviewed";
  retainedTopic?:string;
  toolLabel?:string;
  inferenceStepId?:string;
  readStepId?:string;
  resultBrowserId?:string;
  note?: {page:number; label:string; selected?:string; browser?:string; file?:string};
  inference?: InferenceResult;
  expiresAt?: number;
  stepId: string;
  sessionId: string;
  operation: string;
  target: string;
  state: string;
};
export type Turn = {
  by: "me" | "assistant"; text: string; ref?: string; page?: number; priorMemo?:string;
  // Exact local excerpts for the answer inspector. Never projected, replayed or saved.
  generatedBy?: string;
  quotes?: import("./context.ts").SubmittedQuote[];
};
export type Session = {
  sessionId: string;
  title: string;
  botId: string;
  turns: Turn[];
  assets: Asset[];
  steps: Request[];
  effects: ScreenEffect[];
  citations: import("./context.ts").ContextUse[];
  draft: string;
  selected?: string;
  watching: boolean;
  baseline?: Baseline;
  review?: Review;
  changes: {resourceId:string;agendaCount:number;appCount:number}[];
  saved?: import('./snapshot.ts').SavedRef;
};
// A conversation without a name keeps one stored title in every language. Home translates it for display only,
// and only while it is this unnamed one: a saved or restored title is the person's own text.
const unnamed=new WeakSet<Session>();
export const sessionTitle=(s:Session)=>
  unnamed.has(s) && !s.saved && s.title===untitled && s.turns.find(t=>t.by==="me")?.text!==untitled ? msg("nav.new") : s.title;
export const keepTitle=(s:Session)=>{unnamed.delete(s);};
export function create(id:string,botId="manimani"):Session {
  const s=blank(id,botId);
  unnamed.add(s);
  return s;
}
const blank = (id: string, botId: string): Session => ({
  sessionId: id,
  title: untitled,
  botId,
  turns: [],
  assets: [],
  steps: [],
  effects: [],
  citations: [],
  draft: "",
  watching: true,
  changes: [],
});
export {appsFor,toolName,launcherRpc} from "./app-tools.ts";
import {appsFor,toolName,launcherRpc,launcherUri,appToolLabels,type ProviderTool,type AppSupport} from "./app-tools.ts";

// A restored log or a package name alone is not proof of a live receipt.
const storeOffers = new WeakMap<Request,string>();
const storeBatches = new WeakSet<Request>();
const storeReviews = new WeakSet<Request>();
const screenReceipts = new WeakSet<Request>();
const foregroundReceipts = new WeakSet<Request>();
const completedSequences = new WeakSet<Request>();
// Only an observed movement from the currently selected app can be the
// subject of a follow-up. This proof never travels in a snapshot or a prompt.
type MotionReceipt={
  owner:Session; move:Request; launch:Request; answer:Turn; resourceId:string;
  stepId:string; launchStepId:string; appId:string; label:string; lastPx:number;
};
const motionReceipts=new WeakMap<Request,MotionReceipt>();
const priorMotions=new WeakMap<Request,MotionReceipt>();
export function motionOrigin(s:Session,r:Request) {
  const prior=priorMotions.get(r);
  if(prior?.owner!==s) return;
  return {priorStepId:prior.stepId,priorOffset:prior.lastPx,appTabId:prior.resourceId,launchStepId:prior.launchStepId};
}
type Movement={ordinal:number;beforePx:number;afterPx:number;heightPx:number};
const movements=new WeakMap<Request,{owner:Session;rows:Movement[]}>();
export function verifiedForeground(r:Request) {
  return r.operation==="launch" && r.state==="foreground" && foregroundReceipts.has(r);
}
export function workflowStatus(s:Session,flow:Workflow) {
  const row=(id?:string)=>id ? s.steps.find(r=>r.stepId===id && r.sessionId===s.sessionId &&
    r.workflow===flow && r.target===flow.appId) : undefined;
  const note=row(flow.noteId),launch=row(flow.launchId),scroll=row(flow.scrollId);
  const written=!!(note?.state==="done" && note.note?.page===flow.page && note.note?.file);
  const shown=!!launch && verifiedForeground(launch);
  const moved=!!scroll && scroll.state==="done" && (flow.goal!==undefined ?
    shown && completedSequences.has(scroll) && matchesGoal(flow,scroll) :
    s.effects.some(e=>e.stepId===scroll.stepId && e.sessionId===s.sessionId &&
      e.target===flow.appId && e.tool==="scroll_"+flow.direction));
  const completed=Number(written)+Number(shown)+Number(moved);
  const total=flow.page ? 3 : 2;
  const last=scroll??launch??note;
  const state=flow.stopped ? "stopped" : completed===total ? "done" :
    last?.state==="pending" ? "review" : ["launching","awaiting","executing"].includes(last?.state??"") ? "running" : "stopped";
  const movement:{requestedMoves?:number;destination?:"start"|"end"}=
    typeof flow.goal==="number"?{requestedMoves:flow.goal}:flow.goal?{destination:flow.goal}:{};
  return {planId:flow.planId,sessionId:s.sessionId,appId:flow.appId,direction:flow.direction,
    ...(flow.appTab ? {appTabId:flow.appTab.resourceId,priorLaunchStepId:flow.appTab.launchStepId}:{}),
    ...movement,
    ...(flow.page ? {page:flow.page,noteStepId:flow.noteId}:{}),
    ...(flow.launchId ? {launchStepId:flow.launchId}:{}),...(flow.scrollId ? {scrollStepId:flow.scrollId,scrollReview:scroll && storeReviews.has(scroll)?"store":"home"}:{}),
    state,completed,total};
}
const reportsVisibility=(pkg:string)=>pkg==="network.awai.store" || pkg==="network.itonami.yotei";
// The draft never enters the SDK. Both the composer and the SDK read the
// same volatile rule. Only the native bridge can approve a particular handoff.
export function plannerMandate(s:Session|undefined,{planner,route}:Providers) {
  if(!s || !planner || planner.sessionId!==s.sessionId || !route || !canRequest(route)) return [];
  return [{
    sessionId:s.sessionId,role:"home.local-planner.v1",actor:"network.itonami.app",
    state:planner.mode,delegatedHandoffs:planner.sent,resource:"fixed-offline-templates",
    setupApproved:planner.setup?.approved,setupDeclined:planner.setup?.declined,
    fixedHandoffReview:planner.mode==="active"?"delegated":"each-operation",
    otherHandoffReview:"each-operation",lifetime:"foreground-conversation",
    generationReview:"each-operation",toolAuthority:false,
  }];
}
export function project(sessions: Session[], ports: Providers = {}) {
  const active=sessions[0];
  return {
    HomeRecentMessage:active && active.sessionId && !sessions.slice(1).some(s=>s.sessionId===active.sessionId)
      ? active.turns.slice(transcriptPage(active).start).reverse().map((turn,offset)=>{
        const ordinal=active.turns.length-offset,link=turnResource(active,ordinal-1);
        return {messageId:active.sessionId+"-message-"+ordinal,sessionId:active.sessionId,
          ordinal,speaker:turn.by,resourceId:link?.resourceId,page:link?.page};
      }) : [],
    HomeSessionFork:sessions.flatMap(s=>forkRow(sessions,s)??[]),
    HomeSessionCapability: sessions.flatMap((s) => capabilities(s, ports)),
    HomeSavedSearchHit:(ports.savedHits??[]).map(({hitId,savedId,revision,kind,ordinal})=>({hitId,savedId,revision,kind,ordinal})),
    HomeSearchHit:(ports.hits??[]).map(({hitId,sessionId,kind,ordinal})=>({hitId,sessionId,kind,ordinal})),
    HomeSession: sessions.map((s) => ({
      sessionId: s.sessionId,
      botId: s.botId,
      title: sessionTitle(s),
      messageCount:s.turns.length,
      ...(pausedQuestion(s) ? {pausedQuestion:pausedQuestion(s)?.kind} : {}),
      ...replyPosition(s),
      lifetime: "webview",
      ...(s.saved ? {savedId:s.saved.savedId} : {}),
      state: s.steps.some((r) => r.state === "pending") ? "needs-you" :
        s.steps.some((r) => r.state === "executing") ? "executing" : "waiting",
    })),
    HomeSessionResource: sessions.flatMap((s) => s.assets.map(({ body, document, web, origin, ...ref }) => ref)),
    HomeBrowserTarget:sessions.flatMap(s=>{
      const target=browserTarget(s);
      return target ? [target] : [];
    }),
    HomeAppTarget:sessions.flatMap(s=>appTarget(s)??[]),
    HomeMemoOrigin: sessions.flatMap(s=>s.assets.flatMap(a=>a.origin && memoSource(s,a)
      ? [{sessionId:s.sessionId,fileId:a.resourceId,...a.origin}] : [])),
    HomeSourceRevision: sessions.flatMap(s=>s.turns.flatMap(t=>{
      const d=revision(s,t);
      return d?[{sessionId:s.sessionId,fileId:d.fileId,browserId:d.browserId,page:d.page,
        titleChanged:String(d.titleChanged),bodyChanged:String(d.bodyChanged),partial:String(d.partial)}]:[];
    })),
    HomeAgendaReview: sessions.flatMap(s=>{
      if (!s.review) return [];
      const {sourceId,count,status,stepId,draftId}=s.review;
      return [{sourceId,count,status,stepId,draftId,sessionId:s.sessionId}];
    }),
    HomeForegroundChange: sessions.flatMap(s=>s.changes.map(row=>({...row,sessionId:s.sessionId}))),
    HomePageReference:sessions.flatMap(s=>s.turns.flatMap((t,i)=>{
      const link=turnResource(s,i);
      return link?.page ? [{referenceId:s.sessionId+"-p"+i,sessionId:s.sessionId,
        resourceId:link.resourceId,page:link.page}] : [];
    })),
    HomeInferenceRoute: sessions.map(s=>routeRow(s,ports.route)),
    HomePlannerMandate: plannerMandate(sessions[0],ports),
    HomeReviewSummary: sessions.map(observedReviews),
    HomeContextUse: sessions.flatMap(s => s.citations.map(use => ({...use,useId:use.stepId+"-"+use.slot}))),
    HomeLaunchObservation: sessions.flatMap(s=>s.steps.filter(r=>r.operation==="launch" &&
      !["pending","read-requested"].includes(r.state)).map(r=>({
      stepId:r.stepId,sessionId:r.sessionId,packageId:r.target,state:r.state,
      foregroundEvidence:r.state!=="foreground" ? "none" : reportsVisibility(r.target)
        ? "signed-target" : screenReceipts.has(r) ? "signed-screen" : "none",
    }))),
    HomeScreenSequence:sessions.flatMap(s=>s.steps.flatMap(r=>r.sequence?[{
      sessionId:s.sessionId,stepId:r.stepId,target:r.target,state:r.state,inferenceStepId:r.inferenceStepId!,
      ...motionOrigin(s,r),
      direction:r.sequence.direction,destination:r.sequence.edge??"count",edgeVerified:!!r.sequence.edge && r.state==="done" &&
        completedSequences.has(r) && movements.get(r)?.owner===s,
      requested:r.sequence.requested,confirmed:r.sequence.confirmed,
      ...(r.sequence.stopReason?{stopReason:r.sequence.stopReason}:{}),
      startPx:r.sequence.startPx,lastPx:r.sequence.lastPx
    }]:[])),
    HomeScreenMovement:sessions.flatMap(s=>s.steps.flatMap(r=>{
      const proof=movements.get(r);
      return proof?.owner===s && r.sessionId===s.sessionId ? proof.rows.map(m=>({
        movementId:r.stepId+"-m"+m.ordinal,sessionId:s.sessionId,stepId:r.stepId,...m
      })):[];
    })),
    HomeScreenEffect: sessions.flatMap(s => s.effects.map(effect => ({...effect}))),
    HomeQuestionEdit: sessions.flatMap(s=>questionEdit(s)??[]),
    HomeInferenceResult: sessions.flatMap(s=>s.steps.flatMap(r=>r.inference ?
      [{stepId:r.stepId,sessionId:s.sessionId,...resultRow(r.inference)}] : [])),
    HomePageNote:sessions.flatMap(s=>s.steps.flatMap(r=>r.note?[{
      stepId:r.stepId,sessionId:s.sessionId,packageId:r.target,page:r.note.page,state:r.state,
      ...(r.note.browser?{browserId:r.note.browser,fileId:r.note.file}:{})
    }]:[])),
    HomeActionPlan:sessions.flatMap(s=>s.steps.flatMap(r=>r.workflow &&
      r.stepId===(r.workflow.noteId??r.workflow.launchId) ? [workflowStatus(s,r.workflow)] : [])),
    HomeSourceAction:sessions.flatMap(s=>s.steps.flatMap(r=>r.sourceRef && r.inferenceStepId ? [{
      sessionId:s.sessionId,stepId:r.stepId,inferenceStepId:r.inferenceStepId,appId:r.target,
      operation:r.operation,state:r.state,...r.sourceRef
    }]:[])),
    HomeToolProposal:sessions.flatMap(s=>s.steps.flatMap(r=>r.toolLabel===undefined ? [] : [{
      stepId:r.stepId,sessionId:s.sessionId,appId:r.target,state:r.state,
      ...(r.inferenceStepId?{inferenceStepId:r.inferenceStepId}:{}),
      ...(r.readStepId?{readStepId:r.readStepId}:{}),
      ...(r.resultBrowserId?{browserId:r.resultBrowserId}:{}),
      toolId:(r.operation==="page-request"?"read_pages":r.operation==="launch"?"open":r.operation)+"."+r.target
    }])),
    HomeSessionStep: sessions.flatMap((s) => s.steps.map(({sequence,inference,note,sourceRef,workflow,toolLabel,inferenceStepId,readStepId,resultBrowserId,...r}) => r)),
  };
}
function step(s: Session, operation: string, target: string, state = "done") {
  const r: Request = {
    stepId: s.sessionId + "-s" + s.steps.length,
    sessionId: s.sessionId,
    operation,
    target,
    state,
  };
  s.steps.push(r);
  return r;
}
function add(s: Session, kind: Asset["kind"], title: string, source: string, body: string) {
  const resourceId = s.sessionId + "-r" + s.assets.length;
  s.assets.push({ sessionId: s.sessionId, resourceId, kind, title, source, body });
  s.selected = resourceId;
  return resourceId;
}
export function observe(s: Session, apps: App[], agenda: EventRow[], pending?: import("./changes.ts").PendingApps) {
  if (!s.watching) return;
  const now = baseline(appsFor(apps), agenda);
  if (!now) return;
  const before = s.baseline;
  s.baseline = now;
  if (!before) {
    step(s, "observe", "home");
    const text = agenda.length ? msg("guide.nextEvent",{event:describeEvent(agenda[0])})
      : msg("guide.appCount",{count:now.apps.size});
    const last = s.turns.at(-1);
    if (last?.by !== "assistant" || last.text !== text) s.turns.push({by:"assistant",text});
    return;
  }
  const difference = changes(before, now, pending);
  if (!difference) return;
  step(s, "observe", "home");
  const previous = s.selected;
  const resourceId = add(s, "file", difference.title, changeSource, difference.body);
  s.selected = previous;
  step(s, "write", difference.title);
  s.changes.push({resourceId, agendaCount:difference.agendaCount, appCount:difference.appCount});
  const conflict = difference.agendaCount ? findReview(before, now, resourceId) : undefined;
  if (difference.agendaCount) s.review = conflict?.review;
  s.turns.push({by: "assistant", text: difference.text + (conflict ? "\n" + conflict.summary : ""),
    ref: resourceId, generatedBy:msg("guide.changesOrigin")});
}
export function browse(s: Session, apps: App[], appId?: string) {
  const list = appsFor(apps),
    a = list.find((a) => a.appId === appId);
  if (appId && !a) throw Error("unavailable");
  const source = "awai://apps" + (a ? "/" + a.appId : "");
  step(s, "browse", source);
  return add(
    s,
    "browser",
    a?.label ?? msg("guide.appList"),
    source,
    a
      ? [a.label, a.appId, msg("guide.androidApp"), msg("guide.checkedOnOpen")].join("\n")
      : list.map((a) => a.label).join("\n")
  );
}
export function save(s: Session, apps: App[]) {
  const page = s.assets.find((a) => a.resourceId === s.selected && a.kind === "browser");
  const title = (page?.title ?? msg("guide.deviceApps")) + ".md";
  step(s, "write", title);
  const body=page ? memoText(page.source,page) : "# "+msg("guide.deviceApps")+"\n\n"+
    appsFor(apps).map(a=>"- "+a.label+"  ·  "+a.appId).join("\n");
  const file=add(s,"file",title,page?.source ?? "awai://apps",body);
  if (page?.document || page?.web)
    s.assets.at(-1)!.origin={browserId:page.resourceId,page:page.document ? page.document.index+1 : undefined};
  return file;
}
const appTabs=new WeakMap<Asset,{session:Session;launch:Request;appId:string;label:string;id:string}>();

// The tab identifies the user's intended app, even if Android never opened it.
// Copied assets, restored transcripts and arbitrary launcher URIs have no binding.
export function appTarget(s:Session) {
  const tab=s.assets.find(a=>a.sessionId===s.sessionId && a.resourceId===s.selected && a.kind==="app");
  if(!tab || tab.source!==launcherUri) return;
  const binding=appTabs.get(tab);
  if(!binding || binding.session!==s || binding.id!==tab.resourceId ||
     tab.title!==binding.label || tab.body!==binding.appId) return;
  const {launch,appId}=binding;
  if(!s.steps.includes(launch) || launch.sessionId!==s.sessionId ||
     launch.operation!=="launch" || launch.target!==appId) return;
  return {sessionId:s.sessionId,resourceId:tab.resourceId,appId,launchStepId:launch.stepId,state:launch.state};
}

export function selectedApp(s:Session,apps:App[]) {
  const target=appTarget(s);
  if(!target) return;
  const matches=appsFor(apps).filter(a=>a.appId===target.appId);
  const tab=s.assets.find(a=>a.resourceId===target.resourceId && a.sessionId===s.sessionId);
  if(matches.length!==1 || matches[0].label!==tab?.title) return;
  return matches[0];
}

function recordMotion(s:Session,r:Request){
  const tab=appTarget(s), previous=priorMotions.get(r);
  const launch=previous?.launch ?? (r.workflow ? s.steps.at(-2) : undefined);
  if(!tab || !launch || !verifiedForeground(launch) || !completedSequences.has(r) ||
     tab.launchStepId!==launch.stepId || tab.appId!==r.target || !r.toolLabel ||
     r.sequence?.lastPx===undefined || (r.workflow && r.workflow.launchId!==launch.stepId)) return;
  motionReceipts.set(r,{owner:s,move:r,launch,answer:s.turns.at(-1)!,resourceId:tab.resourceId,
    stepId:r.stepId,launchStepId:launch.stepId,appId:r.target,label:r.toolLabel,lastPx:r.sequence.lastPx});
}

function currentMotion(s:Session,apps:App[],p:MotionReceipt) {
  const tab=appTarget(s),app=selectedApp(s,apps);
  return p.owner===s && tab?.resourceId===p.resourceId && tab.launchStepId===p.launchStepId &&
    app?.appId===p.appId && app.label===p.label && appsFor(apps).filter(a=>a.label===p.label).length===1 &&
    s.steps.includes(p.launch) && verifiedForeground(p.launch) && p.launch.stepId===p.launchStepId &&
    p.move.stepId===p.stepId && p.move.sessionId===s.sessionId && p.move.target===p.appId &&
    p.move.state==="done" && p.move.sequence?.lastPx===p.lastPx && motionReceipts.get(p.move)===p;
}
export function recentMotion(s:Session,apps:App[]) {
  const last=s.steps.at(-1),p=last && motionReceipts.get(last);
  return p && p.answer===s.turns.at(-1) && currentMotion(s,apps,p) ? p : undefined;
}

export function proposeFollowUp(s:Session,prior:MotionReceipt,apps:App[],tools:AppSupport,
    direction:"up"|"down",goal:number|"start"|"end",planId:string) {
  if(s.steps.at(-2)!==prior.move || s.turns.at(-2)!==prior.answer || !currentMotion(s,apps,prior) ||
     !tools.screen.has(prior.appId) || !proposeSequence(s,{appId:prior.appId,label:prior.label},
       apps,tools,direction,goal,planId)) return false;
  const next=s.steps.at(-1)!;
  next.sequence!.priorStepId=prior.stepId;
  priorMotions.set(next,prior);
  return true;
}

export function proposeLaunch(s: Session, candidate: App, apps: App[]) {
    const say = (text: string, ref?: string) => { s.turns.push(assistantTurn(s,text,ref)); };
    const r = launcherRpc(s, apps, {
      jsonrpc: "2.0",
      id: s.steps.length,
      method: "tools/call",
      params: { name: toolName(candidate) },
    });
    if (!("result" in r) || !("structuredContent" in r.result) || !r.result.structuredContent)
      { say(msg("app.unavailable")); return; }
    const { appId, label } = r.result.structuredContent;
    const request = step(s, "launch", appId, "pending");
    request.expiresAt = Date.now() + 120000;
    const existing = s.assets.find(a=>a.kind==="app" && a.sessionId===s.sessionId && a.source===launcherUri && a.body===appId && a.title===label);
    const ref = existing?.resourceId ?? add(s, "app", label, launcherUri, appId);
    appTabs.set(existing??s.assets.at(-1)!,{session:s,launch:request,appId,label,id:ref});
    s.selected = ref;
    say(msg("guide.askOpen",{app:label}), ref);
    return request;
}

export const changeQuestion = (text:string) => /^(何が変わった|変わったところを教えて|最新の変更を見せて)[？?。]?$/.test(toCommand(text).trim());
export function ask(s: Session, prompt: string, apps: App[], agenda: string[], chosen?: App, origin:"composer"|"shortcut"="composer") {
  const text = prompt.trim().slice(0, 1500);
  if (!text) return;
  if (!s.saved && !s.turns.some((t) => t.by === "me")) s.title = Array.from(text).slice(0, 28).join("");
  s.turns.push({ by: "me", text });
  if(origin==="composer") s.draft = "";
  const say = (text: string, ref?: string) => { s.turns.push(assistantTurn(s,text,ref)); };
  const list = appsFor(apps);
  const command = toCommand(text);
  if (!chosen && changeQuestion(text)) {
    const last = s.assets.findLast(a => a.kind === "file" && a.source === changeSource && a.sessionId === s.sessionId);
    if (!last) return say(msg("guide.noChanges"));
    s.selected = last.resourceId;
    return say(msg("guide.lastChange"), last.resourceId);
  }
  if (!chosen && /^(最初|先頭|[0-9]+番目)のアプリを(調べて|表示|見せて)/.test(text)) {
    const index = Number(text.match(/^[0-9]+/)?.[0] ?? 1) - 1;
    const item = list[index];
    if (!item) return say(msg("guide.noSuchApp"));
    const ref = browse(s, list, item.appId);
    return say(msg("guide.appDetails",{app:item.label}), ref);
  }
  if (!chosen && s.assets.some(a=>a.resourceId===s.selected && a.web) &&
      /^(前の?ページ|次の?ページ|ブラウザに戻)/.test(command)) {
    const back=/^(前の?ページ(へ|に戻って)?|ブラウザに戻って)[。！!]?$/.test(command);
    const next=/^次の?ページ(へ|に進んで|を開いて)?[。！!]?$/.test(command);
    if(!back && !next) return say(msg("guide.pageHelp"));
    if(!pageBy(s,back?-1:1)) return say(msg("guide.noLinked"));
    return say(msg("guide.linkedShown"),s.selected);
  }
  if (!chosen && /^(前のページ|ブラウザに戻)/.test(command)) {
    const previous = s.assets.findLast((a) => a.kind === "browser" && a.resourceId !== s.selected);
    if (!previous) return say(msg("guide.noOtherPage"));
    s.selected = previous.resourceId;
    step(s, "browse", previous.source);
    return say(msg("guide.pageBack"), s.selected);
  }
  const candidate = chosen ?? list.find((a) => a.label && text.toLowerCase().includes(a.label.toLowerCase()));
  if (candidate && (chosen || (!/アプリ一覧|ブラウザで/.test(text) && /開いて|起動|open\s/i.test(text)))) {
    return proposeLaunch(s, candidate, list);
  }
  if (/保存|メモ|まとめ|ファイルに|save/i.test(text)) {
    const ref = save(s, list);
    return say(msg("guide.noteMade"), ref);
  }
  if (/予定|agenda/i.test(text))
    return say(agenda.length ? agenda.join("\n") : msg("guide.noEvents"));
  if (/閉じ|戻って|close/i.test(text)) {
    s.selected = undefined;
    step(s, "close", "panel");
    return say(msg("guide.panelClosed"));
  }
  if (/ファイル|file/i.test(text)) {
    const f = s.assets.findLast((a) => a.kind === "file");
    if (f) s.selected = f.resourceId;
    return say(f ? msg("guide.fileOpened") : msg("guide.noFile"), f?.resourceId);
  }
  if (/アプリ|ブラウザ|一覧|browse|apps/i.test(text) || candidate) {
    const ref = browse(s, list, candidate?.appId);
    return say(msg("guide.pageOpened"), ref);
  }
  return false;
}
// A direct read never creates a launch step. Keep proposal and approval distinct.
export function proposeTool(s:Session,active:Session,apps:App[],support:AppSupport,app:App,operation:ProviderTool,inferenceStepId?:string) {
  if (!["read_pages","scroll_up","scroll_down"].includes(operation) || s!==active || s.steps.some(r=>r.state==="pending")) return false;
  const source=inferenceStepId!==undefined && operation!=="read_pages" ? sourceApp(s,apps) : undefined;
  if (inferenceStepId!==undefined) {
    if(operation!=="read_pages" && (!source || source.app.appId!==app.appId ||
       source.app.label!==app.label || !support.pages.has(app.appId))) return false;
    const previous=s.steps.at(-1);
    if (!previous || previous.stepId!==inferenceStepId ||
        previous.sessionId!==s.sessionId || previous.operation!=="plan" || previous.state!=="done" ||
        previous.inference?.outcome!=="generated" || previous.inference.tokens<1) return false;
  }
  const packet=launcherRpc(s,apps,{jsonrpc:"2.0",id:s.steps.length,method:"tools/call",
    params:{name:toolName(app,operation),arguments:{}}},support);
  const proposal="result" in packet ? packet.result.structuredContent : undefined;
  if (!proposal || proposal.sessionId!==s.sessionId || proposal.appId!==app.appId ||
      proposal.label!==app.label || proposal.operation!==operation) return false;
  const r=step(s,operation==="read_pages"?"page-request":operation,app.appId,"pending");
  r.toolLabel=app.label;
  if(source) r.sourceRef=source.ref;
  r.expiresAt=Date.now()+(operation==="read_pages"?120000:30000);
  if (inferenceStepId!==undefined) r.inferenceStepId=inferenceStepId;
  else s.turns.push({by:"me",text:msg("tool.requested",{app:app.label,operation:appToolLabels[operation]})});
  return true;
}

// Resolve "this app" from an explicit selection, never the last mentioned name.
export function readIntent(s:Session,input:string,apps:App[]) {
  const text=toCommand(input).trim();
  if (text.length>300 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return;
  const match=/^(.+?)\s*(の(?:ページ|資料)を(?:この会話で|会話で)?(?:読んで|読み込んで)(?:ください)?[。！!]?)$/.exec(text);
  if (!match) return;
  const target=match[1], selected=appsFor(apps);
  const tab=s.assets.find(a=>a.sessionId===s.sessionId && a.resourceId===s.selected && a.kind==="browser");
  const contextual=target==="このアプリ";
  const live=contextual && !tab ? selectedApp(s,apps) : undefined;
  const candidates=contextual
    ? live ? [live] : selected.filter(a=>tab?.source==="awai://apps/"+a.appId && tab.title===a.label)
    : selected.filter(a=>a.label===target || a.appId===target);
  return {candidates,contextual,masked:"対象アプリ"+match[2]};
}

// Exact requests about the local catalog can be answered without sending
// app names to inference. No substring-fuzzy dispatch on similar app names.
export function toolIntent(s:Session,prompt:string,apps:App[]) {
  const text=prompt.trim();
  if (!text || text.length>300) return;
  const query=/^(?:この)?(?:会話で)?(読める|スクロールできる)アプリ(?:は|を教えて|を見せて)?[？?。]?$/.exec(text);
  const read=readIntent(s,text,apps);
  if (query || read) return {text,query,read};
}
export function askTools(s:Session,active:Session,prompt:string,apps:App[],support:AppSupport) {
  const intent=active===s && toolIntent(s,prompt,apps);
  if (!intent) return false;
  const {text,query,read}=intent;
  const selected=appsFor(apps);
  const matches=read?.candidates??[];
  const title=!s.saved && !s.turns.some(t=>t.by==="me");
  if (title) s.title=Array.from(text).slice(0,28).join("");
  s.draft="";
  if (read && matches.length===1 && proposeTool(s,active,apps,support,matches[0],"read_pages")) {
    s.turns.at(-1)!.text=text;
    return true;
  }
  s.turns.push({by:"me",text});
  if (query) {
    const pages=query[1]==="読める";
    const ids=pages?support.pages:support.screen;
    const found=selected.filter(a=>ids.has(a.appId));
    const items=names(found.slice(0,8).map(a=>a.label));
    const message=found.length ? msg(pages?"guide.readable":"guide.scrollable",
      {count:found.length,apps:found.length>8?msg("list.andMore",{items}):items}) : msg("guide.noSupport");
    const ref=found.length ? browse(s,selected,found.length===1?found[0].appId:undefined) : undefined;
    s.turns.push(assistantTurn(s,message,ref));
  } else {
    const message=read?.contextual && !matches.length?msg("guide.chooseTab"):
      matches.length>1?msg("guide.sameName"):
      matches.length===1 && support.pages.has(matches[0].appId)?msg("guide.finishFirst"):
      msg("guide.notReadable");
    s.turns.push({by:"assistant",text:message});
  }
  return true;
}

// Count comes only from the request. The model chooses direction and target
// independently. A one-shot scroll is never used as a repeatable grant.
export function proposeSequence(s:Session,app:App,apps:App[],support:AppSupport,direction:"up"|"down",goal:number|"start"|"end",source?:string) {
  const plan=s.steps.at(-1);
  if(!plan || plan.sessionId!==s.sessionId || plan.stepId!==source || plan.operation!=="plan" ||
     plan.state!=="done" || plan.inference?.outcome!=="generated" || plan.inference.tokens<1 ||
     s.steps.some(r=>r.state==="pending" || r.state==="executing")) return false;
  return !!queueSequence(s,app,apps,support,direction,goal,plan.stepId);
}

function queueSequence(s:Session,app:App,apps:App[],support:AppSupport,direction:"up"|"down",goal:number|"start"|"end",planId:string){
  const edge=typeof goal==="number"?undefined:goal;
  if (edge && direction!==(edge==="start"?"up":"down")) return false;
  const operation=edge?"scroll_to_edge":"scroll_sequence";
  const packet=launcherRpc(s,apps,{jsonrpc:"2.0",id:s.steps.length,method:"tools/call",
    params:{name:toolName(app,operation),arguments:edge?{edge}:{direction,count:goal}}},support);
  if(!("result" in packet) || packet.result.structuredContent?.appId!==app.appId ||
     packet.result.structuredContent.operation!==operation) return false;
  const r=step(s,operation,app.appId,"pending");
  r.inferenceStepId=planId;
  r.toolLabel=app.label;
  r.sequence={direction,...(typeof goal==="number"?{requested:goal}:{edge:goal}),confirmed:0};
  r.expiresAt=Date.now()+30000;
  return r;
}

// A launch can lead to one new review. Neither its approval nor the
// foreground receipt starts movement. The standalone planner stays strict.
export function proposeWorkflowSequence(s:Session,launch:Request,apps:App[],support:AppSupport){
  const flow=launch.workflow;
  if(!flow || flow.goal===undefined || flow.scrollId || flow.launchId!==launch.stepId ||
     launch.inferenceStepId!==flow.planId || !verifiedForeground(launch) || !currentSource(s,launch,apps)) return false;
  const plan=s.steps.find(r=>r.stepId===flow.planId && r.sessionId===s.sessionId);
  if(!plan || plan.operation!=="plan" || plan.state!=="done" || plan.inference?.outcome!=="generated" ||
     plan.inference.tokens<1 || !support.screenLaunch?.has(flow.appId)) return false;
  const move=queueSequence(s,flow,apps,support,flow.direction,flow.goal,flow.planId);
  if(!move) return false;
  flow.scrollId=move.stepId;
  move.workflow=flow;
  move.sourceRef=launch.sourceRef;
  s.turns.push({by:"assistant",text:storeBatches.has(launch)
    ? msg("guide.confirmInStore")
    : msg("guide.confirmMove",{app:flow.label})});
  return true;
}

function matchesGoal(flow:Workflow,r:Request){
  const seq=r.sequence;
  return !!seq && flow.scrollId===r.stepId && flow.planId===r.inferenceStepId &&
    seq.direction===flow.direction && (typeof flow.goal==="number" ?
      r.operation==="scroll_sequence" && seq.requested===flow.goal && !seq.edge :
      r.operation==="scroll_to_edge" && !!seq.edge && seq.edge===flow.goal && !seq.requested);
}

export function startSequence(s:Session,id:string,active:Session,apps:App[],available:ReadonlySet<string>) {
  return beginSequence(s,id,active,apps,available,false);
}
function beginSequence(s:Session,id:string,active:Session,apps:App[],available:ReadonlySet<string>,inStore:boolean) {
  const r=s.steps.find(t=>t.stepId===id && t.sessionId===s.sessionId && (t.operation==="scroll_sequence" || t.operation==="scroll_to_edge"));
  if (!r?.sequence || storeReviews.has(r)!==inStore || r.state!=="pending" || active!==s || !currentSource(s,r,apps)) return;
  r.state="expired";
  if (!r.expiresAt || r.expiresAt<=Date.now() || r!==s.steps.at(-1)) return;
  const seq=r.sequence, selected=s.selected;
  const {direction,requested,edge}=seq, target=r.target, label=r.toolLabel;
  const flow=r.workflow;
  const launch=flow && s.steps.at(-2);
  const bound=()=>!flow || (!!launch && launch.workflow===flow && launch.stepId===flow.launchId &&
    launch.target===r.target && launch.sessionId===s.sessionId && verifiedForeground(launch) && matchesGoal(flow,r));
  if(!bound()) return;
  if ((r.operation==="scroll_to_edge")!==!!seq.edge) return;
  const matches=(list:App[],set:ReadonlySet<string>)=>{
    const names=appsFor(list).filter(a=>a.label===r.toolLabel || a.appId===r.target);
    return names.length===1 && names[0].appId===r.target && names[0].label===r.toolLabel && set.has(r.target);
  };
  if(!matches(apps,available)) {r.state="unavailable";return;}
  r.state="executing";
  const deadline=Date.now()+9000;
  const rows:Movement[]=[];
  movements.set(r,{owner:s,rows});
  let expected=0;
  let awaiting:number|undefined;
  const live=(current:Session,list:App[],set:ReadonlySet<string>)=>{
    return current===s && selected===s.selected && r===s.steps.at(-1) && Date.now()<deadline &&
      r.target===target && r.toolLabel===label && r.sequence===seq && seq.direction===direction &&
      seq.requested===requested && seq.edge===edge && bound() && currentSource(s,r,list) && matches(list,set);
  };
  function end(state:"stopped"|"failed"|"done",reason?:Sequence["stopReason"]) {
    if(r!.state!=="executing") return;
    r!.state=state;
    if(reason) {
      seq.stopReason=reason;
      s.turns.push({by:"assistant",text:seq.requested===undefined ?
        msg("scroll.controlLost",{app:label!,count:seq.confirmed}) :
        msg("scroll.controlLostOf",{app:label!,count:seq.confirmed,total:seq.requested})});
      return;
    }
    if(state==="done") completedSequences.add(r!);
    if (seq.edge) {
      const top=seq.edge==="start";
      const text=msg(state==="done" ? (seq.confirmed ? top?"scroll.reachedStart":"scroll.reachedEnd" :
          top?"scroll.alreadyStart":"scroll.alreadyEnd") :
        state==="stopped" ? "scroll.edgeStopped" : top?"scroll.missedStart":"scroll.missedEnd",{app:r!.toolLabel!});
      s.turns.push({by:"assistant",text:text+(seq.confirmed?" "+msg("scroll.moves",{count:seq.confirmed}):"")});
      if(state==="done") recordMotion(s,r!);
      return;
    }
    const summary=msg(state==="done" ? "scroll.done" : state==="stopped" ? "scroll.stopped" : "scroll.unconfirmed");
    s.turns.push({by:"assistant",text:summary+" "+msg("scroll.count",{done:seq.confirmed,total:seq.requested!})+
      (seq.confirmed ? " · "+msg("scroll.range",{from:seq.startPx!,to:seq.lastPx!}) : "")});
    if(state==="done") recordMotion(s,r!);
  }
  return {target:r.target,direction:seq.direction,edge:seq.edge,count:seq.requested,
    stop:(reason?:Sequence["stopReason"])=>end("stopped",reason),fail:()=>end("failed"),
    canDispatch:(current:Session,list:App[],set:ReadonlySet<string>)=>
      r.state==="executing" && expected===0 && live(current,list,set),
    // Progress acknowledges the previous movement only. After the interruption
    // window, consume exactly that position before the provider can move again.
    continueAt(index:number,current:Session,list:App[],set:ReadonlySet<string>){
      if(r.state!=="executing") return false;
      if(awaiting===undefined || awaiting!==index || seq.confirmed!==index || !live(current,list,set)){
        end("failed");return false;
      }
      awaiting=undefined;
      return true;
    },
    accept(index:number,raw:string|null,current:Session,list:App[],set:ReadonlySet<string>,final=false) {
      if(r.state!=="executing") return false;
      if(awaiting!==undefined || !live(current,list,set) || index!==expected ||
          (seq.requested!==undefined && index>seq.requested)) { end("failed");return false; }
      expected++;
      if (index===0 && raw===null && !final) return true;
      try {
        if(!raw || index===0 || raw.length>1024) throw Error();
        const p=JSON.parse(raw);
        const {before,after,height}=p;
        const delta=(after-before)*(seq.direction==="down"?1:-1);
        const already=!!seq.edge && final && index===1 && before===after;
        if (seq.edge && (p.edge!==seq.edge || p.atEdge!==final || (final && seq.edge==="start" && after!==0))) throw Error();
        if (p.target!==r.target || p.direction!==seq.direction || p.index!==index || p.tool!==r.operation ||
            ![before,after,height].every(v=>Number.isSafeInteger(v) && v>=0) ||
            height<1 || height>32768 || (!already && delta<=0) || delta>Math.floor(height*3/4) ||
            (index>1 && (seq.lastPx!==before || seq.height!==height))) throw Error();
        seq.startPx??=before;
        seq.height=height;
        seq.lastPx=after;
        seq.confirmed=already?0:index;
        if(!already) rows.push({ordinal:index,beforePx:before,afterPx:after,heightPx:height});
        if(seq.edge?final:index===seq.requested) end("done");
        else awaiting=index;
        return true;
      } catch {end("failed");return false;}
    }
  };
}

export function proposeScroll(s: Session, app: App, tool: "scroll_down" | "scroll_up") {
  const r = step(s, tool, app.appId, "pending");
  r.expiresAt = Date.now() + 30000;
}

export function isScroll(r: Request) {
  return r.operation === "scroll_down" || r.operation === "scroll_up" || r.operation==="scroll_sequence" || r.operation==="scroll_to_edge";
}

// Consume one explicit gesture. Only trust a signed, correlated response from the native port.
export function requestScroll(s: Session, id: string, apps: App[], active: Session) {
  return startScroll(s,id,apps,active,false);
}
function startScroll(s:Session,id:string,apps:App[],active:Session,inStore:boolean) {
  const r = s.steps.find(x => x.stepId === id && x.sessionId === s.sessionId && (x.operation==="scroll_down" || x.operation==="scroll_up") && !x.sequence && x.state === "pending");
  if (!r || s !== active || storeReviews.has(r)!==inStore || !currentSource(s,r,apps)) return;
  r.state = "expired";
  if (!r.expiresAt || r.expiresAt <= Date.now()) return;
  r.state = "unavailable";
  if (!appsFor(apps).some(a => a.appId === r.target && (r.toolLabel===undefined || r.toolLabel===a.label))) return;
  r.state = "executing";
  const deadline = Date.now() + 6000;
  const selected = s.selected;
  return (raw: string | null, current: Session) => {
    if (r.state !== "executing") return false;
    r.state = "failed";
    try {
      if (!raw || raw.length > 1024 || s !== current || selected !== s.selected || r.workflow?.stopped || Date.now() >= deadline) throw Error();
      const {target, tool, before, after, height} = JSON.parse(raw);
      const delta = (after - before) * (tool === "scroll_down" ? 1 : -1);
      if (target !== r.target || tool !== r.operation || ![before,after,height].every(n => Number.isSafeInteger(n) && n >= 0)
          || height > 32768 || delta <= 0 || delta > Math.floor(height * 3 / 4)) throw Error();
      s.effects.push({stepId:id, sessionId:s.sessionId, target, tool,
        before:String(before), after:String(after), height:String(height)});
      r.state = "done";
      s.turns.push({by:"assistant", text:msg(tool === "scroll_down" ? "scroll.movedDown" : "scroll.movedUp",
        {from:before,to:after})});
      return true;
    } catch {
      s.turns.push({by:"assistant", text:msg(inStore?"scroll.failedStore":"scroll.failed")});
      return false;
    }
  };
}

export function storeReviewPending(r:Request) {
  return r.state==="pending" && storeReviews.has(r);
}

// The signed launch acknowledgement advertises sequence review separately.
// A legacy direction-only receiver never sees a batch as a single gesture.
function storeSequenceReview(s:Session,move:Request,flow:Workflow,token:string){
  const {goal,direction,appId}=flow;
  const tool=typeof goal==="number"?"batch_"+direction+"_"+goal:"edge_"+goal;
  const available=new Set([appId]);
  let run:ReturnType<typeof beginSequence>,finished=false;
  let awaiting:number|undefined;
  function close(denied=false,failed=false){
    if(finished) return;
    finished=true;
    if(run) {if(failed) run.fail(); else run.stop();}
    else if(move.state==="pending"){
      move.state=denied?"denied":failed?"failed":"expired";
      s.turns.push({by:"assistant",text:msg(denied?"scroll.storeMoveDenied":"scroll.storeMoveNone")});
    }
  }
  return {tool,close,get finished(){return finished;},
    receive(id:string,target:string,operation:string,phase:string,position:unknown,active:Session,apps:App[],supported:boolean){
      if(finished || id!==token || target!==appId || operation!==tool) return false;
      if(active!==s || !supported || flow.goal!==goal || flow.direction!==direction || flow.stopped ||
          !matchesGoal(flow,move) || !currentSource(s,move,apps) || !move.expiresAt || Date.now()>=move.expiresAt){
        close(false,true);return false;
      }
      if(phase==="approve" && !run && move.state==="pending" && position===null){
        observeChoice(s,active,move,"approved","scroll","store");
        run=beginSequence(s,move.stepId,active,apps,available,true);
        if(run?.accept(0,null,active,apps,available)) return true;
      }else if(phase==="denied" && !run){
        observeChoice(s,active,move,"declined","scroll","store");
        close(true);return false;
      }else if(phase==="stopped"){
        close();return false;
      }else if(phase==="continue" && run && awaiting!==undefined && position===awaiting &&
          run.continueAt(awaiting,active,apps,available)){
        awaiting=undefined;
        return true;
      }else if(run && awaiting===undefined && (phase==="progress" || phase==="moved") && Array.isArray(position) &&
          position.length===4 && position.every(Number.isSafeInteger)){
        const [index,before,after,height]=position;
        const final=phase==="moved";
        if(typeof goal==="number" && (index===goal)!==final){close(false,true);return false;}
        const raw=JSON.stringify({index,before,after,height,target,direction,tool:move.operation,
          ...(run.edge?{edge:run.edge,atEdge:final}:{})});
        if(run.accept(index,raw,active,apps,available,final)){
          finished=final;
          if(!final) awaiting=index;
          return true;
        }
      }
      close(false,true);
      return false;
    }
  };
}

// Consume the fresh, signed launch channel only after continueWorkflow has
// proposed the exact next step. Tapping in Store requests a session check.
// Only the subsequent visual readback can complete the step.
export function storeReview(s:Session,launchId:string,token:string) {
  const launch=s.steps.find(r=>r.sessionId===s.sessionId && r.stepId===launchId);
  const flow=launch?.workflow,move=s.steps.at(-1);
  if(!launch || !verifiedForeground(launch) || storeOffers.get(launch)!==token ||
     !flow || flow.stopped || flow.launchId!==launchId || flow.appId!=="network.awai.store" ||
     !move || move.workflow!==flow || move.stepId!==flow.scrollId || move.target!==flow.appId ||
     move.state!=="pending") return;
  if(flow.goal!==undefined){
    if(!storeBatches.has(launch) || !matchesGoal(flow,move)) return;
    storeOffers.delete(launch);
    storeReviews.add(move);
    return storeSequenceReview(s,move,flow,token);
  }
  if(move.operation!=="scroll_"+flow.direction) return;
  storeOffers.delete(launch);
  storeReviews.add(move);
  const tool=move.operation;
  let resolve:ReturnType<typeof startScroll>,finished=false;
  function close(denied=false) {
    if(finished) return;
    finished=true;
    if(resolve) resolve(null,s);
    else if(move!.state==="pending") {
      move!.state=denied?"denied":"expired";
      s.turns.push({by:"assistant",text:msg(denied?"scroll.storeDenied":"scroll.storeClosed")});
    }
  }
  return {tool,close,get finished(){return finished;},
    receive(id:string,target:string,operation:string,phase:string,position:unknown,active:Session,
            apps:App[],supported:boolean){
      if(finished || id!==token || target!==flow.appId || operation!==tool) return false;
      if(active!==s || flow.stopped || !supported || move.operation!==tool || !currentSource(s,move,apps) ||
          !move.expiresAt || Date.now()>=move.expiresAt) {close();return false;}
      if(phase==="approve" && !resolve && move.state==="pending"){
        observeChoice(s,active,move,"approved","scroll","store");
        resolve=startScroll(s,move.stepId,apps,active,true);
        if(!resolve) close();
        return !!resolve;
      }
      if(phase==="moved" && resolve && Array.isArray(position) && position.length===3 &&
         position.every(Number.isSafeInteger)){
        finished=true;
        const [before,after,height]=position;
        return resolve(JSON.stringify({target,tool,before,after,height}),active);
      }
      if(phase==="denied" && !resolve) observeChoice(s,active,move,"declined","scroll","store");
      close(phase==="denied" && !resolve);
      return false;
    }
  };
}

// Approvals expire on session change. Explicitly target the exact step, never the latest request.
export function answer(s: Session, id: string, allow: boolean, apps: App[], launch: (id: string) => void) {
  const r = s.steps.find(
    (r) => r.stepId === id && r.sessionId === s.sessionId && (r.operation === "launch" || r.operation==="page-note" || r.operation==="page-request" || isScroll(r)) && r.state === "pending"
  );
  if (!r || (allow && (r.workflow || !currentSource(s,r,apps)))) return false;
  if (r.operation==="page-request") {
    if (allow) return false;
    const expired=!r.expiresAt || r.expiresAt<=Date.now();
    r.state=expired?"expired":"denied";
    s.turns.push({by:"assistant",text:msg(expired?"read.expired":"read.denied")});
    return true;
  }
  if (r.note) {
    if(allow) return false;
    r.state=!r.expiresAt || Date.now()>=r.expiresAt?"expired":"denied";
    s.turns.push({by:"assistant",text:msg(r.state==="expired"?"note.expired":"note.denied")});
    return true;
  }
  if (isScroll(r)) {
    if (allow) return false;
    const expired = !r.expiresAt || Date.now() >= r.expiresAt;
    r.state = expired ? "expired" : "denied";
    s.turns.push({by:"assistant",text:msg(expired ? "scroll.expired" : "scroll.denied")});
    return true;
  }
  if (!r.expiresAt || Date.now() >= r.expiresAt) {
    r.state = "expired";
    s.turns.push({ by: "assistant", text: msg("launch.expired") });
    return false;
  }
  r.state = "denied";
  if (allow) {
    r.state = "unavailable";
    if (appsFor(apps).some((a) => a.appId === r.target)) {
      try {
        launch(r.target);
        r.state = "dispatched";
      } catch {
        r.state = "failed";
      }
    }
  }
  s.turns.push({
    by: "assistant",
    text:
      r.state === "denied"
        ? msg("launch.denied")
        : r.state === "dispatched"
        ? msg("launch.dispatched")
        : msg("launch.failed"),
  });
  return true;
}

// The one-shot confirmation is consumed before entering the native bridge.
// An acknowledgement can update only the original session, never a subsequent launch.
export function requestLaunch(s:Session, active:Session, stepId:string, apps:App[],
    screens:ReadonlySet<string>=new Set(),port?:MovementSupport) {
  if (s !== active) return;
  const row = s.steps.find(r=>r.sessionId===s.sessionId && r.stepId===stepId &&
    r.operation==="launch" && r.state==="pending");
  if (!row || !currentSource(s,row,apps)) return;
  if(row.workflow?.goal!==undefined && (!screens.has(row.target) || !supportsMovement(row.workflow,port))){
    row.state="unavailable";
    s.turns.push({by:"assistant",text:msg("launch.noSequence")});
    return;
  }
  const app = appsFor(apps).find(a=>a.appId===row.target);
  const expired = !row.expiresAt || Date.now()>=row.expiresAt;
  if (expired || !app || row.target.length>200) {
    row.state = expired ? "expired" : "unavailable";
    s.turns.push({by:"assistant", text:msg(row.state==="expired" ? "launch.expired" : "app.unavailable")});
    return;
  }
  const id=crypto.randomUUID(), target=row.target, label=app.label;
  const canReportScreen=!reportsVisibility(target) && screens.has(target);
  const deadline=Date.now()+15000;
  row.state="launching";
  const finish=(state:string,text:string)=>{
    row.state=state;
    s.turns.push({by:"assistant",text});
    return true;
  };
  const receipt=(token:string,pkg:string,result:string)=>{
    if (id!==token || target!==pkg || row.sessionId!==s.sessionId || row.target!==target) return false;
    if (Date.now()>=deadline) return expire();
    if (row.state==="awaiting") {
      if ((result==="store-foreground" || result==="store-sequence-foreground") && target==="network.awai.store" && row.workflow){
        storeOffers.set(row,id);
        if(result==="store-sequence-foreground") storeBatches.add(row);
      }
      else if (canReportScreen && result==="screen-foreground") screenReceipts.add(row);
      else if (!reportsVisibility(target) || result!=="foreground") return false;
      foregroundReceipts.add(row);
      return finish("foreground",msg("launch.foreground",{app:label}));
    }
    if (row.state!=="launching") return false;
    switch(result){
      case "screen-awaiting":
        if (canReportScreen) row.state="awaiting";
        return false;
      case "awaiting":
        if (reportsVisibility(target)) row.state="awaiting";
        return false;
      case "blocked": return finish(result,msg("launch.blocked",{app:label}));
      case "failed": return finish(result,msg("launch.appFailed",{app:label}));
      case "unavailable": return finish(result,msg("launch.missing",{app:label}));
      case "dispatched": return finish(result,msg("launch.appDispatched",{app:label}));
      default: return false;
    }
  };
  const expire=()=>["launching","awaiting"].includes(row.state) &&
    finish("unconfirmed",msg("launch.unconfirmed",{app:label}));
  return {id,target,receipt,expire,requireScreenReceipt:!!row.workflow};
}

// A native result is always rendered as data. Prompts, file bytes and responses are
// excluded from the SDK step journal. The callback captures its originating session.
export type DeviceOperation = "context" | "plan" | "open" | "save" | "turn";
export type DevicePort = import("./planner.ts").PlannerPort & {
  launchApp?(id: string, pkg: string): void;
  launchForScreen?(id: string, pkg: string): void;
  inferenceRoute?(): string;
  checkModel?(id:string):void;
  supportsTurn(): boolean;
  request(id: string, op: DeviceOperation, input: string): void;
};
export function deviceRequest(s: Session, op: DeviceOperation, input: string, invoke: (id: string) => void, retainedTopic?:string) {
  const id = crypto.randomUUID();
  const record = step(s, op, (op === "turn" || op === "plan" || op === "context") ? "network.itonami.app" : "Android Documents", "pending");
  if (op==="plan" && retainedTopic && /^(0|[1-9]\d*)-[1-9]\d*$/.test(retainedTopic)) {
    const [q,a]=retainedTopic.split("-").map(Number);
    if (retainedTopic===q+"-"+a && a===q+1 && s.turns[q]?.by==="me" && s.turns[a]?.by==="assistant")
      record.retainedTopic=retainedTopic;
  }
  function resolve(requestId: string, value: string | null, metadata?:unknown, handoff?:unknown) {
    if (requestId !== id || record.state !== "pending") return false;
    const inference=op==="turn" || op==="plan" || op==="context";
    const receipt=inference ? readInference(metadata,value) : undefined;
    if (op==="plan" && handoff==="delegated") record.handoff="delegated";
    if (inference && handoff==="reviewed") record.handoff="reviewed";
    const ok = typeof value === "string" && value.length <= 65536 && (op !== "save" || value === "saved")
      && (!inference || (value.trim().length>0 && (metadata==null || receipt?.outcome==="generated")));
    if (receipt && (ok || receipt.outcome!=="generated")) record.inference=receipt;
    if (inference) observeTurn(s,record,record.inference,metadata);
    record.state = ok ? "done" : "unavailable";
    if (!ok) s.turns.push({ by: "assistant", text: record.inference ? describeResult(record.inference) : msg("file.failed") });
    else if (op === "open") {
      const ref = add(s, "file", msg("file.importedName")+".txt", "Android Documents", value);
      s.turns.push({ by: "assistant", text: msg("file.imported"), ref });
    } else if (op !== "plan") {
      const reply:Turn={by:"assistant",text:inference ? value : msg("file.exported")};
      if (receipt) reply.generatedBy=describeResult(receipt);
      s.turns.push(reply);
    }
    return true;
  }
  try {
    invoke(id);
  } catch {
    resolve(id, null);
  }
  return { id, resolve, record };
}

export type Providers = { savedHits?:import("./saved-search.ts").SavedHit[]; hits?:import("./lookup.ts").Hit[]; planner?:import("./planner.ts").PlannerState; appSupport?:AppSupport; documents?: boolean; route?:Route; launcher?: boolean; pages?: boolean; background?: boolean; screen?:boolean; web?:boolean };
function capabilities(s: Session, ports: Providers) {
  const rows = [
    ["home", msg("capability.home"), "Awai Home", "local", "local", "webview"],
    ["browser", msg("capability.browser"), "awai://apps", "local", "local", "webview"],
    ["memo", msg("capability.memo"), "Markdown", "local", "local", "webview"],
    ["observe", msg("capability.observe"), "Awai Home", s.watching ? "local" : "paused", "session-toggle", "foreground"],
    ["launch", msg("capability.launch"), "Android", ports.launcher ? "request" : "offline", "each-operation", "single-use"],
    ["documents", msg("capability.documents"), "Android", ports.documents ? "request" : "offline", "system-picker", "single-use"],
    ["turn", msg("capability.turn"), msg("nav.connected"), ports.route && canRequest(ports.route) ? "request" : "offline", "each-operation", "single-use"],
    ["app-tools", msg("capability.appTools"), "MCP", ports.pages ? "request" : "offline", "each-operation", "single-use"],
    ["screen", msg("capability.screen"), "MCP", ports.screen ? "request" : "offline", "each-operation", "single-use"],
    ["web", msg("capability.web"), msg("kind.browser"), ports.web ? "request" : "offline", "each-operation", "single-use"],
    ["background", msg("capability.background"), "Android · Manimani",
      ports.background && s.saved ? "request" : "offline", "explicit-watch", "until-stopped"],
  ];
  return rows.map(([operation, title, provider, readiness, consent, lifetime]) => ({
    capabilityId: s.sessionId + ":" + operation, sessionId: s.sessionId, operation,
    title, provider, readiness, consent, lifetime,
  }));
}

export function requestDirectRead(s:Session,active:Session,id:string,target:string,apps:App[],pages:ReadonlySet<string>) {
  if (s!==active) return;
  const r=s.steps.find(x=>x.stepId===id && x.sessionId===s.sessionId && x.operation==="page-request" &&
    x.state==="pending" && x.target===target);
  if(!r) return;
  r.state="expired";
  if (!r.expiresAt || r.expiresAt<=Date.now()) return;
  r.state="unavailable";
  const matches=(list:App[])=>{
    const found=appsFor(list).filter(a=>a.appId===target);
    return found.length===1 && found[0].label===r.toolLabel;
  };
  if (!pages.has(target) || !matches(apps)) return;
  r.state="read-requested";
  const finish=readSnapshot(s,target,apps,r);
  return (raw:string|null,current:Session,latest:App[])=>finish(matches(latest)?raw:null,current);
}

// A pages permission reads one bounded document. Following a link in the
// returned snapshot never invokes the provider again.
export function requestPages(s: Session, id: string, apps: App[]) {
  const r = s.steps.find(x => x.stepId === id && x.sessionId === s.sessionId && x.operation === "launch" && x.state === "pending");
  if (!r || r.sourceRef || r.workflow) return;
  r.state = "expired";
  if (!r.expiresAt || r.expiresAt <= Date.now()) return;
  r.state = "unavailable";
  if (!appsFor(apps).some(a => a.appId === r.target)) return;
  r.state = "read-requested";
  return readSnapshot(s,r.target,apps);
}

// A declined launch is never a read grant. Offer a new one-shot read from
// the same visible tab, with the original outcome left in the journal.
export function blockedApp(s:Session, apps:App[]) {
  const tab = s.assets.find(a=>a.resourceId===s.selected && a.sessionId===s.sessionId && a.kind==="app");
  if (!tab || !appsFor(apps).some(a=>a.appId===tab.body && a.label===tab.title)) return;
  const last = s.steps.findLast(r=>r.target===tab.body && ["launch","read-pages"].includes(r.operation));
  if (last?.sessionId===s.sessionId && last.operation==="launch" && ["blocked","failed"].includes(last.state))
    return last;
}
export function readAfterBlock(s:Session, active:Session, id:string, target:string, apps:App[]) {
  if (s!==active) return;
  const launch=blockedApp(s,apps);
  if (launch?.stepId!==id || launch.target!==target) return;
  return readSnapshot(s,target,apps);
}
function decodePages(raw:string|null,target:string){
  if(!raw || raw.length>65536) throw Error();
  const doc = JSON.parse(raw);
  if (doc.uri !== "ui://" + target + "/pages" || !Array.isArray(doc.pages) ||
      doc.pages.length < 1 || doc.pages.length > 12 || !doc.pages.every((p: Record<string, unknown>) =>
        p && typeof p.title === "string" && p.title.length > 0 && p.title.length <= 80 &&
        typeof p.body === "string" && p.body.length <= 8192)) throw Error();
  const pages = doc.pages.map(({title, body}: {title: string; body: string}) => ({title, body}));
  return {uri:doc.uri as string,pages:pages as {title:string;body:string}[]};
}

// One approved MCP read. Selection and Markdown creation are local, bounded
// operations over that exact response. No launch, filesystem grant or second RPC.
export function proposePageNote(s:Session, app:App, page:number) {
  if (!Number.isSafeInteger(page) || page<1 || page>12) return;
  const r=step(s,"page-note",app.appId,"pending");
  r.expiresAt=Date.now()+120000;
  r.note={page,label:app.label,selected:s.selected};
  s.turns.push({by:"assistant",text:msg("note.offer",{app:app.label,page})});
  return r;
}

export function leavePageNotes(s:Session){
  for(const r of s.steps) if(r.note && (r.state==="pending" || r.state==="executing")){
    r.state="expired";
    s.turns.push({by:"assistant",text:msg("note.left")});
  }
}

export function requestPageNote(s:Session, active:Session, id:string, target:string, apps:App[],
    port?:MovementSupport & {supportsScreenLaunch?(id:string):boolean}) {
  const r=s.steps.find(x=>x.stepId===id && x.sessionId===s.sessionId && x.operation==="page-note" &&
    x.target===target && x.state==="pending");
  if(!r?.note || active!==s || !currentSource(s,r,apps)) return;
  const note=r.note;
  const matches=(available:App[])=>appsFor(available).filter(a=>a.label===note.label);
  const sameApp=(available:App[])=>{
    const found=matches(available);
    return found.length===1 && found[0].appId===target;
  };
  const stop=(state:string,text:string)=>{
    r.state=state;
    s.turns.push({by:"assistant",text});
    return false;
  };
  if (!r.expiresAt || r.expiresAt<=Date.now() || note.selected!==s.selected || !sameApp(apps)) {
    stop("expired",msg("note.targetChanged"));
    return;
  }
  if(r.workflow){
    let supported=false;
    try { supported=port?.supportsScreenLaunch?.(target)===true; } catch { /* package changed */ }
    if(!supported || !supportsMovement(r.workflow,port)){
      stop("unavailable",msg("note.supportLost"));
      return;
    }
  }
  r.state="executing";
  const read=step(s,"read-pages",target,"executing");
  const deadline=Date.now()+12000;
  return (raw:string|null,current:Session,available:App[])=>{
    if(read.state!=="executing") return false;
    read.state="expired";
    if(r.state!=="executing") return false;
    if(current!==s || s.selected!==note.selected || !sameApp(available) || Date.now()>=deadline)
      return stop("expired",msg("note.timeout"));
    let doc;
    try { doc=decodePages(raw,target); }
    catch {
      read.state="failed";
      return stop("failed",msg("note.badPage"));
    }
    read.state="done";
    const index=note.page-1, page=doc.pages[index];
    if (!page || !page.body.trim())
      return stop("unavailable",msg("note.emptyPage",{page:note.page}));
    const app=s.assets.find(a=>a.sessionId===s.sessionId && a.kind==="app" && a.body===target && a.title===note.label);
    if(!app) add(s,"app",note.label,launcherUri,target);
    step(s,"browse",doc.uri+"#"+note.page);
    note.browser=add(s,"browser",page.title,doc.uri,page.body);
    s.assets.at(-1)!.document={pages:doc.pages,index};
    reads.set(s.assets.at(-1)!,{owner:s,read,label:note.label});
    note.file=save(s,[]);
    r.state="done";
    s.turns.push(checkedRead(s,{by:"assistant",text:msg("note.pageOpened",{app:note.label,page:note.page}),ref:note.browser,page:note.page}),
      {by:"assistant",text:msg("note.written"),ref:note.file});
    return true;
  };
}

// Live identity only. Saved text and ui:// strings cannot establish a provider.
const reads=new WeakMap<Asset,{owner:Session;read:Request;label:string}>();
function readSnapshot(s:Session,target:string,apps:App[],proposal?:Request) {
  const candidates=appsFor(apps).filter(a=>a.appId===target);
  const label=candidates.length===1 ? candidates[0].label : undefined;
  const read = step(s, "read-pages", target, "pending");
  if(proposal) proposal.readStepId=read.stepId;
  const selected = s.selected;
  return (raw: string | null, active: Session) => {
    if (read.state !== "pending") return false;
    read.state = "failed";
    try {
      if (!raw || raw.length > 65536 || active !== s || s.selected !== selected) throw Error();
      const doc=decodePages(raw,target),pages=doc.pages;
      const ref = add(s, "browser", pages[0].title, doc.uri, pages[0].body);
      s.assets.at(-1)!.document = { pages, index: 0 };
      read.state = "done";
      if(label) reads.set(s.assets.at(-1)!,{owner:s,read,label});
      if(proposal) proposal.resultBrowserId=ref;
      s.turns.push(checkedRead(s,{by:"assistant", text:msg("read.done",{count:pages.length}), ref,page:1}));
      return true;
    } catch {
      s.turns.push({by:"assistant", text:msg("read.failed")});
      return false;
    }
  };
}
// A reference points into an immutable page list, even as the tab moves.
export function assistantTurn(s:Session,text:string,ref?:string):Turn {
  const doc=ref ? s.assets.find(a=>a.sessionId===s.sessionId && a.resourceId===ref)?.document : undefined;
  return {by:"assistant",text,ref,...(doc ? {page:doc.index+1} : {})};
}
export function turnResource(s:Session,index:number) {
  const turn=s.turns[index];
  if (!turn?.ref || turn.by!=="assistant") return;
  const a=s.assets.find(a=>a.sessionId===s.sessionId && a.resourceId===turn.ref);
  if (!a) return;
  const page=turn.page;
  const pinned=page===undefined ? undefined : a.document?.pages[page-1];
  if (page!==undefined && (!Number.isInteger(page) || a.kind!=="browser" || !pinned)) return;
  // Old snapshots only identified a tab. Never invent a historical page for them.
  const title=pinned ? msg("page.title",{title:pinned.title,page:page!}) : a.document ? msg("page.tab") : a.title;
  return {resourceId:a.resourceId,kind:a.kind,title:resourceTitle(s,a,title),page};
}
export function openTurnResource(s:Session,active:Session,index:number) {
  if (s!==active) return false;
  const link=turnResource(s,index);
  if (!link) return false;
  if (link.page!==undefined) return showPage(s,link.resourceId,link.page-1);
  s.selected=link.resourceId;
  return true;
}
export function pageBy(s: Session, offset: 1 | -1) {
  const selected=s.assets.find(a=>a.sessionId===s.sessionId && a.resourceId===s.selected);
  if(selected?.web){
    const destination=revisit(s,selected,offset);
    if(!destination) return false;
    s.selected=destination.resourceId;
    step(s,"browse",destination.source);
    return true;
  }
  if (selected?.kind==="file") {
    // A memo points to a specific page even if its tab has since moved.
    // Never guess from the latest tab, re-read a provider or follow a web URL.
    const source=memoSource(s,selected);
    const page=selected.origin?.page;
    return !!source?.tab.document && page!==undefined &&
      showPage(s,source.tab.resourceId,page-1+offset);
  }
  const target=browserTarget(s);
  return target?.page!==undefined && showPage(s,target.browserId,target.page-1+offset);
}
function showPage(s:Session,resourceId:string,index:number) {
  const a=s.assets.find(a=>a.sessionId===s.sessionId && a.resourceId===resourceId && a.kind==="browser");
  if (!a?.document) return false;
  const doc=a.document,page=doc.pages[index];
  if (!page) return false;
  s.selected=resourceId;
  doc.index = index;
  a.title = page.title;
  a.body = page.body;
  step(s, "browse", a.source + "#" + (index+1));
  return true;
}

import {siteFor, type WebPage} from "./web.ts";
// One-shot completion is bound to the originating object and tab. A failed
// operation produces a visible result, never an empty or guessed browser tab.
export function requestDocument(s:Session,url:string,from?:Asset) {
  const site=siteFor(url);
  if (!site) throw Error("Unsupported document");
  if(from && !isCurrentLink(s,from,url)) throw Error("Stale document link");
  const source=from?.source;
  const selected=s.selected;
  const record=step(s,"web",url,"pending");
  return (active:Session,page:WebPage|null)=>{
    if (record.state!=="pending") return false;
    const expired=active!==s || s.selected!==selected || (from && (source!==from.source || !isCurrentLink(s,from,url)));
    if (expired || page?.url!==url) {
      record.state=expired?"expired":"failed";
      s.turns.push({by:"assistant",text:msg(record.state==="expired"?"web.changed":"web.failed")});
      return false;
    }
    record.state="done";
    const ref=add(s,"browser",page.title,url,page.text);
    const opened=s.assets[s.assets.length-1];
    opened.web={links:page.links,truncated:page.truncated};
    if(from) recordVisit(s,from,opened);
    s.turns.push(checkedRead(s,{by:"assistant",text:msg("web.opened",{site:site.label}),ref}));
    return true;
  };
}

// A local operation target is distinct from a quote. Selection never authorizes
// another provider read or inserts resource text into a model prompt.
export function browserTarget(s:Session) {
  const a=s.assets.find(a=>a.sessionId===s.sessionId && a.resourceId===s.selected && a.kind==="browser");
  if (!a || (!a.document && !a.web)) return;
  const ids={sessionId:s.sessionId,browserId:a.resourceId};
  if (a.document) {
    const {index,pages}=a.document;
    const page=pages[index];
    if (!Number.isInteger(index) || !page || page.title!==a.title || page.body!==a.body) return;
    return {...ids,page:index+1};
  }
  return {...ids,page:undefined,...webNeighbors(s,a)};
}
export function matchesBrowser(s:Session,target:ReturnType<typeof browserTarget>) {
  const now=browserTarget(s);
  return !!now && !!target && target.sessionId===now.sessionId && target.browserId===now.browserId && target.page===now.page;
}

// Resolve only a selected, verified page or its exact memo. A same-named app,
// restored tab or copied URI never supplies a fallback target.
export function sourceApp(s:Session,apps:App[]) {
  const item=s.assets.find(a=>a.sessionId===s.sessionId && a.resourceId===s.selected);
  if(!item) return;
  const file=item.kind==="file";
  const tab=file ? memoSource(s,item)?.tab : item;
  const page=file ? item.origin?.page : browserTarget(s)?.page;
  if(!tab?.document || !page || !tab.document.pages[page-1]) return;
  const receipt=reads.get(tab);
  if(!receipt || receipt.owner!==s) return;
  const {read,label}=receipt;
  if(!s.steps.includes(read) || read.sessionId!==s.sessionId || read.operation!=="read-pages" ||
     read.state!=="done" || tab.source!=="ui://"+read.target+"/pages" ||
     !label.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label)) return;
  const matches=appsFor(apps).filter(a=>a.appId===read.target || a.label===label);
  if(matches.length!==1 || matches[0].appId!==read.target || matches[0].label!==label) return;
  return {app:{appId:read.target,label},item,tab,ref:{resourceId:item.resourceId,
    browserId:tab.resourceId,page,readStepId:read.stepId}};
}
// Returning from the journal follows the observed resource, even if its app
// is no longer installed. Never call the app or reuse the action decision.
export function returnToSource(s:Session,active:Session,stepId:string) {
  if(s!==active || s.steps.some(r=>r.state==="pending" || r.state==="executing")) return false;
  const r=s.steps.find(t=>t.sessionId===s.sessionId && t.stepId===stepId);
  const ref=r?.sourceRef;
  if(!r || !ref) return false;
  const tab=s.assets.find(a=>a.resourceId===ref.browserId && a.sessionId===s.sessionId);
  const receipt=tab && reads.get(tab);
  if(!tab || !receipt || receipt.owner!==s || receipt.read.stepId!==ref.readStepId ||
     receipt.read.target!==r.target || tab.source!=="ui://"+r.target+"/pages") return false;
  if(ref.resourceId===ref.browserId) return showPage(s,ref.browserId,ref.page-1);
  const memo=s.assets.find(a=>a.resourceId===ref.resourceId && a.sessionId===s.sessionId);
  if(!memo || memo.origin?.page!==ref.page || memoSource(s,memo)?.tab!==tab) return false;
  s.selected=memo.resourceId;
  return true;
}
export function currentSource(s:Session,r:Request,apps:App[]) {
  const prior=priorMotions.get(r);
  if(r.sequence?.priorStepId!==prior?.stepId || (prior && (s.steps.at(-1)!==r ||
      s.steps.at(-3)!==prior.move || r.target!==prior.appId ||
      s.steps.at(-2)?.stepId!==r.inferenceStepId || !currentMotion(s,apps,prior)))){
    if(r.state==="pending"){
      r.state="expired";
      s.turns.push({by:"assistant",text:msg("scroll.sourceChanged")});
    }
    return false;
  }
  const ref=r.sourceRef;
  const flow=r.workflow;
  if(flow) {
    const targets=appsFor(apps).filter(a=>a.label===flow.label || a.appId===flow.appId);
    // A note switches to its own verified source. Otherwise the same app
    // resource must now point at this workflow's launch, never an older one.
    const tab=flow.appTab && !ref ? appTarget(s) : undefined;
    const lostTab=flow.appTab && !ref && (!tab || tab.resourceId!==flow.appTab.resourceId ||
      tab.appId!==flow.appId || tab.launchStepId!==(flow.launchId??flow.appTab.launchStepId));
    if(lostTab || flow.stopped || r.sessionId!==s.sessionId || s.selected!==flow.selected || s.steps.at(-1)!==r ||
        r.target!==flow.appId || targets.length!==1 || targets[0].label!==flow.label || targets[0].appId!==flow.appId) {
      flow.stopped=true;
      if(r.state==="pending") r.state="expired";
      s.turns.push({by:"assistant",text:msg("scroll.targetChanged")});
      return false;
    }
  }
  if(!ref) return true;
  const now=sourceApp(s,apps);
  if(now && r===s.steps.at(-1) && now.app.appId===r.target && now.app.label===r.toolLabel &&
     ref.resourceId===now.ref.resourceId && ref.browserId===now.ref.browserId &&
     ref.readStepId===now.ref.readStepId && ref.page===now.ref.page) return true;
  if(r.state==="pending") {
    r.state="expired";
    s.turns.push({by:"assistant",text:msg("scroll.materialChanged")});
  }
  return false;
}
