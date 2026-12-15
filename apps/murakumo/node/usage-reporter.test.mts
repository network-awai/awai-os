// Unit tests for cross-platform Murakumo node usage reporter (AWAI-3377 / AWAI-4366).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { devicesProblems } from '../client/devices-contract.js';
import { verifyReport } from '../client/usage-report.js';
import {
  collectEngineState,
  computeLinuxCpuPercent,
  detectVulkan7735hs,
  generateSignedReport,
  initReporter,
  isLoopbackUrl,
  loadConfig,
  loadPrivateKey,
  measureUsage,
  parseCpuinfoModelName,
  parseDfBytes,
  parseDrmGpuBusyPercent,
  parseMacCpuPercent,
  parseMacGpuPercent,
  parseMacVmUsedBytes,
  parseProcMeminfo,
  parseProcStatCpuLine,
  REPORT_SCHEMA,
  serveUsage,
  USAGE_ROUTE,
  USAGE_SCHEMA,
} from './usage-reporter.mts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, '../test/fixtures/node');
const REPORTER_SCRIPT = path.join(HERE, 'usage-reporter.mts');

const SAMPLE_MEMINFO_7735HS = `MemTotal:       23834864 kB
MemFree:        18551024 kB
MemAvailable:   20905912 kB
Buffers:           99044 kB
Cached:          2423820 kB
SwapCached:            0 kB
`;

const SAMPLE_STAT_1 = `cpu  39101 3109 187238 543540068 4737 33824 77059 0 0 0
cpu0 2358 121 10532 33974804 232 1287 3315 0 0 0
`;

// +250 busy (user+sys), +750 idle => 25% busy
const SAMPLE_STAT_2 = `cpu  39301 3109 187288 543540818 4737 33824 77059 0 0 0
cpu0 2358 121 10532 33974804 232 1287 3315 0 0 0
`;

const SAMPLE_DF_ANDROID_16G = `Filesystem       1K-blocks   Used Available Use% Mounted on
/dev/block/dm-12  16337788 101480  15381064   1% /storage/emulated/0/Android/obb
`;

const SAMPLE_DF_WRAPPED = `Filesystem 1K-blocks Used Available Use% Mounted on
/dev/block/by-name/userdata_relocated_220g
 230686720 1048576 229638144 1% /data
`;

const SAMPLE_CPUINFO_7735HS = `processor\t: 0
vendor_id\t: AuthenticAMD
model name\t: AMD Ryzen 7 7735HS with Radeon Graphics
flags\t\t: fpu vme avx avx2 fma f16c
`;

test('macOS parsers match existing usage-reporter.cljs fixtures exactly', () => {
  const readFx = (name: string) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
  assert.equal(parseMacVmUsedBytes(readFx('vm_stat.txt')), 6687244288);
  assert.equal(parseMacCpuPercent(readFx('top.txt')), 5);
  assert.equal(parseMacGpuPercent(readFx('ioreg.txt')), 12);
  assert.deepEqual(parseDfBytes(readFx('df.txt')), {
    free: 161881120768,
    total: 245107195904,
  });

  // Missing / absent metrics remain null (unknown, never 0)
  assert.equal(parseMacVmUsedBytes(readFx('top-none.txt')), null);
  assert.equal(parseMacCpuPercent(readFx('top-none.txt')), null);
  assert.equal(parseMacGpuPercent(readFx('ioreg-none.txt')), null);
  assert.equal(parseDfBytes(readFx('top-none.txt')), null);
});

test('7735HS Linux/Awai OS parsers handle /proc/meminfo, /proc/stat, drm gpu_busy_percent, cpuinfo, and df -k', () => {
  const mem = parseProcMeminfo(SAMPLE_MEMINFO_7735HS);
  assert.equal(mem.total, 23834864 * 1024);
  assert.equal(mem.used, (23834864 - 20905912) * 1024);
  assert.deepEqual(parseProcMeminfo(''), { total: null, used: null });
  assert.deepEqual(parseProcMeminfo('MemTotal: 1000 kB\n'), { total: 1024000, used: null });

  const s1 = parseProcStatCpuLine(SAMPLE_STAT_1);
  assert.ok(s1 !== null && s1.total > 0 && s1.idle > 0);
  assert.equal(computeLinuxCpuPercent(SAMPLE_STAT_1, SAMPLE_STAT_2), 25);
  assert.equal(computeLinuxCpuPercent(SAMPLE_STAT_1, SAMPLE_STAT_1), null);
  assert.equal(computeLinuxCpuPercent(SAMPLE_STAT_1, null), null);

  assert.equal(parseDrmGpuBusyPercent('0\n'), 0);
  assert.equal(parseDrmGpuBusyPercent('67\n'), 67);
  assert.equal(parseDrmGpuBusyPercent('100'), 100);
  assert.equal(parseDrmGpuBusyPercent('101'), null);
  assert.equal(parseDrmGpuBusyPercent('Permission denied'), null);
  assert.equal(parseDrmGpuBusyPercent(null), null);

  assert.equal(parseCpuinfoModelName(SAMPLE_CPUINFO_7735HS), 'AMD Ryzen 7 7735HS with Radeon Graphics');
  assert.equal(parseCpuinfoModelName(''), null);

  assert.deepEqual(parseDfBytes(SAMPLE_DF_ANDROID_16G), {
    free: 15381064 * 1024,
    total: 16337788 * 1024,
  });
  assert.deepEqual(parseDfBytes(SAMPLE_DF_WRAPPED), {
    free: 229638144 * 1024,
    total: 230686720 * 1024,
  });
});

