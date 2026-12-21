import {evaluate,type Observation} from "./experience-check.mts";

const scenarioId="stop-control";
const references:Observation[]=[
  {product:"Codex",revision:"0.177.3",environment:"codex --help",
    observationId:"codex-scroll-policy-20261220",observedAt:"2026-12-20T08:49:24Z",
    evidence:"Sandbox and approval policies are selectable. No measurement of an in-flight Stop control.",
    scenarioId,kind:"reference",outcome:"documented"},
  {product:"Orca",revision:"1.4.311",environment:"orca computer --help",
    observationId:"orca-scroll-policy-20261220",observedAt:"2026-12-20T08:49:24Z",
    evidence:"Wait for a control and scroll by element or window coordinate. No measurement of Stop reachability.",
    scenarioId,kind:"reference",outcome:"documented"},
];
export const stopComparison=evaluate(references).find(r=>r.scenarioId===scenarioId)!;

export type StopTrial={
  mode:"phone"|"desktop";edge:boolean;phase:"normal"|"initial"|"zero"|"continue"|"stop"|"early";
  calls:number;dispatches:number;first:boolean;zero?:boolean;firstMove?:boolean;continue?:boolean;
  complete?:boolean;blocked:boolean;count:boolean;stops:number;
};
// first = control present at dispatch. zero = permission for the first movement.
// firstMove acknowledges the provider's first receipt, not another permission.
export function assessStopControl(rows:StopTrial[]){
  if(rows.length!==24) return false;
  for(const mode of ["phone","desktop"]) for(const edge of [false,true]) {
    for(const phase of ["normal","initial","zero","continue","stop","early"]) {
      const r=rows.find(t=>t.mode===mode && t.edge===edge && t.phase===phase);
      const dispatch=phase!=="early" && phase!=="initial";
      const moved=dispatch && phase!=="zero";
      if(!r || r.calls!==1 || r.first!==dispatch || r.dispatches!==Number(dispatch) ||
          r.stops!==r.dispatches || r.blocked!==["initial","zero","continue"].includes(phase) ||
          r.zero!==(dispatch?moved:undefined) || r.firstMove!==(moved?true:undefined) ||
          r.continue!==(moved?phase==="normal":undefined) || r.count!==(phase==="continue") ||
          r.complete!==(phase==="normal"?true:undefined)) return false;
    }
  }
  return true;
}
