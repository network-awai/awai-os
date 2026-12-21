import {baseline} from "./experience-baseline.mts";
import {evaluate,type Observation} from "./experience-check.mts";
import {outcome,type Checkpoint} from "./experience-proactive.mts";

const packages = {
  home:"56846c6d97104f7fbed5111594ad7749e29bfe1c5aa7f45579a7fa4a2a304203",
  reader3:"47a6bd53fec0571ea6c6d922b52bb35635ed3184e6d13d3c226a70abed0e81e9",
  reader4:"4d5a9bbf0b0f2bc30c6afe57735d8248e46f105458761adf1072bc93abc8b198"
};
const revision=Object.values(packages).join(".");
const environment="Android 17 x86_64, dedicated Cuttlefish 1440x900, QA pins, Settings foreground, resident Home";
const capture="sha256:60c035453832405f47c9ca86a6ee31741cad604905a686515c9b7fc13e496b61";
const review="sha256:d78842a6eefa3699a74749a33c6f6c5b1986356900c80e45070310f6a7b32256";
const trace:Checkpoint[]=[
  {stage:"opt-in",run:"home4534-dedicated-actions-8d044d7ba505.20261219224940258977",verified:true,
    check:"Restored chat explicitly opted into events and interval. Job 45341 waiting. Settings in foreground."},
  {stage:"change-while-away",run:"home4534-install-47a6bd53fec0-f005e58f3.20261219224947718390",verified:true,
    check:"Added Reader 3 and matched SHA-256. No jobscheduler run."},
  {stage:"check",run:"home4534-dedicated-actions-031dd73d010f.20261219224949849722",verified:true,
    check:"Settings still foreground before Home key. One package-event addition. No duplicate memo with foreground changes on."},
  {stage:"scoped-report",run:"home4534-dedicated-actions-da5483ab4b1e.20261219225001111510",verified:true,
    check:"In-session details tab for network.awai.reader4534. Acknowledged addition, badge clears."},
  {stage:"recheck",run:"home4534-install-4d5a9bbf0b0f-06b4a5869.20261219225012492178",verified:true,
    check:"Reader 4 replaces 3 in Settings. One version change on return, no repeated addition. New chat shows only badge."},
  {stage:"no-duplicate-and-stop",run:"home4534-dedicated-actions-694172879690.20261219225059967234",verified:true,
    check:"Original chat retains update until acknowledged. Stop final watch. Job state unknown (not registered)."},
  {stage:"change-after-stop",run:"home4534-uninstall-fixture-4d5a9bbf0b0f-937252259.20261219225112913",verified:true,
    check:"Matched version 4 APK, uninstalled QA package and verified absence."},
  {stage:"still-stopped",run:"home4534-dedicated-actions-031dd73d010f.20261219225113091727",verified:true,
    check:"After returning from Settings both observation modes off. No new badge or report. Earlier detail tab retained."}
];
const observation:Observation={
  product:"Awai",scenarioId:"proactive",kind:"fixture",revision,environment,
  observationId:"package-events-"+revision,observedAt:"2026-12-19T22:51:17.000Z",
  outcome:outcome(trace),evidence:[...trace.map(t=>t.run),capture,review].join(" / ")
};
const refs=baseline.scenarios.flatMap(s=>s.evidence).filter(r=>r.kind==="reference" && r.scenarioId==="proactive");
export const packageEvents={
  revision,environment,packages,capture,review,trace,
  scenario:evaluate([...refs,observation],{revision,environment}).find(s=>s.scenarioId==="proactive")!,
  trigger:"package-event",forcedJobs:0,processor:"local launcher comparison",
  regression:"Initial run produced both a foreground memo and an unread addition. Matched deltas are now presented once.",
  unverified:["delivery time relative to resume","process termination","natural periodic interval","release signing","ARM64","autonomous model inference"]
};
if (import.meta.main) console.log(JSON.stringify(packageEvents,null,2));
