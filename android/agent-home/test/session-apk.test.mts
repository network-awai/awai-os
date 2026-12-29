import {test} from "node:test";
import assert from "node:assert/strict";
import {componentIssues,sequenceManifestIssues} from "../design/session-apk.mts";
import {readFileSync} from "node:fs";
import {publishers} from "../design/session-publishers.mts";

const local="network.awai.permission.LOCAL_INFERENCE";
const cls=(name:string)=>"  Class descriptor  : 'L"+name.replaceAll(".","/")+";'\n  Access flags      : 0x0011 (PUBLIC FINAL)\n  Superclass        : 'Landroid/app/Activity;'\n";
const text=(name:string,value:string)=>'A: http://schemas.android.com/apk/res/android:'+name+'(0x01010003)="'+value+'"';
const readyClass=(name:string)=>cls(name).replace("android/app/Activity","android/content/ContentProvider");
const agentProvider=readyClass("network.itonami.app.ManimaniReadinessProvider");
const agent=`N: android=http://schemas.android.com/apk/res/android (line=1)
  E: manifest (line=1)
    A: package="network.itonami.app"
      E: uses-permission (line=3)
        ${text("name",local)}
      E: queries (line=4)
          E: package (line=5)
            ${text("name",publishers.home[1])}
          E: package (line=6)
            ${text("name",publishers.model[1])}
      E: application (line=7)
          E: activity (line=8)
            ${text("name",".ManimaniTurnActivity")}
            A: android:exported(0x01010010)=true
          E: activity (line=10)
            ${text("name",".MainActivity")}
            A: android:exported(0x01010010)=true
          E: provider
            A: android:name=".ManimaniReadinessProvider"
            A: android:authorities="network.itonami.app.manimani.readiness"
            A: android:exported=true`;
const code=cls("network.itonami.app.ManimaniTurnActivity")+agentProvider;

test("the component belongs to the agent, is callable, offline, and has a real class definition",()=>{
  const check=(content:string,dex=code)=>componentIssues("agent",content,dex);
  assert.deepEqual(check(agent),[]);
  assert.deepEqual(check(agent,code.replace("0x0011","0x0401")),["activity-class"]);
  assert.deepEqual(check(agent,code.replace("android/app/Activity","java/lang/Object")),["activity-class"]);
  assert.deepEqual(check(agent,code+code.replace(agentProvider,"")),["duplicate-activity"]);
  assert.deepEqual(check(agent.replace(".ManimaniTurnActivity","network.itonami.app.ManimaniTurnActivity")),[]);
  assert.deepEqual(check(agent.replace("network.itonami.app","network.itonami.syachi")),["package"]);
  assert.deepEqual(check(agent.replace("E: activity ","E: activity-alias ")),["activity"]);
  assert.deepEqual(check(agent.replace("=true","=false")),["activity-unavailable"]);
  assert.deepEqual(check(agent.replace("E: application (line=7)","E: application (line=7)\n        A: android:permission=\"hidden\"")),["activity-permission","readiness-provider:network.itonami.app.manimani.readiness"]);
  assert.deepEqual(check(agent.replace("E: application (line=7)","E: application (line=7)\n        A: android:debuggable=true")),["debuggable"]);
  assert.deepEqual(check(agent.replace(local,"other")),["inference-grant-request"]);
  assert.deepEqual(check(agent.replace("E: queries","E: unrelated")).length,2);
  assert.ok(check(agent.replace("uses-permission","uses-permission-sdk-23").replace(local,"android.permission.INTERNET")).includes("internet"));
  assert.deepEqual(check(agent,code.replace("Class descriptor","type reference")),["dex:network.itonami.app.ManimaniTurnActivity"]);
});

test("the Murakumo entry requires an exact signature permission declaration and activity grant",()=>{
  const model=`E: manifest (line=1)
  A: package="network.awai.murakumo"
    E: permission
      ${text("name",local)}
      A: android:protectionLevel=0x00000002
    E: application
      E: activity
        ${text("name",".InferenceRequestActivity")}
        A: android:exported=true
        ${text("permission",local)}
      E: provider
        A: android:name=".InferenceStatusProvider"
        A: android:authorities="network.awai.murakumo.engine"
        A: android:exported=true
        ${text("permission",local)}`;
  const check=(s:string)=>componentIssues("model",s,cls("network.awai.murakumo.InferenceRequestActivity")+readyClass("network.awai.murakumo.InferenceStatusProvider"));
  assert.deepEqual(check(model),[]);
  for(const x of ["1","0x12","@0x7f00001"])
    assert.deepEqual(check(model.replace("0x00000002",x)),["signature-protection"]);
  assert.deepEqual(check(model.replace('android:permission(', 'android:unrelated(')),["activity-permission"]);
});

