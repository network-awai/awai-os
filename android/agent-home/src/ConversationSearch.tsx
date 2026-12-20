import {useMemo,useState,useRef,useEffect,type ReactNode} from "react";
import {createClient} from "@osdk/client";
import {OsdkProvider,useOsdkObjects} from "@osdk/react";
import {HomeEngine,HOME_OSDK_URL,HOME_ONTOLOGY_RID} from "./engine.ts";
import {HomeSearchHit} from "./ontology.ts";
import {lookup,type Hit,type Landing,type Lookup} from "./lookup.ts";
import type {Session} from "./session.ts";

type Props={items:Session[];disabled:boolean;open:(landing:Landing)=>void};
const labels={title:"会話名",assistant:"Manimani",me:"あなた",file:"ファイル",browser:"ページ"};

function Matches({items,disabled,open,results}:{results:Lookup}&Props){
  const {data,error}=useOsdkObjects(HomeSearchHit);
  const [expired,setExpired]=useState(false);
  if(error) return <small role="alert">検索結果を読み込めません。</small>;
  if(!data) return <small role="status">検索中…</small>;
  return <>
    {(data as unknown as Hit[]).map(hit=>{
      const sample=results.preview(items,hit);
      if(!sample) return <small key={hit.hitId}>内容が変わりました。再検索してください。</small>;
      return <button key={hit.hitId} type="button" className="ms-hit" disabled={disabled} onClick={()=>{
        const target=results.land(items,hit);
        if(target) open(target);
        else setExpired(true);
      }}>
        <small>{labels[hit.kind]}{hit.ordinal>0 && " · "+hit.ordinal}</small>
        {hit.kind!=="title" && <span>{sample.title}</span>}
        <span>{sample.before}<mark>{sample.match}</mark>{sample.after}</span>
      </button>;
    })}
    {expired && <small role="status">会話の変更や操作の完了を確認し、再検索してください。</small>}
  </>;
}

export function ConversationSearch({items,disabled,open,children}:Props & {children:ReactNode}){
  const [query,change]=useState("");
  const [results,setResults]=useState<Lookup>();
  const [page,show]=useState(0);
  const composing=useRef(false);
  const input=useRef<HTMLInputElement>(null);
  const client=useMemo(()=>results && createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,
    async()=>"local",undefined,new HomeEngine({},[],{hits:results.page(page)}).fetch),[results,page]);
  function reset(){ change("");setResults(undefined);show(0); }
  useEffect(()=>{
    const hide=()=>{if(document.hidden) reset();};
    document.addEventListener("visibilitychange",hide);
    return ()=>document.removeEventListener("visibilitychange",hide);
  },[]);
  return <>
    <search className="ms-find">
      <form aria-label="開いている会話を検索" onSubmit={e=>{
        e.preventDefault();
        if(composing.current || !query.trim()) return;
        setResults(lookup(items,query));show(0);
      }}>
        <input type="search" aria-label="会話名・発言・タブ名" autoComplete="off" spellCheck={false}
          ref={input} placeholder="会話を検索" enterKeyHint="search" maxLength={120} value={query}
          onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
          onChange={e=>{change(e.target.value);setResults(undefined);show(0);}}/>
        <button type="submit" disabled={!query.trim()}>検索</button>
      </form>
      {query && <small>開いている会話の発言・会話名・タブ名だけを端末内で検索します。</small>}
    </search>
    {results && client ? <div key={page} className="ms-results">
      <div className="ms-find-count">
        <small role="status">{results.count}件{results.pages>1 && " · "+(page+1)+" / "+results.pages}</small>
        <button type="button" onClick={()=>{reset();input.current?.focus();}}>一覧に戻る</button>
      </div>
      <OsdkProvider client={client}>
        <Matches items={items} disabled={disabled} results={results} open={target=>{reset();open(target);}}/>
      </OsdkProvider>
      {results.pages>1 && <div className="ms-find-count">
        <button type="button" disabled={!page} onClick={()=>show(page-1)}>前へ</button>
        <button type="button" disabled={page+1>=results.pages} onClick={()=>show(page+1)}>次へ</button>
      </div>}
    </div> : children}
  </>;
}
