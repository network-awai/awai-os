import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluate,type Observation} from "../design/experience-check.mts";
const row:Observation={product:"Awai",scenarioId:"turn",kind:"fixture",outcome:"pass",
  evidence:"sample",revision:"test",environment:"test",observedAt:"2026-12-19T16:00:00Z",observationId:"1"};
test("references and fixture playback cannot establish product acceptance",()=>{
 const scope=evaluate([row,{...row,observationId:"2",product:"Codex",kind:"reference",outcome:"documented"}]);
 const turn=scope.find(s=>s.scenarioId==="turn")!;
 assert.equal(turn.product,"unknown");assert.equal(turn.fixture,"pass");
 assert.equal(scope.find(s=>s.scenarioId==="boot")!.fixture,"unknown");
});
test("a subsequent failure is visible and duplicates are rejected",()=>{
 assert.throws(()=>evaluate([row,row]));
 assert.throws(()=>evaluate([{...row,kind:"reference"}]));
 assert.equal(evaluate([{...row,observationId:"2",outcome:"fail",observedAt:"2026-12-19T16:05:00Z"},row])
    .find(s=>s.scenarioId==="turn")!.fixture,"fail");
});

import {baseline} from "../design/experience-baseline.mts";
test("December evidence distinguishes rendered pages from Android Activity launch and arbitrary websites",()=>{
  const status=(id:string)=>baseline.scenarios.find(s=>s.scenarioId===id)!;
  assert.equal(status("app").fixture,"pass");
  assert.equal(status("launch").fixture,"fail");
  assert.equal(status("web").fixture,"unknown");
  assert.equal(status("boot").product,"blocked");
  assert.equal(baseline.scenarios.filter(s=>s.product==="pass").length,0);
});

import {sessions} from "../design/experience-sessions.mts";
test("keep a specific revision and display isolated while preserving comparison references",()=>{
  const [desktop,phone]=sessions.comparisons;
  const desktopResume=desktop.scenarios.find(s=>s.scenarioId==="multi-resume")!;
  assert.equal(desktopResume.fixture,"pass");
  assert.deepEqual(desktopResume.evidence.filter(r=>r.kind==="reference").map(r=>r.product),["Codex","Orca"]);
  assert.equal(phone.scenarios.find(s=>s.scenarioId==="multi-resume")!.fixture,"unknown");
  assert.equal(desktop.scenarios.find(s=>s.scenarioId==="screen")!.fixture,"unknown");
  assert.equal(sessions.outstanding.find(r=>r.scenarioId==="launch")!.outcome,"fail");
  for(const result of sessions.comparisons){
    assert.equal(result.coverage[1].passed,0);
    for(const c of result.coverage)assert.equal(c.total,c.passed+c.failed+c.blocked+c.unknown);
  }
});
test("same-time failure dominates a pass in either order, invalid scopes cannot broaden the query",()=>{
  const failed:Observation={...row,observationId:"failed",outcome:"fail"};
  for(const list of [[row,failed],[failed,row]])
    assert.equal(evaluate(list,row).find(s=>s.scenarioId==="turn")!.fixture,"fail");
  assert.throws(()=>evaluate([row],{environment:"",revision:"test"}));
  assert.throws(()=>evaluate([{...row,environment:" "}]));
});

import {outcome,proactive} from "../design/experience-proactive.mts";
test("a forced job alone, an incomplete stop check or duplicate receipt cannot pass proactive acceptance",()=>{
  const {trace,scenario}=proactive;
  assert.equal(outcome(trace.slice(0,3)),"blocked");
  assert.equal(outcome(trace.slice(0,-1)),"blocked");
  assert.equal(outcome(trace.map(s=>({...s,verified:s.stage!=="scoped-report"}))),"fail");
  assert.throws(()=>outcome(trace.map((s,i)=>i===4?{...s,run:trace[2].run}:s)));
  assert.throws(()=>outcome(trace.slice(1)));
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  assert.deepEqual(scenario.evidence.filter(r=>r.kind==="reference").map(r=>r.product),["Codex","Orca"]);
});

