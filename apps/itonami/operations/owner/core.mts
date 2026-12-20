import {mergeReplica,type Replica} from "./replica.mts";
/** One identity per package, plus explicitly namespaced host-only plug-ins.
 * A catalog entry is evidence of a declaration, never installation or authorization. */
export type Application = {
  id:string; title:string; ownerRepo:string|null;
  tauri:Array<{repo:string;path:string;revision:string|null}>;
  apk:Array<{catalog:string;code:number;sha256:string;signer:string|null}>;
  screens:string[]; actions:string[]; functions:string[];
  kinds?:string[]; prefix?:string;
  binding:"workspace"|"host"|"in-process"|"plugin"|"unknown";
};
export type AppState={schema:"itonami.library.v1";revision:number;pins:string[];replica?:Replica};
export type SetPin={id:string;pinned:boolean;expectedRevision:number};
export const ownerId="network.itonami.app";
export function projectApplications(rows:Application[]){
  const ids=new Set<string>(), names=new Set<string>(), screens=new Set<string>();
  return rows.map(r=>{
    if(!r.id || ids.has(r.id) || !r.title)throw Error("APPLICATION_ID");
    ids.add(r.id);
    for(const s of r.screens){
      if(!s.startsWith("ui://") || screens.has(s) || (r.binding!=="plugin" && !s.startsWith("ui://"+r.id+"/")))throw Error("SCREEN_ID");
      screens.add(s);
    }
    for(const op of [...r.actions,...r.functions]){
      if(!op || names.has(op))throw Error("OPERATION_ID");
      names.add(op);
    }
    for(const apk of r.apk)if(!/^[a-f0-9]{64}$/.test(apk.sha256)||!Number.isSafeInteger(apk.code))throw Error("APK_ID");
    const selected=r.ownerRepo?r.tauri.filter(t=>t.repo===r.ownerRepo):r.tauri;
    if(r.ownerRepo && selected.length!==1)throw Error("AMBIGUOUS_OWNER");
    const paired=r.screens.length>0 && selected.length===1;
    const mapping=selected.length>1?"conflict":paired?"declared":r.screens.length?"screen-only":"no-screen";
    return {...r,mapping,stateTools:r.functions.some(n=>n.endsWith("_get_state")) &&
      r.actions.some(n=>n.endsWith("_put_state")),installed:null,sharedDeviceData:null};
  });
}
export type WorkspaceInput={id:string;note:string;kind:string;pinned:boolean;expectedRevision:number};
export type SyncInput={code:string;expectedRevision:number};
type Write=SetPin|WorkspaceInput|SyncInput;
export function applicationCore(rows:Application[],read:()=>AppState|null,actor=crypto.randomUUID().replaceAll("-","")){
  const applications=projectApplications(rows);
  const byId=new Map(applications.map(a=>[a.id,a]));
  const blank=():Replica=>({schema:"itonami.replica.v1",cells:{}});
  const kinds=(id:string)=>byId.get(id)?.kinds??["Note"];
  function checked(replica:Replica){
    const r=mergeReplica(blank(),replica);
    for(const [key,c] of Object.entries(r.cells)){
      const id=key.slice(2),field=key.slice(0,2);
      if(!byId.has(id)||c.clock>=Number.MAX_SAFE_INTEGER-1||
        !(field==="n:"||field==="p:"&&(c.value===null||c.value==="1")||
          field==="k:"&&c.value!==null&&kinds(id).includes(c.value)))throw Error("INVALID_FIELD");
    }
    return r;
  }
  const pins=(r:Replica)=>Object.keys(r.cells).filter(k=>k.startsWith("p:")&&r.cells[k].value==="1").map(k=>k.slice(2));
  function state(){
    const s:AppState=read()??{schema:"itonami.library.v1",revision:0,pins:[]};
    if(s.schema!=="itonami.library.v1" || !Number.isSafeInteger(s.revision) || s.revision<0 ||
       !Array.isArray(s.pins)||s.pins.some(id=>!byId.has(id)))throw Error("CORRUPT_STATE");
    const legacy=blank();
    for(const id of s.pins)legacy.cells["p:"+id]={actor:"0".repeat(32),clock:1,value:"1"};
    const replica=checked(s.replica===undefined?legacy:s.replica);
    if(JSON.stringify(pins(replica))!==JSON.stringify([...s.pins].sort()))throw Error("CORRUPT_PINS");
    return {schema:s.schema,revision:s.revision,pins:pins(replica),replica};
  }
  function getState(){
    const {schema,revision,pins}=state();
    return {schema,revision,pins};
  }
  function getWorkspace(id:string){
    if(!byId.has(id))throw Error("UNKNOWN_APP");
    const {revision,pins,replica:{cells}}=state();
    return {note:cells["n:"+id]?.value??"",kind:cells["k:"+id]?.value??kinds(id)[0],pinned:pins.includes(id),revision};
  }
  function exportSync(){
    const bytes=new TextEncoder().encode(JSON.stringify(state().replica));
    let raw="";
    for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(raw).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
  }
  function decode(code:string){
    if(typeof code!=="string"||code.length>3000000||!/^[A-Za-z0-9_-]+$/.test(code))throw Error("INVALID_SYNC");
    const raw=atob(code.replaceAll("-","+").replaceAll("_","/"));
    return checked(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(raw,x=>x.charCodeAt(0)))));
  }
  function validate(input:Write,op:"pin"|"workspace"|"sync"="pin"){
    const s=state();
    if(!input||typeof input!=="object"||Object.keys(input).sort().join(",")!==({
        pin:"expectedRevision,id,pinned",workspace:"expectedRevision,id,kind,note,pinned",sync:"code,expectedRevision"})[op])throw Error("INVALID_ARGUMENTS");
    if(s.revision!==input.expectedRevision||s.revision===Number.MAX_SAFE_INTEGER)throw Error("STALE_REVISION");
    let replica=mergeReplica(blank(),s.replica);
    if("code" in input){
      replica=mergeReplica(replica,decode(input.code));
    }else{
      const {id,pinned}=input;
      if(!byId.has(id)||typeof pinned!=="boolean")throw Error("INVALID_PIN");
      const set=(key:string,value:string|null,fallback:string|null=null)=>{
        const prev=s.replica.cells[key];
        if((prev?prev.value:fallback)!==value)replica.cells[key]={clock:(prev?.clock??0)+1,actor,value};
      };
      set("p:"+id,pinned?"1":null);
      if("note" in input){
        if(typeof input.note!=="string"||!kinds(id).includes(input.kind))throw Error("INVALID_WORKSPACE");
        set("n:"+id,input.note||null);
        set("k:"+id,input.kind,kinds(id)[0]);
      }
      replica=checked(replica);
    }
    const next={...s,pins:pins(replica),revision:s.revision+1,replica};
    return {mode:"VALIDATE_ONLY" as const,receipt:JSON.stringify([op,s,input,next]),next};
  }
  function execute(input:Write,receipt:string,save:(s:AppState)=>void,op:"pin"|"workspace"|"sync"="pin"){
    const plan=validate(input,op);
    if(!receipt||plan.receipt!==receipt)throw Error("RECEIPT_MISMATCH");
    save(plan.next);
    if(JSON.stringify(state())!==JSON.stringify(plan.next))throw Error("READBACK_FAILED");
    return getState();
  }
  return {getState,getWorkspace,exportSync,validate,execute,list:()=>({applications,state:getState()})};
}
// Bind every existing app operation to its declared mode before offering it to a host.
export function bindOperations(rows:Application[],id:string,prefix:string,operations:{name:string;readOnly:boolean}[],screenIds:string[]){
  const app=rows.find(a=>a.id===id);
  if(!app)throw Error("UNREGISTERED_APPLICATION");
  const same=(a:string[],b:string[])=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
  if(!same(app.screens,screenIds.map(s=>"ui://"+id+"/"+s)) ||
      operations.some(o=>typeof o.readOnly!=="boolean") ||
      !same(app.functions,operations.filter(o=>o.readOnly).map(o=>prefix+"_"+o.name)) ||
      !same(app.actions,operations.filter(o=>!o.readOnly).map(o=>prefix+"_"+o.name)))throw Error("APPLICATION_CONTRACT_DRIFT:"+id);
  return app;
}
