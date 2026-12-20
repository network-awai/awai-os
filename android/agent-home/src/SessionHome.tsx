import {isCurrentLink} from "./web-history.ts";
import {stopReachable} from "./stop-control.ts";
import {firstDifference,revision,resourceTitle} from "./revisions.ts";
import {startReview, finishReview, type Review} from "./agenda.ts";
import {changeSource, describeEvent} from "./changes.ts";
import {bindPlanner,type PlannerState} from "./planner.ts";
import {InferenceStatus} from "./InferenceStatus.tsx";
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
import {appMovementExample,continueWorkflow,interruptWorkflows} from "./workflow.ts";
import {draftReview,needsModelHelp,submitRoute} from "./draft-review.ts";
import {currentCursor,transcriptCursor,transcriptPage,type TranscriptCursor} from "./transcript.ts";
import {acknowledgeReply,noticeReply,replyDestination,replyPosition,type ReplyAddress} from "./reply-position.ts";
import {actionReviewText,observeChoice,type ReviewSummary} from "./reviews.ts";
import {HomeScreenMovement,HomeScreenSequence} from "./ontology.ts";
import {motionOrigin} from "./session.ts";
import {HomeReviewSummary} from "./ontology.ts";
import {storeReview,storeReviewPending,workflowStatus,type Workflow} from "./session.ts";
import {prepareSourceAction,sourceScrollExample} from "./source-app.ts";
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
    <summary>前のメモと比較{d.page ? " · "+d.page+"ページ" : ""}</summary>
    {d.partial && <small>表示できた範囲だけを比較しました。</small>}
    {d.bodyChanged && excerpt.clipped && <small>最初の変更箇所の前後を抜粋しました。</small>}
    <div className="ms-excerpts">
      {([["前のメモ",d.before.title,excerpt.before],["今回のページ",d.after.title,excerpt.after]] as const)
        .map(([label,title,text],i)=><section key={label}>
          <b>{label}</b>
          {d.titleChanged && <small>{title}</small>}
          {d.bodyChanged && <pre>{text || "（本文なし）"}</pre>}
          <button type="button" disabled={busy} className="ms-ref" onClick={()=>{
            if (busy || book.items[0]!==session || !revision(session,t)) return;
            if (i===0) session.selected=d.fileId;
            else if (!openTurnResource(session,book.items[0],index)) return;
            onOpen();
          }}>{i===0?"メモを開く":"ページを開く"}</button>
        </section>)}
    </div>
  </details>;
}
function PlanProgress({session,flow}:{session:Session;flow:Workflow}){
  const {completed,total,state}=workflowStatus(session,flow);
  const movement=flow.goal==="start"?"先頭まで":flow.goal==="end"?"末尾まで":
    (flow.direction==="down"?"下へ":"上へ")+(flow.goal?flow.goal+"回":"");
  const stages=[...(flow.page?[flow.page+"ページ目をメモ"]:[]),"起動",movement+"スクロール"];
  return <div className="ms-plan" role="status">
    <strong>{flow.label} · {state==="done"?"完了":state==="stopped"?"中止":state==="running"?"実行中":"確認待ち"}</strong>
    <ol>{stages.map((stage,index)=><li key={stage} data-complete={index<completed}
      aria-current={index===completed && state!=="stopped"?"step":undefined}>
      {index<completed?"✓ ":index+1+". "}{stage}</li>)}</ol>
    <label>結果を確認済み {completed} / {total}<progress value={completed} max={total}/></label>
  </div>;
}