import {assessWebRun,webReview} from "../design/experience-web.mts";
test("offline pages and cancellation cannot combine into an approved web journey",()=>{
  const [denied,fixture]=webReview.controls;
  assert.equal(denied.result.refusal,"pass");
  assert.equal(fixture.result.offline,"pass");
  assert.ok(webReview.controls.every(c=>c.result.live==="unknown"));
  assert.equal(webReview.comparison?.product,"unknown");
  assert.equal(assessWebRun({...denied,requests:1}).refusal,"fail");
  assert.equal(assessWebRun({...fixture,kind:"live",requests:2}).live,"fail");
  assert.equal(assessWebRun({...fixture,kind:"live",requests:2,hops:fixture.hops.map(h=>({...h,consentRef:"same"}))}).live,"fail");
  assert.equal(assessWebRun({...fixture,hops:fixture.hops.map((h,i)=>({...h,sessionId:String(i)}))}).offline,"fail");
  assert.equal(assessWebRun({...fixture,tabs:[3,1,3]}).offline,"fail");
});

import {screen,assessScreen} from "../design/experience-screen.mts";
test("screen evidence requires denial and read-back in both directions, scoped to the two test packages",()=>{
  const scenario=screen.scenarios.find(s=>s.scenarioId==="cross-app")!;
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  assert.equal(screen.scenarios.find(s=>s.scenarioId==="launch")!.fixture,"unknown");
  assert.deepEqual(scenario.evidence.filter(r=>r.kind==="reference").map(r=>r.product).sort(),["Codex","Orca"]);
  const [a,b,c]=screen.gestures;
  assert.equal(assessScreen([{...a,observed:1},b,c],900),"fail");
  assert.equal(assessScreen([a,{...b,readback:670},c],900),"fail");
  assert.equal(assessScreen([a,b,{...c,observed:2}],900),"fail");
  assert.equal(assessScreen([a,b],900),"fail");
});

import {assessFollowUp} from "../design/experience-context.mts";
test("a correct local comparison cannot pass model fidelity or conceal a leak",()=>{
  const trace={tabs:[2,0,2],sources:["browser","none","turn"],attachmentSent:[true,false,true],
    pageAnswer:"HomeSession",separateAnswer:"資料なし",previousAnswer:"HomeSession",
    model:"HOMESSESSION",local:"HOMESESSION",displayed:"HOMESESSION 異なります HOMESSESSION"};
  assert.deepEqual(assessFollowUp(trace),{isolation:true,exact:false,reconciled:true});
  assert.equal(assessFollowUp({...trace,attachmentSent:[true,true,true]}).isolation,false);
  assert.equal(assessFollowUp({...trace,separateAnswer:"HomeSession"}).isolation,false);
  assert.equal(assessFollowUp({...trace,displayed:"HOMESESSION"}).reconciled,false);
});
import {compact,wide} from "../design/experience-context.mts";
test("context runs are fixture observations, with independent model errors on both displays",()=>{
  for (const r of [compact,wide]) {
    assert.equal(r.scenario.fixture,"pass");
    assert.equal(r.scenario.product,"unknown");
    assert.deepEqual(r.checks,{isolation:true,exact:false,reconciled:true});
    assert.deepEqual(r.scenario.evidence.filter(e=>e.kind==="reference").map(e=>e.product),["Codex","Orca"]);
  }
});

import {readiness} from "../design/experience-route.mts";
test("Home route agrees with Android package inspection and records no inference receipt",()=>{
  assert.ok(readiness.probes.every(p=>p.agrees));
  assert.deepEqual(readiness.probes.map(p=>p.requestable),[false,true,false,false]);
  assert.equal(readiness.display.fixture,"pass");
  assert.equal(readiness.display.product,"unknown");
});

