#!/usr/bin/env node
// Cross-platform Murakumo node usage reporter (AWAI-3377 / AWAI-4366).
//
// Typed Node 24+ .mts implementation compatible with the `awai.murakumo.device-usage-report.v1`
// Ed25519 signature contract (`awai.murakumo.device-usage-report.v1\n<payload>`).
//
// Supports:
//   - kind: "mac"            (sysctl, vm_stat, top, ioreg IOAccelerator, df -k)
//   - kind: "7735hs-awai-os" (/proc/meminfo, /proc/stat, drm gpu_busy_percent, /dev/dri/renderD128
//                             + /vendor/lib64/hw/vulkan.radeon.so, df -k)
//   - kind: "7735hs-linux"   (/proc/meminfo, /proc/stat, drm gpu_busy_percent, /dev/dri/renderD128
//                             + Mesa RADV ICD/SO, df -k)
//
// Strictly read-only: binds 127.0.0.1 only, accepts no request body, never loads a model or starts
// inference, throttles measurements to once per 2s, enforces CORS allowlist, and emits zero PHI or
// secrets into payloads or logs.
//
// Usage:
//   node usage-reporter.mts init ROOT DEVICE [--kind mac|7735hs-awai-os|7735hs-linux]
//       [--upstream http://127.0.0.1:PORT] [--model ID=PATH]... [--origin ORIGIN]... [--catalog PATH]
//   node usage-reporter.mts public-key ROOT
//   node usage-reporter.mts report ROOT
//   node usage-reporter.mts serve ROOT PORT
//   node usage-reporter.mts selftest --kind mac VM TOP IOREG DF
//   node usage-reporter.mts selftest --kind 7735hs-awai-os MEMINFO STAT1 STAT2 GPU DF

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const REPORT_SCHEMA = 'awai.murakumo.device-usage-report.v1' as const;
export const USAGE_SCHEMA = 'awai.murakumo.device-usage.v1' as const;
export const USAGE_ROUTE = '/v1/murakumo/usage' as const;
export const THROTTLE_MS = 2000;
export const MAX_REPORT_BYTES = 16384;
export const DEFAULT_ORIGINS: readonly string[] = ['https://tauri.localhost'];
export const SUPPORTED_NODE_KINDS = ['mac', '7735hs-awai-os', '7735hs-linux'] as const;

export type NodeKind = (typeof SUPPORTED_NODE_KINDS)[number];
export type EngineStatus = 'serving' | 'loading' | 'none' | 'not-configured' | 'unknown';

export interface PinnedModelEntry {
  id: string;
  path: string;
  size: number;
  'mtime-ms': number;
}

export interface ReporterConfig {
  device: string;
  kind?: NodeKind;
  upstream: string | null;
  models: PinnedModelEntry[];
  origins: string[];
}

export interface LoadedModelUsage {
  model: string;
  context: number;
  state: 'idle' | 'busy';
  'since-ms': number;
}

export interface VulkanSnapshot {
  'render-node': boolean;
  driver: string | null;
  ready: boolean;
}

export interface DeviceUsageSnapshot {
  schema: typeof USAGE_SCHEMA;
  device: string;
  kind: NodeKind;
  'model-name': string | null;
  'observed-at-ms': number;
  ram: { total: number | null; used: number | null };
  'cpu-percent': number | null;
  'gpu-percent': number | null;
  disk: { free: number | null; total: number | null };
  engine: EngineStatus;
  loaded: LoadedModelUsage | null;
  vulkan?: VulkanSnapshot;
}

export interface SignedUsageReport {
  schema: typeof REPORT_SCHEMA;
  payload: string;
  key: string;
  signature: string;
}

export interface CatalogModel {
  id: string;
  bytes: number;
  sha256: string;
}

export interface CatalogDocument {
  schema: string;
  models: CatalogModel[];
}

