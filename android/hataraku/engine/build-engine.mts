#!/usr/bin/env node
/**
 * Builds the model engine of Hataraku for x86_64 Android: `llama-server` of the llama.cpp revision that
 * apps/murakumo/pins.json pins, with the CPU and the Vulkan backend as separate libraries. The engine takes Vulkan when the
 * device has it and the CPU otherwise, so one APK serves the 7735HS and a virtual device (AWAI-4961). For the CPU there are two
 * libraries (AWAI-5104): `libggml-cpu-fast.so` for AVX2, FMA, F16C and BMI2, and `libggml-cpu.so` for every x86_64 CPU that
 * Android runs on. ggml asks the CPU at each start and takes the fast one only when the CPU has all four.
 *
 *   node android/hataraku/engine/build-engine.mts --ndk <ndk 27.0.12077973> --work <dir> --out <dir> [--jobs 8]
 *
 * Linux x86_64 only; it needs cmake, ninja, a host C++ compiler and glslc (the NDK brings one). It writes the libraries and
 * `engine.json` with their SHA-256. It never connects to a device and downloads three pinned source archives only.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const NDK = "27.0.12077973", PLATFORM = "android-35";
const { values: a } = parseArgs({ options: { ndk: { type: "string" }, work: { type: "string" }, out: { type: "string" }, jobs: { type: "string", default: "8" }, pins: { type: "string", default: join(import.meta.dirname, "../../../apps/murakumo/pins.json") } } });
if (!a.ndk || !a.work || !a.out) throw new Error("--ndk, --work and --out are needed");
const ndk = resolve(a.ndk), work = resolve(a.work), out = resolve(a.out);
if (!readFileSync(join(ndk, "source.properties"), "utf8").includes(`Pkg.Revision = ${NDK}`)) throw new Error(`NDK ${NDK} is needed`);
const engine = (JSON.parse(readFileSync(a.pins!, "utf8")) as { engine: { revision: string; archiveSha256: string } }).engine;
const sources = [
  { dir: "llama", url: `https://codeload.github.com/ggml-org/llama.cpp/tar.gz/${engine.revision}`, sha256: engine.archiveSha256 },
  { dir: "vulkan-headers", url: "https://codeload.github.com/KhronosGroup/Vulkan-Headers/tar.gz/refs/tags/v1.4.321", sha256: "7c1874f9186d9e7d5245e279cdccaa77a66ed8f52871b428630aeb771dc7623c" },
  { dir: "spirv-headers", url: "https://codeload.github.com/KhronosGroup/SPIRV-Headers/tar.gz/refs/tags/vulkan-sdk-1.4.321.0", sha256: "5bbea925663d4cd2bab23efad53874f2718248a73dcaf9dd21dff8cb48e602fc" },
];
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const run = (cmd: string, args: readonly string[]): void => { execFileSync(cmd, args, { stdio: "inherit", env: { ...process.env, SOURCE_DATE_EPOCH: "0", LC_ALL: "C", TZ: "UTC" } }); };

mkdirSync(work, { recursive: true });
for (const s of sources) {
  const dir = join(work, s.dir), archive = join(work, `${s.dir}.tar.gz`);
  if (!existsSync(archive)) writeFileSync(archive, Buffer.from(await (await fetch(s.url)).arrayBuffer()));
  if (sha(readFileSync(archive)) !== s.sha256) throw new Error(`${s.dir}: the archive is not the pinned one`);
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir);
  run("tar", ["xzf", archive, "-C", dir, "--strip-components=1"]);
}
const spirv = join(work, "spirv-install"), build = join(work, "build"), fast = join(work, "build-fast"), llvm = join(ndk, "toolchains/llvm/prebuilt/linux-x86_64");
run("cmake", ["-S", join(work, "spirv-headers"), "-B", join(work, "spirv-build"), "-G", "Ninja", `-DCMAKE_INSTALL_PREFIX=${spirv}`, "-DSPIRV_HEADERS_ENABLE_TESTS=OFF"]);
run("cmake", ["--install", join(work, "spirv-build")]);
for (const d of [build, fast]) rmSync(d, { recursive: true, force: true });
const maps = [[join(work, "llama"), "llama"], [fast, "build"], [build, "build"], [work, "work"]].map(([p, n]) => `-ffile-prefix-map=${p}=${n}`).join(" ") + ` -fdebug-prefix-map=${ndk}=android-ndk`;
// Without LLAMA_USE_PREBUILT_UI=OFF the build fetches the newest chat page from the internet, which no pin covers.
const flags: Record<string, string> = {
  CMAKE_TOOLCHAIN_FILE: join(ndk, "build/cmake/android.toolchain.cmake"), CMAKE_BUILD_TYPE: "Release", CMAKE_C_FLAGS: maps, CMAKE_CXX_FLAGS: `${maps} -I${join(work, "vulkan-headers/include")}`,
  ANDROID_ABI: "x86_64", ANDROID_PLATFORM: PLATFORM, ANDROID_STL: "c++_shared", ANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES: "ON",
  BUILD_SHARED_LIBS: "ON", GGML_BACKEND_DL: "ON", GGML_NATIVE: "OFF", GGML_OPENMP: "OFF", GGML_LLAMAFILE: "OFF", GGML_CCACHE: "OFF",
  GGML_VULKAN: "ON", Vulkan_INCLUDE_DIR: join(work, "vulkan-headers/include"), Vulkan_LIBRARY: join(llvm, "sysroot/usr/lib/x86_64-linux-android/35/libvulkan.so"), Vulkan_GLSLC_EXECUTABLE: join(ndk, "shader-tools/linux-x86_64/glslc"), "SPIRV-Headers_DIR": join(spirv, "share/cmake/SPIRV-Headers"),
  LLAMA_BUILD_COMMON: "ON", LLAMA_BUILD_TOOLS: "ON", LLAMA_BUILD_SERVER: "ON", LLAMA_BUILD_APP: "OFF", LLAMA_BUILD_UI: "OFF", LLAMA_USE_PREBUILT_UI: "OFF", LLAMA_BUILD_TESTS: "OFF", LLAMA_BUILD_EXAMPLES: "OFF", LLAMA_OPENSSL: "OFF", LLAMA_BUILD_NUMBER: "0", LLAMA_BUILD_COMMIT: engine.revision.slice(0, 7),
};
const make = (to: string, all: Readonly<Record<string, string>>, ...targets: string[]): void => { run("cmake", ["-S", join(work, "llama"), "-B", to, "-G", "Ninja", ...Object.entries(all).map(([k, v]) => `-D${k}=${v}`)]); run("cmake", ["--build", to, "--target", ...targets, "-j", a.jobs!]); };
// ggml looks for `libggml-cpu-*.so` first, and takes `libggml-cpu.so` when the CPU cannot run that one or when it does not load.
const cpu = (yes: "ON" | "OFF"): Record<string, string> => Object.fromEntries(["AVX", "AVX2", "FMA", "F16C", "BMI2"].map((f) => [`GGML_${f}`, yes]));
make(build, { ...flags, ...cpu("OFF") }, "llama-server", "ggml-cpu", "ggml-vulkan");
make(fast, { ...flags, ...cpu("ON"), GGML_VULKAN: "OFF" }, "ggml-cpu");

rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const bin = join(build, "bin"), strip = join(llvm, "bin/llvm-strip");
// Android unpacks only files named lib*.so from an APK, so the program carries that name too.
const files: [string, string][] = [[join(bin, "llama-server"), "libawai_llama_server.so"], ...readdirSync(bin).filter((f) => f.endsWith(".so")).map((f): [string, string] => [join(bin, f), f]), [join(fast, "bin/libggml-cpu.so"), "libggml-cpu-fast.so"], [join(llvm, "sysroot/usr/lib/x86_64-linux-android/libc++_shared.so"), "libc++_shared.so"]];
for (const [from, name] of files) { copyFileSync(from, join(out, name)); run(strip, ["--strip-unneeded", join(out, name)]); }
const libraries = Object.fromEntries(files.map(([, n]) => [n, sha(readFileSync(join(out, n)))]).sort(([x], [y]) => (x! < y! ? -1 : 1)));
writeFileSync(join(out, "engine.json"), `${JSON.stringify({ schema: "awai.agent-server.engine.v1", abi: "x86_64", ndk: NDK, llamaCpp: engine.revision, libraries }, null, 2)}\n`);
console.log(JSON.stringify(libraries, null, 2));
