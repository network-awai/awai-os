import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { checkAssets, parts, verifyInputs } from "./factory-evaluation.mts";
import { Audit, realSys, validate, execute } from "./sign-publish.mts";
const hash=(data:string|Buffer)=>createHash("sha256").update(data).digest("hex");
function sample(){
  const d={ok:true, layout:"protected-v3",targetFilesSha256:"a9a227b9838da58da025de89489b9f63f81db00d73c45b5a6fedb784830c98da",
    stockDiskSha256:"2f086830e2b75c9da266e06a27c1234df01b3cfa75e29786bb4ff97230e7e620",archive:"a",archiveSha256:hash("archive"),outputSha256:hash("disk")};
  const i={ok:true,dryRun:false,out:"a.iso",outSha256:hash("iso"),outBytes:17};
  const log=["INPUT iso "+i.outSha256+" a.iso","QMP rc 0","OK 11 of 11",
    "CHECKS "+JSON.stringify({qmp:true,usedUnchanged:true,compare:true,unchangedIso:true,screenshots:true})].join("\n");
  return [{evidence:d},{params:{repoRev:"a".repeat(40),stockIsoSha256:"b71b98ba6b92145524cb1a72206b9888a59861ad6fb05d127faf618ca0136891",
    imageSha256:d.outputSha256,archiveSha256:d.archiveSha256,imageZst:"a",out:"a.iso"},evidence:i},
    {params:{installerRev:"a".repeat(40),iso:"a.iso",compare:"yes",overlay:"no"},evidence:{state:"done",installerLog:log,evidenceSha256:hash(log)}}] as const;
}
test("factory evaluation: only the exact protected image and unmodified tested ISO",()=>{
  assert.equal(verifyInputs(...sample()).isoSha256,hash("iso"));
  for(const change of [(d:any)=>d[0].evidence.layout="legacy",(d:any)=>d[0].evidence.targetFilesSha256=hash("145"),
    (d:any)=>d[1].params.imageSha256=hash("another"),(d:any)=>d[2].params.overlay="yes",(d:any)=>d[2].params.compare="no",
    (d:any)=>d[1].evidence.outSha256=hash("repacked"),(d:any)=>d[2].evidence.state="failed"]){
    const x=sample();change(x);assert.throws(()=>verifyInputs(...x));
  }
});
for(const [what,from,to] of [["readback","OK 11 of 11","OK 8 of 8"],["used drive",'"usedUnchanged":true','"usedUnchanged":false'],
  ["ISO mutated",'"unchangedIso":true','"unchangedIso":false'],["input","INPUT iso","OVERLAY"],["partial VM run","QMP rc 0","QMP rc 1"]]){
  test("refuse "+what,()=>{
    const x=sample(), v=x[2].evidence as any;
    v.installerLog=v.installerLog.replace(from,to);v.evidenceSha256=hash(v.installerLog);
    assert.throws(()=>verifyInputs(...x));
  });
}
test("ordered split media, exact remote set and no clobber",t=>{
  const dir=mkdtempSync(join(tmpdir(),"eval-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const input=join(dir,"source"); const b=Buffer.from("0123456789");
  writeFileSync(input,b);
  const s=parts(input,dir,4);assert.deepEqual(s.parts.map(p=>p.bytes),[4,4,2]);
  assert.deepEqual(Buffer.concat(s.parts.map(p=>readFileSync(join(dir,p.name)))),b);
  assert.equal(s.isoSha256,hash(b));assert.throws(()=>parts(input,dir,4));
  const actual=s.parts.map(p=>({name:p.name,size:p.bytes,digest:"sha256:"+p.sha256,state:"uploaded"}));
  checkAssets(actual,s.parts);
  assert.throws(()=>checkAssets(actual.slice(1),s.parts));
  assert.throws(()=>checkAssets([...actual,actual[0]],s.parts));
  actual[0].digest="sha256:"+hash("other");assert.throws(()=>checkAssets(actual,s.parts));
});
test("both Actions fail before side effects without evidence and cannot replay refusal",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"eval-")); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const ctx={sys:{...realSys,run:()=>{throw Error("unexpected process")}},audit:new Audit(dir),repo:dir};
  for(const a of ["sign-factory-evaluation","publish-factory-evaluation"]){
    const v=await validate(ctx,a,{folder:dir,asset:join(dir,"x.iso"),build:"1796450146",tag:"v17.0.1796450146-mqr7.eval.1",target:"a".repeat(40),signRun:"no"});
    assert.equal(v.decision,"fail-closed-block");
    await assert.rejects(execute(ctx,v.runId,v.receipt),/refused/);
  }
});
