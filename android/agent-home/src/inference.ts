import {labels,msg} from "./messages.ts";
// Home can verify installed components, never the presence of a usable model from
// package names. Only a completed signed turn establishes an answer in this session.
import type {DevicePort,Session} from "./session.ts";
import {pilot143} from "../design/session-versions.mts";
type Role = keyof typeof pilot143.packages;
type Codes = Record<`${Role}Code`,string>;
const features=labels({home:"feature.home",agent:"feature.agent",model:"feature.model",store:"feature.store"});
const componentName=(role:Role)=>({home:"Home",agent:msg("brand.itonami"),model:"Murakumo",store:"Awai Store"})[role];
function code(value:unknown,status:Status){
  return (status==="available" || status==="unavailable" || status==="networked") && typeof value==="string" &&
    /^[1-9][0-9]{0,9}$/.test(value) && Number(value)<=2_100_000_000 ? value : "";
}
function versions(r:Route):Codes {
  return {homeCode:code(r.homeCode,"available"),agentCode:code(r.agentCode,r.itonami),
    modelCode:code(r.modelCode,r.murakumo),storeCode:code(r.storeCode,r.store)};
}
export function updates(r:Route) {
  const current=versions(r);
  return (["home","agent","model","store"] as const).flatMap(role=>{
    const version=current[`${role}Code`];
    const minimum=pilot143.packages[role].versionCode+1;
    const name=componentName(role),feature=features[role];
    return version && Number(version)<minimum ? [{role,name,feature,minimum}] : [];
  });
}
const states=["available","missing","disabled","untrusted","unavailable","networked","unknown"] as const;
type Status=typeof states[number];
export type ModelState="loaded"|"stored"|"missing"|"unknown";
export function readModelState(raw:unknown):ModelState {
  return raw==="loaded" || raw==="stored" || raw==="missing" ? raw : "unknown";
}
export const modelStateName:Record<ModelState,string>=labels({
  loaded:"model.loaded",stored:"model.stored",missing:"model.missing",unknown:"model.unknown"
});
export type Route=Partial<Codes> & {
  modelState?:ModelState;
  itonami:Status; murakumo:Status; store:Status;
  grant:"granted"|"denied"|"untrusted"|"unknown";
};
const unknown:Route={itonami:"unknown",murakumo:"unknown",store:"unknown",grant:"unknown"};
export function inspect(port?:DevicePort):Route {
  try {
    const raw=port?.inferenceRoute?.();
    if (!raw || raw.length>512) return unknown;
    const parsed=JSON.parse(raw);
    const {itonami,murakumo,store,grant}=parsed;
    if (![itonami,murakumo,store].every(x=>states.includes(x)) ||
        !["granted","denied","untrusted","unknown"].includes(grant)) return unknown;
    return {itonami,murakumo,store,grant,...versions(parsed)};
  } catch {return unknown;}
}
export const canRequest=(r:Route)=>r.itonami==="available" && r.murakumo==="available" && r.grant==="granted";
export function routeRow(s:Session,route:Route=unknown) {
  const last=s.steps.findLast(r=>["plan","turn","context"].includes(r.operation));
  return {sessionId:s.sessionId,...route,...versions(route),modelState:canRequest(route)?readModelState(route.modelState):"unknown",lastResult:last?.inference ? describeResult(last.inference) : "",request:canRequest(route)?"available":"offline",
    lastReply:last?.state==="done" || last?.state==="superseded"?"received":last?.state==="pending"?"waiting":last?"unavailable":"none"};
}
export const statusName:Record<Status,string>=labels({
  available:"status.available", missing:"status.missing", disabled:"status.disabled",
  networked:"status.networked", untrusted:"status.untrusted", unavailable:"status.unavailable", unknown:"status.unknown"
});
export function networkedPeers(route:Route){
  const agent=route.itonami==="networked", model=route.murakumo==="networked";
  return agent && model ? msg("route.both") : agent ? msg("brand.itonami") : model ? "Murakumo" : "";
}
export function guidance(route:Route){
  const peers=networkedPeers(route);
  if (peers) return msg("route.networked",{apps:peers});
  const providers=[route.itonami,route.murakumo];
  if (canRequest(route) && route.modelState==="missing")
    return msg("route.modelMissing");
  if (canRequest(route) && route.modelState==="stored")
    return msg("route.modelStored");
  if (canRequest(route) && route.modelState==="loaded")
    return msg("route.modelLoaded");
  if (canRequest(route)) return msg("route.ready");
  if (providers.includes("untrusted") || route.grant==="untrusted")
    return msg("route.untrusted");
  if (providers.includes("disabled")) return msg("route.disabled");
  if (providers.includes("missing")) return route.store==="available" ?
    msg("route.missingStore") : msg("route.missing");
  if (providers.includes("unavailable") || route.grant==="denied")
    return msg("route.version");
  return msg("route.recheck");
}

export const recovery = labels({
  "not-sent":"outcome.notSent",
  "cancelled":"outcome.cancelled",
  "model-needed":"outcome.modelNeeded",
  "model-failed":"outcome.modelFailed",
  "too-long":"outcome.tooLong",
  "busy":"outcome.busy",
  "timeout":"outcome.timeout",
});
type Outcome=keyof typeof recovery;
export type InferenceResult = {outcome:Outcome} |
  {outcome:"generated"; model:string; engine:"llama.cpp"; tokens:number};

// The callback ID is matched before this is called. Metadata arrives through the native
// bridge separately from generated text. Never interpret a model's answer as a receipt.
export function readInference(raw:unknown, value:string|null):InferenceResult|undefined {
  if (typeof raw!=="object" || !raw) return;
  const {outcome,model,engine,tokens}=raw as Record<string,unknown>;
  if (typeof outcome!=="string") return;
  if (value===null && Object.hasOwn(recovery,outcome)) return {outcome:outcome as Outcome};
  if (value?.trim() && outcome==="generated" && engine==="llama.cpp" &&
      typeof model==="string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(model) &&
      typeof tokens==="number" && Number.isInteger(tokens) && tokens>=0 && tokens<=256)
    return {outcome,engine,model,tokens};
}
export function resultRow(result:InferenceResult) {
  return result.outcome==="generated" ? {outcome:result.outcome,model:result.model,engine:result.engine,outputTokens:String(result.tokens)}
    : {outcome:result.outcome,model:"",engine:"",outputTokens:""};
}
export function describeResult(result:InferenceResult) {
  return result.outcome==="generated" ? msg("outcome.generated",{model:result.model,engine:result.engine,count:result.tokens}) : recovery[result.outcome];
}
