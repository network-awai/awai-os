#!/usr/bin/env node
// 7735HS Vulkan + AVX2 native build driver for Awai OS (Android 17 x86_64) (AWAI-4366).
//
// Builds or verifies the `x86_64-7735hs-vulkan` hardware-accelerated profile targeting
// AMD Ryzen 7 7735HS (Zen 3+: AVX/AVX2/FMA/F16C) + Radeon 680M (RDNA2 Vulkan via
// `/vendor/lib64/hw/vulkan.radeon.so` + `/dev/dri/renderD128`) with Android NDK 27.0.12077973.
//
// Keeps `apps/murakumo/scripts/build-native.py`, `apps/murakumo/native-pins.json`, and
// `apps/murakumo/src-tauri/gen/android/app/src/main/jniLibs` strictly untouched so generic
// x86_64 APK pin reproduction never regresses.
//
// Usage:
//   node apps/murakumo/scripts/build-native-7735hs.mts --verify-only [--receipt PATH] [--json]
//   node apps/murakumo/scripts/build-native-7735hs.mts --out DIR [--target awai_llama|llama-server]
//       [--llama-source DIR] [--engine-revision SHA] [--engine-archive-sha256 HEX]
//       [--receipt PATH] [--require-toolchain]

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROFILE_ID = 'x86_64-7735hs-vulkan' as const;
export const RECEIPT_SCHEMA = 'awai.murakumo.native-build-7735hs.v1' as const;
export const ABI = 'x86_64' as const;
export const NDK_VERSION = '27.0.12077973' as const;
export const ANDROID_PLATFORM = 'android-35' as const;
export const VULKAN_RUNTIME_PATH = '/vendor/lib64/hw/vulkan.radeon.so' as const;
export const VULKAN_RENDER_NODE = '/dev/dri/renderD128' as const;
export const QWEN4_MIN_LLAMA_CPP_COMMIT = '74e7f446' as const;
export const CPU_FEATURES = ['avx', 'avx2', 'fma', 'f16c'] as const;
export const SUPPORTED_TARGETS = ['awai_llama', 'llama-server'] as const;

export type BuildTarget = (typeof SUPPORTED_TARGETS)[number];

export interface EnginePin {
  name: string;
  revision: string;
  archiveSha256: string | null;
}

export interface Qwen4PrerequisiteStatus {
  minLlamaCppCommit: typeof QWEN4_MIN_LLAMA_CPP_COMMIT;
  configuredCommit: string;
  meetsQwen4Prerequisite: boolean;
  basis: 'exact-min-commit' | 'git-ancestor-verified' | 'baseline-qwen3-pin' | 'unverified-custom-commit';
  note: string;
}

export interface ToolchainProbe {
  hostTag: string | null;
  ndkFound: boolean;
  ndkVersionMatches: boolean;
  cmakeFound: boolean;
  makeFound: boolean;
  glslcFound: boolean;
  vulkanHppFound: boolean;
  androidVulkanLibFound: boolean;
  readyToBuild: boolean;
}

export interface NativeBuild7735hsReceiptBody {
  schema: typeof RECEIPT_SCHEMA;
  profile: typeof PROFILE_ID;
  mode: 'verify-only' | 'build';
  buildTarget: BuildTarget;
  abi: typeof ABI;
  ndk: typeof NDK_VERSION;
  androidPlatform: typeof ANDROID_PLATFORM;
  hardware: {
    cpu: 'AMD Ryzen 7 7735HS (Zen 3+)';
    igpu: 'AMD Radeon 680M (RDNA2)';
    os: 'Awai OS (Android 17 x86_64)';
  };
  cpuFeatures: readonly string[];
  vulkan: {
    enabled: true;
    runtimeLibrary: typeof VULKAN_RUNTIME_PATH;
    renderNode: typeof VULKAN_RENDER_NODE;
  };
  cmakeFlags: Record<string, string>;
  engine: EnginePin;
  qwen4Prerequisite: Qwen4PrerequisiteStatus;
  baselinePinsProtected: {
    buildNativePyPresent: boolean;
    nativePinsJsonPresent: boolean;
    nativePinsEngine: string | null;
    jniLibsIsolated: boolean;
  };
  libraries: Record<string, string>;
}

export interface NativeBuild7735hsReceipt extends NativeBuild7735hsReceiptBody {
  receiptSha256: string;
}

