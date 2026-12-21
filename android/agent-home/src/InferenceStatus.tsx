import {useOsdkObjects} from "@osdk/react";
import {HomeInferenceRoute,HomePlannerMandate} from "./ontology.ts";
import {guidance,networkedPeers,modelStateName,statusName,updates,type Route} from "./inference.ts";

export function InferenceStatus({sessionId,recheck,store,settings,model,busy,changePlanner}:{
  sessionId:string; recheck:()=>void; store:()=>void; settings:()=>void;
  model?:()=>void; busy:boolean; changePlanner:(revoke:boolean)=>void;
}){
  const query=useOsdkObjects(HomeInferenceRoute);
  const roles=useOsdkObjects(HomePlannerMandate);
  const role=roles.data?.find(r=>r.sessionId===sessionId) as unknown as
    {state:string; delegatedHandoffs:number; fixedHandoffReview:string; setupApproved?:number; setupDeclined?:number}|undefined;
  const active=role?.state==="active" && role.fixedHandoffReview==="delegated";
  const route=query.data?.find(r=>r.sessionId===sessionId) as unknown as
    (Route & {lastReply:string; lastResult:string; request:string}) | undefined;
  // Preserve the native details node and its open state while the SDK rebinds.
  if (!route) return <details className="ms-route">
    <summary>Manimani の接続状況　{query.error ? "取得できません" : "確認中…"}</summary>
    {query.error && <button type="button" onClick={recheck}>再確認</button>}
  </details>;
  const available=route.request==="available";
  const modelState=route.modelState ?? "unknown";
  const status=available ? modelState==="missing" ? "標準モデルが未設定" : route.lastReply==="received" ? "この会話で応答を確認" :
    route.lastReply==="waiting" ? "応答待ち" : route.lastReply==="unavailable" ?
    "前回の応答なし" : modelState==="loaded" ? "モデル読み込み済み" :
    modelState==="stored" ? "初回の生成時に読み込み" : "モデル未確認" : "端末内ガイド";
  const older=updates(route);
  const label=(name:string,code?:string)=>code ? name+" · v"+code : name;
  const disabled=route.itonami==="disabled" || route.murakumo==="disabled";
  return <details className="ms-route">
    <summary>Manimani の接続状況　{networkedPeers(route) ? "オフライン版が必要です" : older.length>0 && !available ? "更新の案内" : status}{active ? " · 定型依頼を委任中" : role && available ? " · 委任の設定" : ""}</summary>
    {role && available && <section aria-label="定型依頼の委任">
      <strong>定型の操作案</strong>
      <p role="status">{active?"この会話で営に任せています。":role.state==="revoked"?"委任を解除しました。":"営に渡す前に毎回確認します。"}
        {role.delegatedHandoffs>0 && " 定型依頼を営に渡した回数 "+role.delegatedHandoffs+" 回"}</p>
      {role.setupApproved!=null && role.setupDeclined!=null ?
        <p>今回の接続での委任設定 · 任せた回数 {role.setupApproved} 回 · やめた回数 {role.setupDeclined} 回</p> :
        <p>委任設定への回答回数は不明です。</p>}
      <p>「次のページへ」などの定型文だけが対象です。自由な質問、引用、複数手順の依頼は Home で確認します。生成とアプリ操作は別に確認します。会話を切り替えると解除されます。</p>
      <button type="button" disabled={busy && !active} onClick={()=>changePlanner(active)}>
        {active?"委任を解除":"この会話で任せる範囲を確認"}</button>
    </section>}
    <dl>
      {route.lastResult && <><dt>前回の結果</dt><dd>{route.lastResult}</dd></>}
      {route.homeCode && <><dt>Home</dt><dd>v{route.homeCode}</dd></>}
      <dt>{label("営",route.agentCode)}</dt><dd>{statusName[route.itonami]}</dd>
      <dt>{label("Murakumo",route.modelCode)}</dt><dd>{statusName[route.murakumo]}</dd>
      {available && <><dt>端末の言語モデル</dt><dd>{modelStateName[modelState]}</dd></>}
      <dt>端末内推論の権限</dt><dd>{route.grant==="granted"?"確認済み":route.grant==="denied"?"未付与":route.grant==="untrusted"?"発行元が不一致":"未確認"}</dd>
      <dt>{label("Awai Store",route.storeCode)}</dt><dd>{statusName[route.store]}</dd>
    </dl>
    <p aria-live="polite">{!available && route.itonami==="unavailable" && route.murakumo==="available" &&
      older.some(r=>r.role==="agent") ? "会話を始めるには営を更新してください。" : guidance(route)}</p>
    {disabled ? <button type="button" disabled={busy} onClick={settings}>設定を開く</button> :
      !available && route.store==="available" ?
        <button type="button" disabled={busy} onClick={store}>ストアを開く</button> :
      available && model && <button type="button" disabled={busy} onClick={model}>Murakumo を開く</button>}
    <button type="button" className="ms-recheck" disabled={busy} onClick={recheck}>再確認</button>
    {older.length>0 && <>
      <p><strong>機能別の必要バージョン</strong></p>
      <ul>{older.map(({role,name,feature,minimum})=>
        <li key={role}>{feature}　{name} v{minimum} 以降</li>)}</ul>
    </>}
  </details>;
}
