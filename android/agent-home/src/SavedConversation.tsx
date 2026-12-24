import {formatLocale,msg} from "./messages.ts";
import {WatchSettings, type useLauncherWatch} from "./LauncherWatch.tsx";
import {useMemo, useState,useEffect} from "react";
import {createClient} from "@osdk/client";
import {OsdkProvider, useOsdkObjects} from "@osdk/react";
import {HomeEngine, HOME_ONTOLOGY_RID, HOME_OSDK_URL} from "./engine.ts";
import {HomeSavedSession} from "./ontology.ts";
import {catalog, matchesTitle, storeSession, type SavedEntry, type SavedRef, type Vault} from "./snapshot.ts";
import {sessionTitle,type Session} from "./session.ts";

declare global {
  interface Window { AwaiHomeVault?: Vault }
}

type ListProps = {
  open: (e:SavedEntry)=>void;
  remove: (e:SavedEntry)=>void;
  disabled: boolean;
};

function SavedList({open,remove,disabled}:ListProps) {
  const {data,error} = useOsdkObjects(HomeSavedSession);
  const [filter,setFilter] = useState("");
  if (error) return <small role="alert">{msg("vault.listFailed")}</small>;
  if (!data) return <small>{msg("vault.loading")}</small>;
  const items = (data as unknown as SavedEntry[]).filter(e=>matchesTitle(e.title,filter));
  return <>
    {data.length > 1 && <search>
      <label htmlFor="saved-search">{msg("vault.search")}</label>
      <input id="saved-search" type="search" value={filter} onChange={e=>setFilter(e.target.value)} />
    </search>}
    <div className="ms-saved-items">
      {items.map(e=><div className="ms-saved-row" key={e.savedId}>
        <button className="ms-reopen" disabled={disabled} onClick={()=>open(e)}>
          <span>{e.updateState==="new" && <b>{msg("vault.new")} · </b>}{e.title}</span>
          <small>{msg("vault.tabs",{count:e.tabCount,time:new Date(e.savedAt).toLocaleString(formatLocale(),{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"})})}</small>
        </button>
        <button className="ms-remove" aria-label={msg("vault.removeLabel",{title:e.title})} disabled={disabled} onClick={()=>remove(e)}>{msg("vault.remove")}</button>
      </div>)}
      {!items.length && <small role="status">{msg(data.length?"vault.noMatch":"vault.empty")}</small>}
    </div>
  </>;
}

type Props = {
  session:Session; status:ReturnType<typeof useLauncherWatch>;
  busy:boolean;
  reopen:(entry:SavedRef,raw:string)=>boolean;
  forget:(id:string)=>void;
  changed:()=>void;
};
type Decision = {kind:"save"; expected?:SavedRef} | {kind:"remove"; entry:SavedEntry};

export function SavedConversation({session,status,busy,reopen,forget,changed}:Props) {
  const vault = window.AwaiHomeVault;
  const [message,setMessage] = useState("");
  const [choice,choose] = useState<Decision|null>(null);
  const [entries,setEntries] = useState<SavedEntry[]|null>(null);
  const [title,setTitle] = useState("");
  const client = useMemo(()=>entries && createClient(HOME_OSDK_URL, HOME_ONTOLOGY_RID,
    async()=>"local", undefined, new HomeEngine({},[],{},entries).fetch),[entries]);
  useEffect(()=>{ if (entries && vault) reload(); },[status.updates,status.watch]);
  if (!vault) return null;

  function reload() {
    setEntries(catalog(vault!.summaries()));
  }
  function proposeSave() {
    setMessage("");
    setTitle(sessionTitle(session));
    choose({kind:"save",expected:session.saved});
  }
  function confirm() {
    if (!choice || busy) return;
    let ok = false;
    if (choice.kind === "save") {
      ok = storeSession(vault!,session,title,choice.expected);
      if (ok) changed();
    } else {
      ok = vault!.remove(choice.entry.savedId,choice.entry.revision);
      if (ok) forget(choice.entry.savedId);
    }
    setMessage(msg(ok ? choice.kind==="save"?"vault.saved":"vault.removed" : "vault.failed"));
    choose(null);
    reload();
    status.reload();
  }
  return <details className="ms-vault" onToggle={e=>{
    choose(null);setMessage("");
    if (e.currentTarget.open) {reload();status.reload();} else setEntries(null);
  }}>
    <summary>{msg("vault.title")}{status.updates && <b> · {msg("vault.new")}</b>}</summary>
    {choice ? <div className="ms-decision">
      {choice.kind==="save" ? <>
        <label htmlFor="save-name">{msg("vault.name")}</label>
        <input id="save-name" aria-describedby="save-scope" value={title} onChange={e=>setTitle(e.target.value)} maxLength={80} />
        <small id="save-scope">{msg("vault.scope")}</small>
        {choice.expected && <p>{msg("vault.askUpdate")}</p>}
      </> : <p>{msg("vault.askRemove",{title:choice.entry.title})}</p>}
      <button onClick={()=>choose(null)}>{msg("action.stopAsking")}</button>
      <button className="ms-commit" disabled={busy || (choice.kind==="save"&&!title.trim())} onClick={confirm}>
        {msg(choice.kind==="remove"?"vault.doRemove":choice.expected?"vault.doUpdate":"vault.doSave")}
      </button>
    </div> : client ? <>
      <button className="ms-pin" disabled={busy} onClick={proposeSave}>{msg(session.saved?"vault.update":"vault.save")}</button>
      {session.saved && <WatchSettings status={status} />}
      <OsdkProvider client={client}>
        <SavedList disabled={busy} remove={entry=>{setMessage("");choose({kind:"remove",entry});}}
          open={entry=>{
            const raw = vault.open(entry.savedId,entry.revision);
            if (!raw || !reopen(entry,raw)) {setMessage(msg("vault.restoreFailed"));reload();}
          }} />
      </OsdkProvider>
    </> : <small>{msg("vault.unlock")}</small>}
    <small role="status">{message}</small>
  </details>;
}