function ReviewHistory({sessionId}:{sessionId:string}){
  const query=useOsdkObjects(HomeReviewSummary,{pageSize:1024});
  const r=query.data?.find(item=>item.sessionId===sessionId) as unknown as ReviewSummary|undefined;
  if(query.error) return <small>確認の記録を取得できません。</small>;
  if(!r) return null;
  const decisions=r.homeApproved+r.homeDeclined+r.generationApproved+r.generationDeclined+r.actionApproved+r.actionDeclined;
  const unknown=r.homeUnknown+r.generationUnknown;
  if(!decisions && !unknown && !r.delegated) return null;
  const pair=(yes:number,no:number,missing=0)=>[
    ...(yes?["許可 "+yes]:[]),...(no?["中止 "+no]:[]),...(missing?["不明 "+missing]:[])
  ].join(" · ") || "記録なし";
  return <details className="ms-route">
    <summary>{!decisions && unknown ? "確認への回答は不明です" :
      "確認への回答 "+decisions+"件"+(unknown>0?" · 一部不明":"")}</summary>
    <dl>
      <dt>営への引き渡し</dt><dd>{pair(r.homeApproved,r.homeDeclined,r.homeUnknown)}</dd>
      <dt>端末内の生成</dt><dd>{pair(r.generationApproved,r.generationDeclined,r.generationUnknown)}</dd>
      <dt>アプリ操作</dt><dd>{pair(r.actionApproved,r.actionDeclined)}</dd>
      <dt>委任で引き渡し</dt><dd>{r.delegated}件</dd>
    </dl>
    <p>この会話で記録できた回答です。委任での引き渡し、設定変更、Web の送信、ファイル選択は回答数に含みません。</p>
    {unknown>0 && <p>確認結果が届かなかった項目は不明です。生成や操作の成否は下の履歴で確認できます。</p>}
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
        <small>{r.toolLabel} · 直前の移動と同じアプリ</small>}
      {r.workflow && (r.workflow.noteId??r.workflow.launchId)===r.stepId &&
        plans.some(p=>p.sessionId===s.sessionId && p.planId===r.workflow?.planId) &&
        <PlanProgress session={s} flow={r.workflow}/>}
      {r.sourceRef && linked.has(r.stepId) && (
        <button type="button" disabled={disabled} onClick={()=>onReturn(r.stepId)}>
          {r.sourceRef.page}ページ目の{r.sourceRef.resourceId===r.sourceRef.browserId?"資料":"メモ"}に戻る
        </button>
      )}
      {s.citations.filter(c=>c.stepId===r.stepId).map(c=><small key={c.stepId+c.slot}>{c.slot}　{({question:"前の質問",answer:"前の回答",anchor:"話題の起点",latest:"直前のやりとり",none:""})[c.exchangeRole] || ({recent:"直近の会話",turn:"メッセージ",file:"ファイル",browser:"ページ",exchange:"やりとり"})[c.kind]} · {c.excerpt==="true"?"一部":"全文"}</small>)}
      {r.sequence && <small>{r.sequence.edge ? (r.sequence.edge==="start"?"先頭":"末尾")+"へ · "+r.sequence.confirmed+" 回" :
        (r.sequence.direction==="down"?"下":"上")+"へ · "+r.sequence.confirmed+" / "+r.sequence.requested+" 回"}
        {r.sequence.confirmed>0 && " · "+r.sequence.startPx+" → "+r.sequence.lastPx+" px"}</small>}
      {r.sequence && r.sequence.confirmed>0 && <details>
        <summary>移動ごとの位置</summary>
        <ol>{movements.filter(m=>m.sessionId===s.sessionId && m.stepId===r.stepId)
          .sort((a,b)=>Number(a.ordinal)-Number(b.ordinal))
          .map(m=><li key={String(m.movementId)}>{String(m.beforePx)} → {String(m.afterPx)} px</li>)}</ol>
      </details>}
      {r.retainedTopic && <small>話題を保持 · 操作の依頼には会話を添付していません</small>}
      {actionReviewText(s,r) && <small>{actionReviewText(s,r)}</small>}
      {r.handoff && <small>{r.handoff==="delegated"?"定型依頼の委任で営に渡しました":"Home で確認後、営に渡しました"}</small>}
      {r.inference && <small>{describeResult(r.inference)}</small>}
      <small>
        {r.operation === "observe" ? "端末内" : r.target} · {states[r.state]}
      </small>
    </div>
  ));
}

const branchName=(id:string)=>"分岐 "+id.replace(/^home-/,"");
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
              {reply && <strong>新着 {count} 件 · 回答へ　</strong>}
              {s.pausedQuestion && <strong>質問の下書き　</strong>}
              {branch && branchName(s.sessionId)+" · 発言 "+branch.answerOrdinal+" から · "}
              {s.state === "needs-you" ? "確認待ち" : s.savedId ? "保存あり" : "Manimani"} ·{" "}
              発言 {s.messageCount} 件 · タブ {files.filter((f) => f.sessionId === s.sessionId).length} 件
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
      <summary>この会話でできること</summary>
      {query.error && <p role="alert">接続状態を確認できません。</p>}
      {rows.map((item) => (
        <div className="ms-record" key={item.capabilityId}>
          {item.title}
          <small>
            {item.provider} · {item.readiness === "local"
              ? item.lifetime === "foreground" ? "Home の表示中" : "端末内"
              : item.readiness === "request"
              ? item.consent === "system-picker" ? "毎回ファイルを選択" : item.consent==="explicit-watch" ? "設定後、停止するまで" : "毎回確認"
              : item.readiness === "paused" ? "停止中" : "未接続"}
          </small>
        </div>
      ))}
    </details>
  );
}
const states: Record<string, string> = {
  "read-requested": "ページの読み込みを依頼",
  stopped: "停止", pending: "確認待ち", executing: "移動を確認中",
  expired: "期限切れ",
  superseded: "画面切替で見送り",
  denied: "取りやめ",
  failed: "失敗",
  dispatched: "起動を依頼",
  launching:"起動を確認中", awaiting:"前面表示を確認中", foreground:"前面表示を確認",
  blocked:"起動不可", unconfirmed:"前面表示は未確認",
  done: "完了",
  unavailable: "利用不可",
};
function AppTabStatus({target}:{target:NonNullable<ReturnType<typeof appTarget>>}){
  const query=useOsdkObjects(HomeAppTarget,{pageSize:1024});
  const item=row(query).find(a=>a.resourceId===target.resourceId && a.sessionId===target.sessionId &&
    a.appId===target.appId && a.launchStepId===target.launchStepId && a.state===target.state);
  return <p role="status">{query.error ? "起動記録を取得できません。" : !item ? "起動記録を確認中…" :
    "直近の起動依頼 · "+(states[item.state]??"未確認")}</p>;
}

