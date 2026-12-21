import {evaluate,type Observation} from "./experience-check.mts";

// Synthetic "集合案内", with a second page of the same title as the first.
// Codex exercised a local file. Only the Awai traces test Android permissions and page selection.
type Comparison={
  mode:"read"|"restore"; page:number; before:string; after:string; reads:number;
  approvals:number; otherPageVisible:boolean; tabs:number; selected:string; opened:string;
};
export function checkDocumentComparison(t:Comparison) {
  if (t.page!==2 || t.before!=="東口 10:00" || t.after!=="西口 10:30" || t.otherPageVisible!==false ||
      t.selected!=="2回目 · 集合案内.md") return false;
  if (t.mode==="read") return t.approvals===2 && t.reads===2 && t.tabs===5 && t.opened==="1回目 · 集合案内.md";
  return t.mode==="restore" && t.approvals===0 && t.reads===0 && t.tabs===4 && t.opened==="2回目 · 集合案内";
}

const revision="edfd896ef94c7c24051789201b48f31e7042f42fdb331280dec84ff3a1f151f6";
const shared={page:2,before:"東口 10:00",after:"西口 10:30",otherPageVisible:false,selected:"2回目 · 集合案内.md"};
const runs=[
  {environment:"Android 17 x86_64 QA 1440x900",observedAt:"2026-12-19T21:10:49Z",
    observationId:"home4534-capture-edfd896ef94c-8136c175d.20261219211025250594",
    evidence:"Same-signer reader, page 2. Qwen3 0.6B Q8_0 proposed NOTE 2 AwaiReader twice. Two automated confirmations. Home compared snapshots locally and reopened the first memo.",
    videoSha256:"8560df966a0374473fb5dbe8e2c6c56ef9a3cb452625f60ec3529dfc59fd6876",
    trace:{...shared,mode:"read",reads:2,approvals:2,tabs:5,opened:"1回目 · 集合案内.md"}},
  {environment:"Android 17 x86_64 QA 412x914",observedAt:"2026-12-19T21:11:08.932Z",
    observationId:"home4534-capture-edfd896ef94c-3088b17c0.20261219211108932250",
    evidence:"Restored the earlier QA save home4534-capture-c639a3e06a63-60ea55aa9.20261219210738082152 after updating Home and uninstalling the reader. Opened the newer page offline.",
    videoSha256:"d2ae0aa8d647bf6e5cca1d7558b7b9bee3f5d28296abf642d505d217680b84a3",
    trace:{...shared,mode:"restore",reads:0,approvals:0,tabs:4,opened:"2回目 · 集合案内"}}
] as const;
const observedAt="2026-12-19T21:03:29.159Z";
const rows:Observation[]=[
  {scenarioId:"source-change",product:"Codex",revision:"codex-cli 0.177.3",kind:"product",outcome:"pass",
    environment:"Local app-server stdio",observedAt,observationId:"codex-local-change-20261219",
    evidence:"fs/readFile matched both versions of one synthetic file. Scoped fs/watch notified once, then unwatch succeeded. No Android page or UI test."},
  {scenarioId:"source-change",product:"Orca",revision:"1.4.311",kind:"reference",outcome:"documented",
    environment:"CLI help",observedAt,observationId:"orca-diff-help-20261219",
    evidence:"file diff help documents a worktree diff tab. No execution or page identity test."}
];
export const comparisonRuns=runs.map(({trace,videoSha256,...run})=>{
  const observation:Observation={...run,revision,scenarioId:"source-change",product:"Awai",kind:"fixture",
    outcome:checkDocumentComparison(trace)?"pass":"fail"};
  const result=evaluate([...rows,observation]).find(s=>s.scenarioId==="source-change")!;
  return {trace,videoSha256,result};
});
