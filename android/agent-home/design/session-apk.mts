// Read-only inspection of the compiled route. A successful inspection says nothing
// about the user's account, the loaded model, the foreground window or a completed turn.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { publishers } from "./session-publishers.mts";

import {pilot143} from "./session-versions.mts";
export {pilot143};

export const roles = ["home","agent","model","store"] as const;
type Role = typeof roles[number];
type Abi = "x86_64" | "arm64-v8a";
const targets = {home:"HomeActivity",agent:"ManimaniTurnActivity",model:"InferenceRequestActivity",store:"StoreActivity"};
const permission = "network.awai.permission.LOCAL_INFERENCE";
const android = "http://schemas.android.com/apk/res/android:";
type Element = {tag:string; attrs:Map<string,string>; children:Element[]; quoted?:Set<string>};

// aapt2 dump xmltree emits the compiled value first. Ignore Raw annotations and
// namespace aliases. Keep attribute ownership, including intent-filter boundaries.
function manifest(tree:string) {
  const root:Element={tag:"root",attrs:new Map(),children:[]};
  const stack=[{node:root,indent:-1}];
  for(const line of tree.split(/\r?\n/)){
    const row=/^( *)([EA]): (.*)$/.exec(line);
    if(!row) continue;
    const indent=row[1].length;
    while(stack.at(-1)!.indent>=indent) stack.pop();
    const parent=stack.at(-1)!.node;
    if(row[2]==="E"){
      const node:Element={tag:row[3].split(" ")[0],attrs:new Map(),children:[]};
      parent.children.push(node);
      stack.push({node,indent});
    } else {
      const attr=/^([^=(]+)(?:\(0x[\da-f]+\))?=(.*)$/i.exec(row[3]);
      if(!attr) throw Error("unrecognized compiled attribute");
      const key=attr[1].replace(android,"android:");
      if(parent.attrs.has(key)) throw Error("duplicate compiled attribute");
      const value=attr[2].split(" (Raw: ")[0];
      const quoted=value.startsWith('"') && value.endsWith('"');
      if(quoted) (parent.quoted??=new Set()).add(key);
      parent.attrs.set(key,quoted ? value.slice(1,-1) : value);
    }
  }
  if(root.children.length!==1 || root.children[0].tag!=="manifest") throw Error("invalid manifest");
  return root.children[0];
}
const attr=(node:Element,key:string)=>node.attrs.get("android:"+key);
const children=(node:Element,tag:string)=>node.children.filter(c=>c.tag===tag);
const named=(node:Element,tag:string,name:string)=>children(node,tag).some(c=>attr(c,"name")===name);
const enabled=(node:Element)=>[undefined,"true"].includes(attr(node,"enabled"));
const sha=(file:string)=>createHash("sha256").update(readFileSync(file)).digest("hex");

// The foreground trial needs both getInt(...,0) capabilities on the actual
// screen provider. Legacy single-move builds need neither.
export function sequenceManifestIssues(tree:string){
  const doc=manifest(tree),apps=children(doc,"application");
  const pkg=publishers.store[1],authority=pkg+".mcp.screen";
  const owners=apps.flatMap(app=>children(app,"provider"))
    .filter(p=>attr(p,"authorities")?.split(";").includes(authority));
  const owner=owners[0];
  if(doc.attrs.get("package")!==pkg || apps.length!==1 || !enabled(apps[0]) ||
      owners.length!==1 || attr(owner,"name")!=="network.awai.platform.ScreenProvider" ||
      attr(owner,"authorities")!==authority || !enabled(owner) || attr(owner,"exported")!=="true")
    return ["screen-provider"];
  return ["sequence","edge"].flatMap(key=>{
    const entries=children(owner,"meta-data").filter(m=>attr(m,"name")==="network.awai.screen."+key);
    const m=entries[0];
    return entries.length===1 && !m.quoted?.has("android:value") && !m.attrs.has("android:resource") &&
      /^(?:1|0x0*1)$/.test(attr(m,"value")??"") ? [] : ["screen-capability:"+key];
  });
}

export function componentIssues(role:Role,tree:string,dex:string) {
  const doc=manifest(tree);
  const [,pkg]=publishers[role];
  const issues:string[]=[];
  if(doc.attrs.get("package")!==pkg) issues.push("package");
  const apps=children(doc,"application");
  if(apps.length!==1) return [...issues,"application"];
  const app=apps[0];
  if(!enabled(app)) issues.push("application-disabled");
  if(![undefined,"false"].includes(attr(app,"debuggable"))) issues.push("debuggable");
  const fqcn=pkg+"."+targets[role];
  const matches=children(app,"activity").filter(c=>[fqcn,"."+targets[role],targets[role]].includes(attr(c,"name")??""));
  const activity=matches[0];
  if(matches.length!==1) issues.push("activity");
  else {
    if(!enabled(activity) || attr(activity,"exported")!=="true") issues.push("activity-unavailable");
    const required=attr(activity,"permission")??attr(app,"permission");
    if(required!==(role==="model"?permission:undefined)) issues.push("activity-permission");
    if(role==="home" && !children(activity,"intent-filter").some(f=>
      named(f,"action","android.intent.action.MAIN") && named(f,"category","android.intent.category.HOME") &&
      named(f,"category","android.intent.category.DEFAULT"))) issues.push("home-filter");
  }
  if(role==="store" && (!activity || !children(activity,"intent-filter").some(f=>
    named(f,"action","android.intent.action.MAIN") && named(f,"category","android.intent.category.LAUNCHER"))))
    issues.push("store-launcher");
  const duplicates=new Set<string>();
  const declarations=new Map<string,{flags:number;parent:string}>();
  const descriptor=/^  Class descriptor +: 'L([^'\n]+);'\r?\n  Access flags +: (0x[\da-f]+) [^\n]*\n  Superclass +: 'L([^'\n]+);'/gmi;
  for(const match of dex.matchAll(descriptor)){
    const name=match[1].replaceAll("/",".");
    if(declarations.has(name)) duplicates.add(name);
    declarations.set(name,{flags:Number(match[2]),parent:match[3].replaceAll("/",".")});
  }
  if(duplicates.has(fqcn)) issues.push("duplicate-activity");
  for(const name of role==="home"?[fqcn,pkg+".SessionBridge",pkg+".ManimaniRoute",pkg+".AppPages"]:[fqcn])
    if(!declarations.has(name)) issues.push("dex:"+name);
  const entry=declarations.get(fqcn);
  if(entry){
    const seen=new Set([fqcn]);
    let base=entry.parent;
    while(!seen.has(base) && declarations.has(base)){
      seen.add(base);
      base=declarations.get(base)!.parent;
    }
    // Android must be able to instantiate this public, concrete Activity.
    if((entry.flags & 0x401)!==1 || base!=="android.app.Activity") issues.push("activity-class");
  }
  if(role==="agent" || role==="model"){
    const authority=pkg+(role==="agent"?".manimani.readiness":".engine");
    const suffix=role==="agent"?".ManimaniReadinessProvider":".InferenceStatusProvider";
    const name=pkg+suffix;
    const providers=children(app,"provider").filter(c=>attr(c,"authorities")?.split(";").includes(authority));
    const p=providers[0];
    const expected=role==="model"?permission:undefined;
    if(providers.length!==1 || attr(p,"authorities")!==authority ||
        ![suffix,name].includes(attr(p,"name")??"") || !enabled(p) || attr(p,"exported")!=="true" ||
        ![undefined,"false"].includes(attr(p,"grantUriPermissions")) ||
        (attr(p,"permission")??attr(app,"permission"))!==expected ||
        ["readPermission","writePermission"].some(k=>attr(p,k)!==undefined && attr(p,k)!==expected) ||
        children(p,"grant-uri-permission").length || children(p,"path-permission").length)
      issues.push("readiness-provider:"+authority);
    const impl=declarations.get(name);
    if(!impl || (impl.flags & 0x401)!==1 || impl.parent!=="android.content.ContentProvider" || duplicates.has(name))
      issues.push("readiness-class:"+name);
  }
  if(role==="store"){
    for(const [suffix,name] of [[".mcp","network.awai.platform.StorePagesProvider"],
                               [".mcp.screen","network.awai.platform.ScreenProvider"]]){
      const authority=pkg+suffix;
      // Match only providers declared on the application. A queries/provider
      // entry only asks Android to make another app visible.
      const owners=children(app,"provider").filter(p=>attr(p,"authorities")?.split(";").includes(authority));
      const owner=owners[0];
      if(owners.length!==1 || attr(owner,"name")!==name || !enabled(owner) ||
          attr(owner,"exported")!=="true" || ["readPermission","writePermission","permission"].some(k=>attr(owner,k)))
        issues.push("provider:"+authority);
      const impl=declarations.get(name);
      if(!impl || (impl.flags & 0x401)!==1 || impl.parent!=="android.content.ContentProvider" || duplicates.has(name))
        issues.push("provider-class:"+name);
    }
  }
  const uses=doc.children.filter(c=>/^uses-permission(?:-sdk-?\d+)?$/.test(c.tag));
  if((role==="agent" || role==="model") && uses.some(c=>attr(c,"name")==="android.permission.INTERNET")) issues.push("internet");
  if(role==="agent" && !uses.some(c=>c.tag==="uses-permission" && attr(c,"name")===permission &&
      !attr(c,"maxSdkVersion"))) issues.push("inference-grant-request");
  if(role==="model"){
    const defs=children(doc,"permission").filter(c=>attr(c,"name")===permission);
    if(defs.length!==1 || Number(attr(defs[0],"protectionLevel"))!==2) issues.push("signature-protection");
  }
  for(const peer of role==="agent"?[publishers.home[1],publishers.model[1]]:
    role==="home"?[publishers.agent[1],publishers.model[1],publishers.store[1]]:
    role==="store"?[publishers.home[1]]:[])
    if(!children(doc,"queries").some(q=>named(q,"package",peer))) issues.push("visibility:"+peer);
  return issues;
}

// Applies to both ABIs. Updating a session build must advance all four roles
// past this pilot, without assuming that a version number proves the IPC route.
export function upgradeIssues(role:Role,versionCode:number,digest:string) {
  const prior=pilot143.packages[role];
  if (!Number.isSafeInteger(versionCode) || versionCode<1 || versionCode>2_100_000_000)
    return ["invalid-version-code"];
  if(digest===prior.sha256) return ["pilot-apk:"+pilot143.incremental];
  return versionCode<=prior.versionCode ? ["requires-version-above:"+prior.versionCode] : [];
}

// Require the wire literals in the actual handoff classes. A test helper, another
// Activity or a string table entry cannot establish this. Presence is necessary
// for these builds, never evidence of a successful generation or a valid caller.
const resultFields=["requestId","modelId","outputTokens","engine"];
const inference=["awai.inference.request.v1","awai.inference.result.v1","awai.inference.failure.v1",...resultFields];
const receipt=["awai.manimani.reply.v1","awai.manimani.failure.v1","reason",...resultFields];
const request="awai.manimani.turn.v1";
const readiness=["manimani-readiness-v1","state"];
const turnProtocol:Record<Role,Record<string,string[]>>={
  home:{ManimaniRoute:[...readiness,"android.permission.INTERNET","networked"],SessionBridge:[request,"requestId"],ManimaniReceipt:receipt},
  agent:{ManimaniTurnActivity:[request,...inference,...receipt],ManimaniReadinessProvider:readiness},
  model:{InferenceRequestActivity:inference,InferenceStatusProvider:readiness},
  store:{},
};

export async function protocolIssues(role:Role,lines:AsyncIterable<string>|Iterable<string>) {
  return compiledLiteralIssues(Object.fromEntries(Object.entries(turnProtocol[role]).map(([name,fields])=>
    [publishers[role][1].replaceAll(".","/")+"/"+name,fields])),lines);
}

export async function compiledLiteralIssues(required:Record<string,readonly string[]>,lines:AsyncIterable<string>|Iterable<string>){
  const classes=new Map(Object.entries(required).map(([name,fields])=>[name,new Set(fields)] as const));
  const seen=new Set<string>();
  const issues:string[]=[];
  let current:Set<string>|undefined;
  for await(const line of lines) {
    if(line.startsWith("Class #") || line.startsWith("  Class descriptor")) {
      current=undefined;
      const name=/^  Class descriptor +: 'L([^']+);'$/.exec(line)?.[1];
      if(!name || !classes.has(name)) continue;
      if(seen.has(name)) issues.push("duplicate-protocol:"+name);
      seen.add(name);
      current=classes.get(name);
    } else if(current?.size && line.includes("const-string")) {
      const use=/^[\da-f]+: [\da-f ]+\|[\da-f]+: const-string(?:\/jumbo)? v\d+, "([^"]+)" \/\/ string@[\da-f]+$/i.exec(line);
      if(use) current.delete(use[1]);
    }
  }
  for(const [name,missing] of classes)
    for(const field of missing) issues.push("protocol:"+name+":"+field);
  return issues;
}

