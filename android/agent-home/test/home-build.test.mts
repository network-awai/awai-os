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
