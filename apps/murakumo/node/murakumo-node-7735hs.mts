#!/usr/bin/env node
// Awai OS 7735HS Murakumo Node Orchestrator — OSDK VALIDATE_ONLY -> VALIDATE_AND_EXECUTE (AWAI-4366).
//
// Typed Node 24+ .mts controller for Awai OS (Android 17 x86_64 on AMD Ryzen 7 7735HS)
// Murakumo Node admission, read-only probing, preflight gating, opt-in PHI-isolated serve
// planning, and loopback health/signature verification.
//
// Strictly enforces the PHI / Green-Cross security boundary:
//   - Verifies `network.awai.murakumo` retains ZERO `android.permission.INTERNET` (source manifest
//     and live Android device package dump).
//   - Isolates fleet node serving to an opt-in authenticated boundary: loopback `llama-server`
//     (127.0.0.1) + read-only signed `usage-reporter.mts` + ADB-forward loopback or opt-in
//     allowlisted Lab-LAN bearer-authenticated bridge, egress OFF by default, zero PHI app data.
//   - Classifies `/data` partition layout: pre-4332-relocate (16 GiB) vs post-4332-relocate (~220 GiB).
//   - Strictly read-only against physical 7735HS devices: NEVER mutates device state or host `/`.
//
// Usage:
//   node apps/murakumo/node/murakumo-node-7735hs.mts <probe|preflight|serve-plan|health-check>
//       [--mode VALIDATE_ONLY|VALIDATE_AND_EXECUTE]
//       [--ssh-host gad] [--adb-serial SERIAL]
//       [--model-id qwen3-8b-q4_k_m | --model-gib 20]
//       [--bridge-mode adb-forward-loopback|lab-lan-bearer]
//       [--bridge-bind 127.0.0.1 | --bridge-bind 192.168.1.35 --bearer-token-file /path/to/token]
//       [--engine-url http://127.0.0.1:18787] [--usage-url http://127.0.0.1:18790]
//       [--device-id 7735hs-mq] [--pinned-key BASE64URL] [--json]

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyReport } from '../client/usage-report.js';
import {
  PROFILE_ID as BUILD_PROFILE_ID,
  QWEN4_MIN_LLAMA_CPP_COMMIT,
  VULKAN_RENDER_NODE,
  VULKAN_RUNTIME_PATH,
} from '../scripts/build-native-7735hs.mts';
import {
  DEFAULT_CATALOG_FILE,
  isLoopbackUrl,
  parseCpuinfoModelName,
  parseDfBytes,
  parseDrmGpuBusyPercent,
  parseProcMeminfo,
  parseProcStatCpuLine,
  USAGE_ROUTE,
} from './usage-reporter.mts';

export const OSDK_SCHEMA = 'awai.murakumo.node-7735hs.osdk.v1' as const;
export const ACTIONS = ['probe', 'preflight', 'serve-plan', 'health-check'] as const;
export const OSDK_MODES = ['VALIDATE_ONLY', 'VALIDATE_AND_EXECUTE'] as const;
export const BRIDGE_MODES = ['adb-forward-loopback', 'lab-lan-bearer'] as const;

export type OrchestratorAction = (typeof ACTIONS)[number];
export type OsdkMode = (typeof OSDK_MODES)[number];
export type BridgeAuthMode = (typeof BRIDGE_MODES)[number];
export type StorageRelocateClass =
  | 'pre-4332-relocate'
  | 'intermediate-resized'
  | 'post-4332-relocate'
  | 'unknown';

