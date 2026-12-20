import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DISK_BUILD_FLOOR_GIB,
  MURAKUMO_RESERVED_HOSTS,
  POOL_ITONAMI_SOURCE,
  POOL_POLICY_SOURCE,
  POOL_POLICY_VERSION,
  SPLASH_RAM_FLOOR_GIB,
  THIN_CONTROLLER_FREE_STORAGE_GIB,
  THIN_CONTROLLER_LOAD_PER_CORE,
  evaluateNodeEligibility,
  evaluateThinController,
  evaluateWorkerOffloadPool,
  loadRecordedInventory,
  poolHostIdOf,
  poolNodesFromInventory,
  type PoolNode,
  type PoolNodeObservation,
} from "./worker-offload-pool.mts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const FRESH = "2026-12-20T11:59:00Z";

function node(over: Partial<PoolNode>): PoolNode {
  return {
    hostId: "gad", deviceId: "gad", tier: "tier-1-awai-vm-android", isolationBackend: "rootless-sandbox",
    murakumoReserved: false, reachable: true, observedAt: FRESH, loadPerCore: 0.4,
    reclaimableRamGiB: 16, diskFreeGiB: 120, workerCap: 4, activeWorkers: 0, is21mbpThinController: false,
    ...over,
  };
}

test("canonical AWAI-4571 constants mirror bot-execution-ontology#24 and itonami#288", () => {
  assert.equal(POOL_POLICY_VERSION, "unified-awai-network-pool-gate-2026-12-20.3");
  assert.match(POOL_POLICY_SOURCE, /bot-execution-ontology#24@4501087b/);
  assert.match(POOL_ITONAMI_SOURCE, /cloud-itonami\/itonami#288@082b3331/);
  assert.equal(THIN_CONTROLLER_FREE_STORAGE_GIB, 50);
  assert.equal(THIN_CONTROLLER_LOAD_PER_CORE, 3.0);
  assert.deepEqual([...MURAKUMO_RESERVED_HOSTS], ["levi-lan", "joseph-lan"]);
  assert.equal(SPLASH_RAM_FLOOR_GIB, 1.0);
  assert.equal(DISK_BUILD_FLOOR_GIB, 30);
});

test("recorded inventory reserves levi-lan and joseph-lan and tiers gad as tier-1", () => {
  const devices = loadRecordedInventory();
  const reserved = devices.filter((d) => d.murakumoHeadroomReserved === true).map(poolHostIdOf).sort();
  assert.deepEqual(reserved, ["joseph-lan", "levi-lan"]);
  const gad = devices.find((d) => d.deviceId === "gad")!;
  assert.equal(gad.poolAdmissionTier, "tier-1-awai-vm-android");
  const levi = devices.find((d) => d.deviceId === "mac-mini-levi")!;
  assert.equal(levi.poolAdmissionTier, "tier-2-macos-seatbelt");
  assert.equal(levi.isolationBackend, "macos-seatbelt");
});

test("unmeasured capacity is never guessed: inventory nodes without observations are ineligible", () => {
  const nodes = poolNodesFromInventory(loadRecordedInventory());
  const result = evaluateWorkerOffloadPool(nodes, NOW);
  assert.equal(result.selectedHostId, null);
  assert.equal(result.dispatchOrigin, "none");
  for (const c of result.candidates) assert.equal(c.eligible, false, c.hostId);
});

test("murakumo reserved hosts and unreachable 7735HS stay out of general dispatch", () => {
  const reserved = node({ hostId: "levi-lan", deviceId: "mac-mini-levi", tier: "tier-2-macos-seatbelt", isolationBackend: "macos-seatbelt", murakumoReserved: true });
  assert.match(evaluateNodeEligibility(reserved, NOW).join(","), /murakumo-reserved-headroom/);
  const unit = node({ hostId: "7735hs-mq", deviceId: "7735hs-mq", reachable: false });
  assert.match(evaluateNodeEligibility(unit, NOW).join(","), /unreachable/);
  const stale = node({ observedAt: "2026-12-20T10:00:00Z" });
  assert.match(evaluateNodeEligibility(stale, NOW).join(","), /stale-or-invalid-observation/);
});

test("saturated 21mbp (free storage < 50 GiB) goes offload-first to tier-1 gad", () => {
  const hub = node({ hostId: "21mbp", deviceId: "21mbp", tier: null, isolationBackend: null, is21mbpThinController: true, diskFreeGiB: 31 });
  const gad = node({});
  const saturation = evaluateThinController(hub);
  assert.equal(saturation.saturated, true);
  assert.equal(saturation.mode, "offload-first");
  assert.match(saturation.reasons.join(","), /free-storage<50GiB/);
  const result = evaluateWorkerOffloadPool([hub, gad], NOW);
  assert.equal(result.thinController.mode, "offload-first");
  assert.equal(result.selectedHostId, "gad");
  assert.equal(result.dispatchOrigin, "offloaded");
  assert.equal(result.reservedMurakumoHeadroomNodes, 2);
});

test("observed inventory nodes admit tier-1 before tier-2 and honor Splash and disk floors", () => {
  const obs = (hostId: string): PoolNodeObservation => ({ hostId, observedAt: FRESH, loadPerCore: 0.5, reclaimableRamGiB: 8, diskFreeGiB: 80, workerCap: 2, activeWorkers: 0 });
  const observations = new Map(["gad", "jacob-lan", "7735hs-mq"].map((h) => [h, obs(h)]));
  const nodes = poolNodesFromInventory(loadRecordedInventory(), observations);
  const result = evaluateWorkerOffloadPool(nodes, NOW);
  assert.equal(result.selectedHostId, "7735hs-mq");
  const jacob = result.candidates.find((c) => c.hostId === "jacob-lan")!;
  assert.match(jacob.ineligibleReasons.join(","), /reachable|tier2-isolation-backend-missing|unmeasured/);
  const thinDisk = node({ diskFreeGiB: 12 });
  assert.match(evaluateNodeEligibility(thinDisk, NOW).join(","), /disk-build-floor/);
  const thinRam = node({ reclaimableRamGiB: 0.4 });
  assert.match(evaluateNodeEligibility(thinRam, NOW).join(","), /ram-or-splash-floor/);
});
