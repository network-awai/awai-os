// Unit tests for 7735HS Vulkan + AVX2 native build driver (AWAI-4366).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ABI,
  ANDROID_PLATFORM,
  buildProfileCmakeFlags,
  CPU_FEATURES,
  DEFAULT_REPO_ROOT,
  evaluateQwen4Prerequisite,
  NDK_VERSION,
  PROFILE_ID,
  QWEN4_MIN_LLAMA_CPP_COMMIT,
  RECEIPT_SCHEMA,
  runBuildDriver7735hs,
  VULKAN_RENDER_NODE,
  VULKAN_RUNTIME_PATH,
} from './build-native-7735hs.mts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DRIVER_SCRIPT = path.join(HERE, 'build-native-7735hs.mts');

test('x86_64-7735hs-vulkan CMake flags enable Zen 3+ AVX/AVX2/FMA/F16C and Vulkan with NDK 27 Android 35', () => {
  const flags = buildProfileCmakeFlags('74e7f446abcdef0123456789', 'awai_llama');
  assert.equal(flags.ANDROID_ABI, 'x86_64');
  assert.equal(flags.ANDROID_PLATFORM, 'android-35');
  assert.equal(flags.ANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES, 'ON');
  assert.equal(flags.GGML_NATIVE, 'OFF');
  assert.equal(flags.GGML_AVX, 'ON');
  assert.equal(flags.GGML_AVX2, 'ON');
  assert.equal(flags.GGML_FMA, 'ON');
  assert.equal(flags.GGML_F16C, 'ON');
  assert.equal(flags.GGML_VULKAN, 'ON');
  assert.equal(flags.LLAMA_BUILD_COMMIT, '74e7f44');

  const serverFlags = buildProfileCmakeFlags('74e7f446abcdef0123456789', 'llama-server');
  assert.equal(serverFlags.ANDROID_STL, 'c++_shared');
  assert.equal(serverFlags.LLAMA_BUILD_SERVER, 'ON');
  assert.equal(serverFlags.LLAMA_BUILD_COMMON, 'ON');
  assert.equal(serverFlags.LLAMA_BUILD_TOOLS, 'ON');
  assert.equal(serverFlags.LLAMA_CURL, 'OFF');
  assert.equal(serverFlags.LLAMA_OPENSSL, 'OFF');
  assert.equal(serverFlags.GGML_VULKAN, 'ON');
  assert.equal(serverFlags.GGML_AVX2, 'ON');
});

test('evaluateQwen4Prerequisite distinguishes baseline Qwen3 pin from >= 74e7f446 commits', () => {
  const baseline = evaluateQwen4Prerequisite('9581154a2250cc9e6948e4c2a2fc4b4e19d1a57e');
  assert.equal(baseline.minLlamaCppCommit, QWEN4_MIN_LLAMA_CPP_COMMIT);
  assert.equal(baseline.meetsQwen4Prerequisite, false);
  assert.equal(baseline.basis, 'baseline-qwen3-pin');

  const exact = evaluateQwen4Prerequisite('74e7f446deadbeef000000000000000000000000');
  assert.equal(exact.meetsQwen4Prerequisite, true);
  assert.equal(exact.basis, 'exact-min-commit');

  const customUnverified = evaluateQwen4Prerequisite('abcdef1234567890abcdef1234567890abcdef12');
  assert.equal(customUnverified.meetsQwen4Prerequisite, false);
  assert.equal(customUnverified.basis, 'unverified-custom-commit');
});

