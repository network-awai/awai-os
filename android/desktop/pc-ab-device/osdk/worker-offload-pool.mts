// AWAI-4571 worker offload pool for Awai OS devices (21mbp thin controller).
//
// Mirrors the canonical unified pool gate in com-junkawasaki/bot-execution-ontology
// unified-pool.mts (4501087b, policy unified-awai-network-pool-gate-2026-12-20.3)
// and the dual-tier admission in cloud-itonami/itonami#288 (082b3331,
// network_pool.rs):
//   tier 1  tier-1-awai-vm-android   gad bare-metal KVM, 7735HS Awai OS nodes
//   tier 2  tier-2-macos-seatbelt    admitted Lab LAN Mac minis (poolAdmissionTier)
//
// 21mbp holds keys, signing and git/PR authority (ADR-0093) and stays a thin
// controller. Once the hub is saturated (internal APFS free storage < 50 GiB,
// loadPerCore >= 3.0, or active workers at its local soft cap) placement is
// offload-first and never selects 21mbp while an admitted remote node exists.
// At least two Murakumo headroom nodes (levi-lan, joseph-lan, Splash >= 1.0 GiB)
// stay out of general worker dispatch. 7735HS nodes are fail-closed when
// unreachable. This module is read-only evaluation (VALIDATE_ONLY): it creates
// no dispatch authority and never launches a worker.
//
// Nodes are derived from the recorded device inventory (device-inventory.json,
// AWAI-3379). Measurement fields the inventory does not record (load, RAM,
// disk, worker counts) stay null and evaluate as unmeasured, never guessed.

import { readFileSync } from "node:fs";

/** Canonical policy version (bot-execution-ontology unified-pool.mts, west-manifest#423). */
export const POOL_POLICY_VERSION = "unified-awai-network-pool-gate-2026-12-20.3" as const;
export const POOL_POLICY_SOURCE = "com-junkawasaki/bot-execution-ontology#24@4501087b" as const;
export const POOL_ITONAMI_SOURCE = "cloud-itonami/itonami#288@082b3331" as const;

/** Reserved Murakumo headroom nodes kept out of general worker dispatch. */
export const MURAKUMO_RESERVED_HEADROOM_NODES = 2 as const;
export const MURAKUMO_RESERVED_HOSTS = ["levi-lan", "joseph-lan"] as const;

/** Thin-controller saturation thresholds for 21mbp (AWAI-4571, owner 2026-12-20). */
export const THIN_CONTROLLER_LOAD_PER_CORE = 3.0 as const;
export const THIN_CONTROLLER_FREE_STORAGE_GIB = 50 as const;

/** Splash RAM floor (ADR-0011): reclaimable RAM after allocation. */
export const SPLASH_RAM_FLOOR_GIB = 1.0 as const;
/** Disk build floor per node (GiB free on the build volume). */
export const DISK_BUILD_FLOOR_GIB = 30 as const;
/** Observation freshness window (seconds). */
export const FRESHNESS_SECS = 300 as const;

export const TIER1_AWAI_VM_ANDROID = "tier-1-awai-vm-android" as const;
export const TIER2_MACOS_SEATBELT = "tier-2-macos-seatbelt" as const;

export interface PoolInventoryDevice {
  deviceId: string;
  kind: string;
  route?: string;
  reachable?: boolean;
  murakumoHeadroomReserved?: boolean;
  poolAdmissionTier?: string;
  isolationBackend?: string;
}

export interface PoolNodeObservation {
  hostId: string;
  observedAt: string;
  loadPerCore: number | null;
  reclaimableRamGiB: number | null;
  diskFreeGiB: number | null;
  workerCap: number | null;
  activeWorkers: number | null;
}

export interface PoolNode {
  hostId: string;
  deviceId: string;
  tier: string | null;
  isolationBackend: string | null;
  murakumoReserved: boolean;
  reachable: boolean;
  observedAt: string | null;
  loadPerCore: number | null;
  reclaimableRamGiB: number | null;
  diskFreeGiB: number | null;
  workerCap: number | null;
  activeWorkers: number | null;
  is21mbpThinController: boolean;
}

