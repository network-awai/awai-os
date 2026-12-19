// Read-only inspection of the compiled route. A successful inspection says nothing
// about the user's account, the loaded model, the foreground window or a completed turn.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { publishers } from "./session-publishers.mts";

export const roles = ["home","agent","model","store"] as const;
type Role = typeof roles[number];
type Abi = "x86_64" | "arm64-v8a";
const targets = {home:"HomeActivity",agent:"ManimaniTurnActivity",model:"InferenceRequestActivity",store:"StoreActivity"};
const permission = "network.awai.permission.LOCAL_INFERENCE";
const android = "http://schemas.android.com/apk/res/android:";
type Element = {tag:string; attrs:Map<string,string>; children:Element[]};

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
      parent.attrs.set(key,value.startsWith('"') && value.endsWith('"') ? value.slice(1,-1) : value);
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

// Release baseline, not an observation of the current installed state. The
// pilot predates the session bridge, the turn activity and correlated failures.
// op-2026-12-19-5a459ead, SYSTEM/build.prop ro.build.version.incremental=1796450143.
export const pilot143 = {
  incremental: "1796450143",
  targetFilesSha256: "d3ce66d297b3294b6d2cb187adae7fb40632dbe0180c790824e28732745a3cc0",
  packages: {
    store: {versionCode:18,   sha256:"23dd1e7d99372e3526b84610d2f2eeeb1b12df249e65db9fd9c6022fd3bcdb3b"},
    home:  {versionCode:24,   sha256:"a5982fe8e065cdb086d6dff2d64b9c3bacd8556e1eb059ec7c804ecf085afd63"},
    agent: {versionCode:1004, sha256:"9ae3ae5a1ecc07197927fa685b37f9d80f0fd05f89f1882bc8d5a7923a5e9771"},
    model: {versionCode:1000, sha256:"92203413174d7a24aed93cf6471c468936e40d7759ea58e12cff7b3c610fcd36"},
  },
} as const;

// Applies to both ABIs. Updating a session build must advance all four roles
// past this pilot, without assuming that a version number proves the IPC route.
export function upgradeIssues(role:Role,versionCode:number,digest:string) {
  const prior=pilot143.packages[role];
  if (!Number.isSafeInteger(versionCode) || versionCode<1 || versionCode>2_100_000_000)
    return ["invalid-version-code"];
  if(digest===prior.sha256) return ["pilot-apk:"+pilot143.incremental];
  return versionCode<=prior.versionCode ? ["requires-version-above:"+prior.versionCode] : [];
}

export function inspectApk(role:Role,apk:string,tools:string,abi:Abi){
  if(!roles.includes(role) || !["x86_64","arm64-v8a"].includes(abi)) throw Error("unknown role or ABI");
  if(!isAbsolute(apk) || !isAbsolute(tools) || !statSync(apk).isFile()) throw Error("absolute paths required");
  const run=(tool:string,...args:string[])=>execFileSync(join(tools,tool),args,{encoding:"utf8",
    maxBuffer:256*1024*1024,timeout:120000,stdio:["ignore","pipe","pipe"]});
  const digest=sha(apk);
  const xml=run("aapt2","dump","xmltree","--file","AndroidManifest.xml",apk);
  const badging=run("aapt2","dump","badging",apk);
  const issues=componentIssues(role,xml,run("dexdump","-n",apk));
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
  if(sha(apk)!==digest) issues.push("input-changed");
  return {role,abi,abis,sha256:digest,versionCode:Number(v?.[2]??0),issues,compatible:issues.length===0};
}

type Pin={id:string;package:string;versionCode:number;sha256:string;signerSha256:string;path:string};
export function inspectLock(file:string,tools:string,abi:Abi,allowLauncherOnly=false){
  const lock=JSON.parse(readFileSync(file,"utf8")) as {schema:string;home:Pin;apps:Pin[]};
  if(lock.schema!=="awai.desktop.standard-apps.v1" || lock.home?.id!=="home" || !Array.isArray(lock.apps) || !lock.apps.length)
    throw Error("invalid standard-apps lock");
  if(allowLauncherOnly && !lock.apps.some(p=>p.id==="itonami" || p.package===publishers.agent[1] || p.package==="network.itonami.syachi"))
    return {scope:"launcher-only",compatible:null,checks:[]};
  const base=dirname(realpathSync(file));
  const checks=roles.map(role=>{
    const [id,pkg,publisher]=publishers[role];
    const pins=[lock.home,...lock.apps].filter(p=>p.id===id || p.package===pkg);
    const pin=pins[0];
    if(pins.length!==1 || (role==="home")!==(pin===lock.home) || pin.id!==id || pin.package!==pkg ||
       pin.signerSha256!==publisher || !/^[a-f0-9]{64}$/.test(pin.sha256) || isAbsolute(pin.path)) throw Error("invalid pin: "+role);
    const apk=realpathSync(resolve(base,pin.path));
    if(relative(base,apk).split("/")[0]===".." || sha(apk)!==pin.sha256) throw Error("invalid APK input: "+role);
    const check=inspectApk(role,apk,tools,abi);
    if(check.versionCode!==pin.versionCode || check.sha256!==pin.sha256) throw Error("lock mismatch: "+role);
    return check;
  });
  return {scope:"agent-home",compatible:checks.every(check=>check.compatible),checks};
}

if(import.meta.main){
  const [mode,tools,abi,file,role]=process.argv.slice(2);
  if(mode==="apk") console.log(JSON.stringify(inspectApk(role as Role,file,tools,abi as Abi)));
  else if(mode==="stage" || mode==="lock"){
    const report=inspectLock(file,tools,abi as Abi,mode==="stage");
    console.log(JSON.stringify(report));
    if(mode==="stage" && report.compatible===false){
      console.error("Incompatible Agent Home",report.checks.map(c=>[c.role,c.issues]));
      process.exitCode=1;
    }
  } else throw Error("expected apk, lock or stage");
}
