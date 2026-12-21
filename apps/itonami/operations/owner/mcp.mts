import {recordTools,domain,hostRecords} from "./record-host.mts";
import {recordEngine,type Owner} from "./records.mts";
import {mountRecords} from "./record-view.mts";
import {mountWorkspace} from "./workspace.mts";
// Node entrypoint for the Itonami MCP Apps host. Only the application directory
// crosses the sandbox boundary. Each host controls its own storage and consent.
import { readFileSync } from "node:fs";
import { applicationCore, ownerId, type Application, type AppState, type SetPin } from "./core.mts";
import { applications as catalogApplications } from "./catalog.mts";
import { mountLibrary } from "./view.mts";
import { language } from "./labels.mts";

export const catalog:Application[]=[...catalogApplications];
export const app={appId:ownerId,title:"Itonami"};
const empty={type:"object",properties:{},additionalProperties:false};
const idField={type:"string",enum:catalog.map(a=>a.id)};
const workspaceFields={note:{type:"string",maxLength:2048},kind:{type:"string"},pinned:{type:"boolean"},expectedRevision:{type:"integer",minimum:0}};
const fields=(properties:object)=>({type:"object",properties,required:Object.keys(properties),additionalProperties:false});
const appOnly={visibility:["app"]};
export const operations=[
  {...appOnly,name:"get_workspace",title:"Read one workspace",readOnly:true,input:fields({id:idField})},
  {...appOnly,name:"put_workspace",title:"Save workspace",readOnly:false,input:fields({id:idField,...workspaceFields}),
    consent:(x:any)=>"Save note, type and pin in "+catalog.find(a=>a.id===x.id)?.title},
  {...appOnly,name:"export_sync",requiresConsent:true,title:"Export all workspace notes, types and pins",readOnly:true,input:empty},
  {...appOnly,name:"merge_sync",title:"Merge workspace data",readOnly:false,input:fields({code:{type:"string",maxLength:3000000},expectedRevision:workspaceFields.expectedRevision}),
    consent:()=>"Merge imported workspace notes, types and pins. This can replace existing values."},
  {name:"list_applications",title:"Apps and connections",input:empty,screen:"app",readOnly:true},
  {name:"get_state",title:"Read pinned apps",input:empty,readOnly:true},
  {name:"set_pin",title:"Change pinned apps",screen:"app",readOnly:false,
    input:{type:"object",properties:{id:{type:"string",enum:catalog.map(a=>a.id)},pinned:{type:"boolean"},
      expectedRevision:{type:"integer",minimum:0}},required:["id","pinned","expectedRevision"],additionalProperties:false},
    consent:(i:SetPin)=>{
      const row=catalog.find(a=>a.id===i.id);
      if(!row||typeof i.pinned!=="boolean")throw Error("INVALID_PIN");
      return (i.pinned?"Pin ":"Unpin ")+row.title+" ("+row.id+") in this Itonami host";
    }}
].map(op=>({...op,destructive:false,openWorld:false}));

