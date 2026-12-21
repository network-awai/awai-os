// Home can verify installed components, never the presence of a usable model from
// package names. Only a completed signed turn establishes an answer in this session.
import type {DevicePort,Session} from "./session.ts";
import {pilot143} from "../design/session-versions.mts";
type Role = keyof typeof pilot143.packages;
type Codes = Record<`${Role}Code`,string>;
const component:Record<Role,[string,string]>={
  home:["Home","会話で操作"],
  agent:["営","質問の受付"],
  model:["Murakumo","モデル名"],
  store:["Awai Store","読取・スクロール"],
};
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
    const [name,feature]=component[role];
    return version && Number(version)<minimum ? [{role,name,feature,minimum}] : [];
  });
}
const states=["available","missing","disabled","untrusted","unavailable","networked","unknown"] as const;
type Status=typeof states[number];
export type ModelState="loaded"|"stored"|"missing"|"unknown";
export function readModelState(raw:unknown):ModelState {
  return raw==="loaded" || raw==="stored" || raw==="missing" ? raw : "unknown";
}
export const modelStateName:Record<ModelState,string>={
  loaded:"読み込み済み",stored:"ファイルあり・未読込",missing:"標準モデルが未設定",unknown:"未確認"
};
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
export const statusName:Record<Status,string>={
  available:"確認済み", missing:"未インストール", disabled:"無効・一時停止中",
  networked:"インターネット権限あり", untrusted:"署名が一致しません", unavailable:"必要な機能がありません", unknown:"未確認"
};
export function networkedPeers(route:Route){
  return [route.itonami==="networked" && "営",route.murakumo==="networked" && "Murakumo"].filter(Boolean).join("と");
}
export function guidance(route:Route){
  const peers=networkedPeers(route);
  if (peers) return peers+"にインターネット権限があります。端末内で質問に答えるには、オフライン版に切り替えて再確認してください。";
  const providers=[route.itonami,route.murakumo];
  if (canRequest(route) && route.modelState==="missing")
    return "Murakumo で標準モデルを取り込むか、別のモデルを読み込んでください。準備後に再確認できます。";
  if (canRequest(route) && route.modelState==="stored")
    return "標準モデルのファイルがあります。生成を許可すると、端末でファイルを検証して読み込みます。";
  if (canRequest(route) && route.modelState==="loaded")
    return "モデルは端末に読み込まれています。質問を送る前に内容を確認できます。";
  if (canRequest(route)) return "端末で質問を確認してから推論を始めます。モデルが未設定の場合は Murakumo で準備してください。";
  if (providers.includes("untrusted") || route.grant==="untrusted")
    return "署名または権限の発行元を確認できません。管理元の配布版を確認してください。";
  if (providers.includes("disabled")) return "設定で無効または一時停止中のアプリを確認してください。";
  if (providers.includes("missing")) return route.store==="available" ?
    "ストアで不足しているアプリを確認してください。" : "この端末には営と Murakumo の両方が必要です。配布元のアプリ構成を確認してください。";
  if (providers.includes("unavailable") || route.grant==="denied")
    return "対応するバージョンの営と Murakumo が必要です。アプリの更新を確認してください。";
  return "接続状況を再確認してください。端末内ガイドはそのまま使えます。";
}

export const recovery = {
  "not-sent":"質問を送信しませんでした。",
  "cancelled":"Murakumo で生成をキャンセルしました。",
  "model-needed":"端末にモデルが用意されていません。Murakumo でモデルを取り込むか、取り込み済みのモデルを読み込んでください。",
  "model-failed":"モデルを読み込めませんでした。Murakumo でモデルのファイルを確認してください。",
  "too-long":"モデルの入力上限を超えました。質問や引用を短くしてください。",
  "busy":"Murakumo は別の処理中です。少し待ってからもう一度お試しください。",
  "timeout":"応答を時間内に確認できませんでした。自動で再送はしません。",
} as const;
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
  return result.outcome==="generated" ? result.model+" · "+result.engine+" · 出力 "+result.tokens+" トークン" : recovery[result.outcome];
}
