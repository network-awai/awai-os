import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRenderer, parseVulkan, parseWebgpu, platformState, WEBGPU_TAG } from "./platform-state.mts";

const NOW = "2026-12-24T15:00:00.000Z";
/** A PC with the CPU drawing the screen, as measured on 2026-11-25 (AWAI-4090). */
const PC: Record<string, string> = {
  "getprop ro.build.fingerprint": "Awai/lineage_Generic_x86_64_awai_ab/Generic_x86_64:17/1:user/release-keys",
  "getprop ro.build.type": "user", "getprop ro.debuggable": "0", "getprop ro.crypto.state": "encrypted", "getprop ro.crypto.type": "file",
  "settings get global adb_enabled": "0", "settings get global adb_wifi_enabled": "null",
  "dumpsys SurfaceFlinger": "Build configuration:\nGLES: Mesa, llvmpipe (LLVM 16.0.0, 256 bits), OpenGL ES 3.2 Mesa 26.2.3\nRE: SkiaGL",
  "pm list features": "feature:android.hardware.wifi\nfeature:android.software.vulkan.deqp.level=132580097",
  "logcat -d -v epoch -e WEBGPU_PROBE_RESULT": "--------- beginning of main",
  "ls /data/misc/adb": "ls: /data/misc/adb: Permission denied",
};
const shell = (answers: Record<string, string>, calls: string[] = []) => (...args: string[]) => {
  calls.push(args.join(" "));
  return answers[args.join(" ")] ?? "";
};

test("platform-state: a real reading and an unreadable one never look alike", () => {
  const calls: string[] = [];
  const s = platformState(shell(PC, calls), NOW);
  assert.equal(s.ok, true);
  assert.equal(s.gpu.drawsOn, "cpu");
  assert.deepEqual(s.encryption, { state: "encrypted", type: "file", encrypted: true });
  assert.deepEqual(s.adb.settings.adb_enabled, { value: "0" });
  assert.deepEqual(s.adb.settings.adb_wifi_enabled, { value: "unknown", reason: "setting is not set" });
  assert.deepEqual(s.adb.enrolledKeyFiles, { value: "unknown", reason: "permission denied" });
  assert.deepEqual(s.vulkan, { declared: false, features: ["android.software.vulkan.deqp.level=132580097"] });
  assert.equal(s.webgpu.result, "unknown");
  assert.deepEqual(s.properties["ro.boot.insecure_adb"], { value: "unknown", reason: "property is not set" });
  // Read only: every command is one of these readers, and logcat never clears.
  for (const c of calls) assert.match(c, /^(getprop [\w.]+|settings get global \w+|dumpsys SurfaceFlinger|pm list features|logcat -d -v epoch -e \w+|ls \/data\/misc\/adb)$/);
});

test("platform-state: a device that does not answer is not ok, and nothing is guessed", () => {
  const s = platformState(() => { throw new Error("device offline"); }, NOW);
  assert.equal(s.ok, false);
  assert.equal(s.encryption.encrypted, "unknown");
  assert.equal(s.gpu.drawsOn, "unknown");
  assert.equal(s.vulkan.declared, "unknown");
  assert.match(JSON.stringify(s.build), /device offline/);
});

test("platform-state: renderer, Vulkan and WebGPU parsers", () => {
  assert.equal(parseRenderer("GLES: AMD, AMD Radeon 680M (radeonsi, rembrandt, LLVM 21.0.0), OpenGL ES 3.2 Mesa 26.2.3").drawsOn, "gpu");
  assert.equal(parseRenderer("GLES: Google, SwiftShader 4.1").drawsOn, "cpu");
  assert.equal(parseVulkan("feature:android.hardware.vulkan.level=1\nfeature:android.hardware.vulkan.version=4206592").declared, true);
  const line = (body: string, t = "1798123258.600") => ` ${t}  1234  1250 I Tauri/Console: ${WEBGPU_TAG} ${body}`;
  const older = line('{"status":"unavailable","reason":"requestAdapter returned null"}', "1798120000.000");
  assert.equal(parseWebgpu(older).result, "unavailable");
  const ok = parseWebgpu(`${older}\n${line('{"status":"ok","adapter":{"vendor":"amd"},"features":[]}')} -- From line 16`);
  assert.deepEqual(ok, { result: "ok", loggedAt: "2026-12-24T14:40:58.000Z", adapter: '{"vendor":"amd"}' });
  assert.equal(parseWebgpu(line('{"status":"ok","adap')).result, "unknown");
});