export interface BuildDriverOptions {
  repoRoot?: string;
  verifyOnly?: boolean;
  requireToolchain?: boolean;
  outDir?: string;
  buildDir?: string;
  receiptPath?: string;
  buildTarget?: BuildTarget;
  llamaSourceDir?: string;
  engineRevision?: string;
  engineArchiveSha256?: string | null;
  ndkDir?: string;
  jobs?: number;
  probeOverride?: ToolchainProbe;
}

export interface BuildDriverResult {
  receipt: NativeBuild7735hsReceipt;
  toolchain: ToolchainProbe;
  cmakeCommand: string[];
  warnings: string[];
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(HERE, '../../..');

// Known baseline Qwen3 pin in apps/murakumo/pins.json (precedes Qwen4 llama.cpp 74e7f446)
const KNOWN_PRE_QWEN4_COMMITS = new Set(['9581154a2250cc9e6948e4c2a2fc4b4e19d1a57e']);

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * Evaluate whether the configured llama.cpp commit satisfies the Qwen4 prerequisite (>= 74e7f446).
 */
export function evaluateQwen4Prerequisite(
  revision: string,
  llamaSourceDir?: string,
): Qwen4PrerequisiteStatus {
  const normalized = revision.trim().toLowerCase();
  if (normalized.startsWith(QWEN4_MIN_LLAMA_CPP_COMMIT)) {
    return {
      minLlamaCppCommit: QWEN4_MIN_LLAMA_CPP_COMMIT,
      configuredCommit: revision,
      meetsQwen4Prerequisite: true,
      basis: 'exact-min-commit',
      note: 'Configured llama.cpp revision matches the minimum Qwen4-capable commit 74e7f446.',
    };
  }
  if (KNOWN_PRE_QWEN4_COMMITS.has(normalized)) {
    return {
      minLlamaCppCommit: QWEN4_MIN_LLAMA_CPP_COMMIT,
      configuredCommit: revision,
      meetsQwen4Prerequisite: false,
      basis: 'baseline-qwen3-pin',
      note:
        'Baseline apps/murakumo/pins.json revision (9581154a) targets Qwen3 APK reproducibility. ' +
        'For Qwen4 models on 7735HS, build with a llama.cpp checkout at >= 74e7f446 via --llama-source / --engine-revision.',
    };
  }
  if (llamaSourceDir && fs.existsSync(path.join(llamaSourceDir, '.git'))) {
    const check = spawnSync(
      'git',
      ['-C', llamaSourceDir, 'merge-base', '--is-ancestor', QWEN4_MIN_LLAMA_CPP_COMMIT, revision],
      { stdio: 'ignore' },
    );
    if (check.status === 0) {
      return {
        minLlamaCppCommit: QWEN4_MIN_LLAMA_CPP_COMMIT,
        configuredCommit: revision,
        meetsQwen4Prerequisite: true,
        basis: 'git-ancestor-verified',
        note: `Verified git ancestry: ${QWEN4_MIN_LLAMA_CPP_COMMIT} is an ancestor of ${revision}.`,
      };
    }
  }
  return {
    minLlamaCppCommit: QWEN4_MIN_LLAMA_CPP_COMMIT,
    configuredCommit: revision,
    meetsQwen4Prerequisite: false,
    basis: 'unverified-custom-commit',
    note:
      `Custom revision ${revision} could not be verified as a descendant of ${QWEN4_MIN_LLAMA_CPP_COMMIT}; ` +
      'supply a git checkout via --llama-source containing 74e7f446 to prove Qwen4 readiness.',
  };
}

/**
 * Canonical CMake cache flag table for the x86_64-7735hs-vulkan profile.
 */
export function buildProfileCmakeFlags(
  revision: string,
  buildTarget: BuildTarget = 'awai_llama',
): Record<string, string> {
  const base: Record<string, string> = {
    ANDROID_ABI: ABI,
    ANDROID_PLATFORM,
    ANDROID_STL: 'c++_shared',
    ANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES: 'ON',
    CMAKE_BUILD_TYPE: 'Release',
    GGML_NATIVE: 'OFF',
    GGML_OPENMP: 'OFF',
    GGML_LLAMAFILE: 'OFF',
    GGML_AVX: 'ON',
    GGML_AVX2: 'ON',
    GGML_FMA: 'ON',
    GGML_F16C: 'ON',
    GGML_VULKAN: 'ON',
    LLAMA_BUILD_NUMBER: '0',
    LLAMA_BUILD_COMMIT: revision.slice(0, 7),
  };
  if (buildTarget === 'llama-server') {
    base.BUILD_SHARED_LIBS = 'ON';
    base.LLAMA_BUILD_COMMON = 'ON';
    base.LLAMA_BUILD_SERVER = 'ON';
    base.LLAMA_BUILD_TOOLS = 'ON';
    base.LLAMA_BUILD_TESTS = 'OFF';
    base.LLAMA_BUILD_EXAMPLES = 'OFF';
    base.LLAMA_CURL = 'OFF';
    base.LLAMA_OPENSSL = 'OFF';
  }
  return base;
}

function whichExecutable(name: string): string | null {
  const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (res.status !== 0) return null;
  const first = res.stdout.trim().split(/\r?\n/)[0]?.trim();
  return first ? first : null;
}

export function resolveHostTag(platform: string = process.platform): string | null {
  if (platform === 'darwin') return 'darwin-x86_64';
  if (platform === 'linux') return 'linux-x86_64';
  return null;
}

export function resolveNdkPath(explicitNdkDir?: string): string {
  if (explicitNdkDir) return path.resolve(explicitNdkDir);
  const envNdk = process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_ROOT;
  if (envNdk) return path.resolve(envNdk);
  const sdkSub = process.platform === 'darwin' ? 'Library/Android/sdk/ndk' : 'Android/Sdk/ndk';
  return path.resolve(os.homedir(), sdkSub, NDK_VERSION);
}

export function resolveGlslcPath(ndkDir: string, hostTag: string | null): string | null {
  const candidates: string[] = [];
  if (hostTag) {
    candidates.push(path.join(ndkDir, 'shader-tools', hostTag, 'glslc'));
  }
  if (process.env.VULKAN_SDK) {
    candidates.push(path.join(process.env.VULKAN_SDK, 'bin', 'glslc'));
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return whichExecutable('glslc');
}

/**
 * Resolve Android NDK's target `libvulkan.so` for x86_64 android-35.
 */
export function resolveAndroidVulkanLib(ndkDir: string, hostTag: string | null): string | null {
  if (!hostTag) return null;
  const apiLevel = ANDROID_PLATFORM.replace(/^android-/, '');
  const candidate = path.join(
    ndkDir,
    'toolchains/llvm/prebuilt',
    hostTag,
    'sysroot/usr/lib/x86_64-linux-android',
    apiLevel,
    'libvulkan.so',
  );
  return fs.existsSync(candidate) ? candidate : null;
}

/**
 * Resolve an include directory containing C++ `vulkan/vulkan.hpp` (required by ggml-vulkan;
 * Android NDK 27 only ships C `vulkan/vulkan.h`).
 */
export function resolveVulkanIncludeDir(explicitIncludeDir?: string): string | null {
  const candidates: string[] = [];
  if (explicitIncludeDir) candidates.push(path.resolve(explicitIncludeDir));
  if (process.env.VULKAN_INCLUDE_DIR) candidates.push(path.resolve(process.env.VULKAN_INCLUDE_DIR));
  if (process.env.VULKAN_SDK) candidates.push(path.join(process.env.VULKAN_SDK, 'include'));
  candidates.push('/opt/homebrew/include', '/usr/local/include', '/usr/include');
  const cellar = '/opt/homebrew/Cellar/vulkan-headers';
  if (fs.existsSync(cellar)) {
    try {
      const versions = fs.readdirSync(cellar).sort().reverse();
      for (const v of versions) {
        candidates.push(path.join(cellar, v, 'include'));
      }
    } catch {
      // ignore unreadable cellar
    }
  }
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'vulkan/vulkan.hpp'))) {
      return dir;
    }
  }
  return null;
}

