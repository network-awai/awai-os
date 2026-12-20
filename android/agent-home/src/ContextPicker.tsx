import {useRef, useState} from "react";
import {contextBundle, preview, sameSource, sources, type Citation, type SubmittedQuote} from "./context.ts";
import type {Session} from "./session.ts";

export function Quotes({items}:{items:SubmittedQuote[]}) {
  return <div className="ms-excerpts">
    {items.map(item=><section key={item.slot}>
      <b>{item.slot}　{item.label}</b>
      <small>{item.excerpt?"先頭 "+(item.sourceLength??Array.from(item.text).length).toLocaleString("ja-JP")+" 文字":"全文"}</small>
      <pre>{item.text}</pre>
    </section>)}
  </div>;
}

export function ContextPicker({session, disabled, attached, draft, choose}:{
  session:Session; disabled:boolean; attached:Citation[]; draft:string; choose:(sources:Citation[])=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [items,setItems]=useState<Citation[]>([]);
  const [selected,setSelected]=useState<Citation[]>([]);
  const invalid=selected.length>0 && !contextBundle(session,selected,draft.trim() || "?");
  return <>
    <button type="button" className="ms-cite" disabled={disabled}
      onClick={()=>{
        setItems(sources(session));
        setSelected(attached);
        dialog.current?.showModal();
      }}>
      引用
    </button>
    <dialog ref={dialog} aria-labelledby="ms-cite-title" className="ms-picker"
      onClose={()=>{setItems([]);setSelected([]);}}>
      <h2 id="ms-cite-title">この会話から引用</h2>
      <p>ページ、ファイル、会話から2件まで選べます。今回の質問だけに使い、操作は実行しません。</p>
      <div className="ms-sources">
        {items.map((c,index)=>{
          const i=selected.findIndex(x=>sameSource(x,c));
          return <button type="button" key={c.kind+c.id} data-kind={c.kind}
            autoFocus={index===0} disabled={i<0 && selected.length===2} aria-pressed={i>=0}
            onClick={()=>setSelected(i<0?[...selected,c]:selected.filter(x=>!sameSource(x,c)))}>
            <b>{i<0?"":i===0?"A　":"B　"}{c.label}</b><span>{c.text}</span>
          </button>;
        })}
      </div>
      <div className="ms-preview">
        {selected.length>0 && <Quotes items={preview(selected)}/>}
      </div>
      <small role="status">{invalid?"引用元が変わったか、質問と資料の合計が上限を超えています。選び直してください。":
        selected.length+" / 2 件を選択"}</small>
      <div className="ms-choices">
        <button type="button" onClick={()=>dialog.current?.close()}>やめる</button>
        <button type="button" className="ms-attach" disabled={!selected.length || invalid || disabled} onClick={()=>{
          if (!selected.length || invalid) return;
          dialog.current?.close();
          choose(selected);
        }}>質問に添える</button>
      </div>
    </dialog>
  </>;
}
