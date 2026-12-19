import {baseline} from "./experience-baseline.mts";
import {evaluate,type Observation} from "./experience-check.mts";

// A scheduler receipt proves dispatch only. Require subsequent observations from
// the same fixture for scope, presentation, acknowledgment and revocation.
export const stages = [
  "opt-in", "change-while-away", "check", "scoped-report", "recheck",
  "no-duplicate-and-stop", "change-after-stop", "still-stopped"
] as const;
type Stage = (typeof stages)[number];
export type Checkpoint = {stage:Stage;run:string;verified:boolean;check:string};
export function outcome(trace:readonly Checkpoint[]){
  const runs=new Set<string>();
  for (const [i,step] of trace.entries()) {
    if (!step.run.trim() || runs.has(step.run) || !step.check.trim() || step.stage!==stages[i])
      throw Error("Invalid watch evidence");
    runs.add(step.run);
    if (step.verified===false) return "fail";
    if (step.verified!==true) throw Error("Missing watch result");
  }
  return trace.length===stages.length?"pass":"blocked";
}

const revision="9db80038249ab22f1a5e01c369dc11a73ebb60f7";
const environment="Android 17 x86_64 1440x900 private display, temporary APK, forced JobScheduler";
const video="sha256:e7dbb5162319da18557894878137066789685bfaac5f83276e7d8bcd022d0c3e";
const trace:Checkpoint[]=[
  {stage:"opt-in",run:"home4534-capture-c88dd6fa9e23-bf24168cf.20261219165357427806",verified:true,
    check:"saved conversation enabled, Android job 45341 registered, no initial notice"},
  {stage:"change-while-away",run:"home4534-install-c40b7b66934e-f2b6ab260.20261219165441372211",verified:true,
    check:"fixture instrumentation ended, zero visible test activities, installed launcher-visible APK"},
  {stage:"check",run:"home4534-run-app-watch-c88dd6fa9e23-bcee439e1.20261219165456635186",verified:true,
    check:"forced the existing Android job without launching Home"},
  {stage:"scoped-report",run:"home4534-capture-c88dd6fa9e23-b92efaa1e.20261219165512370831",verified:true,
    check:"one visible report, matching package ID, detail tab, no body in other chat, stale ack/stop refused, valid ack clears badge"},
  {stage:"recheck",run:"home4534-run-app-watch-c88dd6fa9e23-bcee439e1.20261219165607383609",verified:true,
    check:"forced same job without further package changes"},
  {stage:"no-duplicate-and-stop",run:"home4534-capture-c88dd6fa9e23-d01d324ca.20261219165622759423",verified:true,
    check:"no report on reopen, stopped watch, no matching job in scheduler after stop"},
  {stage:"change-after-stop",run:"home4534-remove-test-c40b7b66934e-a5f84d067.20261219165658632078",verified:true,
    check:"verified APK digest, removed fixture launcher and verified absence"},
  {stage:"still-stopped",run:"home4534-capture-c88dd6fa9e23-bb138c7ca.20261219165704701762",verified:true,
    check:"fresh process, no watch state, no badge or report"}
];
const observed:Observation={
  product:"Awai",scenarioId:"proactive",kind:"fixture",revision,environment,
  observationId:"watch-"+revision,observedAt:"2026-12-19T16:57:04.701Z",
  outcome:outcome(trace),evidence:trace.map(t=>t.run).join(" / ")+" / "+video
};
const references=baseline.scenarios.flatMap(s=>s.evidence).filter(r=>r.kind==="reference" && r.scenarioId==="proactive");
export const proactive={
  version:"2026-12-19.3",revision,environment,video,trace,
  scenario:evaluate([...references,observed],{revision,environment}).find(s=>s.scenarioId==="proactive")!,
  scheduler:"forced",processor:"local launcher comparison",delivery:"saved conversation",
  unverified:["natural interval","OS reboot","signed product pairing","ARM64","other data sources","autonomous model reasoning"]
};
if (import.meta.main) console.log(JSON.stringify(proactive,null,2));
