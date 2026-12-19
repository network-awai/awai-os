// Home can verify installed components, never the presence of a usable model from
// package names. Only a completed signed turn establishes an answer in this session.
import type {DevicePort,Session} from "./session.ts";
const states=["available","missing","disabled","untrusted","unavailable","unknown"] as const;
type Status=typeof states[number];
export type Route={
  itonami:Status; murakumo:Status; store:Status;
  grant:"granted"|"denied"|"untrusted"|"unknown";
};
const unknown:Route={itonami:"unknown",murakumo:"unknown",store:"unknown",grant:"unknown"};
export function inspect(port?:DevicePort):Route {
  try {
    const raw=port?.inferenceRoute?.();
    if (!raw || raw.length>512) return unknown;
    const {itonami,murakumo,store,grant}=JSON.parse(raw);
    if (![itonami,murakumo,store].every(x=>states.includes(x)) ||
        !["granted","denied","untrusted","unknown"].includes(grant)) return unknown;
    return {itonami,murakumo,store,grant};
  } catch {return unknown;}
}
export const canRequest=(r:Route)=>r.itonami==="available" && r.murakumo==="available" && r.grant==="granted";
export function routeRow(s:Session,route:Route=unknown) {
  const last=s.steps.findLast(r=>["plan","turn","context"].includes(r.operation));
  return {sessionId:s.sessionId,...route,request:canRequest(route)?"available":"offline",
    lastReply:last?.state==="done"?"received":last?.state==="pending"?"waiting":last?"unavailable":"none"};
}
export const statusName:Record<Status,string>={
  available:"確認済み", missing:"未インストール", disabled:"無効・一時停止中",
  untrusted:"署名が一致しません", unavailable:"必要な機能がありません", unknown:"未確認"
};
export function guidance(route:Route){
  const providers=[route.itonami,route.murakumo];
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
