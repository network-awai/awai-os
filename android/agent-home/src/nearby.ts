// Pairing with a device on the same network, and the one thing it is used for today: a new device takes the list of
// apps from another one (AWAI-4342, AWAI-4343). Every step that reaches the network goes through the shared consent
// broker, one consent per step and device. NearbyBridge.java holds the sockets and the keys.
import {lang,msg,type Key} from "./messages.ts";

export interface NearbyHost {
  run(id:string,action:string,value:string):void;
  stop():void;
  links():string;
  forget(id:string):boolean;
}
export type AppRow={id:string;label:string};
export type Peer={peer:string;mark:string};
export type Link={id:string;mark:string;at:number};
type Reply=Record<string,unknown>;
type Action="advertise"|"browse"|"connect"|"send";

const capability="home-nearby", service="nearby-device";
const NATIVE:Record<Action,string>={advertise:"show",browse:"look",connect:"connect",send:"give"};
const PURPOSE:Record<Action,Key>={advertise:"nearby.purpose.advertise",browse:"nearby.purpose.browse",connect:"nearby.purpose.connect",send:"nearby.purpose.send"};
const DATA:Record<Action,Key[]>={advertise:["nearby.data.advertise","nearby.data.key"],browse:["nearby.data.browse"],connect:["nearby.data.connect","nearby.data.key"],send:["nearby.data.send"]};
export const MESSAGE_MAX=60_000;

// The consent dialog shows these texts, so each request describes itself in the current language.
export const describeNearby=()=>({
  schema:"kotoba.app.client-runtime.v1",target:"browser",profile:"trusted-page-v1",entry:"index.html",
  "local-state":{adapter:"localstorage",schema:"awai.home.nearby.v1",version:1},workers:[],
  operations:(["advertise","browse","connect","send"] as Action[]).map(action=>({
    capability,service,operation:action,consent:"each-operation",
    "data-categories":action==="send" ? ["installed-apps"] : ["one-time-key"],
    endpoint:{transport:"nearby",action,bearers:["nsd"],
      "max-request-bytes":action==="send" ? MESSAGE_MAX+1024 : 1024,"max-response-bytes":4096,"timeout-ms":120000},
    disclosure:{recipient:msg(action==="advertise"||action==="browse" ? "nearby.everyone" : "nearby.chosen"),
      country:null,countryStatus:"pending",confirmCondition:msg("nearby.countryCondition"),note:msg("nearby.countryNote"),
      "special-care":false,frequency:"one-time",purpose:msg(PURPOSE[action]),data:DATA[action].map(key=>msg(key))}
  }))
});

const waiting=new Map<string,(reply:Reply)=>void>();
let ended:((why:string)=>void)|undefined;
/** Called when the other device leaves while the digits are on the screen. */
export const onEnded=(listener:((why:string)=>void)|undefined)=>{ ended=listener; };
export function receive(id:string,text:string) {
  const reply=JSON.parse(text) as Reply;
  if (id==="ended") { ended?.(String(reply.why)); return; }
  const next=waiting.get(id);
  waiting.delete(id);
  next?.(reply);
}

export class Refused extends Error {
  readonly why:string;
  constructor(why:string){ super(why); this.why=why; }
}

function ask(host:NearbyHost,action:string,value:string,signal?:AbortSignal):Promise<Reply> {
  const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{
    waiting.set(id,reply=>typeof reply.why==="string" ? reject(new Refused(reply.why)) : resolve(reply));
    signal?.addEventListener("abort",()=>{ if (waiting.delete(id)) { host.stop(); reject(new Refused("EXPIRED")); } },{once:true});
    host.run(id,action,value);
  });
}

type Runtime=typeof import("./runtime.js");
/** One step over the network. The person refuses, leaves or waits too long: the host is not asked for anything. */
async function step(host:NearbyHost,action:Action,payload:{peer?:string;data?:string},runtime?:Runtime):Promise<Reply> {
  const {createClientOperationBroker,createClientConsentHost}=runtime ?? await import("./runtime.js");
  const consentHost=createClientConsentHost({locale:lang()});
  const descriptor=describeNearby();
  let agreed=false;
  const handle=({payload:approved,signal}:{payload:{peer?:string;data?:string};signal:AbortSignal})=>{
    agreed=true;
    // The device goes along with the message: Android sends nothing to any other one.
    return ask(host,NATIVE[action],action==="send" ? approved.peer+"\n"+approved.data : approved.peer ?? "",signal);
  };
  try {
    const broker=createClientOperationBroker({
      runtime:descriptor,requestedCapabilities:[capability],approvedOperations:descriptor.operations,
      hostSupportedOperations:[[capability,service,action]],peerAdapters:{[service]:{[action]:handle}},
      app:{name:"Awai Home",provider:"Awai"},consentHost
    });
    return await broker.invoke({capability,service,operation:action},{bearer:"nsd",...payload},{}) as Reply;
  } catch (error) {
    // The broker says "not approved" for a refusal only. Any other error before the consent is a fault of this device.
    if (!agreed) throw new Refused((error as Error)?.message==="client operation was not approved" ? "NO_CONSENT" : "NOT_READY");
    throw error instanceof Refused ? error : new Refused("EXPIRED");
  } finally { consentHost.destroy(); }
}

const digits=(reply:Reply)=>{
  if (typeof reply.digits!=="string" || !/^\d{6}$/.test(reply.digits)) throw new Refused("MALFORMED");
  return reply.digits;
};
export const show=async(host:NearbyHost,runtime?:Runtime)=>digits(await step(host,"advertise",{},runtime));
export async function look(host:NearbyHost,runtime?:Runtime):Promise<Peer[]> {
  const peers=(await step(host,"browse",{},runtime)).peers;
  if (!Array.isArray(peers)) throw new Refused("MALFORMED");
  return peers as Peer[];
}
export const connect=async(host:NearbyHost,peer:string,runtime?:Runtime)=>digits(await step(host,"connect",{peer},runtime));
/** The person compared the digits. "Different" ends the session and sends nothing. */
export const confirm=async(host:NearbyHost,same:boolean)=>{
  const reply=await ask(host,"confirm",same ? "same" : "different");
  if (typeof reply.peer!=="string" || !/^[0-9a-f]{64}$/.test(reply.peer)) throw new Refused("MALFORMED");
  return {peer:reply.peer,mark:String(reply.mark),known:reply.known===true};
};
export async function give(host:NearbyHost,peer:string,apps:AppRow[],runtime?:Runtime) {
  await step(host,"send",{peer,data:JSON.stringify({schema:"awai.app-list.v1",apps:apps.map(({id,label})=>({id,label}))})},runtime);
}
export const take=async(host:NearbyHost)=>readList(String((await ask(host,"take","")).text));

const ID=/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
/** What another device sent is only a list of names. Anything else is refused as a whole. */
export function readList(text:string):AppRow[] {
  let value:any;
  try { value=JSON.parse(text); } catch { throw new Refused("MALFORMED"); }
  if (value?.schema!=="awai.app-list.v1" || Object.keys(value).length!==2 || !Array.isArray(value.apps) || value.apps.length>500 ||
      !value.apps.every((a:any)=>a && Object.keys(a).length===2 && typeof a.id==="string" && a.id.length<=200 && ID.test(a.id) &&
        typeof a.label==="string" && a.label.length>0 && a.label.length<=100 && !/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/.test(a.label)))
    throw new Refused("MALFORMED");
  return value.apps;
}
export function links(host:NearbyHost):Link[] {
  try { return JSON.parse(host.links()); } catch { return []; }
}
