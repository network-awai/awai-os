import {useRef, useState} from "react";
import {contextBundle, preview, sameSource, sources, type Citation, type SubmittedQuote} from "./context.ts";
import type {Session} from "./session.ts";

export function Quotes({items}:{items:SubmittedQuote[]}) {
  return <div className="ms-excerpts">
    {items.map(item=><section key={item.slot}>
      <b>{item.slot}　{item.label}</b>
      <small>{item.excerpt && item.perSpeakerLimit ? "各発言の先頭最大 "+item.perSpeakerLimit+" 文字" : item.excerpt?"先頭 "+(item.sourceLength??Array.from(item.text).length).toLocaleString("ja-JP")+" 文字":"全文"}</small>
      <pre>{item.text}</pre>
    </section>)}
  </div>;
}

export function TopicPreview({items,stop}:{items:SubmittedQuote[];stop:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  return <>
    <div className="ms-topic">
      <button type="button" aria-haspopup="dialog" onClick={()=>dialog.current?.showModal()}>
        <b>話題を継続中</b>
        <span>{items.length ? items.map(q=>q.label+(q.excerpt?"（抜粋）":"")).join(" ＋ ") : "引用元を確認できません"}</span>
      </button>
      <button type="button" onClick={stop}>解除</button>
    </div>
    <dialog ref={dialog} aria-labelledby="ms-topic-title" className="ms-picker">
      <h2 id="ms-topic-title">次の質問に添える内容</h2>
      <p>最初に選んだやりとりと、この話題で最後に回答を受け取ったやりとりを引用します。「操作を頼む」では引用せず、次の質問まで話題を保持します。会話を切り替えると解除されます。</p>
      <Quotes items={items}/>
      <div className="ms-choices">
        <button type="button" onClick={()=>{dialog.current?.close();stop();}}>継続を解除</button>
        <button type="button" className="ms-attach" autoFocus onClick={()=>dialog.current?.close()}>閉じる</button>
      </div>
    </dialog>
  </>;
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