export interface MeasureDeps {
  now?: () => number;
  runCmd?: (cmd: string, args: readonly string[]) => string | null;
  readText?: (filePath: string) => string | null;
  exists?: (filePath: string) => boolean;
  stat?: (filePath: string) => { size: number; mtimeMs: number } | null;
  fetchJson?: (url: string) => Promise<unknown>;
  cpuSampleDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  diskPath?: string;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CATALOG_FILE = path.resolve(HERE, '..', 'catalog.json');
const DEVICE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

const LINUX_RADV_DRIVERS: readonly string[] = [
  '/usr/share/vulkan/icd.d/radeon_icd.x86_64.json',
  '/usr/lib/x86_64-linux-gnu/libvulkan_radeon.so',
  '/usr/lib64/libvulkan_radeon.so',
  '/usr/lib/libvulkan_radeon.so',
];
const AWAI_OS_RADV_DRIVER = '/vendor/lib64/hw/vulkan.radeon.so';
const RENDER_NODE_PATH = '/dev/dri/renderD128';
const DRM_GPU_BUSY_CANDIDATES: readonly string[] = [
  '/sys/class/drm/card0/device/gpu_busy_percent',
  '/sys/class/drm/card1/device/gpu_busy_percent',
];

function safeInt(s: string | undefined | null): number | null {
  if (s == null) return null;
  const trimmed = s.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(n) ? n : null;
}

function clampPercent(x: number | null | undefined): number | null {
  if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  return Math.max(0, Math.min(100, Math.round(x)));
}

export function isSupportedNodeKind(value: unknown): value is NodeKind {
  return typeof value === 'string' && (SUPPORTED_NODE_KINDS as readonly string[]).includes(value);
}

export function detectDefaultNodeKind(
  platform: string = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): NodeKind {
  if (platform === 'darwin') return 'mac';
  if (exists('/system/build.prop') || exists(AWAI_OS_RADV_DRIVER)) {
    return '7735hs-awai-os';
  }
  return '7735hs-linux';
}

// ---------------------------------------------------------------------------
// Pure parsers (macOS + Linux / Awai OS 7735HS + df)

/**
 * macOS `vm_stat`: memory in use as Activity Monitor counts it
 * (anonymous - purgeable + wired + compressed). Returns null if any field is missing.
 */
export function parseMacVmUsedBytes(text: string | null | undefined): number | null {
  const src = text ?? '';
  const pageMatch = src.match(/page size of (\d+) bytes/);
  const page = safeInt(pageMatch?.[1]);
  if (page === null) return null;

  const field = (name: string): number | null => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = src.match(new RegExp(`${escaped}:\\s+(\\d+)\\.`));
    return safeInt(m?.[1]);
  };

  const anon = field('Anonymous pages');
  const purgeable = field('Pages purgeable');
  const wired = field('Pages wired down');
  const compressed = field('Pages occupied by compressor');
  if (anon === null || purgeable === null || wired === null || compressed === null) {
    return null;
  }
  return page * (Math.max(0, anon - purgeable) + wired + compressed);
}

/**
 * macOS `top -l 2 -n 0 -s 1`: busy CPU share (user + sys) from the last sample.
 */
export function parseMacCpuPercent(text: string | null | undefined): number | null {
  const src = text ?? '';
  const matches = [...src.matchAll(/CPU usage: ([0-9.]+)% user, ([0-9.]+)% sys/g)];
  const last = matches.at(-1);
  if (!last) return null;
  const user = Number.parseFloat(last[1] ?? '');
  const sys = Number.parseFloat(last[2] ?? '');
  return clampPercent(user + sys);
}

/**
 * macOS `ioreg -r -d 1 -w 0 -c IOAccelerator`: Apple GPU utilization %, or null if absent.
 */
export function parseMacGpuPercent(text: string | null | undefined): number | null {
  const m = (text ?? '').match(/"Device Utilization %"=(\d+)/);
  const val = safeInt(m?.[1]);
  return val === null ? null : clampPercent(val);
}

/**
 * Linux / Android `/proc/meminfo`: total and used RAM in bytes (total - MemAvailable).
 * Unknown fields stay null.
 */
