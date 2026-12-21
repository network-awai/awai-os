// AWAI-4159. Factory evaluation is a distinct, signed prerelease. Never write an OTA index.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Ctx, Spec } from "./sign-publish.mts";
import { BuildJournal, receiptDigest as buildReceipt } from "./build-ops.mts";

const repo = "network-awai/awai-os", key = "awai-release-21mbp", ns = "awai-mqr7-factory-evaluation";
const here = dirname(fileURLToPath(import.meta.url)), pub = join(here, "factory-evaluation.pub");
const fingerprint = "055497b84bc6854ca50f2d5c0cc962dd69d0517d3a81b257ff629cd7faebe5fd";
const requiredMerge = "d23683aa1034abdcb9840ee78507909f62181602";
const tf = "a9a227b9838da58da025de89489b9f63f81db00d73c45b5a6fedb784830c98da";
const layout = "2f086830e2b75c9da266e06a27c1234df01b3cfa75e29786bb4ff97230e7e620";
const baseIso = "b71b98ba6b92145524cb1a72206b9888a59861ad6fb05d127faf618ca0136891";
const sha = (v: Buffer | string) => createHash("sha256").update(v).digest("hex");
const canonical = (v: any): any => Array.isArray(v) ? v.map(canonical) :
  v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k,canonical(v[k])])) : v;
const digest = (x: string) => { assert(/^[a-f0-9]{64}$/.test(x) && !/^0+$/.test(x), "digest missing"); return x; };
const chunkSize = 1024 ** 3;
const run = (ctx: Ctx, cmd: string, args: string[], input?: string) => {
  const r = ctx.sys.run(cmd, args, { input, timeoutMs: 3600000 });
  assert.equal(r.status, 0, cmd + " " + args[0] + " failed"); return r.stdout.trim();
};
const file = (p: string) => { const stat=lstatSync(p); assert(stat.isFile()); return stat.size; };
const manifest = "factory-evaluation.json", signature = manifest+".sig";
const releaseKey = () => {
  const line=readFileSync(pub,"utf8").trim();
  assert.equal(sha(Buffer.from(line.split(" ")[1],"base64")),fingerprint);
  return line;
};

// Check the original build-ops receipts and the exact evidence, not a caller's "passed" flag.
function receipt(folder: string, name: string, action: string) {
  const f=join(folder,name+".json");
  assert(file(f)<1048576);
  const {runId,state,evidence}=JSON.parse(readFileSync(f,"utf8"));
  const row=new BuildJournal(folder).runs().get(runId);
  assert(row && row.actionName===action && row.mode==="VALIDATE_AND_EXECUTE" && row.state==="done" && state==="done",name+" run incomplete");
  const params=JSON.parse(String(row.parametersJson));
  assert.equal(row.validateReceiptDigest,buildReceipt(action,runId,params,JSON.parse(String(row.implementationSha256))));
  assert.equal(row.evidenceSha256,sha(JSON.stringify(canonical(evidence))));
  return {params,evidence,hash:String(row.evidenceSha256)};
}

export function verifyInputs(disk:any, iso:any, vm:any) {
  const d=disk.evidence, i=iso.evidence, v=vm.evidence;
  assert(d.ok && d.layout==="protected-v3" && d.targetFilesSha256===tf && d.stockDiskSha256===layout,"wrong protected image");
  assert(i.ok && !i.dryRun && iso.params.stockIsoSha256===baseIso && iso.params.imageSha256===digest(d.outputSha256)
    && iso.params.archiveSha256===digest(d.archiveSha256) && iso.params.imageZst===d.archive && i.out===iso.params.out,"image chain");
  assert(new Set([tf,layout,baseIso,d.outputSha256,d.archiveSha256,digest(i.outSha256)]).size===6,"reused input");
  assert(vm.params.iso===i.out && vm.params.installerRev===iso.params.repoRev && vm.params.overlay==="no" &&
    vm.params.compare==="yes" && v.state==="done" && v.evidenceSha256===sha(v.installerLog),"wrong VM run");
  const lines=v.installerLog.split("\n");
  assert.equal(lines[0],"INPUT iso "+i.outSha256+" "+i.out);
  assert(lines.includes("QMP rc 0") && lines.includes("OK 11 of 11"),"incomplete partition readback");
  const checks=JSON.parse(lines.at(-1).replace(/^CHECKS /,""));
  for(const k of ["qmp","usedUnchanged","compare","unchangedIso","screenshots"]) assert.equal(checks[k],true,k);
  return {signedTargetFilesSha256:tf, imageSha256:d.outputSha256, archiveSha256:d.archiveSha256, isoSha256:i.outSha256,
    bytes:i.outBytes, diskReceipt:disk.hash, isoReceipt:iso.hash, vmReceipt:vm.hash};
}

