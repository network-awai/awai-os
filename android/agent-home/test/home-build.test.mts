import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

test("Home packaging and recording checks ignore a parent workspace's TypeScript options and aliases",async t=>{
  const root=mkdtempSync(join(tmpdir(),"home-build-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const app=join(root,"android","agent-home");
  const builder=join(app,"build.mts");
  mkdirSync(join(app,"src"),{recursive:true});
  copyFileSync(new URL("../build.mts",import.meta.url),builder);
  symlinkSync(fileURLToPath(new URL("../node_modules",import.meta.url)),join(app,"node_modules"),"dir");
  const entry=join(app,"src","entry.tsx");
  writeFileSync(entry,'export class Screen { title = "Home"; }');
  const {expectedHomeScript}=await import(pathToFileURL(builder).href);
  const expected=Buffer.from(await expectedHomeScript());
  const pack=()=>{
    execFileSync(process.execPath,[builder,join(root,"out")],{cwd:root});
    return readFileSync(join(root,"out","agent-home.js"));
  };
  assert.deepEqual(pack(),expected);
  writeFileSync(join(root,"tsconfig.json"),JSON.stringify({
    compilerOptions:{useDefineForClassFields:false,paths:{"home-control":["./external.ts"]}}
  }));
  writeFileSync(join(root,"external.ts"),'export const value = "outside";');
  assert.deepEqual(pack(),expected);
  assert.deepEqual(Buffer.from(await expectedHomeScript()),expected);
  const control=join(root,"node_modules","home-control");
  mkdirSync(control,{recursive:true});
  writeFileSync(join(control,"index.ts"),'export const value = "inside";');
  writeFileSync(entry,'export {value} from "home-control";');
  const changed=pack();
  assert.match(changed.toString(),/inside/);
  assert.doesNotMatch(changed.toString(),/outside/);
  assert.deepEqual(Buffer.from(await expectedHomeScript()),changed);
});

test("Home answers the Store's age question: the provider the Store asks is in the manifest, for signed callers only (AWAI-181)",()=>{
  const xml=execFileSync("python3",["-c",[
    "import importlib.util, pathlib",
    "spec=importlib.util.spec_from_file_location('build', pathlib.Path('android/build.py'))",
    "b=importlib.util.module_from_spec(spec); spec.loader.exec_module(b)",
    "print(b.manifest('network.awai.home','network.awai.home.HomeActivity',1,'home'))",
  ].join("\n")],{cwd:fileURLToPath(new URL("../../..",import.meta.url)),encoding:"utf8"});
  const gate=readFileSync(new URL("../../shared/src/network/awai/platform/AccountGate.java",import.meta.url),"utf8");
  const authority=/AUTHORITY = "([^"]+)"/.exec(gate)![1];
  const provider=xml.match(/<provider [^>]*AccountEligibilityProvider[^>]*>/)?.[0] ?? "";
  assert.ok(provider.includes(`android:authorities="${authority}"`),provider);
  assert.match(provider,/android:permission="network\.awai\.permission\.ACCOUNT_ELIGIBILITY"/);
  assert.match(xml,/<permission android:name="network\.awai\.permission\.ACCOUNT_ELIGIBILITY" android:protectionLevel="signature"\/>/);
});
