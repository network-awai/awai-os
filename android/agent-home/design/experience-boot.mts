import {baseline} from "./experience-baseline.mts";
import {evaluate, type Observation, type Scenario} from "./experience-check.mts";

// Evidence from a dedicated first-party QA guest. The matching product IDs do
// not imply release signing. Keep all four package digests in the build scope.
const packages = {
  "network.awai.home": "5dda9a854a8c3f447ed3897106d6cfd5cf3d5d307c703f139b893aa1ede71096",
  "network.itonami.app": "77815a2eed408823d1212d865cacf42331b0b8483430030a64c1193ff4eaab31",
  "network.awai.murakumo": "2838e63f2748051fe5b1e6c0e4a55c1c9fec6c016b21b95e871058685f0463bc",
  "network.awai.reader4534": "47a6bd53fec0571ea6c6d922b52bb35635ed3184e6d13d3c226a70abed0e81e9"
};
const revision=Object.values(packages).join(".");
const environment="Android 17 x86_64 Cuttlefish 1440x900, WebView 149, QA pins, offline Reader";
const video="sha256:c68815bf1870e823a810d2af144c26e540bc1446f73e3d68fe2a94cdeb77736c";
const boot="home4534-from-off-a4a4b288e633.20261219223040919226";
const session="home4534-dedicated-actions-5b5ed78554ce.20261219223116410541";
const reply="home4534-dedicated-actions-b1f5cf23e6a9.20261219223251566166";

type LaunchTrace={
  before:string; after:string; bootComplete:boolean; home:string; composer:boolean;
  requested:string; foreground:string; returnedToChat:boolean;
  promptVisibleWithoutScroll:boolean; offsets:number[];
};
export function checkLaunchTrace(t:LaunchTrace){
  const booted=!!t.before && !!t.after && t.before!==t.after && t.bootComplete &&
    t.home==="network.awai.home/.HomeActivity" && t.composer;
  const opened=booted && t.requested==="network.awai.reader4534" &&
    t.foreground===t.requested+"/.Reader";
  const [start,down,up]=t.offsets;
  const moved=opened && t.returnedToChat && t.promptVisibleWithoutScroll &&
    t.offsets.length===3 && t.offsets.every(x=>Number.isSafeInteger(x)&&x>=0) && down>start && up===start;
  return {booted,opened,moved};
}

// Manual readback of Android window focus, masked screenrecord and MCP results.
// The first driver stopped at a foreground guard. The same recording continues
// with two independently validated test inputs. No dialog text is captured.
const trace:LaunchTrace={
  before:"9060f27d-45d0-4c4a-97aa-7b872ed75800",after:"6887e709-69b8-4c92-b7a6-aad10c5b7297",
  bootComplete:true,home:"network.awai.home/.HomeActivity",composer:true,
  requested:"network.awai.reader4534",foreground:"network.awai.reader4534/.Reader",
  returnedToChat:true,promptVisibleWithoutScroll:true,offsets:[0,307,0]
};
const {booted,opened,moved}=checkLaunchTrace(trace);
const evidence:[Scenario,string,boolean,string][]=[
  ["boot",boot,booted,"Stopped guest, Android logo, credential screen, then default Home with composer. Setup completed earlier."],
  ["page-note",session,true,"Page 2 of the Reader MCP fixture produced app, browser and Markdown tabs after the local read confirmation."],
  ["browse",session,true,"NEXT from the selected Markdown followed HomeMemoOrigin to page 3/4. Three tabs retained."],
  ["launch",session,opened,"Window focus matched the requested Reader Activity. Home itself reported only dispatch."],
  ["cross-app",session,moved,"Reader stayed visible in PiP. The pending buttons appeared without manual thread scrolling. Reader headings and offsets changed in both directions."],
  ["turn",reply,true,"Android task 12 included the three native Activities. Home accepted the reply and displayed qwen3-0.6b-q8_0, llama.cpp, 14 output tokens. No semantic quality score."]
];
const rows:Observation[]=evidence.map(([scenarioId,run,passed,detail])=>({
  scenarioId,product:"Awai",environment,revision,kind:"fixture",outcome:passed?"pass":"fail",
  evidence:detail+" "+video,observedAt:"2026-12-19T22:34:15Z",observationId:run+"."+scenarioId
}));
const references=baseline.scenarios.flatMap(s=>s.evidence.filter(r=>r.kind==="reference"));
export const bootReport={
  video,packages,trace,environment,
  inputs:"Canned Japanese requests pasted by a test helper. Local QA buttons exercised by automation. Protected windows masked. No external web or shared guest access.",
  sourceClips:[
    "b7ca7f0466a506fba4ac2bd28a9e56c2310c14740e8c8dad229b7f154230439b",
    "a8456e3fb5ee3c4b05eb23d8ea60ece372c5642b8f04d7012653c49a7d120cde",
    "af59b1b36237b0baeee68c67c2ac010b5660dc0a5342e48e21253cf47c243267"
  ],
  scenarios:evaluate([...rows,...references],{revision,environment})
};
if(import.meta.main) console.log(JSON.stringify(bootReport,null,2));
