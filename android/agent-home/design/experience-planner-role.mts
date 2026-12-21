import {evaluate,type Observation} from "./experience-check.mts";

// Compare the scope at which the human is consulted. These CLI observations
// cannot measure another product's actual prompts for a Manimani turn.
const references:Observation[]=[
  {product:"Codex",revision:"0.177.3",evidence:"codex --help exposes --ask-for-approval separately from the execution sandbox."},
  {product:"Orca",revision:"1.4.311",evidence:"orca agent show and agent send use a session ID. orca computer wait --help separates the session from its target app."},
].map(row=>({...row,product:row.product as "Orca"|"Codex",environment:"local CLI help",
  observedAt:"2026-12-20T00:48:00Z",observationId:"planner-cli-"+row.product,scenarioId:"planner-role",
  outcome:"documented",kind:"reference"}));
export const plannerComparison=evaluate(references).find(row=>row.scenarioId==="planner-role")!;

type ReviewCase="default"|"declined"|"active"|"free-text"|"quote"|"revoked"|"switched"|"restored"|"peer-changed";
export type PlannerTrace={
  kind:ReviewCase;
  // Counters require independent observations of both native screens.
  roleApprovals:number; homeReviews:number; modelReviews:number;
  delegated:number; generations:number; effects:number;
  source:string;
};
export function assessPlanner(rows:readonly PlannerTrace[]){
  const required:ReviewCase[]=["default","declined","active","free-text","quote","revoked","switched","restored","peer-changed"];
  const complete=required.every(kind=>rows.some(r=>r.kind===kind)) &&
    rows.filter(r=>r.kind==="active").length>=2 && new Set(rows.map(r=>r.source)).size===rows.length;
  const first=rows.findIndex(r=>r.kind==="active");
  const pass=complete && rows[first]?.roleApprovals===1 && rows.reduce((n,r)=>n+r.roleApprovals,0)===1 && rows.every((r,i)=>{
    if(!required.includes(r.kind) || !r.source.trim() || r.effects!==0 ||
       ![r.roleApprovals,r.homeReviews,r.modelReviews,r.delegated,r.generations].every(n=>n===0 || n===1)) return false;
    if(r.kind==="active" && rows.slice(first,i).some(p=>["revoked","switched","restored","peer-changed"].includes(p.kind))) return false;
    if(r.kind==="active") return r.delegated===1 && r.homeReviews===0 && r.modelReviews===1 && r.generations===1;
    if(r.roleApprovals!==0 || r.delegated!==0) return false;
    if(r.kind==="peer-changed") return r.modelReviews===0 && r.generations===0;
    if(r.kind==="declined") return r.homeReviews===1 && r.modelReviews===0 && r.generations===0;
    return r.homeReviews===1 && r.modelReviews===1 && r.generations===1;
  });
  return {outcome:pass?"pass":complete?"fail":"incomplete",turns:rows.length,
    approvals:rows.reduce((n,r)=>n+r.roleApprovals,0),handoffReviews:rows.reduce((n,r)=>n+r.homeReviews,0),
    modelReviews:rows.reduce((n,r)=>n+r.modelReviews,0)};
}
