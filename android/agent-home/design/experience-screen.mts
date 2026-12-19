// Bind test evidence to both packages. A measured scroll proves neither arbitrary
// desktop control nor Activity launch on a fresh Android guest.
import {baseline} from "./experience-baseline.mts";
import {evaluate, type Observation} from "./experience-check.mts";

const environment="Android 17 x86_64 Cuttlefish, two private Presentations, foreground test bridge";
const controller="3f033b022820ece6ced5e4b4e4b01368fc4a1620c8a8c84e115da03a556a7d80";
const target="b27576f15240075e8d226887d7e990f81bffbf7f78a68f3055b4edd6b7eb1e27";
const revision=controller+"."+target;
const video="sha256:b635f354981ad9252c823ddfbe056903db5e5cca542f970ee1c2bed234f08bb2";
const commandRun="home4534-capture-3f033b022820-2e8c22c04.20261219172910988633";
const displayRun="home4534-show-reader-b27576f15240-5d16cc646.20261219172906646646";
type Gesture = {
  tool:"scroll_down"|"scroll_up";
  decision:"deny"|"allow";
  modelMs:number;
  readback:number|null;
  observed:number;
};
const gestures:Gesture[]=[
  {tool:"scroll_down",decision:"deny",modelMs:4598,readback:null,observed:0},
  {tool:"scroll_down",decision:"allow",modelMs:4748,readback:675,observed:675},
  {tool:"scroll_up",decision:"allow",modelMs:5265,readback:0,observed:0},
];

// Require a negative control, a separate app observation and the reverse move.
export function assessScreen(rows:Gesture[], height:number) {
  if (rows.length!==3 || !Number.isSafeInteger(height) || height<=0) return "fail";
  const [deny,down,up]=rows;
  return deny.decision==="deny" && deny.tool==="scroll_down" && deny.readback===null && deny.observed===0 &&
    down.decision==="allow" && down.tool==="scroll_down" && down.observed>0 &&
    Number.isSafeInteger(down.observed) && down.observed<=height*0.75 && down.readback===down.observed &&
    up.decision==="allow" && up.tool==="scroll_up" && up.observed===0 && up.readback===0 ? "pass":"fail";
}
const rows:Observation[]=baseline.scenarios.flatMap(s=>s.evidence);
rows.push({scenarioId:"cross-app",product:"Codex",kind:"reference",outcome:"documented",
  revision:"2026-12-19",environment:"public documentation",observedAt:"2026-12-19T17:29:31Z",
  observationId:"codex-computer-use",evidence:"https://developers.openai.com/codex/app/computer-use/ · app permission, cancellation"});
rows.push({scenarioId:"cross-app",product:"Awai",kind:"fixture",outcome:assessScreen(gestures,900),
  environment,revision,observedAt:"2026-12-19T17:29:52Z",observationId:commandRun,
  evidence:[commandRun,displayRun,video].join(" / ")});
export const screen={
  revision,environment,video,gestures,model:"qwen4-35b-a3b",syntheticPrompts:true,
  capture:{controller:[1440,900],target:[640,900],sync:"VM epoch milliseconds",fps:10},
  failures:[
    "home4534-show-reader-e7efa266a7f4-5d16cc646.20261219172609237017",
    "home4534-show-reader-6f7dcaa7a2a1-5d16cc646.20261219172821018279 · about:blank rejected"
  ],
  pending:["Cold boot","Signed Itonami Activity and Home focus","Visible Store activity","ARM64"],
  scenarios:evaluate(rows,{revision,environment})
};
if(import.meta.main) console.log(JSON.stringify(screen,null,2));
