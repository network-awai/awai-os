import {formatLocale,msg} from "./messages.ts";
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
const format=(time:number)=>new Date(time).toLocaleString(formatLocale(),
  {month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});

export function WatchSettings({status}:{status:Status}) {
  if (!status.available) return null;
  const w=status.watch;
  return <details className="ms-watch" open={w ? true : undefined}>
    <summary>{msg(w ? w.scheduled?"watch.titleOn":"watch.titleInterrupted":"watch.title")}</summary>
    {w===false ? <>
      <p>{msg("watch.about")}</p>
      <button className="ms-start-watch" onClick={()=>status.apply("start")}>{msg("watch.start")}</button>
      <p>{msg("watch.aboutEvents")}</p>
      <button type="button" className="ms-start-events" onClick={()=>status.apply("start-events")}>{msg("watch.startEvents")}</button>
    </> : w ? <>
      <small>{msg("watch.last",{time:format(w.checkedAt)})}</small>
      {w.events && <small role="status">{msg(w.listening?"watch.listening":"watch.notListening")}</small>}
      <small>{msg("watch.stopNote")}</small>
      <button className="ms-stop-watch" onClick={()=>status.apply("stop")}>{msg("watch.stop")}</button>
    </> : <small>{msg("watch.locked")}</small>}
    {status.error && <small role="alert">{msg("watch.failed")}</small>}
  </details>;
}

export function WatchReport({status,apps,inspect}:{status:Status;apps:{appId:string;label:string}[];inspect:(id:string)=>void}) {
  const r=status.watch && status.watch.report;
  if (!r) return null;
  const show=(id:string)=>{
    const app=apps.find(a=>a.appId===id);
    return app ? <div key={id}><button className="ms-inspect" onClick={()=>inspect(id)}>
      {msg("watch.details",{app:app.label})}</button><small>{id}</small></div> : <div key={id}>{id}</div>;
  };
  return <section className="ms-notice" aria-label={msg("watch.report")}>
    <strong>{msg("watch.changed")}</strong>
    <small>{msg(r.trigger==="package-event"?"watch.byEvent":"watch.bySchedule",{time:format(r.observedAt)})}</small>
    {([["watch.added",r.added],["watch.removed",r.removed],["watch.updated",r.changed]] as const)
      .map(([key,ids])=>ids.length>0 && <div key={key}>
        <b>{msg(key,{count:ids.length})}</b>
        {ids.slice(0,5).map(show)}
        {ids.length>5 && <details><summary>{msg("watch.rest",{count:ids.length-5})}</summary>{ids.slice(5).map(show)}</details>}
      </div>)}
    <button className="ms-ack" onClick={()=>status.apply("ack")}>{msg("watch.ack")}</button>
    {status.error && <small role="alert">{msg("watch.ackFailed")}</small>}
  </section>;
}
