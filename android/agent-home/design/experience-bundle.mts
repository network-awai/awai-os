// Offline evidence for the three-source conversation recording. This does not
// replace session-apk's publisher / manifest / ABI checks or an Android run.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {createReadStream,readFileSync} from "node:fs";
import {isAbsolute,join} from "node:path";
import {expectedHomeScript} from "../build.mts";
import {compiledLiteralIssues,inspectDex,sequenceManifestIssues} from "./session-apk.mts";
import {publishers} from "./session-publishers.mts";
import {quoteSample} from "./turn-review.mts";

type Role="home"|"model";
// For counting generation reviews only. A missing key rules out this
// measurement, while its presence cannot prove forwarding or user consent.
const reviewOwner={home:"ManimaniReceipt",agent:"ManimaniTurnActivity",model:"InferenceRequestActivity"};
export async function reviewMarkerIssues(role:keyof typeof reviewOwner,lines:Iterable<string>|AsyncIterable<string>){
  const owner=publishers[role][1].replaceAll(".","/")+"/"+reviewOwner[role];
  let inside=false,seen=0,found=false;
  for await(const line of lines){
    if(line.startsWith("Class #") || line.startsWith("  Class descriptor")){
      inside=/^  Class descriptor +: 'L([^']+);'$/.exec(line)?.[1]===owner;
      if(inside) seen++;
    }else if(inside && /^[\da-f]+: [\da-f ]+\|[\da-f]+: const-string(?:\/jumbo)? v\d+, "generationReview" \/\/ string@[\da-f]+$/.test(line)){
      found=true;
    }
  }
  return seen!==1?["review-owner:"+role]:found?[]:["missing-generation-review:"+role];
}
const review="network/awai/review/ManimaniReview";
const templates="network/awai/review/ManimaniTemplates";
const prefix=quoteSample(3,"question").split("\n")[0]+"\\n";

// Match instructions, not the global string pool or a helper in a different class.
export async function reviewIssues(role:Role,lines:Iterable<string>|AsyncIterable<string>) {
  const home=role==="home";
  const caller=publishers[role][1].replaceAll(".","/")+(home?"/SessionBridge":"/InferenceRequestActivity");
  const method="L"+review+";."+role+":(Ljava/lang/String;"+(home?"Z":"")+")Ljava/lang/CharSequence;";
  const missing=new Set(["資料A","資料B","資料C","質問"]);
  const seen=new Set<string>(),issues:string[]=[];
  let current="",called=false,matched=false;
  for await(const line of lines){
    if(line.startsWith("Class #") || line.startsWith("  Class descriptor")){
      current=/^  Class descriptor +: 'L([^']+);'$/.exec(line)?.[1]??"";
      if([review,templates,caller].includes(current)){
        if(seen.has(current)) issues.push("duplicate:"+current);
        seen.add(current);
      }
      continue;
    }
    if(current===caller && line.includes("invoke-static")){
      const call=/^[\da-f]+: [\da-f ]+\|[\da-f]+: invoke-static(?:\/range)? \{[^}]+\}, (\S+) \/\/ method@[\da-f]+$/.exec(line);
      if(call?.[1]===method) called=true;
    }
    if((current===review || current===templates) && line.includes("const-string")){
      const value=/^[\da-f]+: [\da-f ]+\|[\da-f]+: const-string(?:\/jumbo)? v\d+, "(.*)" \/\/ string@[\da-f]+$/.exec(line)?.[1];
      if(current===review && value) missing.delete(value);
      if(current===templates && value===prefix) matched=true;
    }
  }
  if(!called) issues.push("review-call");
  if(!matched) issues.push("three-source-template");
  return issues.concat([...missing].map(field=>"review-field:"+field));
}

