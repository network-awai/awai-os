import {useMemo,useState,useRef,useEffect,type ReactNode} from "react";
import {createClient} from "@osdk/client";
import {OsdkProvider,useOsdkObjects} from "@osdk/react";
import {HomeEngine,HOME_OSDK_URL,HOME_ONTOLOGY_RID} from "./engine.ts";
import {HomeSearchHit,HomeSavedSearchHit} from "./ontology.ts";
import {lookup,type Hit,type Landing,type Lookup} from "./lookup.ts";
import type {Session} from "./session.ts";
import {requestSavedPage,savedPageSize,type SavedHit,type SavedResults,type SearchHost} from "./saved-search.ts";

declare global {
  interface Window extends SearchHost { awaiHideSearch?:()=>void }
}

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

type Reopen=(matches:SavedResults,hit:SavedHit)=>boolean;

function SavedMatches({matches,disabled,reopen}:{matches:SavedResults;disabled:boolean;reopen:Reopen}){
  const {data,error}=useOsdkObjects(HomeSavedSearchHit);
  if(error) return <small role="alert">検索結果を読み込めません。</small>;
  if(!data) return <small role="status">検索中…</small>;
  return <>{(data as unknown as SavedHit[]).map(hit=>{
    const row=matches.preview(hit);
    if(!row) return null;
    return <button key={hit.hitId} type="button" className="ms-hit" disabled={disabled}
        onClick={()=>reopen(matches,hit)}>
      <small>保存分 · {labels[hit.kind]}{hit.ordinal>0 && " · "+hit.ordinal}</small>
      {hit.kind!=="title" && <span>{row.title}</span>}
      <span>{row.before}<mark>{row.match}</mark>{row.after}</span>
    </button>;
  })}</>;
}

export function ConversationSearch({items,disabled,open,reopen,children}:Props & {reopen:Reopen;children:ReactNode}){
  const [saved,setSaved]=useState<SavedResults>();
  const [message,say]=useState("");
  const cancel=useRef<()=>void>(()=>{});
  const [query,change]=useState("");
  const [results,setResults]=useState<Lookup>();
  const [page,show]=useState(0);
  const composing=useRef(false);
  const input=useRef<HTMLInputElement>(null);
  const client=useMemo(()=>(results || saved) && createClient(HOME_OSDK_URL,HOME_ONTOLOGY_RID,
    async()=>"local",undefined,new HomeEngine({},[],{hits:results?.page(page),savedHits:saved?.hits}).fetch),[results,saved,page]);
  function reset(term=""){
    cancel.current();
    change(term);setResults(undefined);setSaved(undefined);say("");show(0);
  }
  function searchSaved(n:number){
    if(disabled || composing.current || !query.trim()) return;
    reset(query);show(n);say("端末の保存分を検索中…");
    cancel.current=requestSavedPage(window,query,n,items,list=>{
      setSaved(list);
      say(list?"":"端末のロックと保存内容を確認し、もう一度検索してください。");
    });
  }
  const list=results??saved;
  const pages=results?.pages??Math.ceil((saved?.count??0)/savedPageSize);
  const navigate=saved?searchSaved:show;
  useEffect(()=>{
    window.awaiHideSearch=reset;
    const hide=()=>{if(document.hidden) reset();};
    document.addEventListener("visibilitychange",hide);
    return ()=>{
      cancel.current();
      if(window.awaiHideSearch===reset) delete window.awaiHideSearch;
      document.removeEventListener("visibilitychange",hide);
    };
  },[]);
  return <>
    <search className="ms-find">
      <form aria-label="開いている会話を検索" onSubmit={e=>{
        e.preventDefault();
        if(composing.current || !query.trim()) return;
        reset(query);setResults(lookup(items,query));
      }}>
        <input type="search" aria-label="会話名・発言・タブ名" autoComplete="off" spellCheck={false}
          ref={input} placeholder="会話を検索" enterKeyHint="search" maxLength={120} value={query}
          onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
          onChange={e=>reset(e.target.value)}/>
        <button type="submit" disabled={!query.trim()}>検索</button>
      </form>
      {query.trim() && <>
        <small>検索は開いている会話が対象です。会話名・発言・タブ名を端末内で探します。</small>
        {window.AwaiSavedSearch && window.AwaiHomeVault &&
          <button type="button" className="ms-find-saved" disabled={disabled} onClick={()=>searchSaved(0)}>
            閉じた会話の保存分を検索
          </button>}
      </>}
      {message && <small role="status">{message}</small>}
    </search>
    {list && client ? <div key={page} className="ms-results">
      <div className="ms-find-count">
        <small role="status">{saved?"保存分":"表示中"} · {list.count}件{pages>1 && " · "+(page+1)+" / "+pages}</small>
        <button type="button" onClick={()=>{reset();input.current?.focus();}}>一覧に戻る</button>
      </div>
      <OsdkProvider client={client}>
        {results && <Matches items={items} disabled={disabled} results={results} open={target=>{reset();open(target);}}/>}
        {saved && <SavedMatches matches={saved} disabled={disabled} reopen={(matches,hit)=>{
          if(reopen(matches,hit)){reset();return true;}
          reset(query);say("保存内容が変わったか、会話を開けません。もう一度検索してください。");
          return false;
        }}/>}
      </OsdkProvider>
      {pages>1 && <div className="ms-find-count">
        <button type="button" disabled={!page || (!!saved && disabled)} onClick={()=>navigate(page-1)}>前へ</button>
        <button type="button" disabled={page+1>=pages || (!!saved && disabled)} onClick={()=>navigate(page+1)}>次へ</button>
      </div>}
    </div> : children}
  </>;
}