export function probeToolchain(explicitNdkDir?: string): ToolchainProbe {
  const hostTag = resolveHostTag();
  const ndkDir = resolveNdkPath(explicitNdkDir);
  const propsPath = path.join(ndkDir, 'source.properties');
  const ndkFound = fs.existsSync(propsPath);
  const ndkVersionMatches =
    ndkFound && fs.readFileSync(propsPath, 'utf8').includes(`Pkg.Revision = ${NDK_VERSION}`);
  const cmakeFound = whichExecutable('cmake') !== null;
  const makeFound = whichExecutable('make') !== null;
  const glslcFound = resolveGlslcPath(ndkDir, hostTag) !== null;
  const vulkanHppFound = resolveVulkanIncludeDir() !== null;
  const androidVulkanLibFound = resolveAndroidVulkanLib(ndkDir, hostTag) !== null;
  return {
    hostTag,
    ndkFound,
    ndkVersionMatches,
    cmakeFound,
    makeFound,
    glslcFound,
    vulkanHppFound,
    androidVulkanLibFound,
    readyToBuild: Boolean(
      hostTag &&
        ndkVersionMatches &&
        cmakeFound &&
        makeFound &&
        glslcFound &&
        vulkanHppFound &&
        androidVulkanLibFound,
    ),
  };
}

