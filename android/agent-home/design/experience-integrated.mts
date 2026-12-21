import {evaluate,type Observation} from "./experience-check.mts";

// Manual transcription of one isolated, offline QA trial. The boot and session
// recordings omit unlock and one readiness retry. The order includes QA waits.
const hashes={
  home:"92c7736b84c07749d43e1d0bac2fda4f4726e87ec843a4cb128daf67ec506618",
  reader:"751e58a0308a2795f6a978106e288b581ad5b2a0bf31ce853d873b029121af2b",
  itonami:"77815a2eed408823d1212d865cacf42331b0b8483430030a64c1193ff4eaab31",
  murakumo:"2838e63f2748051fe5b1e6c0e4a55c1c9fec6c016b21b95e871058685f0463bc",
  input:"fb52320df6949446957d7c64f6528f156c030652bc74fe8c898e8e2d5dc19925",
  model:"9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031"
};
const revision=Object.values(hashes).join(".");
const boot="1b8af271c0d696effe15e854ce96f97ff906eaf7814622a3eb109860252ac008";
const session="70323b127c30c6cd2338f777b52bb6e8765daaebea3c2e695e394892b367c2d2";
const observationId="integrated-"+session;
const prefix="home4534-dedicated-actions-";
const context={
  bootRun:"home4534-from-off47-e82fc53f8f69.20261219235017134258",
  defaultHome:"network.awai.home/.HomeActivity",readinessRetries:1,
  retry:prefix+"349e84321ef1.20261219235127319360",engine:"Qwen3-0.6B-Q8_0",
  foreground:"network.awai.reader4534/.Reader",journal:prefix+"804f696adb57.20261219235327801859",
  memo:prefix+"9917d6e761d8.20261219235340026050",source:prefix+"e9ec6d0447a4.20261219235343957325",
  restoredMemo:true,restoredPage:2,tabs:3,sessionAlias:"A"
};
function turn(ordinal:number,operation:string,route:string,modelChecks:number,actionChecks:number,
              result:string,...receipts:string[]){
  return {interactionId:observationId+"-"+ordinal,observationId,sessionAlias:"A",revision,ordinal,
    operation,route,modelChecks,actionChecks,result,evidence:receipts.map(id=>prefix+id).join(" ")};
}
const turns=[
  turn(1,"catalog","local",0,0,"14 apps, 1 reader","2f1511fc9008.20261219235137849638"),
  turn(2,"READ","reader-mcp",2,1,"4 pages","e3f019cef119.20261219235149172779","cad148aa9af6.20261219235206494238"),
  turn(3,"NEXT","session-browser",2,0,"page 2","dd1ab64d41a3.20261219235210211006"),
  turn(4,"SAVE","session-file",2,0,"memo from page 2","aba56d58e38f.20261219235224018893"),
  turn(5,"OPEN","android-launch",2,1,"foreground confirmed","43d6667b75c9.20261219235233402044","fe2d2c35a113.20261219235248225891"),
  turn(6,"DOWN","reader-mcp",2,1,"0 to 307 px","f6e43629fcef.20261219235255023721","cad148aa9af6.20261219235309151470"),
  turn(7,"UP","reader-mcp",2,1,"307 to 0 px","3ca26d19dbe0.20261219235312857036","cad148aa9af6.20261219235325209393")
];
// Apply only to this pinned evidence set. Missing or cross-trial evidence is
// inconclusive. An observed wrong action or missing check fails the trial.
export function assessIntegrated(rows:typeof turns,c:typeof context){
  const pinned=[context.bootRun,context.retry,context.journal,context.memo,context.source];
  const receipts=[c.bootRun,c.retry,c.journal,c.memo,c.source];
  if(rows.length!==7 || receipts.some((id,i)=>!id || id!==pinned[i]) ||
    rows.some((r,i)=>{
      if(r.observationId!==observationId || r.revision!==revision || !r.evidence ||
         r.ordinal!==i+1 || r.interactionId!==observationId+"-"+r.ordinal) return true;
      return r.evidence!==turns[i].evidence;
    })) return "blocked";
  const expected=[
    ["catalog","local","14 apps, 1 reader",0],["READ","reader-mcp","4 pages",1],
    ["NEXT","session-browser","page 2",0],["SAVE","session-file","memo from page 2",0],
    ["OPEN","android-launch","foreground confirmed",1],["DOWN","reader-mcp","0 to 307 px",1],
    ["UP","reader-mcp","307 to 0 px",1]
  ] as const;
  return c.defaultHome==="network.awai.home/.HomeActivity" && c.engine==="Qwen3-0.6B-Q8_0" &&
    c.foreground==="network.awai.reader4534/.Reader" && c.restoredMemo===true && c.restoredPage===2 &&
    c.tabs===3 && rows.every((r,i)=>{
      const [op,route,result,checks]=expected[i];
      return r.sessionAlias===c.sessionAlias && r.operation===op && r.route===route && r.result===result &&
        r.modelChecks===(i===0?0:2) && r.actionChecks===checks;
    }) ? "pass":"fail";
}
const observedAt="2026-12-19T23:53:44Z";
const trial:Observation={scenarioId:"integrated",product:"Awai",environment:"Android 17 Cuttlefish x86_64, offline QA, synthetic input",
  kind:"fixture",revision,observationId,observedAt,outcome:assessIntegrated(turns,context),evidence:[boot,session].join(" ")};
const refs:Observation[]=[
  {product:"Codex" as const,revision:"0.177.3",evidence:"codex exec resume --help selects a conversation by ID or name."},
  {product:"Orca" as const,revision:"1.4.311",evidence:"orca computer wait --help scopes a window or text condition by session and window ID."}
].map(r=>({...r,observationId:"integrated-help-"+r.product,kind:"reference",outcome:"documented",
  observedAt:"2026-12-19T23:58:00Z",scenarioId:"integrated",environment:"CLI help only"}));
export const integrated={
  hashes,boot,session,context:{...context},turns:turns.map(t=>({...t})),
  scenario:evaluate([trial,...refs]).find(s=>s.scenarioId==="integrated")!,
  checks:turns.reduce((n,t)=>n+t.modelChecks+t.actionChecks,0),homeActionsPerSecond:null,
  // A separate benchmark with a rule-based policy and no model in the loop.
  independentBenchmark:{source:"https://github.com/cloud-itonami/itonami/pull/232",device:"7735HS",
    target:"network.itonami.kaisha",route:"freefall",taps:30,actionsPerSecond:7,
    captureP95Ms:50.4,loopP50Ms:132.4,loopP95Ms:264.4}
};
if(import.meta.main) console.log(JSON.stringify(integrated,null,2));
