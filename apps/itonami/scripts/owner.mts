// One source tree for the Android application and the MCP WebView.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import {resolve} from "node:path";
import assert from "node:assert/strict";

const root=resolve(import.meta.dirname,"..");
const lock=JSON.parse(readFileSync(resolve(root,"owner-lock.json"),"utf8"));
const [mode,...args]=process.argv.slice(2);
const files=["catalog.json","core.mts","domains.lock.json","domains.mts","labels.mts","mcp.mts","pair.mts","record-host.mts","record-view.mts","records.mts","replica.mts","view.css","view.mts","workspace.mts"];
const local=(name:string)=>resolve(root,"operations/owner",name);
const digest=(data:Buffer)=>createHash("sha256").update(data).digest("hex");
assert.equal(lock.schema,"itonami.owner.v1");
assert.equal(lock.repository,"cloud-itonami/itonami");
assert.equal(lock.packageId,"network.itonami.app");
assert.match(lock.tree,/^[0-9a-f]{40}$/);
assert.deepEqual(Object.keys(lock.files).sort(),files);
assert.ok(["check","sync","verify","build","android","tauri"].includes(mode));
const cwd=resolve(process.env.ITONAMI_SOURCE||resolve(root,"../../..","../cloud-itonami/itonami"));
const git=(...a:string[])=>execFileSync("git",a,{cwd,maxBuffer:16*1024*1024});
if(mode!=="check"){
  // Read immutable git objects even when the owner checkout is on another branch.
  const blobs=files.map(name=>{
    const data=git("show",lock.tree+":ontology/applications/"+name);
    assert.equal(digest(data),lock.files[name],name);
    return {name,data};
  });
  if(mode==="sync")for(const {name,data} of blobs)writeFileSync(local(name),data);
}
for(const name of files)assert.equal(digest(readFileSync(local(name))),lock.files[name],"owner drift: "+name);
if(["verify","build","android","tauri"].includes(mode)){
  git("diff","--quiet",lock.tree,"--");
  assert.equal(git("ls-files","--others","--exclude-standard","-z").length,0,"Use a clean ITONAMI_SOURCE checkout");
  assert.equal(JSON.parse(readFileSync(resolve(cwd,"src-tauri/tauri.conf.json"),"utf8")).identifier,lock.packageId);
  if(mode!=="verify"){
    const cmd=mode==="build"?["run","build"]:["exec","tauri",...(mode==="android"?["android","build","--apk","--target","x86_64"]:[])];
    execFileSync("pnpm",[...cmd,...args],{cwd,stdio:"inherit"});
  }
}
console.log(lock.repository,lock.tree,mode);