// Split while hashing. Re-open the input during execution and refuse any substitution.
export function parts(path:string, dest?:string, size=chunkSize) {
  const bytes=file(path), buf=Buffer.alloc(4*1024*1024), hash=createHash("sha256"), result=[];
  assert(bytes>0 && bytes<=64*size);
  const input=openSync(path,"r");
  try {
    for(let pos=0;pos<bytes;pos+=size){
      const n=Math.min(size,bytes-pos), name="Awai-MQR7-1796450146.iso.part"+String(result.length+1).padStart(3,"0");
      const fd=dest?openSync(join(dest,name),"wx",0o600):undefined, part=createHash("sha256");
      try{
        for(let left=n;left>0;){
          const got=readSync(input,buf,0,Math.min(left,buf.length),null);
          assert(got>0,"short ISO"); const data=buf.subarray(0,got);
          part.update(data); hash.update(data); left-=got;
          if(fd!==undefined)for(let i=0;i<got;){const w=writeSync(fd,data,i,got-i);assert(w>0);i+=w;}
        }
      }finally{if(fd!==undefined)closeSync(fd);}
      result.push({name,bytes:n,sha256:part.digest("hex")});
    }
    assert.equal(readSync(input,buf,0,1,null),0);
    return {bytes,isoSha256:hash.digest("hex"),parts:result};
  }finally{closeSync(input);}
}

export function factoryKeyStatus(ctx:Ctx) {
  const handle=releaseKey().split(" ")[1];
  const r=ctx.sys.run("/usr/bin/ssh-add",["-L"]);
  return {key, fingerprint, loaded:r.status===0 && r.stdout.split("\n").some(s=>s.split(" ")[1]===handle)};
}

function verifySignature(ctx:Ctx, folder:string, text:string) {
  assert.equal(readFileSync(join(folder,manifest),"utf8"),text);
  assert.equal(readFileSync(join(folder,"allowed_signers"),"utf8"),key+' namespaces="'+ns+'" '+releaseKey()+"\n");
  run(ctx,"/usr/bin/ssh-keygen",["-Y","verify","-n",ns,"-I",key,"-f",join(folder,"allowed_signers"),"-s",join(folder,signature)],text);
}

function fileHash(path:string){
  const fd=openSync(path,"r"), b=Buffer.alloc(4<<20), h=createHash("sha256");
  try{for(let n;(n=readSync(fd,b,0,b.length,null))>0;)h.update(b.subarray(0,n));}finally{closeSync(fd);}
  return h.digest("hex");
}

export function checkAssets(actual:any[], expected:any[]){
  assert.equal(actual.length,expected.length);
  for(const x of expected){
    const a=actual.filter(v=>v.name===x.name);
    assert.equal(a.length,1);
    assert.equal(a[0].state,"uploaded"); assert.equal(a[0].size,x.bytes); assert.equal(a[0].digest,"sha256:"+x.sha256);
  }
}

async function policy(ctx:Ctx, m:any, assets:any[]){
  const path=join(homedir(),"github/com-junkawasaki/west-manifest/docs/process-cycle/ontology/owner-gates-policy.mts");
  const {evaluateKeystoreSignedRelease}=await import(path);
  const at=ctx.sys.now();
  const decision=evaluateKeystoreSignedRelease({
    operation:"signed-release",repo,retired:false,tag:m.tag,commitSha:m.sourceRevision,
    handan:{repoOrg:"network-awai",repoFullName:repo,deployTarget:"release:"+repo,
      mergedToDefaultBranch:true,reversibleRollbackAvailable:true,deployGatePassing:true,liveProbeConfigured:true,
      introducesRouteCutoverOrDnsChange:false,destructiveDataOrServiceStop:false,financialOrRealMoneyImpact:false,
      externalContractOrThirdPartyAudit:false,physicalHardwareOrOsFlashing:false,observedAt:at},
    preReleaseVerificationPassed:true,artifactSha256s:assets.map(a=>a.sha256),provenanceSha256:assets[0].sha256,
    keyCustody:{host:"21mbp",store:"secure-enclave",keyRef:key,publicKeySha256:fingerprint,keyNeverExported:true,signedOnCustodyHost:true,keyMaterialInRecord:false},
    signingScheme:"ssh-sig",signatureVerified:true,rollbackPlan:"yank-and-restore-previous-release",
    auditRecordPlanned:true,observedAt:at,secretsLogged:false,mutatesPort8788:false
  });
  assert.equal(decision.decision,"agent-autonomous-execute",JSON.stringify(decision.reasons));
  return {policySha256:fileHash(path),decision:decision.decision};
}

