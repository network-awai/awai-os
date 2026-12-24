// AWAI-4342: two devices pair through the shared consent broker, and a refusal reaches neither Android nor the network.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {test} from "node:test";
import {confirm,connect,describeNearby,give,look,readList,receive,Refused,show,take,type NearbyHost} from "../src/nearby.ts";
import {setLocale} from "../src/messages.ts";
import {loadHome} from "./render-home.mts";

const root=fileURLToPath(new URL("../../../",import.meta.url));
const home=root+"android/home/src/network/awai/home/";
const PEER="ab".repeat(32), TOKEN="cd".repeat(16);

/** Android's side: remembers what it was asked and answers from a table. */
function android(answers:Record<string,object>={}) {
  const calls:[string,string][]=[];
  const host:NearbyHost={links:()=>"[]",forget:()=>true,stop:()=>{ calls.push(["stop",""]); },
    run:(id,action,value)=>{ calls.push([action,value]); if(answers[action]) queueMicrotask(()=>receive(id,JSON.stringify(answers[action]))); }};
  return {host,calls};
}
/** The broker's contract for a nearby operation: the handler runs only after consent. The real broker is tested in kotoba. */
const runtime=(allow:boolean,signal=new AbortController().signal)=>({
  createClientConsentHost:()=>({destroy(){}}),
  createClientOperationBroker:({peerAdapters}:any)=>({invoke:async(op:any,payload:any)=>{
    if(!allow) throw Error("client operation was not approved");
    return peerAdapters[op.service][op.operation]({payload,signal});
  }})
}) as any;
const why=(expected:string)=>(error:unknown)=>error instanceof Refused && error.why===expected;

test("the pairing protocol refuses everything but two people who agree",()=>{
  const out=mkdtempSync(path.join(tmpdir(),"awai-pair-"));
  try {
    execFileSync("javac",["--release","17","-encoding","UTF-8","-d",out,home+"PairSession.java",root+"android/agent-home/test/java/PairSessionCases.java"]);
    const lines=execFileSync("java",["-cp",out,"network.awai.home.PairSessionCases"],{encoding:"utf8"}).trim().split("\n");
    assert.equal(lines.length,27);
    assert.ok(lines.every(line=>line.startsWith("ok ")),lines.join("\n"));
  } finally { rmSync(out,{recursive:true}); }
});

test("the shared broker accepts the declaration: one consent per step, two minutes, one device",async()=>{
  const {clientRuntimeProblems}=await import(pathToFileURL(root+"otehon/shell/vendor/kotoba-client-runtime.js").href);
  // Each language: the broker refuses a text that is too long, and then no pairing is possible in that language.
  for(const language of ["en","ja"]) {
    setLocale(language);
    const descriptor=describeNearby();
    assert.deepEqual(clientRuntimeProblems(descriptor,["home-nearby"]),[],language);
    for(const operation of descriptor.operations) {
      assert.equal(operation.consent,"each-operation");
      assert.equal(operation.disclosure.frequency,"one-time");
      assert.ok(operation.endpoint["timeout-ms"]<=120000);
    }
  }
});

test("without consent Android is asked for nothing",async()=>{
  const {host,calls}=android();
  const no=runtime(false);
  for(const step of [()=>show(host,no),()=>look(host,no),()=>connect(host,TOKEN,no),()=>give(host,PEER,[],no)])
    await assert.rejects(step(),why("NO_CONSENT"));
  assert.deepEqual(calls,[]);
});

test("a fault of the broker is not shown as the person's refusal",async()=>{
  const {host,calls}=android();
  const broken={createClientConsentHost:()=>({destroy(){}}),createClientOperationBroker:()=>{ throw TypeError("invalid client runtime descriptor"); }} as any;
  await assert.rejects(look(host,broken),why("NOT_READY"));
  assert.deepEqual(calls,[]);
});

test("the list goes to the device the person agreed to, and holds names only",async()=>{
  const {host,calls}=android({connect:{digits:"123456"},confirm:{peer:PEER,mark:"ABAB",known:false},give:{}});
  assert.equal(await connect(host,TOKEN,runtime(true)),"123456");
  const {peer}=await confirm(host,true);
  await give(host,peer,[{id:"network.awai.memo",label:"メモ",icon:"data:secret"} as any],runtime(true));
  assert.deepEqual(calls[0],["connect",TOKEN]);
  assert.deepEqual(calls[1],["confirm","same"]);
  assert.equal(calls[2][1],PEER+"\n"+JSON.stringify({schema:"awai.app-list.v1",apps:[{id:"network.awai.memo",label:"メモ"}]}));
  const java=readFileSync(home+"NearbyBridge.java","utf8");
  assert.match(java,/peer == null \|\| !peer\.equals\(value\.substring\(0, end\)\)/);
});

test("time runs out: Android stops, and the page says so",async()=>{
  const {host,calls}=android();
  const clock=new AbortController();
  const waits=look(host,runtime(true,clock.signal));
  await new Promise(done=>setTimeout(done,5));
  clock.abort();
  await assert.rejects(waits,why("EXPIRED"));
  assert.deepEqual(calls.at(-1),["stop",""]);
});

test("a refusal on the other device ends the step with its reason",async()=>{
  const {host}=android({confirm:{why:"PEER_LEFT"},take:{why:"PEER_LEFT"}});
  await assert.rejects(confirm(host,true),why("PEER_LEFT"));
  await assert.rejects(take(host),why("PEER_LEFT"));
});

test("anything but a plain list of app names is refused as a whole",()=>{
  const list=(apps:unknown,extra={})=>JSON.stringify({schema:"awai.app-list.v1",apps,...extra});
  const memo={id:"network.awai.memo",label:"メモ"};
  assert.deepEqual(readList(list([memo])),[memo]);
  for(const bad of ["","null","[]",list({}),list([memo],{url:"https://example.com"}),list([{...memo,url:"x"}]),list([{...memo,id:"../x"}]),
    list([{...memo,label:""}]),list([{...memo,label:"a\u202eb"}]),list([{...memo,label:"x".repeat(101)}]),list(Array(501).fill(memo)),
    JSON.stringify({schema:"other",apps:[]})]) assert.throws(()=>readList(bad),why("MALFORMED"),bad.slice(0,60));
});

test("the panel is there only when Android offers pairing",async()=>{
  const {render}=await loadHome();
  assert.doesNotMatch(await render({locale:"ja-JP",apps:[]}),/ms-nearby/);
});
