import {evaluate,type Observation} from "./experience-check.mts";

// Same local Codex conversation in both probes. No thread ID, transcript,
// input term, title, path or snippet is persisted in the report.
export const retrievalProbes=[
  {product:"Codex",revision:"0.177.3",environment:"app-server stdio, thread/list",
    observedAt:"2026-12-20T01:12:53Z",method:"includedThreadIds restricted to the current thread, limit 1",
    titlePrefix:true,termInTitle:false,conversationReturned:false,negativeAbsent:true,
    evidence:"Metadata-only thread/read returned the requested ID with zero turns. thread/list returned it unfiltered and by title prefix, but not for the body term or a new random UUID control."},
  {product:"Orca",revision:"1.4.311",environment:"CLI search --scope conversation --limit 30",
    observedAt:"2026-12-20T01:12:54Z",method:"Inspect only the current Codex session ID in the result page",
    titlePrefix:null,termInTitle:false,conversationReturned:true,negativeAbsent:true,
    evidence:"Result session ID matched. User evidence contained both tokens of the hyphenated term. The snippet did not include the literal hyphenated string. A new random UUID control returned no hits."}
] as const;
const anchors:Observation[]=retrievalProbes.map(p=>({product:p.product,revision:p.revision,
  environment:p.environment,observedAt:p.observedAt,observationId:"lookup-cli-"+p.product,
  scenarioId:"live-lookup",kind:"reference",outcome:"documented",evidence:p.evidence}));
export const lookupComparison=evaluate(anchors).find(r=>r.scenarioId==="live-lookup")!;

// Require separate observations of the visible target and navigation, not a
// successful search response. Aliases only, no message contents or terms.
// vaultReads counts conversation listing and opening, not watcher status.
export type LookupTrace={
  case:"turn"|"tab"|"stale"|"busy"|"absent";
  trial:string;source:string;
  expectedSession:string;visibleSession:string;
  expectedLocation:string;visibleLocation:string;
  observedMatches:number;focused:boolean;draftKept:boolean;tabsKept:boolean;
  vaultReads:number;modelCalls:number;deviceActions:number;privateFields:number;
};
export function assessLookup(rows:readonly LookupTrace[]){
  const required=["turn","tab","stale","busy","absent"];
  if(!rows.length || required.some(k=>!rows.some(r=>r.case===k)) ||
      new Set(rows.map(r=>r.source)).size!==rows.length || !rows[0].trial.trim() ||
      rows.some(r=>r.trial!==rows[0].trial || !r.source.trim())) return "incomplete";
  return rows.every(r=>required.includes(r.case) && !!r.expectedSession.trim() && !!r.expectedLocation.trim() &&
    r.expectedSession===r.visibleSession && r.expectedLocation===r.visibleLocation &&
    Number.isSafeInteger(r.observedMatches) && (r.case==="absent"?r.observedMatches===0:r.observedMatches>0) &&
    r.focused===(r.case==="turn" || r.case==="tab") && r.draftKept===true && r.tabsKept===true &&
    [r.vaultReads,r.modelCalls,r.deviceActions,r.privateFields].every(n=>n===0)) ? "pass":"fail";
}
// A resume selector does not demonstrate body search. Indexed search alone
// does not demonstrate a visible jump. Keep separate comparison dimensions.
const savedAnchors:Observation[]=[
  {product:"Codex",revision:"0.177.3",environment:"codex resume --help",
    evidence:"Picker, session name or UUID, --last. No body lookup tested by this command."},
  {product:"Orca",revision:"1.4.311",environment:"orca search --help",
    evidence:"Conversation scope searches user and assistant turns. Opening the matching turn was not measured."}
].map((p):Observation=>({...p,product:p.product as "Orca"|"Codex",scenarioId:"saved-lookup",
  observedAt:"2026-12-20T01:45:40Z",kind:"reference",outcome:"documented",observationId:"saved-lookup-"+p.product}));
export const savedLookupComparison=evaluate(savedAnchors).find(r=>r.scenarioId==="saved-lookup")!;

// This checks a synthetic worst-case retrieval probe, not the Android UI.
// One search still decrypts the catalog, so count restores, not entries read.
export function assessSavedProbe(p:{
  sameTitle:number;pages:number;uniqueHits:number;titleMatches:number;sequentialRestores:number;
  bodyOnlyMatches:number;opened:number;turn:number;excludedMatchCount:number;tabBodyMatchCount:number
}){
  return p.sameTitle===15 && p.pages===3 && p.uniqueHits===30 && p.titleMatches===0 &&
    p.sequentialRestores===15 && p.bodyOnlyMatches===1 && p.opened===1 && p.turn===2 &&
    p.excludedMatchCount===0 && p.tabBodyMatchCount===0 ? "pass" : "fail";
}
if(import.meta.main) console.log(JSON.stringify({retrievalProbes,lookupComparison,savedLookupComparison},null,2));
