import {baseline} from "./experience-baseline.mts";
import {evaluate,type Observation} from "./experience-check.mts";
import {linkTarget,siteFor} from "../src/web.ts";

const revision="35a5399cbc6f1477977228c5fe11677d9e6a2697";
const source="https://apps.extensions.modelcontextprotocol.io/api/index.html";
const target="https://apps.extensions.modelcontextprotocol.io/api/documents/quickstart.html";
const environment="Android 17 x86_64 Cuttlefish 1440x900";
const video="sha256:fae1d98d3ba16594ccd4746e046304f8a177ea2ec54724082de1cc901ab3a08a";

type Hop={requestId:string;sessionId:string;url:string;displayedUrl:string;contentVerified:boolean;consentRef:string};
export type WebRun={
  run:string;
  kind:"cancel"|"offline"|"live";
  requests:number;
  tabs:number[];
  promptUrl?:string;
  hops:Hop[];
  noteSource?:string;
};

// A refusal and successful offline parsing are separate controls. Even together
// they cannot prove that two independently approved live responses were shown.
export function assessWebRun(r:WebRun) {
  if(!r.run.trim()) throw Error("Missing run");
  const [a,b]=r.hops;
  const denied=r.kind==="cancel" && r.promptUrl===source && r.requests===0 &&
    r.hops.length===0 && r.tabs.length===1 && r.tabs[0]===0;
  const navigation=r.hops.length===2 && a.url===source && !!siteFor(a.url) &&
    linkTarget(a.url,b.url)===b.url && a.sessionId.length>0 && a.sessionId===b.sessionId &&
    a.requestId!==b.requestId && r.hops.every(h=>h.requestId.length>0 && h.url===h.displayedUrl && h.contentVerified) &&
    r.noteSource===b.url && r.tabs.join(",")==="3,0,3";
  const fresh=navigation && !!a.consentRef && !!b.consentRef && a.consentRef!==b.consentRef;
  return {
    refusal:r.kind==="cancel" ? denied?"pass":"fail" : "unknown",
    offline:r.kind==="offline" ? navigation && r.requests===0?"pass":"fail" : "unknown",
    live:r.kind==="live" ? fresh && r.requests===2?"pass":"fail" : "unknown"
  };
}
const cancellation:WebRun={
  run:"home4534-capture-5a40b22e5521-62002748e.20261219171222835541",
  kind:"cancel",promptUrl:source,requests:0,tabs:[0],hops:[]
};
const offline:WebRun={
  run:"home4534-capture-96cb7065ab99-06241a615.20261219171250191214",
  kind:"offline",requests:0,tabs:[3,0,3],noteSource:target,
  hops:[source,target].map((url,i)=>({requestId:"fixture-step-"+(i+1),sessionId:"fixture-A",url,
    displayedUrl:url,contentVerified:true,consentRef:""}))
};
const references=baseline.scenarios.flatMap(s=>s.evidence).filter(r=>r.kind==="reference" && r.scenarioId==="web");
const observations:Observation[]=[...references,{
  observationId:offline.run,scenarioId:"web",product:"Awai",revision,environment:environment+" offline documents",
  kind:"fixture",outcome:assessWebRun(offline).offline==="pass"?"pass":"fail",
  observedAt:"2026-12-19T17:12:50.191Z",evidence:offline.run+" / test HTML only / "+video
}];
export const webReview={
  version:"2026-12-19.4",revision,video,
  comparison:evaluate(observations,{revision,environment:environment+" offline documents"}).find(s=>s.scenarioId==="web"),
  controls:[{...cancellation,js:"00c8b3a19f80746cd16f85e6ed6ab394ef1ca415b34a87b33ab26ed652c021c2",
    result:assessWebRun(cancellation),modelMs:[4762]},
    {...offline,js:"1756d3484b030126311dfb998251a094caf7efea6981ce008bff57ce94df69b8",
      result:assessWebRun(offline),modelMs:[5207,4600,4483]}],
  model:"qwen4-35b-a3b via test bridge",requestsUnit:"external document GETs only",
  unverified:["live document retrieval after trusted user consent","interactive websites","Android default Home","ARM64"]
};
if(import.meta.main)console.log(JSON.stringify(webReview,null,2));