test('--verify-only produces deterministic receipts and protects generic x86_64 native-pins.json', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-7735hs-build-'));
  try {
    const receiptA = path.join(tmp, 'receipt-a.json');
    const receiptB = path.join(tmp, 'receipt-b.json');

    const resA = runBuildDriver7735hs({
      repoRoot: DEFAULT_REPO_ROOT,
      verifyOnly: true,
      outDir: path.join(tmp, 'out-a'),
      receiptPath: receiptA,
    });
    const resB = runBuildDriver7735hs({
      repoRoot: DEFAULT_REPO_ROOT,
      verifyOnly: true,
      outDir: path.join(tmp, 'out-b'),
      receiptPath: receiptB,
    });

    assert.equal(resA.receipt.schema, RECEIPT_SCHEMA);
    assert.equal(resA.receipt.profile, PROFILE_ID);
    assert.equal(resA.receipt.abi, ABI);
    assert.equal(resA.receipt.ndk, NDK_VERSION);
    assert.equal(resA.receipt.androidPlatform, ANDROID_PLATFORM);
    assert.deepEqual(resA.receipt.cpuFeatures, [...CPU_FEATURES]);
    assert.equal(resA.receipt.vulkan.runtimeLibrary, VULKAN_RUNTIME_PATH);
    assert.equal(resA.receipt.vulkan.renderNode, VULKAN_RENDER_NODE);
    assert.equal(resA.receipt.baselinePinsProtected.buildNativePyPresent, true);
    assert.equal(resA.receipt.baselinePinsProtected.nativePinsJsonPresent, true);
    assert.equal(resA.receipt.baselinePinsProtected.jniLibsIsolated, true);
    assert.equal(resA.receipt.qwen4Prerequisite.minLlamaCppCommit, '74e7f446');
    assert.equal(resA.receipt.qwen4Prerequisite.meetsQwen4Prerequisite, false);

    // Byte-for-byte deterministic receipt across independent out directories
    assert.equal(resA.receipt.receiptSha256, resB.receipt.receiptSha256);
    assert.equal(fs.readFileSync(receiptA, 'utf8'), fs.readFileSync(receiptB, 'utf8'));

    // CMake command contains all Zen 3+ & Vulkan flags
    const cmd = resA.cmakeCommand.join(' ');
    assert.match(cmd, /-DGGML_AVX=ON/);
    assert.match(cmd, /-DGGML_AVX2=ON/);
    assert.match(cmd, /-DGGML_FMA=ON/);
    assert.match(cmd, /-DGGML_F16C=ON/);
    assert.match(cmd, /-DGGML_VULKAN=ON/);
    assert.match(cmd, /-DANDROID_ABI=x86_64/);
    assert.match(cmd, /-DANDROID_PLATFORM=android-35/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('refuses writing into jniLibs and fails closed on cached archive digest mismatch', () => {
  const jniLibsDir = path.join(DEFAULT_REPO_ROOT, 'apps/murakumo/src-tauri/gen/android/app/src/main/jniLibs/x86_64');
  assert.throws(
    () =>
      runBuildDriver7735hs({
        repoRoot: DEFAULT_REPO_ROOT,
        verifyOnly: true,
        outDir: jniLibsDir,
      }),
    /refusing to write x86_64-7735hs-vulkan outputs into jniLibs/,
  );

  // Synthetic repo with corrupted cached archive fails closed
  const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-7735hs-bad-archive-'));
  try {
    fs.mkdirSync(path.join(fakeRepo, 'apps/murakumo/scripts'), { recursive: true });
    fs.mkdirSync(path.join(fakeRepo, '.agent-output/vendor'), { recursive: true });
    fs.copyFileSync(
      path.join(DEFAULT_REPO_ROOT, 'apps/murakumo/pins.json'),
      path.join(fakeRepo, 'apps/murakumo/pins.json'),
    );
    fs.copyFileSync(
      path.join(DEFAULT_REPO_ROOT, 'apps/murakumo/native-pins.json'),
      path.join(fakeRepo, 'apps/murakumo/native-pins.json'),
    );
    fs.writeFileSync(path.join(fakeRepo, '.agent-output/vendor/llama.tar.gz'), 'corrupted-archive');

    assert.throws(
      () => runBuildDriver7735hs({ repoRoot: fakeRepo, verifyOnly: true }),
      /source-digest-mismatch/,
    );
  } finally {
    fs.rmSync(fakeRepo, { recursive: true, force: true });
  }
});

test('CLI --verify-only exits 0 and emits valid receipt JSON', () => {
  const stdout = execFileSync(process.execPath, [DRIVER_SCRIPT, '--verify-only', '--json'], {
    encoding: 'utf8',
  });
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.receipt.schema, RECEIPT_SCHEMA);
  assert.equal(parsed.receipt.profile, PROFILE_ID);
  assert.equal(parsed.receipt.vulkan.runtimeLibrary, VULKAN_RUNTIME_PATH);
  assert.match(parsed.receipt.receiptSha256, /^[0-9a-f]{64}$/);
});

test('non-verify build fails closed when build path contains whitespace (vulkan-shaders-gen ExternalProject guard)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-space-guard-'));
  try {
    const spacedBuild = path.join(tmp, 'with space', 'build');
    assert.throws(
      () =>
        runBuildDriver7735hs({
          repoRoot: DEFAULT_REPO_ROOT,
          verifyOnly: false,
          buildTarget: 'llama-server',
          buildDir: spacedBuild,
          outDir: path.join(tmp, 'out'),
          llamaSourceDir: path.join(tmp, 'llama'),
          probeOverride: {
            hostTag: 'darwin-x86_64',
            ndkFound: true,
            ndkVersionMatches: true,
            cmakeFound: true,
            makeFound: true,
            glslcFound: true,
            vulkanHppFound: true,
            androidVulkanLibFound: true,
            readyToBuild: true,
          },
        }),
      /space-in-build-path/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
