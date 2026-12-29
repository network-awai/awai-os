#!/usr/bin/env node
/**
 * N / 10N Performance Contract: perf-awai-os-ota-webview-ipc (AWAI-4791, parent AWAI-4729, Item #1688).
 *
 * Canonical spec: network-awai/network-awai-apex docs/agent-delivery-research-20261227.ja.md §7.4.
 *
 * Deterministic count-based budgets (zero wall-clock flakiness; wall-clock & live Cuttlefish kept "unmeasured"):
 *   - N = 5 dApps: single-update OTA delta <= 15% of total image bytes, startup WebView 157 IPC <= 5.
 *   - 10N = 50 dApps: lazy mount keeps startup IPC O(1) (identical to N=5), startup probes O(1),
 *     OTA delta bytes proportional only to changed blocks (independent of total dApp count).
 *
 * Zero external dependencies (Node built-ins only).
 * Usage:
 *   node tests/perf-contracts/perf-awai-os-ota-webview-ipc.mts [--check] [--json]
 */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export const PERF_CONTRACT_SCHEMA = "awai.perf-contract.v1" as const;
export const PERF_CONTRACT_ID = "perf-awai-os-ota-webview-ipc" as const;
export const PERF_POLICY_SCOPE = "codex:AWAI-4791" as const;
export const PERF_REPO = "network-awai/awai-os" as const;

export const DEFAULT_BASE_OS_BLOCKS = 64;
export const DEFAULT_BLOCKS_PER_DAPP = 16;
export const DEFAULT_BLOCK_BYTES = 4096;
export const N_SMALL = 5;
export const N_LARGE = 50;
export const MAX_N5_DELTA_RATIO = 0.15;
export const MAX_N5_STARTUP_IPC = 5;
export const MAX_SWITCH_IPC = 2;
export const MAX_DELTA_SCALE_DRIFT = 1.05;

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

export interface ImageBlock {
  readonly index: number;
  readonly owner: string;
  readonly hash: string;
  readonly bytes: number;
}

export interface OtaDeltaMetrics {
  readonly mode: "block-delta" | "full-image";
  readonly dappCount: number;
  readonly totalBlocks: number;
  readonly totalImageBytes: number;
  readonly changedBlocks: number;
  readonly manifestBytes: number;
  readonly deltaBytes: number;
  readonly deltaRatio: number;
}

export interface WebViewBootMetrics {
  readonly mountStrategy: "lazy" | "eager";
  readonly dappCount: number;
  readonly startupIpcMessages: readonly string[];
  readonly startupIpcRoundTrips: number;
  readonly startupProbes: readonly string[];
  readonly startupProbeCount: number;
  readonly mountedAtStartup: number;
  readonly deferredDapps: number;
}

export interface PerfCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface PerfContractOptions {
  readonly otaMode?: "block-delta" | "full-image";
  readonly mountStrategy?: "lazy" | "eager";
  readonly changedBlockCount?: number;
}

export interface PerfContractReport {
  readonly schema: typeof PERF_CONTRACT_SCHEMA;
  readonly contractId: typeof PERF_CONTRACT_ID;
  readonly repo: typeof PERF_REPO;
  readonly policyScope: typeof PERF_POLICY_SCOPE;
  readonly ok: boolean;
  readonly measurementMode: "deterministic-count-contract";
  readonly wallClockMs: "unmeasured";
  readonly liveCuttlefishExecuted: false;
  readonly liveCuttlefishStatus: "unmeasured";
  readonly macosGuiTccUsed: false;
  readonly proposalOnly: true;
  readonly grantsAuthority: false;
  readonly dataEqualsAuthority: false;
  readonly n5: {
    readonly ota: OtaDeltaMetrics;
    readonly boot: WebViewBootMetrics;
    readonly switchIpcRoundTrips: number;
  };
  readonly n50: {
    readonly ota: OtaDeltaMetrics;
    readonly boot: WebViewBootMetrics;
    readonly switchIpcRoundTrips: number;
    readonly proportionalitySweep: readonly { readonly k: number; readonly changedBlocks: number; readonly deltaBytes: number }[];
  };
  readonly checks: readonly PerfCheck[];
}

export function buildSystemImageBlocks(
  dappCount: number,
  baseOsBlocks = DEFAULT_BASE_OS_BLOCKS,
  blocksPerDapp = DEFAULT_BLOCKS_PER_DAPP,
  blockBytes = DEFAULT_BLOCK_BYTES,
): ImageBlock[] {
  const blocks: ImageBlock[] = [];
  for (let i = 0; i < baseOsBlocks; i++) {
    blocks.push({ index: blocks.length, owner: "os-base", hash: sha256Hex(`os-base:${i}:v1`), bytes: blockBytes });
  }
  for (let d = 0; d < dappCount; d++) {
    for (let b = 0; b < blocksPerDapp; b++) {
      blocks.push({ index: blocks.length, owner: `dapp-${d}`, hash: sha256Hex(`dapp-${d}:block-${b}:v1`), bytes: blockBytes });
    }
  }
  return blocks;
}