// Serialized with mountLibrary. No ambient bridge, remote URL, or injected HTML.
async function startView(mount:typeof mountLibrary,labels:ReturnType<typeof language>,workspace:typeof mountWorkspace,row:Application|null,owner:Owner|null,engine:typeof recordEngine,render:typeof mountRecords){
  let seq=0;
  const rpc=(method:string,params:unknown)=>new Promise<any>((resolve,reject)=>{
    const id="library-"+(++seq);
    const finish=()=>{window.removeEventListener("message",receive);clearTimeout(timer)};
    const receive=(e:MessageEvent)=>{
      const m=e.data;
      if(e.source!==window.parent||m?.jsonrpc!=="2.0"||m.id!==id||m.method)return;
      finish();
      if(m.error||!m.result||m.result.isError)reject(Error("REQUEST_FAILED"));
      else resolve(m.result);
    };
    const timer=setTimeout(()=>{finish();reject(Error("TIMEOUT"))},125000);
    window.addEventListener("message",receive);
    window.parent.postMessage({jsonrpc:"2.0",id,method,params},"*");
  });
  const target=document.querySelector("main")!;
  try{
    await rpc("ui/initialize",{appInfo:{name:"Itonami",version:"1.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"});
    window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized",params:{}},"*");
    const invoke=async(name:string,args:unknown)=>(await rpc("tools/call",{name,arguments:args})).structuredContent;
    const en=!navigator.language.startsWith("ja");
    if(row){
      target.className="itonami-library";
      if(owner){
        render(target,engine(row.id,owner),{
          read:()=>invoke(row.prefix+"_read_records",{}),
          run:async(name,input,expectedRevision)=>(await invoke(row.prefix+"_run_"+name,{input,expectedRevision})).output
        },en);
        return;
      }
      workspace(target,row.title,row.kinds!,{
        read:()=>invoke(row.prefix+"_get_state",{}),write:x=>invoke(row.prefix+"_put_state",x)
      },en);
    }else mount(target,{list:()=>invoke("itonami_list_applications",{}),setPin:x=>invoke("itonami_set_pin",x),
      workspace:{mount:workspace,en,get:id=>invoke("itonami_get_workspace",{id}),put:x=>invoke("itonami_put_workspace",x),
        exportSync:async()=>(await invoke("itonami_export_sync",{})).code,merge:x=>invoke("itonami_merge_sync",x)}
    },labels);
  }catch{target.textContent=labels.error}
}
function screen(row:Application|null){return {id:row?"workspace":"app",title:row?row.title+" · Workspace":"Itonami",displayModes:["inline","fullscreen"],connectDomains:[],
  html:()=>{
    const css=readFileSync(new URL("view.css",import.meta.url),"utf8");
    const labels=JSON.stringify([language(false),language(true)]).replaceAll("<","\\u003c");
    const factory=row&&domain(row.id);
    const source=factory?factory.toString().replace(/<\/script/gi,"<\\/script"):"null";
    const code="("+startView.toString()+")("+mountLibrary.toString()+","+labels+"[navigator.language.startsWith('ja')?0:1],"+mountWorkspace.toString()+","+JSON.stringify(row).replaceAll("<","\\u003c")+","+source+","+recordEngine.toString()+","+mountRecords.toString()+")";
    return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; script-src &#39;unsafe-inline&#39;">'+
      '<style>:root{color-scheme:light dark}'+css+'</style><main></main><script>'+code+'</script>';
  }
}}
export const screens=[screen(null)];
export function workspaceModules(call:(name:string,args:unknown)=>{text:string,structured:unknown}){
  return catalog.filter(row=>row.binding==="workspace").map(row=>{
    if(!row.prefix||!row.kinds?.length)throw Error("WORKSPACE_BINDING");
    const operations=[
      {name:"open",title:"Open shared workspace",screen:"workspace",input:empty,readOnly:true},
      {name:"get_state",title:"Read workspace",input:empty,readOnly:true,...appOnly},
      {name:"put_state",title:"Save shared note, type and pin",screen:"workspace",readOnly:false,...appOnly,
       input:fields({...workspaceFields,kind:{type:"string",enum:row.kinds}})}
    ].map(o=>({...o,destructive:false,openWorld:false}));
    const mod={app:{appId:row.id,title:row.title},operations:[...operations,...recordTools(row.id)],screens:[screen(row)],call:(name:string,args:any={})=>{
      if(!args||typeof args!=="object"||Array.isArray(args)||"id" in args)throw Error("INVALID_ARGUMENTS");
      if(name==="open"&&!Object.keys(args).length)return {text:row.title,structured:{id:row.id}};
      if(name==="get_state"&&!Object.keys(args).length)return call("get_workspace",{id:row.id});
      if(name==="put_state")return call("put_workspace",{...args,id:row.id});
      if(domain(row.id)){
        const host=hostRecords(row.id);
        if(name==="read_records"&&!Object.keys(args).length)return {text:"Local records",structured:host.read()};
        if(name.startsWith("run_"))return host.execute(name.slice(4),args);
      }
      throw Error("UNKNOWN_OPERATION");
    }};
    return {prefix:row.prefix,mod};
  });
}

export function createLibraryOperations(read:()=>AppState|null,save:(s:AppState)=>void){
  const core=applicationCore(catalog,read);
  return (name:string,args:any={})=>{
    if(name==="get_workspace"&&args&&Object.keys(args).join(",")==="id")return {text:"Workspace",structured:core.getWorkspace(args.id)};
    if(name==="put_workspace"||name==="merge_sync"){
      const op=name==="put_workspace"?"workspace":"sync";
      const plan=core.validate(args,op);
      const {revision}=core.execute(args,plan.receipt,save,op);
      return {text:"OK",structured:{revision}};
    }
    if(name==="set_pin"){
      const plan=core.validate(args);
      return {text:"OK",structured:core.execute(args,plan.receipt,save)};
    }
    if(!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).length)throw Error("INVALID_ARGUMENTS");
    if(name==="export_sync")return {text:"Workspace transfer",structured:{code:core.exportSync()}};
    if(name==="list_applications")return {text:catalog.length+" apps and plugins",structured:core.list()};
    if(name==="get_state")return {text:"Itonami",structured:core.getState()};
    throw Error("UNKNOWN_FUNCTION");
  };
}