type AssetReader=(file:string)=>Buffer;
export function homeIssues(asset:AssetReader,script:Uint8Array,style:Uint8Array){
  const issues:string[]=[];
  for(const [name,expected] of [["agent-home.js",script],["agent-home.css",style]] as const){
    if(!asset(name).equals(expected)) issues.push("stale:"+name);
  }
  const html=asset("index.html").toString("utf8");
  for(const tag of ['<link rel="stylesheet" href="agent-home.css">','<script type="module" src="agent-home.js"></script>']){
    if(html.split(tag).length!==2) issues.push("entry:"+ (tag.startsWith("<link")?"css":"js"));
  }
  return issues;
}

type ScreenRole="home"|"store";
export function screenProtocolIssues(role:ScreenRole,lines:Iterable<string>|AsyncIterable<string>){
  const platform="network/awai/platform/";
  const required:Record<string,string[]>={
    [platform+"StoreSequence"]:["edge_start","edge_end","batch_(down|up)_[2-5]"]
  };
  // Both APKs contain shared classes. Check the sending and receiving sides
  // separately, including the anonymous callback in this build's Store review.
  if(role==="home"){
    required["network/awai/home/SessionBridge"]=["store-sequence-foreground"];
    required[platform+"SessionLaunch$1"]=["sequenceVersion"];
  }else{
    required[platform+"StoreScrollReview"]=["sequenceVersion","Stop","go"];
    required[platform+"StoreScrollReview$2"]=["position","index","atEdge"];
  }
  return compiledLiteralIssues(required,lines);
}

const uiFiles=["index.html","client.css","client.js","store-ux.js","tokens.css","setup.css",
  "runtime-consent.css","runtime.js","domain.js","setup.js","identity.js","catalog-data.js",
  "online-data.js","online.js","key-list.js","torihiki.js"];
const nativeFiles=["store-root.der","keys.txt","keys.sig","catalog.json","catalog.sig"];

export function screenAssetIssues(role:ScreenRole,files:string[],asset:AssetReader){
  const issues:string[]=[];
  const counts=new Map<string,number>();
  for(const file of files) counts.set(file,(counts.get(file)??0)+1);
  const read=(name:string)=>{
    if(counts.get("assets/"+name)!==1){
      issues.push("missing-or-duplicate:"+name);
      return Buffer.alloc(0);
    }
    const bytes=asset(name);
    if(!bytes.length) issues.push("empty:"+name);
    return bytes;
  };
  const list=read("assets.list");
  if(!list.length) return issues;
  // HostActivity reads at most 65536 bytes and splits on LF without trimming.
  if(list.length>65536) return ["oversized:assets.list"];
  const names=list.toString("utf8").split("\n");
  const ui=[...uiFiles,...(role==="home"?["agent-home.js","agent-home.css"]:[])];
  for(const name of ui){
    if(names.filter(n=>n===name).length!==1) issues.push("allowlist:"+name);
    const bytes=read(name);
    if(name==="index.html" && bytes.toString().split('<script type="module" src="client.js"></script>').length!==2)
      issues.push("entry:client.js");
    if(["client.js","client.css","store-ux.js"].includes(name) &&
        !bytes.equals(readFileSync(new URL("../../client/"+name,import.meta.url)))) issues.push("stale:"+name);
  }
  if(role==="store"){
    for(const name of nativeFiles) read(name);
    if(names.some(n=>nativeFiles.includes(n) || n.startsWith("packages/"))) issues.push("native-in-ui");
  }
  return issues;
}

