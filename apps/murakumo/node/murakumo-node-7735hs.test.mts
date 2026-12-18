// Unit tests for Awai OS 7735HS Murakumo Node OSDK orchestrator (AWAI-4366).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  classifyStorageRelocate,
  DEFAULT_REPO_ROOT,
  evaluatePreflight,
  inspectMurakumoManifestPhiBoundary,
  isForbiddenPhiPath,
  OSDK_SCHEMA,
  parseDeviceMurakumoAudit,
  parseReadOnlyProbeOutput,
  runOrchestrator,
} from './murakumo-node-7735hs.mts';
import { initReporter, serveUsage } from './usage-reporter.mts';

const RAW_PROBE_PRE_RELOCATE = `===MEMINFO===
MemTotal:       23834864 kB
MemFree:        18551024 kB
MemAvailable:   20905912 kB
Buffers:           99044 kB
Cached:          2423820 kB
===STAT===
cpu  39101 3109 187238 543540068 4737 33824 77059 0 0 0
===CPUINFO===
model name\t: AMD Ryzen 7 7735HS with Radeon Graphics
flags\t\t: fpu vme de pse tsc msr pae mce avx avx2 fma f16c sse4_2
===RENDER===
PRESENT
===VULKAN===
PRESENT
===GPUBUSY===
UNREADABLE
===DFDATA===
Filesystem       1K-blocks   Used Available Use% Mounted on
/dev/block/dm-12  16337788 101480  15381064   1% /storage/emulated/0/Android/obb
===PROPS===
model=MQ
abi=x86_64
release=17
===MURAKUMO===
    versionCode=1000 minSdk=35 targetSdk=37
    versionName=0.1.0
    requested permissions:
    install permissions:
`;

const RAW_PROBE_POST_RELOCATE = RAW_PROBE_PRE_RELOCATE.replace(
  '/dev/block/dm-12  16337788 101480  15381064   1% /storage/emulated/0/Android/obb',
  '/dev/block/dm-12 230686720 4194304 226492416   2% /data',
);

test('source AndroidManifest.xml retains zero INTERNET permission and allowBackup="false"', () => {
  const audit = inspectMurakumoManifestPhiBoundary(DEFAULT_REPO_ROOT);
  assert.equal(audit.exists, true);
  assert.equal(audit.hasInternetPermission, false);
  assert.equal(audit.hasAllowBackupFalse, true);
  assert.equal(audit.compliant, true);
  assert.deepEqual(audit.violations, []);
});

