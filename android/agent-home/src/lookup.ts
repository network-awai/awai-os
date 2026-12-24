import {sessionTitle,type Session,type Turn,type Asset} from "./session.ts";

// Addresses only. Query, text, previews and model inputs stay out of OSDK.
export type Hit={hitId:string;sessionId:string;kind:"title"|"me"|"assistant"|"browser"|"file";ordinal:number};
type Candidate={location:Hit;session:Session;item:Turn|Asset|Session;text:string;at:number;resourceId?:string;pageIndex?:number};
export type Landing={session:Session;location:Hit;start:number;end:number;resourceId?:string};
const fold=(value:string)=>value.normalize("NFKC").toLowerCase();
const size=12;
export function locked(s:Session){
  return s.steps.some(r=>["pending","executing","launching","awaiting"].includes(r.state));
}

// Map normalized matches back to the original string for visible previews and navigation.
// Half-width kana and composed combining marks can change UTF-16 length.
function range(text:string,at:number,length:number){
  if(text.normalize("NFKC")===text && text.toLowerCase().length===text.length)
    return {start:at,end:at+length};
  let base=0,start=-1;
  for(const {index,segment} of new Intl.Segmenter("ja",{granularity:"grapheme"}).segment(text)){
    const next=base+fold(segment).length;
    if(start<0 && next>at) start=index;
    if(next>=at+length) return {start,end:index+segment.length};
    base=next;
  }
  return {start:0,end:0};
}

export function lookup(sessions:readonly Session[],query:string) {
  const term=fold(query.trim());
  if(!term || query.length>120) return;
  const candidates=new Map<string,Candidate>();
  const seen=new Set<string>();
  for(const session of sessions){
    const {sessionId,turns,assets}=session;
    if(!sessionId || seen.has(sessionId)) return;
    seen.add(sessionId);
    const add=(kind:Hit["kind"],ordinal:number,item:Candidate["item"],text:string)=>{
      const at=fold(text).indexOf(term);
      if(at<0) return;
      const hitId=sessionId+":"+kind+":"+ordinal;
      candidates.set(hitId,{location:{hitId,sessionId,kind,ordinal},item,text,at,session,
        ...("resourceId" in item ? {resourceId:item.resourceId,pageIndex:item.document?.index} : {})});
    };
    add("title",0,session,sessionTitle(session));
    for(let i=turns.length-1;i>=0;i--) add(turns[i].by,i+1,turns[i],turns[i].text);
    for(let i=assets.length-1;i>=0;i--){
      const item=assets[i];
      if(item.sessionId===sessionId && item.kind!=="app") add(item.kind,i+1,item,item.title);
    }
  }
  const rows=Array.from(candidates.values(),c=>c.location);
  function resolve(current:readonly Session[],hit:Hit){
    const c=candidates.get(hit.hitId);
    const {sessionId,kind,ordinal}=hit;
    if(!c || c.location.sessionId!==sessionId || c.location.ordinal!==ordinal || c.location.kind!==kind) return;
    const matches=current.filter(s=>s.sessionId===sessionId);
    if(matches.length!==1 || matches[0]!==c.session) return;
    const s=c.session;
    if(kind==="title") return c.text===sessionTitle(s) ? c : undefined;
    if(kind==="me" || kind==="assistant"){
      const t=s.turns[ordinal-1];
      return t && t===c.item && t.by===kind && t.text===c.text ? c : undefined;
    }
    const a=s.assets[ordinal-1];
    return a && a===c.item && a.sessionId===sessionId && a.kind===kind && a.title===c.text &&
      a.resourceId===c.resourceId && a.document?.index===c.pageIndex ? c : undefined;
  }
  return {
    count:rows.length,pages:Math.ceil(rows.length/size),
    page(n:number){
      if(!Number.isSafeInteger(n) || n<0 || n*size>=rows.length) return [];
      return rows.slice(n*size,(n+1)*size).map(r=>({...r}));
    },
    preview(current:readonly Session[],hit:Hit){
      const c=resolve(current,hit);
      if(!c) return;
      const {start,end}=range(c.text,c.at,term.length);
      const before=Array.from(c.text.slice(Math.max(0,start-28),start)),after=Array.from(c.text.slice(end,end+48));
      return {title:sessionTitle(c.session),before:(before.length>12?"…":"")+before.slice(-12).join(""),
        match:c.text.slice(start,end),after:after.slice(0,22).join("")+(after.length>22?"…":"")};
    },
    land(current:readonly Session[],hit:Hit):Landing|undefined {
      const c=resolve(current,hit);
      if(!c || !current[0] || locked(current[0]) || locked(c.session)) return;
      const resourceId="resourceId" in c.item ? c.item.resourceId : undefined;
      return {session:c.session,location:{...c.location},...range(c.text,c.at,term.length),resourceId};
    }
  };
}
export type Lookup=NonNullable<ReturnType<typeof lookup>>;
