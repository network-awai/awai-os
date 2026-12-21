import {evaluate,type Observation} from "./experience-check.mts";

// Compare only stable ordering within each product. A Codex turn,
// an Orca entry and a Home message are different units.
type Probe={
  sameSession:boolean; missingRejected:boolean; small:number; large:number;
  distinct:number; recentAt:"start"|"end"; prefix:boolean; suffix:boolean;
};
export function assessRecentHistory(r:Probe){
  return r.sameSession===true && r.missingRejected===true && r.small===2 && r.large===4 &&
    r.distinct===4 && (r.recentAt==="start"?r.prefix===true && r.suffix===false:
      r.recentAt==="end" && r.suffix===true && r.prefix===false);
}

// Local read-only CLI probes. No new agent turn, navigation or message content.
const observations:Observation[]=[
  {product:"Codex" as const,revision:"0.177.3",observedAt:"2026-12-20T06:38:12.741Z",
    environment:"app-server stdio, descending thread/turns/list with itemsView notLoaded",
    evidence:"thread/read matched. First two turn IDs matched the prefix of four. The next cursor returned the other pair. Unknown thread rejected.",
    recentAt:"start" as const,prefix:true,suffix:false},
  {product:"Orca" as const,revision:"1.4.311",observedAt:"2026-12-20T06:38:11.457Z",
    environment:"local agent read with limits 2 and 4",
    evidence:"Session matched both times. Two complete entries matched the suffix of four by in-memory equality. Unknown session returned agent_unknown.",
    recentAt:"end" as const,prefix:false,suffix:true}
].map(({recentAt,prefix,suffix,...row})=>({...row,kind:"product",scenarioId:"recent-history",
  observationId:"recent-"+row.product+"-20261220-0638",
  outcome:assessRecentHistory({sameSession:true,missingRejected:true,small:2,large:4,
    distinct:4,recentAt,prefix,suffix})?"pass":"fail"}));
export const recentHistoryComparison=evaluate(observations).find(r=>r.scenarioId==="recent-history")!;