export interface PoolCandidate {
  hostId: string;
  tier: string | null;
  murakumoReserved: boolean;
  eligible: boolean;
  ineligibleReasons: string[];
}

export interface PoolEvaluation {
  policyVersion: string;
  selectedHostId: string | null;
  dispatchOrigin: "local" | "offloaded" | "none";
  thinController: { saturated: boolean; reasons: string[]; mode: "local-first" | "offload-first" };
  reservedMurakumoHeadroomNodes: number;
  candidates: PoolCandidate[];
}

/** Inventory deviceId -> pool hostId (SSH alias for hosts, deviceId for Android units). */
export function poolHostIdOf(device: PoolInventoryDevice): string {
  if (device.deviceId.startsWith("mac-mini-")) return device.deviceId.slice("mac-mini-".length) + "-lan";
  return device.deviceId;
}

/** Tier-1 hosts are the bare-metal KVM host and 7735HS Awai OS units. */
export function isTier1Host(hostId: string): boolean {
  return hostId === "gad" || hostId.startsWith("7735hs-");
}

/**
 * Build pool nodes from the recorded inventory. `observations` supplies fresh
 * measurements keyed by hostId. A host without an observation keeps null
 * measurements and can never be admitted on guessed capacity.
 */
export function poolNodesFromInventory(
  devices: readonly PoolInventoryDevice[],
  observations: ReadonlyMap<string, PoolNodeObservation> = new Map(),
): PoolNode[] {
  const nodes: PoolNode[] = devices
    .filter((d) => d.kind === "host" || d.deviceId.startsWith("7735hs-"))
    .map((device) => {
      const hostId = poolHostIdOf(device);
      const obs = observations.get(hostId);
      const murakumoReserved =
        device.murakumoHeadroomReserved === true || (MURAKUMO_RESERVED_HOSTS as readonly string[]).includes(hostId);
      let tier: string | null = device.poolAdmissionTier ?? null;
      if (tier === null && isTier1Host(hostId)) tier = TIER1_AWAI_VM_ANDROID;
      if (tier === null && murakumoReserved) tier = TIER2_MACOS_SEATBELT;
      // Every other recorded Mac mini is a tier-2 candidate; without a recorded
      // seatbelt/rootless isolation backend it stays ineligible (fail-closed).
      if (tier === null && device.deviceId.startsWith("mac-mini-")) tier = TIER2_MACOS_SEATBELT;
      return {
        hostId,
        deviceId: device.deviceId,
        tier,
        isolationBackend: device.isolationBackend ?? null,
        murakumoReserved,
        reachable: device.reachable === true && obs !== undefined,
        observedAt: obs?.observedAt ?? null,
        loadPerCore: obs?.loadPerCore ?? null,
        reclaimableRamGiB: obs?.reclaimableRamGiB ?? null,
        diskFreeGiB: obs?.diskFreeGiB ?? null,
        workerCap: obs?.workerCap ?? null,
        activeWorkers: obs?.activeWorkers ?? null,
        is21mbpThinController: hostId === "21mbp",
      };
    });
  // The thin controller itself is an inventory-known Lab LAN attendee via its
  // seat, never a dispatch target when saturated; include it only when the
  // inventory recorded a 21mbp device.
  return nodes;
}

