import {test} from "node:test";
import assert from "node:assert/strict";
import {stopReachable} from "../src/stop-control.ts";
import {assessStopControl,stopComparison,type StopTrial} from "../design/experience-stop-control.mts";

function control(){
  const child={},view={visualViewport:{offsetLeft:10,offsetTop:5,width:300,height:400},
    getComputedStyle:()=>({pointerEvents:"auto"})};
  const rect={left:20,top:10,width:80,height:48};
  const doc={defaultView:view,elementFromPoint:(_x:number,_y:number):unknown=>child};
  const button={ownerDocument:doc,isConnected:true,dataset:{stepId:"run"},matches:()=>false,
    closest:():unknown=>null,checkVisibility:()=>true,getBoundingClientRect:()=>rect,
    contains:(hit:unknown)=>hit===child || hit===button};
  const ready=()=>stopReachable(button as unknown as HTMLButtonElement,"run");
  return {button,doc,view,rect,ready};
}
test("a child or the button itself must receive the centre and four corner probes",()=>{
  const {button,doc,ready}=control();
  assert.ok(ready());
  doc.elementFromPoint=()=>button;
  assert.ok(ready());
  for(const [x,y] of [[60,34],[49,23],[71,23],[49,45],[71,45]]){
    doc.elementFromPoint=(a,b)=>a===x && b===y?{}:button;
    assert.equal(ready(),false);
  }
  doc.elementFromPoint=()=>null;
  assert.equal(ready(),false);
  doc.elementFromPoint=()=>{throw Error("unavailable")};
  assert.equal(ready(),false);
});
test("stale, hidden, disabled, inert, clipped and unmeasurable controls cannot release motion",()=>{
  assert.equal(stopReachable(null,"run"),false);
  for(const change of [
    {isConnected:false},{dataset:{stepId:"old"}},{matches:()=>true},{closest:()=>({})},
    {checkVisibility:()=>false},{checkVisibility:undefined},
  ]){
    const {button,ready}=control();
    Object.assign(button,change);
    assert.equal(ready(),false);
  }
  const {view,rect,ready}=control();
  view.getComputedStyle=()=>({pointerEvents:"none"});
  assert.equal(ready(),false);
  view.getComputedStyle=()=>({pointerEvents:"auto"});
  rect.width=rect.height=24;
  assert.ok(ready());
  rect.width=23;
  assert.equal(ready(),false);
  rect.width=24;
  view.visualViewport.offsetTop=11;
  assert.equal(ready(),false);
  view.visualViewport.offsetTop=0;
  view.visualViewport.width=33;
  assert.equal(ready(),false);
  rect.left=NaN;
  assert.equal(ready(),false);
});
test("require all phases, both goals and both layouts without treating a CLI reference as a pass",()=>{
  assert.equal(stopComparison.product,"unknown");
  assert.deepEqual(stopComparison.evidence.map(r=>r.product),["Codex","Orca"]);
  const rows:StopTrial[]=[];
  for(const mode of ["desktop","phone"] as const)for(const edge of [true,false]){
    const common={mode,edge,calls:1,count:false,blocked:false,dispatches:0,stops:0,first:false};
    const sent={...common,dispatches:1,first:true,stops:1};
    const moved={...sent,zero:true,firstMove:true,continue:false};
    rows.push({...common,phase:"early"},{...common,phase:"initial",blocked:true},
      {...sent,phase:"zero",zero:false,blocked:true},{...moved,phase:"stop"},
      {...moved,phase:"continue",count:true,blocked:true},{...moved,phase:"normal",continue:true,complete:true});
  }
  assert.ok(assessStopControl(rows));
  assert.equal(assessStopControl(rows.slice(1)),false);
  rows[4].continue=true;
  assert.equal(assessStopControl(rows),false);
});