export interface ValidationCheck {
  id: string;
  passed: boolean;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface ManifestPhiAudit {
  manifestPath: string;
  exists: boolean;
  hasInternetPermission: boolean;
  hasAllowBackupFalse: boolean;
  compliant: boolean;
  violations: string[];
}

export interface DeviceMurakumoAudit {
  installed: boolean;
  versionCode: number | null;
  versionName: string | null;
  requestedPermissions: string[];
  hasInternetPermission: boolean;
  compliant: boolean;
}

export interface BridgeBoundaryConfig {
  engineHost: string;
  enginePort: number;
  usageHost: string;
  usagePort: number;
  bridgeAuthMode: BridgeAuthMode;
  bridgeBindHost: string;
  bridgePort: number;
  bearerTokenFile: string | null;
  egressPolicy: 'off' | 'on';
  nodeRootDir: string;
  modelDir: string;
}

export interface ProbeSnapshot {
  transport: 'ssh-adb' | 'adb' | 'local' | 'injected';
  target: string;
  observedAt: string;
  os: {
    model: string | null;
    abi: string | null;
    androidRelease: string | null;
    cpuModel: string | null;
    cpuFlags: {
      avx: boolean;
      avx2: boolean;
      fma: boolean;
      f16c: boolean;
      zen3PlusSimdReady: boolean;
    };
  };
  ram: {
    totalBytes: number | null;
    usedBytes: number | null;
    availableBytes: number | null;
    totalGiB: number | null;
    availableGiB: number | null;
    unifiedBudgetBytes: number | null;
    unifiedBudgetGiB: number | null;
  };
  vulkan: {
    renderNodePath: typeof VULKAN_RENDER_NODE;
    renderNodePresent: boolean;
    driverPath: typeof VULKAN_RUNTIME_PATH;
    driverPresent: boolean;
    gpuBusyPercent: number | null;
    ready: boolean;
  };
  storageData: {
    totalBytes: number | null;
    freeBytes: number | null;
    totalGiB: number | null;
    freeGiB: number | null;
    relocateClass: StorageRelocateClass;
  };
  murakumoPackage: DeviceMurakumoAudit;
}

export interface ModelEligibility {
  id: string;
  sizeGiB: number;
  estimatedRamGiB: number;
  fitsRam: boolean;
  fitsDiskNow: boolean;
  requiresRelocate4332: boolean;
  requiresQwen4EngineUpgrade: boolean;
  eligibleNow: boolean;
}

export interface PreflightAssessment {
  requestedModel: {
    id: string;
    sizeGiB: number;
    diskHeadroomGiB: number;
    requiredDiskGiB: number;
    estimatedRamGiB: number;
  };
  eligibleNow: boolean;
  requiresRelocate4332: boolean;
  storageClass: StorageRelocateClass;
  vulkanReady: boolean;
  simdReady: boolean;
  catalogMatrix: ModelEligibility[];
}

export interface ServePlanArtifact {
  profile: typeof BUILD_PROFILE_ID;
  readOnlyDeviceMutation: false;
  requiresOwnerForDeviceDeployment: true;
  requiresOwnerForRelocate4332: boolean;
  phiIsolation: {
    murakumoAppPackage: 'network.awai.murakumo';
    murakumoAppInternetPermission: 'none';
    fleetServingIsolatedFromPhiUid: true;
    egressPolicy: 'off';
    bridgeAuthMode: BridgeAuthMode;
  };
  loopbackEngine: {
    bind: string;
    port: number;
    vulkanGpuLayers: number;
    commandTemplate: string[];
  };
  usageReporter: {
    bind: string;
    port: number;
    route: typeof USAGE_ROUTE;
    commandTemplate: string[];
  };
  bridge: {
    mode: BridgeAuthMode;
    bind: string;
    port: number;
    adbForwardCommands: string[];
    bearerTokenFile: string | null;
  };
}

export interface HealthCheckSummary {
  engineUrl: string | null;
  engineStatus: 'healthy' | 'loading' | 'unreachable' | 'skipped' | 'rejected';
  engineModelPath: string | null;
  engineContext: number | null;
  usageUrl: string | null;
  usageStatus: 'verified' | 'reachable-unpinned' | 'unverified' | 'unreachable' | 'skipped' | 'rejected';
  usageVerifyReason: string | null;
}

export interface OsdkActionReceipt<T = unknown> {
  schema: typeof OSDK_SCHEMA;
  action: OrchestratorAction;
  mode: OsdkMode;
  validation: {
    valid: boolean;
    checks: ValidationCheck[];
    errors: string[];
    warnings: string[];
  };
  phiBoundary: {
    manifestAudit: ManifestPhiAudit;
    deviceMurakumoNoInternet: boolean | null;
    egressPolicy: 'off' | 'on';
    bridgeAuthMode: BridgeAuthMode;
    phiDataIsolationVerified: boolean;
  };
  execution: {
    executed: boolean;
    readOnly: true;
    result: T | null;
  };
}

export interface CommandRunner {
  exec: (cmd: string, args: readonly string[]) => string;
}

export interface OrchestratorOptions {
  action: OrchestratorAction;
  mode?: OsdkMode;
  repoRoot?: string;
  sshHost?: string;
  adbSerial?: string;
  modelId?: string;
  modelGiB?: number;
  diskHeadroomGiB?: number;
  contextTokens?: number;
  bridge?: Partial<BridgeBoundaryConfig>;
  engineUrl?: string;
  usageUrl?: string;
  deviceId?: string;
  pinnedKey?: string;
  deviceKind?: 'mac' | 'android' | '7735hs-awai-os' | '7735hs-linux';
  probeOverride?: ProbeSnapshot;
  runner?: CommandRunner;
  fetchImpl?: typeof fetch;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(HERE, '../../..');
const GIB = 1024 ** 3;
const OVERHEAD_BYTES = 322122547; // ~0.3 GiB compute buffers (matches manager.cljc)

const FORBIDDEN_PHI_PATH_PREFIXES: readonly string[] = [
  '/data/data/network.itonami.karute',
  '/data/user/0/network.itonami.karute',
  '/data/user_de/0/network.itonami.karute',
  '/data/data/network.awai.murakumo',
  '/data/user/0/network.awai.murakumo',
  '/data/user_de/0/network.awai.murakumo',
  '/storage/emulated/0/Android/data/network.itonami.karute',
  '/storage/emulated/0/Android/data/network.awai.murakumo',
];

const ALLOWLISTED_LAB_LAN_RE =
  /^(?:127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})$/;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function defaultBridgeConfig(overrides: Partial<BridgeBoundaryConfig> = {}): BridgeBoundaryConfig {
  const mode: BridgeAuthMode = overrides.bridgeAuthMode ?? 'adb-forward-loopback';
  return {
    engineHost: overrides.engineHost ?? '127.0.0.1',
    enginePort: overrides.enginePort ?? 18787,
    usageHost: overrides.usageHost ?? '127.0.0.1',
    usagePort: overrides.usagePort ?? 18790,
    bridgeAuthMode: mode,
    bridgeBindHost: overrides.bridgeBindHost ?? '127.0.0.1',
    bridgePort: overrides.bridgePort ?? 18791,
    bearerTokenFile: overrides.bearerTokenFile ?? null,
    egressPolicy: overrides.egressPolicy ?? 'off',
    nodeRootDir: overrides.nodeRootDir ?? '/data/local/tmp/murakumo-node',
    modelDir: overrides.modelDir ?? '/data/local/tmp/murakumo-node/models',
  };
}

// ---------------------------------------------------------------------------
// PHI / Green-Cross Boundary Audits

export function inspectMurakumoManifestPhiBoundary(repoRoot: string = DEFAULT_REPO_ROOT): ManifestPhiAudit {
  const manifestPath = path.join(
    repoRoot,
    'apps/murakumo/src-tauri/gen/android/app/src/main/AndroidManifest.xml',
  );
  if (!fs.existsSync(manifestPath)) {
    return {
      manifestPath,
      exists: false,
      hasInternetPermission: true,
      hasAllowBackupFalse: false,
      compliant: false,
      violations: ['missing apps/murakumo AndroidManifest.xml'],
    };
  }
  const xml = fs.readFileSync(manifestPath, 'utf8');
  const hasInternet =
    /<uses-permission(?:-sdk-23)?\s+[^>]*android:name="android\.permission\.INTERNET"/i.test(xml) ||
    /tools:node="(?:merge|replace)"[^>]*INTERNET|INTERNET[^>]*tools:node/i.test(xml);
  const hasAllowBackupFalse = /android:allowBackup\s*=\s*"false"/.test(xml);
  const violations: string[] = [];
  if (hasInternet) {
    violations.push('network.awai.murakumo AndroidManifest.xml must NEVER declare android.permission.INTERNET');
  }
  if (!hasAllowBackupFalse) {
    violations.push('network.awai.murakumo AndroidManifest.xml must keep android:allowBackup="false"');
  }
  return {
    manifestPath,
    exists: true,
    hasInternetPermission: hasInternet,
    hasAllowBackupFalse,
    compliant: violations.length === 0,
    violations,
  };
}

export function parseDeviceMurakumoAudit(dumpsysText: string | null | undefined): DeviceMurakumoAudit {
  const text = dumpsysText ?? '';
  if (!text.trim() || /Unable to find package:/i.test(text)) {
    return {
      installed: false,
      versionCode: null,
      versionName: null,
      requestedPermissions: [],
      hasInternetPermission: false,
      compliant: true,
    };
  }

  const vcMatch = text.match(/versionCode=(\d+)/);
  const vnMatch = text.match(/versionName=([^\s]+)/);
  const requested: string[] = [];

  const reqStart = text.indexOf('requested permissions:');
  if (reqStart >= 0) {
    const after = text.slice(reqStart).split(/\r?\n/).slice(1);
    for (const line of after) {
      if (/^\s*(?:install permissions:|runtime permissions:|User \d+:|Queries:|dexopt)/i.test(line)) {
        break;
      }
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (/^[a-zA-Z0-9_.-]+(?::|$)/.test(trimmed)) {
        requested.push(trimmed.split(':')[0]!.trim());
      }
    }
  }

  const hasInternet = requested.includes('android.permission.INTERNET');
  return {
    installed: true,
    versionCode: vcMatch ? Number.parseInt(vcMatch[1]!, 10) : null,
    versionName: vnMatch?.[1] ?? null,
    requestedPermissions: requested,
    hasInternetPermission: hasInternet,
    compliant: !hasInternet,
  };
}

export function isForbiddenPhiPath(candidatePath: string): boolean {
  const normalized = path.posix.normalize(candidatePath);
  return FORBIDDEN_PHI_PATH_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

export function validateBridgeBoundary(cfg: BridgeBoundaryConfig): ValidationCheck[] {
  const checks: ValidationCheck[] = [];

  checks.push({
    id: 'bridge.engine-loopback',
    passed: cfg.engineHost === '127.0.0.1' && cfg.enginePort >= 1024 && cfg.enginePort <= 65535,
    severity: 'error',
    message:
      cfg.engineHost === '127.0.0.1'
        ? `llama-server restricted to loopback 127.0.0.1:${cfg.enginePort}`
        : `llama-server must bind 127.0.0.1 only (got ${cfg.engineHost})`,
  });

  checks.push({
    id: 'bridge.usage-loopback',
    passed: cfg.usageHost === '127.0.0.1' && cfg.usagePort >= 1024 && cfg.usagePort <= 65535,
    severity: 'error',
    message:
      cfg.usageHost === '127.0.0.1'
        ? `usage-reporter restricted to loopback 127.0.0.1:${cfg.usagePort}`
        : `usage-reporter must bind 127.0.0.1 only (got ${cfg.usageHost})`,
  });

  checks.push({
    id: 'bridge.egress-off',
    passed: cfg.egressPolicy === 'off',
    severity: 'error',
    message:
      cfg.egressPolicy === 'off'
        ? 'Green-Cross egress policy is OFF by default'
        : 'egressPolicy must remain "off" for PHI-safe Murakumo Node serving',
  });

  const phiIsolated = !isForbiddenPhiPath(cfg.nodeRootDir) && !isForbiddenPhiPath(cfg.modelDir);
  checks.push({
    id: 'bridge.phi-path-isolation',
    passed: phiIsolated,
    severity: 'error',
    message: phiIsolated
      ? `Node root (${cfg.nodeRootDir}) and model dir (${cfg.modelDir}) isolated from PHI app data`
      : 'Node root/model directory must NEVER reference karute or network.awai.murakumo private PHI data directories',
  });

  if (cfg.bridgeAuthMode === 'adb-forward-loopback') {
    const ok = cfg.bridgeBindHost === '127.0.0.1';
    checks.push({
      id: 'bridge.auth-boundary',
      passed: ok,
      severity: 'error',
      message: ok
        ? `Opt-in bridge uses ADB-forward loopback boundary on 127.0.0.1:${cfg.bridgePort}`
        : `adb-forward-loopback mode requires bridgeBindHost=127.0.0.1 (got ${cfg.bridgeBindHost})`,
    });
  } else if (cfg.bridgeAuthMode === 'lab-lan-bearer') {
    const validLan =
      cfg.bridgeBindHost !== '0.0.0.0' &&
      cfg.bridgeBindHost !== '::' &&
      ALLOWLISTED_LAB_LAN_RE.test(cfg.bridgeBindHost);
    const hasTokenFile = Boolean(cfg.bearerTokenFile && cfg.bearerTokenFile.trim().length > 0);
    const ok = validLan && hasTokenFile;
    checks.push({
      id: 'bridge.auth-boundary',
      passed: ok,
      severity: 'error',
      message: ok
        ? `Opt-in Lab-LAN bridge bound to allowlisted ${cfg.bridgeBindHost}:${cfg.bridgePort} with bearer token file`
        : 'lab-lan-bearer mode requires a non-wildcard RFC1918/CGNAT interface IP AND --bearer-token-file (never inline tokens)',
    });
  } else {
    checks.push({
      id: 'bridge.auth-boundary',
      passed: false,
      severity: 'error',
      message: `Unsupported bridgeAuthMode: ${String(cfg.bridgeAuthMode)}`,
    });
  }

  return checks;
}

// ---------------------------------------------------------------------------
// Read-only 7735HS device probe & parser

const READONLY_DEVICE_PROBE_SCRIPT = [
  'echo "===MEMINFO==="; head -n 8 /proc/meminfo 2>/dev/null || true',
  'echo "===STAT==="; head -n 1 /proc/stat 2>/dev/null || true',
  'echo "===CPUINFO==="; grep -m1 "^model name" /proc/cpuinfo 2>/dev/null || true; grep -m1 "^flags" /proc/cpuinfo 2>/dev/null || true',
  'echo "===RENDER==="; [ -e /dev/dri/renderD128 ] && echo PRESENT || echo MISSING',
  'echo "===VULKAN==="; [ -f /vendor/lib64/hw/vulkan.radeon.so ] && echo PRESENT || echo MISSING',
  'echo "===GPUBUSY==="; cat /sys/class/drm/card0/device/gpu_busy_percent 2>/dev/null || echo UNREADABLE',
  'echo "===DFDATA==="; df -k /data 2>/dev/null || true',
  'echo "===PROPS==="; echo "model=$(getprop ro.product.model 2>/dev/null)"; echo "abi=$(getprop ro.product.cpu.abi 2>/dev/null)"; echo "release=$(getprop ro.build.version.release 2>/dev/null)"',
  'echo "===MURAKUMO==="; dumpsys package network.awai.murakumo 2>/dev/null | grep -A 25 -E "versionCode=|requested permissions:" | head -n 40 || true',
].join('; ');

export function classifyStorageRelocate(totalBytes: number | null): StorageRelocateClass {
  if (totalBytes === null || totalBytes <= 0) return 'unknown';
  const totalGiB = totalBytes / GIB;
  if (totalGiB < 32) return 'pre-4332-relocate';
  if (totalGiB >= 100) return 'post-4332-relocate';
  return 'intermediate-resized';
}

export function computeUnifiedBudgetBytes(totalRamBytes: number | null): number | null {
  if (totalRamBytes === null || totalRamBytes <= 0) return null;
  const twoThirdsGiB = Math.floor((totalRamBytes * 2) / 3 / GIB);
  return twoThirdsGiB > 0 ? twoThirdsGiB * GIB : null;
}

export function parseReadOnlyProbeOutput(
  raw: string,
  meta: { transport: ProbeSnapshot['transport']; target: string; observedAt?: string },
): ProbeSnapshot {
  const section = (name: string): string => {
    const marker = `===${name}===`;
    const start = raw.indexOf(marker);
    if (start < 0) return '';
    const after = raw.slice(start + marker.length).replace(/^\r?\n/, '');
    const nextIdx = after.search(/^===[A-Z]+===$/m);
    return (nextIdx >= 0 ? after.slice(0, nextIdx) : after).trim();
  };

  const meminfo = parseProcMeminfo(section('MEMINFO'));
  const availableBytes =
    meminfo.total !== null && meminfo.used !== null ? Math.max(0, meminfo.total - meminfo.used) : null;
  const unifiedBudgetBytes = computeUnifiedBudgetBytes(meminfo.total);

  const cpuinfoText = section('CPUINFO');
  const cpuModel = parseCpuinfoModelName(cpuinfoText);
  const flagsLine = cpuinfoText.match(/^flags\s*:\s*(.+)$/m)?.[1] ?? '';
  const flagSet = new Set(flagsLine.trim().split(/\s+/).filter(Boolean));
  const avx = flagSet.has('avx');
  const avx2 = flagSet.has('avx2');
  const fma = flagSet.has('fma');
  const f16c = flagSet.has('f16c');

  const renderPresent = section('RENDER').split(/\r?\n/)[0]?.trim() === 'PRESENT';
  const driverPresent = section('VULKAN').split(/\r?\n/)[0]?.trim() === 'PRESENT';
  const gpuBusyRaw = section('GPUBUSY');
  const gpuBusyPercent = gpuBusyRaw === 'UNREADABLE' ? null : parseDrmGpuBusyPercent(gpuBusyRaw);

  const df = parseDfBytes(section('DFDATA'));
  const propsText = section('PROPS');
  const propOf = (k: string): string | null => {
    const m = propsText.match(new RegExp(`^${k}=(.*)$`, 'm'));
    const v = m?.[1]?.trim();
    return v ? v : null;
  };

  // Sanity parse /proc/stat line so we verify it is readable
  void parseProcStatCpuLine(section('STAT'));

  const murakumoPackage = parseDeviceMurakumoAudit(section('MURAKUMO'));

  return {
    transport: meta.transport,
    target: meta.target,
    observedAt: meta.observedAt ?? new Date().toISOString(),
    os: {
      model: propOf('model'),
      abi: propOf('abi'),
      androidRelease: propOf('release'),
      cpuModel,
      cpuFlags: {
        avx,
        avx2,
        fma,
        f16c,
        zen3PlusSimdReady: avx && avx2 && fma && f16c,
      },
    },
    ram: {
      totalBytes: meminfo.total,
      usedBytes: meminfo.used,
      availableBytes,
      totalGiB: meminfo.total !== null ? round2(meminfo.total / GIB) : null,
      availableGiB: availableBytes !== null ? round2(availableBytes / GIB) : null,
      unifiedBudgetBytes,
      unifiedBudgetGiB: unifiedBudgetBytes !== null ? round2(unifiedBudgetBytes / GIB) : null,
    },
    vulkan: {
      renderNodePath: VULKAN_RENDER_NODE,
      renderNodePresent: renderPresent,
      driverPath: VULKAN_RUNTIME_PATH,
      driverPresent,
      gpuBusyPercent,
      ready: renderPresent && driverPresent,
    },
    storageData: {
      totalBytes: df?.total ?? null,
      freeBytes: df?.free ?? null,
      totalGiB: df ? round2(df.total / GIB) : null,
      freeGiB: df ? round2(df.free / GIB) : null,
      relocateClass: classifyStorageRelocate(df?.total ?? null),
    },
    murakumoPackage,
  };
}

const DEFAULT_RUNNER: CommandRunner = {
  exec: (cmd, args) =>
    execFileSync(cmd, [...args], {
      encoding: 'utf8',
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
};

function shellSingleQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function probeDeviceReadOnly(options: {
  sshHost?: string;
  adbSerial?: string;
  runner?: CommandRunner;
}): ProbeSnapshot {
  const runner = options.runner ?? DEFAULT_RUNNER;

  if (options.sshHost && options.adbSerial) {
    const remoteCmd = `adb -s ${shellSingleQuote(options.adbSerial)} shell ${shellSingleQuote(READONLY_DEVICE_PROBE_SCRIPT)}`;
    const out = runner.exec('ssh', [
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=8',
      options.sshHost,
      remoteCmd,
    ]);
    return parseReadOnlyProbeOutput(out, {
      transport: 'ssh-adb',
      target: `${options.sshHost}:${options.adbSerial}`,
    });
  }

  if (options.adbSerial) {
    const out = runner.exec('adb', ['-s', options.adbSerial, 'shell', READONLY_DEVICE_PROBE_SCRIPT]);
    return parseReadOnlyProbeOutput(out, {
      transport: 'adb',
      target: options.adbSerial,
    });
  }

  // Local read-only inspection (no shell execution; reads procfs/sysfs directly when available)
  const readOpt = (p: string): string => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return '';
    }
  };
  let dfOut = '';
  try {
    dfOut = runner.exec('df', ['-k', fs.existsSync('/data') ? '/data' : '/']);
  } catch {
    dfOut = '';
  }
  const synthetic = [
    '===MEMINFO===',
    readOpt('/proc/meminfo'),
    '===STAT===',
    readOpt('/proc/stat').split(/\r?\n/)[0] ?? '',
    '===CPUINFO===',
    readOpt('/proc/cpuinfo')
      .split(/\r?\n/)
      .filter((l) => /^model name|^flags/.test(l))
      .slice(0, 2)
      .join('\n'),
    '===RENDER===',
    fs.existsSync(VULKAN_RENDER_NODE) ? 'PRESENT' : 'MISSING',
    '===VULKAN===',
    fs.existsSync(VULKAN_RUNTIME_PATH) ? 'PRESENT' : 'MISSING',
    '===GPUBUSY===',
    readOpt('/sys/class/drm/card0/device/gpu_busy_percent') || 'UNREADABLE',
    '===DFDATA===',
    dfOut,
    '===PROPS===',
    `model=${process.platform}`,
    `abi=${process.arch === 'x64' ? 'x86_64' : process.arch}`,
    'release=',
    '===MURAKUMO===',
  ].join('\n');

  return parseReadOnlyProbeOutput(synthetic, {
    transport: 'local',
    target: 'local-host',
  });
}

// ---------------------------------------------------------------------------
// Preflight evaluation (RAM, Vulkan, /data pre/post 4332-relocate)

interface CatalogModelRow {
  id: string;
  bytes: number;
  layers: number;
  'kv-heads': number;
  'head-dim': number;
}

function estimateModelRamBytes(m: CatalogModelRow, contextTokens: number): number {
  const kvPerToken = 2 * m.layers * m['kv-heads'] * m['head-dim'] * 2;
  return m.bytes + kvPerToken * contextTokens + OVERHEAD_BYTES;
}

export function evaluatePreflight(
  probe: ProbeSnapshot,
  options: {
    repoRoot?: string;
    modelId?: string;
    modelGiB?: number;
    diskHeadroomGiB?: number;
    contextTokens?: number;
  } = {},
): PreflightAssessment {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const catalogPath = path.join(repoRoot, 'apps/murakumo/catalog.json');
  const catalog = fs.existsSync(catalogPath)
    ? (JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as { models: CatalogModelRow[] }).models
    : (JSON.parse(fs.readFileSync(DEFAULT_CATALOG_FILE, 'utf8')) as { models: CatalogModelRow[] }).models;

  const contextTokens = options.contextTokens ?? 4096;
  const diskHeadroomGiB = options.diskHeadroomGiB ?? 1.5;

  const freeGiB = probe.storageData.freeGiB;
  const budgetBytes = probe.ram.unifiedBudgetBytes;

  const catalogMatrix: ModelEligibility[] = catalog.map((m) => {
    const sizeGiB = round2(m.bytes / GIB);
    const estRamBytes = estimateModelRamBytes(m, contextTokens);
    const estimatedRamGiB = round2(estRamBytes / GIB);
    const fitsRam = budgetBytes !== null && estRamBytes <= budgetBytes;
    const fitsDiskNow = freeGiB !== null && freeGiB >= sizeGiB + diskHeadroomGiB;
    const requiresRelocate4332 = !fitsDiskNow && probe.storageData.relocateClass === 'pre-4332-relocate';
    return {
      id: m.id,
      sizeGiB,
      estimatedRamGiB,
      fitsRam,
      fitsDiskNow,
      requiresRelocate4332,
      requiresQwen4EngineUpgrade: false,
      eligibleNow: fitsRam && fitsDiskNow && probe.vulkan.ready,
    };
  });

  // Include reference Qwen4-35B-A3B row (requires post-4332-relocate + llama.cpp >= 74e7f446)
  const qwen4RefSizeGiB = 20.0;
  const qwen4RefRamGiB = 21.5;
  const qwen4FitsDisk = freeGiB !== null && freeGiB >= qwen4RefSizeGiB + diskHeadroomGiB;
  const qwen4FitsRam = probe.ram.totalGiB !== null && probe.ram.totalGiB >= 22.0 && (budgetBytes ?? 0) >= 15 * GIB;
  catalogMatrix.push({
    id: 'qwen4-35b-a3b-q4-reference',
    sizeGiB: qwen4RefSizeGiB,
    estimatedRamGiB: qwen4RefRamGiB,
    fitsRam: qwen4FitsRam,
    fitsDiskNow: qwen4FitsDisk,
    requiresRelocate4332: !qwen4FitsDisk && probe.storageData.relocateClass === 'pre-4332-relocate',
    requiresQwen4EngineUpgrade: true,
    eligibleNow: false, // Requires llama.cpp >= 74e7f446 build + post-4332-relocate /data
  });

  let reqId: string;
  let reqSizeGiB: number;
  let reqRamGiB: number;

  if (options.modelGiB !== undefined) {
    reqId = options.modelId ?? `custom-${options.modelGiB}gib`;
    reqSizeGiB = round2(options.modelGiB);
    reqRamGiB = round2(options.modelGiB + 1.0);
  } else {
    const targetId = options.modelId ?? 'qwen3-8b-q4_k_m';
    const found = catalogMatrix.find((m) => m.id === targetId);
    if (!found) {
      throw new Error(`unknown model-id: ${targetId}`);
    }
    reqId = found.id;
    reqSizeGiB = found.sizeGiB;
    reqRamGiB = found.estimatedRamGiB;
  }

  const requiredDiskGiB = round2(reqSizeGiB + diskHeadroomGiB);
  const fitsDisk = freeGiB !== null && freeGiB >= requiredDiskGiB;
  const fitsRam = probe.ram.unifiedBudgetGiB !== null && reqRamGiB <= probe.ram.unifiedBudgetGiB;
  const requiresRelocate4332 = !fitsDisk && probe.storageData.relocateClass === 'pre-4332-relocate';

  return {
    requestedModel: {
      id: reqId,
      sizeGiB: reqSizeGiB,
      diskHeadroomGiB,
      requiredDiskGiB,
      estimatedRamGiB: reqRamGiB,
    },
    eligibleNow: fitsDisk && fitsRam && probe.vulkan.ready && probe.murakumoPackage.compliant,
    requiresRelocate4332,
    storageClass: probe.storageData.relocateClass,
    vulkanReady: probe.vulkan.ready,
    simdReady: probe.os.cpuFlags.zen3PlusSimdReady,
    catalogMatrix,
  };
}

// ---------------------------------------------------------------------------
// Serve plan builder

export function buildServePlan(
  cfg: BridgeBoundaryConfig,
  preflight?: PreflightAssessment | null,
  adbSerial?: string,
): ServePlanArtifact {
  const serialArgs = adbSerial ? ['-s', adbSerial] : [];
  const adbForwardCommands =
    cfg.bridgeAuthMode === 'adb-forward-loopback'
      ? [
          ['adb', ...serialArgs, 'forward', `tcp:${cfg.bridgePort}`, `tcp:${cfg.enginePort}`].join(' '),
          ['adb', ...serialArgs, 'forward', `tcp:${cfg.usagePort}`, `tcp:${cfg.usagePort}`].join(' '),
        ]
      : [];

  return {
    profile: BUILD_PROFILE_ID,
    readOnlyDeviceMutation: false,
    requiresOwnerForDeviceDeployment: true,
    requiresOwnerForRelocate4332: Boolean(preflight?.requiresRelocate4332),
    phiIsolation: {
      murakumoAppPackage: 'network.awai.murakumo',
      murakumoAppInternetPermission: 'none',
      fleetServingIsolatedFromPhiUid: true,
      egressPolicy: 'off',
      bridgeAuthMode: cfg.bridgeAuthMode,
    },
    loopbackEngine: {
      bind: cfg.engineHost,
      port: cfg.enginePort,
      vulkanGpuLayers: 99,
      commandTemplate: [
        `${cfg.nodeRootDir}/bin/llama-server`,
        '--host',
        cfg.engineHost,
        '--port',
        String(cfg.enginePort),
        '--model',
        `${cfg.modelDir}/<model>.gguf`,
        '--ctx-size',
        '4096',
        '-ngl',
        '99',
        '--no-webui',
      ],
    },
    usageReporter: {
      bind: cfg.usageHost,
      port: cfg.usagePort,
      route: USAGE_ROUTE,
      commandTemplate: [
        'node',
        'apps/murakumo/node/usage-reporter.mts',
        'serve',
        `${cfg.nodeRootDir}/reporter`,
        String(cfg.usagePort),
      ],
    },
    bridge: {
      mode: cfg.bridgeAuthMode,
      bind: cfg.bridgeBindHost,
      port: cfg.bridgePort,
      adbForwardCommands,
      bearerTokenFile: cfg.bearerTokenFile,
    },
  };
}

// ---------------------------------------------------------------------------
// Read-only health check

export async function runHealthCheck(options: {
  engineUrl?: string;
  usageUrl?: string;
  deviceId?: string;
  deviceKind?: 'mac' | 'android' | '7735hs-awai-os' | '7735hs-linux';
  pinnedKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<HealthCheckSummary> {
  const fetchFn = options.fetchImpl ?? fetch;

  let engineStatus: HealthCheckSummary['engineStatus'] = 'skipped';
  let engineModelPath: string | null = null;
  let engineContext: number | null = null;

  if (options.engineUrl) {
    if (!isLoopbackUrl(options.engineUrl)) {
      engineStatus = 'rejected';
    } else {
      const base = options.engineUrl.replace(/\/$/, '');
      try {
        const healthRes = await fetchFn(`${base}/health`, { signal: AbortSignal.timeout(2000) });
        if (healthRes.status === 503) {
          engineStatus = 'loading';
        } else if (healthRes.ok) {
          engineStatus = 'healthy';
          const propsRes = await fetchFn(`${base}/props`, { signal: AbortSignal.timeout(2000) });
          if (propsRes.ok) {
            const props = (await propsRes.json()) as {
              model_path?: unknown;
              n_ctx?: unknown;
              default_generation_settings?: { n_ctx?: unknown };
            };
            engineModelPath = typeof props.model_path === 'string' ? props.model_path : null;
            const rawCtx = props.default_generation_settings?.n_ctx ?? props.n_ctx;
            engineContext = typeof rawCtx === 'number' && Number.isSafeInteger(rawCtx) ? rawCtx : null;
          }
        } else {
          engineStatus = 'unreachable';
        }
      } catch {
        engineStatus = 'unreachable';
      }
    }
  }

  let usageStatus: HealthCheckSummary['usageStatus'] = 'skipped';
  let usageVerifyReason: string | null = null;

  if (options.usageUrl) {
    const isHttps = options.usageUrl.startsWith('https://');
    if (!isLoopbackUrl(options.usageUrl) && !isHttps) {
      usageStatus = 'rejected';
      usageVerifyReason = 'usage-url-must-be-loopback-or-https';
    } else {
      const base = options.usageUrl.replace(/\/$/, '');
      try {
        const res = await fetchFn(`${base}${USAGE_ROUTE}`, { signal: AbortSignal.timeout(2000) });
        if (!res.ok) {
          usageStatus = 'unreachable';
          usageVerifyReason = `http-${res.status}`;
        } else {
          const body = await res.json();
          if (options.pinnedKey && options.deviceId) {
            const verified = await verifyReport(body, {
              id: options.deviceId,
              kind: options.deviceKind ?? '7735hs-awai-os',
              key: options.pinnedKey,
            });
            if (verified.ok) {
              usageStatus = 'verified';
            } else {
              usageStatus = 'unverified';
              usageVerifyReason = verified.reason;
            }
          } else {
            usageStatus = 'reachable-unpinned';
          }
        }
      } catch {
        usageStatus = 'unreachable';
        usageVerifyReason = 'network-error';
      }
    }
  }

  return {
    engineUrl: options.engineUrl ?? null,
    engineStatus,
    engineModelPath,
    engineContext,
    usageUrl: options.usageUrl ?? null,
    usageStatus,
    usageVerifyReason,
  };
}

// ---------------------------------------------------------------------------
// Top-level OSDK orchestrator (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE)

export async function runOrchestrator(options: OrchestratorOptions): Promise<OsdkActionReceipt> {
  const mode: OsdkMode = options.mode ?? 'VALIDATE_ONLY';
  if (!(ACTIONS as readonly string[]).includes(options.action)) {
    throw new Error(`unsupported action: ${String(options.action)}`);
  }
  if (!(OSDK_MODES as readonly string[]).includes(mode)) {
    throw new Error(`unsupported OSDK mode: ${String(mode)}`);
  }

  const repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const bridgeCfg = defaultBridgeConfig(options.bridge);
  const checks: ValidationCheck[] = [];

  // 1. Always audit source AndroidManifest.xml PHI boundary fail-closed
  const manifestAudit = inspectMurakumoManifestPhiBoundary(repoRoot);
  checks.push({
    id: 'phi.manifest-no-internet',
    passed: manifestAudit.compliant,
    severity: 'error',
    message: manifestAudit.compliant
      ? 'apps/murakumo AndroidManifest.xml retains zero android.permission.INTERNET and allowBackup="false"'
      : manifestAudit.violations.join('; '),
  });

  // 2. Always validate opt-in bridge & PHI path isolation
  checks.push(...validateBridgeBoundary(bridgeCfg));

  // 3. Validate health-check URLs in VALIDATE_ONLY before touching network
  if (options.action === 'health-check') {
    if (options.engineUrl) {
      const ok = isLoopbackUrl(options.engineUrl);
      checks.push({
        id: 'health.engine-loopback',
        passed: ok,
        severity: 'error',
        message: ok
          ? `Engine URL ${options.engineUrl} is strictly loopback`
          : `Engine URL must be http://127.0.0.1:PORT (got ${options.engineUrl})`,
      });
    }
    if (options.usageUrl) {
      const ok = isLoopbackUrl(options.usageUrl) || options.usageUrl.startsWith('https://');
      checks.push({
        id: 'health.usage-url',
        passed: ok,
        severity: 'error',
        message: ok
          ? `Usage reporter URL ${options.usageUrl} uses loopback or authenticated HTTPS`
          : `Usage reporter URL must be loopback HTTP or HTTPS (got ${options.usageUrl})`,
      });
    }
  }

  const preExecutionErrors = checks.filter((c) => !c.passed && c.severity === 'error').map((c) => c.message);
  let deviceNoInternet: boolean | null = null;
  let result: unknown = null;
  let executed = false;

  if (mode === 'VALIDATE_AND_EXECUTE' && preExecutionErrors.length === 0) {
    executed = true;

    if (options.action === 'probe') {
      const probe =
        options.probeOverride ??
        probeDeviceReadOnly({
          sshHost: options.sshHost,
          adbSerial: options.adbSerial,
          runner: options.runner,
        });
      deviceNoInternet = !probe.murakumoPackage.hasInternetPermission;
      checks.push({
        id: 'phi.device-murakumo-no-internet',
        passed: probe.murakumoPackage.compliant,
        severity: 'error',
        message: probe.murakumoPackage.compliant
          ? 'Device package network.awai.murakumo has zero android.permission.INTERNET'
          : 'VIOLATION: device package network.awai.murakumo requests android.permission.INTERNET',
      });
      result = probe;
    } else if (options.action === 'preflight') {
      const probe =
        options.probeOverride ??
        probeDeviceReadOnly({
          sshHost: options.sshHost,
          adbSerial: options.adbSerial,
          runner: options.runner,
        });
      deviceNoInternet = !probe.murakumoPackage.hasInternetPermission;
      const assessment = evaluatePreflight(probe, {
        repoRoot,
        modelId: options.modelId,
        modelGiB: options.modelGiB,
        diskHeadroomGiB: options.diskHeadroomGiB,
        contextTokens: options.contextTokens,
      });

      checks.push({
        id: 'phi.device-murakumo-no-internet',
        passed: probe.murakumoPackage.compliant,
        severity: 'error',
        message: probe.murakumoPackage.compliant
          ? 'Device package network.awai.murakumo has zero android.permission.INTERNET'
          : 'VIOLATION: device package network.awai.murakumo requests android.permission.INTERNET',
      });
      checks.push({
        id: 'hw.vulkan-radeon',
        passed: probe.vulkan.ready,
        severity: 'error',
        message: probe.vulkan.ready
          ? `Vulkan ready (${VULKAN_RENDER_NODE} + ${VULKAN_RUNTIME_PATH})`
          : `Vulkan incomplete: renderD128=${probe.vulkan.renderNodePresent}, vulkan.radeon.so=${probe.vulkan.driverPresent}`,
      });
      checks.push({
        id: 'hw.zen3-simd',
        passed: probe.os.cpuFlags.zen3PlusSimdReady,
        severity: 'warning',
        message: probe.os.cpuFlags.zen3PlusSimdReady
          ? 'CPU flags confirm AVX/AVX2/FMA/F16C (Zen 3+ 7735HS)'
          : `CPU flags incomplete for x86_64-7735hs-vulkan: ${JSON.stringify(probe.os.cpuFlags)}`,
      });
      checks.push({
        id: 'storage.data-partition',
        passed: !assessment.requiresRelocate4332 && (probe.storageData.freeGiB ?? 0) >= assessment.requestedModel.requiredDiskGiB,
        severity: assessment.requiresRelocate4332 ? 'warning' : 'error',
        message: assessment.requiresRelocate4332
          ? `Pre-4332-relocate /data (${probe.storageData.totalGiB} GiB total, ${probe.storageData.freeGiB} GiB free) cannot hold ${assessment.requestedModel.id} (needs ${assessment.requestedModel.requiredDiskGiB} GiB); 4332-relocate (~220 GiB /data) required`
          : `/data (${probe.storageData.relocateClass}: ${probe.storageData.freeGiB} GiB free / ${probe.storageData.totalGiB} GiB total) vs requested ${assessment.requestedModel.id} (${assessment.requestedModel.requiredDiskGiB} GiB needed)`,
      });
      checks.push({
        id: 'ram.unified-budget',
        passed:
          probe.ram.unifiedBudgetGiB !== null &&
          assessment.requestedModel.estimatedRamGiB <= probe.ram.unifiedBudgetGiB,
        severity: 'warning',
        message: `RAM total=${probe.ram.totalGiB} GiB, unified budget=${probe.ram.unifiedBudgetGiB} GiB, requested estimate=${assessment.requestedModel.estimatedRamGiB} GiB`,
      });
      checks.push({
        id: 'engine.qwen4-prerequisite',
        passed: true,
        severity: 'info',
        message: `Qwen4 models require llama.cpp >= ${QWEN4_MIN_LLAMA_CPP_COMMIT} built via apps/murakumo/scripts/build-native-7735hs.mts`,
      });

      result = { probe, preflight: assessment };
    } else if (options.action === 'serve-plan') {
      let preflight: PreflightAssessment | null = null;
      if (options.probeOverride || options.adbSerial) {
        const probe =
          options.probeOverride ??
          probeDeviceReadOnly({
            sshHost: options.sshHost,
            adbSerial: options.adbSerial,
            runner: options.runner,
          });
        deviceNoInternet = !probe.murakumoPackage.hasInternetPermission;
        checks.push({
          id: 'phi.device-murakumo-no-internet',
          passed: probe.murakumoPackage.compliant,
          severity: 'error',
          message: probe.murakumoPackage.compliant
            ? 'Device package network.awai.murakumo has zero android.permission.INTERNET'
            : 'VIOLATION: device package network.awai.murakumo requests android.permission.INTERNET',
        });
        preflight = evaluatePreflight(probe, {
          repoRoot,
          modelId: options.modelId,
          modelGiB: options.modelGiB,
          diskHeadroomGiB: options.diskHeadroomGiB,
          contextTokens: options.contextTokens,
        });
      }
      if (checks.every((c) => c.passed || c.severity !== 'error')) {
        result = buildServePlan(bridgeCfg, preflight, options.adbSerial);
      } else {
        executed = false;
      }
    } else if (options.action === 'health-check') {
      const health = await runHealthCheck({
        engineUrl: options.engineUrl,
        usageUrl: options.usageUrl,
        deviceId: options.deviceId,
        deviceKind: options.deviceKind,
        pinnedKey: options.pinnedKey,
        fetchImpl: options.fetchImpl,
      });
      if (health.usageStatus === 'unverified') {
        checks.push({
          id: 'health.usage-signature',
          passed: false,
          severity: 'error',
          message: `Usage report failed Ed25519 verification: ${health.usageVerifyReason}`,
        });
      }
      result = health;
    }
  }

  const errors = checks.filter((c) => !c.passed && c.severity === 'error').map((c) => c.message);
  const warnings = checks.filter((c) => !c.passed && c.severity === 'warning').map((c) => c.message);

  return {
    schema: OSDK_SCHEMA,
    action: options.action,
    mode,
    validation: {
      valid: errors.length === 0,
      checks,
      errors,
      warnings,
    },
    phiBoundary: {
      manifestAudit,
      deviceMurakumoNoInternet: deviceNoInternet,
      egressPolicy: bridgeCfg.egressPolicy,
      bridgeAuthMode: bridgeCfg.bridgeAuthMode,
      phiDataIsolationVerified:
        manifestAudit.compliant &&
        (deviceNoInternet === null || deviceNoInternet) &&
        !isForbiddenPhiPath(bridgeCfg.nodeRootDir) &&
        !isForbiddenPhiPath(bridgeCfg.modelDir),
    },
    execution: {
      executed,
      readOnly: true,
      result,
    },
  };
}

// ---------------------------------------------------------------------------
// CLI entry

function parseCliArgs(argv: readonly string[]): OrchestratorOptions {
  const [actionRaw, ...rest] = argv;
  if (!actionRaw || !(ACTIONS as readonly string[]).includes(actionRaw)) {
    throw new Error(`usage: murakumo-node-7735hs.mts <${ACTIONS.join('|')}> [options]`);
  }
  const opts: OrchestratorOptions = {
    action: actionRaw as OrchestratorAction,
    bridge: {},
  };

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === '--json') continue;
    const next = rest[i + 1];
    if (next === undefined) throw new Error(`missing value for ${arg}`);
    i += 1;

    if (arg === '--mode') opts.mode = next as OsdkMode;
    else if (arg === '--repo-root') opts.repoRoot = next;
    else if (arg === '--ssh-host') opts.sshHost = next;
    else if (arg === '--adb-serial') opts.adbSerial = next;
    else if (arg === '--model-id') opts.modelId = next;
    else if (arg === '--model-gib') opts.modelGiB = Number.parseFloat(next);
    else if (arg === '--disk-headroom-gib') opts.diskHeadroomGiB = Number.parseFloat(next);
    else if (arg === '--context-tokens') opts.contextTokens = Number.parseInt(next, 10);
    else if (arg === '--bridge-mode') opts.bridge!.bridgeAuthMode = next as BridgeAuthMode;
    else if (arg === '--bridge-bind') opts.bridge!.bridgeBindHost = next;
    else if (arg === '--bridge-port') opts.bridge!.bridgePort = Number.parseInt(next, 10);
    else if (arg === '--bearer-token-file') opts.bridge!.bearerTokenFile = next;
    else if (arg === '--engine-host') opts.bridge!.engineHost = next;
    else if (arg === '--engine-port') opts.bridge!.enginePort = Number.parseInt(next, 10);
    else if (arg === '--usage-port') opts.bridge!.usagePort = Number.parseInt(next, 10);
    else if (arg === '--egress-policy') opts.bridge!.egressPolicy = next as 'off' | 'on';
    else if (arg === '--node-root') opts.bridge!.nodeRootDir = next;
    else if (arg === '--model-dir') opts.bridge!.modelDir = next;
    else if (arg === '--engine-url') opts.engineUrl = next;
    else if (arg === '--usage-url') opts.usageUrl = next;
    else if (arg === '--device-id') opts.deviceId = next;
    else if (arg === '--pinned-key') opts.pinnedKey = next;
    else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runOrchestrator(parseCliArgs(process.argv.slice(2)))
    .then((receipt) => {
      process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
      if (!receipt.validation.valid) {
        process.exitCode = 1;
      }
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${msg}\n`);
      process.exit(2);
    });
}
