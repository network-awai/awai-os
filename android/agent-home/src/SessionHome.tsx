import {labels,msg,number,setLocale} from "./messages.ts";
import {command} from "./commands.ts";
import {isCurrentLink} from "./web-history.ts";
import {stopReachable} from "./stop-control.ts";
import {firstDifference,revision,resourceTitle} from "./revisions.ts";
import {startReview, finishReview, type Review} from "./agenda.ts";
import {changeSource, describeEvent} from "./changes.ts";
import {bindPlanner,type PlannerState} from "./planner.ts";
import {InferenceStatus} from "./InferenceStatus.tsx";
import {HomeStatus} from "./HomeStatus.tsx";
import {readModelState, type Route, type ModelState, inspect, canRequest, routeRow, describeResult} from "./inference.ts";
import {chooseMaterial,type Material} from "./topic-material.ts";
import {composerRequest, startTopic, topicBundle, trackTopic, type Topic} from "./topic.ts";
import {pauseQuestion,pausedQuestion,canResumeQuestion,resumeQuestion,dismissQuestion} from "./topic.ts";
import {ContextPicker, Quotes, TopicPreview} from "./ContextPicker.tsx";
import {isExchange, selectExchange, contextBundle, preview, compareAnswer, type QuestionBundle, type Citation} from "./context.ts";
import {fetchDocument,webIntent} from "./web.ts";
import {WatchReport,useLauncherWatch} from "./LauncherWatch.tsx";
import {watchRow,readWatch} from "./watch.ts";
import { SavedConversation } from "./SavedConversation.tsx";
import { restore } from "./snapshot.ts";
import { acceptPlanSelection, applyPlan, beginPlan, preparePlan } from "./manimani.ts";
import { useEffect, useLayoutEffect, useRef, useState, useMemo, type TouchEvent } from "react";
import { createClient } from "@osdk/client";
import { OsdkProvider, useOsdkObjects } from "@osdk/react";
import {ConversationSearch} from "./ConversationSearch.tsx";
import {locked,type Landing} from "./lookup.ts";
import {editQuestion,questionEdit,trackQuestion} from "./question-edit.ts";
import {forkAt,forkLanding,forkRow,forkTargets} from "./fork.ts";
import {HomeSessionFork} from "./ontology.ts";
import {appMovementExample,exampleLabel,continueWorkflow,interruptWorkflows} from "./workflow.ts";
import {draftReview,needsModelHelp,submitRoute} from "./draft-review.ts";
import {currentCursor,transcriptCursor,transcriptPage,type TranscriptCursor} from "./transcript.ts";
import {acknowledgeReply,noticeReply,replyDestination,replyPosition,type ReplyAddress} from "./reply-position.ts";
import {actionReviewText,observeChoice,type ReviewSummary} from "./reviews.ts";
import {HomeScreenMovement,HomeScreenSequence} from "./ontology.ts";
import {motionOrigin,sessionTitle} from "./session.ts";
import {HomeReviewSummary} from "./ontology.ts";
import {storeReview,storeReviewPending,workflowStatus,type Workflow} from "./session.ts";
import {prepareSourceAction,sourceExample} from "./source-app.ts";
import {sourceApp,currentSource,returnToSource,appTarget,selectedApp} from "./session.ts";
import {HomeAppTarget} from "./ontology.ts";
import {prepareReadPlan} from "./manimani.ts";
import {appToolLabels, type ProviderTool} from "./app-tools.ts";
import { AgentHome, type HomeActions } from "./AgentHome.tsx";
import { HomeEngine, HOME_OSDK_URL, HOME_ONTOLOGY_RID, type HostSnapshot } from "./engine.ts";
import { HomeActionPlan, HomeSourceAction, HomeWebSource, HomeApp, HomePage, HomeSession, HomeSessionResource, HomeAppTool, HomeSessionCapability, HomeAgendaEvent } from "./ontology.ts";
import {
  askTools, proposeTool, requestDirectRead, browserTarget, matchesBrowser, requestDocument, requestPageNote, leavePageNotes, requestLaunch, blockedApp, readAfterBlock, create,
  answer,
  ask,
  appsFor,
  observe,
  browse,
  deviceRequest, turnResource, openTurnResource, pageBy, requestPages, requestScroll, isScroll, startSequence,
  type DeviceOperation,
  type DevicePort,
  type App,
  type Session,
} from "./session.ts";

// This live book is volatile. A separate explicit native snapshot never carries grants.
// Host refresh and the Android Apps page can remount the React root.
declare global {
  interface Window {
    AwaiSession?: DevicePort;
    awaiPlannerChanged?:()=>void;
    awaiModelState?: (id:string, state:unknown)=>void;
    awaiLaunchResult?: (id:string, pkg:string, state:string)=>string|undefined;
    awaiStoreReview?: (id:string,pkg:string,tool:string,phase:string,position:unknown)=>boolean;
    awaiScreenResult?: (id: string, raw: string | null) => void;
    awaiSequenceProgress?: (id:string,index:number,raw:string|null)=>boolean;
    awaiSequenceContinue?: (id:string,index:number)=>boolean;
    AwaiAppPages?: { supportsEdge?(name:string):boolean; scrollToEdge?(name:string,id:string,edge:"start"|"end"):void;
      supportsSequence?(name:string):boolean; scrollSequence?(name:string,id:string,direction:string,count:number):void;
      stopSequence?(id:string):void; supportsScreenLaunch?(name:string):boolean; supportsScreen?(name: string): boolean; scroll(name:string,id:string,tool:string):void; supports(name: string): boolean; read(name: string, id: string): void };
    awaiPageResult?: (id: string, raw: string | null) => void;
    awaiSessionResult?: (id: string, value: string | null, metadata?:unknown, handoff?:unknown) => void;
  }
}
const book = { items: [create("home-1")], next: 2 };
const row = (q: any) => (q.data ?? []) as Record<string, string>[];
const paths = {
  chat: "M20 11a8 8 0 0 1-8 8H5l1-3a8 8 0 1 1 14-5M9 11h.2m3 0h.2m3 0h.2",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  web: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18",
  file: "M5 3h9l5 5v13H5zM13 3v6h6M9 13h6m-6 4h5",
  arrow: "M12 20V4m-7 7 7-7 7 7",
  close: "M6 6l12 12M6 18 18 6",
  plus: "M5 12h14m-7-7v14",
  log: "M3 12a9 9 0 1 0 3-6L3 9m0-5v5h5m4-2v5l3 2",
  menu: "M4 6h16M4 12h16M4 18h16",
  spark: "M12 3q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9Z",
};
function I({ k }: { k: keyof typeof paths }) {
  return (
    <svg
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[k]} />
    </svg>
  );
}
function SourceChange({session,index,busy,onOpen}:{
  session:Session;index:number;busy:boolean;onOpen:()=>void;
}) {
  const t=session.turns[index];
  const d=t && revision(session,t);
  if (!d) return null;
  const excerpt=firstDifference(d.before.body,d.after.body);
  return <details className="ms-evidence ms-changes" onToggle={e=>{
    if (e.currentTarget.open) e.currentTarget.scrollIntoView({block:"nearest",inline:"nearest"});
  }}>
    <summary>{d.page ? msg("compare.titlePage",{page:d.page}) : msg("compare.title")}</summary>
    {d.partial && <small>{msg("compare.partial")}</small>}
    {d.bodyChanged && excerpt.clipped && <small>{msg("compare.clipped")}</small>}
    <div className="ms-excerpts">
      {([[msg("compare.before"),d.before.title,excerpt.before],[msg("compare.after"),d.after.title,excerpt.after]] as const)
        .map(([label,title,text],i)=><section key={label}>
          <b>{label}</b>
          {d.titleChanged && <small>{title}</small>}
          {d.bodyChanged && <pre>{text || msg("compare.empty")}</pre>}
          <button type="button" disabled={busy} className="ms-ref" onClick={()=>{
            if (busy || book.items[0]!==session || !revision(session,t)) return;
            if (i===0) session.selected=d.fileId;
            else if (!openTurnResource(session,book.items[0],index)) return;
            onOpen();
          }}>{msg(i===0?"compare.openNote":"compare.openPage")}</button>
        </section>)}
    </div>
  </details>;
}
function PlanProgress({session,flow}:{session:Session;flow:Workflow}){
  const {completed,total,state}=workflowStatus(session,flow);
  const down=flow.direction==="down";
  const scroll=flow.goal==="start"?msg("plan.toStart"):flow.goal==="end"?msg("plan.toEnd"):
    flow.goal?msg(down?"plan.downTimes":"plan.upTimes",{count:flow.goal}):msg(down?"plan.down":"plan.up");
  const stages=[...(flow.page?[msg("plan.note",{page:flow.page})]:[]),msg("plan.launch"),scroll];
  return <div className="ms-plan" role="status">
    <strong>{flow.label} · {msg(state==="done"?"plan.done":state==="stopped"?"plan.stopped":state==="running"?"plan.running":"plan.review")}</strong>
    <ol>{stages.map((stage,index)=><li key={stage} data-complete={index<completed}
      aria-current={index===completed && state!=="stopped"?"step":undefined}>
      {index<completed?"✓ ":index+1+". "}{stage}</li>)}</ol>
    <label>{msg("plan.progress",{done:completed,total})}<progress value={completed} max={total}/></label>
  </div>;
}

function ReviewHistory({sessionId}:{sessionId:string}){
  const query=useOsdkObjects(HomeReviewSummary,{pageSize:1024});
  const r=query.data?.find(item=>item.sessionId===sessionId) as unknown as ReviewSummary|undefined;
  if(query.error) return <small>{msg("review.failed")}</small>;
  if(!r) return null;
  const decisions=r.homeApproved+r.homeDeclined+r.generationApproved+r.generationDeclined+r.actionApproved+r.actionDeclined;
  const unknown=r.homeUnknown+r.generationUnknown;
  if(!decisions && !unknown && !r.delegated) return null;
  const pair=(yes:number,no:number,missing=0)=>[
    ...(yes?[msg("review.allowed",{count:yes})]:[]),...(no?[msg("review.declined",{count:no})]:[]),
    ...(missing?[msg("review.missing",{count:missing})]:[])
  ].join(" · ") || msg("review.none");
  return <details className="ms-route">
    <summary>{!decisions && unknown ? msg("review.unknown") :
      msg(unknown>0?"review.countPartial":"review.count",{count:decisions})}</summary>
    <dl>
      <dt>{msg("review.handoff")}</dt><dd>{pair(r.homeApproved,r.homeDeclined,r.homeUnknown)}</dd>
      <dt>{msg("review.generation")}</dt><dd>{pair(r.generationApproved,r.generationDeclined,r.generationUnknown)}</dd>
      <dt>{msg("review.actions")}</dt><dd>{pair(r.actionApproved,r.actionDeclined)}</dd>
      <dt>{msg("review.delegated")}</dt><dd>{msg("count.items",{count:r.delegated})}</dd>
    </dl>
    <p>{msg("review.note")}</p>
    {unknown>0 && <p>{msg("review.unknownNote")}</p>}
  </details>;
}

