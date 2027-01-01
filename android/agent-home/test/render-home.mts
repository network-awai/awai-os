// Renders the conversation Home to static HTML for tests. SessionHome.tsx is JSX, which node --test cannot load, so
// esbuild bundles the real sources in memory. Two things differ from the shipped bundle: @osdk/react and @osdk/client
// are replaced by a small reader over the same on-device HomeEngine, because their effects do not run in a static
// render, and the module's inner components and first page are reachable from here.
import assert from "node:assert/strict";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {build,type Plugin} from "esbuild";
import fs from "node:fs";
import vm from "node:vm";

const here=path.dirname(fileURLToPath(import.meta.url));
const osdkReact=`
import {createContext,createElement,use} from "react";
const Client=createContext(null), cache=new WeakMap();
export const OsdkProvider=({client,children})=>createElement(Client.Provider,{value:client},children);
export function useOsdkObjects(type){
  const client=use(Client), name=type.apiName;
  let loads=cache.get(client);
  if(!loads) cache.set(client,loads=new Map());
  if(!loads.has(name)) loads.set(name,client.load(name));
  return {data:use(loads.get(name))};
}`;
const osdkClient=`
export const createClient=(url,rid,_token,_options,fetch)=>({load:async name=>{
  const response=await fetch(url+"/api/v2/ontologies/"+rid+"/objectSets/loadObjects",
    {method:"POST",body:JSON.stringify({objectSet:{type:"base",objectType:name},pageSize:4096})});
  if(!response.ok) throw Error("engine refused "+name);
  return (await response.json()).data;
}});`;
const inner=["book","Journal","ReviewHistory","AvailableOperations","History","AppTabStatus","PlanProgress","SourceChange"];

function sources(srcDir:string):Plugin {
  return {name:"home-under-test",setup(b){
    b.onResolve({filter:/^@osdk\/react$/},()=>({path:"react",namespace:"osdk"}));
    b.onResolve({filter:/^@osdk\/client$/},a=>a.importer.endsWith("ontology.ts")?undefined:{path:"client",namespace:"osdk"});
    b.onLoad({filter:/.*/,namespace:"osdk"},a=>({contents:a.path==="react"?osdkReact:osdkClient,resolveDir:here,loader:"js"}));
    b.onLoad({filter:/SessionHome\.tsx$/},a=>{
      let code=fs.readFileSync(a.path,"utf8");
      const swap=(from:string,to:string)=>{assert.equal(code.split(from).length,2,from);code=code.replace(from,to);};
      swap('[page, setPage] = useState("chat")','[page, setPage] = useState(globalThis.firstPage ?? "chat")');
      swap("[log, setLog] = useState(false)","[log, setLog] = useState(globalThis.firstLog ?? false)");
      return {contents:code+"\nexport {"+inner.join(",")+"};",loader:"tsx"};
    });
    b.onLoad({filter:/AgentHome\.tsx$/},a=>({contents:fs.readFileSync(a.path,"utf8")+"\nexport {COPY,Dock};",loader:"tsx"}));
    b.onLoad({filter:/ConversationSearch\.tsx$/},a=>({contents:fs.readFileSync(a.path,"utf8")+
      "\nexport {Matches,SavedMatches};",loader:"tsx"}));
    b.onLoad({filter:/SavedConversation\.tsx$/},a=>({contents:fs.readFileSync(a.path,"utf8")+
      "\nexport {SavedList};",loader:"tsx"}));
    b.onResolve({filter:/^home$/},()=>({path:"home",namespace:"scene"}));
    b.onLoad({filter:/.*/,namespace:"scene"},()=>({resolveDir:srcDir,loader:"js",contents:`
      export {createElement,Fragment} from "react";
      export {prerender} from "react-dom/static.edge";
      export {OsdkProvider} from "@osdk/react";
      export {createClient} from "@osdk/client";
      export * from "./SessionHome.tsx";
      export {COPY,Dock} from "./AgentHome.tsx";
      export * from "./ConversationSearch.tsx";
      export * from "./SavedConversation.tsx";
      export * from "./LauncherWatch.tsx";
      export * from "./InferenceStatus.tsx";
      export * from "./ContextPicker.tsx";
      export * as engine from "./engine.ts";
      export * as session from "./session.ts";
      export * as lookup from "./lookup.ts";
      export * as appTools from "./app-tools.ts";
      export * as topic from "./topic.ts";
      export * as context from "./context.ts";
      export * as manimani from "./manimani.ts";
      ${fs.existsSync(path.join(srcDir,"messages.ts"))?'export * as messages from "./messages.ts";':""}
    `}));
  }};
}

export async function loadHome(srcDir=path.join(here,"../src")) {
  const {outputFiles}=await build({entryPoints:["home"],plugins:[sources(srcDir)],bundle:true,write:false,format:"iife",external:["./runtime.js"],
    globalName:"home",platform:"browser",target:"es2022",jsx:"automatic",tsconfigRaw:{},logLevel:"warning",
    nodePaths:[path.join(here,"../node_modules")],define:{"process.env.NODE_ENV":'"production"'}});
  const window:Record<string,unknown>={};
  // Each load has its own globals, so a test cannot leave a window behind for another one.
  const context=vm.createContext({window,console,URL,Request,Response,Headers,TextEncoder,TextDecoder,ReadableStream,
    AbortController,AbortSignal,MessageChannel,queueMicrotask,setTimeout,clearTimeout,performance,crypto,structuredClone});
  vm.runInContext(outputFiles[0].text+"\nglobalThis.home=home;",context);
  const home=(context as any).home;
  async function html(element:unknown) {
    const errors:unknown[]=[];
    const {prelude}=await home.prerender(element,{onError:(e:unknown)=>{errors.push(e);}});
    const text=await new Response(prelude).text();
    assert.deepEqual(errors,[]);
    return text.replaceAll("<!-- -->","");
  }
  /** One first render of the whole Home, on the given page. */
  async function render(snapshot:Record<string,unknown>,at:{page?:string;log?:boolean;host?:unknown}={}) {
    Object.assign(context,{firstPage:at.page,firstLog:at.log,AwaiHost:at.host});
    // As entry.tsx does before it builds the engine.
    home.messages?.setLocale(snapshot.locale);
    const {engine}=home, appSupport=home.appTools.discover(engine.snapshotApps(snapshot),window.AwaiAppPages);
    const client=home.createClient(engine.HOME_OSDK_URL,engine.HOME_ONTOLOGY_RID,null,undefined,
      new engine.HomeEngine(snapshot,[],{appSupport}).fetch);
    return html(home.createElement(home.OsdkProvider,{client},home.createElement(home.SessionHome,{actions:{},snapshot})));
  }
  /** One inner component over the given sessions. */
  async function part(name:string,props:object,sessions:unknown[]=[],ports:object={},saved:unknown[]=[]) {
    const {engine}=home;
    const client=home.createClient(engine.HOME_OSDK_URL,engine.HOME_ONTOLOGY_RID,null,undefined,
      new engine.HomeEngine({},sessions,ports,saved).fetch);
    return html(home.createElement(home.OsdkProvider,{client},home.createElement(home[name],props)));
  }
  return {home,window,html,render,part};
}
