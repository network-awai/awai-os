import {canRequest,type Route} from "../src/inference.ts";
import {evaluate,type Observation} from "./experience-check.mts";

// PackageManager tests in a separate namespace. Only the three package/permission
// literals in ManimaniRoute.java were substituted. No inference or Activity launch.
const prefix="home4534-pm-route-56a6a06b1ce5-894ae94f3.";
const cases:[string,Route["itonami"],Route["murakumo"],Route["grant"],boolean][]=[
  ["20261219175049971289","missing","available","unknown",false],
  ["20261219175057975959","available","available","granted",true],
  ["20261219175107714428","available","available","denied",false],
  ["20261219175114180457","available","missing","unknown",false],
];
export const probes=cases.map(([id,itonami,murakumo,grant,requestable])=>{
  const route:Route={itonami,murakumo,grant,store:"missing"};
  return {run:prefix+id,route,requestable,agrees:canRequest(route)===requestable};
});
const environment="Android 17 x86_64 Cuttlefish, 1440x900 private display";
const revision="8f4d784c0a3a4054279f808e4224cc9e8c1c6ae771dda16c8680207965fa02a6";
const video="sha256:14aec15e7063755451781258396c449a194ae8bd1ddad8de3c2810ef9b82d226";
const run="home4534-capture-8f4d784c0a3a-41f278c84.20261219174939888818";
const evidence:Observation={scenarioId:"route",product:"Awai",kind:"fixture",environment,revision,
  outcome:"pass",observationId:run,observedAt:"2026-12-19T17:49:54Z",
  evidence:run+" / "+video+" / real application identifiers missing, two package probes, panel remained open, local list opened"};
export const readiness={
  probes,
  display:evaluate([evidence],{environment,revision}).find(s=>s.scenarioId==="route")!,
  initialFailure:"home4534-capture-3c2cbc96439f-41f278c84.20261219174842077631: panel closed during recheck",
  product:"Unknown. Installed Home version 1. No signed Itonami or Murakumo installed. No model operation in this check."
};

// The first probe replays metadata from 143. Only the refresh reads the VM.
// The QA namespace is not Home, so its version must not appear as Home's.
const diagnosticRevision="4da681440e581abc56a0afe902e1a9e083c18d8a3e12f9dde52a747b9b73a416";
const phoneVideo="sha256:02df66d81e7232673018d56af228b283f7ee32799ac3e73e0d03ee6291c6872c";
export const updateChecks=[
  ["412x914","8db6dde26.20261219192307443537","2026-12-19T19:23:07.443Z",phoneVideo],
  ["1440x900","6c5b6734c.20261219192320853781","2026-12-19T19:23:20.853Z","desktop view"]
].map(([size,id,observedAt,record])=>{
  const scope={revision:diagnosticRevision,environment:"Android 17 x86_64 private display "+size};
  const row:Observation={...scope,scenarioId:"route",product:"Awai",kind:"fixture",outcome:"pass",
    observedAt,observationId:"home4534-capture-4da681440e58-"+id,
    evidence:"Replayed pilot: four version hints. Rechecked PackageManager: three missing peers, no stale version hints, panel open, no model invocation. "+record};
  return evaluate([row],scope).find(s=>s.scenarioId==="route")!;
});

// Launch configuration and a reply are distinct observations on every surface.
const modelReferences:Observation[]=[
  {product:"Codex",revision:"0.177.3",evidence:"codex --help exposes --model, --oss and --local-provider for launch configuration."},
  {product:"Orca",revision:"1.4.311",evidence:"orca agent models --help lists provider model IDs available at launch."},
].map(r=>({...r,product:r.product as "Codex"|"Orca",environment:"local CLI help",kind:"reference",
  scenarioId:"model-readiness",outcome:"documented",observationId:r.product+"-readiness",observedAt:"2026-12-19T19:52:54Z"}));
