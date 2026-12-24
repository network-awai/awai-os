import {labels,lang,msg} from "./messages.ts";
import type {App} from "./session.ts";

export type AppSupport = {pages:ReadonlySet<string>; screen:ReadonlySet<string>; screenLaunch?:ReadonlySet<string>; sequence?:ReadonlySet<string>; edge?:ReadonlySet<string>};
export type ProviderTool = "read_pages" | "scroll_down" | "scroll_up";
export type AppTool = ProviderTool | "open" | "scroll_sequence" | "scroll_to_edge";
export const appToolLabels = labels({
  scroll_to_edge:"tool.scrollToEdge", scroll_sequence:"tool.scrollSequence", open:"tool.open", read_pages:"tool.readPages",
  scroll_down:"tool.scrollDown", scroll_up:"tool.scrollUp"
});
export const appsFor = (apps: App[]) =>
  apps.filter(a=>typeof a.appId==="string" && /^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(a.appId)
    && a.appId !== "network.awai.home" && a.paused !== "true");

// Never infer a provider from an APK name, saved page, or conversation. Android's
// signature checks run again inside AppPages before and after each actual call.
export function discover(apps:App[],port?:{supports(id:string):boolean;supportsScreen?(id:string):boolean;supportsScreenLaunch?(id:string):boolean;supportsSequence?(id:string):boolean;supportsEdge?(id:string):boolean}):AppSupport {
  const pages=new Set<string>(), screen=new Set<string>(), screenLaunch=new Set<string>();
  const sequence=new Set<string>(), edge=new Set<string>();
  if(port) for (const {appId} of appsFor(apps)) {
    try { if(port.supports(appId)===true) pages.add(appId); } catch { /* not available */ }
    try { if(port.supportsScreen?.(appId)===true) screen.add(appId); } catch { /* not available */ }
    try { if(screen.has(appId) && port.supportsScreenLaunch?.(appId)===true) screenLaunch.add(appId); } catch { /* unconfirmed */ }
    try { if(screen.has(appId) && port.supportsSequence?.(appId)===true) sequence.add(appId); } catch { /* opt-in only */ }
    try { if(screen.has(appId) && port.supportsEdge?.(appId)===true) edge.add(appId); } catch { /* opt-in only */ }
  }
  return {pages,screen,screenLaunch,sequence,edge};
}

export const toolName=(app:App,operation:AppTool="open")=>operation+"."+app.appId;
export function toolCatalog(apps:App[],support?:AppSupport) {
  const available=appsFor(apps);
  const seen=new Set<string>(), duplicates=new Set<string>();
  for (const {appId} of available) {
    if (seen.has(appId)) duplicates.add(appId);
    seen.add(appId);
  }
  return available.flatMap(app=>{
    const id=app.appId;
    if (duplicates.has(id)) return [];
    const operations:AppTool[]=["open"];
    if (support?.pages.has(id)) operations.push("read_pages");
    if (support?.screen.has(id)) operations.push("scroll_down","scroll_up");
    if (support?.screen.has(id) && support.sequence?.has(id)) operations.push("scroll_sequence");
    if (support?.screen.has(id) && support.edge?.has(id)) operations.push("scroll_to_edge");
    return operations.map(operation=>{
      const name=toolName(app,operation);
      const effect=operation==="open"?"open":operation==="read_pages"?"read":"write";
      const screenLaunch=operation==="open" && support?.screen.has(id) && support.screenLaunch?.has(id) ? "signed" : "unknown";
      return {app,operation,row:{toolId:name,appId:id,name,effect,asksUser:"true",screenLaunch}};
    });
  });
}