const ops: Record<string, string> = {
  "page-note": "指定ページのメモ作成",
  "page-request": "ページの読み込みを確認",
  "read-pages": "アプリから読み込み",
  web:"Web 文書の取得",
  observe: "アプリと予定の確認",
  open: "文書を開く",
  save: "ファイルを書き出す",
  turn: "営に質問", context:"引用して質問",
  plan: "Manimani に操作を依頼",
  browse: "ページを表示",
  write: "メモ作成",
  scroll_to_edge:"一覧の移動", scroll_sequence:"連続スクロール", launch: "アプリ起動", scroll_down: "下へスクロール", scroll_up: "上へスクロール",
  close: "パネルを閉じる",
};
export function SessionHome({ actions, snapshot }: { actions: HomeActions; snapshot: HostSnapshot }) {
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
          s.turns.push({by:"assistant",text:"指定の文書やリンクを確認できません。Web の一覧から選んでください。"});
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
    [rev, device, route, planning, apps.length, screenApps.size, pageApps.size, monitoring.available, monitoring.watch]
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
        s.turns.push({by:"assistant",text:"元のアプリの対応状況が変わったため、操作を取りやめました。"});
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
      s.turns.push({ by: "me", text }, { by: "assistant", text: "アプリ画面を表示しました。" });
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
        text: "営の会話サービスに接続していません。端末内ではアプリの検索・起動、予定の確認、メモの作成ができます。",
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
      <span className="ah-sr" role="status">{unread>0?"履歴に新着の回答が "+unread+" 件あります":""}</span>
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
          {pages.find((p) => p.pageId === "chat")?.title ?? "会話"}
        </button>
        <button aria-pressed={page === "apps"} onClick={() => go("apps")}>
          <I k="grid" />
          アプリ
        </button>
        <button
          className="ms-mobile"
          onClick={() => {
            go("chat");
            setMenu(!menu);
          }}
        >
          <I k="menu" />
          履歴{(monitoring.updates || unread>0) && " · 新着"}
        </button>
        <button className="ms-settings" onClick={actions.openSettings}>
          設定
        </button>
      </nav>
      <aside className={menu ? "ms-open" : ""}>
        <h3>BOT</h3>
        <button className="ms-bot" onClick={() => go("chat")}>
          <b>M</b>
          <span>
            Manimani<small>{turnAvailable ? "営 · Manimani" : "営 · 端末内ガイド"}</small>
          </span>
          <i data-reply={turnAvailable ? routeRow(s,route).lastReply : "offline"} />
        </button>
        <h3>セッション</h3>
        <button className="ms-new" onClick={() => select()}>
          <I k="plus" />
          新しい会話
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
            checked={s.watching}
            onChange={() => {
              s.watching = !s.watching;
              if (!s.watching) delete s.review;
              refresh();
            }}
          />{" "}
          表示中の変更をまとめる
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
        <small>保存していない会話は Home の終了時に消えます</small>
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
            <span>{turnAvailable ? "営" : "端末内"}</span>
            <div />
            {provider && <button onClick={() => send("営を開いて", provider)}>営を開く</button>}
            <button
              onClick={() => {
                selectionVersion.current++;
                setLog(!log);
                s.selected = undefined;
                refresh();
              }}
            >
              <I k="log" />
              操作履歴
            </button>
          </header>
          <div className="ms-body">
            <section className="ms-thread">
              <div className="ms-scroll" ref={transcript} onScroll={event=>rememberScroll(event.currentTarget)}
                role="log" aria-label="会話" aria-live={reading?"off":"polite"} aria-relevant="additions">
                <div className="ms-inner">
                  <div className="ms-mark">
                    <I k="spark" />
                  </div>
                  <h1>{match?.location.kind==="title" ? highlight(s.title) : s.turns.some((t) => t.by === "me") ? s.title : "今日は何をしましょう？"}</h1>
                  {device && <OsdkProvider client={sessions}>
                    <InferenceStatus sessionId={s.sessionId} busy={busy} recheck={recheck} changePlanner={changePlanner}
                      store={actions.openStore} settings={actions.openSettings}
                      model={model ? ()=>send("Murakumo を開いて",model) : undefined}/>
                  </OsdkProvider>}
                  {query.error || tools.error ? (
                    <p role="alert">
                      アプリを読み込めません。<button onClick={() => go("apps")}>アプリ一覧へ</button>
                    </p>
                  ) : !loaded ? (
                    <p>端末を確認しています…</p>
                  ) : null}
                  {(history.older || history.newer) && <nav className="ms-reply-options" aria-label="会話の履歴">
                    {history.older && <button type="button" className="ms-ref" disabled={navigating}
                      onClick={()=>jumpTo(history.start,"first")}>前の発言</button>}
                    {history.newer && <button type="button" className="ms-ref" disabled={navigating}
                      onClick={()=>jumpTo(history.total,"last")}>最新の発言へ</button>}
                    <small>全{history.total}件のうち {history.start+1}〜{history.end}件目</small>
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
                        <p ref={jump?jumpTarget:undefined} tabIndex={jump?-1:undefined}>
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
                              }}>依頼文を編集</button>
                            <small>{draft?"入力中の下書きがあります。":topic || attached.length || material
                              ?"話題や引用を外すと編集できます。":"本文だけを入力欄に戻します。自動送信はしません。"}</small>
                          </div>
                        )}
                        {t.quotes && <details className="ms-evidence" onToggle={e=>{
                          const panel=e.currentTarget;
                          if (panel.open) panel.scrollIntoView({block:"nearest",inline:"nearest"});
                        }}>
                          <summary>この回答に添えた資料 · {t.quotes.length} 件</summary>
                          <Quotes items={t.quotes}/>
                        </details>}
                        {isExchange(s,i) && (
                          <div className="ms-reply-options">
                            {turnAvailable && <>
                            <button type="button" className="ms-ref" disabled={busy || citation}
                              aria-label={"この話題を続ける · メッセージ "+i+" と "+(i+1)}
                              onClick={()=>{
                                if (busy || citation) return;
                                const next=startTopic(book.items[0],s,i);
                                if (!next || !dismissQuestion(book.items[0],s,paused)) return;
                                setTopic(next);
                                if(paused) refresh();
                                composer.current?.focus();
                              }}>この話題を続ける</button>
                            <button type="button" className="ms-ref" disabled={busy || citation}
                              aria-label={"一度だけ引用 · メッセージ "+i+" と "+(i+1)}
                              onClick={()=>{
                                if (busy || citation) return;
                                const pair=selectExchange(book.items[0],s,i,attached);
                                if (!pair || !dismissQuestion(book.items[0],s,paused)) return;
                                setAttached(pair);
                                if(paused) refresh();
                                composer.current?.focus();
                              }}>一度だけ引用</button>
                            </>}
                            <button type="button" className="ms-ref" disabled={branchBusy}
                              aria-label={"ここまでを分岐 · 発言 "+(i+1)+" までの本文だけを新しい会話にコピー"}
                              onClick={()=>branchHere(i,t)}>ここまでを分岐</button>
                            {branches.get(i+1)?.map(child=>(
                              <button type="button" key={child.sessionId} className="ms-ref"
                                disabled={branchBusy || locked(child)}
                                aria-label={branchName(child.sessionId)+" を開く · 発言 "+(i+1)}
                                onClick={()=>showBranch(child)}>{branchName(child.sessionId)} を開く</button>
                            ))}
                          </div>
                        )}
                        {branch?.answerOrdinal===i+1 && <div className="ms-fork">
                          <small>ここまでの発言だけを引き継ぎました。タブ、操作の許可、変更の通知は引き継ぎません。</small>
                          <button type="button" className="ms-ref" disabled={branchBusy || !forkLanding(book.items,s,s)}
                            onClick={()=>showBranch(s)}>元の回答に戻る</button>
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
                            <small>30分刻みで90分後まで。予定名は渡さず、開始時刻の重なりだけを端末内で調べます。</small>
                            <button type="button" className="ms-ref ms-propose-time" disabled={busy || !ready || !s.watching}
                              onClick={()=>{
                                if (busy || !device || !ready || !turnAvailable) return;
                                const prompt=startReview(s,book.items[0],review,liveSchedule.current);
                                if (prompt) native("plan",prompt,{review});
                              }}>別の開始時刻を提案してメモにする</button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {history.newer && <div className="ms-reply-options">
                    <button type="button" className="ms-ref" disabled={navigating}
                      onClick={()=>jumpTo(history.end+1,"first")}>次の発言</button>
                    <button type="button" className="ms-ref" disabled={navigating}
                      onClick={()=>jumpTo(history.total,"last")}>最新の発言へ</button>
                  </div>}
                  {!s.turns.some((t) => t.by === "me") && loaded && (
                    <div className="ms-chips">
                      <button onClick={() => send("アプリ一覧をブラウザで開いて")}>
                        <I k="web" />
                        アプリを調べる
                      </button>
                      <button onClick={() => send("アプリ一覧をメモにまとめて")}>
                        <I k="file" />
                        一覧をメモに
                      </button>
                      <button onClick={() => send("予定を確認して")}>
                        <I k="log" />
                        予定を確認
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
                    <summary>Web で公開文書を読む</summary>
                    <small>取得のたびに送信先を確認します。文章と同じサイト内のリンクを表示します。</small>
                    {sites.map(site=><button key={site.service} disabled={busy}
                      onClick={()=>void openDocument(site.origin+site.prefix+site.start)}>
                      {site.label}<small>{site.origin}</small>
                    </button>)}
                  </details>}
                  {blocked && !pending.length && pageApps.has(blocked.target) && (
                    <div className="ms-confirm">
                      <strong>この会話でページを読みますか？</strong>
                      <p>{blocked.target} · アプリを起動せずに、今回だけ読み込みます。</p>
                      <button type="button" className="ms-read-after-block" disabled={busy} onClickCapture={choice(blocked,true,true)}
                        onClick={()=>readPages(blocked.stepId,blocked.target,"blocked")}>会話内で読む（今回のみ）</button>
                    </div>
                  )}
                  {activeFlow && (reviewing || s.steps.at(-1)?.workflow===activeFlow ||
                     workflowStatus(s,activeFlow).state==="running") &&
                    <PlanProgress session={s} flow={activeFlow}/>}
                  {pending.map((r) => r.note ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{r.note.label} の {r.note.page} ページ目をメモにしますか？</strong>
                      <p>{r.target} から今回だけ文書を読み、指定ページとメモをこの会話に開きます。会話の内容は渡しません。</p>
                      <button type="button" onClickCapture={choice(r,false)} onClick={() => {answer(s,r.stepId,false,apps,actions.launch);refresh();}}>やめる</button>
                      <button type="button" className="ms-read-note" onClickCapture={choice(r,true)} disabled={busy || !pageApps.has(r.target)}
                        onClick={()=>readPages(r.stepId,r.target,"note")}>読み取ってメモを作る</button>
                    </div>
                  ) : r.operation==="page-request" ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{r.toolLabel} のページを読みますか？</strong>
                      <p>{r.target} を起動せずに、この会話だけに読み込みます。会話の内容は渡しません。</p>
                      <button type="button" onClickCapture={choice(r,false)} onClick={()=>{answer(s,r.stepId,false,apps,actions.launch);refresh();}}>やめる</button>
                      <button type="button" onClickCapture={choice(r,true)} disabled={busy || !pageApps.has(r.target)}
                        onClick={()=>readPages(r.stepId,r.target,"direct")}>今回だけ読み込む</button>
                    </div>
                  ) : storeReviewPending(r) ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>ストアでスクロールの確認を待っています</strong>
                      <button type="button" aria-label="ストアでのスクロール確認をやめる" onClickCapture={choice(r,false)}
                        onClick={()=>{stopStoreReview.current?.();refresh();}}>やめる</button>
                    </div>
                  ) : r.sequence ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{r.toolLabel}{r.sequence.edge
                        ? " の一覧を"+(r.sequence.edge==="start"?"先頭":"末尾")+"まで移動しますか？"
                        : " を"+(r.sequence.direction==="down"?"下":"上")+"に "+r.sequence.requested+" 回スクロールしますか？"}</strong>
                      {r.sourceRef && <p>{r.sourceRef.page}ページ目の{r.sourceRef.browserId===r.sourceRef.resourceId?"資料":"メモ"}の提供元を操作します。</p>}
                      {motionOrigin(s,r) && <p>直前と同じアプリです。開き直さず、表示中の一覧を動かします。</p>}
                      <p>{r.target} · Home とアプリの一覧を並べて表示してください。移動中はいつでも停止できます。</p>
                      <button type="button" onClickCapture={choice(r,false)} onClick={()=>{answer(s,r.stepId,false,apps,actions.launch);refresh();}}>やめる</button>
                      <button type="button" onClickCapture={choice(r,true)} disabled={busy || !(r.sequence.edge?edgeApps:sequenceApps).has(r.target)}
                        onClick={()=>runSequence(r.stepId)}>スクロールを開始</button>
                    </div>
                  ) : isScroll(r) ? (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{apps.find(a => a.appId === r.target)?.label} を{r.operation === "scroll_down" ? "下" : "上"}にスクロールしますか？</strong>
                      <p>{r.target} · Home とアプリを並べてください。表示中の一覧だけを動かし、移動量を確認します。</p>
                      <button type="button" onClickCapture={choice(r,false)} onClick={() => { answer(s, r.stepId, false, apps, actions.launch); refresh(); }}>やめる</button>
                      <button type="button" onClickCapture={choice(r,true)} disabled={busy || !screenApps.has(r.target)} className="ms-scroll-once"
                        onClick={() => scrollOnce(r.stepId, r.target, r.operation)}>今回だけスクロール</button>
                    </div>
                  ) : (
                    <div key={r.stepId} className="ms-confirm">
                      <strong>{r.sourceRef?"元のアプリ「"+r.toolLabel+"」を開きますか？":r.workflow?r.workflow.label+" を開きますか？":"このアプリを開きますか？"}</strong>
                      <p>{r.target} · 今回のみ</p>
                      {r.workflow && <p>{r.target==="network.awai.store"
                        ? "対応するストアでは開いた画面で移動範囲を確認できます。旧版での連続操作は Home と並べてください。"
                        : "起動後は Home とアプリを並べて、Home でスクロールの範囲を確認してください。"}</p>}
                      {!r.sourceRef && !r.workflow && pageApps.has(r.target) && (
                        <button disabled={busy} className="ms-read-pages" onClickCapture={choice(r,true,true)} onClick={() => readPages(r.stepId, r.target)}>
                          会話内で読む（今回のみ）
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
                          {allow ? "許可して開く" : "やめる"}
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
                      {follow.page && <b>{follow.page}ページ</b>}
                    </button>
                    <button type="button" aria-label={asset.kind==="file"?"メモの選択を解除":asset.kind==="app"?"アプリの選択を解除":"ページの選択を解除"} onClick={()=>{close();composer.current?.focus();}}>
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
                  <small role="status" id="ms-paused-question">{resumable
                    ? "書きかけの質問です。話題や引用を戻すか、本文だけ使えます。"
                    : "引用元が変わりました。資料を選び直すか、本文だけ使えます。"}</small>
                  <div className="ms-planner-line">
                    {resumable && <button type="button" disabled={busy} onClick={()=>{
                      if(busy) return;
                      const restored=resumeQuestion(book.items[0],s,paused);
                      if(!restored){refresh();return;}
                      setTopic(restored.topic);setMaterial(restored.material);setAttached(restored.attached);
                      refresh();composer.current?.focus();
                    }}>{paused.kind==="topic"?"話題を戻す":"引用を戻す"}</button>}
                    <button type="button" disabled={busy} onClick={()=>{
                      if(busy || !dismissQuestion(book.items[0],s,paused)) return;
                      refresh();composer.current?.focus();
                    }}>本文だけ使う</button>
                  </div>
                </div>}
                {topic && <TopicPreview session={s} topic={topic} material={material} busy={busy}
                  choose={m=>{if(s===book.items[0]){setMaterial(m);composer.current?.focus();}}}
                  stop={()=>{setMaterial(undefined);setTopic(undefined);composer.current?.focus();}}/>}
                {!topic && citation && <div className="ms-quote" role="status">
                  <div>
                    {preview(attached).map(c=><b key={c.slot}>{c.slot}　{c.label}{c.excerpt?" · 抜粋":""}</b>)}
                    <span>{stale ? "資料の選び直し、または質問を短くしてください。" : "今回のみ · 引用ボタンで内容を確認"}</span>
                  </div>
                  <button type="button" aria-label="引用を外す" onClick={()=>setAttached([])}><I k="close"/></button>
                </div>}
                {running?.sequence ? (
                  <div className="ms-running">
                    <div>
                      {running.sequence.edge ? <>
                        <strong>{running.toolLabel} の{running.sequence.edge==="start"?"先頭":"末尾"}へ移動中</strong>
                        <label>{running.sequence.confirmed ? "移動を "+running.sequence.confirmed+" 回確認" : "一覧の位置を確認中"}
                          <progress aria-label="一覧の移動状況"/>
                        </label>
                      </> : <>
                        <strong>{running.toolLabel} を{running.sequence.direction==="down"?"下":"上"}にスクロール中</strong>
                        <label>確認済み {running.sequence.confirmed} / {running.sequence.requested} 回
                          <progress value={running.sequence.confirmed} max={running.sequence.requested}/>
                        </label>
                      </>}
                    </div>
                    <button type="button" ref={stopButton} data-step-id={running.stepId} aria-label={running.toolLabel+" のスクロールを停止"}
                      onClick={()=>{if(stopStoreReview.current){stopStoreReview.current();refresh();}else stop.current?.();}}>停止</button>
                  </div>
                ) : <form className={topic?"ms-topic-form":undefined} aria-label="Manimani へのメッセージ"
                  onSubmit={e=>{e.preventDefault();submitMessage("send");}}>
                  {device && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => native("open")}
                      aria-label="端末のテキストファイルを開く"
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
                    aria-label="メッセージ"
                    aria-invalid={correction?true:undefined}
                    aria-describedby={describedBy}
                    placeholder={topic?"質問や操作を入力":citation?"引用について質問":turnAvailable?"Manimani に頼む":"アプリや予定を調べる"}
                  />
                  <button type="submit" disabled={!!paused || !draft.trim() || !loaded || busy || stale}
                    aria-label={topic?"質問する":"送信"}>
                    {topic?"質問":<I k="arrow" />}
                  </button>
                  {topic && <button type="button" className="ms-action" disabled={!actionReady}
                    onClick={()=>submitMessage("action")}>操作を頼む</button>}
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
                    }}>{app.label}{example.priorStepId?"で続けて":"を開いて"}{example.movement}スクロールする例を入力</button>
                  </div>
                )}
                {folded && source && !citation && !topic && !draft && !pending.length && !busy && loaded && turnAvailable &&
                  pageApps.has(source.app.appId) && sequenceApps.has(source.app.appId) && (
                    <div className="ms-planner-line">
                      <button type="button" onClick={()=>{
                        if(book.items[0]!==s || s.draft || sourceApp(s,latestApps.current)?.item!==source.item) return;
                        s.draft=sourceScrollExample;
                        setDraft(s.draft);
                        composer.current?.focus();
                      }}>元のアプリを下に3回動かす例を入力</button>
                    </div>
                  )}
                {modelHelp && <div className="ms-planner-line">
                  <small id="ms-model-help" role="status">標準モデルが未設定です。下書きを残したままモデルを準備できます。</small>
                  <button type="button" onClick={showModelHelp}>準備方法</button>
                  <button type="button" onClick={()=>{
                    if(book.items[0]!==s) return;
                    composer.current?.focus();
                    recheck();
                  }}>再確認</button>
                </div>}
                {hint || correction ?
                  <div className="ms-planner-line">
                    <small id="ms-handoff-hint" role="status">{correction?"送信していません。"+correction:hint?.text}</small>
                    {hint?.control && <button type="button" onClick={()=>changePlanner(hint.control==="revoke")}>
                      {hint.control==="review"?"委任の範囲を確認":"委任を解除"}
                    </button>}
                  </div> : modelHelp && !citation ? null :
                <small role="status">
                  {running ? "戻るキーや会話の切り替えでも停止します" : busy
                    ? navigation.current ? "文書の取得を確認中です…" : "営に依頼中です…"
                    : topic ? !turnAvailable ? "営は未接続です。端末内の操作を頼めます。"
                      : stale ? material?"資料の選び直し、または質問を短くしてください":"質問を短くするか、話題を解除してください"
                      : pending.length ? "操作の確認待ちです · 話題は保持されます"
                      : "質問には話題を添え、操作には今の依頼だけを使います"
                    : citation ? "選んだ引用と質問のみ · 回答からの操作なし"
                    : folded && app ? pageApps.has(app.appId) ? "「このアプリの資料を読んで」と頼めます" : "このアプリは資料の読み込みに対応していません"
                    : folded && turnAvailable && source ? "「元のアプリを開いて」と頼めます · 本文は渡しません"
                    : folded && turnAvailable ? "操作対象を選択中 · 本文を渡すには「引用」" : turnAvailable
                    ? "営 · 質問ごとに端末で確認します"
                    : "端末内の操作のみ · 営の会話サービスは未接続"}
                </small>}
              </footer>
            </section>
            {!running && (log || (asset && !folded && !reviewing)) && (
              <article>
                <header>
                  <strong ref={panelTitle} tabIndex={-1}>
                    {log
                      ? "操作履歴"
                      : match?.resourceId && match.resourceId===asset?.resourceId ? asset.title
                      : asset?.kind === "file"
                      ? "ファイル"
                      : asset?.kind === "app"
                      ? "アプリ"
                      : "ブラウザ"}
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
                    <I k="chat"/>会話で続ける
                  </button>}
                  <button aria-label="パネルを閉じる" onClick={close}>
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
                        <small className="ms-uri">{asset.kind==="app" ? tab?.appId : asset.source === changeSource ? "Awai Home · 表示中に確認した変更" : asset.source === "awai://home/agenda-draft" ? "Manimani · 予定の下書き" : asset.source}</small>
                        <h2 ref={webHeading} tabIndex={asset.web?-1:undefined}>{resourceTitle(s,asset)}</h2>
                        {topic && asset.kind!=="app" && asset.body.trim() && (
                          <button type="button" className="ms-save" disabled={busy} onClick={()=>{
                            const item=chooseMaterial(book.items[0],topic,asset);
                            if (busy || !item) return;
                            setMaterial(item);
                            if (follow) collapse(follow);
                            else close();
                            composer.current?.focus();
                          }}>話題に添えて質問する</button>
                        )}
                        {asset.kind==="app" ? <>
                          {tab && <OsdkProvider client={sessions}><AppTabStatus target={tab}/></OsdkProvider>}
                          {!loaded ? <p>アプリを確認中…</p> : !app ? <p>現在このアプリは利用できません。</p> :
                            pageApps.has(app.appId) ? <>
                              <p>「会話で続ける」を選ぶと「このアプリの資料を読んで」と頼めます。読み込む前に確認します。</p>
                              <button type="button" className="ms-save" disabled={busy || !!pending.length}
                                onClick={()=>{
                                  if(s===book.items[0] && appTarget(s)?.launchStepId===tab?.launchStepId &&
                                     selectedApp(s,latestApps.current)?.appId===app.appId) suggest(app,"read_pages");
                                }}>会話で読む</button>
                            </> : <p>このアプリは資料の読み込みに対応していません。</p>}
                        </> : asset.kind === "browser" ? (
                          <>
                            <button className="ms-save" onClick={() => send("このページをメモに保存")}>
                              <I k="file" />
                              メモに保存
                            </button>
                            {asset.web ? (
                              <>
                                {target && ("previousBrowserId" in target || "nextBrowserId" in target) && (
                                  <div className="ms-paging" role="group" aria-label="この会話で開いた文書">
                                    <button type="button" disabled={busy || !("previousBrowserId" in target)}
                                      onClick={()=>changeWebPage(-1)}>前へ</button>
                                    <small>開いた文書</small>
                                    <button type="button" disabled={busy || !("nextBrowserId" in target)}
                                      onClick={()=>changeWebPage(1)}>次へ</button>
                                  </div>
                                )}
                                {asset.web.links.length>0 && <details className="ms-sites" open key={asset.resourceId}>
                                  <summary>リンク · {asset.web.links.length} 件</summary>
                                  <small>「リンク 1 を開いて」のように頼めます。</small>
                                  <div>{asset.web.links.map((link,i)=><button disabled={busy} key={link.url}
                                    onClick={()=>void openDocument(link.url,true)}>
                                    {i+1}　{link.title}<small>{link.url}</small>
                                  </button>)}</div>
                                </details>}
                                {asset.web.truncated && <small>冒頭の 24,000 文字を表示しています。メモにはこの範囲を保存します。</small>}
                                <pre>{asset.body}</pre>
                              </>
                            ) : asset.document ? (
                              <>
                                <div className="ms-paging">
                                  <button disabled={busy || !asset.document.index} onClick={() => {pageBy(s,-1);refresh();}}>前へ</button>
                                  {asset.document.index + 1} / {asset.document.pages.length}
                                  <button disabled={busy || asset.document.index + 1 >= asset.document.pages.length} onClick={() => {pageBy(s,1);refresh();}}>次へ</button>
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
                                    <small>{["起動",pageApps.has(a.appId) && "読取",screenApps.has(a.appId) && "スクロール"].filter(Boolean).join(" · ")}</small>
                                  </span>
                                  ›
                                </button>
                              ))
                            ) : (
                              <>
                                <pre>{asset.body}</pre>
                                {apps.filter(a=>asset.source==="awai://apps/"+a.appId).map(a=>(
                                  <div key={a.appId} className="ms-tool-actions" role="group" aria-label={a.label+" の操作"}>
                                    {pageApps.has(a.appId) && <button type="button" disabled={busy || !!pending.length}
                                      onClick={()=>suggest(a,"read_pages")}>会話で読む</button>}
                                    <button type="button" disabled={busy || !!pending.length}
                                      onClick={()=>send(a.label+" を開いて",a)}>起動を依頼</button>
                                    {screenApps.has(a.appId) && <>
                                      <small>画面に表示中の一覧を操作できます。</small>
                                      {(["scroll_up","scroll_down"] as const).map(op=>
                                        <button type="button" key={op} disabled={busy || !!pending.length}
                                          onClick={()=>suggest(a,op)}>{appToolLabels[op]}</button>)}
                                      {turnAvailable && !!device?.launchApp && screenLaunchApps.has(a.appId) && (
                                        <button type="button" disabled={busy || !!pending.length || !!draft || citation}
                                          onClick={()=>{
                                            if(s!==book.items[0] || s.draft || busy || citation) return;
                                            s.draft=a.label+(pageApps.has(a.appId)
                                              ? " の2ページ目をメモにして、アプリを開いて下にスクロールして"
                                              : " を開いて下にスクロールして");
                                            setDraft(s.draft);
                                            close();
                                            composer.current?.focus();
                                          }}>まとめて頼む例を入力</button>
                                      )}
                                      {edgeApps.has(a.appId) && turnAvailable && ["先頭","末尾"].map(edge=>
                                        <button type="button" key={edge} disabled={busy || !!pending.length || !!draft || citation}
                                          onClick={()=>{
                                            const input=a.label+" の一覧を"+edge+"まで移動して";
                                            beginPlan(s,input);
                                            setDraft("");
                                            native("plan",input);
                                            setLog(false);
                                            refresh();
                                          }}>{edge}まで移動を依頼</button>)}
                                    </>}
                                  </div>
                                ))}
                                {!apps.some(a=>asset.source==="awai://apps/"+a.appId) && <small>現在このアプリは利用できません。</small>}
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
                                端末に書き出す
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