export function parseProcMeminfo(text: string | null | undefined): {
  total: number | null;
  used: number | null;
} {
  const src = text ?? '';
  const totalKb = safeInt(src.match(/^MemTotal:\s+(\d+)\s+kB$/m)?.[1]);
  const availKb = safeInt(src.match(/^MemAvailable:\s+(\d+)\s+kB$/m)?.[1]);
  if (totalKb === null || totalKb <= 0) {
    return { total: null, used: null };
  }
  const total = totalKb * 1024;
  if (availKb === null) {
    return { total, used: null };
  }
  const available = availKb * 1024;
  if (available > total) {
    return { total, used: null };
  }
  return { total, used: Math.max(0, total - available) };
}

export interface ProcStatCpuSample {
  total: number;
  idle: number;
}

/**
 * Linux / Android `/proc/stat`: parse aggregate `cpu` jiffies line.
 * Fields: user, nice, system, idle, iowait, irq, softirq, steal (up to 8 fields).
 */
export function parseProcStatCpuLine(text: string | null | undefined): ProcStatCpuSample | null {
  const m = (text ?? '').match(/^cpu\s+(\d+(?:\s+\d+){3,})/m);
  if (!m?.[1]) return null;
  const parts = m[1].trim().split(/\s+/).slice(0, 8).map(safeInt);
  if (parts.length < 4 || parts.some((v) => v === null)) return null;
  const nums = parts as number[];
  const idle = nums[3]! + (nums[4] ?? 0);
  const total = nums.reduce((acc, v) => acc + v, 0);
  return { total, idle };
}

/**
 * Compute busy CPU % from two `/proc/stat` snapshots.
 * Returns null if either sample is invalid or deltaTotal <= 0 (never fabricates 0).
 */
export function computeLinuxCpuPercent(
  firstText: string | null | undefined,
  secondText: string | null | undefined,
): number | null {
  const s1 = parseProcStatCpuLine(firstText);
  const s2 = parseProcStatCpuLine(secondText);
  if (!s1 || !s2) return null;
  const deltaTotal = s2.total - s1.total;
  const deltaIdle = s2.idle - s1.idle;
  if (deltaTotal <= 0 || deltaIdle < 0 || deltaIdle > deltaTotal) return null;
  return clampPercent(((deltaTotal - deltaIdle) / deltaTotal) * 100);
}

/**
 * AMD DRM `/sys/class/drm/card0/device/gpu_busy_percent`: integer 0..100, or null when
 * unreadable (e.g. SELinux EACCES on non-root Android shell) or absent.
 */
export function parseDrmGpuBusyPercent(text: string | null | undefined): number | null {
  if (text == null) return null;
  const val = safeInt(text);
  if (val === null || val < 0 || val > 100) return null;
  return val;
}

/**
 * Extract CPU model name from `/proc/cpuinfo`.
 */
export function parseCpuinfoModelName(text: string | null | undefined): string | null {
  const m = (text ?? '').match(/^model name\s*:\s*(.+)$/m);
  const name = m?.[1]?.trim();
  return name ? name : null;
}

/**
 * Detect 7735HS Vulkan readiness (`/dev/dri/renderD128` + RADV driver).
 */
export function detectVulkan7735hs(
  kind: '7735hs-awai-os' | '7735hs-linux',
  exists: (p: string) => boolean = fs.existsSync,
): VulkanSnapshot {
  const renderNode = exists(RENDER_NODE_PATH);
  const candidates = kind === '7735hs-awai-os' ? [AWAI_OS_RADV_DRIVER] : LINUX_RADV_DRIVERS;
  const driver = candidates.find((p) => exists(p)) ?? null;
  return {
    'render-node': renderNode,
    driver,
    ready: renderNode && driver !== null,
  };
}

/**
 * Free and total bytes of the filesystem holding a path, from `df -k`.
 * Handles macOS (`1024-blocks`) and Linux/Android (`1K-blocks`), including wrapped 2-line entries.
 */