import {readFileSync} from "node:fs";
import {checkSessionPublishers, publishers, javaSource} from "../design/session-publishers.mts";
test("native trust tables match the role model across the Home, Store and Itonami projects", () => {
  for (const [path, namespace] of [
    ["android/shared/src/network/awai/platform", "network.awai.platform"],
    ["apps/itonami/src-tauri/gen/android/app/src/main/java/network/itonami/app", "network.itonami.app"]
  ] as const) {
    const file = new URL("../../../" + path + "/SessionPublishers.java", import.meta.url);
    assert.equal(readFileSync(file, "utf8"), javaSource(namespace));
  }
});
test("the session APK lock requires three distinct publisher roles and four exact package IDs", () => {
  const [home, ...apps] = Object.values(publishers).map(([id, pkg, signerSha256]) => ({id, package:pkg, signerSha256}));
  const lock = {schema:"awai.desktop.standard-apps.v1", home, apps};
  assert.equal(checkSessionPublishers(lock), true);
  assert.equal(checkSessionPublishers({...lock, schema:"unknown"}), false);
  assert.equal(checkSessionPublishers({...lock, home:apps[0], apps:[home, ...apps.slice(1)]}), false);
  for (const entry of [home, ...apps]) {
    const bad = {...entry, signerSha256:"0".repeat(64)};
    assert.equal(checkSessionPublishers({...lock, apps:[...apps, bad]}), false);
    assert.equal(checkSessionPublishers({...lock, apps:[...apps, {...bad, id:"other"}]}), false);
    assert.equal(checkSessionPublishers({...lock, home:entry === home ? bad : home,
      apps:apps.map(app => app === entry ? bad : app)}), false);
  }
  assert.equal(checkSessionPublishers({...lock, apps:apps.slice(1)}), false);
  assert.equal(checkSessionPublishers({...lock, apps:apps.map(a => ({...a, signerSha256:home.signerSha256}))}), false);
});

import {launchReport} from "../design/experience-launch.mts";
test("reading in the conversation after a refusal does not establish foreground launch",()=>{
  assert.equal(launchReport.scope.find(s=>s.scenarioId==="launch")?.fixture,"blocked");
  assert.equal(launchReport.scope.find(s=>s.scenarioId==="launch-recovery")?.fixture,"pass");
  assert.ok(launchReport.scope.every(s=>s.product==="unknown"));
});

import {comparisonReport,checkPair} from "../design/experience-comparison.mts";
test("two sources need correct order, visibility, exact result and zero actions on both surfaces",()=>{
  for(const {trace,scenario} of [comparisonReport.phone,comparisonReport.desktop]){
    assert.equal(scenario.fixture,"pass");
    assert.equal(scenario.product,"unknown");
    assert.equal(scenario.evidence.filter(e=>e.kind==="reference").length,2);
    for (const change of [{slots:["browser","file"]},{previewVisible:false},{answerVisible:false},
      {approvedInputMatched:false},{answer:"15:30 → 13:00"},{automaticActions:1},{tabs:4}])
      assert.equal(checkPair({...trace,...change}).pass,false);
  }
});

import {resultReport} from "../design/experience-results.mts";
test("Android Intent cases and reference interfaces cannot pass product inference",()=>{
  for (const row of [resultReport.desktop,resultReport.phone,resultReport.osRelay.desktop]) {
    assert.equal(row.fixture,"pass");
    assert.equal(row.product,"unknown");
    assert.deepEqual(row.evidence.map(r=>r.kind),["reference","reference","fixture"]);
    assert.equal(row.evidence.some(r=>r.scenarioId==="turn"),false);
  }
});

import {updateChecks} from "../design/experience-route.mts";
test("replayed pilot versions and a live missing-peer check do not establish an installed product",()=>{
  assert.equal(new Set(updateChecks.map(s=>s.evidence[0].environment)).size,2);
  for(const result of updateChecks){
    assert.equal(result.fixture,"pass");
    assert.equal(result.product,"unknown");
    assert.equal(result.evidence.length,1);
  }
});