test('detectVulkan7735hs verifies /dev/dri/renderD128 and RADV driver for Awai OS and Linux', () => {
  const awaiReady = detectVulkan7735hs(
    '7735hs-awai-os',
    (p) => p === '/dev/dri/renderD128' || p === '/vendor/lib64/hw/vulkan.radeon.so',
  );
  assert.deepEqual(awaiReady, {
    'render-node': true,
    driver: '/vendor/lib64/hw/vulkan.radeon.so',
    ready: true,
  });

  const awaiNoDriver = detectVulkan7735hs('7735hs-awai-os', (p) => p === '/dev/dri/renderD128');
  assert.equal(awaiNoDriver['render-node'], true);
  assert.equal(awaiNoDriver.driver, null);
  assert.equal(awaiNoDriver.ready, false);

  const linuxReady = detectVulkan7735hs(
    '7735hs-linux',
    (p) => p === '/dev/dri/renderD128' || p === '/usr/share/vulkan/icd.d/radeon_icd.x86_64.json',
  );
  assert.deepEqual(linuxReady, {
    'render-node': true,
    driver: '/usr/share/vulkan/icd.d/radeon_icd.x86_64.json',
    ready: true,
  });
});

test('isLoopbackUrl strictly allows only http://127.0.0.1:PORT', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:18787'), true);
  assert.equal(isLoopbackUrl('http://127.0.0.1:8080/'), true);
  assert.equal(isLoopbackUrl('http://10.0.0.2:18787'), false);
  assert.equal(isLoopbackUrl('http://0.0.0.0:18787'), false);
  assert.equal(isLoopbackUrl('https://127.0.0.1:18787'), false);
  assert.equal(isLoopbackUrl('http://127.0.0.1:18787/v1'), false);
  assert.equal(isLoopbackUrl('http://127.0.0.1:18787/?x=1'), false);
  assert.equal(isLoopbackUrl('http://localhost:18787'), false);
});