export function isInsidePath(candidate: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function composeCmakeCommand(params: {
  sourceDir: string;
  buildDir: string;
  ndkDir: string;
  makeProgram: string;
  cmakeFlags: Record<string, string>;
  prefixMaps: string;
  llamaSourceDir?: string;
  glslcPath?: string | null;
  vulkanIncludeDir?: string | null;
  vulkanLibrary?: string | null;
}): string[] {
  const args: string[] = [
    'cmake',
    '-S',
    params.sourceDir,
    '-B',
    params.buildDir,
    '-G',
    'Unix Makefiles',
    `-DCMAKE_MAKE_PROGRAM=${params.makeProgram}`,
    `-DCMAKE_TOOLCHAIN_FILE=${path.join(params.ndkDir, 'build/cmake/android.toolchain.cmake')}`,
    `-DCMAKE_C_FLAGS=${params.prefixMaps}`,
    `-DCMAKE_CXX_FLAGS=${params.prefixMaps}`,
  ];
  if (params.llamaSourceDir) {
    args.push(`-DLLAMA_SOURCE=${params.llamaSourceDir}`);
  }
  if (params.vulkanIncludeDir) {
    args.push(`-DVulkan_INCLUDE_DIR=${params.vulkanIncludeDir}`);
  }
  if (params.vulkanLibrary) {
    args.push(`-DVulkan_LIBRARY=${params.vulkanLibrary}`);
  }
  if (params.glslcPath) {
    args.push(`-DVulkan_GLSLC_EXECUTABLE=${params.glslcPath}`);
  }
  for (const key of Object.keys(params.cmakeFlags).sort()) {
    args.push(`-D${key}=${params.cmakeFlags[key]}`);
  }
  return args;
}

export function finalizeDeterministicReceipt(body: NativeBuild7735hsReceiptBody): NativeBuild7735hsReceipt {
  const canonical = canonicalStringify(body);
  return {
    ...body,
    receiptSha256: sha256Hex(canonical),
  };
}

export function runBuildDriver7735hs(options: BuildDriverOptions = {}): BuildDriverResult {
  const repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const appDir = path.join(repoRoot, 'apps/murakumo');
  const pinsPath = path.join(appDir, 'pins.json');
  const nativePinsPath = path.join(appDir, 'native-pins.json');
  const buildNativePyPath = path.join(appDir, 'scripts/build-native.py');
  const jniLibsDir = path.join(appDir, 'src-tauri/gen/android/app/src/main/jniLibs');

  if (!fs.existsSync(pinsPath)) {
    throw new Error(`missing pins.json at ${pinsPath}`);
  }
  const pins = JSON.parse(fs.readFileSync(pinsPath, 'utf8')) as {
    engine: { name: string; revision: string; archiveSha256: string };
  };

  const nativePinsPresent = fs.existsSync(nativePinsPath);
  const nativePinsEngine = nativePinsPresent
    ? ((JSON.parse(fs.readFileSync(nativePinsPath, 'utf8')) as { engine?: string }).engine ?? null)
    : null;
  const buildNativePyPresent = fs.existsSync(buildNativePyPath);

  const verifyOnly = options.verifyOnly ?? false;
  const buildTarget: BuildTarget = options.buildTarget ?? 'awai_llama';
  if (!(SUPPORTED_TARGETS as readonly string[]).includes(buildTarget)) {
    throw new Error(`unsupported build target: ${String(buildTarget)}`);
  }

  const outDir = path.resolve(
    options.outDir ?? path.join(repoRoot, '.agent-output/llama-android-7735hs', PROFILE_ID),
  );
  if (isInsidePath(outDir, jniLibsDir)) {
    throw new Error(
      'refusing to write x86_64-7735hs-vulkan outputs into jniLibs (keeps generic x86_64 native-pins.json intact)',
    );
  }

  const buildDir = path.resolve(
    options.buildDir ?? path.join(repoRoot, '.agent-output/llama-android-7735hs/build', buildTarget),
  );
  const ndkDir = resolveNdkPath(options.ndkDir);
  const toolchain = options.probeOverride ?? probeToolchain(options.ndkDir);
  const warnings: string[] = [];

  const engine: EnginePin = {
    name: pins.engine.name,
    revision: options.engineRevision ?? pins.engine.revision,
    archiveSha256:
      options.engineArchiveSha256 !== undefined
        ? options.engineArchiveSha256
        : options.engineRevision
          ? null
          : pins.engine.archiveSha256,
  };

  // If a cached baseline archive exists and matches the baseline revision, verify its SHA-256 fail-closed.
  const cachedArchive = path.join(repoRoot, '.agent-output/vendor/llama.tar.gz');
  if (engine.archiveSha256 && fs.existsSync(cachedArchive)) {
    const actualSha = sha256File(cachedArchive);
    if (actualSha !== engine.archiveSha256) {
      throw new Error(`source-digest-mismatch: cached archive ${actualSha} != pinned ${engine.archiveSha256}`);
    }
  }

  const qwen4Prerequisite = evaluateQwen4Prerequisite(engine.revision, options.llamaSourceDir);
  if (!qwen4Prerequisite.meetsQwen4Prerequisite) {
    warnings.push(qwen4Prerequisite.note);
  }

  const cmakeFlags = buildProfileCmakeFlags(engine.revision, buildTarget);
  const llamaSourceDir = path.resolve(options.llamaSourceDir ?? path.join(repoRoot, '.agent-output/vendor/llama'));
  const cmakeSourceDir = buildTarget === 'llama-server' ? llamaSourceDir : path.join(appDir, 'native');

  const prefixMaps = [
    `-ffile-prefix-map=${llamaSourceDir}=llama`,
    `-ffile-prefix-map=${path.join(appDir, 'native')}=native`,
    `-ffile-prefix-map=${buildDir}=build`,
    `-fdebug-prefix-map=${ndkDir}=android-ndk`,
  ].join(' ');

  const glslcPath = resolveGlslcPath(ndkDir, toolchain.hostTag);
  const vulkanIncludeDir = resolveVulkanIncludeDir();
  const vulkanLibrary = resolveAndroidVulkanLib(ndkDir, toolchain.hostTag);
  const makeProgram = whichExecutable('make') ?? 'make';
  const cmakeCommand = composeCmakeCommand({
    sourceDir: cmakeSourceDir,
    buildDir,
    ndkDir,
    makeProgram,
    cmakeFlags,
    prefixMaps,
    llamaSourceDir: buildTarget === 'awai_llama' ? llamaSourceDir : undefined,
    glslcPath,
    vulkanIncludeDir,
    vulkanLibrary,
  });

  if (/\s/.test(buildDir) || /\s/.test(cmakeSourceDir)) {
    warnings.push(
      'Build or source path contains whitespace; llama.cpp vulkan-shaders-gen ExternalProject breaks GNU Make on spaces. Use a space-free symlink (e.g. /tmp/murakumo-7735hs-live -> Extreme SSD) for actual builds.',
    );
  }

  if (options.requireToolchain && !toolchain.readyToBuild) {
    throw new Error(`toolchain-incomplete: ${JSON.stringify(toolchain)}`);
  }

  const libraries: Record<string, string> = {};

  if (!verifyOnly) {
    if (!toolchain.readyToBuild) {
      throw new Error(`toolchain-incomplete: ${JSON.stringify(toolchain)}`);
    }
    if (/\s/.test(buildDir) || /\s/.test(cmakeSourceDir)) {
      throw new Error(
        `space-in-build-path: pass space-free --build-dir and --llama-source (e.g. symlink to Extreme SSD) so vulkan-shaders-gen Make rules succeed`,
      );
    }
    if (!fs.existsSync(llamaSourceDir)) {
      throw new Error(`llama-source-missing: ${llamaSourceDir} (extract verified archive or pass --llama-source)`);
    }

    fs.rmSync(buildDir, { recursive: true, force: true });
    fs.mkdirSync(buildDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      SOURCE_DATE_EPOCH: '0',
      LC_ALL: 'C',
      TZ: 'UTC',
    };
    const jobs = String(options.jobs ?? 6);
    execFileSync(cmakeCommand[0]!, cmakeCommand.slice(1), { env, stdio: 'inherit' });
    execFileSync('cmake', ['--build', buildDir, '--target', buildTarget, '-j', jobs], {
      env,
      stdio: 'inherit',
    });

    const llvmDir = path.join(ndkDir, 'toolchains/llvm/prebuilt', toolchain.hostTag!);
    const stripBin = path.join(llvmDir, 'bin/llvm-strip');

    // Collect produced .so artifacts (and llama-server executable if selected)
    const walkArtifacts = (dir: string): string[] => {
      const found: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) found.push(...walkArtifacts(full));
        else if (entry.name.endsWith('.so') || (buildTarget === 'llama-server' && entry.name === 'llama-server')) {
          found.push(full);
        }
      }
      return found;
    };

    const produced = new Map<string, string>();
    for (const file of walkArtifacts(buildDir)) {
      produced.set(path.basename(file), file);
    }

    for (const [name, src] of [...produced.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const dst = path.join(outDir, name);
      fs.copyFileSync(src, dst);
      if (fs.existsSync(stripBin)) {
        execFileSync(stripBin, ['--strip-unneeded', dst], { stdio: 'ignore' });
      }
      libraries[name] = sha256File(dst);
    }

    const cxxShared = path.join(llvmDir, 'sysroot/usr/lib/x86_64-linux-android/libc++_shared.so');
    if (fs.existsSync(cxxShared)) {
      const dst = path.join(outDir, 'libc++_shared.so');
      fs.copyFileSync(cxxShared, dst);
      libraries['libc++_shared.so'] = sha256File(dst);
    }
  }

  const receipt = finalizeDeterministicReceipt({
    schema: RECEIPT_SCHEMA,
    profile: PROFILE_ID,
    mode: verifyOnly ? 'verify-only' : 'build',
    buildTarget,
    abi: ABI,
    ndk: NDK_VERSION,
    androidPlatform: ANDROID_PLATFORM,
    hardware: {
      cpu: 'AMD Ryzen 7 7735HS (Zen 3+)',
      igpu: 'AMD Radeon 680M (RDNA2)',
      os: 'Awai OS (Android 17 x86_64)',
    },
    cpuFeatures: [...CPU_FEATURES],
    vulkan: {
      enabled: true,
      runtimeLibrary: VULKAN_RUNTIME_PATH,
      renderNode: VULKAN_RENDER_NODE,
    },
    cmakeFlags,
    engine,
    qwen4Prerequisite,
    baselinePinsProtected: {
      buildNativePyPresent,
      nativePinsJsonPresent: nativePinsPresent,
      nativePinsEngine,
      jniLibsIsolated: !isInsidePath(outDir, jniLibsDir),
    },
    libraries,
  });

  if (options.receiptPath) {
    const resolvedReceipt = path.resolve(options.receiptPath);
    fs.mkdirSync(path.dirname(resolvedReceipt), { recursive: true });
    fs.writeFileSync(resolvedReceipt, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  }

  return { receipt, toolchain, cmakeCommand, warnings };
}

function parseCliArgs(argv: readonly string[]): BuildDriverOptions {
  const opts: BuildDriverOptions = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--verify-only') opts.verifyOnly = true;
    else if (arg === '--require-toolchain') opts.requireToolchain = true;
    else if (arg === '--json') continue;
    else if (arg === '--out' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg === '--build-dir' && argv[i + 1]) opts.buildDir = argv[++i];
    else if (arg === '--receipt' && argv[i + 1]) opts.receiptPath = argv[++i];
    else if (arg === '--target' && argv[i + 1]) opts.buildTarget = argv[++i] as BuildTarget;
    else if (arg === '--llama-source' && argv[i + 1]) opts.llamaSourceDir = argv[++i];
    else if (arg === '--engine-revision' && argv[i + 1]) opts.engineRevision = argv[++i];
    else if (arg === '--engine-archive-sha256' && argv[i + 1]) opts.engineArchiveSha256 = argv[++i];
    else if (arg === '--ndk' && argv[i + 1]) opts.ndkDir = argv[++i];
    else if (arg === '--repo-root' && argv[i + 1]) opts.repoRoot = argv[++i];
    else if (arg === '--jobs' && argv[i + 1]) opts.jobs = Number.parseInt(argv[++i]!, 10);
    else throw new Error(`unknown or incomplete option: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = runBuildDriver7735hs(opts);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${msg}\n`);
    process.exit(1);
  }
}
