import {useEffect,useState} from "react";
import {change,readWatch,type Watch,type WatchAction,type WatchPort} from "./watch.ts";
import type {SavedRef} from "./snapshot.ts";

export function useLauncherWatch(ref?:SavedRef) {
  const vault=window.AwaiHomeVault;
  const port=vault?.watchState && vault.changeWatch && vault.hasUpdates?vault as WatchPort:undefined;
  const [state,setState]=useState<{key:string;watch:Watch|false|null;updates:boolean;error:boolean}>();
  const key=JSON.stringify([ref?.savedId,ref?.revision]);
  const current=state?.key===key ? state : undefined;
  function read(error=false) {
    if (!port) return;
    try {
      const watch=ref?readWatch(port.watchState(ref.savedId,ref.revision)):null;
      setState({key,watch,updates:port.hasUpdates(),error});
      return watch;
    } catch { setState({key,watch:null,updates:false,error:true}); }
  }
  useEffect(()=>{
    const reload=()=>read();
    const visible=()=>{ if (!document.hidden) read(); };
    read();
    window.addEventListener("awai:time",reload);
    window.addEventListener("focus",visible);
    document.addEventListener("visibilitychange",visible);
    return ()=>{
      window.removeEventListener("awai:time",reload);
      window.removeEventListener("focus",visible);
      document.removeEventListener("visibilitychange",visible);
    };
  },[key,port]);
  function apply(op:WatchAction){
    if (!port || !ref || !current) return;
    try { read(!change(port,ref,current.watch,op)); } catch { read(true); }
  }
  return {available:!!port,watch:current?.watch,updates:current?.updates,error:current?.error,apply,reload:()=>read()};
}
type Status = ReturnType<typeof useLauncherWatch>;
const format=(time:number)=>new Date(time).toLocaleString("ja-JP",
  {month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});

export function WatchSettings({status}:{status:Status}) {
  if (!status.available) return null;
  const w=status.watch;
  return <details className="ms-watch" open={w ? true : undefined}>
    <summary>アプリの定期確認{w ? w.scheduled?" · 設定済み":" · 中断中":""}</summary>
    {w===false ? <>
      <p>Android のアプリ一覧を最短15分間隔で確認します。識別子と版は端末内に暗号化して保存し、この会話だけに報告します。</p>
      <button className="ms-start-watch" onClick={()=>status.apply("start")}>定期確認だけ開始</button>
      <p>Home がメモリに残っている間は、他のアプリを使っていても変更通知を受けて確認できます。</p>
      <button type="button" className="ms-start-events" onClick={()=>status.apply("start-events")}>定期確認と変更時の確認を開始</button>
    </> : w ? <>
      <small>前回の確認 {format(w.checkedAt)} · 端末内のみ</small>
      {w.events && <small role="status">{w.listening?"Android の変更通知を受信中":"変更通知を受信できません"}</small>}
      <small>停止すると比較用の一覧と未読の報告を消去します。</small>
      <button className="ms-stop-watch" onClick={()=>status.apply("stop")}>この会話の確認を停止</button>
    </> : <small>会話の保存状態を確認してください。</small>}
    {status.error && <small role="alert">変更できませんでした。保存一覧を開き直してください。</small>}
  </details>;
}

export function WatchReport({status,apps,inspect}:{status:Status;apps:{appId:string;label:string}[];inspect:(id:string)=>void}) {
  const r=status.watch && status.watch.report;
  if (!r) return null;
  const show=(id:string)=>{
    const app=apps.find(a=>a.appId===id);
    return app ? <div key={id}><button className="ms-inspect" onClick={()=>inspect(id)}>
      {app.label} の詳細を見る</button><small>{id}</small></div> : <div key={id}>{id}</div>;
  };
  return <section className="ms-notice" aria-label="Manimani の定期確認">
    <strong>Manimani　アプリ一覧が変わりました</strong>
    <small>Android のアプリ一覧 · {r.trigger==="package-event"?"変更通知":"定期確認"} · {format(r.observedAt)} に確認</small>
    {([["追加",r.added],["一覧から削除",r.removed],["バージョン変更",r.changed]] as const)
      .map(([label,ids])=>ids.length>0 && <div key={label}>
        <b>{label}　{ids.length} 件</b>
        {ids.slice(0,5).map(show)}
        {ids.length>5 && <details><summary>残り {ids.length-5} 件</summary>{ids.slice(5).map(show)}</details>}
      </div>)}
    <button className="ms-ack" onClick={()=>status.apply("ack")}>確認済みにする</button>
    {status.error && <small role="alert">確認状態を更新できませんでした。</small>}
  </section>;
}