async function sha(file:string){
  const hash=createHash("sha256");
  for await(const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

const run=(cmd:string,...args:string[])=>execFileSync(cmd,args,{
  timeout:120000,maxBuffer:8*1024*1024,stdio:["ignore","pipe","pipe"]
});

// Opt-in for the full-screen Store task. A match does not verify signatures,
// catalog contents, live visibility of Stop, or any movement on a device.
export async function inspectScreenPair(tools:string,home:string,store:string){
  if(![tools,home,store].every(isAbsolute)) throw Error("absolute paths required");
  const paths={home,store},checks=[];
  const hashes={home:await sha(home),store:await sha(store)};
  for(const role of ["home","store"] as const){
    const apk=paths[role];
    const issues=await inspectDex(tools,apk,lines=>screenProtocolIssues(role,lines));
    const info=run(join(tools,"aapt2"),"dump","badging",apk).toString();
    if(/^package: name='([^']+)'/m.exec(info)?.[1]!==publishers[role][1]) issues.push("package");
    if(role==="store") issues.push(...sequenceManifestIssues(
      run(join(tools,"aapt2"),"dump","xmltree","--file","AndroidManifest.xml",apk).toString()));
    const files=run("unzip","-Z1",apk).toString().split("\n");
    const read=(name:string)=>run("unzip","-p",apk,"assets/"+name);
    const assets=screenAssetIssues(role,files,read);
    issues.push(...assets);
    if(role==="home" && !assets.length) issues.push(...homeIssues(read,await expectedHomeScript(),
      readFileSync(new URL("../agent-home.css",import.meta.url))));
    checks.push({role,sha256:hashes[role],issues});
  }
  for(const check of checks)
    if(await sha(paths[check.role])!==check.sha256) check.issues.push("input-changed");
  return {scope:"foreground-store-static-only",matches:checks.every(c=>!c.issues.length),checks};
}

export async function inspectRecordingPair(tools:string,home:string,model:string){
  if(![tools,home,model].every(isAbsolute)) throw Error("absolute paths required");
  const paths={home,model};
  const hashes={home:await sha(home),model:await sha(model)};
  const checks=[];
  for(const role of ["home","model"] as const){
    const apk=paths[role];
    const info=run(join(tools,"aapt2"),"dump","badging",apk).toString();
    const issues=await inspectDex(tools,apk,lines=>reviewIssues(role,lines));
    if(/^package: name='([^']+)'/m.exec(info)?.[1]!==publishers[role][1]) issues.push("package");
    if(role==="home"){
      const files=run("unzip","-Z1",apk).toString().split("\n");
      issues.push(...homeIssues(name=>{
        const key="assets/"+name;
        if(files.filter(f=>f===key).length!==1) throw Error("Missing or duplicate "+key);
        return run("unzip","-p",apk,key);
      },await expectedHomeScript(),readFileSync(new URL("../agent-home.css",import.meta.url))));
    }
    checks.push({role,sha256:hashes[role],issues});
  }
  for(const check of checks)
    if(await sha(paths[check.role])!==check.sha256) check.issues.push("input-changed");
  return {scope:"three-source-static-only",matches:checks.every(c=>!c.issues.length),checks};
}

if(import.meta.main && process.argv[2]==="--store"){
  if(process.argv.length!==6) throw Error("expected --store BUILD_TOOLS HOME_APK STORE_APK");
  const result=await inspectScreenPair(process.argv[3],process.argv[4],process.argv[5]);
  console.log(JSON.stringify(result));
  if(!result.matches) process.exitCode=1;
}else if(import.meta.main){
  const [tools,home,model,agent]=process.argv.slice(2);
  const result=await inspectRecordingPair(tools,home,model);
  if(agent!==undefined){
    if(!isAbsolute(agent)) throw Error("absolute paths required");
    const paths={home,model,agent};
    const markers=[];
    for(const role of ["home","model","agent"] as const){
      const apk=paths[role];
      const digest=result.checks.find(c=>c.role===role)?.sha256??await sha(apk);
      const issues=await inspectDex(tools,apk,lines=>reviewMarkerIssues(role,lines));
      if(await sha(apk)!==digest) issues.push("input-changed");
      markers.push({role,sha256:digest,issues});
    }
    console.log(JSON.stringify({pair:result,generationReviewMarkers:markers}));
    if(markers.some(m=>m.issues.length)) process.exitCode=1;
  }else console.log(JSON.stringify(result));
  if(!result.matches) process.exitCode=1;
}