function Journal({session:s,disabled,onReturn}:{session:Session;disabled:boolean;onReturn:(id:string)=>void}){
  const actions=row(useOsdkObjects(HomeSourceAction,{pageSize:1024}));
  const plans=row(useOsdkObjects(HomeActionPlan,{pageSize:1024}));
  const movements=row(useOsdkObjects(HomeScreenMovement,{pageSize:1024}));
  const sequences=row(useOsdkObjects(HomeScreenSequence,{pageSize:1024}));
  const linked=new Set(actions.filter(a=>a.sessionId===s.sessionId).map(a=>a.stepId));
  return s.steps.map((r) => (
    <div className="ms-record" key={r.stepId}>
      {ops[r.operation]}
      {sequences.some(m=>m.sessionId===s.sessionId && m.stepId===r.stepId && m.priorStepId) &&
        <small>{msg("journal.sameApp",{app:r.toolLabel??""})}</small>}
      {r.workflow && (r.workflow.noteId??r.workflow.launchId)===r.stepId &&
        plans.some(p=>p.sessionId===s.sessionId && p.planId===r.workflow?.planId) &&
        <PlanProgress session={s} flow={r.workflow}/>}
      {r.sourceRef && linked.has(r.stepId) && (
        <button type="button" disabled={disabled} onClick={()=>onReturn(r.stepId)}>
          {msg(r.sourceRef.resourceId===r.sourceRef.browserId?"journal.toPage":"journal.toNote",{page:r.sourceRef.page})}
        </button>
      )}
      {s.citations.filter(c=>c.stepId===r.stepId).map(c=><small key={c.stepId+c.slot}>{c.slot}{msg("gap")}{c.exchangeRole==="none" ? citedKinds[c.kind] : citedRoles[c.exchangeRole]} · {msg(c.excerpt==="true"?"part.some":"part.full")}</small>)}
      {r.sequence && <small>{r.sequence.edge ? msg(r.sequence.edge==="start"?"journal.toStart":"journal.toEnd",{count:r.sequence.confirmed}) :
        msg(r.sequence.direction==="down"?"journal.down":"journal.up",{done:r.sequence.confirmed,total:r.sequence.requested!})}
        {r.sequence.confirmed>0 && " · "+msg("scroll.range",{from:r.sequence.startPx!,to:r.sequence.lastPx!})}</small>}
      {r.sequence && r.sequence.confirmed>0 && <details>
        <summary>{msg("journal.positions")}</summary>
        <ol>{movements.filter(m=>m.sessionId===s.sessionId && m.stepId===r.stepId)
          .sort((a,b)=>Number(a.ordinal)-Number(b.ordinal))
          .map(m=><li key={String(m.movementId)}>{msg("scroll.range",{from:Number(m.beforePx),to:Number(m.afterPx)})}</li>)}</ol>
      </details>}
      {r.retainedTopic && <small>{msg("journal.topicKept")}</small>}
      {actionReviewText(s,r) && <small>{actionReviewText(s,r)}</small>}
      {r.handoff && <small>{msg(r.handoff==="delegated"?"journal.delegated":"journal.reviewed")}</small>}
      {r.inference && <small>{describeResult(r.inference)}</small>}
      <small>
        {r.operation === "observe" ? msg("nav.onDevice") : r.target} · {states[r.state]}
      </small>
    </div>
  ));
}

const branchName=(id:string)=>msg("branch.name",{id:id.replace(/^home-/,"")});
const citedRoles=labels({question:"journal.question",answer:"journal.answer",anchor:"journal.anchor",latest:"journal.exchangeLatest"});
const citedKinds=labels({recent:"journal.recent",turn:"journal.turn",file:"kind.file",browser:"kind.page",exchange:"journal.exchange"});
function History({ onSelect, selected, openReply, blocked }: {
  onSelect: (id: string) => void; selected:string; openReply:(address:ReplyAddress)=>void; blocked:boolean
}) {
  const sessions = row(useOsdkObjects(HomeSession)),
    branches = row(useOsdkObjects(HomeSessionFork)),
    files = row(useOsdkObjects(HomeSessionResource));
  return (
    <>
      {sessions.map((s) => {
        const branch=branches.find(b=>b.sessionId===s.sessionId);
        const count=Number(s.unreadCount);
        const reply=count>0 && s.readRevision ?
          {sessionId:s.sessionId,firstUnread:Number(s.firstUnread),readRevision:s.readRevision}:undefined;
        return (
          <button key={s.sessionId} aria-current={selected === s.sessionId}
            disabled={!!reply && blocked} onClick={() => reply?openReply(reply):onSelect(s.sessionId)}>
            <span>{s.title}</span>
            <small>
              {reply && <strong>{msg("history.replies",{count})}{msg("gap")}</strong>}
              {s.pausedQuestion && <strong>{msg("history.draft")}{msg("gap")}</strong>}
              {branch && msg("history.branch",{branch:branchName(s.sessionId),ordinal:Number(branch.answerOrdinal)})+" · "}
              {s.state === "needs-you" ? msg("history.waiting") : s.savedId ? msg("history.saved") : "Manimani"} ·{" "}
              {msg("history.messages",{count:Number(s.messageCount)})} · {msg("history.tabs",
                {count:files.filter((f) => f.sessionId === s.sessionId).length})}
            </small>
          </button>
        );
      })}
    </>
  );
}
function AvailableOperations({ sessionId }: { sessionId: string }) {
  const query = useOsdkObjects(HomeSessionCapability);
  const rows = row(query).filter((item) => item.sessionId === sessionId);
  return (
    <details className="ms-capabilities">
      <summary>{msg("capability.title")}</summary>
      {query.error && <p role="alert">{msg("capability.failed")}</p>}
      {rows.map((item) => (
        <div className="ms-record" key={item.capabilityId}>
          {item.title}
          <small>
            {item.provider} · {item.readiness === "local"
              ? msg(item.lifetime === "foreground" ? "capability.visible" : "nav.onDevice")
              : item.readiness === "request"
              ? msg(item.consent === "system-picker" ? "capability.pickFile" : item.consent==="explicit-watch" ? "capability.untilStopped" : "capability.eachTime")
              : msg(item.readiness === "paused" ? "capability.paused" : "capability.offline")}
          </small>
        </div>
      ))}
    </details>
  );
}
const states: Record<string, string> = labels({
  "read-requested":"state.readRequested", stopped:"state.stopped", pending:"state.pending", executing:"state.executing",
  expired:"state.expired", superseded:"state.superseded", denied:"state.denied", failed:"state.failed",
  dispatched:"state.dispatched", launching:"state.launching", awaiting:"state.awaiting", foreground:"state.foreground",
  blocked:"state.blocked", unconfirmed:"state.unconfirmed", done:"state.done", unavailable:"state.unavailable",
});
function AppTabStatus({target}:{target:NonNullable<ReturnType<typeof appTarget>>}){
  const query=useOsdkObjects(HomeAppTarget,{pageSize:1024});
  const item=row(query).find(a=>a.resourceId===target.resourceId && a.sessionId===target.sessionId &&
    a.appId===target.appId && a.launchStepId===target.launchStepId && a.state===target.state);
  return <p role="status">{query.error ? msg("tab.statusFailed") : !item ? msg("tab.statusLoading") :
    msg("tab.status",{state:states[item.state]??msg("state.unknown")})}</p>;
}