export function parseDfBytes(text: string | null | undefined): {
  free: number;
  total: number;
} | null {
  const lines = (text ?? '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) return null;

  const dataLines = lines.slice(1);
  let cols: string[];
  const lastCols = dataLines[dataLines.length - 1]!.split(/\s+/);
  if (dataLines.length >= 2 && safeInt(lastCols[0]) !== null) {
    // Wrapped line: filesystem name on previous line, numeric columns on last line
    cols = [dataLines[dataLines.length - 2]!, ...lastCols];
  } else {
    cols = lastCols;
  }

  const totalKb = safeInt(cols[1]);
  const availKb = safeInt(cols[3]);
  if (totalKb === null || availKb === null || totalKb <= 0 || availKb > totalKb) {
    return null;
  }
  return { free: availKb * 1024, total: totalKb * 1024 };
}

// ---------------------------------------------------------------------------
// Keys, signing, and validation

export function publicKeyBase64Url(privateKey: crypto.KeyObject): string {
  const der = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }) as Buffer;
  return der.subarray(der.length - 32).toString('base64url');
}

/**
 * Sign exact payload UTF-8 bytes with domain separation: `${REPORT_SCHEMA}\n${payload}`.
 */
export function signUsageReport(
  privateKey: crypto.KeyObject,
  usage: DeviceUsageSnapshot,
): SignedUsageReport {
  const payload = JSON.stringify(usage);
  const message = Buffer.from(`${REPORT_SCHEMA}\n${payload}`, 'utf8');
  const signature = crypto.sign(null, message, privateKey).toString('base64url');
  return {
    schema: REPORT_SCHEMA,
    payload,
    key: publicKeyBase64Url(privateKey),
    signature,
  };
}

