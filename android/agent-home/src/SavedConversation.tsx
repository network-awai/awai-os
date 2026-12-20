import {WatchSettings, type useLauncherWatch} from "./LauncherWatch.tsx";
import {useMemo, useState,useEffect} from "react";
import {createClient} from "@osdk/client";
import {OsdkProvider, useOsdkObjects} from "@osdk/react";
import {HomeEngine, HOME_ONTOLOGY_RID, HOME_OSDK_URL} from "./engine.ts";
import {HomeSavedSession} from "./ontology.ts";
import {catalog, matchesTitle, storeSession, type SavedEntry, type SavedRef, type Vault} from "./snapshot.ts";
import type {Session} from "./session.ts";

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
  if (error) return <small role="alert">保存一覧を取得できません。</small>;
  if (!data) return <small>読み込み中…</small>;
  const items = (data as unknown as SavedEntry[]).filter(e=>matchesTitle(e.title,filter));
  return <>
    {data.length > 1 && <search>
      <label htmlFor="saved-search">保存した会話を検索</label>
      <input id="saved-search" type="search" value={filter} onChange={e=>setFilter(e.target.value)} />
    </search>}
    <div className="ms-saved-items">
      {items.map(e=><div className="ms-saved-row" key={e.savedId}>
        <button className="ms-reopen" disabled={disabled} onClick={()=>open(e)}>
          <span>{e.updateState==="new" && <b>新着 · </b>}{e.title}</span>
          <small>{new Date(e.savedAt).toLocaleString("ja-JP",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"})} · {e.tabCount} タブ</small>
        </button>
        <button className="ms-remove" aria-label={e.title+" の保存分を削除"} disabled={disabled} onClick={()=>remove(e)}>削除</button>
      </div>)}
      {!items.length && <small role="status">{data.length?"該当する会話がありません。":"まだ保存した会話はありません。"}</small>}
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
    setTitle(session.title);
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
    setMessage(ok ? (choice.kind==="save"?"端末に保存しました。":"保存分を削除しました。")
      : "変更できませんでした。保存一覧と端末のロックを確認してください。");
    choose(null);
    reload();
    status.reload();
  }
  return <details className="ms-vault" onToggle={e=>{
    choose(null);setMessage("");
    if (e.currentTarget.open) {reload();status.reload();} else setEntries(null);
  }}>
    <summary>会話の保存と復元{status.updates && <b> · 新着</b>}</summary>
    {choice ? <div className="ms-decision">
      {choice.kind==="save" ? <>
        <label htmlFor="save-name">会話の名前</label>
        <input id="save-name" aria-describedby="save-scope" value={title} onChange={e=>setTitle(e.target.value)} maxLength={80} />
        <small id="save-scope">会話、ページ、メモと、この会話でたどった Web 文書のリンクを端末に暗号化して保存します。端末から読み込んだファイルのタブ、下書き、操作の許可は保存しません。</small>
        {choice.expected && <p>この会話の保存分を更新しますか？</p>}
      </> : <p>「{choice.entry.title}」の保存分を削除しますか？ この会話の定期確認も停止します。開いている会話は残ります。</p>}
      <button onClick={()=>choose(null)}>やめる</button>
      <button className="ms-commit" disabled={busy || (choice.kind==="save"&&!title.trim())} onClick={confirm}>
        {choice.kind==="remove"?"削除する":choice.expected?"更新する":"保存する"}
      </button>
    </div> : client ? <>
      <button className="ms-pin" disabled={busy} onClick={proposeSave}>{session.saved?"この会話の保存分を更新":"この会話を保存"}</button>
      {session.saved && <WatchSettings status={status} />}
      <OsdkProvider client={client}>
        <SavedList disabled={busy} remove={entry=>{setMessage("");choose({kind:"remove",entry});}}
          open={entry=>{
            const raw = vault.open(entry.savedId,entry.revision);
            if (!raw || !reopen(entry,raw)) {setMessage("復元できませんでした。");reload();}
          }} />
      </OsdkProvider>
    </> : <small>端末のロックを解除して保存一覧を開き直してください。</small>}
    <small role="status">{message}</small>
  </details>;
}
