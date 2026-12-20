// Offline evidence for the three-source conversation recording. This does not
// replace session-apk's publisher / manifest / ABI checks or an Android run.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {createReadStream,readFileSync} from "node:fs";
import {isAbsolute,join} from "node:path";
import {expectedHomeScript} from "../build.mts";
import {inspectDex} from "./session-apk.mts";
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

async function sha(file:string){
  const hash=createHash("sha256");
  for await(const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function inspectRecordingPair(tools:string,home:string,model:string){
  if(![tools,home,model].every(isAbsolute)) throw Error("absolute paths required");
  const paths={home,model};
  const hashes={home:await sha(home),model:await sha(model)};
  const checks=[];
  for(const role of ["home","model"] as const){
    const apk=paths[role];
    const run=(cmd:string,...args:string[])=>execFileSync(cmd,args,{
      timeout:120000,maxBuffer:8*1024*1024,stdio:["ignore","pipe","pipe"]
    });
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

if(import.meta.main){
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
