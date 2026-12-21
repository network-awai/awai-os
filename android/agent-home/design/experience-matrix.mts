import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {latestObservation,scenarios,validateObservations,type Observation,type Scenario} from "./experience-check.mts";

export type Target = Pick<Observation,"product"|"revision"|"environment"> & {kind:"fixture"|"product"};
export type Comparison = {scenarioIds:Scenario[]; targets:Target[]; observations:Observation[]};

// A column identifies one surface. Another revision, layout or help page
// cannot fill a gap. Keep the missing cell even if the entire column is empty.
function key(t:Target|Observation) {
  return JSON.stringify([t.product,t.revision,t.environment,t.kind]);
}
export function compare({scenarioIds,targets,observations}:Comparison) {
  if(!Array.isArray(scenarioIds) || !scenarioIds.length || new Set(scenarioIds).size!==scenarioIds.length ||
      scenarioIds.some(id=>!scenarios.some(s=>s[0]===id))) throw Error("Invalid scenario selection");
  if(!Array.isArray(targets) || !targets.length || targets.some(t=>!t.revision?.trim() || !t.environment?.trim() ||
      !["Awai","Codex","Orca"].includes(t.product) || !["fixture","product"].includes(t.kind)) ||
      new Set(targets.map(key)).size!==targets.length) throw Error("Invalid comparison targets");
  if(!Array.isArray(observations)) throw Error("Expected observations");
  validateObservations(observations);
  const selected=new Set(targets.map(key));
  const cells=new Map<string,Observation[]>();
  const references:Observation[]=[];
  const measured:Observation[]=[];
  for(const row of observations){
    if(!scenarioIds.includes(row.scenarioId)) continue;
    if(row.kind==="reference"){references.push(row);continue;}
    const column=key(row);
    if(!selected.has(column)) continue;
    measured.push(row);
    const id=row.scenarioId+column;
    const entries=cells.get(id)??[];
    entries.push(row);
    cells.set(id,entries);
  }
  const tasks=scenarioIds.map(id=>{
    const [scenarioId,title,precondition,intent,postcondition,stopCondition]=scenarios.find(s=>s[0]===id)!;
    return {scenarioId,title,precondition,intent,postcondition,stopCondition};
  });
  const evaluations=scenarioIds.flatMap(scenarioId=>targets.map(t=>{
    const id=scenarioId+key(t);
    const rows=cells.get(id)??[];
    const latest=latestObservation(rows);
    return {evaluationId:createHash("sha256").update(id).digest("hex"),scenarioId,
      product:t.product,revision:t.revision,environment:t.environment,kind:t.kind,
      outcome:latest?.outcome??"unknown",observationId:latest?.observationId??null,
      observationCount:rows.length};
  }));
  return {scenarios:tasks,evaluations,observations:measured,references};
}

// Read a local manifest. No client, model or device is contacted.
if(import.meta.main) console.log(JSON.stringify(compare(JSON.parse(readFileSync(0,"utf8"))),null,2));
