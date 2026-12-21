import {evaluate,type Observation} from "./experience-check.mts";

// Measurements are synthetic inputs on one Cuttlefish instance. A local
// reader tab is not a live HTTPS request, and a document is not a grant.
type Movement={
  layout:"compact"|"wide"; pages:number[]; tabCounts:number[];
  composerAvailable:boolean[]; targets:number[]; commands:string[]; savedPageMatches:boolean;
};
export function checkMovement(t:Movement){
  const exact=(a:unknown[],b:unknown[])=>a.length===b.length && b.every((x,i)=>x===a[i]);
  return exact(t.commands,["NOTE 2 AwaiReader","PREV","NEXT","SAVE"]) &&
    exact(t.pages,[2,1,2]) && exact(t.tabCounts,[3,3,3,4]) &&
    exact(t.composerAvailable,[true,true,true]) && t.savedPageMatches===true &&
    (t.layout==="wide" ? t.targets.length===0 : t.layout==="compact" && exact(t.targets,[2,1,2]));
}
type Reopen={cleared:boolean;reopened:boolean;command:string;before:number;after:number;stopped:boolean};
export function checkReopen(t:Reopen){
  return t.cleared===true && t.reopened===true && t.command==="SAVE" &&
    t.before===3 && t.after===t.before && t.stopped===true;
}
const reference:Observation[]=[
  {scenarioId:"browser-followup",product:"Codex",kind:"reference",outcome:"documented",
    environment:"Public documentation",revision:"2026-12-19",observationId:"codex-split-20261219",
    observedAt:"2026-12-19T21:23:48Z",evidence:"https://developers.openai.com/codex/app/browser/ · Arrange tabs and chat, full and split view."},
  {scenarioId:"browser-followup",product:"Orca",kind:"reference",outcome:"documented",
    environment:"CLI help",revision:"1.4.311",observationId:"orca-page-20261219",
    observedAt:"2026-12-19T21:23:48Z",evidence:"orca tab show --page selects a stable page id. No phone UI test."}
];

const revision="83a41e0992c1b3b660e4c82511f3798bf0c73cfec2400ec5c3b42d2a12fe05fe";
const reader="20ead2b3125ac06da5214057a69534a4d0a293b904300510a2573ea90d31cad7";
const runs:{layout:Movement["layout"];environment:string;observedAt:string;observationId:string;video:string;trace:Movement}[]=[
  {layout:"compact",environment:"Android 17 x86_64 QA 412x914",observedAt:"2026-12-19T21:27:09.306Z",
    observationId:"home4534-capture-83a41e0992c1-c6394d68f.20261219212709306538",
    video:"3dc33a376a5f3224757d0840360df88f2a012ff646e18ee1a63807dec4bd01b3",
    trace:{layout:"compact",pages:[2,1,2],tabCounts:[3,3,3,4],composerAvailable:[true,true,true],
      targets:[2,1,2],commands:["NOTE 2 AwaiReader","PREV","NEXT","SAVE"],savedPageMatches:true}},
  {layout:"wide",environment:"Android 17 x86_64 QA 1440x900",observedAt:"2026-12-19T21:27:58.657Z",
    observationId:"home4534-capture-83a41e0992c1-faf6a46b7.20261219212758657398",
    video:"933e89cfc57d20c4e2c1af3114664b55bafe0fee7939f129ae48b343228ed914",
    trace:{layout:"wide",pages:[2,1,2],tabCounts:[3,3,3,4],composerAvailable:[true,true,true],
      targets:[],commands:["NOTE 2 AwaiReader","PREV","NEXT","SAVE"],savedPageMatches:true}},
];
export const movements=runs.map(({trace,environment,observedAt,observationId,video})=>{
  const observation:Observation={product:"Awai",scenarioId:"browser-followup",revision,kind:"fixture",
    observedAt,observationId,environment,outcome:checkMovement(trace)?"pass":"fail",
    evidence:"Automated input, DOM hit tests and Qwen3 0.6B Q8_0. Reader "+reader+" video "+video};
  return {trace,result:evaluate([...reference,observation]).find(r=>r.scenarioId==="browser-followup")!};
});

// A separate cancellation regression, not a second measurement of navigation.
// Both the request and reply referred to page 2. The user cleared and reopened it in between.
export const reopenRuns=[
  {revision:"d48b905fc8d45a102ed5af04e27d2e626fb7f96eee2b29f69f4760bd697f325d",run:"home4534-capture-d48b905fc8d4-7d77e87ef.20261219212506855689",
    video:"2e1055a12fbe939cc2ff2445104bd6f3957c522a14b5497e3e112abbce48fa20",
    trace:{cleared:true,reopened:true,command:"SAVE",before:3,after:4,stopped:false}},
  {revision,run:"home4534-capture-83a41e0992c1-d7a78a933.20261219212633606705",
    video:"05643e0101ab8780bd6b316710806359dd452ff6a02586a7500f6a4b77c60819",
    trace:{cleared:true,reopened:true,command:"SAVE",before:3,after:3,stopped:true}}
];