export function isLoopbackUrl(u: string): boolean {
  try {
    const parsed = new URL(u);
    const port = Number(parsed.port);
    return (
      parsed.protocol === 'http:' &&
      parsed.hostname === '127.0.0.1' &&
      parsed.pathname === '/' &&
      parsed.search === '' &&
      parsed.hash === '' &&
      Number.isInteger(port) &&
      port >= 1 &&
      port <= 65535
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// File and IO helpers

function keyFile(root: string): string {
  return path.join(root, 'usage-key.pem');
}

function configFile(root: string): string {
  return path.join(root, 'config.json');
}

function seenFile(root: string): string {
  return path.join(root, 'seen.json');
}

function readJsonFile<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJsonFile(filePath: string, data: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

export function loadPrivateKey(root: string): crypto.KeyObject {
  return crypto.createPrivateKey(fs.readFileSync(keyFile(root)));
}

export function loadConfig(root: string): ReporterConfig {
  const raw = readJsonFile<ReporterConfig>(configFile(root));
  const kind: NodeKind = raw.kind && isSupportedNodeKind(raw.kind) ? raw.kind : 'mac';
  return {
    device: raw.device,
    kind,
    upstream: raw.upstream ?? null,
    models: Array.isArray(raw.models) ? raw.models : [],
    origins: Array.isArray(raw.origins) && raw.origins.length > 0 ? raw.origins : [...DEFAULT_ORIGINS],
  };
}

function defaultRunCmd(cmd: string, args: readonly string[]): string | null {
  try {
    return execFileSync(cmd, [...args], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function defaultReadText(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function defaultStat(filePath: string): { size: number; mtimeMs: number } | null {
  try {
    const s = fs.statSync(filePath);
    return { size: s.size, mtimeMs: Math.trunc(s.mtimeMs) };
  } catch {
    return null;
  }
}

async function defaultFetchJson(url: string): Promise<unknown> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (response.ok) {
      return await response.json();
    }
    return { httpStatus: response.status };
  } catch {
    return null;
  }
}

function sha256File(filePath: string): string {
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

// ---------------------------------------------------------------------------
// Engine state & cross-platform measurement

export async function collectEngineState(
  root: string,
  config: Pick<ReporterConfig, 'upstream' | 'models'>,
  deps: Pick<MeasureDeps, 'fetchJson' | 'stat' | 'now'> = {},
): Promise<{ engine: EngineStatus; loaded: LoadedModelUsage | null }> {
  if (!config.upstream) {
    return { engine: 'not-configured', loaded: null };
  }
  if (!isLoopbackUrl(config.upstream)) {
    return { engine: 'unknown', loaded: null };
  }

  const fetchJson = deps.fetchJson ?? defaultFetchJson;
  const statFn = deps.stat ?? defaultStat;
  const nowFn = deps.now ?? Date.now;
  const base = config.upstream.replace(/\/$/, '');

  const health = await fetchJson(`${base}/health`);
  if (health === null || health === undefined) {
    return { engine: 'none', loaded: null };
  }
  if (typeof health === 'object' && 'httpStatus' in health) {
    const status = (health as { httpStatus: number }).httpStatus;
    if (status === 503) return { engine: 'loading', loaded: null };
    return { engine: 'unknown', loaded: null };
  }

  const [props, slots] = await Promise.all([fetchJson(`${base}/props`), fetchJson(`${base}/slots`)]);
  if (!props || typeof props !== 'object' || !Array.isArray(slots)) {
    return { engine: 'unknown', loaded: null };
  }

  const propsObj = props as {
    model_path?: unknown;
    n_ctx?: unknown;
    default_generation_settings?: { n_ctx?: unknown };
  };
  const modelPath = typeof propsObj.model_path === 'string' ? propsObj.model_path : null;
  const rawCtx = propsObj.default_generation_settings?.n_ctx ?? propsObj.n_ctx;
  const ctx = typeof rawCtx === 'number' && Number.isSafeInteger(rawCtx) && rawCtx > 0 ? rawCtx : null;

  if (!modelPath || ctx === null) {
    return { engine: 'unknown', loaded: null };
  }

  let knownId: string | null = null;
  for (const m of config.models) {
    if (m.path !== modelPath) continue;
    const st = statFn(modelPath);
    if (st && st.size === m.size && st.mtimeMs === m['mtime-ms']) {
      knownId = m.id;
      break;
    }
  }

  const busy = slots.some(
    (slot) => slot !== null && typeof slot === 'object' && Boolean((slot as { is_processing?: unknown }).is_processing),
  );

  const sf = seenFile(root);
  let seen: { path?: string; 'since-ms'?: number } | null = null;
  try {
    if (fs.existsSync(sf)) {
      seen = readJsonFile<{ path?: string; 'since-ms'?: number }>(sf);
    }
  } catch {
    seen = null;
  }

  const sinceMs =
    seen && seen.path === modelPath && typeof seen['since-ms'] === 'number' && Number.isSafeInteger(seen['since-ms'])
      ? seen['since-ms']
      : nowFn();

  if (!seen || seen.path !== modelPath) {
    try {
      writeJsonFile(sf, { path: modelPath, 'since-ms': sinceMs });
    } catch {
      // Read-only fallback if root is not writable
    }
  }

  return {
    engine: 'serving',
    loaded: {
      model: knownId ?? 'unrecognized',
      context: ctx,
      state: busy ? 'busy' : 'idle',
      'since-ms': sinceMs,
    },
  };
}

export async function measureUsage(
  root: string,
  config: ReporterConfig,
  deps: MeasureDeps = {},
): Promise<DeviceUsageSnapshot> {
  const nowFn = deps.now ?? Date.now;
  const runCmd = deps.runCmd ?? defaultRunCmd;
  const readText = deps.readText ?? defaultReadText;
  const exists = deps.exists ?? fs.existsSync;
  const sleep = deps.sleep ?? ((ms: number) => delay(ms).then(() => undefined));
  const kind: NodeKind = config.kind && isSupportedNodeKind(config.kind) ? config.kind : 'mac';
  const diskTarget = deps.diskPath ?? root;

  const { engine, loaded } = await collectEngineState(root, config, deps);
  const disk = parseDfBytes(runCmd('df', ['-k', diskTarget])) ?? { free: null, total: null };

  if (kind === 'mac') {
    const total = safeInt(runCmd('sysctl', ['-n', 'hw.memsize']));
    const usedRaw = parseMacVmUsedBytes(runCmd('vm_stat', []));
    const used = total !== null && usedRaw !== null ? Math.min(usedRaw, total) : null;
    const modelName = runCmd('sysctl', ['-n', 'hw.model'])?.trim() || null;
    const cpuPercent = parseMacCpuPercent(runCmd('top', ['-l', '2', '-n', '0', '-s', '1']));
    const gpuPercent = parseMacGpuPercent(runCmd('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator']));
    return {
      schema: USAGE_SCHEMA,
      device: config.device,
      kind,
      'model-name': modelName,
      'observed-at-ms': nowFn(),
      ram: { total, used },
      'cpu-percent': cpuPercent,
      'gpu-percent': gpuPercent,
      disk,
      engine,
      loaded,
    };
  }

  // 7735hs-awai-os | 7735hs-linux
  const mem = parseProcMeminfo(readText('/proc/meminfo'));
  const stat1 = readText('/proc/stat');
  const delayMs = deps.cpuSampleDelayMs ?? 250;
  if (stat1 !== null && delayMs > 0) {
    await sleep(delayMs);
  }
  const stat2 = stat1 !== null ? readText('/proc/stat') : null;
  const cpuPercent = computeLinuxCpuPercent(stat1, stat2);

  let gpuPercent: number | null = null;
  for (const gpuPath of DRM_GPU_BUSY_CANDIDATES) {
    const parsed = parseDrmGpuBusyPercent(readText(gpuPath));
    if (parsed !== null) {
      gpuPercent = parsed;
      break;
    }
  }

  const vulkan = detectVulkan7735hs(kind, exists);
  const cpuModel = parseCpuinfoModelName(readText('/proc/cpuinfo'));
  const propModel = kind === '7735hs-awai-os' ? runCmd('getprop', ['ro.product.model'])?.trim() || null : null;
  const modelName = cpuModel ?? propModel;

  return {
    schema: USAGE_SCHEMA,
    device: config.device,
    kind,
    'model-name': modelName,
    'observed-at-ms': nowFn(),
    ram: mem,
    'cpu-percent': cpuPercent,
    'gpu-percent': gpuPercent,
    disk,
    engine,
    loaded,
    vulkan,
  };
}

// ---------------------------------------------------------------------------
// Commands: init, public-key, report, serve

export interface InitOptions {
  kind?: NodeKind;
  upstream?: string | null;
  models?: readonly (readonly [id: string, filePath: string])[];
  origins?: readonly string[];
  catalogFile?: string;
}

export function initReporter(root: string, device: string, opts: InitOptions = {}): string {
  if (!DEVICE_ID_RE.test(device)) {
    throw new Error('device: must match [a-z0-9][a-z0-9-]{0,31}');
  }
  const kind = opts.kind ?? detectDefaultNodeKind();
  if (!isSupportedNodeKind(kind)) {
    throw new Error(`unsupported kind: ${String(kind)}`);
  }
  const upstream = opts.upstream ?? null;
  if (upstream !== null && !isLoopbackUrl(upstream)) {
    throw new Error('upstream must be http://127.0.0.1:PORT');
  }

  const catalogPath = opts.catalogFile ?? DEFAULT_CATALOG_FILE;
  const catalog = readJsonFile<CatalogDocument>(catalogPath);

  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const kf = keyFile(root);
  if (!fs.existsSync(kf)) {
    const pair = crypto.generateKeyPairSync('ed25519');
    const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    fs.writeFileSync(kf, pem, { mode: 0o600 });
  }

  const pinned: PinnedModelEntry[] = [];
  for (const [id, rawPath] of opts.models ?? []) {
    const entry = catalog.models.find((m) => m.id === id);
    if (!entry) {
      throw new Error(`unknown catalog model: ${id}`);
    }
    const resolved = path.resolve(rawPath);
    const st = fs.statSync(resolved);
    if (st.size !== entry.bytes) {
      throw new Error(`size differs from the catalog: ${id}`);
    }
    if (sha256File(resolved) !== entry.sha256) {
      throw new Error(`SHA-256 differs from the catalog: ${id}`);
    }
    pinned.push({
      id,
      path: resolved,
      size: st.size,
      'mtime-ms': Math.trunc(st.mtimeMs),
    });
  }

  const origins = opts.origins && opts.origins.length > 0 ? [...opts.origins] : [...DEFAULT_ORIGINS];
  const cfg: ReporterConfig = {
    device,
    kind,
    upstream,
    models: pinned,
    origins,
  };
  writeJsonFile(configFile(root), cfg);
  return publicKeyBase64Url(loadPrivateKey(root));
}

export async function generateSignedReport(root: string, deps: MeasureDeps = {}): Promise<SignedUsageReport> {
  const cfg = loadConfig(root);
  const key = loadPrivateKey(root);
  const usage = await measureUsage(root, cfg, deps);
  const report = signUsageReport(key, usage);
  if (Buffer.byteLength(report.payload, 'utf8') > MAX_REPORT_BYTES) {
    throw new Error('usage-payload-exceeds-budget');
  }
  return report;
}

export interface ServeOptions {
  deps?: MeasureDeps;
  throttleMs?: number;
  log?: (line: string) => void;
}

/**
 * Create the read-only HTTP server (does not bind yet). Caller listens strictly on 127.0.0.1.
 */
export function createUsageServer(root: string, options: ServeOptions = {}): http.Server {
  const cfg = loadConfig(root);
  const key = loadPrivateKey(root);
  const origins = new Set(cfg.origins);
  const throttleMs = options.throttleMs ?? THROTTLE_MS;
  const nowFn = options.deps?.now ?? Date.now;
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));

  let cachedAt = 0;
  let cachedReport: SignedUsageReport | null = null;
  let inflight: Promise<SignedUsageReport> | null = null;

  const freshReport = (): Promise<SignedUsageReport> => {
    const now = nowFn();
    if (cachedReport && now - cachedAt < throttleMs) {
      return Promise.resolve(cachedReport);
    }
    if (inflight) {
      return inflight;
    }
    inflight = (async () => {
      const usage = await measureUsage(root, cfg, options.deps);
      const report = signUsageReport(key, usage);
      cachedAt = nowFn();
      cachedReport = report;
      return report;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  return http.createServer((req, res) => {
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const cors: Record<string, string> =
      originHeader && origins.has(originHeader)
        ? { 'access-control-allow-origin': originHeader, vary: 'Origin' }
        : {};

    const send = (status: number, headers: Record<string, string>, body: string): void => {
      // Strictly one line per request: ISO time, method, URL path, status. Zero headers, body, IP or PHI.
      const method = req.method ?? 'UNKNOWN';
      const url = req.url ?? '/';
      log(`${new Date(nowFn()).toISOString()} ${method} ${url} ${status}`);
      res.writeHead(status, {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...cors,
        ...headers,
      });
      res.end(body);
    };

    if (req.url !== USAGE_ROUTE) {
      send(404, { 'content-type': 'text/plain' }, 'not_found');
      return;
    }
    if (req.method === 'OPTIONS') {
      const preflightHeaders: Record<string, string> =
        Object.keys(cors).length > 0
          ? { 'access-control-allow-methods': 'GET', 'access-control-max-age': '600' }
          : {};
      send(204, preflightHeaders, '');
      return;
    }
    if (req.method !== 'GET') {
      send(405, { 'content-type': 'text/plain', allow: 'GET' }, 'method_not_allowed');
      return;
    }

    freshReport().then(
      (report) => send(200, { 'content-type': 'application/json' }, JSON.stringify(report)),
      () => send(500, { 'content-type': 'text/plain' }, 'measure_failed'),
    );
  });
}

export async function serveUsage(
  root: string,
  port: number,
  options: ServeOptions = {},
): Promise<{ server: http.Server; port: number }> {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid port: ${port}`);
  }
  const server = createUsageServer(root, options);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return { server, port: actualPort };
}

// ---------------------------------------------------------------------------
// CLI entry

function parseInitArgs(args: readonly string[]): InitOptions {
  const opts: {
    kind?: NodeKind;
    upstream?: string;
    models: [string, string][];
    origins: string[];
    catalogFile?: string;
  } = { models: [], origins: [] };

  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (value === undefined) {
      throw new Error(`missing value for ${flag}`);
    }
    if (flag === '--kind') {
      if (!isSupportedNodeKind(value)) throw new Error(`unsupported kind: ${value}`);
      opts.kind = value;
    } else if (flag === '--upstream') {
      opts.upstream = value;
    } else if (flag === '--model') {
      const eq = value.indexOf('=');
      if (eq <= 0 || eq === value.length - 1) throw new Error(`expected ID=PATH for --model, got: ${value}`);
      opts.models.push([value.slice(0, eq), value.slice(eq + 1)]);
    } else if (flag === '--origin') {
      opts.origins.push(value);
    } else if (flag === '--catalog') {
      opts.catalogFile = value;
    } else {
      throw new Error(`unknown option: ${flag}`);
    }
  }
  return opts;
}

async function runCli(argv: readonly string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  if (cmd === 'init') {
    const [root, device, ...flagArgs] = rest;
    if (!root || !device) throw new Error('usage: init ROOT DEVICE [options]');
    const pub = initReporter(root, device, parseInitArgs(flagArgs));
    process.stdout.write(`${pub}\n`);
    return;
  }
  if (cmd === 'public-key') {
    const [root] = rest;
    if (!root) throw new Error('usage: public-key ROOT');
    process.stdout.write(`${publicKeyBase64Url(loadPrivateKey(root))}\n`);
    return;
  }
  if (cmd === 'report') {
    const [root] = rest;
    if (!root) throw new Error('usage: report ROOT');
    const report = await generateSignedReport(root);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return;
  }
  if (cmd === 'serve') {
    const [root, portStr] = rest;
    const port = safeInt(portStr);
    if (!root || port === null) throw new Error('usage: serve ROOT PORT');
    const { port: actualPort } = await serveUsage(root, port);
    process.stdout.write(`serving ${USAGE_ROUTE} on 127.0.0.1:${actualPort}\n`);
    return;
  }
  if (cmd === 'selftest') {
    let kind: NodeKind = 'mac';
    let files = rest;
    if (rest[0] === '--kind') {
      const k = rest[1];
      if (!isSupportedNodeKind(k)) throw new Error(`unsupported kind: ${String(k)}`);
      kind = k;
      files = rest.slice(2);
    }
    if (kind === 'mac') {
      const [vm, top, ioreg, df] = files;
      if (!vm || !top || !ioreg || !df) throw new Error('usage: selftest [--kind mac] VM TOP IOREG DF');
      const out = {
        'ram-used': parseMacVmUsedBytes(fs.readFileSync(vm, 'utf8')),
        cpu: parseMacCpuPercent(fs.readFileSync(top, 'utf8')),
        gpu: parseMacGpuPercent(fs.readFileSync(ioreg, 'utf8')),
        disk: parseDfBytes(fs.readFileSync(df, 'utf8')),
      };
      process.stdout.write(`${JSON.stringify(out)}\n`);
      return;
    }
    const [meminfo, stat1, stat2, gpu, df] = files;
    if (!meminfo || !stat1 || !stat2 || !gpu || !df) {
      throw new Error('usage: selftest --kind 7735hs-awai-os|7735hs-linux MEMINFO STAT1 STAT2 GPU DF');
    }
    const out = {
      ram: parseProcMeminfo(fs.readFileSync(meminfo, 'utf8')),
      cpu: computeLinuxCpuPercent(fs.readFileSync(stat1, 'utf8'), fs.readFileSync(stat2, 'utf8')),
      gpu: parseDrmGpuBusyPercent(fs.readFileSync(gpu, 'utf8')),
      disk: parseDfBytes(fs.readFileSync(df, 'utf8')),
    };
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return;
  }
  throw new Error('usage: init | public-key | report | serve | selftest');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${msg}\n`);
    process.exit(2);
  });
}
