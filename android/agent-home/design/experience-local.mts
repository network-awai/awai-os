import {evaluate,type Observation} from "./experience-check.mts";
import {checkNote,pageNoteReport} from "./experience-note.mts";
import {modelChecks} from "./experience-route.mts";

// A generated plan and a successful read are distinct postconditions.
type LocalTrace=Parameters<typeof checkNote>[0]&{
  before:string;after:string;model:string;tokens:number;engine:string;internetPermission:boolean;
};
export function checkLocalPlan(trace:LocalTrace){
  return trace.before==="stored" && trace.after==="loaded" && trace.model==="qwen3-0.6b-q8_0" &&
    trace.engine==="llama.cpp" && trace.internetPermission===false && trace.requests===1 &&
    Number.isInteger(trace.tokens) && trace.tokens>0 && trace.tokens<=256 &&
    trace.modelPlan==="NOTE 2 AwaiReader";
}
const initial:LocalTrace={before:"stored",after:"loaded",model:"qwen3-0.6b-q8_0",engine:"llama.cpp",
  internetPermission:false,tokens:6,requests:1,modelPlan:"NOTE 2 アプリ名",confirmations:0,
  tabsBefore:0,tabsAfter:0,title:"",pageMarker:""};
const confirmed={...initial,modelPlan:"NOTE 2 AwaiReader",confirmations:1,tabsAfter:3,
  title:"ブラウザとファイル.md",pageMarker:"HomeSessionResource"};
const revision="44aca7b46c7cd172eba2b24c22e18c70c36eaa161ddff2d683e355a0bbb87aab";
function run(display:string,revision:string,observationId:string,observedAt:string,
  video:string,turnMs:number,trace:LocalTrace){
  const environment="Android 17 x86_64 private display "+display+", JNI QA bridge and signed sample provider";
  const valid=checkLocalPlan(trace);
  function score(scenarioId:"local-generation"|"page-note",pass:boolean,related:Observation[]){
    // Only configuration / session help was inspected on the other clients.
    const refs=related.filter(r=>r.kind==="reference").map(r=>({...r,scenarioId}));
    const row:Observation={scenarioId,environment,revision,kind:"fixture",product:"Awai",observedAt,
      observationId:observationId+"-"+scenarioId,outcome:pass?"pass":"fail",
      evidence:"sha256:"+video+" / "+JSON.stringify(trace)};
    return evaluate([...refs,row],row).find(r=>r.scenarioId===scenarioId)!;
  }
  return {trace,turnMs,plan:score("local-generation",valid,modelChecks.desktop.scenario.evidence),
    note:score("page-note",valid && checkNote(trace),pageNoteReport.desktop.scenario.evidence)};
}
export const localGeneration={
  scope:"One synthetic request per capture. Timings include verification, loading and generation. The QA host embeds the relay and engine. No product Activity, external web, ARM execution or boot claim.",
  modelSha256:"9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031",
  provider:pageNoteReport.provider,
  first:run("1440x900","1ee88571580cfaa2a7116ba74a5bd6a74452a880c17f61fabddb39fef5bf7041",
    "home4534-capture-1ee88571580c-9d3f53fc9.20261219200027519930","2026-12-19T20:00:27Z",
    "302875b36e8dbe2fcf89abe89452f1e787f8f98609ed9ae3d5502ae65049f60e",3990,initial),
  desktop:run("1440x900",revision,"home4534-capture-44aca7b46c7c-76b25b786.20261219200200293808","2026-12-19T20:02:00Z",
    "e18b74d6e806bd348d49661e4bd7439aa73a52c3562a6726c359c723d8f8c3a9",2873,{...confirmed,browserPage:2}),
  phone:run("412x914",revision,"home4534-capture-44aca7b46c7c-a23173b7b.20261219200234248525","2026-12-19T20:02:34Z",
    "5b6a080cccb10d4a1223f6ad1688e8bda6238b7d51d67c0927e4758b8bc651bf",3606,confirmed)
};
if(import.meta.main)console.log(JSON.stringify(localGeneration,null,2));