// Disassembly of a multidex APK can be hundreds of MB. Keep only the required
// field sets and reject a failed or timed-out inspection even after all matches.
export async function inspectDex(tools:string,apk:string,check:(lines:AsyncIterable<string>)=>Promise<string[]>) {
  const child=spawn(join(tools,"dexdump"),["-n","-d",apk],{
    stdio:["ignore","pipe","ignore"],timeout:120000
  });
  const closed=once(child,"close");
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  try {
    const [issues,[code]]=await Promise.all([check(lines),closed]);
    if(code!==0) throw Error("failed to inspect turn protocol");
    return issues;
  } finally {
    lines.close();
    if(child.exitCode===null && child.signalCode===null) child.kill();
  }
}

// An APK can advertise an ABI with the Tauri wrapper alone. Use the same
// text-engine pins and ELF import policy as Murakumo's release check.
export function modelEngineIssues(apk:string){
  const verifier=fileURLToPath(new URL("../../../apps/murakumo/scripts/verify-native-pins.py",import.meta.url));
  // An APK that is already released keeps the pins of the commit it was built from, found by its exact SHA-256.
  const released=existsSync(apk) ? fileURLToPath(new URL("../../../apps/murakumo/released-pins/"+sha(apk)+".json",import.meta.url)) : "";
  const result=spawnSync("python3",["-I",verifier,"--apk",apk,...(released && existsSync(released) ? ["--pins",released] : [])],{
    encoding:"utf8",timeout:120000,maxBuffer:1024*1024,stdio:["ignore","pipe","ignore"]
  });
  if(result.error || result.signal) return ["model-engine-unverified"];
  if(result.status===0 && result.stdout.trimEnd().endsWith("native pins: all pinned libraries match")) return [];
  return [result.status===1 && /^FAIL /m.test(result.stdout) ? "model-engine-mismatch" : "model-engine-unverified"];
}