function measured(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 21mbp saturation: internal storage below 50 GiB, load at or above 3.0/core, or workers at cap. */
export function evaluateThinController(node: PoolNode | undefined): PoolEvaluation["thinController"] {
  if (!node) return { saturated: false, reasons: ["control-hub-not-inventoried"], mode: "local-first" };
  const reasons: string[] = [];
  if (measured(node.loadPerCore) && node.loadPerCore >= THIN_CONTROLLER_LOAD_PER_CORE) reasons.push("thin-controller-load-per-core>=3.0");
  if (measured(node.diskFreeGiB) && node.diskFreeGiB < THIN_CONTROLLER_FREE_STORAGE_GIB) reasons.push("thin-controller-free-storage<50GiB");
  if (measured(node.workerCap) && measured(node.activeWorkers) && node.activeWorkers >= node.workerCap) reasons.push("thin-controller-active-workers>=cap");
  const saturated = reasons.length > 0;
  return { saturated, reasons, mode: saturated ? "offload-first" : "local-first" };
}

/** A node is eligible only with fresh, measured capacity outside every reserve. */
export function evaluateNodeEligibility(node: PoolNode, nowMs: number, requestedRamGiB = 0): string[] {
  const reasons: string[] = [];
  if (!node.reachable) reasons.push("unreachable");
  const observedMs = node.observedAt === null ? NaN : Date.parse(node.observedAt);
  if (!Number.isFinite(observedMs) || nowMs - observedMs < 0 || nowMs - observedMs > FRESHNESS_SECS * 1000) reasons.push("stale-or-invalid-observation");
  if (!measured(node.loadPerCore)) reasons.push("load-unmeasured");
  else if (node.loadPerCore >= 1.5) reasons.push("high-cpu-load");
  if (!measured(node.reclaimableRamGiB)) reasons.push("ram-unmeasured");
  else if (node.reclaimableRamGiB < Math.max(SPLASH_RAM_FLOOR_GIB, requestedRamGiB)) reasons.push("ram-or-splash-floor");
  if (!measured(node.diskFreeGiB)) reasons.push("disk-unmeasured");
  else if (node.diskFreeGiB < DISK_BUILD_FLOOR_GIB) reasons.push("disk-build-floor");
  if (!measured(node.workerCap) || !measured(node.activeWorkers)) reasons.push("worker-counts-unmeasured");
  else if (node.workerCap < 1 || node.activeWorkers >= node.workerCap) reasons.push("worker-cap-saturated");
  if (node.murakumoReserved) reasons.push("murakumo-reserved-headroom");
  return [...new Set(reasons)];
}

/**
 * Evaluate placement. Tier-1 (Awai VM Android on gad / 7735HS) is preferred;
 * tier-2 Mac minis are admitted only with the seatbelt isolation backend
 * recorded. When the 21mbp hub is saturated the result is offload-first and
 * never selects 21mbp while an eligible remote node exists.
 */
export function evaluateWorkerOffloadPool(nodes: readonly PoolNode[], nowMs: number, requestedRamGiB = 0): PoolEvaluation {
  const candidates: PoolCandidate[] = nodes.map((node) => {
    const reasons = evaluateNodeEligibility(node, nowMs, requestedRamGiB);
    if (node.tier === TIER2_MACOS_SEATBELT && node.isolationBackend !== "macos-seatbelt" && node.isolationBackend !== "rootless-sandbox") reasons.push("tier2-isolation-backend-missing");
    return { hostId: node.hostId, tier: node.tier, murakumoReserved: node.murakumoReserved, eligible: reasons.length === 0, ineligibleReasons: [...new Set(reasons)] };
  });
  const tierRank = (c: PoolCandidate) => (c.tier === TIER1_AWAI_VM_ANDROID ? 0 : c.tier === TIER2_MACOS_SEATBELT ? 1 : 2);
  const eligible = candidates.filter((c) => c.eligible).sort((a, b) => tierRank(a) - tierRank(b) || a.hostId.localeCompare(b.hostId));
  const hub = nodes.find((n) => n.is21mbpThinController);
  const thinController = evaluateThinController(hub);
  let selected = eligible[0]?.hostId ?? null;
  if (thinController.saturated && selected === "21mbp") selected = eligible.find((c) => c.hostId !== "21mbp")?.hostId ?? selected;
  return {
    policyVersion: POOL_POLICY_VERSION,
    selectedHostId: selected,
    dispatchOrigin: selected === null ? "none" : selected === "21mbp" ? "local" : "offloaded",
    thinController,
    reservedMurakumoHeadroomNodes: MURAKUMO_RESERVED_HEADROOM_NODES,
    candidates,
  };
}

/** Read the recorded device inventory shipped beside this module. */
export function loadRecordedInventory(path = new URL("./device-inventory.json", import.meta.url)): PoolInventoryDevice[] {
  const doc = JSON.parse(readFileSync(path, "utf8")) as { devices: PoolInventoryDevice[] };
  return doc.devices;
}
