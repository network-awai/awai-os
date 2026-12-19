import {evaluate,type Observation} from "./experience-check.mts";
import {checkLocalSession,localSession} from "./experience-local-session.mts";

// Same user task as local-session. Attribute the run to the whole installed set.
// Distinct Android processes are required here, not sufficient for product acceptance.
type SessionRun={
  home:number; agent:number; model:number;
  trace:Parameters<typeof checkLocalSession>[0];
  turns:{index:number; before:string; after:string; engineModel:string; plan:string; tokens:number; ms:number}[];
};
const plans=["NOTE 2 AwaiReader","NEXT","PREV","DOWN TargetApp","DOWN TargetApp","UP TargetApp","HISTORY"];
export function checkTransport(run:SessionRun){
  const pids=[run.home,run.agent,run.model];
  return new Set(pids).size===3 && pids.every(id=>Number.isSafeInteger(id)&&id>0) &&
    checkLocalSession(run.trace) && run.turns.length===plans.length &&
    plans.every((plan,i)=>{
      const t=run.turns[i];
      return t?.index===i+1 && t.plan===plan && t.engineModel==="qwen3-0.6b-q8_0" &&
        t.before===(i===0?"stored":"loaded") && t.after==="loaded" &&
        Number.isSafeInteger(t.tokens) && t.tokens>0 && t.tokens<=256 &&
        Number.isSafeInteger(t.ms) && t.ms>0;
    }) && run.trace.gestures.every((step,i)=>step.modelMs===run.turns[i+3].ms);
}

const packages={
  home:"c1537a763fe94f02db945b31e53dc82866d2e578ed74611e09d7f60e7dbd6be0",
  agent:"b95747e74b95cd94b759f08c04deb42010058f7e9f2e495707c6cee7e480c13c",
  model:"18d2bbcade9fb890c4e29b2e874503a190a0b1ed9f73a37944aae6a5df2038fb",
  reader:"f57ad68720451424e0441c5af35c34fecd6f4f23097222292b295a908925ee80",
};
const run:SessionRun={
  home:26527,agent:26608,model:26620,
  trace:{
    note:{modelPlan:"NOTE 2 AwaiReader",requests:1,confirmations:1,tabsBefore:0,tabsAfter:3,
      title:"ブラウザとファイル.md",pageMarker:"HomeSessionResource",browserPage:2},
    pages:[2,3,2],gestures:[
      {tool:"scroll_down",decision:"deny",modelMs:1603,readback:null,observed:0},
      {tool:"scroll_down",decision:"allow",modelMs:2121,readback:675,observed:675},
      {tool:"scroll_up",decision:"allow",modelMs:2145,readback:0,observed:0},
    ],
    tabCounts:[3,3,3,3,3,3,3,3,3,3,3,3],reopened:"HomeSessionResource",history:true,
  },
  turns:[
    {index:1,before:"stored",after:"loaded",engineModel:"qwen3-0.6b-q8_0",plan:"NOTE 2 AwaiReader",tokens:6,ms:3490},
    {index:2,before:"loaded",after:"loaded",engineModel:"qwen3-0.6b-q8_0",plan:"NEXT",tokens:1,ms:1817},
    {index:3,before:"loaded",after:"loaded",engineModel:"qwen3-0.6b-q8_0",plan:"PREV",tokens:2,ms:2286},
    {index:4,before:"loaded",after:"loaded",engineModel:"qwen3-0.6b-q8_0",plan:"DOWN TargetApp",tokens:3,ms:1603},
    {index:5,before:"loaded",after:"loaded",engineModel:"qwen3-0.6b-q8_0",plan:"DOWN TargetApp",tokens:3,ms:2121},
    {index:6,before:"loaded",after:"loaded",engineModel:"qwen3-0.6b-q8_0",plan:"UP TargetApp",tokens:3,ms:2145},
    {index:7,before:"loaded",after:"loaded",engineModel:"qwen3-0.6b-q8_0",plan:"HISTORY",tokens:2,ms:2591},
  ],
};
const target="home4534-scrollfixture-f57ad6872045-5d16cc646.20261219214713895593";
const video="77de25d34f6a862944f04184fdc5ee65e87a9e8f4cccd239bc72ac29c2714c65";
const row:Observation={
  scenarioId:"local-session",product:"Awai",kind:"fixture",revision:Object.values(packages).join("."),
  environment:"Android 17 x86_64 Cuttlefish, four QA packages, two private displays, fixed synthetic IPC",
  observationId:"home4534-capture-c1537a763fe9-3bbd36e67.20261219214718227734",observedAt:"2026-12-19T21:47:18.227Z",
  outcome:checkTransport(run)?"pass":"fail",evidence:target+" / sha256:"+video,
};
const refs=localSession.scenario.evidence.filter(r=>r.kind==="reference");
export const transport={
  packages,run,target,video,
  scope:"Test-only providers for fixed prompts, real readiness, relay and JNI. Automated inputs. No product Activity consent, cold boot, external site or comparative device run.",
  scenario:evaluate([...refs,row],row).find(r=>r.scenarioId===row.scenarioId)!,
};
if(import.meta.main) console.log(JSON.stringify(transport,null,2));
