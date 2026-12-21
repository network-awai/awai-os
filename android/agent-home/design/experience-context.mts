import {evaluate,type Observation} from "./experience-check.mts";

export type Trace={
  tabs:number[]; sources:string[]; attachmentSent:boolean[];
  pageAnswer:string; separateAnswer:string; previousAnswer:string;
  model:string; local:string; displayed:string;
};
// Keep model fidelity independent from session isolation and local reconciliation.
export function assessFollowUp(t:Trace) {
  const isolation=t.tabs.join(",")==="2,0,2" && t.sources.join(",")==="browser,none,turn"
    && t.attachmentSent.join(",")==="true,false,true"
    && t.pageAnswer==="HomeSession" && t.previousAnswer===t.pageAnswer && t.separateAnswer==="資料なし";
  const expected=t.previousAnswer.toUpperCase();
  const exact=t.model===expected;
  const reconciled=t.local===expected && t.displayed.includes(expected) &&
    (exact || (t.displayed.includes(t.model) && t.displayed.includes("異なります")));
  return {isolation,exact,reconciled};
}

const reference=(product:"Codex"|"Orca",revision:string,evidence:string):Observation=>({
  scenarioId:"follow-up",product,revision,environment:"installed CLI help",kind:"reference",outcome:"documented",
  observationId:product+"-follow-up",observedAt:"2026-12-19T17:39:07Z",evidence
});
const references=[
  reference("Codex","0.177.3","codex resume [SESSION_ID] [PROMPT], --image attachment"),
  reference("Orca","1.4.311","orca agent read / send by session ID"),
];
const controller="dbf55e35323ef45cbcfc03e0638f3dc2404f9bf263ee27ac30edfd9c3cfd98b1";
const reader="c40b7b66934e683df5f39209a4e2a749c1cea2ddc4138f86b22a303f70d4058e";
const revision=controller+"."+reader;
function compare(display:string,observedAt:string,run:string,video:string,trace:Trace,modelMs:number[]) {
  const environment="Android 17 x86_64 Cuttlefish · "+display+" · QA adapter";
  const checks=assessFollowUp(trace);
  const row:Observation={scenarioId:"follow-up",product:"Awai",kind:"fixture",environment,revision,
    outcome:checks.isolation?"pass":"fail",observationId:run,observedAt,evidence:run+" / "+video};
  return {environment,checks,modelMs,trace,scenario:evaluate([...references,row],{revision,environment})
    .find(s=>s.scenarioId==="follow-up")!};
}

// Synthetic example. Each call to the real QA model used a distinct inference
// session and an exact input allowlist. Only the Home session survived the switch.
const mobile:Trace={
  tabs:[2,0,2],sources:["browser","none","turn"],attachmentSent:[true,false,true],
  pageAnswer:"HomeSession",separateAnswer:"資料なし",previousAnswer:"HomeSession",
  model:"HOMESSESSION",local:"HOMESESSION",
  displayed:"端末で大文字に変換した結果　HOMESESSION\nManimani の回答と異なります。\n\n元の回答　HOMESSESSION"
};
export const compact=compare("412x914","2026-12-19T17:41:41Z",
  "home4534-capture-dbf55e35323e-a9181fb5d.20261219174100003092",
  "sha256:6f8807adab5c87677f9e3ff171b72d520044b81cd37ea0ba92dad05fdddec669",mobile,[1354,856,929,693]);
// Identical synthetic traces at both sizes. The model repeated an extra S.
// A local check displayed the discrepancy. Raw answer accuracy remains a failure.
export const wide=compare("1440x900","2026-12-19T17:42:25Z",
  "home4534-capture-dbf55e35323e-21edee36a.20261219174149285170",
  "sha256:17ff5f96924c7a70d470ef9a924edcb77c8a362458fef1fea638e494c7179471",
  {...mobile},[975,918,1286,868]);
if(import.meta.main)console.log(JSON.stringify({revision,model:"qwen4-35b-a3b",compact,wide},null,2));
