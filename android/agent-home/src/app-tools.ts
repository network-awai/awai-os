import type {App} from "./session.ts";

export type AppSupport = {pages:ReadonlySet<string>; screen:ReadonlySet<string>};
export type ProviderTool = "read_pages" | "scroll_down" | "scroll_up";
export type AppTool = ProviderTool | "open";
export const appToolLabels = {
  open:"起動", read_pages:"会話で読む", scroll_down:"下へスクロール", scroll_up:"上へスクロール"
} as const;
export const appsFor = (apps: App[]) =>
  apps.filter(a=>typeof a.appId==="string" && /^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(a.appId)
    && a.appId !== "network.awai.home" && a.paused !== "true");

// Never infer a provider from an APK name, saved page, or conversation. Android's
// signature checks run again inside AppPages before and after each actual call.
export function discover(apps:App[],port?:{supports(id:string):boolean;supportsScreen?(id:string):boolean}):AppSupport {
  const pages=new Set<string>(), screen=new Set<string>();
  if(port) for (const {appId} of appsFor(apps)) {
    try { if(port.supports(appId)===true) pages.add(appId); } catch { /* not available */ }
    try { if(port.supportsScreen?.(appId)===true) screen.add(appId); } catch { /* not available */ }
  }
  return {pages,screen};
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
    return operations.map(operation=>{
      const name=toolName(app,operation);
      const effect=operation==="open"?"open":operation==="read_pages"?"read":"write";
      return {app,operation,row:{toolId:name,appId:id,name,effect,asksUser:"true"}};
    });
  });
}

const resource = (operation:AppTool)=>"ui://awai.local/launcher/"+(operation==="open"?"app":operation)+".html";
export const launcherUri=resource("open");
const summaries = {
  open:"Android で開きます。", read_pages:"アプリを起動せずに、この会話にページを読み込みます。",
  scroll_up:"表示中の一覧を上にスクロールします。",scroll_down:"表示中の一覧を下にスクロールします。"
};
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
      inputSchema:{type:"object",properties:{},additionalProperties:false},
      _meta:{ui:{resourceUri:resource(operation)}}
    }))}};
  }
  if (req.method==="resources/read") {
    const match=tools.find(t=>resource(t.operation)===params?.uri);
    if (!match || Object.keys(params??{}).length!==1) return error(-32602);
    const text='<!DOCTYPE html><html lang="ja"><meta charset="utf-8"><p>'+summaries[match.operation]+
      "会話はアプリに渡しません。実行には Home の確認が必要です。</p></html>";
    return {...base,result:{contents:[{uri:resource(match.operation),mimeType:"text/html;profile=mcp-app",text}]}};
  }
  if(req.method!=="tools/call") return error(-32601);
  const match=tools.find(t=>t.row.name===params?.name);
  if(!match || !params || Object.keys(params).some(k=>k!=="name" && k!=="arguments") ||
    ("arguments" in params && (!record(params.arguments) || Object.keys(params.arguments as object).length)))
    return error(-32602);
  const {app,operation}=match;
  return {...base,result:{
    content:[{type:"text",text:appToolLabels[operation]+"の確認が必要です"}],
    structuredContent:{sessionId:s.sessionId,appId:app.appId,label:app.label,operation}
  }};
}
