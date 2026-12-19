import {useOsdkObjects} from "@osdk/react";
import {HomeInferenceRoute} from "./ontology.ts";
import {guidance,statusName,type Route} from "./inference.ts";

export function InferenceStatus({sessionId,recheck,store,settings,model,busy}:{
  sessionId:string; recheck:()=>void; store:()=>void; settings:()=>void;
  model?:()=>void; busy:boolean;
}){
  const query=useOsdkObjects(HomeInferenceRoute);
  const route=query.data?.find(r=>r.sessionId===sessionId) as unknown as
    (Route & {lastReply:string; lastResult:string; request:string}) | undefined;
  // Preserve the native details node and its open state while the SDK rebinds.
  if (!route) return <details className="ms-route">
    <summary>Manimani の接続状況　{query.error ? "取得できません" : "確認中…"}</summary>
    {query.error && <button type="button" onClick={recheck}>再確認</button>}
  </details>;
  const available=route.request==="available";
  const status=available ? route.lastReply==="received" ? "この会話で応答を確認" :
    route.lastReply==="waiting" ? "応答待ち" : route.lastReply==="unavailable" ?
    "前回の応答なし" : "質問可能 · モデル未確認" : "端末内ガイド";
  const disabled=route.itonami==="disabled" || route.murakumo==="disabled";
  return <details className="ms-route">
    <summary>Manimani の接続状況　{status}</summary>
    <dl>
      {route.lastResult && <><dt>前回の結果</dt><dd>{route.lastResult}</dd></>}
      <dt>営</dt><dd>{statusName[route.itonami]}</dd>
      <dt>Murakumo</dt><dd>{statusName[route.murakumo]}</dd>
      <dt>端末内推論の権限</dt><dd>{route.grant==="granted"?"確認済み":route.grant==="denied"?"未付与":route.grant==="untrusted"?"発行元が不一致":"未確認"}</dd>
      <dt>Awai Store</dt><dd>{statusName[route.store]}</dd>
    </dl>
    <p>{guidance(route)}</p>
    {disabled ? <button type="button" disabled={busy} onClick={settings}>設定を開く</button> :
      !available && route.store==="available" ?
        <button type="button" disabled={busy} onClick={store}>ストアを開く</button> :
      available && model && <button type="button" disabled={busy} onClick={model}>Murakumo を開く</button>}
    <button type="button" className="ms-recheck" disabled={busy} onClick={recheck}>再確認</button>
  </details>;
}
