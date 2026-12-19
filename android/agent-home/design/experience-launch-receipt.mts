import {evaluate,type Observation} from "./experience-check.mts";

// Transcribed from the three short Cuttlefish captures, Android focus and
// content-free fixture lifecycle events. No APK names inferred from messages.
const home="92c7736b84c07749d43e1d0bac2fda4f4726e87ec843a4cb128daf67ec506618";
const enabled="751e58a0308a2795f6a978106e288b581ad5b2a0bf31ce853d873b029121af2b";
const disabled="7101e7ad807942459af198a014f8d5b443361e71947db70273adfcbc9a1c25d2";
const dex="c2a3499578d5e91d8f7a791ce5f3f6fa8fba80abef2d675320ee8bfe0a5443e9";
const focus="network.awai.reader4534/.Reader";
const revision=[home,enabled,disabled].join(".");
const environment="Android 17 Cuttlefish x86_64, default QA Home, local guide, synthetic input";
type Sample={
  run:string;video:string;apk:string;dex:string;reused:boolean;focus:string;
  received:boolean;drawnWithFocus:boolean;sent:boolean;chat:string;journal:string
};
const samples:Sample[]=[
  {run:"home4534-dedicated-actions-28b48f1cbceb.20261219234100022069",
    video:"89ef1761389a4a8862c3368dab2b4161f15a8e6f3f3371010aeb4531132fb768",
    apk:enabled,dex,reused:true,focus,received:true,drawnWithFocus:true,sent:true,chat:"foreground",journal:"foreground"},
  {run:"home4534-dedicated-actions-ef2e96f92593.20261219234127623352",
    video:"1a948c011021db5ef5c51a4d3b24cca870ab70b1e851378fecf0f044d0d04472",
    apk:disabled,dex,reused:false,focus,received:false,drawnWithFocus:true,sent:false,chat:"dispatched",journal:"dispatched"},
  {run:"home4534-dedicated-actions-40932f627788.20261219234150543984",
    video:"0ebfdbc56989df42a7f6fc443957314815085c76bf7f7e8bfd71c47a9aff3e05",
    apk:enabled,dex,reused:false,focus,received:true,drawnWithFocus:true,sent:true,chat:"foreground",journal:"foreground"}
];
export function assessLaunchReceipts(rows:Sample[]){
  if(rows.length!==3 || new Set(rows.map(r=>r.run)).size!==3 || new Set(rows.map(r=>r.video)).size!==3 ||
    rows.some(r=>!r.run || !/^[a-f0-9]{64}$/.test(r.video) || r.dex!==dex)) return "blocked";
  return rows.every((r,index)=>{
    const optIn=index!==1;
    return r.apk===(optIn?enabled:disabled) && r.reused===(index===0) &&
      r.focus==="network.awai.reader4534/.Reader" && r.drawnWithFocus===true &&
      r.received===optIn && r.sent===optIn && r.chat===(optIn?"foreground":"dispatched") &&
      r.journal===r.chat;
  }) ? "pass":"fail";
}
const observedAt="2026-12-19T23:42:08Z";
const refs:Observation[]=[
  {product:"Codex" as const,revision:"0.177.3",evidence:"codex app --help accepts a workspace path. Launch syntax alone cannot establish foreground display."},
  {product:"Orca" as const,revision:"1.4.311",evidence:"orca computer get-app-state --help scopes an accessibility snapshot by app and window, with a no-screenshot option. No desktop snapshot taken."}
].map(r=>({...r,observedAt,kind:"reference",outcome:"documented",scenarioId:"launch-receipt",
  environment:"CLI help only",observationId:"launch-help-"+r.product}));
const trial:Observation={product:"Awai",kind:"fixture",scenarioId:"launch-receipt",
  observedAt,revision,environment,outcome:assessLaunchReceipts(samples),observationId:"visible-"+home,
  evidence:samples.map(r=>r.run+" sha256:"+r.video).join(" / ")};
export const launchReceipts={
  home,samples,review:"0618c0cb3bc7a3d1abc5224677bbbb07baaa040a036cb05ad94e6669a3bd819d",
  earlierFailures:[
    {run:"home4534-dedicated-actions-499794b8064c.20261219233730993006",reason:"BadParcelableException before receipt delivery"},
    {run:"home4534-dedicated-actions-b5cd0575092d.20261219234019550596",reason:"Restored window did not receive the new request"}
  ],
  scenario:evaluate([...refs,trial],{revision,environment}).find(r=>r.scenarioId==="launch-receipt")!,
  unverified:["production signer","Store and calendar launch on this build","other apps","ARM64","model on this run","same-scenario competitor results"]
};
if(import.meta.main) console.log(JSON.stringify(launchReceipts,null,2));
