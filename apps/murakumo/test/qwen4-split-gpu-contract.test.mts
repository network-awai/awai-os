import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("engine.cpp exposes configurable n_gpu_layers via loadWithGpuLayers and preserves CPU-default load()", () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, "apps/murakumo/native/engine.cpp"), "utf8");
  assert.match(src, /Java_network_awai_murakumo_Engine_loadWithGpuLayers\([^)]*jint\s+nGpuLayers\)/);
  assert.match(src, /params\.n_gpu_layers\s*=\s*nGpuLayers\s*>\s*0\s*\?\s*static_cast<int32_t>\(nGpuLayers\)\s*:\s*0/);
  assert.match(src, /Java_network_awai_murakumo_Engine_load\([\s\S]*?doLoad\(env,\s*file,\s*0\)/);
  assert.doesNotMatch(src, /params\.n_gpu_layers\s*=\s*0\s*;/);
});

test("Engine.java declares both load(path) and loadWithGpuLayers(path, nGpuLayers)", () => {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, "apps/murakumo/src-tauri/gen/android/app/src/main/java/network/awai/murakumo/Engine.java"),
    "utf8",
  );
  assert.match(src, /static native boolean load\(String path\);/);
  assert.match(src, /static native boolean loadWithGpuLayers\(String path,\s*int nGpuLayers\);/);
});

test("Models.kt enforces fail-closed multi-part split GGUF admission and dispatches gpuLayers offload", () => {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, "apps/murakumo/src-tauri/gen/android/app/src/main/java/network/awai/murakumo/Models.kt"),
    "utf8",
  );
  assert.match(src, /private fun partSpecs\(entry:\s*JSONObject\)/);
  assert.match(src, /SAFE_PART_NAME/);
  assert.match(src, /!name\.contains\("\.\."\)/);
  assert.match(src, /private fun admitEntry\(c:\s*Context,\s*entry:\s*JSONObject/);
  assert.match(src, /fun importPart\(c:Context,uri:Uri,id:String,partIndex:Int\)/);
  assert.match(src, /Engine\.loadWithGpuLayers\(loadTarget\.absolutePath,\s*gpuLayers\)/);
});