const apkSet=[
  "0591749b3d6dc4f3ba0e7b4e7fde405ec4aaaca37247ac7133d9cfbc2e97201d",
  "ff1d3e8765d90161493e44c7333bc8d7d5aa216a35f2b01bf482611ba2e86169",
  "38ead0ed1e261f11d5d0297073fb8aadfa170ab73f2a59eeabed1e6786a31f2b",
].join(".");
type ModelProbe={states:string[];deniedDirect:boolean;deniedPayload:boolean;turns:number;recordedReply:boolean};
export function missingModelCheck(trace:ModelProbe){
  return trace.states.length===2 && trace.states.every(s=>s==="missing") && trace.deniedDirect &&
    trace.deniedPayload && trace.turns===0 && trace.recordedReply===false;
}
function observation(display:string,observationId:string,observedAt:string,clip:string,trace:ModelProbe) {
  const environment="Android 17 x86_64 private display "+display+", three QA packages";
  const row:Observation={scenarioId:"model-readiness",product:"Awai",kind:"fixture",revision:apkSet,
    environment,observationId,observedAt,outcome:missingModelCheck(trace)?"pass":"fail",
    evidence:"sha256:"+clip+" / "+JSON.stringify(trace)};
  return {trace,scenario:evaluate([...modelReferences,row],row).find(x=>x.scenarioId==="model-readiness")!};
}
export const modelChecks={
  scope:"Real ContentResolver calls and Kotlin default-file lookup. QA package IDs, permission, signer pins, stub turn activities and a WebView test bridge. No model files, generation, release signers, default Home or cold boot.",
  desktop:observation("1440x900","home4534-capture-0591749b3d6d-f90964292.20261219195033220955","2026-12-19T19:50:48Z",
    "eadcb8757a1a5826fcde6312dd11f7de69f347a0ae24431674f5bb6429cb1069",
    {states:["missing","missing"],deniedDirect:true,deniedPayload:true,turns:0,recordedReply:false}),
  phone:observation("412x914","home4534-capture-0591749b3d6d-e86b3d816.20261219195054206597","2026-12-19T19:51:06Z",
    "7dae2c85d8b22e48b7febde8015065adb11240db228b6005c10fd91a059eb6b2",
    {states:["missing","missing"],deniedDirect:true,deniedPayload:true,turns:0,recordedReply:false})
};
// One Home build with same-signer replacements of the two QA inference peers.
// A readiness call with an Internet-capable peer is a failure even with zero turns.
type VariantCheck={internet:"agent"|"model"|"neither"; route:Route; probes:number; turns:number};
export function offlineCheck({internet,route,probes,turns}:VariantCheck){
  const local=internet==="neither";
  return turns===0 && probes===(local?2:0) && canRequest(route)===local &&
    route.itonami===(internet==="agent"?"networked":"available") &&
    route.murakumo===(internet==="model"?"networked":"available") &&
    route.grant===(local?"granted":"unknown");
}
export const replacements={
  scope:"Android 17 x86_64, isolated test IDs and pins, no model, startup and one manual recheck",
  previous:{run:"home4534-capture-0591749b3d6d-e86b3d816.20261219213530763703",probes:2,turns:0,internet:"agent",
    route:{itonami:"available",murakumo:"available",grant:"granted",store:"missing"}},
  current:[
    {run:"home4534-capture-36303b5d860d-e86b3d816.20261219213934827931",internet:"agent",probes:0,turns:0,
      clip:"409e8b9d62ad181ef74ee673a6dc19ef028dcce5f6841dc7f621d4eee7ecef74",
      route:{itonami:"networked",murakumo:"available",grant:"unknown",store:"missing"}},
    {run:"home4534-capture-36303b5d860d-f90964292.20261219214001317757",internet:"model",probes:0,turns:0,
      clip:"c1a5746c2f78b518c043f36678c08198328c649440581f3dee0ccb38bdb2ae40",
      route:{itonami:"available",murakumo:"networked",grant:"unknown",store:"missing"}},
    {run:"home4534-capture-36303b5d860d-e86b3d816.20261219214021651832",internet:"neither",probes:2,turns:0,
      clip:"295dd023fa2f875c77a8bca68053353f5956c5abca764a98b15de04b5c0b5e91",
      route:{itonami:"available",murakumo:"available",grant:"granted",store:"missing"}}
  ]
} as const;
if(import.meta.main)console.log(JSON.stringify({...readiness,updateChecks,modelChecks,replacements},null,2));