import {checkNote,pageNoteReport} from "../design/experience-note.mts";
test("one prompt keeps the review and produces the expected page note on both private displays",()=>{
  const {desktop,phone,before}=pageNoteReport;
  assert.deepEqual(before.operations,["OPEN","NEXT","SAVE"]);
  for(const {scenario,result} of [desktop,phone]) {
    assert.equal(scenario.fixture,"pass");
    assert.equal(scenario.product,"unknown");
    assert.equal(result.requests,before.requests-2);
    assert.equal(result.confirmations,before.confirmations);
    assert.deepEqual(scenario.evidence.filter(r=>r.kind==="reference").map(r=>r.product),["Codex","Orca"]);
    for(const change of [{tabsBefore:1},{tabsAfter:2},{confirmations:0},{pageMarker:"HomeSession"},{browserPage:1}])
      assert.equal(checkNote({...result,...change}),false);
  }
  assert.equal(desktop.result.browserPage,2);
  assert.equal(phone.result.browserPage,undefined);
});

import {createHash} from "node:crypto";
test("OS relay matches the Android source in cloud-itonami/itonami 2a3b0454",()=>{
  // Pin this small boundary across repositories. Advance with the matching Android
  // source and its relay cases, independently of the rest of the app and its grants.
  const activity=new URL("../../../apps/itonami/src-tauri/gen/android/app/src/main/java/network/itonami/app/ManimaniTurnActivity.java",import.meta.url);
  assert.equal(createHash("sha256").update(readFileSync(activity)).digest("hex"),
    "956c63a06aa01c508e3bf58f784b7b0bda0451c735eb551303570796a843b7ef");
});

import {modelChecks,missingModelCheck} from "../design/experience-route.mts";
test("a missing model must survive recheck with no prompts, replies or bypassing the relay",()=>{
  for(const {trace,scenario} of [modelChecks.desktop,modelChecks.phone]){
    assert.equal(scenario.fixture,"pass");
    assert.equal(scenario.product,"unknown");
    assert.deepEqual(scenario.evidence.filter(e=>e.kind==="reference").map(e=>e.product),["Codex","Orca"]);
    for(const change of [{states:["missing"]},{states:["missing","unknown"]},{deniedDirect:false},
      {deniedPayload:false},{turns:1},{recordedReply:true}])
      assert.equal(missingModelCheck({...trace,...change}),false);
  }
});

import {checkLocalPlan,localGeneration} from "../design/experience-local.mts";
test("Android local generation separates model output, exact plan, reviewed effect and product evidence",()=>{
  const {first,desktop,phone}=localGeneration;
  assert.equal(first.trace.after,"loaded");
  assert.equal(first.plan.fixture,"fail");
  assert.equal(first.note.fixture,"fail");
  assert.equal(first.trace.tabsAfter,0);
  for(const {trace,plan,note} of [desktop,phone]){
    for(const result of [plan,note]){
      assert.equal(result.fixture,"pass");
      assert.equal(result.product,"unknown");
      assert.deepEqual(result.evidence.filter(r=>r.kind==="reference").map(r=>r.product),["Codex","Orca"]);
    }
    for(const change of [{model:"other"},{engine:"remote"},{after:"stored"},{tokens:0},{tokens:257},
      {internetPermission:true},{modelPlan:first.trace.modelPlan},{requests:2}])
      assert.equal(checkLocalPlan({...trace,...change}),false);
    const pending={...trace,confirmations:0,tabsAfter:0};
    assert.equal(checkLocalPlan(pending),true);
    assert.equal(checkNote(pending),false);
  }
});

