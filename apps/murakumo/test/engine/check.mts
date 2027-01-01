#!/usr/bin/env node
/**
 * Test only (AWAI-5074): runs the engine of Murakumo on a virtual device and says which CPU library it took, how it answers
 * and how fast. The engine is the app's own code and libraries, inside an APK that is not unpacked, like in the app.
 *
 *   node apps/murakumo/test/engine/check.mts --libs <folder with the x86_64 libraries> --adb "<command that runs adb>" --model <path on the device>
 *       [--fast missing|broken|other] --sdk <Android SDK> --java <JDK> --key <debug keystore>
 *
 * --fast spoils the fast library: it is not there, it is no library, or it is a library that is something else.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({ options: { libs: { type: "string" }, adb: { type: "string" }, model: { type: "string" }, fast: { type: "string" }, sdk: { type: "string" }, java: { type: "string" }, key: { type: "string" } } });
for (const k of ["libs", "adb", "model", "sdk", "java", "key"] as const) if (!a[k]) throw new Error(`--${k} is needed`);
const here = import.meta.dirname, app = join(here, "../../src-tauri/gen/android/app/src/main/java/network/awai/murakumo"), tools = join(a.sdk!, "build-tools/36.1.0"), jar = join(a.sdk!, "platforms/android-37.0/android.jar"), FAST = "libggml-cpu-fast.so", PACKAGE = "network.awai.murakumo.enginecheck";
const run = (program: string, ...args: string[]): string => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 26 });
const [program, ...first] = a.adb!.split(" "), adb = (...words: string[]): string => run(program!, ...first, ...words);
const stage = mkdtempSync(join(tmpdir(), "engine-check-"));
try {
  if (adb("shell", "getprop ro.hardware").trim() !== "cutf_cvm") throw new Error("this is for a virtual device only");
  const apk = join(stage, "apk"), lib = join(apk, "lib/x86_64"), classes = join(stage, "classes"), bare = join(stage, "bare.apk"), out = join(stage, "check.apk");
  mkdirSync(lib, { recursive: true }); mkdirSync(classes);
  for (const f of readdirSync(a.libs!).filter((f) => f.endsWith(".so"))) copyFileSync(join(a.libs!, f), join(lib, f));
  if (a.fast === "missing") rmSync(join(lib, FAST)); else if (a.fast === "broken") writeFileSync(join(lib, FAST), readFileSync(join(lib, FAST)).subarray(0, 5000)); else if (a.fast === "other") copyFileSync(join(lib, "libc++_shared.so"), join(lib, FAST)); else if (a.fast) throw new Error("--fast is missing, broken or other");
  run(join(tools, "aapt2"), "link", "-o", bare, "--manifest", join(here, "AndroidManifest.xml"), "-I", jar, "--debug-mode");
  run(join(a.java!, "bin/javac"), "--release", "17", "-encoding", "UTF-8", "-cp", jar, "-d", classes, join(app, "Engine.java"), join(app, "CpuLibrary.java"), join(here, "EngineCheck.java"));
  run(join(tools, "d8"), "--min-api", "35", "--lib", jar, "--output", apk, ...readdirSync(classes, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".class")).map((f) => join(classes, f)));
  // 0: stored as they are, so that Android opens them inside the APK.
  run(join(a.java!, "bin/jar"), "--update", "--no-compress", "--file", bare, "-C", apk, ".");
  run(join(tools, "zipalign"), "-f", "-P", "16", "4", bare, join(stage, "aligned.apk"));
  run(join(tools, "apksigner"), "sign", "--ks", a.key!, "--ks-pass", "pass:android", "--key-pass", "pass:android", "--out", out, join(stage, "aligned.apk"));
  adb("install", "-r", "-t", out); adb("logcat", "-c");
  const said = adb("shell", `am instrument -w -e model '${a.model}' ${PACKAGE}/network.awai.murakumo.EngineCheck`), result = Object.fromEntries([...said.matchAll(/^INSTRUMENTATION_RESULT: (\w+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!.trim()]));
  const log = adb("logcat", "-d", "-v", "brief", "-s", "MurakumoCpu").split("\n").filter((l) => l.includes("MurakumoCpu")).map((l) => l.trim());
  console.log(JSON.stringify({ fast: a.fast ?? "as it is", avx2: adb("shell", "grep -c -w avx2 /proc/cpuinfo || true").trim() !== "0", log, ...result, ...(Object.keys(result).length ? {} : { said: said.slice(-600) }) }, null, 2));
  adb("uninstall", PACKAGE);
} finally { rmSync(stage, { recursive: true, force: true }); }
