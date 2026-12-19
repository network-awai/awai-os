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
if(import.meta.main)console.log(JSON.stringify(readiness,null,2));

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
