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
