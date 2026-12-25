import {useEffect,useRef,useState} from "react";
import {msg,type Key} from "./messages.ts";
import {confirm,connect,give,links,look,onEnded,receive,Refused,show,take,type AppRow,type NearbyHost,type Peer} from "./nearby.ts";

type Side="give"|"take";
type View={at:"start";said?:string}|{at:"wait";text:string}|{at:"pick";peers:Peer[]}|{at:"digits";digits:string;side:Side}|
  {at:"paired";peer:string;mark:string;known:boolean}|{at:"list";apps:AppRow[]};
const REASONS=new Map<string,Key>([["NO_CONSENT","nearby.why.NO_CONSENT"],["NOT_READY","nearby.why.NOT_READY"],["PERMISSION","nearby.why.PERMISSION"],["NOT_APPROVED","nearby.why.NOT_APPROVED"],
  ["PEER_LEFT","nearby.why.PEER_LEFT"],["EXPIRED","nearby.why.EXPIRED"],["NO_CONNECTION","nearby.why.NO_CONNECTION"]]);
const reason=(error:unknown)=>msg(REASONS.get(error instanceof Refused ? error.why : "") ?? "nearby.why.OTHER");

/** A new device takes the list of apps from another one of the person's devices (AWAI-4342). */
export function NearbyApps({installed,openStore}:{installed:AppRow[];openStore?:()=>void}){
  const scope=globalThis as unknown as {AwaiNearby?:NearbyHost;awaiNearby?:typeof receive};
  const host=scope.AwaiNearby;
  const [view,setView]=useState<View>({at:"start"});
  const [paired,setPaired]=useState(()=>host ? links(host) : []);
  const turn=useRef(0);
  useEffect(()=>{
    if(!host) return;
    scope.awaiNearby=receive;
    onEnded(why=>{ turn.current++; setView({at:"start",said:reason(new Refused(why))}); });
    return ()=>{ onEnded(undefined); host.stop(); };
  },[]);
  if(!host) return null;

  const stop=(said?:string)=>{ turn.current++; host.stop(); setPaired(links(host)); setView({at:"start",said}); };
  const run=(text:string,work:()=>Promise<View>)=>{
    const mine=++turn.current;
    setView({at:"wait",text});
    work().then(next=>{ if(mine===turn.current) setView(next); },error=>{ if(mine===turn.current) stop(reason(error)); });
  };
  const answer=(side:Side,same:boolean)=>run(msg("nearby.waitPeer"),async()=>{
    const {peer,mark,known}=await confirm(host,same);
    setPaired(links(host));
    if(side==="give") return {at:"paired",peer,mark,known};
    setView({at:"wait",text:msg("nearby.waitList",{mark})});
    return {at:"list",apps:await take(host)};
  });
  const missing=view.at==="list" ? view.apps.filter(a=>!installed.some(b=>b.id===a.id)) : [];

  return <section className="ms-nearby" aria-label={msg("nearby.title")}>
    <h3>{msg("nearby.title")}</h3>
    <div aria-live="polite">
      {view.at==="start" && view.said ? <p>{view.said}</p> : null}
      {view.at==="wait" ? <p>{view.text}</p> : null}
    </div>
    {view.at==="start" ? <>
      <p>{msg("nearby.note")}</p>
      <div className="ms-nearby-row">
        <button type="button" onClick={()=>run(msg("nearby.looking"),async()=>({at:"pick",peers:await look(host)}))}>{msg("nearby.take")}</button>
        <button type="button" onClick={()=>run(msg("nearby.showing"),async()=>({at:"digits",digits:await show(host),side:"give"}))}>{msg("nearby.give")}</button>
      </div>
      {paired.length ? <ul>{paired.map(link=><li key={link.id}>
        <span>{msg("nearby.link",{mark:link.mark})}</span>
        <button type="button" onClick={()=>{ host.forget(link.id); setPaired(links(host)); }}>{msg("nearby.forget",{mark:link.mark})}</button>
      </li>)}</ul> : null}
    </> : null}
    {view.at==="pick" ? <>
      <p>{msg("nearby.pick")}</p>
      <div className="ms-nearby-row">{view.peers.map(({peer,mark})=>
        <button type="button" key={peer} onClick={()=>run(msg("nearby.connecting"),async()=>({at:"digits",digits:await connect(host,peer),side:"take"}))}>{msg("nearby.device",{mark})}</button>)}</div>
    </> : null}
    {view.at==="digits" ? <>
      <p>{msg("nearby.compare")}</p>
      <output className="ms-nearby-digits" aria-label={[...view.digits].join(" ")}>{view.digits.slice(0,3)} {view.digits.slice(3)}</output>
      <div className="ms-nearby-row">
        <button type="button" onClick={()=>answer(view.side,true)}>{msg("nearby.same")}</button>
        <button type="button" onClick={()=>answer(view.side,false)}>{msg("nearby.different")}</button>
      </div>
    </> : null}
    {view.at==="paired" ? <>
      <p>{msg(view.known ? "nearby.pairedAgain" : "nearby.paired",{mark:view.mark})}</p>
      <div className="ms-nearby-row">
        <button type="button" onClick={()=>run(msg("nearby.sending"),async()=>{ await give(host,view.peer,installed); return {at:"start",said:msg("nearby.sent")}; })}>{msg("nearby.send",{count:installed.length})}</button>
      </div>
    </> : null}
    {view.at==="list" ? <>
      <p>{missing.length ? msg("nearby.missing",{count:missing.length}) : msg("nearby.nothingMissing")}</p>
      <ul>{missing.map(a=><li key={a.id}><span>{a.label}</span></li>)}</ul>
    </> : null}
    {view.at==="list" && missing.length && openStore ? <button type="button" onClick={openStore}>{msg("nearby.store")}</button> : null}
    {view.at!=="start" ? <button type="button" onClick={()=>stop(view.at==="list" ? undefined : msg("nearby.why.stopped"))}>{msg(view.at==="list" ? "nearby.close" : "action.cancel")}</button> : null}
  </section>;
}
