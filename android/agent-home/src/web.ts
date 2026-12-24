import {lang,msg} from "./messages.ts";
import {agrees} from "../design/turn-policy.mts";
import routes from "../web-routes.json" with {type:"json"};

export const sites=routes;
const capability="home-read-page";
// The consent dialog shows these texts, so each request describes itself in the current language.
export const describeWeb=()=>({
  schema:"kotoba.app.client-runtime.v1",target:"browser",profile:"trusted-page-v1",entry:"index.html",
  "local-state":{adapter:"localstorage",schema:"awai.home.reader.v1",version:1},workers:[],
  operations:sites.map(({origin,prefix,service})=>({
    capability,service,operation:"read-document",consent:"each-operation",
    "data-categories":["request-ip","document-path","browser-metadata"],
    endpoint:{origin,routes:[{method:"GET","path-prefix":prefix,"query-params":[]}]},
    "response-body":"text","max-response-bytes":2097152,"timeout-ms":20000,
    disclosure:{recipient:origin,country:null,countryStatus:"pending",
      confirmCondition:msg("web.countryCondition"),
      note:msg("web.countryNote"),
      "special-care":false,frequency:"one-time",purpose:msg("web.purpose"),
      data:[msg("web.dataIp"),msg("web.dataUrl"),msg("web.dataBrowser")]}
  }))
});
export const webDescriptor=describeWeb();

export function siteFor(url:string) {
  if (typeof url!=="string" || url.length>512) return;
  let parsed:URL;
  try { parsed=new URL(url); } catch { return; }
  if (parsed.href!==url || parsed.username || parsed.password || parsed.search || parsed.hash) return;
  const site=sites.find(s=>parsed.origin===s.origin && parsed.pathname.startsWith(s.prefix));
  if (!site) return;
  const rest=url.slice((site.origin+site.prefix).length);
  if (!/^(?:[A-Za-z0-9_~-][A-Za-z0-9_~.-]*\/)*[A-Za-z0-9_~-][A-Za-z0-9_~.-]*\.(?:html?|txt)$/.test(rest)) return;
  return site;
}
export type WebLink={title:string;url:string};
export type WebPage={title:string;url:string;text:string;links:WebLink[];truncated:boolean};

export function linkTarget(parent:string,href:string) {
  const site=siteFor(parent);
  if (!site || typeof href!=="string" || !href || href.length>512 || /[\s\\?%\x00-\x1f]/.test(href)) return;
  try {
    const url=new URL(href,parent);
    url.hash="";
    if (url.href!==parent && siteFor(url.href)===site) return url.href;
  } catch { /* malformed links are not actions */ }
}

// Model output can select an explicit target only. Never concatenate returned
// text, page content or an inferred URL into a request.
export function webIntent(input:string,answer:string,links:WebLink[]=[]):string|undefined {
  if (!agrees(input,answer)) return;
  if (answer==="WEB" || answer.startsWith("WEB ")) {
    const found=input.match(/https?:\/\/[^\s、。「」]+/g);
    if (found?.length===1 && siteFor(found[0]) && (answer==="WEB" || answer==="WEB "+found[0])) return found[0];
  }
  const n=answer.match(/^LINK ([1-9]\d?)$/)?.[1];
  const mentions=[...input.normalize("NFKC").matchAll(/(?:リンク|link)\s*([0-9]+)(?![0-9])/gi)];
  if (n && mentions.length===1 && mentions[0][1]===n) {
    const url=links[Number(n)-1]?.url;
    if (url && siteFor(url)) return url;
  }
}

export type Result={ok:boolean;status:number;headers:Record<string,string>;content:string};
const clean=(text:string)=>text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ").replace(/\s+/g," ").trim();

// Sanitized detached document only. No remote markup, images, styles, frames, event
// attributes or inline scripts are inserted in the Home document.
export function readDocument(url:string,response:Result):WebPage {
  const mime=response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (!siteFor(url) || !response.ok || response.status!==200 || !["text/html","text/plain"].includes(mime) ||
      typeof response.content!=="string" || response.content.length>2097152) throw Error("Unsupported document");
  let title=url.split("/").at(-1)!;
  let text=response.content;
  const links:WebLink[]=[];
  if (mime==="text/html") {
    const parser=Document as typeof Document & {parseHTML?:(input:string,options:object)=>Document};
    if (!parser.parseHTML) throw Error("HTML sanitizer unavailable");
    const fragment=parser.parseHTML(text,{sanitizer:{
      removeElements:["img","picture","source","audio","video","iframe","object","embed","link","style","script","svg","base","meta","form","template"],
      removeAttributes:["src","srcset","ping","style","background","poster"]
    }});
    fragment.querySelectorAll("script,style,link,base,meta,iframe,object,embed,noscript,form,svg,template,[hidden]").forEach(n=>n.remove());
    title=clean(fragment.querySelector("title, h1")?.textContent??"").slice(0,120)||title;
    const root=fragment.querySelector("main, article, .tsd-typography")??fragment;
    const seen=new Set<string>();
    for (const a of root.querySelectorAll("a[href]")) {
      const href=linkTarget(url,a.getAttribute("href")??"");
      const label=clean(a.textContent??"").slice(0,100);
      if (!href || !label || seen.has(href)) continue;
      seen.add(href);
      links.push({title:label,url:href});
      if (links.length===32) break;
    }
    const blocks=Array.from(root.querySelectorAll("h1,h2,h3,h4,p,li,pre,dt,dd"))
      .filter(el=>!el.parentElement?.closest("li,pre,dd"));
    text=blocks.length?blocks.map(n=>clean(n.textContent??"")).filter(Boolean).join("\n\n"):clean(root.textContent??"");
  }
  text=text.trim();
  if (!text) throw Error("Empty document");
  return {title,url,text:text.slice(0,24000),links,truncated:text.length>24000};
}

export async function fetchDocument(url:string,signal:AbortSignal) {
  const site=siteFor(url);
  if (!site) throw Error("Undeclared document");
  // The builder verifies the pinned canonical module and ships it as runtime.js.
  const {createClientOperationBroker,createClientConsentHost}=await import("./runtime.js");
  const consentHost=createClientConsentHost({locale:lang()});
  const descriptor=describeWeb();
  try {
    const broker=createClientOperationBroker({
      runtime:descriptor,requestedCapabilities:[capability],approvedOperations:descriptor.operations,
      hostSupportedOperations:descriptor.operations.map(o=>[o.capability,o.service,o.operation]),
      app:{name:"Awai Home",provider:"Manimani"},consentHost
    });
    const response=await broker.invoke({capability,service:site.service,operation:"read-document"},
      {input:url,init:{method:"GET"}},{signal});
    return readDocument(url,response);
  } finally { consentHost.destroy(); }
}