const resource = (operation:AppTool)=>"ui://awai.local/launcher/"+(operation==="open"?"app":operation)+".html";
export const launcherUri=resource("open");
const summaries = labels({
  scroll_to_edge:"tool.aboutScrollToEdge", scroll_sequence:"tool.aboutScrollSequence",
  open:"tool.aboutOpen", read_pages:"tool.aboutReadPages",
  scroll_up:"tool.aboutScrollUp", scroll_down:"tool.aboutScrollDown"
});
type Request = {jsonrpc:string; id:number; method:string; params?:{name?:string;uri?:string;arguments?:unknown}};
const record=(x:unknown)=>x!==null && typeof x==="object" && !Array.isArray(x) && Object.getPrototypeOf(x)===Object.prototype;

// This local RPC layer produces proposals, never execution receipts or grants.
// The MCP UI resource contains only trusted, static text.
export function launcherRpc(s:{sessionId:string},apps:App[],req:Request,support?:AppSupport) {
  const base={jsonrpc:"2.0",id:req.id};
  const error=(code:number)=>({...base,error:{code,message:"Unsupported launcher request"}});
  if (req.jsonrpc!=="2.0" || !Number.isSafeInteger(req.id)) return error(-32600);
  const tools=toolCatalog(apps,support);
  const {params}=req;
  if(params!==undefined && !record(params)) return error(-32602);
  if (req.method==="tools/list") {
    if (Object.keys(params??{}).length) return error(-32602);
    return {...base,result:{tools:tools.map(({operation,row})=>({
      name:row.name,description:appToolLabels[operation]+" · "+row.appId,
      inputSchema:operation==="scroll_to_edge" ? {
        type:"object",properties:{edge:{type:"string",enum:["start","end"]}},required:["edge"],additionalProperties:false
      } : operation==="scroll_sequence" ? {
        type:"object",properties:{direction:{type:"string",enum:["up","down"]},count:{type:"integer",minimum:2,maximum:5}},
        required:["direction","count"],additionalProperties:false
      } : {type:"object",properties:{},additionalProperties:false},
      _meta:{ui:{resourceUri:resource(operation)},...(row.screenLaunch==="signed" ? {"network.awai/screenLaunch":"signed"} : {})}
    }))}};
  }
  if (req.method==="resources/read") {
    const match=tools.find(t=>resource(t.operation)===params?.uri);
    if (!match || Object.keys(params??{}).length!==1) return error(-32602);
    const text='<!DOCTYPE html><html lang="'+lang()+'"><meta charset="utf-8"><p>'+summaries[match.operation]+
      (lang()==="ja"?"":" ")+msg("tool.aboutPrivacy")+"</p></html>";
    return {...base,result:{contents:[{uri:resource(match.operation),mimeType:"text/html;profile=mcp-app",text}]}};
  }
  if(req.method!=="tools/call") return error(-32601);
  const match=tools.find(t=>t.row.name===params?.name);
  if(!match || !params || Object.keys(params).some(k=>k!=="name" && k!=="arguments")) return error(-32602);
  const {app,operation}=match;
  const args=params.arguments as Record<string,unknown>;
  if (operation==="scroll_to_edge") {
    if (!record(args) || Object.keys(args).length!==1 || !Object.hasOwn(args,"edge") ||
        (args.edge!=="start" && args.edge!=="end")) return error(-32602);
  } else if (operation==="scroll_sequence") {
    if (!record(args) || Object.keys(args).length!==2 || (args.direction!=="up" && args.direction!=="down") ||
        typeof args.count!=="number" || !Number.isInteger(args.count) || args.count<2 || args.count>5) return error(-32602);
  } else if ("arguments" in params && (!record(args) || Object.keys(args).length)) return error(-32602);
  return {...base,result:{
    content:[{type:"text",text:msg("tool.needsConfirmation",{operation:appToolLabels[operation]})}],
    structuredContent:{sessionId:s.sessionId,appId:app.appId,label:app.label,operation,...(operation==="scroll_to_edge"?{edge:args.edge}:{}),...(operation==="scroll_sequence"?{count:args.count,direction:args.direction}:{})}
  }};
}