test("the launcher's MAIN, HOME and DEFAULT must be on the same activity filter",()=>{
  const doc=`E: manifest
  A: package="network.awai.home"
    E: queries
      E: package
        ${text("name",publishers.store[1])}
      E: package
        ${text("name",publishers.agent[1])}
      E: package
        ${text("name",publishers.model[1])}
    E: application
      E: activity
        ${text("name",".HomeActivity")}
        A: android:exported=true
        E: intent-filter
          E: action
            ${text("name","android.intent.action.MAIN")}
          E: category
            ${text("name","android.intent.category.HOME")}
          E: category
            ${text("name","android.intent.category.DEFAULT")}`;
  const dex=["HomeActivity","SessionBridge","ManimaniRoute","AppPages"].map(k=>cls(publishers.home[1]+"."+k)).join("");
  assert.deepEqual(componentIssues("home",doc,dex),[]);
  assert.deepEqual(componentIssues("home",doc.replace("          E: category","        E: intent-filter\n          E: category"),dex),["home-filter"]);
  assert.deepEqual(componentIssues("home",doc,dex.replace("SessionBridge","Other")),["dex:network.awai.home.SessionBridge"]);
});

import {mkdtempSync,readdirSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {mkdirSync} from "node:fs";
import {inspectLock,modelEngineIssues} from "../design/session-apk.mts";

test("a declared ABI with only a wrapper cannot provide local inference",()=>{
  const dir=mkdtempSync(join(tmpdir(),"session-native-"));
  try {
    const apk=join(dir,"model.apk");
    assert.deepEqual(modelEngineIssues(apk),["model-engine-unverified"]);
    for(const abi of ["x86_64","arm64-v8a"]){
      const folder="lib/"+abi;
      mkdirSync(join(dir,folder),{recursive:true});
      const wrapper=folder+"/libmurakumo_app_lib.so";
      writeFileSync(join(dir,wrapper),"wrapper");
      execFileSync("python3",["-m","zipfile","-c",abi+".apk",wrapper],{cwd:dir});
      assert.deepEqual(modelEngineIssues(join(dir,abi+".apk")),["model-engine-mismatch"]);
    }
    // Pins of a released APK are chosen by its SHA-256 alone, so no other APK can pass with them.
    const released=new URL("../../../apps/murakumo/released-pins/",import.meta.url);
    for(const name of readdirSync(released).filter(n=>n.endsWith(".json"))) assert.match(name,/^[a-f0-9]{64}\.json$/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test("a launcher-only lock is scoped, never proof of inference. Old or incomplete Itonami cannot opt out",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"session-lock-"));
  try {
    const file=join(dir,"lock.json");
    const check=(app:object,optional=true)=>{
      writeFileSync(file,JSON.stringify({schema:"awai.desktop.standard-apps.v1",home:{id:"home"},apps:[app]}));
      return inspectLock(file,"/unused","x86_64",optional);
    };
    const store={id:"itonami-store",package:publishers.store[1]};
    assert.deepEqual(await check(store),{scope:"launcher-only",compatible:null,checks:[]});
    await assert.rejects(()=>check(store,false),/invalid pin/);
    for(const entry of [{id:"itonami"},{package:publishers.agent[1]},{package:"network.itonami.syachi"}])
      await assert.rejects(()=>check(entry),/invalid pin/);
  } finally {rmSync(dir,{recursive:true});}
});

import {packageAssessment} from "../design/experience-packages.mts";
import {roles, pilot143, upgradeIssues} from "../design/session-apk.mts";
test("package readiness is per ABI and cannot certify boot or real replies",()=>{
  const observedAt="2026-12-19T18:58:47Z";
  const checks=roles.map((role,i)=>({role,abi:"x86_64" as const,sha256:String(i).repeat(64),
    abis:["x86_64"],versionCode:pilot143.packages[role].versionCode+1,issues:[] as string[],compatible:true}));
  const report={scope:"agent-home",compatible:true,checks};
  for(const abi of ["x86_64","arm64-v8a"] as const){
    const candidate=checks.map(c=>({...c,abi,abis:[abi]}));
    const assessed=()=>packageAssessment({...report,checks:candidate},observedAt);
    assert.equal(assessed()[0].fixture,"pass");
    for(const c of candidate){
      c.versionCode--;
      assert.throws(assessed,/inconsistent/);
      c.versionCode++;
    }
  }
  const pass=packageAssessment(report,observedAt);
  assert.deepEqual(pass.map(r=>r.fixture),["pass","unknown","unknown"]);
  assert.ok(pass.every(r=>r.product==="unknown"));
  assert.throws(()=>packageAssessment({...report,checks:checks.slice(1)},observedAt));
  assert.throws(()=>packageAssessment({...report,checks:[checks[0],checks[1],{...checks[2],abi:"arm64-v8a"},checks[3]]},observedAt));
  checks[1].issues.push("activity");
  assert.throws(()=>packageAssessment(report,observedAt));
  checks[1].compatible=false;
  assert.equal(packageAssessment({...report,compatible:false},observedAt)[0].fixture,"fail");
});

test("session preflight identifies pilot APKs, repacks, downgrades and invalid versions",()=>{
  for(const role of roles){
    const {versionCode:v,sha256}=pilot143.packages[role];
    assert.deepEqual(upgradeIssues(role,v,sha256),["pilot-apk:1796450143"]);
    for(const code of [v-1,v]) assert.deepEqual(upgradeIssues(role,code,"a".repeat(64)),["requires-version-above:"+v]);
    for(const code of [0,NaN,1.5,2_100_000_001]) assert.deepEqual(upgradeIssues(role,code,sha256),["invalid-version-code"]);
    assert.deepEqual(upgradeIssues(role,v+1,"b".repeat(64)),[]);
  }
});

test("signed Store route requires both MCP providers on concrete classes and a launchable Store",()=>{
  const pages="network.awai.platform.StorePagesProvider";
  const screen="network.awai.platform.ScreenProvider";
  const pkg=publishers.store[1];
  const provider=(name:string,suffix:string)=>`
      E: provider
        ${text("name",name)}
        ${text("authorities",pkg+suffix)}
        A: android:exported=true`;
  const doc=`E: manifest
    A: package="${pkg}"
    E: uses-permission
      ${text("name","android.permission.INTERNET")}
    E: queries
      E: package
        ${text("name",publishers.home[1])}
    E: application
      E: activity
        ${text("name",".StoreActivity")}
        A: android:exported=true
        E: intent-filter
          E: action
            ${text("name","android.intent.action.MAIN")}
          E: category
            ${text("name","android.intent.category.LAUNCHER")}${provider(pages,".mcp")}${provider(screen,".mcp.screen")}`;
  const impl=(name:string)=>cls(name).replace("android/app/Activity","android/content/ContentProvider");
  const dex=cls(pkg+".StoreActivity")+impl(pages)+impl(screen);
  const check=(xml:string,code=dex)=>componentIssues("store",xml,code);
  assert.deepEqual(check(doc),[]);
  const meta=(key:string,value="1")=>`
        E: meta-data
          ${text("name","network.awai.screen."+key)}
          A: android:value(0x01010024)=${value}`;
  const flags=meta("sequence")+meta("edge");
  assert.deepEqual(sequenceManifestIssues(doc+flags),[]);
  for(const value of ['"1"',"true","0","2","@0x00000001"])
    assert.deepEqual(sequenceManifestIssues(doc+meta("sequence",value)+meta("edge")),["screen-capability:sequence"]);
  assert.deepEqual(sequenceManifestIssues(doc+flags+meta("edge")),["screen-capability:edge"]);
  assert.deepEqual(sequenceManifestIssues(doc.replace(provider(pages,".mcp"),provider(pages,".mcp")+flags)),
    ["screen-capability:sequence","screen-capability:edge"]);
  assert.deepEqual(sequenceManifestIssues(doc.replace("E: application","E: queries")+flags),["screen-provider"]);
  assert.deepEqual(sequenceManifestIssues(doc+flags+provider(screen,".mcp.screen")),["screen-provider"]);
  assert.deepEqual(check(doc.replace("LAUNCHER","DEFAULT")),["store-launcher"]);
  assert.deepEqual(check(doc.replace("network.awai.home","other")),["visibility:network.awai.home"]);
  for(const [name,suffix] of [[pages,".mcp"],[screen,".mcp.screen"]]){
    const original=provider(name,suffix);
    for(const alternative of ["",original.replace(name,"other.Provider"),original.replace("=true","=false"),
      original+"\n        A: android:enabled=false",original+"\n        "+text("permission","private"),
      original+provider("other.Provider",suffix+";other")])
      assert.deepEqual(check(doc.replace(original,alternative)),["provider:"+pkg+suffix]);
    for(const replacement of ["",cls(name),impl(name)+impl(name),impl(name).replace("0x0011","0x0401")])
      assert.deepEqual(check(doc,dex.replace(impl(name),replacement)),["provider-class:"+name]);
  }
});

import {protocolIssues} from "../design/session-apk.mts";
const relay="network/itonami/app/ManimaniTurnActivity";
const declaration=(name:string)=>"  Class descriptor  : 'L"+name+";'";
const literal=(key:string)=>'000f60: 1a08 5100                              |0100: const-string v8, "'+key+'" // string@0051';
const old=["awai.manimani.turn.v1","awai.inference.request.v1","awai.inference.result.v1",
  "awai.manimani.reply.v1","engine","outputTokens","requestId"];
const added=["awai.inference.failure.v1","modelId","awai.manimani.failure.v1","reason"];
test("the old relay drops four fields even when a bundled helper exercises them",async()=>{
  const legacy=[declaration("network/itonami/app/ManimaniReadinessProvider"),literal("manimani-readiness-v1"),literal("state"),declaration(relay),...old.map(literal)];
  const helper=[declaration(relay+"Tests"),...added.map(literal)];
  const expected=added.map(key=>"protocol:"+relay+":"+key);
  assert.deepEqual(await protocolIssues("agent",[...legacy,...helper]),expected);
  assert.deepEqual(await protocolIssues("agent",[...helper,...legacy]),expected);
  assert.deepEqual(await protocolIssues("agent",[...legacy,...added.map(k=>literal(k).replace("string v","string/jumbo v"))]),[]);
  assert.deepEqual(await protocolIssues("agent",[...legacy,...added.map(literal),declaration(relay)]),
    ["duplicate-protocol:"+relay]);
});

test("AWAI-4683: apps/itonami source manifest is offline and registers ManimaniReadinessProvider",()=>{
  const manifest=readFileSync(new URL("../../../apps/itonami/src-tauri/gen/android/app/src/main/AndroidManifest.xml",import.meta.url),"utf8");
  assert.doesNotMatch(manifest,/android\.permission\.INTERNET/);
  assert.match(manifest,/android:name="\.ManimaniTurnActivity"/);
  const provider=manifest.match(/<provider\b[\s\S]*?\.ManimaniReadinessProvider[\s\S]*?\/>/);
  assert.ok(provider,"expected ManimaniReadinessProvider registration");
  assert.match(provider[0],/android:authorities="network\.itonami\.app\.manimani\.readiness"/);
  assert.match(provider[0],/android:exported="true"/);
  assert.match(provider[0],/android:grantUriPermissions="false"/);
  assert.doesNotMatch(provider[0],/android:(read|write)?[Pp]ermission=/);
  const java=readFileSync(new URL("../../../apps/itonami/src-tauri/gen/android/app/src/main/java/network/itonami/app/ManimaniReadinessProvider.java",import.meta.url),"utf8");
  assert.match(java,/public final class ManimaniReadinessProvider extends ContentProvider/);
  assert.match(java,/"manimani-readiness-v1"/);
  assert.match(java,/"state"/);
});
test("Home and engine markers belong to their own protocol boundary",async()=>{
  const home=declaration("network/awai/home/SessionBridge");
  const receipt=declaration("network/awai/home/ManimaniReceipt");
  const engine=declaration("network/awai/murakumo/InferenceRequestActivity");
  const all=[...old,...added].map(literal);
  const markers=[literal("manimani-readiness-v1"),literal("state")];
  const previous=[home,...all,receipt,...all,declaration("network/awai/home/ManimaniRoute"),...markers];
  assert.ok((await protocolIssues("home",previous)).some(s=>s.endsWith("ManimaniRoute:networked")));
  assert.deepEqual(await protocolIssues("home",[...previous,literal("android.permission.INTERNET"),literal("networked")]),[]);
  assert.ok((await protocolIssues("home",[home,...all,receipt])).some(s=>s.endsWith("ManimaniReceipt:modelId")));
  assert.deepEqual(await protocolIssues("model",[engine,...all,declaration("network/awai/murakumo/InferenceStatusProvider"),...markers]),[]);
  assert.ok((await protocolIssues("model",[engine,...old.map(literal),...added,receipt,...all]))
    .some(s=>s.endsWith("InferenceRequestActivity:modelId")));
  assert.deepEqual(await protocolIssues("store",[]),[]);
});

test("the readiness provider must be the exact class and authority and have no URI grant",()=>{
  for(const tree of [agent.replace(".manimani.readiness",".other"),agent.replace(".ManimaniReadinessProvider",".Other"),
    agent+"\n            A: android:grantUriPermissions=true",agent+"\n            A: android:permission=\"private\""])
    assert.ok(componentIssues("agent",tree,code).includes("readiness-provider:network.itonami.app.manimani.readiness"));
  for(const replacement of ["",agentProvider+agentProvider,agentProvider.replace("android/content/ContentProvider","java/lang/Object")])
    assert.ok(componentIssues("agent",agent,code.replace(agentProvider,replacement)).includes("readiness-class:network.itonami.app.ManimaniReadinessProvider"));
});

import {homeIssues,reviewIssues,reviewMarkerIssues,screenAssetIssues,screenProtocolIssues} from "../design/experience-bundle.mts";

test("foreground control checks the two owners of the handshake and the Store callback",async()=>{
  const shared="network/awai/platform/";
  const parser=[declaration(shared+"StoreSequence"),...["edge_start","edge_end","batch_(down|up)_[2-5]"].map(literal)];
  const launch=[declaration("network/awai/home/SessionBridge"),literal("store-sequence-foreground"),
    declaration(shared+"SessionLaunch$1"),literal("sequenceVersion")];
  const review=[declaration(shared+"StoreScrollReview"),...["sequenceVersion","Stop","go"].map(literal)];
  const callback=[declaration(shared+"StoreScrollReview$2"),...["position","index","atEdge"].map(literal)];
  assert.deepEqual(await screenProtocolIssues("home",[...parser,...launch]),[]);
  assert.deepEqual(await screenProtocolIssues("store",[...parser,...review,...callback]),[]);
  assert.deepEqual(await screenProtocolIssues("store",[...parser,...launch,...review.slice(0,1),...review.slice(2),...callback]),
    ["protocol:"+shared+"StoreScrollReview:sequenceVersion"]);
  assert.deepEqual(await screenProtocolIssues("home",[...parser,...launch.slice(0,-1),...review]),
    ["protocol:"+shared+"SessionLaunch$1:sequenceVersion"]);
  assert.deepEqual(await screenProtocolIssues("store",[...parser,...review,...callback.slice(0,-1),declaration("Helper"),literal("atEdge")]),
    ["protocol:"+shared+"StoreScrollReview$2:atEdge"]);
});

test("screen trial requires readable UI entry points and separates native catalog files",()=>{
  const ui="index.html client.js client.css setup.css tokens.css runtime.js runtime-consent.css setup.js identity.js domain.js catalog-data.js online-data.js online.js key-list.js torihiki.js store-ux.js".split(" ");
  const files=[...ui,"assets.list","keys.txt","keys.sig","catalog.json","catalog.sig","store-root.der"].map(n=>"assets/"+n);
  const list=ui.join("\n")+"\n";
  const check=(entries=files,allow=list,override:Record<string,string>={})=>screenAssetIssues("store",entries,name=>{
    if(name in override) return Buffer.from(override[name]);
    if(name==="assets.list") return Buffer.from(allow);
    if(["client.js","client.css","store-ux.js","index.html"].includes(name))
      return readFileSync(new URL("../../client/"+name,import.meta.url));
    return Buffer.from("fixture");
  });
  assert.deepEqual(check(),[]);
  assert.deepEqual(check([]),["missing-or-duplicate:assets.list"]);
  assert.deepEqual(check([...files,"assets/keys.sig"]),["missing-or-duplicate:keys.sig"]);
  assert.deepEqual(check(files,list,{"catalog.sig":""}),["empty:catalog.sig"]);
  assert.deepEqual(check(files,list,{"store-ux.js":"old"}),["stale:store-ux.js"]);
  assert.deepEqual(check(files,list,{"index.html":"<main></main>"}),["entry:client.js"]);
  assert.deepEqual(check(files,list+"packages/example.apk\n"),["native-in-ui"]);
  assert.deepEqual(check(files,list.replace("client.js\n","client.js\r\n")),["allowlist:client.js"]);
  assert.deepEqual(check(files,list+"x".repeat(65536)),["oversized:assets.list"]);
});
test("the two Android endpoints alone cannot supply generation review evidence through a legacy relay",async()=>{
  const marker=literal("generationReview");
  const agent=declaration("network/itonami/app/ManimaniTurnActivity");
  const home=declaration("network/awai/home/ManimaniReceipt");
  const model=declaration("network/awai/murakumo/InferenceRequestActivity");
  const lines=[home,marker,agent,literal("cancelled"),model,marker];
  for(const role of ["home","model"] as const) assert.deepEqual(await reviewMarkerIssues(role,lines),[]);
  assert.deepEqual(await reviewMarkerIssues("agent",lines),["missing-generation-review:agent"]);
  assert.deepEqual(await reviewMarkerIssues("agent",[agent,marker]),[]);
  assert.deepEqual(await reviewMarkerIssues("agent",[...lines,agent,marker]),["review-owner:agent"]);
});
import {quoteSample} from "../design/turn-review.mts";

test("the third citation must survive both compiled review paths in the recording pair",async()=>{
  const review=declaration("network/awai/review/ManimaniReview");
  const templates=declaration("network/awai/review/ManimaniTemplates");
  const prefix=literal(quoteSample(3,"question").split("\n")[0]+"\\n");
  const fields=["資料A","資料B","資料C","質問"].map(literal);
  for(const role of ["home","model"] as const){
    const caller=declaration(role==="home"?"network/awai/home/SessionBridge":"network/awai/murakumo/InferenceRequestActivity");
    const call="01ff8c: 7120 f60b 1900 |007e: invoke-static {v9, v1}, Lnetwork/awai/review/ManimaniReview;."+
      role+":(Ljava/lang/String;"+(role==="home"?"Z":"")+")Ljava/lang/CharSequence; // method@0bf6";
    const valid=[caller,call,review,...fields,templates,prefix];
    assert.deepEqual(await reviewIssues(role,valid),[]);
    for(const absent of valid){
      assert.ok((await reviewIssues(role,valid.filter(l=>l!==absent))).length,absent);
    }
    for(const cls of [caller,review,templates]){
      assert.ok((await reviewIssues(role,[...valid,cls])).some(i=>i.startsWith("duplicate:")));
    }
    assert.deepEqual(await reviewIssues(role,[...valid.filter(l=>l!==fields[2]),fields[2]]),["review-field:資料C"]);
    assert.deepEqual(await reviewIssues(role,[...valid.slice(0,-1),prefix.replace("資料C","資料Z")]),["three-source-template"]);
    assert.deepEqual(await reviewIssues(role==="home"?"model":"home",valid),["review-call"]);
  }
});

test("Home recording inputs need current script and stylesheet bytes and a single entry for each",()=>{
  const js=Buffer.from("current script"),css=Buffer.from("current css");
  const html='<link rel="stylesheet" href="agent-home.css"><script type="module" src="agent-home.js"></script>';
  const read=(name:string)=>name==="agent-home.js"?js:name==="agent-home.css"?css:Buffer.from(html);
  assert.deepEqual(homeIssues(read,js,css),[]);
  assert.deepEqual(homeIssues(read,css,js),["stale:agent-home.js","stale:agent-home.css"]);
  for(const body of ["",html+html]){
    assert.deepEqual(homeIssues(n=>n==="index.html"?Buffer.from(body):read(n),js,css),["entry:css","entry:js"]);
  }
});