export function mutateSingleDappBlocks(
  blocks: readonly ImageBlock[],
  dappIndex: number,
  changedBlockCount: number,
): ImageBlock[] {
  const targetOwner = `dapp-${dappIndex}`;
  let mutated = 0;
  return blocks.map((block) => {
    if (block.owner === targetOwner && mutated < changedBlockCount) {
      mutated++;
      return { ...block, hash: sha256Hex(`${block.hash}:v2`) };
    }
    return block;
  });
}

export function computeOtaDeltaMetrics(
  dappCount: number,
  before: readonly ImageBlock[],
  after: readonly ImageBlock[],
  mode: "block-delta" | "full-image",
): OtaDeltaMetrics {
  const totalBlocks = after.length;
  const totalImageBytes = after.reduce((sum, b) => sum + b.bytes, 0);
  const changed = after.filter((block, idx) => before[idx]?.hash !== block.hash);
  if (mode === "full-image") {
    const manifestBytes = Buffer.byteLength(JSON.stringify({ mode, totalBlocks, version: 2 }), "utf8");
    const deltaBytes = totalImageBytes + manifestBytes;
    return {
      mode,
      dappCount,
      totalBlocks,
      totalImageBytes,
      changedBlocks: totalBlocks,
      manifestBytes,
      deltaBytes,
      deltaRatio: totalImageBytes === 0 ? 1 : deltaBytes / totalImageBytes,
    };
  }
  // Manifest carries only changed block indices and hashes (O(changed), never O(total)).
  const manifest = {
    mode,
    changed: changed.map((b) => [b.index, b.hash]),
  };
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest), "utf8");
  const payloadBytes = changed.reduce((sum, b) => sum + b.bytes, 0);
  const deltaBytes = payloadBytes + manifestBytes;
  return {
    mode,
    dappCount,
    totalBlocks,
    totalImageBytes,
    changedBlocks: changed.length,
    manifestBytes,
    deltaBytes,
    deltaRatio: totalImageBytes === 0 ? 1 : deltaBytes / totalImageBytes,
  };
}

export function simulateWebView157Boot(
  dappCount: number,
  mountStrategy: "lazy" | "eager",
): WebViewBootMetrics {
  const startupProbes = ["control-paths-available", "readback-device", "webview-157-version"];
  const startupIpcMessages: string[] = [
    "dapp.registry.list",
    "webview.157.capabilities",
    "kiken-saito.snapshot.meta",
  ];
  const mountedAtStartup = mountStrategy === "lazy" ? 1 : dappCount;
  for (let i = 0; i < mountedAtStartup; i++) {
    startupIpcMessages.push(`dapp.mount:${i}`);
    startupIpcMessages.push(`dapp.hydrate:${i}`);
  }
  return {
    mountStrategy,
    dappCount,
    startupIpcMessages,
    startupIpcRoundTrips: startupIpcMessages.length,
    startupProbes,
    startupProbeCount: startupProbes.length,
    mountedAtStartup,
    deferredDapps: dappCount - mountedAtStartup,
  };
}

export function simulateOnDemandDappSwitch(dappCount: number, targetIndex: number): number {
  if (targetIndex < 0 || targetIndex >= dappCount) throw new RangeError(`invalid dapp index ${targetIndex}`);
  return ["dapp.mount", "dapp.hydrate"].length;
}

