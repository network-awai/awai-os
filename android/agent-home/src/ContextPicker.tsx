import {msg,number} from "./messages.ts";
import {useRef, useState} from "react";
import {contextBundle, preview, sameSource, sources, type Citation, type SubmittedQuote} from "./context.ts";
import {topicSources,type Topic} from "./topic.ts";
import {chooseMaterial,currentMaterial,type Material} from "./topic-material.ts";
import type {Session} from "./session.ts";

export function Quotes({items}:{items:SubmittedQuote[]}) {
  return <div className="ms-excerpts">
    {items.map(item=><section key={item.slot}>
      <b>{item.slot}{msg("gap")}{item.label}</b>
      <small>{item.range ? msg(item.excerpt?"quote.rangeExcerpt":"quote.rangeFull",{range:item.range}) : item.excerpt && item.perSpeakerLimit ? msg("quote.perSpeaker",{count:item.perSpeakerLimit}) : item.excerpt?msg("quote.first",{count:number(item.sourceLength??Array.from(item.text).length)}):msg("part.full")}</small>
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
        <b>{msg(material?"topic.withMaterial":"topic.active")}</b>
        <span>{!attached ? msg("topic.chooseAgain") : material
          ? material.label+" · "+attached.quotes.at(-1)?.range
          : attached.quotes.map(q=>q.label+(q.excerpt?msg("quote.excerptMark"):"")).reduce((first,second)=>msg("topic.pair",{first,second}))}</span>
      </button>
      {material ? <button type="button" onClick={()=>choose()}>{msg("topic.removeMaterial")}</button> :
        session.assets.some(a=>a.kind!=="app" && a.body.trim()) &&
        <button type="button" aria-haspopup="dialog" onClick={open} disabled={busy}>{msg("topic.addMaterial")}</button>}
      <button type="button" onClick={stop}>{msg("topic.end")}</button>
    </div>
    <dialog ref={dialog} aria-labelledby="ms-topic-title" className="ms-picker ms-material"
      onClose={()=>{setPending(undefined);setEditing(false);}}>
      <h2 id="ms-topic-title">{msg("topic.dialog")}</h2>
      <p>{msg("topic.dialogNote")}</p>
      {(available.length>0 || pending) && <>
        <label htmlFor="ms-resource">{msg("topic.choose")}</label>
        <select id="ms-resource" value={pending?.id??""} onChange={e=>{
          const id=e.currentTarget.value;
          setPending(available.find(x=>x.id===id));
        }}>
          <option value="">{msg("topic.only")}</option>
          {pending && !available.some(x=>x.id===pending.id) && <option value={pending.id} disabled>{msg("topic.materialGone")}</option>}
          {available.map(m=><option value={m.id} key={m.id}>{m.label}</option>)}
        </select>
      </>}
      {valid && valid.sections>1 && <div className="ms-range">
        <button type="button" disabled={!valid.section}
          onClick={()=>setPending(chooseMaterial(session,topic,valid.tab,valid.section-1))}>{msg("topic.previousRange")}</button>
        <span role="status">{valid.section+1} / {valid.sections}</span>
        <button type="button" disabled={valid.section+1>=valid.sections}
          onClick={()=>setPending(chooseMaterial(session,topic,valid.tab,valid.section+1))}>{msg("topic.nextRange")}</button>
      </div>}
      {candidate ? <Quotes key={pending?.id+"-"+pending?.start}
        items={pending?[candidate.quotes.at(-1)!, ...candidate.quotes.slice(0,-1)]:candidate.quotes}/> : editing &&
        <p role="alert">{msg("topic.badRange")}</p>}
      <div className="ms-choices">
        <button type="button" ref={cancel} onClick={()=>dialog.current?.close()}>{msg("action.cancel")}</button>
        <button type="button" className="ms-attach" disabled={!candidate || busy}
          onClick={()=>{
            if(busy || !topicSources(session,topic,pending)) return;
            dialog.current?.close();
            choose(pending);
          }}>{msg("topic.use")}</button>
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
      {msg("picker.open")}
    </button>
    <dialog ref={dialog} aria-labelledby="ms-cite-title" className="ms-picker"
      onClose={()=>{setItems([]);setSelected([]);}}>
      <h2 id="ms-cite-title">{msg("picker.title")}</h2>
      <p>{msg("picker.note")}</p>
      <div className="ms-sources">
        {items.map((c,index)=>{
          const i=selected.findIndex(x=>sameSource(x,c));
          return <button type="button" key={c.kind+c.id} data-kind={c.kind}
            autoFocus={index===0} disabled={i<0 && selected.length===2} aria-pressed={i>=0}
            onClick={()=>setSelected(i<0?[...selected,c]:selected.filter(x=>!sameSource(x,c)))}>
            <b>{i<0?"":(i===0?"A":"B")+msg("gap")}{c.label}</b><span>{c.text}</span>
          </button>;
        })}
      </div>
      <div className="ms-preview">
        {selected.length>0 && <Quotes items={preview(selected)}/>}
      </div>
      <small role="status">{invalid?msg("picker.invalid"):
        msg("picker.count",{done:selected.length,total:2})}</small>
      <div className="ms-choices">
        <button type="button" onClick={()=>dialog.current?.close()}>{msg("action.stopAsking")}</button>
        <button type="button" className="ms-attach" disabled={!selected.length || invalid || disabled} onClick={()=>{
          if (!selected.length || invalid) return;
          dialog.current?.close();
          choose(selected);
        }}>{msg("picker.attach")}</button>
      </div>
    </dialog>
  </>;
}