import {localSession,checkLocalSession,scorePlans} from "../design/experience-local-session.mts";
test("a single local session requires the note, page round trip, observed effects and history",()=>{
  const {trace,scenario,samples}=localSession;
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  assert.deepEqual(scenario.evidence.filter(r=>r.kind==="reference").map(r=>r.product).sort(),["Codex","Orca"]);
  assert.deepEqual(samples.slice(0,4).map(s=>s.result.exact),[1,2,5,7]);
  assert.equal(samples[3].alternate?.exact,5);
  assert.equal(samples[4].result.exact,7);
  assert.equal(samples[4].alternate?.exact,7);
  assert.throws(()=>scorePlans(["NEXT"],[]));
  for(const change of [{history:false},{tabCounts:[]},{tabCounts:[2,...trace.tabCounts.slice(1)]},
    {reopened:""},{pages:[2,2,2]},{note:{...trace.note,confirmations:0}}])
    assert.equal(checkLocalSession({...trace,...change}),false);
  for(const index of [0,1,2]){
    const copy=structuredClone(trace);
    copy.gestures[index].observed++;
    assert.equal(checkLocalSession(copy),false);
  }
});

import {continuity,exactLookup,checkReference} from "../design/experience-continuity.mts";
test("reading an existing session and rejecting an unknown ID is distinct from restoring exact page links",()=>{
 const {lookup,desktop,trace}=continuity;
 assert.deepEqual(lookup.evidence.map(r=>[r.product,r.kind,r.outcome]),[
   ["Orca","product","pass"],["Codex","product","pass"],["Awai","fixture","pass"]]);
 assert.equal(lookup.product,"unknown");
 assert.equal(desktop.product,"unknown");
 assert.equal(desktop.fixture,"pass");
 assert.equal(desktop.evidence.length,1);
 assert.deepEqual(continuity.phone.evidence.map(r=>r.outcome),["blocked","pass","pass"]);
 assert.equal(continuity.phone.product,"unknown");
 for(const field of ["sameSession","hasHistory","missingRejected"])
   assert.equal(exactLookup({sameSession:true,hasHistory:true,missingRejected:true,[field]:false}),false);
 for(const change of [{processChanged:false},{sourceRemoved:false},{approved:false},{labels:[3,3]},
   {visited:[3,3,3,2]},{counts:[2,3,2,2,2]},{noteMarker:""},{newApprovalPending:true}])
   assert.equal(checkReference({...trace,...change}),false);
});

import {checkChanges,checkpoints,foregroundRuns} from "../design/experience-changes.mts";
test("a foreground change must be timely, deduplicated, additive and leave selection under user control",()=>{
  assert.deepEqual(foregroundRuns.map(r=>[r.fixture,r.product]),[["pass","unknown"],["pass","unknown"]]);
  for (const [stage,change] of [
    ["move",{signal:"initial"}],["quiet",{answers:3}],["previous",{selected:null}],
    ["added",{appCount:0}],["added",{selected:"アプリの変更.md"}],
    ["question",{tabs:3}],["question",{selected:"予定の変更.md"}]
  ] as const) {
    assert.equal(checkChanges({...checkpoints,[stage]:{...checkpoints[stage],...change}}),false);
  }
});

import {agendaRuns,checkAgenda,replay} from "../design/experience-agenda.mts";
test("calendar QA requires actual output, a matching reread and rejection of late proposals",()=>{
  assert.deepEqual([replay.size,replay.letterOnly,replay.exact],[7,2,7]);
  assert.deepEqual(agendaRuns.map(r=>r.trace.stale),[false,false,true]);
  for (const {scope,trace} of agendaRuns) {
    assert.equal(scope.product,"unknown");
    assert.equal(scope.fixture,"pass");
    for (const change of [{noticeBeforeRequest:false},{requestCount:2},{outputTokens:0},{readsMatch:false},
      {answer:"A"},{tabs:1},{drafts:2},{discarded:!trace.discarded},{opened:!trace.opened}])
      assert.equal(checkAgenda({...trace,...change}),false);
  }
});

