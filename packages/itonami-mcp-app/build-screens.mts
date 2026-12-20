// Materialize the same static UI that Tauri builds. No checkout or application data is modified.
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,mkdirSync,mkdtempSync,cpSync} from "node:fs";
import {resolve,dirname,basename} from "node:path";
import assert from "node:assert/strict";
import evidence from "./protocol-evidence.json" with {type:"json"};
import registry from "./apps.json" with {type:"json"};
import {catalog} from "../../apps/itonami/operations/owner/mcp.mts";
import {bindOperations} from "../../apps/itonami/operations/owner/core.mts";

const root=resolve(import.meta.dirname,"../..");
const forest=process.env.AWAI_SOURCES;
assert.ok(forest,"Set AWAI_SOURCES to the directory holding the owner repositories");
const scratch=resolve(root,".agent-output/mcp-screens");
mkdirSync(scratch,{recursive:true});
const requested=process.argv.slice(2).filter(arg=>arg!=="--check");
const rows=evidence.apps.filter(a=>a.app!=="yotei"&&(!requested.length||requested.includes(a.app)));
assert.ok(rows.length && (!requested.length||rows.length===requested.length),"Unknown or duplicate application");
const env={...process.env};
for(const k of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","AWAI_DIST_DIR"])delete env[k];
for(const a of rows){
  try{
    const row=catalog.find(r=>r.id===a.packageId)!;
    const entry=registry.apps.find(r=>r.appId===a.packageId)!;
    assert.equal(a.repo,row.ownerRepo);
    assert.match(a.sourceRevision,/^[0-9a-f]{40}$/);
    assert.match(a.app,/^[a-z0-9-]+$/);
    const candidates=row.tauri.filter(t=>t.revision===a.sourceRevision&&t.path===a.tauriConf);
    const source=candidates.find(t=>/^(network-awai|cloud-itonami)\/[a-z0-9._-]+$/.test(t.repo)&&existsSync(resolve(forest,t.repo,".git")));
    assert.ok(source,"Missing pinned owner "+a.repo);
    const cwd=resolve(forest,source.repo);
    const git=(...args:string[])=>execFileSync("git",args,{cwd,env,maxBuffer:96*1024*1024});
    assert.equal(git("rev-parse",a.sourceRevision+"^{commit}").toString().trim(),a.sourceRevision);
    assert.equal(JSON.parse(git("show",a.sourceRevision+":"+a.tauriConf).toString()).identifier,a.packageId);
    // Host-side dependency adapters may differ. Use the same operation and screen entrypoints.
    assert.equal(entry.operations,a.operationsModule);
    for(const file of ["screen.mts",basename(entry.operations)]){
      const original=git("show",a.sourceRevision+":operations/"+file);
      const local=readFileSync(resolve(root,"apps",a.app,"operations",file));
      assert.ok(original.equals(local),a.app+" bridge drift in "+file);
    }
    if(process.argv.includes("--check"))continue;
    const build=mkdtempSync(resolve(scratch,a.app+"-"));
    execFileSync("tar",["-xf","-","-C",build],{input:git("archive","--format=tar",a.sourceRevision),env});
    const sub=existsSync(resolve(build,"ui/vite.config.ts"))?"ui":"";
    const project=resolve(build,sub);
    const assets=a.app==="hozon"?"tauri/dist":sub?"ui/dist":"dist";
    const dest=resolve(root,"apps",a.app,assets);
    assert.ok(!existsSync(dest),"Build in a fresh workspace, already present: "+dest);
    const run=(...args:string[])=>execFileSync("pnpm",args,{cwd:project,env,stdio:"inherit"});
    run("install","--frozen-lockfile","--ignore-scripts");
    const pkg=JSON.parse(readFileSync(resolve(project,"package.json"),"utf8"));
    if(pkg.scripts["build:osdk"]){
      run("--dir","osdk","install","--frozen-lockfile","--ignore-scripts");
      run("--dir","osdk","run","build-sdk");
    }
    run("exec","vite","build");
    const body=resolve(build,assets);
    assert.ok(existsSync(body),"No owner bundle");
    mkdirSync(dirname(dest),{recursive:true});
    cpSync(body,dest,{recursive:true,errorOnExist:true,force:false});
    const mod=await import(new URL(entry.operations,import.meta.url).href);
    bindOperations(catalog,a.packageId,entry.prefix,mod.operations,mod.screens.map((s:{id:string})=>s.id));
    for(const screen of mod.screens)assert.ok(screen.html().includes("<script"));
    console.log("Verified",a.app,a.sourceRevision);
  }catch(e){
    process.exitCode=1;
    console.error("Failed",a.app,(e as Error).message.slice(0,350));
  }
}
