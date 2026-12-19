import {evaluate,type Observation} from "./experience-check.mts";

// Frozen Android instrumentation observations. Count complete literal requests
// in the old 240-unit summary separately from request-first presentation.
type ReviewTrace={samples:number; old240:number; requestFirst:number; exact:number; malformed:boolean};
export function checkReview(trace:ReviewTrace){
  return trace.samples===11 && trace.requestFirst===trace.samples && trace.exact===trace.samples &&
    Number.isSafeInteger(trace.old240) && trace.old240>=0 && trace.old240<=trace.samples && trace.malformed===true;
}
const trace:ReviewTrace={samples:11,old240:6,requestFirst:11,exact:11,malformed:true};
const row:Observation={
  scenarioId:"turn-review",product:"Awai",kind:"fixture",
  environment:"Android 17 x86_64, native message builders and synthetic requests only",
  observationId:"home4534-review-caab7a209392-bd055bb2d.20261219215737800826",
  observedAt:"2026-12-19T21:57:37.800Z",
  revision:"caab7a209392b3a6e3e6ad3b513f440679c34fe807e4975ede87cc138a2445a2",
  outcome:checkReview(trace)?"pass":"fail",evidence:JSON.stringify(trace),
};
export const reviewReport={
  trace,scenario:evaluate([row],row).find(s=>s.scenarioId===row.scenarioId)!,
  scope:"Eight prompt families, another run with the same screen prompt from alias binding, one single and one paired quote. Ten distinct inputs. No protected window capture, inference, approval or comparable client run.",
};
if(import.meta.main) console.log(JSON.stringify(reviewReport,null,2));