import {checkDocumentComparison,comparisonRuns} from "../design/experience-revisions.mts";
test("the page comparison keeps old and new reads distinct and restores without a provider",()=>{
  assert.deepEqual(comparisonRuns.map(r=>r.trace.mode),["read","restore"]);
  for (const {trace,result} of comparisonRuns) {
    assert.equal(result.product,"unknown");
    assert.equal(result.fixture,"pass");
    assert.deepEqual(result.evidence.map(r=>r.kind),["product","reference","fixture"]);
    for (const change of [{page:1},{before:trace.after},{after:trace.before},{otherPageVisible:true},
      {reads:trace.reads+1},{approvals:1},{opened:trace.selected},{selected:"集合案内.md"},{tabs:3}])
      assert.equal(checkDocumentComparison({...trace,...change}),false);
  }
});

import {movements,checkMovement,reopenRuns,checkReopen} from "../design/experience-browser-followup.mts";
test("phone follow-up retains the same local browser, wide Home stays split, reselection cancels a late save",()=>{
  assert.deepEqual(movements.map(x=>x.trace.layout),["compact","wide"]);
  for(const {trace,result} of movements) {
    assert.equal(result.fixture,"pass");
    assert.equal(result.product,"unknown");
    assert.deepEqual(result.evidence.map(x=>x.kind),["reference","reference","fixture"]);
    for(const change of [{pages:[2,2,2]},{tabCounts:[3,4,4,5]},{savedPageMatches:false},{commands:["SAVE"]},
      {composerAvailable:[true,false,true]},{targets:[2,1]}]) assert.equal(checkMovement({...trace,...change}),false);
  }
  assert.deepEqual(reopenRuns.map(x=>checkReopen(x.trace)),[false,true]);
  for (const change of [{cleared:false},{reopened:false},{command:"NONE"},{stopped:false},{after:4}])
    assert.equal(checkReopen({...reopenRuns[1].trace,...change}),false);
});

import {offlineCheck,replacements} from "../design/experience-route.mts";
test("same-signer replacements block readiness until both offline peers return",()=>{
  assert.equal(offlineCheck(replacements.previous),false);
  assert.ok(replacements.current.every(offlineCheck));
  assert.ok(!offlineCheck({...replacements.current[0],probes:1}));
  assert.ok(!offlineCheck({...replacements.current[1],turns:1}));
  assert.ok(!offlineCheck({...replacements.current[2],probes:0}));
});

import {checkTransport,transport} from "../design/experience-transport.mts";
test("cross-process local session requires seven measured turns, independent positions and restored state",()=>{
  const {run,scenario}=transport;
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  assert.equal(scenario.evidence.filter(x=>x.kind==="reference").length,2);
  for(const pid of [run.home,run.model,0]) assert.ok(!checkTransport({...run,agent:pid}));
  assert.ok(!checkTransport({...run,turns:run.turns.slice(1)}));
  for(const change of [{before:"loaded"},{after:"stored"},{tokens:0},{tokens:257},{plan:"NONE"},{engineModel:""},{index:2}])
    assert.ok(!checkTransport({...run,turns:[{...run.turns[0],...change},...run.turns.slice(1)]}));
  for(const i of [0,1,2]){
    const copy=structuredClone(run);
    copy.trace.gestures[i].observed+=1;
    assert.ok(!checkTransport(copy));
  }
});

import {checkReview,reviewReport} from "../design/experience-review.mts";
test("a missing request, truncated payload or ambiguous quote fails native review evidence",()=>{
  const {trace,scenario}=reviewReport;
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  for (const change of [{samples:0},{requestFirst:10},{exact:10},{malformed:false},{old240:12}])
    assert.ok(!checkReview({...trace,...change}));
});

