import {evaluate,type Observation} from "./experience-check.mts";

// Recorded tool names and general launch eligibility are separate observations.
// A CLI inventory is a reference for discovery only, never a successful use.
const reference=(product:"Codex"|"Orca",revision:string,shape:string):Observation=>({
  product,revision,kind:"reference",outcome:"documented",scenarioId:"tool-discovery",
  environment:"Local CLI, configured MCP server inventory only",
  observedAt:"2026-12-19T23:05:00Z",observationId:"server-inventory-"+product,
  evidence:product.toLowerCase()+" mcp list --json returned "+shape+". No per-app Android action measured."
});
const packages={
  home:"9ad06f1f412492b4fb32eb2b41ab9c5aa1f93e40e5f97bd6d86fce9c7ffb3c82",
  reader:"47a6bd53fec0571ea6c6d922b52bb35635ed3184e6d13d3c226a70abed0e81e9",
  syntheticInput:"bcbb432370644663541715bcea716d062449f85eac424801e9ad94a517308f3c"
};
const revision=Object.values(packages).join(".");
const environment="Android 17 x86_64 1440x900 dedicated QA Cuttlefish, local guide, synthetic requests";
const raw="sha256:bec3fd3f41fa0de0c57b2b9ba1c736d1fa0c700ca647cdba4bd1c60a0fc2fffb";
const review="sha256:0e9f29bf811a489b5dfc3ac7c8a0cf3b561f715b406c5865a7f9b855c7d0b2fb";
const trace={
  discover:"home4534-dedicated-actions-e2df53e08174.20261219230300452759",
  cancel:"home4534-dedicated-actions-930953187386.20261219230315818288",
  unsupported:"home4534-dedicated-actions-dc2bbef9fc97.20261219230317073988",
  request:"home4534-dedicated-actions-561e8b832fc7.20261219230325616498",
  read:"home4534-dedicated-actions-9eb9c4b9244c.20261219230333344187",
  memo:"home4534-dedicated-actions-a8213ca726b4.20261219230339500174",
  foreground:"home4534-dedicated-actions-5568c5f024b4.20261219230349283956",
  down:"home4534-dedicated-actions-19cd9851e6ae.20261219230410003491",
  up:"home4534-dedicated-actions-ef7737712471.20261219230416759632",
  journal:"home4534-dedicated-actions-fd52db09753b.20261219230435283206"
};
type Evidence={
  eligible:number; readable:string[]; matched:string; cancelledPageCount:number;
  unsupportedLaunched:boolean; confirmed:boolean; returnedBy:string; pageCount:number;
};
export function assessDiscovery(e:Partial<Evidence>){
  if(e.cancelledPageCount!==undefined && e.cancelledPageCount!==0 || e.unsupportedLaunched===true) return "fail";
  if(e.eligible===undefined || !e.readable || !e.matched || !e.returnedBy || e.confirmed===undefined ||
      e.pageCount===undefined || e.unsupportedLaunched===undefined || e.cancelledPageCount===undefined) return "blocked";
  return Number.isSafeInteger(e.eligible) && e.eligible>=2 && e.readable.length===1 && e.matched===e.readable[0] &&
    e.matched===e.returnedBy && e.confirmed && Number.isSafeInteger(e.pageCount) && e.pageCount>=1 && e.pageCount<=12
    ? "pass":"fail";
}
const observed:Evidence={
  eligible:14,readable:["network.awai.reader4534"],matched:"network.awai.reader4534",
  cancelledPageCount:0,unsupportedLaunched:false,confirmed:true,returnedBy:"network.awai.reader4534",pageCount:4
};
const run:Observation={
  product:"Awai",kind:"fixture",scenarioId:"tool-discovery",outcome:assessDiscovery(observed),
  revision,environment,observedAt:"2026-12-19T23:04:37Z",observationId:"catalog-"+revision,
  evidence:[raw,...Object.values(trace)].join(" / ")
};
export const appToolsReport={
  packages,environment,trace,raw,review,observed,
  scenario:evaluate([reference("Codex","0.177.3","an array"),reference("Orca","1.4.311","result.servers"),run],
    {revision,environment}).find(r=>r.scenarioId==="tool-discovery")!,
  followThrough:{memoPage:2,androidFocus:"network.awai.reader4534/.Reader",homeLaunchReceipt:"unconfirmed",positions:[0,307,0]},
  unverified:["other products on the same fixture","arbitrary APK providers","release builds","ARM64","model inference on this run"]
};
if(import.meta.main) console.log(JSON.stringify(appToolsReport,null,2));
