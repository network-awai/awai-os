import {useRef, useState} from "react";
import {sources, type Citation} from "./context.ts";
import type {Session} from "./session.ts";

export function ContextPicker({session, disabled, choose}:{
  session:Session; disabled:boolean; choose:(source:Citation)=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [items,setItems]=useState<Citation[]>([]);
  const [selected,setSelected]=useState<Citation>();
  return <>
    <button type="button" className="ms-cite" disabled={disabled}
      onClick={()=>{setItems(sources(session));setSelected(undefined);dialog.current?.showModal();}}>
      引用
    </button>
    <dialog ref={dialog} aria-labelledby="ms-cite-title" className="ms-picker"
      onClose={()=>{setItems([]);setSelected(undefined);}}>
      <h2 id="ms-cite-title">この会話から引用</h2>
      <p>次の質問にだけ添えます。回答から操作は実行しません。</p>
      <div className="ms-sources">
        {items.map(c=><button type="button" key={c.kind+c.id} data-kind={c.kind}
          aria-pressed={selected===c} onClick={()=>setSelected(c)}>
          <b>{c.label}</b><span>{c.text}</span>
        </button>)}
      </div>
      {selected && <><small>{selected.excerpt?"先頭の 1,200 文字を引用":"引用する内容"}</small>
        <pre>{selected.text}</pre></>}
      <div className="ms-choices">
        <button type="button" onClick={()=>dialog.current?.close()}>やめる</button>
        <button type="button" className="ms-attach" disabled={!selected || disabled} onClick={()=>{
          if (!selected) return;
          dialog.current?.close();
          choose(selected);
        }}>質問に添える</button>
      </div>
    </dialog>
  </>;
}