export async function inspectApk(role:Role,apk:string,tools:string,abi:Abi){
  if(!roles.includes(role) || !["x86_64","arm64-v8a"].includes(abi)) throw Error("unknown role or ABI");
  if(!isAbsolute(apk) || !isAbsolute(tools) || !statSync(apk).isFile()) throw Error("absolute paths required");
  const run=(tool:string,...args:string[])=>execFileSync(join(tools,tool),args,{encoding:"utf8",
    maxBuffer:256*1024*1024,timeout:120000,stdio:["ignore","pipe","pipe"]});
  const digest=sha(apk);
  const xml=run("aapt2","dump","xmltree","--file","AndroidManifest.xml",apk);
  const badging=run("aapt2","dump","badging",apk);
  const issues=componentIssues(role,xml,run("dexdump","-n",apk));
  if(role!=="store") issues.push(...await inspectDex(tools,apk,lines=>protocolIssues(role,lines)));
  const v=/^package: name='([^']+)' versionCode='(\d+)'/m.exec(badging);
  if(!v || v[1]!==publishers[role][1] || Number(v[2])<1 || /^package: .*\bsplit='/m.test(badging)) issues.push("package-version");
  if(v) issues.push(...upgradeIssues(role,Number(v[2]),digest));
  const abis=Array.from((/^native-code:(.*)$/m.exec(badging)?.[1]??"").matchAll(/'([^']+)'/g),m=>m[1]);
  if((abis.length || role==="agent" || role==="model") && !abis.includes(abi)) issues.push("abi");
  try {
    const certs=Array.from(run("apksigner","verify","--print-certs",apk)
      .matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})\s*$/gm),m=>m[1]);
    if(certs.length!==1 || certs[0]!==publishers[role][2]) issues.push("publisher");
  } catch { issues.push("signature-unverified"); }
  if(role==="model" && !issues.includes("publisher") && !issues.includes("signature-unverified"))
    issues.push(...modelEngineIssues(apk));
  if(sha(apk)!==digest) issues.push("input-changed");
  return {role,abi,abis,sha256:digest,versionCode:Number(v?.[2]??0),issues,compatible:issues.length===0};
}

