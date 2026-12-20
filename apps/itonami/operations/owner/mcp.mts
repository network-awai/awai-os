// Node entrypoint for the Itonami MCP Apps host. Only the application directory
// crosses the sandbox boundary. Each host controls its own storage and consent.
import { readFileSync } from "node:fs";
import { applicationCore, ownerId, type Application, type AppState, type SetPin } from "./core.mts";
import { mountLibrary } from "./view.mts";
import { language } from "./labels.mts";

export const catalog:Application[]=JSON.parse(readFileSync(new URL("catalog.json",import.meta.url),"utf8")).applications;
export const app={appId:ownerId,title:"Itonami"};
const empty={type:"object",properties:{},additionalProperties:false};
export const operations=[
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
async function startView(mount:typeof mountLibrary,labels:ReturnType<typeof language>){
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
    mount(target,{list:()=>invoke("itonami_list_applications",{}),setPin:x=>invoke("itonami_set_pin",x)},labels);
  }catch{target.textContent=labels.error}
}
export const screens=[{id:"app",title:"Itonami",displayModes:["inline","fullscreen"],connectDomains:[],
  html:()=>{
    const css=readFileSync(new URL("view.css",import.meta.url),"utf8");
    const labels=JSON.stringify([language(false),language(true)]).replaceAll("<","\\u003c");
    const code="("+startView.toString()+")("+mountLibrary.toString()+","+labels+"[navigator.language.startsWith('ja')?0:1])";
    return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; script-src &#39;unsafe-inline&#39;">'+
      '<style>:root{color-scheme:light dark}'+css+'</style><main></main><script>'+code+'</script>';
  }
}];

export function createLibraryOperations(read:()=>AppState|null,save:(s:AppState)=>void){
  const core=applicationCore(catalog,read);
  return (name:string,args:any={})=>{
    if(name==="set_pin"){
      const plan=core.validate(args);
      return {text:"OK",structured:core.execute(args,plan.receipt,save)};
    }
    if(!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).length)throw Error("INVALID_ARGUMENTS");
    if(name==="list_applications")return {text:catalog.length+" apps and plugins",structured:core.list()};
    if(name==="get_state")return {text:"Itonami",structured:core.getState()};
    throw Error("UNKNOWN_FUNCTION");
  };
}
