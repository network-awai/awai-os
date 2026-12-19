import {evaluate,type Observation} from "./experience-check.mts";

// Compare evidence available at a turn boundary. A protocol field is not a measured UI outcome.
const reference=(product:"Codex"|"Orca",revision:string,environment:string,evidence:string,observedAt:string):Observation=>({
  observationId:product+"-turn-result",scenarioId:"inference-result",product,revision,
  environment,evidence,observedAt,kind:"reference",outcome:"documented"
});
const references=[
  reference("Codex","0.177.3","local app-server generate-json-schema v2",
    "TurnCompletedNotification carries threadId and turn.{id,status,error,durationMs}. ModelReroutedNotification and ThreadTokenUsageUpdatedNotification address a threadId and turnId. Requested model is distinct from rerouting.",
    "2026-12-19T18:46:45Z"),
  reference("Orca","1.4.311","local agent show and agent read --limit 1 --json",
    "Both matched the requested session ID. One entry exposed kind, role and text. This sample has no per-answer token or model field. No transcript recorded.",
    "2026-12-19T18:46:32Z")
];

const revision="1649a19226704dcf5108654e99989041299261d46f1b9f53fbb560580b2238fc";
function assess(display:string,run:string,observedAt:string,sha:string){
  const environment="Android 17 x86_64 private display "+display+", Android Intent fixtures";
  const test:Observation={scenarioId:"inference-result",product:"Awai",kind:"fixture",revision,environment,
    observationId:run,observedAt,outcome:"pass",
    evidence:"sha256:"+sha+" / relay and decoder checks, model-needed, denied, sample answer with engine and token count, expanded route details"};
  return evaluate([...references,test],{environment,revision}).find(r=>r.scenarioId==="inference-result")!;
}

export const resultReport={
  scope:"ManimaniTurnActivity.relay and ManimaniReceipt.decode on Android, Home JS 9e0f10d17cbb. Synthetic Intents, one QA process, no model execution, Activity transition, boot or release verification.",
  firstAttempt:"5912add5379c: the check counted the welcome message as the first reply. Reviewed capture, corrected test index and reran.",
  desktop:assess("1440x900","home4534-capture-1649a1922670-a82dbcf3f.20261219184633866605","2026-12-19T18:46:53Z",
    "4da1bad1a0df6e8b87a1f026b681d464a0218a872fa6919084df02b49e1e196f"),
  phone:assess("412x914","home4534-capture-1649a1922670-08653c39a.20261219184705387355","2026-12-19T18:47:30Z",
    "7d7d996851fb80e5b4ac555a1a7212ba1b46c2fe5da8032696d9b5bdd26e6a66")
};
if(import.meta.main) console.log(JSON.stringify(resultReport,null,2));