export function evaluatePerfContract(options: PerfContractOptions = {}): PerfContractReport {
  const otaMode = options.otaMode ?? "block-delta";
  const mountStrategy = options.mountStrategy ?? "lazy";
  const changedCount = options.changedBlockCount ?? 4;

  const before5 = buildSystemImageBlocks(N_SMALL);
  const after5 = mutateSingleDappBlocks(before5, 0, changedCount);
  const ota5 = computeOtaDeltaMetrics(N_SMALL, before5, after5, otaMode);
  const boot5 = simulateWebView157Boot(N_SMALL, mountStrategy);
  const switch5 = simulateOnDemandDappSwitch(N_SMALL, 1);

  const before50 = buildSystemImageBlocks(N_LARGE);
  const after50 = mutateSingleDappBlocks(before50, 0, changedCount);
  const ota50 = computeOtaDeltaMetrics(N_LARGE, before50, after50, otaMode);
  const boot50 = simulateWebView157Boot(N_LARGE, mountStrategy);
  const switch50 = simulateOnDemandDappSwitch(N_LARGE, 25);

  const sweep = [1, 4, 8].map((k) => {
    const mutated = mutateSingleDappBlocks(before50, 12, k);
    const metrics = computeOtaDeltaMetrics(N_LARGE, before50, mutated, otaMode);
    return { k, changedBlocks: metrics.changedBlocks, deltaBytes: metrics.deltaBytes };
  });

  const deltaScaleFactor = ota5.deltaBytes === 0 ? Infinity : ota50.deltaBytes / ota5.deltaBytes;
  const monotonicLinear =
    sweep[0]!.changedBlocks === 1 &&
    sweep[1]!.changedBlocks === 4 &&
    sweep[2]!.changedBlocks === 8 &&
    sweep[0]!.deltaBytes < sweep[1]!.deltaBytes &&
    sweep[1]!.deltaBytes < sweep[2]!.deltaBytes;

  const checks: PerfCheck[] = [
    {
      id: "n5-ota-delta-le-15pct",
      passed: ota5.deltaRatio <= MAX_N5_DELTA_RATIO,
      detail: `ratio=${(ota5.deltaRatio * 100).toFixed(2)}% changed=${ota5.changedBlocks}/${ota5.totalBlocks} limit=15.00%`,
    },
    {
      id: "n5-startup-webview157-ipc-le-5",
      passed: boot5.startupIpcRoundTrips <= MAX_N5_STARTUP_IPC,
      detail: `ipc=${boot5.startupIpcRoundTrips} limit=${MAX_N5_STARTUP_IPC} strategy=${mountStrategy}`,
    },
    {
      id: "n50-lazy-mount-startup-ipc-o1",
      passed: boot50.startupIpcRoundTrips === boot5.startupIpcRoundTrips && boot50.startupIpcRoundTrips <= MAX_N5_STARTUP_IPC && boot50.mountedAtStartup === 1,
      detail: `ipc5=${boot5.startupIpcRoundTrips} ipc50=${boot50.startupIpcRoundTrips} mounted50=${boot50.mountedAtStartup}`,
    },
    {
      id: "n50-startup-probes-o1",
      passed: boot50.startupProbeCount === boot5.startupProbeCount && boot50.startupProbeCount <= 3,
      detail: `probes5=${boot5.startupProbeCount} probes50=${boot50.startupProbeCount}`,
    },
    {
      id: "n50-switch-ipc-o1",
      passed: switch5 <= MAX_SWITCH_IPC && switch50 === switch5,
      detail: `switch5=${switch5} switch50=${switch50} limit=${MAX_SWITCH_IPC}`,
    },
    {
      id: "n50-ota-delta-proportional-to-changed-blocks-only",
      passed: ota50.changedBlocks === ota5.changedBlocks && deltaScaleFactor <= MAX_DELTA_SCALE_DRIFT && monotonicLinear,
      detail: `changed5=${ota5.changedBlocks} changed50=${ota50.changedBlocks} scale=${deltaScaleFactor.toFixed(4)} sweep=${sweep.map((s) => `${s.k}:${s.changedBlocks}`).join(",")}`,
    },
  ];

  return {
    schema: PERF_CONTRACT_SCHEMA,
    contractId: PERF_CONTRACT_ID,
    repo: PERF_REPO,
    policyScope: PERF_POLICY_SCOPE,
    ok: checks.every((c) => c.passed),
    measurementMode: "deterministic-count-contract",
    wallClockMs: "unmeasured",
    liveCuttlefishExecuted: false,
    liveCuttlefishStatus: "unmeasured",
    macosGuiTccUsed: false,
    proposalOnly: true,
    grantsAuthority: false,
    dataEqualsAuthority: false,
    n5: { ota: ota5, boot: boot5, switchIpcRoundTrips: switch5 },
    n50: { ota: ota50, boot: boot50, switchIpcRoundTrips: switch50, proportionalitySweep: sweep },
    checks,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asJson = process.argv.includes("--json");
  const report = evaluatePerfContract();
  if (asJson) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    console.log(`${report.ok ? "PASS" : "FAIL"}  ${PERF_CONTRACT_ID}  mode=${report.measurementMode} wallClockMs=${report.wallClockMs} liveCuttlefish=${report.liveCuttlefishStatus}`);
    for (const c of report.checks) console.log(`  ${c.passed ? "ok" : "FAIL"}  ${c.id} (${c.detail})`);
  }
  process.exit(report.ok ? 0 : 1);
}
