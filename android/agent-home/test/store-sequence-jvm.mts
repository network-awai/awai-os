// Exercise the production JS-to-Android vocabulary without a device grant.
import {execFileSync} from "node:child_process";
import {mkdirSync,mkdtempSync} from "node:fs";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import {create,deviceRequest,requestLaunch,storeReview} from "../src/session.ts";
import {beginPlan} from "../src/manimani.ts";
import {prepareWorkflow,continueWorkflow} from "../src/workflow.ts";

const appId="network.awai.store",apps=[{appId,label:"ストア"}],screen=new Set([appId]);
const support={pages:screen,screen,screenLaunch:screen,sequence:screen,edge:screen};
const goals:string[]=[];
for(const down of [true,false]) for(const count of [2,3,4,5,0]){
  const s=create("test"+goals.length);
  const movement=count?(down?"下へ":"上へ")+count+"回":down?"末尾まで":"先頭まで";
  const input="ストアを開いて"+movement+"スクロールして";
  const plan=prepareWorkflow(s,input,apps,support)!;
  const answer="OPEN "+(count?(down?"DOWN ":"UP ")+count:down?"END":"START");
  beginPlan(s,input);
  const turn=deviceRequest(s,"plan",input,()=>{});
  assert.ok(turn.resolve(turn.id,answer,{outcome:"generated",model:"fixture",engine:"llama.cpp",tokens:3},"reviewed"));
  assert.ok(plan.finish!(s,true,turn.record.stepId,answer,apps,support));
  const id=s.steps.at(-1)!.stepId;
  const launch=requestLaunch(s,s,id,apps,screen,{supportsSequence:()=>true,supportsEdge:()=>true})!;
  launch.receipt(launch.id,appId,"awaiting");
  assert.ok(launch.receipt(launch.id,appId,"store-sequence-foreground"));
  assert.ok(continueWorkflow(s,s,id,apps,support));
  goals.push(storeReview(s,id,launch.id)!.tool);
}
const file=(name:string)=>fileURLToPath(new URL(name,import.meta.url));
const base=file("../../../.agent-output/");
mkdirSync(base,{recursive:true});
const classes=mkdtempSync(base+"store-sequence-jvm-");
execFileSync("javac",["--release","17","-encoding","UTF-8","-d",classes,
  file("../../shared/src/network/awai/platform/StoreSequence.java"),file("java/StoreSequenceCases.java")]);
process.stdout.write(execFileSync("java",["-cp",classes,"network.awai.platform.StoreSequenceCases",...goals]));
