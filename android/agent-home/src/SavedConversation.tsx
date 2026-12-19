import {useState} from "react";
import {snapshot} from "./snapshot.ts";
import type {Session} from "./session.ts";
declare global {
  interface Window {
    AwaiHomeVault?: {
      exists(): boolean;
      save(text:string, replace:boolean):boolean;
      load(): string | null;
      forget(): boolean;
    }
  }
}

export function SavedConversation({session, reopen, busy}:{session:Session; reopen:(raw:string|null)=>boolean; busy:boolean}) {
  const vault = window.AwaiHomeVault;
  const [message, setMessage] = useState("");
  const [choice, choose] = useState<"save"|"forget"|null>(null);
  if (!vault) return null;
  const saved = vault.exists();
  return <details className="ms-vault">
    <summary>会話の保存と復元</summary>
    <small>この Android ユーザー用に会話とページ、メモを暗号化して 1 件保存します。読み込んだ文書と操作権限は含みません。自動更新はありません。</small>
    <button disabled={busy} onClick={()=>choose("save")}>この会話を保存</button>
    {saved && <>
      <button disabled={busy} onClick={()=>{if(!reopen(vault.load()))setMessage("復元できませんでした。");}}>保存した会話を開く</button>
      <button disabled={busy} onClick={()=>choose("forget")}>保存分を削除</button>
    </>}
    {choice && <div>
      <p>{choice==="forget"?"保存した会話を端末から削除しますか？":saved?"前の保存分を置き換えますか？":"この端末に保存しますか？"}</p>
      <button onClick={()=>choose(null)}>やめる</button>
      <button disabled={busy} onClick={()=>{
        const ok = choice==="forget"?vault.forget():vault.save(snapshot(session), saved);
        setMessage(!ok?"処理できませんでした。":choice==="forget"?"保存分を削除しました。":"端末に保存しました。");
        choose(null);
      }}>{choice==="save"?"保存する":"削除する"}</button>
    </div>}
    <small role="status">{message}</small>
  </details>;
}