const ops: Record<string, string> = labels({
  "page-note":"op.pageNote", "page-request":"op.pageRequest", "read-pages":"op.readPages", web:"op.web",
  observe:"op.observe", open:"op.open", save:"op.save", turn:"op.turn", context:"op.context", plan:"op.plan",
  browse:"op.browse", write:"op.write", scroll_to_edge:"op.scrollToEdge", scroll_sequence:"op.scrollSequence",
  launch:"op.launch", scroll_down:"op.scrollDown", scroll_up:"op.scrollUp", close:"op.close",
});
export function SessionHome({ actions, snapshot }: { actions: HomeActions; snapshot: HostSnapshot }) {
  // The device locale decides the language, as in Setup. Set it before any text of this render is built.
  const language = setLocale(snapshot.locale);
  const query = useOsdkObjects(HomeApp,{pageSize:1024}),
    tools = useOsdkObjects(HomeAppTool,{pageSize:4096}),
    sites = row(useOsdkObjects(HomeWebSource)),
    pages = row(useOsdkObjects(HomePage));
  const events = useOsdkObjects(HomeAgendaEvent);
  const schedule = row(events).map(({eventId, title, at}) => ({eventId, title, at}))
    .sort((a, b) => a.at.localeCompare(b.at) || a.eventId.localeCompare(b.eventId));
  const agenda = schedule.map(describeEvent);
  const liveSchedule = useRef<typeof schedule | undefined>(undefined);
  liveSchedule.current = events.error || events.data === undefined ? undefined : schedule;
  const catalog = row(tools);
  const permitted = new Set(catalog.filter(t=>t.name==="open."+t.appId).map(t=>t.appId));
  const apps = appsFor((row(query) as App[]).filter((a) => permitted.has(a.appId)));
  const [rev, render] = useState(0),
    [menu, setMenu] = useState(false),
    [page, setPage] = useState("chat"),
    [log, setLog] = useState(false);
  const [attached,setAttached] = useState<Citation[]>([]);
  const [topic,setTopic]=useState<Topic>();
  const [material,setMaterial]=useState<Material>();
  const citation=!!topic || attached.length>0;
  const composer=useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(book.items[0].draft);
  const [correction,setCorrection]=useState<string>();
  const s = book.items[0],
    asset = s.assets.find((a) => a.resourceId === s.selected);
  const paused=pausedQuestion(s);
  const resumable=paused && canResumeQuestion(s,paused);
  const target=browserTarget(s);
  useLayoutEffect(()=>setCorrection(undefined),[s,asset,target?.page,page,topic,material,attached,draft]);
  // Coming back to the same page does not revive an abandoned request.
  // Invalidate on commit, including switches away and unmount of this Home.
  const selectionVersion=useRef(0);
  const stopStoreReview=useRef<(()=>void)|undefined>(undefined);
  useLayoutEffect(()=>()=>{
    selectionVersion.current++;
    stopStoreReview.current?.();
  },[s,asset,target?.page,page]);
  const source=sourceApp(s,apps);
  const tab=appTarget(s), app=selectedApp(s,apps);
  const follow=target ?? (tab && app ? {...tab,page:undefined} : source && asset?.kind==="file" ?
    {sessionId:s.sessionId,browserId:source.ref.browserId,page:source.ref.page,fileId:asset.resourceId} : undefined);
  const [collapsed,collapse]=useState<typeof follow>();
  const folded=!!collapsed && ("launchStepId" in collapsed
    ? !!app && tab?.sessionId===collapsed.sessionId && tab.resourceId===collapsed.resourceId &&
      tab.launchStepId===collapsed.launchStepId && tab.appId===collapsed.appId
    : "fileId" in collapsed
    ? collapsed.sessionId===s.sessionId && collapsed.fileId===asset?.resourceId && !!source &&
      source.ref.browserId===collapsed.browserId && source.ref.page===collapsed.page
    : matchesBrowser(s,collapsed));
  useEffect(()=>{
    if (collapsed && !folded) collapse(undefined);
  },[collapsed,folded]);
  const refresh = () => render((i) => i + 1);
  const device = window.AwaiSession;
  const monitoring = useLauncherWatch(s.saved);
  const [probe, setProbe]=useState(0);
  const capabilities=useMemo(()=>inspect(device),[device,snapshot,probe]);
  const [observed,setObserved]=useState<{source:Route;modelState:ModelState}>();
  useEffect(()=>{
    if (!device?.checkModel || !canRequest(capabilities) || document.hidden) return;
    const id=crypto.randomUUID();
    const finish=(token:string,state:unknown)=>{
      if (token!==id || window.awaiModelState!==finish) return;
      cleanup();
      if (!document.hidden) setObserved({source:capabilities,modelState:readModelState(state)});
    };
    const timeout=setTimeout(()=>finish(id,"unknown"),5000);
    function cleanup(){
      clearTimeout(timeout);
      if (window.awaiModelState===finish) delete window.awaiModelState;
    }
    window.awaiModelState=finish;
    try {device.checkModel(id);} catch {finish(id,"unknown");}
    return cleanup;
  },[device,capabilities]);
  const route=useMemo(()=>observed?.source===capabilities ?
    {...capabilities,modelState:observed.modelState} : capabilities,[capabilities,observed]);
  const turnAvailable=canRequest(route);
  const recheck=()=>setProbe(n=>n+1);
  useEffect(()=>{
    const visible=()=>{if (!document.hidden) recheck();};
    document.addEventListener("visibilitychange",visible);
    window.addEventListener("focus",visible);
    return ()=>{document.removeEventListener("visibilitychange",visible);window.removeEventListener("focus",visible);};
  },[]);
  const latestApps = useRef(apps);
  latestApps.current = apps;
  const [busy, setBusy] = useState(false);
  const planner=useRef<ReturnType<typeof bindPlanner>>(undefined);
  const [planning,setPlanning]=useState<PlannerState>();
  useLayoutEffect(()=>{
    const binding=turnAvailable ? bindPlanner(device,s.sessionId) : undefined;
    planner.current=binding;
    function read() {
      if (planner.current===binding && book.items[0]===s) setPlanning(binding?.status());
    }
    window.awaiPlannerChanged=read;
    read();
    return ()=>{
      binding?.close();
      if(planner.current===binding) planner.current=undefined;
      if(window.awaiPlannerChanged===read) delete window.awaiPlannerChanged;
    };
  },[device,s,turnAvailable]);
  useEffect(()=>{
    if(!busy) window.awaiPlannerChanged?.();
  },[busy,probe]);
  function changePlanner(revoke:boolean) {
    const binding=planner.current;
    if(!binding || book.items[0]!==s || binding.sessionId!==s.sessionId) return;
    try {
      if(revoke) binding.revoke();
      else if(!busy && turnAvailable) binding.review();
    } catch {binding.close();}
    setPlanning(binding.status());
  }
  const pagesPort = window.AwaiAppPages;
  const pageApps = new Set(catalog.filter(t=>t.name==="read_pages."+t.appId).map(t=>t.appId));
  const screenApps = new Set(catalog.filter(t=>t.name==="scroll_down."+t.appId).map(t=>t.appId));
  const screenLaunchApps=new Set(catalog.filter(t=>t.name==="open."+t.appId && t.screenLaunch==="signed" &&
    !!device?.launchForScreen && screenApps.has(t.appId)).map(t=>t.appId));
  const latestScreenLaunch=useRef(screenLaunchApps);
  latestScreenLaunch.current=screenLaunchApps;
  const sequenceApps=new Set(catalog.filter(t=>t.name==="scroll_sequence."+t.appId).map(t=>t.appId));
  const edgeApps=new Set(catalog.filter(t=>t.name==="scroll_to_edge."+t.appId).map(t=>t.appId));
  const latestEdges=useRef(edgeApps);
  latestEdges.current=edgeApps;
  const latestSequence=useRef(sequenceApps);
  latestSequence.current=sequenceApps;
  const stop=useRef<(()=>void)|null>(null);
  const running=s.steps.find(r=>r.sequence && r.state==="executing");
  const stopButton=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    if (running) stopButton.current?.focus({preventScroll:true});
  },[running]);
  useLayoutEffect(()=>{
    const interrupt=()=>stop.current?.();
    window.addEventListener("blur",interrupt);
    document.addEventListener("visibilitychange",interrupt);
    return ()=>{
      interrupt();
      window.removeEventListener("blur",interrupt);
      document.removeEventListener("visibilitychange",interrupt);
    };
  },[s,asset,page,menu,log,target?.page]);
  function runSequence(stepId:string) {
    const move=s.steps.find(r=>r.stepId===stepId);
    const edge=move?.sequence?.edge;
    const support=edge?latestEdges:latestSequence;
    if (!pagesPort?.stopSequence || !(edge?pagesPort.scrollToEdge:pagesPort.scrollSequence) || busy || stop.current ||
        window.awaiScreenResult || document.hidden || !document.hasFocus()) return;
    const action=startSequence(s,stepId,book.items[0],latestApps.current,support.current);
    if(!action) { refresh();return; }
    const id=crypto.randomUUID();
    const timer=window.setTimeout(()=>finish(id,null),9000);
    let frame:number|undefined,dispatched=false;
    const closeRun=()=>{
      if (stop.current!==interrupt) return;
      stop.current=null;
      if(frame!==undefined) window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      if (window.awaiScreenResult===finish) delete window.awaiScreenResult;
      if (window.awaiSequenceProgress===progress) delete window.awaiSequenceProgress;
      if (window.awaiSequenceContinue===resume) delete window.awaiSequenceContinue;
      try { if(dispatched) pagesPort.stopSequence?.(id); } catch { /* no continuation without a live callback */ }
      setBusy(false);
      refresh();
    };
    const interrupt=()=>{action.stop();closeRun();};
    let next=0;
    const foreground=()=>{
      if (document.hidden || !document.hasFocus() ||
          (move?.sourceRef && !latestReadable.current.has(move.target))) {interrupt();return false;}
      return true;
    };
    const canRelease=()=>{
      if(stop.current!==interrupt || !foreground()) return false;
      if(stopReachable(stopButton.current,stepId)) return true;
      action.stop("control-unavailable");
      closeRun();
      return false;
    };
    const check=(index:number,raw:string|null,final=false)=>foreground() &&
      action.accept(index,raw,book.items[0],latestApps.current,support.current,final);
    function resume(token:string,index:number){
      if(token!==id || !dispatched || !canRelease()) return false;
      const ok=action!.continueAt(index,book.items[0],latestApps.current,support.current);
      if(!ok) closeRun();
      return ok;
    }
    function progress(token:string,index:number,raw:string|null) {
      if(token!==id || !dispatched || stop.current!==interrupt || (index===0 && !canRelease())) return false;
      const ok=check(index,action!.edge || index<action!.count! ? raw : null);
      if (ok) next=index+1;
      if(!ok) closeRun();
      else refresh();
      return ok;
    }
    function finish(token:string,raw:string|null) {
      if(token!==id || stop.current!==interrupt) return;
      check(action!.edge?next:action!.count!,raw,true);
      closeRun();
    }
    stop.current=interrupt;
    window.awaiSequenceProgress=progress;
    window.awaiSequenceContinue=resume;
    window.awaiScreenResult=finish;
    setBusy(true);
    refresh();
    // Give React and the WebView a paint opportunity before the native call.
    frame=window.requestAnimationFrame(()=>{
      frame=window.requestAnimationFrame(()=>{
        if(!canRelease()) return;
        if(!action.canDispatch(book.items[0],latestApps.current,support.current)){interrupt();return;}
        dispatched=true;
        try {
          if(action.edge) pagesPort.scrollToEdge!(action.target,id,action.edge);
          else pagesPort.scrollSequence!(action.target,id,action.direction,action.count!);
        } catch { finish(id,null); }
      });
    });
  }
  const latestScreens=useRef(screenApps);
  latestScreens.current=screenApps;
  const latestReadable=useRef(pageApps);
  latestReadable.current=pageApps;
  function suggest(app:App, operation:ProviderTool) {
    if (busy || !proposeTool(s,book.items[0],apps,{pages:pageApps,screen:screenApps},app,operation)) return;
    if (matchMedia("(max-width:1199px)").matches) s.selected=undefined;
    setLog(false);
    refresh();
  }
  function scrollOnce(stepId:string, target:string, tool:string) {
    if (!pagesPort || busy || !screenApps.has(target)) return;
    const resolve = requestScroll(s, stepId, latestApps.current, book.items[0]);
    if (!resolve) { refresh(); return; }
    setBusy(true);
    const id = crypto.randomUUID();
    const timer = setTimeout(() => receive(id, null), 6000);
    function receive(token:string, raw:string | null) {
      if (id !== token) return;
      clearTimeout(timer);
      if (window.awaiScreenResult === receive) delete window.awaiScreenResult;
      resolve!(raw, book.items[0]);
      setBusy(false);
      refresh();
    }
    window.awaiScreenResult = receive;
    try { pagesPort.scroll(target, id, tool); } catch { receive(id, null); }
    refresh();
  }
  function advance(stepId:string){
    return continueWorkflow(s,book.items[0],stepId,latestApps.current,
      {pages:latestReadable.current,screen:latestScreens.current,screenLaunch:latestScreenLaunch.current,
        sequence:latestSequence.current,edge:latestEdges.current});
  }
  function reviewInStore(stepId:string,id:string) {
    const review=storeReview(s,stepId,id);
    if(!review) return;
    if(window.awaiStoreReview) {review.close();return;}
    const timer=setTimeout(()=>{stopReview();refresh();},30000);
    function stopReview(){
      clearTimeout(timer);
      review!.close();
      if(window.awaiStoreReview===receive) delete window.awaiStoreReview;
      if(stopStoreReview.current===stopReview) stopStoreReview.current=undefined;
    }
    function receive(token:string,pkg:string,tool:string,phase:string,position:unknown){
      const accepted=review!.receive(token,pkg,tool,phase,position,book.items[0],latestApps.current,
        latestScreenLaunch.current.has(pkg) && latestScreens.current.has(pkg) &&
        (!tool.startsWith("batch_") || latestSequence.current.has(pkg)) &&
        (!tool.startsWith("edge_") || latestEdges.current.has(pkg)));
      if(review!.finished) stopReview();
      refresh();
      return accepted;
    }
    stopStoreReview.current=stopReview;
    window.awaiStoreReview=receive;
    return review.tool;
  }
  function launchOnce(stepId:string) {
    if (busy || window.awaiLaunchResult || !device?.launchApp) return;
    const launch=requestLaunch(s,book.items[0],stepId,latestApps.current,screenApps,pagesPort);
    if (!launch) { refresh(); return; }
    const version=selectionVersion.current;
    const timer=setTimeout(()=>{launch.expire();clear();},15000);
    function clear(){
      clearTimeout(timer);
      if (window.awaiLaunchResult===receive) delete window.awaiLaunchResult;
      window.dispatchEvent(new Event("awai-launch-change"));
    }
    function receive(id:string,pkg:string,state:string){
      if (!launch!.receipt(id,pkg,state)) { refresh();return; }
      if(version!==selectionVersion.current) interruptWorkflows(s);
      const next=advance(stepId);
      const tool=next && (state==="store-foreground" || state==="store-sequence-foreground") ? reviewInStore(stepId,id) : undefined;
      clear();
      refresh();
      return tool;
    }
    window.awaiLaunchResult=receive;
    try {
      if (!launch.requireScreenReceipt) device.launchApp(launch.id,launch.target);
      else if (device.launchForScreen && pagesPort?.supportsScreenLaunch?.(launch.target)===true)
        device.launchForScreen(launch.id,launch.target);
      else receive(launch.id,launch.target,"blocked");
    }
    catch { receive(launch.id,launch.target,"failed"); }
    refresh();
  }
  useEffect(()=>{
    window.addEventListener("awai-launch-change",refresh);
    return ()=>window.removeEventListener("awai-launch-change",refresh);
  },[]);
  function readPages(stepId: string, target: string, mode:"launch"|"blocked"|"note"|"direct"="launch") {
    if (!pagesPort || busy || !pageApps.has(target) || book.items[0]!==s) return;
    const resolve = mode==="note" ? requestPageNote(s,book.items[0],stepId,target,latestApps.current,pagesPort)
      : mode==="direct" ? requestDirectRead(s,book.items[0],stepId,target,latestApps.current,pageApps)
      : mode==="blocked" ? readAfterBlock(s,book.items[0],stepId,target,latestApps.current)
      : requestPages(s, stepId, latestApps.current);
    if (!resolve) { refresh(); return; }
    setBusy(true);
    const id = crypto.randomUUID();
    const timer = setTimeout(() => receive(id, null), 12000);
    function receive(token: string, raw: string | null) {
      if (id !== token) return;
      clearTimeout(timer);
      delete window.awaiPageResult;
      if(resolve!(raw, book.items[0], latestApps.current) && mode==="note") advance(stepId);
      setBusy(false);
      refresh();
    }
    window.awaiPageResult = receive;
    try { pagesPort.read(target, id); } catch { receive(id, null); }
    refresh();
  }
  const navigation=useRef<AbortController|null>(null);
  useEffect(()=>()=>{navigation.current?.abort();},[]);
  async function openDocument(url:string,linked=false) {
    if (navigation.current || s!==book.items[0] || (linked && (!asset || !isCurrentLink(s,asset,url)))) return;
    const finish=requestDocument(s,url,linked?asset:undefined);
    const controller=new AbortController();
    navigation.current=controller;
    const timeout=setTimeout(()=>controller.abort(),90000);
    setBusy(true);
    go("chat");
    try {
      const page=await fetchDocument(url,controller.signal);
      finish(book.items[0],controller.signal.aborted?null:page);
    } catch { finish(book.items[0],null); }
    finally {
      clearTimeout(timeout);
      if (navigation.current===controller) {
        navigation.current=null;
        setBusy(false);
        refresh();
      }
    }
  }
  type SourcePlan=Extract<ReturnType<typeof prepareSourceAction>,{prompt:string}>;
  function native(op: DeviceOperation, input = "", options:{
    bundle?:QuestionBundle;review?:Review;readPlan?:ReturnType<typeof prepareReadPlan>;
    sourcePlan?:SourcePlan;retainedTopic?:string;submitted?:string;
  }={}) {
    const {bundle,review,readPlan,sourcePlan,retainedTopic,submitted}=options;
    if (!device || busy) return;
    setBusy(true);
    const selected = s.selected;
    const requestedPage=browserTarget(s);
    const requestedVersion=selectionVersion.current;
    const plan=op==="plan" && !readPlan && !sourcePlan && !review ? preparePlan(input,latestApps.current,screenApps) : undefined;
    const request = deviceRequest(s, op, input, (id) => {
      const prompt=sourcePlan?.prompt??readPlan?.prompt??plan?.prompt;
      if (review) device.request(id, "turn", input);
      else if (prompt!==undefined) {
        const binding=planner.current;
        if (binding && planning?.sessionId===s.sessionId && planning.mode==="active")
          binding.submit(book.items[0].sessionId,id,prompt);
        else device.request(id,"turn",prompt);
      } else device.request(id, op, input);
    },retainedTopic);
    const recordFailure=submitted && !review ? trackQuestion(s,request.record,submitted) : undefined;
    if (review) {
      review.stepId = request.record.stepId;
      if (request.record.state!=="pending") review.status="cancelled";
    }
    const advance=op==="context" && topic && bundle && s.turns.length
      ? trackTopic(topic,request.record,s.turns[s.turns.length-1]) : undefined;
    const uses=op==="context" && bundle ? bundle.uses.map(use=>({...use,stepId:request.record.stepId})) : [];
    s.citations.push(...uses);
    if (request.record.state !== "pending") {
      setBusy(false);
      refresh();
      return;
    }
    const timeout = window.setTimeout(() => receive(request.id, null, {outcome:"timeout"}), 180000);
    function receive(id: string, value: string | null, metadata?:unknown, handoff?:unknown) {
      // resolve() updates the same record. Keep the initial state separate.
      const before=request.record.state;
      if (id!==request.id || before!=="pending") return;
      if (uses[0] && bundle?.expected && value && value.length<=65000)
        value=compareAnswer(uses[0],bundle.expected,value);
      const previousLength=s.turns.length;
      if (!request.resolve(id, value, metadata, handoff)) return;
      recordFailure?.();
      // First generation can load the stored model. Refresh the advisory status
      // independently, never infer a current loaded state from an earlier reply.
      if (request.record.inference && device?.checkModel) recheck();
      if (op==="context" && request.record.state==="done" && bundle) {
        const answer=s.turns.at(-1);
        if (answer?.by==="assistant") answer.quotes=bundle.quotes;
        if (advance) setTopic(current=>advance(book.items[0],current));
      }
      if (review) {
        if (request.record.state!=="done") review.status="cancelled";
        else finishReview(s,book.items[0],review,liveSchedule.current,request.record.stepId,value,request.record.inference);
      }
      const continuous=window.awaiSessionResult===receive && requestedVersion===selectionVersion.current &&
        (!requestedPage || matchesBrowser(s,requestedPage));
      const applicable=op==="plan" && !review && value!==null &&
        acceptPlanSelection(s,book.items[0],request.record,selected,continuous,value,plan?input:undefined);
      if (sourcePlan && applicable && value!==null) {
        const offered=sourcePlan.finish(book.items[0],continuous,request.record.stepId,value,
          latestApps.current,{pages:latestReadable.current,screen:latestScreens.current,screenLaunch:latestScreenLaunch.current,
            edge:latestEdges.current,sequence:latestSequence.current});
        // Keep the composer visible when the plan creates its first app tab
        // or replaces the launch id on the exact tab beside the composer.
        const next=offered && appTarget(s);
        const flow=s.steps.at(-1)?.workflow;
        if(next && flow && flow.planId===request.record.stepId && flow.launchId===next.launchStepId &&
           flow.selected===next.resourceId && flow.appId===next.appId &&
           (!selected || (folded && tab && flow.appTab?.launchStepId===tab.launchStepId &&
             next.resourceId===tab.resourceId && next.appId===tab.appId)))
          collapse({...next,page:undefined});
      }
      if (readPlan && applicable && value!==null) {
        const proposed=readPlan.finish(book.items[0],continuous,
          request.record.stepId,value,latestApps.current,latestReadable.current);
        if (proposed && matchMedia("(max-width:1199px)").matches) s.selected=undefined;
      }
      if (plan && applicable && value !== null) {
        value=plan.resolve(value,latestApps.current);
        if (/^(WEB|LINK)( |$)/.test(value.trim())) {
          const url=webIntent(input,value.trim(),asset?.web?.links);
          if (url && book.items[0]===s && s.selected===selected) {
            clearTimeout(timeout);
            delete window.awaiSessionResult;
            void openDocument(url,value.trim().startsWith("LINK "));
            return;
          }
          s.turns.push({by:"assistant",text:msg("guide.linkUnknown")});
        } else {
          const previous=s.turns.length;
          const route = applyPlan(s, book.items[0], selected, input, value, latestApps.current, screenApps, pageApps,
            latestSequence.current,request.record.stepId,latestEdges.current);
          const reply=s.turns[previous];
          const evidence=request.record.inference;
          if (evidence && reply?.by==="assistant" && reply.text===value.trim()) reply.generatedBy=describeResult(evidence);
          if (route !== "ignored") {
            go(route === "apps" ? "apps" : "chat");
            setLog(route === "history");
            if (route === "pending" && matchMedia("(max-width:1199px)").matches) s.selected = undefined;
          }
        }
      }
      clearTimeout(timeout);
      noticeReply(s,book.items[0],request.record,previousLength);
      if(window.awaiSessionResult===receive) delete window.awaiSessionResult;
      setBusy(false);
      refresh();
    }
    window.awaiSessionResult = receive;
    refresh();
  }
  const sessions = useMemo(
    () =>
      createClient(
        HOME_OSDK_URL,
        HOME_ONTOLOGY_RID,
        async () => "local",
        undefined,
        new HomeEngine({}, book.items, {
          documents: !!device, route, planner:planning, launcher: apps.length > 0, web: true, screen: screenApps.size > 0, pages: pageApps.size > 0, background: monitoring.available,
        },[],s.saved && monitoring.watch?[watchRow(s.saved,monitoring.watch)]:[]).fetch
      ),
    [rev, language, device, route, planning, apps.length, screenApps.size, pageApps.size, monitoring.available, monitoring.watch]
  );
  const transcript = useRef<HTMLDivElement>(null),
    position = useRef<{session: Session; top: number; turns: number} | null>(null),
    start = useRef(0);
  const loaded = query.data !== undefined && tools.data !== undefined;
  // Wait for all three object sets before comparing. A pending agenda query
  // is not an empty calendar. Defer changes during a device turn.
  const ready = loaded && events.data !== undefined && !events.error && !query.error && !tools.error && !busy;
  const signature = JSON.stringify([ready, apps.map(a => [a.appId, a.label]), schedule, s.sessionId, s.watching]);
  useEffect(() => {
    if (ready && book.items[0] === s) {
      const n = s.turns.length;
      // Resume can deliver a new app list before React commits the vault state.
      // Match only pending additions/removals from this saved revision.
      const watch=s.saved && s.watching ? monitoring.reload() : undefined;
      observe(s, apps, schedule, watch ? watch.report : undefined);
      if (n !== s.turns.length) refresh();
    }
  }, [signature]);
  useLayoutEffect(()=>{
    for (const r of s.steps) {
      if(r.workflow && (r.state==="launching" || r.state==="awaiting") && !r.workflow.stopped &&
         r.workflow.selected!==s.selected) {interruptWorkflows(s);refresh();continue;}
      if(!(r.sourceRef || r.workflow || motionOrigin(s,r)) || r.state!=="pending") continue;
      if(!currentSource(s,r,apps)) {refresh();continue;}
      if(((r.sourceRef || r.note) && !pageApps.has(r.target)) ||
         ((isScroll(r) || r.workflow) && !screenApps.has(r.target)) ||
         (r.workflow && !screenLaunchApps.has(r.target)) ||
         ((r.sequence?.edge || typeof r.workflow?.goal==="string") && !edgeApps.has(r.target)) ||
         ((r.sequence?.requested || typeof r.workflow?.goal==="number") && !sequenceApps.has(r.target))) {
        r.state="unavailable";
        s.turns.push({by:"assistant",text:msg("guide.supportChanged")});
        refresh();
      }
    }
  });
  const pending = s.steps.filter((r) => r.state === "pending" && (r.operation === "launch" || r.operation === "page-request" || r.note || isScroll(r)));
  const activeFlow=s.steps.findLast(r=>r.workflow)?.workflow;
  const reviewing=!!activeFlow && pending.some(r=>r.workflow===activeFlow);
  const reportId = monitoring.watch && monitoring.watch.report?.reportId;
  // The Android host detaches and reattaches the same React tree on resume.
  // Restore only this thread's scroll box. A new turn still reveals its confirmation.
  function rememberScroll(node: HTMLDivElement) {
    if (node.isConnected && node.clientHeight)
      position.current = {session:s, top:node.scrollTop, turns:s.turns.length};
  }
  useLayoutEffect(() => {
    const node = transcript.current;
    const prior = position.current;
    if (node && prior?.session === s && prior.turns === s.turns.length) node.scrollTop = prior.top;
  }, [actions, s]);
  useLayoutEffect(() => {
    const node = transcript.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    rememberScroll(node);
  // A scroll proposal adds a step without adding an assistant message.
  }, [s, s.turns.length, page, reportId, pending.at(-1)?.stepId]);
  const [landing,land]=useState<Landing>();
  const match=landing?.session===s && page==="chat" ? landing : undefined;
  const [cursor,setCursor]=useState<TranscriptCursor>();
  const reading=currentCursor(s,cursor);
  const history=transcriptPage(s,reading?.ordinal);
  const jumpTarget=useRef<HTMLParagraphElement>(null);
  // A screen reader reads a live region as a whole when it appears, and no key interrupts it. Only an answer to
  // something asked while this chat is open is live; the page itself and the older turns are read with the reader's keys.
  // The page has no role "log" either: Android's WebView announces that role even with aria-live="off".
  const opened=useRef({session:s,turns:s.turns.length});
  if(opened.current.session!==s) opened.current={session:s,turns:s.turns.length};
  const asked=s.turns.findIndex((t,i)=>i>=opened.current.turns && t.by==="me");
  const navigating=busy || locked(s);
  function jumpTo(ordinal:number,focus:"first"|"last"){
    if(book.items[0]!==s || busy || locked(s) || history.total!==s.turns.length) return;
    land(undefined);
    setCursor(transcriptCursor(s,ordinal,focus));
  }
  useLayoutEffect(()=>{
    if(!reading || reading.focus==="match" || !jumpTarget.current) return;
    const node=jumpTarget.current;
    const reply=typeof reading.focus==="object"?reading.focus:undefined;
    if(reply && (document.hidden || replyDestination(book.items,reply)!==book.items[0])) return;
    node.focus({preventScroll:true});
    if(reading.focus==="last" && transcript.current) transcript.current.scrollTop=transcript.current.scrollHeight;
    else node.scrollIntoView({block:reply?"center":"start",inline:"nearest"});
    if(transcript.current) rememberScroll(transcript.current);
    if(reply && document.activeElement===node && !document.hidden && acknowledgeReply(book.items,reply)) refresh();
  },[reading]);
  const panelTitle=useRef<HTMLElement>(null);
  const webHeading=useRef<HTMLHeadingElement>(null);
  const focusVisit=useRef<string|undefined>(undefined);
  function changeWebPage(offset:-1|1){
    if(busy || s!==book.items[0] || !target || !matchesBrowser(s,target) || !pageBy(s,offset)) return;
    focusVisit.current=s.selected;
    refresh();
  }
  useLayoutEffect(()=>{
    if(focusVisit.current && focusVisit.current===asset?.resourceId && asset.web) {
      webHeading.current?.focus();
      webHeading.current?.scrollIntoView({block:"nearest"});
    }
    focusVisit.current=undefined;
  },[s,asset]);
  function highlight(text:string) {
    if(!match) return text;
    return <>{text.slice(0,match.start)}<mark tabIndex={-1} className="ms-found">
      {text.slice(match.start,match.end)}</mark>{text.slice(match.end)}</>;
  }
  // Run after the normal scroll-to-latest effect. Opening a hit never sends a
  // message, replays a tool or adds any of the search text to the composer.
  useLayoutEffect(()=>{
    if(!match) return;
    const item=match.resourceId ? panelTitle.current : transcript.current?.querySelector<HTMLElement>(".ms-found");
    if(!item) return;
    item.focus({preventScroll:true});
    if(match.resourceId) {
      // The tab heading is sticky even when its document is scrolled.
      const panel=item.closest("article");
      if(panel) panel.scrollTop=0;
    } else item.scrollIntoView({block:"center",inline:"nearest"});
    if(transcript.current) rememberScroll(transcript.current);
  },[match]);
  function close() {
    navigation.current?.abort();
    collapse(undefined);
    s.selected = undefined;
    setLog(false);
    setMenu(false);
    refresh();
  }
  function go(newPage: string) {
    land(undefined);
    setCursor(undefined);
    if (newPage!=="chat") navigation.current?.abort();
    setPage(newPage);
    setMenu(false);
    setLog(false);
  }
  useEffect(() => {
    const w = window as any;
    const back = () => {
      if (stopStoreReview.current) {stopStoreReview.current();refresh();return true;}
      if (stop.current) {stop.current();return true;}
      if (document.querySelector(".ms-picker[open]")) {
        document.querySelector<HTMLDialogElement>(".ms-picker[open]")?.close();
        return true;
      }
      if (page === "apps") {
        go("chat");
        return true;
      }
      if (menu || log || asset) {
        close();
        return true;
      }

      return false;
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") back();
    };
    w.awaiSessionBack = back;
    w.awaiSessionHome = () => {stopStoreReview.current?.();stop.current?.();go("chat");};
    window.addEventListener("keydown", key);
    return () => {
      delete w.awaiSessionBack;
      delete w.awaiSessionHome;
      window.removeEventListener("keydown", key);
    };
  });
  const forkFocus=useRef<Session|undefined>(undefined);
  useLayoutEffect(()=>{
    if(forkFocus.current===s) composer.current?.focus();
    forkFocus.current=undefined;
  },[s]);
  const branch=forkRow(book.items,s);
  const branches=forkTargets(book.items,s);
  const branchBusy=busy || locked(s) || !!attached.length || !!material;
  const editable=questionEdit(s);
  function branchHere(i:number,answer:Session["turns"][number]){
    if(branchBusy) return;
    const child=forkAt(book.items,s,i,answer,"home-"+book.next);
    if(!child) return;
    book.next++;
    book.items.push(child);
    forkFocus.current=child;
    select(child.sessionId);
    if(turnAvailable) setTopic(startTopic(book.items[0],child,i));
  }
  function showBranch(child:Session){
    if(branchBusy) return;
    const target=forkLanding(book.items,s,child);
    if(target) select(target.session.sessionId,target,true);
  }
  function select(id?: string, destination?:Landing, keepSidePanel=false) {
    const next = id ? book.items.find((a) => a.sessionId === id) : create("home-" + book.next++);
    if (!next || (destination && (destination.session!==next || busy || running || pending.length))) return;
    if (next!==s) {stop.current?.();planner.current?.close();interruptWorkflows(s);}
    if (next!==s && s.review?.status==="requested") s.review.status="stale";
    if (next!==s) {
      pauseQuestion(s,{topic,material,attached});
      collapse(undefined);leavePageNotes(s);navigation.current?.abort();
      setAttached([]);setTopic(undefined);setMaterial(undefined);
    }
    if (next !== s)
      for (const r of s.steps) if (r.state === "pending") answer(s, r.stepId, false, apps, actions.launch);
    // A restored full-width tab must not hide a new report. Its tab is still available.
    if (!destination && next.saved && monitoring.updates && matchMedia("(max-width:1199px)").matches) {
      const raw=window.AwaiHomeVault?.watchState?.(next.saved.savedId,next.saved.revision);
      const watch=readWatch(raw??null);
      if (watch && watch.report) next.selected=undefined;
    }
    book.items = [next, ...book.items.filter((a) => a !== next)];
    setDraft(next.draft);
    go("chat");
    if(destination){
      collapse(undefined);
      if(!keepSidePanel || matchMedia("(max-width:1199px)").matches) next.selected=destination.resourceId;
      land(destination);
      const {kind,ordinal}=destination.location;
      if(kind==="me" || kind==="assistant") setCursor(transcriptCursor(next,ordinal,"match"));
    }
    refresh();
  }
  function openReply(address:ReplyAddress){
    if(busy || document.hidden || book.items[0]!==s) return;
    const next=replyDestination(book.items,address);
    if(!next) return;
    const cursor=transcriptCursor(next,address.firstUnread,address);
    if(!cursor) return;
    // Keep the tab in its session, but never obscure the answer on a phone.
    if(matchMedia("(max-width:1199px)").matches) next.selected=undefined;
    select(next.sessionId);
    setCursor(cursor);
  }
  function send(text: string, app?: App, origin:"composer"|"shortcut"="shortcut") {
    if (!text.trim() || busy) return;
    if (!app && /^(アプリ画面|アプリの画面|ホームのアプリ)を(開いて|表示)/.test(text.trim())) {
      s.turns.push({ by: "me", text }, { by: "assistant", text: msg("guide.appsShown") });
      if(origin==="composer"){s.draft="";setDraft("");}
      go("apps");
      refresh();
      return;
    }
    const result = ask(s, text, apps, agenda, app, origin);
    if (result === false && turnAvailable) native("turn", text.trim());
    else if (result === false)
      s.turns.push({
        by: "assistant",
        text: msg("guide.offline"),
      });
    setDraft(s.draft);
    if (
      result &&
      typeof result === "object" &&
      result.state === "pending" &&
      matchMedia("(max-width:1199px)").matches
    )
      s.selected = undefined;
    setLog(false);
    refresh();
  }
  function swipe(e: TouchEvent) {
    if (!matchMedia("(max-width:839px)").matches || asset || log) return;
    const d = e.changedTouches[0].clientX - start.current;
    if (Math.abs(d) > 82) {
      if (menu || page === "apps") {
        setMenu(false);
        go("chat");
      } else if (d > 0) setMenu(true);
      else go("apps");
    }
  }

  useEffect(() => {
    if (!pending.length) return;
    const id = setTimeout(() => {
      for (const r of pending)
        if (r.expiresAt && r.expiresAt <= Date.now()) answer(s, r.stepId, false, apps, actions.launch);
      refresh();
    }, Math.max(0, Math.min(...pending.map(r => r.expiresAt ?? Date.now())) - Date.now()) + 20);
    return () => clearTimeout(id);
  }, [s.sessionId, pending.length, pending.at(-1)?.stepId]);
  function prepareQuestion(text:string) {
    return topic ? topicBundle(s,topic,text,material) : contextBundle(s,attached,text);
  }
  const quoted = citation && prepareQuestion(draft.trim() || "?");
  const stale = !!citation && (!turnAvailable || !quoted);
  const available={pages:pageApps,screen:screenApps,screenLaunch:screenLaunchApps,edge:edgeApps,sequence:sequenceApps};
  const example=folded && app && turnAvailable && device?.launchApp && loaded && !busy && !citation &&
    !draft && !pending.length && book.items[0]===s ? appMovementExample(s,apps,available) : undefined;
  const hint=loaded && !busy && !running && !citation && !paused && book.items[0]===s
    ? draftReview(s,draft,apps,available,{planner:planning,route},!!device?.launchApp,asset) : undefined;
  const actionReady=!!topic && !busy && loaded && !!composerRequest(book.items[0],s,draft,attached,topic,"action",material);
  const modelHelp=loaded && !busy && !running && !paused && !stale && !correction && !pending.length &&
    book.items[0]===s && needsModelHelp(s,draft,route,apps,available,!!device?.launchApp,citation,asset);
  const describedBy=paused?"ms-paused-question":
    [correction || hint ? "ms-handoff-hint" : "",modelHelp ? "ms-model-help" : ""].filter(Boolean).join(" ") || undefined;
  function showModelHelp() {
    const panel=transcript.current?.querySelector<HTMLDetailsElement>("details.ms-route");
    if(!panel || book.items[0]!==s) return;
    panel.open=true;
    panel.querySelector("summary")?.focus({preventScroll:true});
    panel.scrollIntoView({block:"start"});
  }
  function submitMessage(intent:"send"|"action") {
    if (busy || !loaded || paused) return;
    const message=composerRequest(book.items[0],s,draft,attached,topic,intent,material);
    if (!message) return;
    setCorrection(undefined);
    const {input}=message;
    if (message.kind==="question") {
      if (!turnAvailable) return;
      beginPlan(s,input);
      native("context",message.payload.prompt,{bundle:message.payload,submitted:input});
      setAttached([]);
      setMaterial(undefined);
      setDraft("");
      setLog(false);
      refresh();
      return;
    }
    const plan=(read?:ReturnType<typeof prepareReadPlan>,source?:SourcePlan)=>
      native("plan",input,{readPlan:read,sourcePlan:source,retainedTopic:message.retainedTopic,submitted:input});
    const request=submitRoute(s,input,apps,available,turnAvailable,!!device?.launchApp,asset);
    if(request.kind==="correction"){
      setCorrection(request.text);
      composer.current?.focus();
      return;
    }
    if(request.kind==="action") {
      plan(undefined,request.action);
      setDraft("");
      setLog(false);
      refresh();
      return;
    }
    if (request.kind==="read") {
      beginPlan(s,input);
      plan(request.read);
      setDraft("");
      setLog(false);
      refresh();
      return;
    }
    if (request.kind==="tools") {
      if(!askTools(s,book.items[0],input,apps,available)) return;
      if (matchMedia("(max-width:1199px)").matches && s.steps.at(-1)?.operation==="page-request")
        s.selected=undefined;
      setDraft("");
      setLog(false);
      refresh();
      return;
    }
    if (request.kind==="changes") { send(input,undefined,"composer"); return; }
    const {local}=request;
    if (local && !turnAvailable) {
      beginPlan(s,input); setDraft(""); void openDocument(local,!/https?:\/\//i.test(input));
    } else if (turnAvailable) {
      beginPlan(s, input);
      plan();
      setDraft("");
      setLog(false);
      refresh();
    } else send(input,undefined,"composer");
  }
  const model=apps.find(a=>a.appId==="network.awai.murakumo");
  const blocked = blockedApp(s,apps);
  const compared = asset?.origin ? s.turns.findLastIndex(t=>t.priorMemo &&
    t.ref===asset.origin?.browserId && t.page===asset.origin?.page) : -1;
  const showSource = () => { collapse(undefined); setLog(false); refresh(); };
  const provider = apps.find((a) => a.appId === "network.itonami.app");
  // Only a direct choice enters the review count. answer() also runs on
  // expiry and session change, so its state cannot establish user intent.
  function choice(r:Session["steps"][number],allow:boolean,read=false){
    return (e:{isTrusted:boolean})=>{
      if(e.isTrusted) observeChoice(s,book.items[0],r,allow?"approved":"declined",
        read?"read":isScroll(r)?"scroll":r.operation==="launch"?"launch":"read");
    };
  }
  const unread=book.items.reduce((count,item)=>count+replyPosition(item).unreadCount,0);
  return (
    <div className="ms" onTouchStart={(e) => (start.current = e.touches[0].clientX)} onTouchEnd={swipe}>
      <span className="ah-sr" role="status">{unread>0?msg("nav.unread",{count:unread}):""}</span>
      <nav aria-label="Awai Home">
        <strong>営</strong>
        <button
          aria-pressed={page === "chat" && !menu}
          onClick={() => {
            go("chat");
            close();
          }}
        >
          <I k="chat" />
          {pages.find((p) => p.pageId === "chat")?.title ?? msg("nav.chat")}
        </button>
        <button aria-pressed={page === "apps"} onClick={() => go("apps")}>
          <I k="grid" />
          {msg("nav.apps")}
        </button>
        <button
          className="ms-mobile"
          onClick={() => {
            go("chat");
            setMenu(!menu);
          }}
        >
          <I k="menu" />
          {msg(monitoring.updates || unread>0 ? "nav.historyNew" : "nav.history")}
        </button>
        <button className="ms-settings" onClick={actions.openSettings}>
          {msg("nav.settings")}
        </button>
      </nav>
      <aside className={menu ? "ms-open" : ""}>
        <h3>BOT</h3>
        <button className="ms-bot" onClick={() => go("chat")}>
          <b>M</b>
          <span>
            Manimani<small>{msg(turnAvailable ? "nav.connected" : "nav.guide")}</small>
          </span>
          <i data-reply={turnAvailable ? routeRow(s,route).lastReply : "offline"} />
        </button>
        <h3>{msg("nav.sessions")}</h3>
        <button className="ms-new" onClick={() => select()}>
          <I k="plus" />
          {msg("nav.new")}
        </button>
        <ConversationSearch key={s.sessionId+"-"+page+"-"+menu} items={book.items}
          disabled={busy || !!running || !!pending.length}
          reopen={(matches,hit)=>{
            if(!window.AwaiHomeVault || book.items[0]!==s || busy || running || pending.length) return false;
            const target=matches.land(window.AwaiHomeVault,book.items,hit,"home-"+book.next);
            if(!target) return false;
            book.next++;
            book.items.push(target.session);
            select(target.session.sessionId,target);
            return true;
          }}
          open={target=>select(target.session.sessionId,target,!target.resourceId)}>
          <div className="ms-history">
            <OsdkProvider client={sessions}>
              <History selected={s.sessionId} onSelect={select} openReply={openReply} blocked={navigating} />
            </OsdkProvider>
          </div>
        </ConversationSearch>
        <label>
          <input
            type="checkbox"
            aria-label={msg("nav.watch")} // WebView leaves a name out that comes from a wrapping label
            checked={s.watching}
            onChange={() => {
              s.watching = !s.watching;
              if (!s.watching) delete s.review;
              refresh();
            }}
          />{" "}
          {msg("nav.watch")}
        </label>
        <SavedConversation status={monitoring} key={s.sessionId} session={s} busy={busy} changed={refresh}
          forget={id => {
            for (const item of book.items) if (item.saved?.savedId === id) delete item.saved;
            refresh();
          }}
          reopen={(ref,raw) => {
            const live = book.items.find(item => item.saved?.savedId === ref.savedId);
            if (live) { select(live.sessionId); return true; }
            const restored = restore(raw, "home-" + book.next++);
            if (!restored) return false;
            restored.saved = {savedId:ref.savedId, revision:ref.revision};
            book.items.push(restored);
            select(restored.sessionId);
            return true;
          }} />
        <small>{msg("nav.volatile")}</small>
      </aside>
      {page === "apps" ? (
        <div className="ms-apps">
          <AgentHome actions={actions} pcHint={Boolean(snapshot.isPC)}
            is24HourHint={snapshot.is24Hour===undefined ? undefined : String(snapshot.is24Hour)} />
        </div>
      ) : (
        <main>
          <header>
            <strong>Manimani</strong>
            <span>{msg(turnAvailable ? "brand.itonami" : "nav.onDevice")}</span>
            <div />
            {provider && <button onClick={() => send(msg("request.openItonami"), provider)}>{msg("nav.openItonami")}</button>}
            <button
              onClick={() => {
                selectionVersion.current++;
                setLog(!log);
                s.selected = undefined;
                refresh();
              }}
            >
              <I k="log" />
              {msg("nav.log")}
            </button>
          </header>
          <div className="ms-body">
            <section className="ms-thread">
              <div className="ms-scroll" ref={transcript} onScroll={event=>rememberScroll(event.currentTarget)}
                role="region" aria-label={msg("nav.chat")}>
                <div className="ms-inner">
                  <div className="ms-mark">
                    <I k="spark" />
                  </div>
                  <h1>{match?.location.kind==="title" ? highlight(sessionTitle(s)) : s.turns.some((t) => t.by === "me") ? sessionTitle(s) : msg("nav.question")}</h1>
                  {device && <OsdkProvider client={sessions}>
                    <InferenceStatus sessionId={s.sessionId} busy={busy} recheck={recheck} changePlanner={changePlanner}
                      store={actions.openStore} settings={actions.openSettings}
                      model={model ? ()=>send(msg("request.openApp",{app:"Murakumo"}),model) : undefined}/>
                  </OsdkProvider>}
                  <HomeStatus openStore={actions.openStore} />
                  {query.error || tools.error ? (
                    <p role="alert">
                      {msg("thread.appsFailed")}<button onClick={() => go("apps")}>{msg("thread.toApps")}</button>
                    </p>
                  ) : !loaded ? (
                    <p>{msg("thread.checking")}</p>
                  ) : null}
                  {(history.older || history.newer) && <nav className="ms-reply-options" aria-label={msg("thread.history")}>
                    {history.older && <button type="button" className="ms-ref" disabled={navigating}
                      onClick={()=>jumpTo(history.start,"first")}>{msg("thread.earlier")}</button>}
                    {history.newer && <button type="button" className="ms-ref" disabled={navigating}
                      onClick={()=>jumpTo(history.total,"last")}>{msg("thread.latest")}</button>}
                    <small>{msg("thread.range",{total:history.total,from:history.start+1,to:history.end})}</small>
                  </nav>}
                  {s.turns.slice(history.start,history.end).map((t, offset) => {
                    const i=history.start+offset;
                    const jump=typeof reading?.focus==="object" ? i+1===reading.ordinal :
                      reading?.focus==="first"?i===history.start:reading?.focus==="last" && i===history.end-1;
                    const a = turnResource(s,i);
                    const review = s.review;
                    return (
                      <div key={s.sessionId+"-"+i} className={"ms-line " + t.by}>
                        {t.by === "assistant" && <strong>Manimani</strong>}
                        <p ref={jump?jumpTarget:undefined} tabIndex={jump?-1:undefined}
                          aria-live={!reading && t.by==="assistant" && asked>=0 && i>asked ? "polite" : undefined}>
                          {match?.location.kind===t.by && match.location.ordinal===i+1 ? highlight(t.text) : t.text}
                        </p>
                        {t.priorMemo && <SourceChange session={s} index={i} busy={busy} onOpen={showSource}/>}
                        {t.generatedBy && <small className="ms-origin">{t.generatedBy}</small>}
                        {editable?.resultOrdinal===i+1 && (
                          <div className="ms-reply-options">
                            <button type="button" className="ms-ref" disabled={branchBusy || !!topic || !!draft}
                              onClick={()=>{
                                if(branchBusy || topic || draft || !editQuestion(book.items[0],s,editable)) return;
                                setCorrection(undefined);
                                setDraft(s.draft);
                                composer.current?.focus();
                              }}>{msg("thread.edit")}</button>
                            <small>{msg(draft?"thread.editDraft":topic || attached.length || material
                              ?"thread.editTopic":"thread.editNote")}</small>
                          </div>
                        )}
                        {t.quotes && <details className="ms-evidence" onToggle={e=>{
                          const panel=e.currentTarget;
                          if (panel.open) panel.scrollIntoView({block:"nearest",inline:"nearest"});
                        }}>
                          <summary>{msg("thread.evidence",{count:t.quotes.length})}</summary>
                          <Quotes items={t.quotes}/>
                        </details>}
                        {isExchange(s,i) && (
                          <div className="ms-reply-options">
                            {turnAvailable && <>
                            <button type="button" className="ms-ref" disabled={busy || citation}
                              aria-label={msg("thread.continueLabel",{from:i,to:i+1})}
                              onClick={()=>{
                                if (busy || citation) return;
                                const next=startTopic(book.items[0],s,i);
                                if (!next || !dismissQuestion(book.items[0],s,paused)) return;
                                setTopic(next);
                                if(paused) refresh();
                                composer.current?.focus();
                              }}>{msg("thread.continue")}</button>
                            <button type="button" className="ms-ref" disabled={busy || citation}
                              aria-label={msg("thread.quoteOnceLabel",{from:i,to:i+1})}
                              onClick={()=>{
                                if (busy || citation) return;
                                const pair=selectExchange(book.items[0],s,i,attached);
                                if (!pair || !dismissQuestion(book.items[0],s,paused)) return;
                                setAttached(pair);
                                if(paused) refresh();
                                composer.current?.focus();
                              }}>{msg("thread.quoteOnce")}</button>
                            </>}
                            <button type="button" className="ms-ref" disabled={branchBusy}
                              aria-label={msg("thread.forkLabel",{ordinal:i+1})}
                              onClick={()=>branchHere(i,t)}>{msg("thread.fork")}</button>
                            {branches.get(i+1)?.map(child=>(
                              <button type="button" key={child.sessionId} className="ms-ref"
                                disabled={branchBusy || locked(child)}
                                aria-label={msg("thread.openBranchLabel",{branch:branchName(child.sessionId),ordinal:i+1})}
                                onClick={()=>showBranch(child)}>{msg("thread.openBranch",{branch:branchName(child.sessionId)})}</button>
                            ))}
                          </div>
                        )}
                        {branch?.answerOrdinal===i+1 && <div className="ms-fork">
                          <small>{msg("thread.forkNote")}</small>
                          <button type="button" className="ms-ref" disabled={branchBusy || !forkLanding(book.items,s,s)}
                            onClick={()=>showBranch(s)}>{msg("thread.forkBack")}</button>
                        </div>}
                        {a && (
                          <button
                            type="button" className="ms-ref" disabled={busy}
                            onClick={() => {
                              if (busy || !openTurnResource(s,book.items[0],i)) return;
                              navigation.current?.abort();
                              collapse(undefined);
                              setLog(false);
                              refresh();
                            }}
                          >
                            <I k={a.kind === "browser" ? "web" : a.kind === "file" ? "file" : "grid"} />
                            {a.title}
                          </button>
                        )}
                        {review?.status==="offered" && t.ref===review.sourceId && turnAvailable && (
                          <div>
                            <small>{msg("thread.rescheduleNote")}</small>
                            <button type="button" className="ms-ref ms-propose-time" disabled={busy || !ready || !s.watching}
                              onClick={()=>{
                                if (busy || !device || !ready || !turnAvailable) return;
                                const prompt=startReview(s,book.items[0],review,liveSchedule.current);
                                if (prompt) native("plan",prompt,{review});
                              }}>{msg("thread.reschedule")}</button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {history.newer && <div className="ms-reply-options">
                    <button type="button" className="ms-ref" disabled={navigating}
                      onClick={()=>jumpTo(history.end+1,"first")}>{msg("thread.next")}</button>
                    <button type="button" className="ms-ref" disabled={navigating}
                      onClick={()=>jumpTo(history.total,"last")}>{msg("thread.latest")}</button>
                  </div>}
                  {!s.turns.some((t) => t.by === "me") && loaded && (
                    <div className="ms-chips">
                      <button onClick={() => send(msg("request.browseApps"))}>
                        <I k="web" />
                        {msg("thread.browseApps")}
                      </button>
                      <button onClick={() => send(msg("request.saveApps"))}>
                        <I k="file" />
                        {msg("thread.saveApps")}
                      </button>
                      <button onClick={() => send(msg("request.checkAgenda"))}>
                        <I k="log" />
                        {msg("thread.agenda")}
                      </button>
                    </div>
                  )}
                  <WatchReport status={monitoring} apps={apps} inspect={id=>{
                    if (busy || !apps.some(a=>a.appId===id)) return;
                    browse(s,apps,id);
                    setLog(false);
                    refresh();
                  }} />
                  {!s.turns.some(t=>t.by==="me") && <details className="ms-sites">
                    <summary>{msg("thread.web")}</summary>
                    <small>{msg("thread.webNote")}</small>
                    {sites.map(site=><button key={site.service} disabled={busy}
                      onClick={()=>void openDocument(site.origin+site.prefix+site.start)}>
                      {site.label}<small>{site.origin}</small>
                    </button>)}
                  </details>}
                  {blocked && !pending.length && pageApps.has(blocked.target) && (
                    <div className="ms-confirm">
                      <strong>{msg("confirm.readTitle")}</strong>
                      <p>{msg("confirm.readNote",{id:blocked.target})}</p>
                      <button type="button" className="ms-read-after-block" disabled={busy} onClickCapture={choice(blocked,true,true)}
                        onClick={()=>readPages(blocked.stepId,blocked.target,"blocked")}>{msg("confirm.readHere")}</button>
                    </div>
                  )}
                  {activeFlow && (reviewing || s.steps.at(-1)?.workflow===activeFlow ||
                     workflowStatus(s,activeFlow).state==="running") &&
                    <PlanProgress session={s} flow={activeFlow}/>}
                  {pending.map((r) => r.note ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{msg("confirm.noteTitle",{app:r.note.label,page:r.note.page})}</strong>
                      <p>{msg("confirm.noteNote",{id:r.target})}</p>
                      <button type="button" onClickCapture={choice(r,false)} onClick={() => {answer(s,r.stepId,false,apps,actions.launch);refresh();}}>{msg("action.stopAsking")}</button>
                      <button type="button" className="ms-read-note" onClickCapture={choice(r,true)} disabled={busy || !pageApps.has(r.target)}
                        onClick={()=>readPages(r.stepId,r.target,"note")}>{msg("confirm.noteDo")}</button>
                    </div>
                  ) : r.operation==="page-request" ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{msg("confirm.pagesTitle",{app:r.toolLabel??""})}</strong>
                      <p>{msg("confirm.pagesNote",{id:r.target})}</p>
                      <button type="button" onClickCapture={choice(r,false)} onClick={()=>{answer(s,r.stepId,false,apps,actions.launch);refresh();}}>{msg("action.stopAsking")}</button>
                      <button type="button" onClickCapture={choice(r,true)} disabled={busy || !pageApps.has(r.target)}
                        onClick={()=>readPages(r.stepId,r.target,"direct")}>{msg("confirm.pagesDo")}</button>
                    </div>
                  ) : storeReviewPending(r) ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{msg("confirm.storeTitle")}</strong>
                      <button type="button" aria-label={msg("confirm.storeCancel")} onClickCapture={choice(r,false)}
                        onClick={()=>{stopStoreReview.current?.();refresh();}}>{msg("action.stopAsking")}</button>
                    </div>
                  ) : r.sequence ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{r.sequence.edge
                        ? msg(r.sequence.edge==="start"?"confirm.edgeStart":"confirm.edgeEnd",{app:r.toolLabel??""})
                        : msg(r.sequence.direction==="down"?"confirm.downTimes":"confirm.upTimes",{app:r.toolLabel??"",count:r.sequence.requested!})}</strong>
                      {r.sourceRef && <p>{msg(r.sourceRef.browserId===r.sourceRef.resourceId?"confirm.sourcePage":"confirm.sourceNote",{page:r.sourceRef.page})}</p>}
                      {motionOrigin(s,r) && <p>{msg("confirm.sameApp")}</p>}
                      <p>{msg("confirm.sequenceNote",{id:r.target})}</p>
                      <button type="button" onClickCapture={choice(r,false)} onClick={()=>{answer(s,r.stepId,false,apps,actions.launch);refresh();}}>{msg("action.stopAsking")}</button>
                      <button type="button" onClickCapture={choice(r,true)} disabled={busy || !(r.sequence.edge?edgeApps:sequenceApps).has(r.target)}
                        onClick={()=>runSequence(r.stepId)}>{msg("confirm.sequenceDo")}</button>
                    </div>
                  ) : isScroll(r) ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{msg(r.operation === "scroll_down" ? "confirm.down" : "confirm.up",{app:apps.find(a => a.appId === r.target)?.label ?? ""})}</strong>
                      <p>{msg("confirm.scrollNote",{id:r.target})}</p>
                      <button type="button" onClickCapture={choice(r,false)} onClick={() => { answer(s, r.stepId, false, apps, actions.launch); refresh(); }}>{msg("action.stopAsking")}</button>
                      <button type="button" onClickCapture={choice(r,true)} disabled={busy || !screenApps.has(r.target)} className="ms-scroll-once"
                        onClick={() => scrollOnce(r.stepId, r.target, r.operation)}>{msg("confirm.scrollDo")}</button>
                    </div>
                  ) : (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{r.sourceRef?msg("confirm.openSource",{app:r.toolLabel??""}):r.workflow?msg("confirm.openNamed",{app:r.workflow.label}):msg("confirm.openThis")}</strong>
                      <p>{msg("confirm.once",{id:r.target})}</p>
                      {r.workflow && <p>{msg(r.target==="network.awai.store" ? "confirm.openStoreNote" : "confirm.openNote")}</p>}
                      {!r.sourceRef && !r.workflow && pageApps.has(r.target) && (
                        <button disabled={busy} className="ms-read-pages" onClickCapture={choice(r,true,true)} onClick={() => readPages(r.stepId, r.target)}>
                          {msg("confirm.readHere")}
                        </button>
                      )}
                      {[false, true].map((allow) => (
                        <button
                          key={String(allow)}
                          onClickCapture={choice(r,allow)}
                          disabled={allow && (busy || !!window.awaiLaunchResult || (!!r.workflow && !device?.launchApp))}
                          onClick={() => {
                            if (allow && device?.launchApp) return launchOnce(r.stepId);
                            answer(s, r.stepId, allow, apps, actions.launch);
                            refresh();
                          }}
                        >
                          {msg(allow ? "confirm.openDo" : "action.stopAsking")}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
              <footer>
                {folded && asset && follow && (
                  <div className="ms-follow">
                    <button type="button" onClick={()=>collapse(undefined)}>
                      <I k={asset.kind==="file"?"file":asset.kind==="app"?"grid":"web"} />
                      <span>{resourceTitle(s,asset)}</span>
                      {follow.page && <b>{msg("composer.page",{page:follow.page})}</b>}
                    </button>
                    <button type="button" aria-label={msg(asset.kind==="file"?"composer.clearNote":asset.kind==="app"?"composer.clearApp":"composer.clearPage")} onClick={()=>{close();composer.current?.focus();}}>
                      <I k="close" />
                    </button>
                  </div>
                )}
                {s.assets.length > 0 && (
                  <div className="ms-tabs">
                    {s.assets.map((a) => (
                      <button
                        key={a.resourceId}
                        aria-pressed={asset === a}
                        onClick={() => {
                          if (s.selected!==a.resourceId) navigation.current?.abort();
                          collapse(undefined);
                          s.selected = a.resourceId;
                          setLog(false);
                          refresh();
                        }}
                      >
                        <I k={a.kind === "file" ? "file" : a.kind === "browser" ? "web" : "grid"} />
                        {resourceTitle(s,a)}
                      </button>
                    ))}
                  </div>
                )}
                {paused && <div>
                  <small role="status" id="ms-paused-question">{msg(resumable ? "composer.paused" : "composer.pausedChanged")}</small>
                  <div className="ms-planner-line">
                    {resumable && <button type="button" disabled={busy} onClick={()=>{
                      if(busy) return;
                      const restored=resumeQuestion(book.items[0],s,paused);
                      if(!restored){refresh();return;}
                      setTopic(restored.topic);setMaterial(restored.material);setAttached(restored.attached);
                      refresh();composer.current?.focus();
                    }}>{msg(paused.kind==="topic"?"composer.restoreTopic":"composer.restoreQuotes")}</button>}
                    <button type="button" disabled={busy} onClick={()=>{
                      if(busy || !dismissQuestion(book.items[0],s,paused)) return;
                      refresh();composer.current?.focus();
                    }}>{msg("composer.textOnly")}</button>
                  </div>
                </div>}
                {topic && <TopicPreview session={s} topic={topic} material={material} busy={busy}
                  choose={m=>{if(s===book.items[0]){setMaterial(m);composer.current?.focus();}}}
                  stop={()=>{setMaterial(undefined);setTopic(undefined);composer.current?.focus();}}/>}
                {!topic && citation && <div className="ms-quote" role="status">
                  <div>
                    {preview(attached).map(c=><b key={c.slot}>{c.slot}{msg("gap")}{c.label}{c.excerpt?" · "+msg("part.excerpt"):""}</b>)}
                    <span>{msg(stale ? "composer.quoteStale" : "composer.quoteOnce")}</span>
                  </div>
                  <button type="button" aria-label={msg("composer.quoteRemove")} onClick={()=>setAttached([])}><I k="close"/></button>
                </div>}
                {running?.sequence ? (
                  <div className="ms-running">
                    <div>
                      {running.sequence.edge ? <>
                        <strong>{msg(running.sequence.edge==="start"?"composer.movingStart":"composer.movingEnd",{app:running.toolLabel??""})}</strong>
                        <label>{running.sequence.confirmed ? msg("composer.movesConfirmed",{count:running.sequence.confirmed}) : msg("composer.locating")}
                          <progress aria-label={msg("composer.movingLabel")}/>
                        </label>
                      </> : <>
                        <strong>{msg(running.sequence.direction==="down"?"composer.scrollingDown":"composer.scrollingUp",{app:running.toolLabel??""})}</strong>
                        <label>{msg("composer.confirmed",{done:running.sequence.confirmed,total:running.sequence.requested!})}
                          <progress value={running.sequence.confirmed} max={running.sequence.requested}/>
                        </label>
                      </>}
                    </div>
                    <button type="button" ref={stopButton} data-step-id={running.stepId} aria-label={msg("composer.stopLabel",{app:running.toolLabel??""})}
                      onClick={()=>{if(stopStoreReview.current){stopStoreReview.current();refresh();}else stop.current?.();}}>{msg("composer.stop")}</button>
                  </div>
                ) : <form className={topic?"ms-topic-form":undefined} aria-label={msg("composer.form")}
                  onSubmit={e=>{e.preventDefault();submitMessage("send");}}>
                  {device && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => native("open")}
                      aria-label={msg("composer.openFile")}
                    >
                      <I k="plus" />
                    </button>
                  )}
                  {!topic && turnAvailable && (s.assets.some(a=>a.kind!=="app") || s.turns.some(t=>t.by==="me")) &&
                    <ContextPicker key={s.sessionId} session={s} disabled={busy}
                      draft={draft} attached={attached} choose={c=>{
                        if(!dismissQuestion(book.items[0],s,paused)) return;
                        setAttached(c);if(paused) refresh();composer.current?.focus();
                      }}/>}
                  <input
                    ref={composer}
                    value={draft}
                    enterKeyHint="send"
                    maxLength={1500}
                    onChange={(e) => {
                      s.draft = e.target.value;
                      if(paused && !s.draft.trim() && dismissQuestion(book.items[0],s,paused)) refresh();
                      setDraft(s.draft);
                    }}
                    aria-label={msg("composer.message")}
                    aria-invalid={correction?true:undefined}
                    aria-describedby={describedBy}
                    placeholder={msg(topic?"composer.askTopic":citation?"composer.askQuote":turnAvailable?"composer.askManimani":"composer.askGuide")}
                  />
                  <button type="submit" disabled={!!paused || !draft.trim() || !loaded || busy || stale}
                    aria-label={msg(topic?"composer.ask":"composer.send")}>
                    {topic?msg("composer.askShort"):<I k="arrow" />}
                  </button>
                  {topic && <button type="button" className="ms-action" disabled={!actionReady}
                    onClick={()=>submitMessage("action")}>{msg("composer.act")}</button>}
                </form>}
                {example && tab && app && (
                  <div className="ms-planner-line">
                    <button type="button" onClick={()=>{
                      const now=appTarget(s);
                      if(book.items[0]!==s || s.draft || !now || now.resourceId!==tab.resourceId ||
                         now.launchStepId!==tab.launchStepId || now.appId!==tab.appId) return;
                      const live=appMovementExample(s,latestApps.current,{pages:latestReadable.current,
                        screen:latestScreens.current,screenLaunch:latestScreenLaunch.current,
                        edge:latestEdges.current,sequence:latestSequence.current});
                      if(live?.input!==example.input || live.priorStepId!==example.priorStepId) return;
                      s.draft=example.input;
                      setDraft(s.draft);
                      composer.current?.focus();
                    }}>{exampleLabel(example,app.label)}</button>
                  </div>
                )}
                {folded && source && !citation && !topic && !draft && !pending.length && !busy && loaded && turnAvailable &&
                  pageApps.has(source.app.appId) && sequenceApps.has(source.app.appId) && (
                    <div className="ms-planner-line">
                      <button type="button" onClick={()=>{
                        if(book.items[0]!==s || s.draft || sourceApp(s,latestApps.current)?.item!==source.item) return;
                        s.draft=sourceExample();
                        setDraft(s.draft);
                        composer.current?.focus();
                      }}>{msg("composer.exampleSource",{count:3})}</button>
                    </div>
                  )}
                {modelHelp && <div className="ms-planner-line">
                  <small id="ms-model-help" role="status">{msg("composer.modelMissing")}</small>
                  <button type="button" onClick={showModelHelp}>{msg("composer.modelHelp")}</button>
                  <button type="button" onClick={()=>{
                    if(book.items[0]!==s) return;
                    composer.current?.focus();
                    recheck();
                  }}>{msg("action.recheck")}</button>
                </div>}
                {hint || correction ?
                  <div className="ms-planner-line">
                    <small id="ms-handoff-hint" role="status">{correction?msg("composer.notSent",{reason:correction}):hint?.text}</small>
                    {hint?.control && <button type="button" onClick={()=>changePlanner(hint.control==="revoke")}>
                      {msg(hint.control==="review"?"composer.delegateReview":"composer.delegateStop")}
                    </button>}
                  </div> : modelHelp && !citation ? null :
                <small role={running || busy || topic || citation || folded ? "status" : undefined}>
                  {msg(running ? "composer.statusRunning" : busy
                    ? navigation.current ? "composer.statusWeb" : "composer.statusBusy"
                    : topic ? !turnAvailable ? "composer.statusTopicOffline"
                      : stale ? material?"composer.statusTopicMaterial":"composer.statusTopicLong"
                      : pending.length ? "composer.statusTopicPending"
                      : "composer.statusTopic"
                    : citation ? "composer.statusQuotes"
                    : folded && app ? pageApps.has(app.appId) ? "composer.statusApp" : "composer.statusAppNone"
                    : folded && turnAvailable && source ? "composer.statusSource"
                    : folded && turnAvailable ? "composer.statusSelected" : turnAvailable
                    ? "composer.statusReady"
                    : "composer.statusLocal")}
                </small>}
              </footer>
            </section>
            {!running && (log || (asset && !folded && !reviewing)) && (
              <article>
                <header>
                  <strong ref={panelTitle} tabIndex={-1}>
                    {log
                      ? msg("nav.log")
                      : match?.resourceId && match.resourceId===asset?.resourceId ? asset.title
                      : asset?.kind === "file"
                      ? msg("kind.file")
                      : asset?.kind === "app"
                      ? msg("kind.app")
                      : msg("kind.browser")}
                  </strong>
                  <div />
                  {!log && follow && <button type="button" className="ms-continue" disabled={busy}
                    onClick={()=>{
                      if (busy || s!==book.items[0] || (tab ? appTarget(s)?.launchStepId!==tab.launchStepId ||
                          selectedApp(s,latestApps.current)?.appId!==tab.appId : target ? !matchesBrowser(s,target) :
                          sourceApp(s,apps)?.item!==asset)) return;
                      collapse(follow);
                      composer.current?.focus();
                    }}>
                    <I k="chat"/>{msg("panel.continue")}
                  </button>}
                  <button aria-label={msg("panel.close")} onClick={close}>
                    <I k="close" />
                  </button>
                </header>
                {log
                  ? <>
                    <OsdkProvider client={sessions}>
                      <ReviewHistory key={s.sessionId} sessionId={s.sessionId}/>
                      <AvailableOperations sessionId={s.sessionId} />
                      <Journal session={s} disabled={busy || !!pending.length} onReturn={id=>{
                        if(!busy && returnToSource(s,book.items[0],id)) showSource();
                      }}/>
                    </OsdkProvider>
                  </>
                  : asset && (
                      <>
                        <small className="ms-uri">{asset.kind==="app" ? tab?.appId : asset.source === changeSource ? msg("panel.changes") : asset.source === "awai://home/agenda-draft" ? msg("panel.agendaDraft") : asset.source}</small>
                        <h2 ref={webHeading} tabIndex={asset.web?-1:undefined}>{resourceTitle(s,asset)}</h2>
                        {topic && asset.kind!=="app" && asset.body.trim() && (
                          <button type="button" className="ms-save" disabled={busy} onClick={()=>{
                            const item=chooseMaterial(book.items[0],topic,asset);
                            if (busy || !item) return;
                            setMaterial(item);
                            if (follow) collapse(follow);
                            else close();
                            composer.current?.focus();
                          }}>{msg("panel.attach")}</button>
                        )}
                        {asset.kind==="app" ? <>
                          {tab && <OsdkProvider client={sessions}><AppTabStatus target={tab}/></OsdkProvider>}
                          {!loaded ? <p>{msg("panel.appChecking")}</p> : !app ? <p>{msg("app.none")}</p> :
                            pageApps.has(app.appId) ? <>
                              <p>{msg("panel.appReadable")}</p>
                              <button type="button" className="ms-save" disabled={busy || !!pending.length}
                                onClick={()=>{
                                  if(s===book.items[0] && appTarget(s)?.launchStepId===tab?.launchStepId &&
                                     selectedApp(s,latestApps.current)?.appId===app.appId) suggest(app,"read_pages");
                                }}>{msg("tool.readPages")}</button>
                            </> : <p>{msg("panel.appNotReadable")}</p>}
                        </> : asset.kind === "browser" ? (
                          <>
                            <button className="ms-save" onClick={() => send(msg("request.savePage"))}>
                              <I k="file" />
                              {msg("panel.savePage")}
                            </button>
                            {asset.web ? (
                              <>
                                {target && ("previousBrowserId" in target || "nextBrowserId" in target) && (
                                  <div className="ms-paging" role="group" aria-label={msg("panel.visited")}>
                                    <button type="button" disabled={busy || !("previousBrowserId" in target)}
                                      onClick={()=>changeWebPage(-1)}>{msg("direction.previous")}</button>
                                    <small>{msg("panel.visitedShort")}</small>
                                    <button type="button" disabled={busy || !("nextBrowserId" in target)}
                                      onClick={()=>changeWebPage(1)}>{msg("direction.next")}</button>
                                  </div>
                                )}
                                {asset.web.links.length>0 && <details className="ms-sites" open key={asset.resourceId}>
                                  <summary>{msg("panel.links",{count:asset.web.links.length})}</summary>
                                  <small>{msg("panel.linksHint")}</small>
                                  <div>{asset.web.links.map((link,i)=><button disabled={busy} key={link.url}
                                    onClick={()=>void openDocument(link.url,true)}>
                                    {i+1}{msg("gap")}{link.title}<small>{link.url}</small>
                                  </button>)}</div>
                                </details>}
                                {asset.web.truncated && <small>{msg("panel.truncated",{limit:number(24000)})}</small>}
                                <pre>{asset.body}</pre>
                              </>
                            ) : asset.document ? (
                              <>
                                <div className="ms-paging">
                                  <button disabled={busy || !asset.document.index} onClick={() => {pageBy(s,-1);refresh();}}>{msg("direction.previous")}</button>
                                  {asset.document.index + 1} / {asset.document.pages.length}
                                  <button disabled={busy || asset.document.index + 1 >= asset.document.pages.length} onClick={() => {pageBy(s,1);refresh();}}>{msg("direction.next")}</button>
                                </div>
                                <pre>{asset.body}</pre>
                              </>
                            ) : asset.source === "awai://apps" ? (
                              apps.map((a) => (
                                <button
                                  className="ms-item"
                                  key={a.appId}
                                  onClick={() => {
                                    browse(s, apps, a.appId);
                                    refresh();
                                  }}
                                >
                                  <b>{a.label.slice(0, 1)}</b>
                                  <span>
                                    {a.label}
                                    <small>{a.appId}</small>
                                    <small>{[msg("panel.canOpen"),pageApps.has(a.appId) && msg("panel.canRead"),screenApps.has(a.appId) && msg("panel.canScroll")].filter(Boolean).join(" · ")}</small>
                                  </span>
                                  ›
                                </button>
                              ))
                            ) : (
                              <>
                                <pre>{asset.body}</pre>
                                {apps.filter(a=>asset.source==="awai://apps/"+a.appId).map(a=>(
                                  <div key={a.appId} className="ms-tool-actions" role="group" aria-label={msg("panel.appActions",{app:a.label})}>
                                    {pageApps.has(a.appId) && <button type="button" disabled={busy || !!pending.length}
                                      onClick={()=>suggest(a,"read_pages")}>{msg("tool.readPages")}</button>}
                                    <button type="button" disabled={busy || !!pending.length}
                                      onClick={()=>send(msg("request.openApp",{app:a.label}),a)}>{msg("panel.askOpen")}</button>
                                    {screenApps.has(a.appId) && <>
                                      <small>{msg("panel.onScreen")}</small>
                                      {(["scroll_up","scroll_down"] as const).map(op=>
                                        <button type="button" key={op} disabled={busy || !!pending.length}
                                          onClick={()=>suggest(a,op)}>{appToolLabels[op]}</button>)}
                                      {turnAvailable && !!device?.launchApp && screenLaunchApps.has(a.appId) && (
                                        <button type="button" disabled={busy || !!pending.length || !!draft || citation}
                                          onClick={()=>{
                                            if(s!==book.items[0] || s.draft || busy || citation) return;
                                            s.draft=command(pageApps.has(a.appId) ? "command.noteOpenDown" : "command.openDown",{app:a.label,page:2});
                                            setDraft(s.draft);
                                            close();
                                            composer.current?.focus();
                                          }}>{msg("panel.example")}</button>
                                      )}
                                      {edgeApps.has(a.appId) && turnAvailable && (["start","end"] as const).map(edge=>
                                        <button type="button" key={edge} disabled={busy || !!pending.length || !!draft || citation}
                                          onClick={()=>{
                                            const input=msg(edge==="start"?"request.moveStart":"request.moveEnd",{app:a.label});
                                            beginPlan(s,input);
                                            setDraft("");
                                            native("plan",input);
                                            setLog(false);
                                            refresh();
                                          }}>{msg(edge==="start"?"panel.moveStart":"panel.moveEnd")}</button>)}
                                    </>}
                                  </div>
                                ))}
                                {!apps.some(a=>asset.source==="awai://apps/"+a.appId) && <small>{msg("app.none")}</small>}
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            {compared>=0 && <SourceChange key={asset.resourceId} session={s} index={compared} busy={busy} onOpen={showSource}/>}
                            {asset.kind === "file" && device && (
                              <button
                                className="ms-save"
                                disabled={busy}
                                onClick={() => native("save", asset.body)}
                              >
                                {msg("panel.export")}
                              </button>
                            )}
                            <pre>{asset.body}</pre>
                          </>
                        )}
                      </>
                    )}
              </article>
            )}
          </div>
        </main>
      )}
    </div>
  );
}
