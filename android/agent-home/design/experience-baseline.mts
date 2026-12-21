import {evaluate,type Observation,type Scenario} from "./experience-check.mts";
const observations:Observation[]=[];
const clip="sha256:8fc9f679363c4e8d23f548e5309db924c71fe4de8e357174c748073549d86018";
const revision="2b45cb8d0459588dc4877bd8687908350016ad9b";
const first="home4534-capture-35207732d71e-86da74fc5.20261219162346696718";
const second="home4534-capture-35207732d71e-ff94f8368.20261219162419297149";
for(const [scenarioId,run,check] of [
  ["turn",second,"model and session checked, free-form reply"],
  ["app",first,"signed provider read_pages, 4 pages, 1 confirmation"],
  ["browse",first,"NEXT moved page 1 to page 2"],
  ["file",first,"SAVE created page 2 Markdown"],
  ["resume",second,"fresh instrumentation, 2 restored tabs, no grants"],
  ["screen",second,"HISTORY and CLOSE changed the Home panel"],
] as const) observations.push({scenarioId,product:"Awai",environment:"Android 17 x86_64 private display, test bridge, synthetic prompts",
  revision,kind:"fixture",outcome:"pass",observationId:run+"-"+scenarioId,
  evidence:run+" / "+check+" / "+clip,observedAt:run===first?"2026-12-19T16:23:46.696Z":"2026-12-19T16:24:19.297Z"});
observations.push({scenarioId:"launch",product:"Awai",kind:"fixture",outcome:"fail",
  environment:"Android 17 x86_64 private display",revision:"f5df2104",observationId:"reader-activity-attempt",
  evidence:"capture-f02ff83762e0-f20567e4c SecurityException launchDisplayId",observedAt:"2026-12-19T16:13:32.333Z"});
observations.push({scenarioId:"boot",product:"Awai",kind:"product",outcome:"blocked",environment:"dedicated Android VM",
  revision,observationId:"admission-20261219",evidence:"vm:sandbox:probe no eligible host, 16.3 GiB below 30 GiB",
  observedAt:"2026-12-19T16:27:30Z"});

// Reference docs and CLI help are comparison anchors only. Do not equate session IDs
// with durable restore, or an available command with a successful action.
function reference(product:"Codex"|"Orca",scenarioId:Scenario,evidence:string) {
  observations.push({scenarioId,product,kind:"reference",outcome:"documented",
    revision:product==="Orca"?"1.4.311":"2026-12-19",environment:product==="Orca"?"CLI help":"public documentation",
    observedAt:"2026-12-19T16:27:22Z",observationId:product+"-"+scenarioId,evidence});
}
reference("Codex","web","https://developers.openai.com/codex/app/browser/");
reference("Codex","proactive","https://developers.openai.com/codex/app/automations/");
reference("Orca","turn","orca agent show / agent read");
reference("Orca","file","orca file open / file diff");
reference("Orca","web","orca tab create / tab show / tab profile show");
reference("Orca","cross-app","orca computer get-app-state / computer click");
reference("Orca","proactive","orca automations run / automations runs");

export const baseline = {
  version:"2026-12-19.1", fixtureVideo:clip, revision,
  core:{model:"qwen4-35b-a3b",endpoint:"/v1/chat/turn",
    turns:([["OPEN",1026],["NEXT",848],["SAVE",989],["HISTORY",824],["CLOSE",1038],["answer",2087]] as const)
      .map(([operation,durationMs])=>({operation,durationMs}))},
  scenarios:evaluate(observations)
};
if (import.meta.main) console.log(JSON.stringify(baseline,null,2));
