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
