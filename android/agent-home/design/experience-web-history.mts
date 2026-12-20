import {baseline} from "./experience-baseline.mts";
import {evaluate} from "./experience-check.mts";

// The existing browser references establish scope only. A browser surface
// alone says nothing about the result of a conversational back/forward pair.
export const webHistoryComparison=evaluate(baseline.scenarios.flatMap(s=>s.evidence)
  .filter(r=>r.scenarioId==="web" && r.kind==="reference")
  .map(r=>({...r,scenarioId:"web-history" as const,observationId:r.observationId+"-history",
    evidence:r.evidence+" / back and forward not measured"})))
  .find(s=>s.scenarioId==="web-history")!;

export function assessWebHistory(t:{
  parent:string;child:string;unrelated:string;branch:string;selected:string[];
  newTabs:number;newReads:number;autoAttachments:number;foreignMoves:number;
}){
  const tabs=[t.parent,t.child,t.unrelated,t.branch];
  if(tabs.some(id=>!id?.trim()) || new Set(tabs).size!==4 || t.selected.length!==6 ||
     ![t.newTabs,t.newReads,t.autoAttachments,t.foreignMoves].every(n=>Number.isSafeInteger(n) && n>=0))
    return "blocked";
  // Starting at child, back/forward. Select the new branch and repeat.
  // Select the original child and repeat after its sibling exists.
  return [t.parent,t.child,t.parent,t.branch,t.parent,t.child].every((id,i)=>id===t.selected[i]) &&
    !t.newTabs && !t.newReads && !t.autoAttachments && !t.foreignMoves ? "pass":"fail";
}
