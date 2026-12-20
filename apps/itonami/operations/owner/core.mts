/** One identity per package, plus explicitly namespaced host-only plug-ins.
 * A catalog entry is evidence of a declaration, never installation or authorization. */
export type Application = {
  id:string; title:string; ownerRepo:string|null;
  tauri:Array<{repo:string;path:string;revision:string|null}>;
  apk:Array<{catalog:string;code:number;sha256:string;signer:string|null}>;
  screens:string[]; actions:string[]; functions:string[];
  binding:"host"|"in-process"|"plugin"|"unknown";
};
export type AppState={schema:"itonami.library.v1";revision:number;pins:string[]};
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
export function applicationCore(rows:Application[],read:()=>AppState|null){
  const applications=projectApplications(rows);
  const ids=new Set(applications.map(a=>a.id));
  const getState=():AppState=>{
    const s=read()??{schema:"itonami.library.v1",revision:0,pins:[]};
    if(s.schema!=="itonami.library.v1" || !Number.isSafeInteger(s.revision) || s.revision<0 ||
       !Array.isArray(s.pins) || s.pins.some(p=>typeof p!=="string") || new Set(s.pins).size!==s.pins.length)
      throw Error("CORRUPT_STATE");
    return {...s,pins:[...s.pins]};
  };
  function validate(input:SetPin){
    const s=getState();
    if(!input || !ids.has(input.id) || typeof input.pinned!=="boolean" ||
        Object.keys(input).sort().join(",")!=="expectedRevision,id,pinned")throw Error("INVALID_PIN");
    if(s.revision!==input.expectedRevision || s.revision===Number.MAX_SAFE_INTEGER)throw Error("STALE_REVISION");
    const pins=new Set(s.pins);
    if(input.pinned)pins.add(input.id);else pins.delete(input.id);
    const next={...s,pins:[...pins].sort(),revision:s.revision+1};
    return {mode:"VALIDATE_ONLY" as const,receipt:JSON.stringify(["itonami_set_pin",s,input.id,input.pinned]),next};
  }
  function execute(input:SetPin,receipt:string,save:(s:AppState)=>void){
    const plan=validate(input);
    if(!receipt||plan.receipt!==receipt)throw Error("RECEIPT_MISMATCH");
    save(plan.next);
    const result=getState();
    if(JSON.stringify(result)!==JSON.stringify(plan.next))throw Error("READBACK_FAILED");
    return result;
  }
  return {getState,validate,execute,list:()=>({applications,state:getState()})};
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
