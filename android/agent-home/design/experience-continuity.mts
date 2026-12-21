import {evaluate,type Observation} from "./experience-check.mts";

// A read is a narrow shared outcome. It does not establish cross-app tool execution
// or that the other clients reproduce Android's document tabs.
type Lookup={sameSession:boolean;hasHistory:boolean;missingRejected:boolean};
export function exactLookup(r:Lookup){
  return r.sameSession===true && r.hasHistory===true && r.missingRejected===true;
}
type LookupRun=Lookup & Pick<Observation,"product"|"revision"|"environment"|"observedAt"|"evidence">;
const host="Android 17 x86_64 private display, QA host";
const cliAt="2026-12-19T20:28:11.319Z";
const revision="e747db976520df526dea9a1b4561ca4b81840ef9836d23a95603b3beb1d81ac0";
const save="home4534-capture-e747db976520-5606705a2.20261219203131139488";
const restore="home4534-capture-e747db976520-06782fa3a.20261219203220076816";
const lookupRuns:LookupRun[]=[
  {product:"Orca",revision:"1.4.311",environment:"Local agent CLI",observedAt:cliAt,
    evidence:"agent read --limit 1 returned the requested session and one nonempty entry. Unknown UUID: agent_unknown.",
    sameSession:true,hasHistory:true,missingRejected:true},
  {product:"Codex",revision:"0.177.3",environment:"Local app-server stdio",observedAt:cliAt,
    evidence:"thread/read matched the thread ID. thread/turns/list ascending summary limit 1 returned two items in the first turn. Unknown UUID: thread not loaded.",
    sameSession:true,hasHistory:true,missingRejected:true},
  {product:"Awai",revision,environment:host,observedAt:"2026-12-19T20:32:38Z",
    evidence:restore+" / SessionVault.open returned the saved turn sequence for matching ID and revision. Unknown UUID and stale revision returned null.",
    sameSession:true,hasHistory:true,missingRejected:true},
];
const rows:Observation[]=lookupRuns.map(({sameSession,hasHistory,missingRejected,...run})=>({
  ...run,scenarioId:"session-lookup",observationId:run.product+"-read-20261219",
  kind:run.product==="Awai"?"fixture":"product",outcome:exactLookup({sameSession,hasHistory,missingRejected})?"pass":"fail"
}));

type Reopen={
  processChanged:boolean; sourceRemoved:boolean; approved:boolean; labels:number[];
  visited:number[]; counts:number[]; noteMarker:string; newApprovalPending:boolean;
};
export function checkReference(r:Reopen) {
  return r.processChanged && r.sourceRemoved && r.approved && r.labels.join(",")==="2,3" &&
    r.visited.join(",")==="3,2,3,2" && r.counts.length===5 && r.counts.every(n=>n===2) &&
    r.noteMarker==="HomeSessionResource" && r.newApprovalPending===false;
}
const trace:Reopen={processChanged:true,sourceRemoved:true,approved:true,labels:[2,3],
  visited:[3,2,3,2],counts:[2,2,2,2,2],noteMarker:"HomeSessionResource",newApprovalPending:false};
const savedVideo="c0a753519580c2ed28046f6527b5d07edbccabc0033e8add92c37d0b9da1e81d";
const restoredVideo="adb9225dc53d51d797c60ec263cbec0138a24ee3f68342c26377818cfc5b6937";
const run:Observation={scenarioId:"page-reference",product:"Awai",environment:host,revision,kind:"fixture",
  outcome:checkReference(trace)?"pass":"fail",observationId:restore,observedAt:"2026-12-19T20:32:38Z",
  evidence:[save,savedVideo,"home4534-remove-before-restore-c40b7b66934e-937252259.20261219203213128063",restore,restoredVideo].join(" / ")};
const phone:Observation[]=[
  ["home4534-capture-630e85fe9ebd-3fda7f556.20261219203307072807","2026-12-19T20:33:11Z",
    "Android HWUI aborted during Vulkan initialization: Missing required swapchain extension. No frame or lookup result."],
  ["home4534-capture-630e85fe9ebd-3fda7f556.20261219203402151644","2026-12-19T20:34:32Z",
    "5df310a15456832edf9a81b1973ab9ab773a17a0314fd4cee7a106f7fe2515c0"],
  ["home4534-capture-630e85fe9ebd-3fda7f556.20261219203442057263","2026-12-19T20:35:12Z",
    "cbc5b8288339ba31514be9bca571379061700c28415e166b2c1b034ccdf62586"],
].map(([observationId,observedAt,artifact],i)=>({
  ...run,revision:"630e85fe9ebda6eb15a55f7ac483d9e85cb078deaa6c4ec39e71ced4af513c65",
  environment:host+" 412x914",observationId,observedAt,
  outcome:i===0?"blocked":run.outcome,evidence:run.evidence+" / "+(i===0?artifact:"sha256:"+artifact)
}));
export const continuity={
  scope:"One existing conversation per client. Read only. Different content, no timing comparison. Only the QA Android guest exercised page references and removal of the source.",
  lookup:evaluate(rows).find(s=>s.scenarioId==="session-lookup")!,
  desktop:evaluate([run],run).find(s=>s.scenarioId==="page-reference")!,
  phone:evaluate(phone,phone[0]).find(s=>s.scenarioId==="page-reference")!,
  trace,
};
if(import.meta.main)console.log(JSON.stringify(continuity,null,2));
