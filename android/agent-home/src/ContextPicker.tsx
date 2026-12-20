import {useRef, useState} from "react";
import {contextBundle, preview, sameSource, sources, type Citation, type SubmittedQuote} from "./context.ts";
import {topicSources,type Topic} from "./topic.ts";
import {chooseMaterial,currentMaterial,type Material} from "./topic-material.ts";
import type {Session} from "./session.ts";

export function Quotes({items}:{items:SubmittedQuote[]}) {
  return <div className="ms-excerpts">
    {items.map(item=><section key={item.slot}>
      <b>{item.slot}　{item.label}</b>
      <small>{item.range ? item.range+(item.excerpt?" · 抜粋":" · 全文") : item.excerpt && item.perSpeakerLimit ? "各発言の先頭最大 "+item.perSpeakerLimit+" 文字" : item.excerpt?"先頭 "+(item.sourceLength??Array.from(item.text).length).toLocaleString("ja-JP")+" 文字":"全文"}</small>
      <pre>{item.text}</pre>
    </section>)}
  </div>;
}

export function TopicPreview({session,topic,material,choose,stop,busy}:{
  session:Session;topic:Topic;material?:Material;choose:(m?:Material)=>void;stop:()=>void;busy:boolean;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const cancel=useRef<HTMLButtonElement>(null);
  const [editing,setEditing]=useState(false);
  const [pending,setPending]=useState<Material>();
  const attached=topicSources(session,topic,material);
  const available=editing ? session.assets.flatMap(tab=>chooseMaterial(session,topic,tab)??[]) : [];
  const candidate=editing ? topicSources(session,topic,pending) : null;
  const valid=pending && currentMaterial(session,topic,pending);
  function open(){
    setPending(material);
    setEditing(true);
    dialog.current?.showModal();
    // React autoFocus would also run when a topic mounts with the dialog closed.
    cancel.current?.focus();
  }
  return <>
    <div className="ms-topic">
      <button type="button" aria-haspopup="dialog" onClick={open} disabled={busy}>
        <b>{material?"話題と資料を確認":"話題を継続中"}</b>
        <span>{!attached ? "資料を選び直してください" : material
          ? material.label+" · "+attached.quotes.at(-1)?.range
          : attached.quotes.map(q=>q.label+(q.excerpt?"（抜粋）":"")).join(" ＋ ")}</span>
      </button>
      {material ? <button type="button" onClick={()=>choose()}>資料を外す</button> :
        session.assets.some(a=>a.kind!=="app" && a.body.trim()) &&
        <button type="button" aria-haspopup="dialog" onClick={open} disabled={busy}>資料を添える</button>}
      <button type="button" onClick={stop}>解除</button>
    </div>
    <dialog ref={dialog} aria-labelledby="ms-topic-title" className="ms-picker ms-material"
      onClose={()=>{setPending(undefined);setEditing(false);}}>
      <h2 id="ms-topic-title">次の質問に添える内容</h2>
      <p>資料を添えるのは今回の質問だけです。次の質問には話題の起点と直近の回答を含むやりとりを使います。操作の依頼には添えません。</p>
      {(available.length>0 || pending) && <>
        <label htmlFor="ms-resource">この会話のページ・ファイル</label>
        <select id="ms-resource" value={pending?.id??""} onChange={e=>{
          const id=e.currentTarget.value;
          setPending(available.find(x=>x.id===id));
        }}>
          <option value="">話題だけで質問</option>
          {pending && !available.some(x=>x.id===pending.id) && <option value={pending.id} disabled>利用できない資料</option>}
          {available.map(m=><option value={m.id} key={m.id}>{m.label}</option>)}
        </select>
      </>}
      {valid && valid.sections>1 && <div className="ms-range">
        <button type="button" disabled={!valid.section}
          onClick={()=>setPending(chooseMaterial(session,topic,valid.tab,valid.section-1))}>前の範囲</button>
        <span role="status">{valid.section+1} / {valid.sections}</span>
        <button type="button" disabled={valid.section+1>=valid.sections}
          onClick={()=>setPending(chooseMaterial(session,topic,valid.tab,valid.section+1))}>次の範囲</button>
      </div>}
      {candidate ? <Quotes key={pending?.id+"-"+pending?.start}
        items={pending?[candidate.quotes.at(-1)!, ...candidate.quotes.slice(0,-1)]:candidate.quotes}/> : editing &&
        <p role="alert">資料が変わったか、文字のない範囲です。範囲や資料を選び直してください。</p>}
      <div className="ms-choices">
        <button type="button" ref={cancel} onClick={()=>dialog.current?.close()}>キャンセル</button>
        <button type="button" className="ms-attach" disabled={!candidate || busy}
          onClick={()=>{
            if(busy || !topicSources(session,topic,pending)) return;
            dialog.current?.close();
            choose(pending);
          }}>この内容を使う</button>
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
