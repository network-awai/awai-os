// Explicit JVM integration test. Supply org.json:json:20240303 from a local
// cache. This runs the matcher, not Android Keystore or the WebView UI.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {create} from "../src/session.ts";
import {assessSavedProbe} from "../design/experience-lookup.mts";
import {matchesTitle,restore,snapshot} from "../src/snapshot.ts";
import {savedResults} from "../src/saved-search.ts";

const jar=process.argv[2];
assert.ok(jar,"Pass the local json-20240303.jar path");
assert.equal(createHash("sha256").update(readFileSync(jar)).digest("hex"),"3cf6cd6892e32e2b4c1c39e0f52f5248a2f5b37646fdfbb79a66b46b618414ed");
const base=fileURLToPath(new URL("../../../.agent-output/",import.meta.url));
mkdirSync(base,{recursive:true});
const dest=mkdtempSync(base+"saved-search-jvm-");
execFileSync("javac",["--release","8","-encoding","UTF-8","-cp",jar,"-d",dest,
  "../home/src/network/awai/home/SavedMatches.java","test/java/SavedMatchesCases.java"]);
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const entries=Object.fromEntries(Array.from({length:15},(_,n)=>{
  const s=create("sample");
  s.title="週報";
  s.turns.push({by:"me",text:"打ち合わせ"},{by:"assistant",text:n===0?"確認先はｶﾞｲﾄﾞＡＢＣです":"変更なし"});
  s.assets.push({kind:"file",resourceId:"m",sessionId:s.sessionId,source:"awai://apps",title:"週報.md",body:"hidden"});
  return [id(n),{savedAt:n,revision:id(n+100),content:JSON.parse(snapshot(s))}];
}));
const queries=[
  {term:"週報",page:0},{term:"週報",page:1},{term:"週報",page:2},
  {term:"ガイドabc"},{term:"hidden"},{term:"週報.md"},{term:"打ち合わせ"},
  {term:"ガイドabc",exclude:[id(0)]}
].map(q=>({entries,page:0,exclude:[] as string[],...q}));
const input=queries.map(q=>JSON.stringify(q)).join("\n")+"\n";
const output=execFileSync("java",["-Dfile.encoding=UTF-8","-cp",dest+":"+jar,"network.awai.home.SavedMatchesCases"],
  {input,encoding:"utf8"}).trim().split("\n");
assert.equal(output.length,queries.length);
const pages=output.map((raw,i)=>{
  const q=queries[i];
  assert.ok(!raw.includes("hidden"));
  const result=savedResults(raw,"batch-"+i,q.term,q.page);
  assert.ok(result);
  return result;
});
assert.deepEqual(pages.map(p=>p.count),[30,30,30,1,0,15,15,0]);
const all=pages.slice(0,3).flatMap(p=>p.hits.map(h=>h.savedId+"/"+h.kind));
assert.equal(new Set(all).size,30);
assert.equal(all[0],id(14)+"/title");
const result=pages[3];
const newest=Object.values(entries).sort((a,b)=>b.savedAt-a.savedAt);
const titleMatches=newest.filter(e=>matchesTitle(e.content.title,queries[3].term)).length;
assert.equal(titleMatches,0);
// Deliberate worst case for a title-only list. Replay a newest-first manual
// inspection order on synthetic snapshots. This is not measured user behavior.
let sequentialRestores=0;
for(const e of newest) {
  const restored=restore(JSON.stringify(e.content),"prior-"+sequentialRestores)!;
  sequentialRestores++;
  if(restored.turns.some(t=>matchesTitle(t.text,queries[3].term))) break;
}
assert.equal(sequentialRestores,15);
let opened=0;
const landing=result.land({open(key,revision){
  opened++;
  assert.equal(key,id(0));
  assert.equal(revision,id(100));
  return JSON.stringify(entries[key].content);
}},[create("active")],result.hits[0],"returned");
assert.ok(landing);
assert.equal(landing.session.turns[landing.location.ordinal-1].text.slice(landing.start,landing.end),"ｶﾞｲﾄﾞＡＢＣ");
assert.equal(opened,1);
const probe={fixture:"JVM to TS",sameTitle:newest.length,pages:pages.slice(0,3).length,uniqueHits:new Set(all).size,titleMatches,sequentialRestores,bodyOnlyMatches:result.count,opened,
  turn:landing.location.ordinal,excludedMatchCount:pages[7].count,tabBodyMatchCount:pages[4].count};
assert.equal(assessSavedProbe(probe),"pass");
console.log(JSON.stringify(probe));