test('signed 7735hs-awai-os report verifies against client/usage-report.js and devices-contract.js', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-7735hs-node-'));
  try {
    const pubKey = initReporter(root, '7735hs-mq', {
      kind: '7735hs-awai-os',
      upstream: 'http://127.0.0.1:18787',
    });
    assert.equal(fs.statSync(path.join(root, 'usage-key.pem')).mode & 0o777, 0o600);

    // Must refuse non-loopback upstream
    assert.throws(() => initReporter(root, '7735hs-mq', { upstream: 'http://192.168.1.10:18787' }));

    let statCalls = 0;
    const report = await generateSignedReport(root, {
      now: () => 1796900000000,
      cpuSampleDelayMs: 0,
      readText: (p) => {
        if (p === '/proc/meminfo') return SAMPLE_MEMINFO_7735HS;
        if (p === '/proc/stat') return statCalls++ === 0 ? SAMPLE_STAT_1 : SAMPLE_STAT_2;
        if (p === '/sys/class/drm/card0/device/gpu_busy_percent') return null; // SELinux EACCES -> unknown
        if (p === '/proc/cpuinfo') return SAMPLE_CPUINFO_7735HS;
        return null;
      },
      exists: (p) => p === '/dev/dri/renderD128' || p === '/vendor/lib64/hw/vulkan.radeon.so',
      runCmd: (cmd, args) => {
        if (cmd === 'df' && args[0] === '-k') return SAMPLE_DF_ANDROID_16G;
        return null;
      },
      fetchJson: async (url) => {
        if (url.endsWith('/health')) return { status: 'ok' };
        if (url.endsWith('/props')) {
          return { model_path: '/data/local/tmp/Qwen3-8B-Q4_K_M.gguf', default_generation_settings: { n_ctx: 4096 } };
        }
        if (url.endsWith('/slots')) return [{ id: 0, is_processing: false }];
        return null;
      },
    });

    assert.equal(report.schema, REPORT_SCHEMA);
    const device = {
      id: '7735hs-mq',
      kind: '7735hs-awai-os',
      origin: 'https://7735hs-mq.tail110d8b.ts.net:8443',
      key: pubKey,
    };
    assert.deepEqual(devicesProblems([device]), []);

    const verified = await verifyReport(report, device);
    assert.equal(verified.ok, true);
    assert.equal(verified.usage.schema, USAGE_SCHEMA);
    assert.equal(verified.usage.device, '7735hs-mq');
    assert.equal(verified.usage.kind, '7735hs-awai-os');
    assert.equal(verified.usage['model-name'], 'AMD Ryzen 7 7735HS with Radeon Graphics');
    assert.equal(verified.usage['cpu-percent'], 25);
    assert.equal(verified.usage['gpu-percent'], null);
    assert.equal(verified.usage.ram.total, 23834864 * 1024);
    assert.equal(verified.usage.disk.free, 15381064 * 1024);
    assert.equal(verified.usage.engine, 'serving');
    assert.deepEqual(verified.usage.loaded, {
      model: 'unrecognized',
      context: 4096,
      state: 'idle',
      'since-ms': 1796900000000,
    });
    assert.deepEqual(verified.usage.vulkan, {
      'render-node': true,
      driver: '/vendor/lib64/hw/vulkan.radeon.so',
      ready: true,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('collectEngineState handles not-configured, none, loading (503), and catalog-pinned busy model', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-engine-'));
  try {
    assert.deepEqual(await collectEngineState(root, { upstream: null, models: [] }), {
      engine: 'not-configured',
      loaded: null,
    });

    assert.deepEqual(
      await collectEngineState(
        root,
        { upstream: 'http://127.0.0.1:18787', models: [] },
        { fetchJson: async () => null },
      ),
      { engine: 'none', loaded: null },
    );

    assert.deepEqual(
      await collectEngineState(
        root,
        { upstream: 'http://127.0.0.1:18787', models: [] },
        { fetchJson: async () => ({ httpStatus: 503 }) },
      ),
      { engine: 'loading', loaded: null },
    );

    const modelPath = '/models/Qwen3-8B-Q4_K_M.gguf';
    const serving = await collectEngineState(
      root,
      {
        upstream: 'http://127.0.0.1:18787',
        models: [{ id: 'qwen3-8b-q4_k_m', path: modelPath, size: 5027783488, 'mtime-ms': 1700000000000 }],
      },
      {
        now: () => 1796900012345,
        stat: (p) => (p === modelPath ? { size: 5027783488, mtimeMs: 1700000000000 } : null),
        fetchJson: async (url) => {
          if (url.endsWith('/health')) return { status: 'ok' };
          if (url.endsWith('/props')) return { model_path: modelPath, n_ctx: 8192 };
          if (url.endsWith('/slots')) return [{ id: 0, is_processing: true }];
          return null;
        },
      },
    );
    assert.deepEqual(serving, {
      engine: 'serving',
      loaded: {
        model: 'qwen3-8b-q4_k_m',
        context: 8192,
        state: 'busy',
        'since-ms': 1796900012345,
      },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('read-only loopback HTTP server enforces CORS allowlist, 2s throttle, method/path guards, and zero-PHI logs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-serve-'));
  let nowMs = 1796900000000;
  let measureCount = 0;
  const logs: string[] = [];

  try {
    const pubKey = initReporter(root, '7735hs-mq', {
      kind: '7735hs-awai-os',
      origins: ['https://tauri.localhost'],
    });

    const { server, port } = await serveUsage(root, 0, {
      throttleMs: 2000,
      log: (line) => logs.push(line),
      deps: {
        now: () => nowMs,
        cpuSampleDelayMs: 0,
        readText: (p) => {
          if (p === '/proc/meminfo') {
            measureCount += 1;
            return SAMPLE_MEMINFO_7735HS;
          }
          if (p === '/proc/stat') return SAMPLE_STAT_1;
          if (p === '/proc/cpuinfo') return SAMPLE_CPUINFO_7735HS;
          return null;
        },
        exists: (p) => p === '/dev/dri/renderD128' || p === '/vendor/lib64/hw/vulkan.radeon.so',
        runCmd: (cmd) => (cmd === 'df' ? SAMPLE_DF_ANDROID_16G : null),
      },
    });

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      assert.equal(addr.address, '127.0.0.1');

      const base = `http://127.0.0.1:${port}`;

      // 1. Allowed origin GET
      const r1 = await fetch(`${base}${USAGE_ROUTE}`, {
        headers: { origin: 'https://tauri.localhost', 'x-secret': 'never-log-me' },
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get('access-control-allow-origin'), 'https://tauri.localhost');
      assert.equal(r1.headers.get('vary'), 'Origin');
      assert.equal(r1.headers.get('cache-control'), 'no-store');
      assert.equal(r1.headers.get('x-content-type-options'), 'nosniff');
      const body1 = await r1.json();
      const v1 = await verifyReport(body1, { id: '7735hs-mq', kind: '7735hs-awai-os', key: pubKey });
      assert.equal(v1.ok, true);
      assert.equal(measureCount, 1);

      // 2. Within 2s throttle window -> cached, no new measurement; disallowed origin gets no CORS
      nowMs += 500;
      const r2 = await fetch(`${base}${USAGE_ROUTE}`, {
        headers: { origin: 'https://evil.example' },
      });
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get('access-control-allow-origin'), null);
      assert.equal(measureCount, 1);

      // 3. Past 2s throttle window -> fresh measurement
      nowMs += 2000;
      const r3 = await fetch(`${base}${USAGE_ROUTE}`);
      assert.equal(r3.status, 200);
      assert.equal(measureCount, 2);

      // 4. OPTIONS preflight for allowed origin
      const rOpt = await fetch(`${base}${USAGE_ROUTE}`, {
        method: 'OPTIONS',
        headers: { origin: 'https://tauri.localhost' },
      });
      assert.equal(rOpt.status, 204);
      assert.equal(rOpt.headers.get('access-control-allow-methods'), 'GET');

      // 5. POST refused with 405
      const rPost = await fetch(`${base}${USAGE_ROUTE}`, { method: 'POST', body: 'patient-phi-text' });
      assert.equal(rPost.status, 405);
      assert.equal(rPost.headers.get('allow'), 'GET');

      // 6. Unknown path refused with 404
      const r404 = await fetch(`${base}/v1/other`);
      assert.equal(r404.status, 404);

      // 7. Logs contain strictly timestamp, method, path, status — zero headers, body, or PHI
      assert.equal(logs.length, 6);
      for (const line of logs) {
        assert.match(line, /^\d{4}-\d{2}-\d{2}T\S+ (?:GET|OPTIONS|POST) \/\S* \d{3}$/);
        assert.doesNotMatch(line, /never-log-me|patient-phi-text|evil\.example|tauri\.localhost/);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI selftest runs for mac fixtures and measureUsage supports mac config', async () => {
  const out = JSON.parse(
    execFileSync(
      process.execPath,
      [
        REPORTER_SCRIPT,
        'selftest',
        '--kind',
        'mac',
        path.join(FIXTURES, 'vm_stat.txt'),
        path.join(FIXTURES, 'top.txt'),
        path.join(FIXTURES, 'ioreg.txt'),
        path.join(FIXTURES, 'df.txt'),
      ],
      { encoding: 'utf8' },
    ),
  );
  assert.deepEqual(out, {
    'ram-used': 6687244288,
    cpu: 5,
    gpu: 12,
    disk: { free: 161881120768, total: 245107195904 },
  });

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murakumo-mac-'));
  try {
    initReporter(root, 'benjamin', { kind: 'mac' });
    const cfg = loadConfig(root);
    const key = loadPrivateKey(root);
    assert.ok(key);
    const usage = await measureUsage(root, cfg, {
      now: () => 1796900000000,
      runCmd: (cmd, args) => {
        if (cmd === 'sysctl' && args[1] === 'hw.memsize') return '17179869184\n';
        if (cmd === 'sysctl' && args[1] === 'hw.model') return 'Mac16,10\n';
        if (cmd === 'vm_stat') return fs.readFileSync(path.join(FIXTURES, 'vm_stat.txt'), 'utf8');
        if (cmd === 'top') return fs.readFileSync(path.join(FIXTURES, 'top.txt'), 'utf8');
        if (cmd === 'ioreg') return fs.readFileSync(path.join(FIXTURES, 'ioreg.txt'), 'utf8');
        if (cmd === 'df') return fs.readFileSync(path.join(FIXTURES, 'df.txt'), 'utf8');
        return null;
      },
    });
    assert.equal(usage.kind, 'mac');
    assert.equal(usage['model-name'], 'Mac16,10');
    assert.equal(usage.ram.total, 17179869184);
    assert.equal(usage.ram.used, 6687244288);
    assert.equal(usage['cpu-percent'], 5);
    assert.equal(usage['gpu-percent'], 12);
    assert.equal('vulkan' in usage, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
