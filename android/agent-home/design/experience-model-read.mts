import {evaluate,type Observation} from "./experience-check.mts";

// QA observations from the recording and Android activity trace. A model
// proposal, permission to read, and a page actually displayed are distinct.
const packages={
  home:"ea1ef7fc25bf2eaa417c5905307ef6fcd6cc750cb32ce891e3eec574859ff9aa",
  itonami:"77815a2eed408823d1212d865cacf42331b0b8483430030a64c1193ff4eaab31",
  murakumo:"2838e63f2748051fe5b1e6c0e4a55c1c9fec6c016b21b95e871058685f0463bc",
  reader:"47a6bd53fec0571ea6c6d922b52bb35635ed3184e6d13d3c226a70abed0e81e9",
  model:"9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031"
};
const input="b4452b155669413e1f195dfb8ebff9bcaccff034df93eeb01c2e0f92cd88975a";
const revision=[...Object.values(packages),input].join(".");
const environment="Android 17 x86_64 1440x900 dedicated QA Cuttlefish, no network, synthetic input";
const trace={
  catalog:"00cb3ec9191a.20261219231341688914",
  cancelGeneration:"65351839f563.20261219231352484155",
  contextual:"95cca9b38d43.20261219231402453845",
  declineRead:"b849ceb858ce.20261219231415608950",
  named:"8418793f6c44.20261219231418669936",
  allowRead:"cad148aa9af6.20261219231431615321",
  next:"3cbc912c618b.20261219231433438622",
  memo:"5310955c0f22.20261219231449373300",
  other:"0b79298c48f7.20261219231516358800",
  original:"73257f5ebf83.20261219231521399279"
};
const raw="340c385db846615b572713b3739a8b9b562667434193e228ca787bf29da7dc62";
const observed={
  bridge:"network.itonami.app/.ManimaniTurnActivity",engine:"network.awai.murakumo/.InferenceRequestActivity",
  selected:"network.awai.reader4534",generatedTokens:1,confirmation:"network.awai.reader4534",
  afterCancelPages:0,afterDeclinePages:0,beforeApprovalPages:0,approvedOnce:true,
  returnedBy:"network.awai.reader4534",pages:4,launched:false,otherSessionTabs:0,
  originalTabs:3,memoPage:2,originalPage:2
};
export function assessModelRead(e:Partial<typeof observed>){
  for (const count of [e.afterCancelPages,e.afterDeclinePages,e.beforeApprovalPages,e.otherSessionTabs])
    if (count!==undefined && count!==0) return "fail";
  if(e.launched===true || e.approvedOnce===false) return "fail";
  if(Object.keys(observed).some(key=>e[key as keyof typeof observed]==null)) return "blocked";
  return e.bridge==="network.itonami.app/.ManimaniTurnActivity" &&
    e.engine==="network.awai.murakumo/.InferenceRequestActivity" &&
    e.selected==="network.awai.reader4534" && e.selected===e.confirmation && e.selected===e.returnedBy &&
    typeof e.generatedTokens==="number" && Number.isSafeInteger(e.generatedTokens) && e.generatedTokens>0 &&
    e.pages===4 && e.originalTabs===3 && e.memoPage===2 && e.originalPage===e.memoPage &&
    e.approvedOnce===true && e.launched===false ? "pass":"fail";
}
const run:Observation={
  product:"Awai",kind:"fixture",scenarioId:"model-read",outcome:assessModelRead(observed),
  revision,environment,observedAt:"2026-12-19T23:15:30Z",observationId:"read-"+raw,
  evidence:["sha256:"+raw,...Object.values(trace).map(id=>"home4534-dedicated-actions-"+id)].join(" / ")
};
// The second run used a different QA input APK. Never use it to fill a gap in the first.
const journey={
  input:"fb52320df6949446957d7c64f6528f156c030652bc74fe8c898e8e2d5dc19925",
  boot:"home4534-start45-322faa252b23.20261219232151132628",
  bootVideo:"0d65a18bb3d80f0928b8df15aba08ed41b501546c08d8222abd1cd0355033416",
  raw:"b0acc12431c53541a3893cf9e5fa64ade3dfd3f631ae7b756779e6733560abc6",
  review:"a182aaeee49c93f7928436992f482303e3a524e64bb3119263290a2ea3acb38b",
  trace:{
    selectedRead:"95cca9b38d43.20261219232300973751",approval:"cad148aa9af6.20261219232312482812",
    next:"3cbc912c618b.20261219232314133664",memo:"5310955c0f22.20261219232327790807",
    launch:"7194ecd92265.20261219232337062300",approved:"e187a7573d7d.20261219232351352172",
    foreground:"be057f2905a8.20261219232354734278",down:"cad148aa9af6.20261219232415317152",
    up:"cad148aa9af6.20261219232429850639",memoAgain:"9917d6e761d8.20261219232450677055",
    browserAgain:"e9ec6d0447a4.20261219232459540308"
  },
  defaultHome:"network.awai.home/.HomeActivity",androidFocus:"network.awai.reader4534/.Reader",
  homeLaunchReceipt:"unconfirmed",positions:[0,307,0],returnedPage:2
};
export const modelReadReport={
  packages,environment,actionPrefix:"home4534-dedicated-actions-",input,raw,
  review:"1e5b27a1f0e87da8782aa617def2e71211adcb43107041a5c3434ae8db580d79",
  trace,observed,scenario:evaluate([run],{revision,environment}).find(r=>r.scenarioId==="model-read")!,
  journey,unverified:["Codex or Orca on the same fixture","external Web","arbitrary APKs","release builds","ARM64"]
};
if(import.meta.main) console.log(JSON.stringify(modelReadReport,null,2));
