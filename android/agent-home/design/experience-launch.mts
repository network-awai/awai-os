import {evaluate,type Observation} from "./experience-check.mts";

const run="home4534-capture-033e6da9371f-861b97137.20261219182152053160";
const revision="033e6da9371f32edb77b9ce8feeade609c804ffd84466483118e93df5e546bf5"+
  ".5a3bbfce4510ea7c525084969fd114cca5a74479632a079e9a29708aa395223b";
const environment="Android 17 x86_64 Cuttlefish, private display, launcher and catalog QA packages";
const video="sha256:3c7a4437e55c49db46297ecc14a026416f65db2202a4c93f40cfb500dd253c3c";
const observedAt="2026-12-19T18:22:15Z";
const rows:Observation[]=[];
for(const [scenarioId,outcome,detail] of [
  ["launch","blocked","Display on. ActivityManager rejected both same-app and separate-app launch preflights. No start attempted."],
  ["launch-recovery","pass","Separate approval for read_pages after blocked launch. One app tab. Twelve of thirteen fixture items visible."],
  ["browse","pass","NEXT, 1–6 to 7–12. Restricted marker absent."],
  ["file","pass","SAVE. Second page text in Markdown, three tabs."],
] as const) rows.push({observationId:run+"."+scenarioId,kind:"fixture",product:"Awai",observedAt,
    scenarioId,outcome,evidence:run+" / "+detail+" / "+video,revision,environment});

export const launchReport={
  run,video,revision,environment,
  adapter:"Itonami VM /v1/chat/turn, synthetic questions. Private display mapped Android preflight to blocked. Test role pins and synthetic display decisions. No signed Home-to-Store handoff.",
  model:"qwen4-35b-a3b",modelReportedMs:[177,863,424],
  earlierFailure:"home4534-capture-c40caf228a9a-3f4d636c9.20261219181645296317 required a second OPEN and left four tabs.",
  nativeGate:"home4534-pm-route-71495b0cbf7b-894ae94f3.20261219182150930095. 17 projection checks. AccountGate.canLaunch returned false for Store, Itonami and Murakumo. Calendar had no approved artifact in this harness.",
  scope:evaluate(rows,{revision,environment}).filter(s=>s.evidence.length),
};
if(import.meta.main)console.log(JSON.stringify(launchReport,null,2));