test('negative control: manifest declaring INTERNET fails closed and blocks VALIDATE_AND_EXECUTE', async () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-phi-neg-'));
  try {
    const manifestDir = path.join(tmpRepo, 'apps/murakumo/src-tauri/gen/android/app/src/main');
    fs.mkdirSync(manifestDir, { recursive: true });
    fs.writeFileSync(
      path.join(manifestDir, 'AndroidManifest.xml'),
      `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
        <uses-permission android:name="android.permission.INTERNET" />
        <application android:allowBackup="false" />
      </manifest>`,
    );

    let runnerCalled = false;
    const receipt = await runOrchestrator({
      action: 'preflight',
      mode: 'VALIDATE_AND_EXECUTE',
      repoRoot: tmpRepo,
      runner: {
        exec: () => {
          runnerCalled = true;
          return RAW_PROBE_PRE_RELOCATE;
        },
      },
    });

    assert.equal(receipt.schema, OSDK_SCHEMA);
    assert.equal(receipt.validation.valid, false);
    assert.equal(receipt.phiBoundary.manifestAudit.hasInternetPermission, true);
    assert.equal(receipt.phiBoundary.phiDataIsolationVerified, false);
    assert.equal(receipt.execution.executed, false);
    assert.equal(runnerCalled, false);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('bridge boundary and PHI path isolation fail closed on egress, wildcard binds, unauthenticated LAN, or PHI paths', async () => {
  assert.equal(isForbiddenPhiPath('/data/data/network.itonami.karute/files'), true);
  assert.equal(isForbiddenPhiPath('/data/user/0/network.awai.murakumo/files/models'), true);
  assert.equal(isForbiddenPhiPath('/data/local/tmp/murakumo-node/models'), false);

  const badEgress = await runOrchestrator({
    action: 'serve-plan',
    mode: 'VALIDATE_ONLY',
    bridge: { egressPolicy: 'on' },
  });
  assert.equal(badEgress.validation.valid, false);
  assert.ok(badEgress.validation.checks.some((c) => c.id === 'bridge.egress-off' && !c.passed));

  const badEngineBind = await runOrchestrator({
    action: 'serve-plan',
    mode: 'VALIDATE_ONLY',
    bridge: { engineHost: '0.0.0.0' },
  });
  assert.equal(badEngineBind.validation.valid, false);
  assert.ok(badEngineBind.validation.checks.some((c) => c.id === 'bridge.engine-loopback' && !c.passed));

  const badLanNoToken = await runOrchestrator({
    action: 'serve-plan',
    mode: 'VALIDATE_ONLY',
    bridge: { bridgeAuthMode: 'lab-lan-bearer', bridgeBindHost: '192.168.1.35', bearerTokenFile: null },
  });
  assert.equal(badLanNoToken.validation.valid, false);
  assert.ok(badLanNoToken.validation.checks.some((c) => c.id === 'bridge.auth-boundary' && !c.passed));

  const badLanWildcard = await runOrchestrator({
    action: 'serve-plan',
    mode: 'VALIDATE_ONLY',
    bridge: { bridgeAuthMode: 'lab-lan-bearer', bridgeBindHost: '0.0.0.0', bearerTokenFile: '/run/token' },
  });
  assert.equal(badLanWildcard.validation.valid, false);

  const badPhiPath = await runOrchestrator({
    action: 'serve-plan',
    mode: 'VALIDATE_ONLY',
    bridge: { modelDir: '/data/data/network.itonami.karute/models' },
  });
  assert.equal(badPhiPath.validation.valid, false);
  assert.equal(badPhiPath.phiBoundary.phiDataIsolationVerified, false);

  // Valid opt-in Lab-LAN bearer boundary passes validation
  const goodLan = await runOrchestrator({
    action: 'serve-plan',
    mode: 'VALIDATE_AND_EXECUTE',
    bridge: {
      bridgeAuthMode: 'lab-lan-bearer',
      bridgeBindHost: '192.168.1.35',
      bearerTokenFile: '/data/local/tmp/murakumo-node/bridge.token',
    },
  });
  assert.equal(goodLan.validation.valid, true);
  assert.equal(goodLan.execution.executed, true);
  assert.equal(goodLan.phiBoundary.egressPolicy, 'off');
  assert.equal(goodLan.phiBoundary.bridgeAuthMode, 'lab-lan-bearer');
});

test('preflight cleanly distinguishes pre-4332-relocate (16 GiB /data) vs post-4332-relocate (~220 GiB /data)', async () => {
  assert.equal(classifyStorageRelocate(16 * 1024 ** 3), 'pre-4332-relocate');
  assert.equal(classifyStorageRelocate(220 * 1024 ** 3), 'post-4332-relocate');
  assert.equal(classifyStorageRelocate(null), 'unknown');

  const preProbe = parseReadOnlyProbeOutput(RAW_PROBE_PRE_RELOCATE, {
    transport: 'ssh-adb',
    target: 'gad:adb-LXYMQR720265220',
    observedAt: '2026-12-15T00:00:00.000Z',
  });
  assert.equal(preProbe.storageData.relocateClass, 'pre-4332-relocate');
  assert.equal(preProbe.vulkan.ready, true);
  assert.equal(preProbe.os.cpuFlags.zen3PlusSimdReady, true);
  assert.equal(preProbe.murakumoPackage.installed, true);
  assert.equal(preProbe.murakumoPackage.hasInternetPermission, false);
  assert.equal(preProbe.murakumoPackage.compliant, true);

  // Pre-relocate 16 GiB /data can hold Qwen3-8B (4.68 GiB + 1.5 GiB headroom < 14.67 GiB free)
  const pre8b = evaluatePreflight(preProbe, { modelId: 'qwen3-8b-q4_k_m' });
  assert.equal(pre8b.eligibleNow, true);
  assert.equal(pre8b.requiresRelocate4332, false);
  assert.equal(pre8b.storageClass, 'pre-4332-relocate');

  // Pre-relocate 16 GiB /data CANNOT hold 20 GiB Qwen4-35B-A3B -> clearly surfaces 4332-relocate requirement
  const pre20g = evaluatePreflight(preProbe, { modelGiB: 20 });
  assert.equal(pre20g.eligibleNow, false);
  assert.equal(pre20g.requiresRelocate4332, true);
  assert.equal(pre20g.storageClass, 'pre-4332-relocate');

  // Post-relocate ~220 GiB /data resolves the disk block
  const postProbe = parseReadOnlyProbeOutput(RAW_PROBE_POST_RELOCATE, {
    transport: 'ssh-adb',
    target: 'gad:adb-LXYMQR720265220',
    observedAt: '2026-12-15T00:00:00.000Z',
  });
  assert.equal(postProbe.storageData.relocateClass, 'post-4332-relocate');
  const post14b = evaluatePreflight(postProbe, { modelId: 'qwen3-14b-q4_k_m' });
  assert.equal(post14b.eligibleNow, true);
  assert.equal(post14b.requiresRelocate4332, false);

  // Full OSDK VALIDATE_ONLY -> VALIDATE_AND_EXECUTE flow on preflight
  let calls = 0;
  const valOnly = await runOrchestrator({
    action: 'preflight',
    mode: 'VALIDATE_ONLY',
    sshHost: 'gad',
    adbSerial: 'adb-LXYMQR720265220',
    runner: {
      exec: () => {
        calls += 1;
        return RAW_PROBE_PRE_RELOCATE;
      },
    },
  });
  assert.equal(valOnly.validation.valid, true);
  assert.equal(valOnly.execution.executed, false);
  assert.equal(calls, 0);

  const valExec = await runOrchestrator({
    action: 'preflight',
    mode: 'VALIDATE_AND_EXECUTE',
    sshHost: 'gad',
    adbSerial: 'adb-LXYMQR720265220',
    modelGiB: 20,
    runner: {
      exec: () => {
        calls += 1;
        return RAW_PROBE_PRE_RELOCATE;
      },
    },
  });
  assert.equal(valExec.execution.executed, true);
  assert.equal(valExec.execution.readOnly, true);
  assert.equal(calls, 1);
  assert.equal(valExec.phiBoundary.deviceMurakumoNoInternet, true);
  assert.ok(valExec.validation.warnings.some((w) => w.includes('Pre-4332-relocate')));
});

test('device package audit fails closed if live device reports INTERNET on network.awai.murakumo', async () => {
  const badDump = `
    versionCode=1001 minSdk=35 targetSdk=37
    versionName=0.1.1
    requested permissions:
      android.permission.INTERNET
      network.awai.permission.INFERENCE_BROKER
    install permissions:
  `;
  const parsed = parseDeviceMurakumoAudit(badDump);
  assert.equal(parsed.installed, true);
  assert.equal(parsed.hasInternetPermission, true);
  assert.equal(parsed.compliant, false);

  const probe = parseReadOnlyProbeOutput(
    RAW_PROBE_PRE_RELOCATE.replace('    requested permissions:\n', '    requested permissions:\n      android.permission.INTERNET\n'),
    { transport: 'injected', target: 'synthetic-bad' },
  );
  const receipt = await runOrchestrator({
    action: 'probe',
    mode: 'VALIDATE_AND_EXECUTE',
    probeOverride: probe,
  });
  assert.equal(receipt.validation.valid, false);
  assert.equal(receipt.phiBoundary.deviceMurakumoNoInternet, false);
  assert.equal(receipt.phiBoundary.phiDataIsolationVerified, false);
});

test('health-check verifies live loopback signed usage-reporter.mts and refuses non-loopback engine URLs', async () => {
  const badEngine = await runOrchestrator({
    action: 'health-check',
    mode: 'VALIDATE_ONLY',
    engineUrl: 'http://192.168.1.35:18787',
  });
  assert.equal(badEngine.validation.valid, false);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-hc-'));
  try {
    const pubKey = initReporter(root, '7735hs-mq', { kind: '7735hs-awai-os' });
    const { server, port } = await serveUsage(root, 0, {
      log: () => {},
      deps: {
        now: () => 1796900000000,
        cpuSampleDelayMs: 0,
        readText: (p) =>
          p === '/proc/meminfo' ? 'MemTotal: 23834864 kB\nMemAvailable: 20905912 kB\n' : null,
        exists: (p) => p === '/dev/dri/renderD128' || p === '/vendor/lib64/hw/vulkan.radeon.so',
        runCmd: () => null,
      },
    });
    try {
      const okReceipt = await runOrchestrator({
        action: 'health-check',
        mode: 'VALIDATE_AND_EXECUTE',
        usageUrl: `http://127.0.0.1:${port}`,
        deviceId: '7735hs-mq',
        deviceKind: '7735hs-awai-os',
        pinnedKey: pubKey,
      });
      assert.equal(okReceipt.validation.valid, true);
      assert.equal(okReceipt.execution.executed, true);
      const summary = okReceipt.execution.result as { usageStatus: string };
      assert.equal(summary.usageStatus, 'verified');

      // Wrong pinned key fails verification fail-closed
      const badKeyReceipt = await runOrchestrator({
        action: 'health-check',
        mode: 'VALIDATE_AND_EXECUTE',
        usageUrl: `http://127.0.0.1:${port}`,
        deviceId: '7735hs-mq',
        deviceKind: '7735hs-awai-os',
        pinnedKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      });
      assert.equal(badKeyReceipt.validation.valid, false);
      const badSummary = badKeyReceipt.execution.result as { usageStatus: string; usageVerifyReason: string };
      assert.equal(badSummary.usageStatus, 'unverified');
      assert.equal(badSummary.usageVerifyReason, 'key-not-pinned');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