import {bootReport,checkLaunchTrace} from "../design/experience-boot.mts";
test("dedicated Android QA retains comparison references without claiming release acceptance",()=>{
  const {trace,scenarios}=bootReport;
  assert.deepEqual(checkLaunchTrace(trace),{booted:true,opened:true,moved:true});
  assert.equal(checkLaunchTrace({...trace,after:trace.before}).booted,false);
  assert.equal(checkLaunchTrace({...trace,foreground:""}).opened,false);
  assert.equal(checkLaunchTrace({...trace,promptVisibleWithoutScroll:false}).moved,false);
  assert.equal(checkLaunchTrace({...trace,offsets:[0,307,307]}).moved,false);
  assert.ok(scenarios.every(s=>s.product==="unknown"));
  assert.equal(scenarios.find(s=>s.scenarioId==="launch")?.fixture,"pass");
  const web=scenarios.find(s=>s.scenarioId==="web")!;
  assert.equal(web.fixture,"unknown");
  assert.deepEqual(web.evidence.map(r=>r.product),["Codex","Orca"]);
});

import {packageEvents} from "../design/experience-package-events.mts";
test("a resident package-event capture does not promote periodic or product acceptance",()=>{
  assert.equal(packageEvents.trigger,"package-event");
  assert.equal(packageEvents.forcedJobs,0);
  assert.equal(packageEvents.scenario.fixture,"pass");
  assert.equal(packageEvents.scenario.product,"unknown");
  assert.equal(outcome(packageEvents.trace.slice(0,-1)),"blocked");
  assert.equal(proactive.scheduler,"forced");
  assert.notEqual(packageEvents.revision,proactive.revision);
  assert.deepEqual(packageEvents.scenario.evidence.filter(r=>r.kind==="reference").map(r=>r.product),["Codex","Orca"]);
});

import {appToolsReport,assessDiscovery} from "../design/experience-app-tools.mts";
test("inventory alone cannot pass provider discovery or prove a competing product's session result",()=>{
  const {scenario,observed}=appToolsReport;
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  assert.deepEqual(scenario.evidence.filter(r=>r.kind==="reference").map(r=>r.product),["Codex","Orca"]);
  assert.equal(assessDiscovery({eligible:14,readable:observed.readable}),"blocked");
  for(const change of [{cancelledPageCount:1},{unsupportedLaunched:true},{readable:["wrong"]},
    {confirmed:false},{returnedBy:"wrong"},{pageCount:0},{pageCount:13}])
    assert.equal(assessDiscovery({...observed,...change}),"fail");
});

import {assessModelRead,modelReadReport} from "../design/experience-model-read.mts";
test("read needs generation, a separate approval, correct provider and same-session evidence",()=>{
  const {scenario,observed,journey,input}=modelReadReport;
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  assert.notEqual(input,journey.input);
  assert.equal(assessModelRead({generatedTokens:1}),"blocked");
  assert.equal(assessModelRead({...observed,confirmation:undefined}),"blocked");
  for(const change of [{generatedTokens:0},{generatedTokens:NaN},{bridge:"wrong"},{engine:"wrong"},
    {confirmation:"wrong"},{selected:"wrong"},{returnedBy:"wrong"},{pages:0},{otherSessionTabs:1},
    {afterCancelPages:1},{afterDeclinePages:1},{beforeApprovalPages:1},{approvedOnce:false},
    {originalPage:1},{launched:true},{originalTabs:1}])
    assert.equal(assessModelRead({...observed,...change}),"fail");
});

import {assessLaunchReceipts,launchReceipts} from "../design/experience-launch-receipt.mts";
test("display confirmation requires fresh and reused foreground, and a matched opt-out control",()=>{
  const {samples,scenario}=launchReceipts;
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  assert.deepEqual(scenario.evidence.filter(r=>r.kind==="reference").map(r=>r.product),["Codex","Orca"]);
  const [warm,off,on]=samples;
  assert.equal(assessLaunchReceipts([warm,off]),"blocked");
  assert.equal(assessLaunchReceipts([warm,off,warm]),"blocked");
  assert.equal(assessLaunchReceipts([warm,{...off,dex:"other"},on]),"blocked");
  for(const change of [{sent:true},{received:true},{chat:"foreground"},{journal:"foreground"}])
    assert.equal(assessLaunchReceipts([warm,{...off,...change},on]),"fail");
  for(const change of [{focus:"other"},{drawnWithFocus:false},{sent:false},{received:false},{journal:"dispatched"},{reused:false}])
    assert.equal(assessLaunchReceipts([{...warm,...change},off,on]),"fail");
});

