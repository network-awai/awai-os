import {test} from "node:test";
import assert from "node:assert/strict";
import {compare,type Target} from "../design/experience-matrix.mts";
import {positionComparison} from "../design/experience-replies.mts";
import type {Observation} from "../design/experience-check.mts";

const home:Target={product:"Awai",revision:"v1",environment:"phone",kind:"product"};
const row:Observation={...home,scenarioId:"unread-position",observationId:"a",evidence:"sample",
  outcome:"pass",observedAt:"2026-12-20T00:00:00Z"};

test("independently scoped peer measurements survive a missing Home product observation",()=>{
  const peers=positionComparison.evidence;
  const targets:Target[]=[home,{...home,kind:"fixture"},...peers.map(r=>({
    product:r.product,environment:r.environment,revision:r.revision,kind:"product" as const}))];
  const report=compare({scenarioIds:["unread-position","boot"],targets,observations:[
    ...peers,{...row,kind:"fixture"},{...row,observationId:"old",revision:"v0"},
    {...row,observationId:"large",environment:"desktop"},
    {...row,observationId:"doc",kind:"reference",outcome:"documented"}]});
  assert.deepEqual(report.evaluations.map(e=>e.outcome),
    ["unknown","pass","pass","blocked","unknown","unknown","unknown","unknown"]);
  assert.equal(report.evaluations[0].observationId,null);
  assert.equal(report.evaluations[0].observationCount,0);
  assert.equal(report.references[0].observationId,"doc");
  assert.equal(report.observations.length,3);
  assert.equal(new Set(report.evaluations.map(e=>e.evaluationId)).size,8);
  for(const e of report.evaluations) if(e.observationId)
    assert.ok(report.observations.some(r=>r.observationId===e.observationId && r.product===e.product &&
      r.scenarioId===e.scenarioId && r.kind===e.kind && r.environment===e.environment && r.revision===e.revision));
});
test("ties, subsequent recovery and changed surfaces keep deterministic links",()=>{
  const failed:Observation={...row,observationId:"f",outcome:"fail"};
  const blocked:Observation={...row,observationId:"b",outcome:"blocked"};
  const run=(observations:Observation[])=>compare({scenarioIds:[row.scenarioId],targets:[home],observations}).evaluations[0];
  const result=run([failed,blocked,row]);
  assert.deepEqual(result,run([row,blocked,failed]));
  assert.equal(result.observationId,"f");
  assert.equal(run([blocked,row]).outcome,"blocked");
  const next=run([failed,blocked,{...row,observedAt:"2026-12-20T00:01:00Z"}]);
  assert.deepEqual([next.outcome,next.observationCount,next.evaluationId],["pass",3,result.evaluationId]);
  assert.equal(run([{...row,product:"Orca"}]).outcome,"unknown");
  assert.equal(run([]).evaluationId,result.evaluationId);
});
test("reject ambiguous manifests, duplicates even outside scope and documentation masquerading as trials",()=>{
  const plan={scenarioIds:[row.scenarioId],targets:[home],observations:[row]};
  for(const targets of [[],[home,home],[{...home,environment:" "}],[{...home,revision:""}],
      [{...home,kind:"reference"} as unknown as Target]])
    assert.throws(()=>compare({...plan,targets}));
  assert.throws(()=>compare({...plan,scenarioIds:[]}));
  assert.throws(()=>compare({...plan,scenarioIds:[row.scenarioId,row.scenarioId]}));
  assert.throws(()=>compare({...plan,observations:[row,{...row,environment:"another"}]}));
  assert.throws(()=>compare({...plan,observations:[{...row,kind:"reference"}]}));
});
