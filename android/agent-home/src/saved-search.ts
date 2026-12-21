import {locked,lookup,type Hit,type Landing} from "./lookup.ts";
import {restore,type SavedRef,type Vault} from "./snapshot.ts";
import type {Session} from "./session.ts";

export type SavedHit=SavedRef & Pick<Hit,"hitId"|"kind"|"ordinal">;
type Preview=SavedHit & {title:string;before:string;match:string;after:string};
const ref=/^(?:legacy|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/;
const fold=(text:string)=>text.normalize("NFKC").toLowerCase();
export const savedPageSize=12;

export function savedResults(raw:string|null,id:string,query:string,page:number){
  if(!raw || raw.length>65536 || !id || !query.trim() || query.length>120 || !Number.isSafeInteger(page) || page<0) return;
  try {
    const data=JSON.parse(raw);
    if(data.page!==page || !Number.isSafeInteger(data.count) || data.count<0 || data.count>1200000 ||
       (page>0 && page*savedPageSize>=data.count) || !Array.isArray(data.rows) ||
       data.rows.length!==Math.min(savedPageSize,data.count-page*savedPageSize)) return;
    const excerpts=new Map<string,Preview>();
    const seen=new Set<string>();
    const hits:SavedHit[]=[];
    for(const row of data.rows){
      const {savedId,revision,kind,ordinal,title,before,match,after}=row;
      if(typeof savedId!=="string" || typeof revision!=="string" || !ref.test(savedId) || !ref.test(revision) ||
         !["title","me","assistant","file","browser"].includes(kind) || !Number.isSafeInteger(ordinal) ||
         (kind==="title"?ordinal!==0:ordinal<1) ||
         typeof title!=="string" || title.length>256 || typeof before!=="string" || before.length>18 ||
         typeof after!=="string" || after.length>34 || typeof match!=="string" || fold(match)!==fold(query.trim())) return;
      const key=savedId+":"+kind+":"+ordinal;
      if(seen.has(key)) return;
      seen.add(key);
      const hit={hitId:id+":"+hits.length,savedId,revision,kind,ordinal};
      excerpts.set(hit.hitId,{...hit,title,before,match,after});
      hits.push(hit);
    }
    function preview(hit:SavedHit){
      const row=excerpts.get(hit.hitId);
      if(row && row.savedId===hit.savedId && row.revision===hit.revision &&
          row.kind===hit.kind && row.ordinal===hit.ordinal) return row;
    }
    return {hits,count:data.count as number,page,preview,
      land(vault:Pick<Vault,"open">,live:readonly Session[],hit:SavedHit,sessionId:string):Landing|undefined {
        const sample=preview(hit);
        if(!sample || !live[0] || locked(live[0]) || !sessionId ||
           live.some(s=>s.saved?.savedId===hit.savedId || s.sessionId===sessionId)) return;
        // A search result grants no access. Only the native vault can reopen
        // the exact, still-current revision after lock and deletion checks.
        let raw:string|null;
        try { raw=vault.open(sample.savedId,sample.revision); } catch { return; }
        const session=restore(raw,sessionId);
        if(!session || session.title!==sample.title) return;
        const {kind,ordinal}=sample;
        const result=lookup([session],query);
        const location={hitId:sessionId+":"+kind+":"+ordinal,sessionId,kind,ordinal};
        const landing=result?.land([session],location);
        if(!landing || landing.start<0 || landing.end<=landing.start) return;
        session.saved={savedId:sample.savedId,revision:sample.revision};
        return landing;
      }
    };
  } catch { return; }
}
export type SavedResults=NonNullable<ReturnType<typeof savedResults>>;

export type SavedPort={
  search(id:string,term:string,page:number,openIds:string):void;
};
export type SearchHost={
  AwaiSavedSearch?:SavedPort;
  awaiSavedMatches?:(id:string,raw:string|null)=>void;
};

// One UI request owns its callback. Late responses from a hidden drawer,
// an edited query or an older results page cannot populate another search.
export function requestSavedPage(host:SearchHost,query:string,page:number,live:readonly Session[],
    done:(matches?:SavedResults)=>void){
  const term=query.trim();
  if(!term || query.length>120 || !Number.isSafeInteger(page) || page<0 || !host.AwaiSavedSearch) {
    done();
    return ()=>{};
  }
  const id=crypto.randomUUID();
  const timer=setTimeout(()=>receive(id,null),10000);
  function cancel(){
    clearTimeout(timer);
    if(host.awaiSavedMatches===receive) delete host.awaiSavedMatches;
  }
  function receive(token:string,raw:string|null){
    if(token!==id || host.awaiSavedMatches!==receive) return;
    cancel();
    done(savedResults(raw,id,term,page));
  }
  host.awaiSavedMatches=receive;
  try {host.AwaiSavedSearch.search(id,term,page,JSON.stringify(live.flatMap(s=>s.saved?[s.saved.savedId]:[])));}
  catch {receive(id,null);}
  return cancel;
}