type Pin={id:string;package:string;versionCode:number;sha256:string;signerSha256:string;path:string};
export async function inspectLock(file:string,tools:string,abi:Abi,allowLauncherOnly=false){
  const lock=JSON.parse(readFileSync(file,"utf8")) as {schema:string;home:Pin;apps:Pin[]};
  if(lock.schema!=="awai.desktop.standard-apps.v1" || lock.home?.id!=="home" || !Array.isArray(lock.apps) || !lock.apps.length)
    throw Error("invalid standard-apps lock");
  if(allowLauncherOnly && !lock.apps.some(p=>p.id==="itonami" || p.package===publishers.agent[1] || p.package==="network.itonami.syachi"))
    return {scope:"launcher-only",compatible:null,checks:[]};
  const base=dirname(realpathSync(file));
  const checks=[];
  for(const role of roles){
    const [id,pkg,publisher]=publishers[role];
    const pins=[lock.home,...lock.apps].filter(p=>p.id===id || p.package===pkg);
    const pin=pins[0];
    if(pins.length!==1 || (role==="home")!==(pin===lock.home) || pin.id!==id || pin.package!==pkg ||
       pin.signerSha256!==publisher || !/^[a-f0-9]{64}$/.test(pin.sha256) || isAbsolute(pin.path)) throw Error("invalid pin: "+role);
    const apk=realpathSync(resolve(base,pin.path));
    if(relative(base,apk).split("/")[0]===".." || sha(apk)!==pin.sha256) throw Error("invalid APK input: "+role);
    const check=await inspectApk(role,apk,tools,abi);
    if(check.versionCode!==pin.versionCode || check.sha256!==pin.sha256) throw Error("lock mismatch: "+role);
    checks.push(check);
  }
  return {scope:"agent-home",compatible:checks.every(check=>check.compatible),checks};
}

if(import.meta.main){
  const [mode,tools,abi,file,role]=process.argv.slice(2);
  if(mode==="apk") console.log(JSON.stringify(await inspectApk(role as Role,file,tools,abi as Abi)));
  else if(mode==="stage" || mode==="lock"){
    const report=await inspectLock(file,tools,abi as Abi,mode==="stage");
    console.log(JSON.stringify(report));
    if(mode==="stage" && report.compatible===false){
      console.error("Incompatible Agent Home",report.checks.map(c=>[c.role,c.issues]));
      process.exitCode=1;
    }
  } else throw Error("expected apk, lock or stage");
}