import {assessIntegrated,integrated} from "../design/experience-integrated.mts";
test("one offline build and one session keep MCP actions separate from the Freefall benchmark",()=>{
  const {turns,context,scenario}=integrated;
  assert.equal(scenario.fixture,"pass");
  assert.equal(scenario.product,"unknown");
  assert.equal(integrated.checks,16);
  assert.equal(integrated.homeActionsPerSecond,null);
  assert.equal(assessIntegrated(turns.slice(1),context),"blocked");
  assert.equal(assessIntegrated(turns,{...context,source:context.memo}),"blocked");
  const changeDown=(patch:Partial<typeof turns[number]>)=>
    assessIntegrated(turns.map(r=>r.ordinal===6?{...r,...patch}:r),context);
  for(const change of [{revision:"other"},{evidence:""},{evidence:turns[6].evidence},{ordinal:7}])
    assert.equal(changeDown(change),"blocked");
  for(const change of [{sessionAlias:"B"},{operation:"UP"},{result:"0 to 0 px"},
    {actionChecks:0},{modelChecks:1},{route:"freefall"},{route:"cua-driver"}])
    assert.equal(changeDown(change),"fail");
  for(const change of [{foreground:"other"},{restoredMemo:false},{restoredPage:1},{tabs:2}])
    assert.equal(assessIntegrated(turns,{...context,...change}),"fail");
});

import {assessLookup,lookupComparison,retrievalProbes,type LookupTrace} from "../design/experience-lookup.mts";
test("search reference probes and SDK results alone never stand in for Android navigation",()=>{
  assert.deepEqual(retrievalProbes.map(p=>[p.product,p.termInTitle,p.conversationReturned]),
    [["Codex",false,false],["Orca",false,true]]);
  assert.deepEqual([lookupComparison.product,lookupComparison.fixture],["unknown","unknown"]);
  const cases=["turn","tab","stale","busy","absent"] as const;
  const trace:LookupTrace[]=cases.map((kind,index)=>({
    case:kind,trial:"synthetic",source:"step-"+index,expectedSession:index<2?"B":"A",visibleSession:index<2?"B":"A",
    expectedLocation:index<2?kind:"initial",visibleLocation:index<2?kind:"initial",observedMatches:index===4?0:2,
    focused:index<2,draftKept:true,tabsKept:true,vaultReads:0,modelCalls:0,deviceActions:0,privateFields:0}));
  assert.equal(assessLookup(trace),"pass");
  assert.equal(assessLookup(trace.slice(1)),"incomplete");
  for(const patch of [{source:"step-1"},{trial:"other"},{visibleSession:"A"},{visibleLocation:"tab"},{focused:false},
    {draftKept:false},{tabsKept:false},{observedMatches:0},{vaultReads:1},{deviceActions:1},{privateFields:1},{modelCalls:1}]){
    assert.notEqual(assessLookup([{...trace[0],...patch},...trace.slice(1)]),"pass");
  }
});

import {savedLookupComparison,assessSavedProbe} from "../design/experience-lookup.mts";
test("reference commands and synthetic closed-chat retrieval cannot claim a visible Android restore",()=>{
  assert.deepEqual(savedLookupComparison.evidence.map(r=>r.product),["Codex","Orca"]);
  assert.equal(savedLookupComparison.product,"unknown");
  assert.equal(savedLookupComparison.fixture,"unknown");
  const sample={sameTitle:15,pages:3,uniqueHits:30,titleMatches:0,sequentialRestores:15,bodyOnlyMatches:1,
    opened:1,turn:2,excludedMatchCount:0,tabBodyMatchCount:0};
  assert.equal(assessSavedProbe(sample),"pass");
  for(const [k,n] of Object.entries(sample)) assert.equal(assessSavedProbe({...sample,[k]:n+1}),"fail");
});