const api=(ctx:Ctx,s:string)=>JSON.parse(run(ctx,"gh",["api","repos/"+repo+"/"+s]));
export function factoryAction(publish:boolean):Spec{
  return {
    requiresOwner:false,required:["folder","asset","target","build","tag",...(publish?["signRun"]:[])],
    async gather(ctx,p){
      const reasons:string[]=[],bound:Record<string,any>={};
      try{
        assert.equal(p.build,"1796450146");
        assert.match(p.tag,/^v17\.0\.1796450146-mqr7\.eval\.[1-9][0-9]{0,2}$/);
        assert.match(p.target,/^[0-9a-f]{40}$/);
        assert(isAbsolute(p.folder)&&isAbsolute(p.asset)&&file(join(p.folder,"actions.jsonl"))>0);
        const disk=receipt(p.folder,"disk","assemble-rc146-mqr7");
        const iso=receipt(p.folder,"iso","build-installer-usb");
        const vm=receipt(p.folder,"vm","installer-vm-check");
        const proof=verifyInputs(disk,iso,vm);
        // Bind this evaluation to the actual, read-back 146 assembly. A rebuild requires fresh qualification.
        assert.equal(proof.imageSha256,"fe2d94da454b740ad62920eff1c5fe9051188fd923b95f628a2a440304c03692");
        assert.equal(proof.archiveSha256,"c512de207d25b609d3071891cd77d160d25bed8c2723fbc6ea776e5561bee701");
        assert.equal(proof.isoSha256,"10d476641b05e9d3a31fd1cfa0646fd953968f8031b131db46fc473ccd9b56da");
        assert.equal(proof.bytes,3003449344);
        const boot=ctx.bootObservations?.find(o=>o.subject==="vm"&&o.targetFilesSha256===tf&&o.bootCompleted===true);
        assert(boot?.observationId,"missing VM boot for signed target-files");
        const git=(...args:string[])=>run(ctx,"git",["-C",ctx.repo,...args]);
        assert.match(iso.params.repoRev,/^[a-f0-9]{40}$/);
        git("merge-base","--is-ancestor",requiredMerge,p.target);
        const pc="android/desktop/pc-ab-device";
        git("diff","--quiet",iso.params.repoRev,p.target,"--",pc+"/installer",pc+"/awai-pc-install.py",pc+"/osdk/fleet-ops.mts",pc+"/osdk/build-ops.mts");
        assert.equal(api(ctx,"commits/main").sha,p.target,"use the verified merged revision");
        for(const f of ["sign-publish.mts","factory-evaluation.mts","factory-evaluation.pub","build-ops.mts","fleet-ops.mts"]){
          assert.equal(git("show",p.target+":"+pc+"/osdk/"+f),readFileSync(join(here,f),"utf8").trim(),"executor differs from main");
        }
        const status=api(ctx,"commits/"+p.target+"/check-runs?per_page=100");
        assert(status.total_count===status.check_runs.length&&
          status.check_runs.every((c:any)=>["success","neutral","skipped"].includes(c.conclusion)),"merged checks incomplete");
        // Some main commits have no hosted CI. Always run pinned local checks, even when hosted CI passed.
        for(const f of ["factory-evaluation.test.mts","build-ops.test.mts","fleet-ops.test.mts"]){
          assert.equal(git("show",p.target+":"+pc+"/osdk/"+f),readFileSync(join(here,f),"utf8").trim(),"test differs from main");
        }
        const tests=run(ctx,process.execPath,["--test","--test-reporter=tap","--test-name-pattern=factory evaluation|refuse |ordered split media|both Actions|build-installer-usb|VM checks of AWAI-4376",
          ...["factory-evaluation","build-ops","fleet-ops"].map(f=>join(here,f+".test.mts"))]);
        assert(Number(tests.match(/^# pass (\d+)$/m)?.[1])>=10 && /^# fail 0$/m.test(tests),"local release checks incomplete");
        assert.equal(hostname().split(".")[0],"21mbp");
        releaseKey();
        assert.equal(file(p.asset),proof.bytes);
        const scan=parts(p.asset);
        assert.equal(scan.isoSha256,proof.isoSha256);assert.equal(scan.bytes,proof.bytes);
        const m={schema:"awai.factory.evaluation.v1",kind:"mqr7-factory-evaluation",build:p.build,tag:p.tag,
          sourceRevision:p.target,requiredMerge,physicalInstallVerified:false,productionApproved:false,secureBootVerified:false,
          bootObservation:boot.observationId,signer:key,namespace:ns,...proof,parts:scan.parts};
        const text=JSON.stringify(m,null,2)+"\n";
        bound.m=m;bound.hash=sha(text);
        const refs=api(ctx,"git/matching-refs/tags/"+p.tag);
        assert(Array.isArray(refs)&&!refs.some((r:any)=>r.ref==="refs/tags/"+p.tag),"existing tag");
        if(publish){
          assert.match(p.signRun,/^sign-factory-evaluation\.[a-z0-9.-]+$/);
          const signed=ctx.audit.run(p.signRun);
          assert(signed?.state==="done"&&signed.actionName==="sign-factory-evaluation"&&signed.params.tag===p.tag&&signed.params.target===p.target);
          const dir=join(ctx.audit.dir,signed.runId);
          assert.equal((signed.result as any)?.hash,bound.hash,"signing receipt mismatch");
          verifySignature(ctx,dir,text);
          const assets=[manifest,signature,"allowed_signers"].map(name=>({name,bytes:file(join(dir,name)),sha256:fileHash(join(dir,name))}));
          for(const part of m.parts){
            assert.equal(file(join(dir,part.name)),part.bytes);assert.equal(fileHash(join(dir,part.name)),part.sha256);
          }
          bound.assets=[...assets,...m.parts];
          bound.gate=await policy(ctx,m,bound.assets);
        }else{
          assert(factoryKeyStatus(ctx).loaded,"release key handle not loaded");
        }
      }catch(e){reasons.push("factory-evaluation: "+(e as Error).message.slice(0,190));}
      return {build:p.build,reasons,bound,live:{}};
    },
    async execute(ctx,p,g,runRow){
      const {m,assets,hash}=g.bound as any;
      const dir=join(ctx.audit.dir,publish?p.signRun:runRow.runId);
      const text=JSON.stringify(m,null,2)+"\n";
      if(!publish){
        mkdirSync(dir,{mode:0o700});
        const copy=parts(p.asset,dir);
        assert.deepEqual(copy.parts,m.parts);assert.equal(copy.isoSha256,m.isoSha256);
        writeFileSync(join(dir,manifest),text,{flag:"wx"});
        writeFileSync(join(dir,"allowed_signers"),key+' namespaces="'+ns+'" '+releaseKey()+"\n",{flag:"wx"});
        run(ctx,"/usr/bin/ssh-keygen",["-Y","sign","-f",pub,"-n",ns,join(dir,manifest)]);
        verifySignature(ctx,dir,text);
        return {ok:true,summary:"Factory evaluation SSHSIG verified",result:{hash,key,fingerprint,tag:p.tag,isoSha256:m.isoSha256}};
      }
      const gh=(...args:string[])=>run(ctx,"gh",["release",...args,"--repo",repo]);
      const notes="MQR7 / 7735HS 评估版。仅通过虚拟机安装测试，未通过实体空盘或安全启动验证。禁止量产或覆盖已有数据。\n\n"+
        "VM evaluation only. No physical acceptance, no Secure Boot claim, no OTA. Verify the SSHSIG against the independently trusted fingerprint "+fingerprint+
        " (namespace "+ns+"). Verify the SHA-256 of every numbered part and concatenate in numeric order. ISO SHA-256: "+m.isoSha256+".";
      gh("create",p.tag,"--draft","--prerelease","--latest=false","--target",p.target,"--title","Awai OS 146 • MQR7 factory evaluation","--notes",notes,
        ...assets.map((a:any)=>join(dir,a.name)));
      const id=gh("view",p.tag,"--json","databaseId","--jq",".databaseId");
      assert.match(id,/^\d+$/);
      const draft=api(ctx,"releases/"+id);
      assert(draft.draft && draft.prerelease && draft.target_commitish===p.target && draft.tag_name===p.tag);
      checkAssets(draft.assets,assets);
      await policy(ctx,m,assets);
      gh("edit",p.tag,"--draft=false","--prerelease","--latest=false");
      const live=api(ctx,"releases/tags/"+p.tag);
      assert(live.id===Number(id)&&!live.draft&&live.prerelease);
      assert.equal(api(ctx,"git/ref/tags/"+p.tag).object.sha,p.target);
      checkAssets(live.assets,assets);
      const probe=join(ctx.audit.dir,runRow.runId);
      mkdirSync(probe,{mode:0o700});
      gh("download",p.tag,"--dir",probe);
      for(const a of assets)assert.equal(fileHash(join(probe,a.name)),a.sha256);
      verifySignature(ctx,probe,text);
      return {ok:true,summary:"Verified factory evaluation prerelease and downloaded bytes",result:{url:live.html_url,hash,tag:p.tag}};
    }
  };
}
