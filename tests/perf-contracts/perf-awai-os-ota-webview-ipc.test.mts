import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import {
  MAX_N5_DELTA_RATIO,
  MAX_N5_STARTUP_IPC,
  PERF_CONTRACT_ID,
  PERF_CONTRACT_SCHEMA,
  evaluatePerfContract,
} from "./perf-awai-os-ota-webview-ipc.mts";

test("perf-awai-os-ota-webview-ipc passes N=5 and 10N=50 deterministic count budgets", () => {
  const r = evaluatePerfContract();
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.schema, PERF_CONTRACT_SCHEMA);
  assert.equal(r.contractId, PERF_CONTRACT_ID);
  assert.equal(r.wallClockMs, "unmeasured");
  assert.equal(r.liveCuttlefishExecuted, false);
  assert.equal(r.liveCuttlefishStatus, "unmeasured");
  assert.equal(r.proposalOnly, true);
  assert.equal(r.grantsAuthority, false);
  assert.equal(r.dataEqualsAuthority, false);

  assert.ok(r.n5.ota.deltaRatio <= MAX_N5_DELTA_RATIO);
  assert.ok(r.n5.boot.startupIpcRoundTrips <= MAX_N5_STARTUP_IPC);
  assert.equal(r.n50.boot.startupIpcRoundTrips, r.n5.boot.startupIpcRoundTrips);
  assert.equal(r.n50.boot.mountedAtStartup, 1);
  assert.equal(r.n50.boot.deferredDapps, 49);
  assert.equal(r.n50.ota.changedBlocks, r.n5.ota.changedBlocks);
  assert.deepEqual(
    r.n50.proportionalitySweep.map((s) => s.changedBlocks),
    [1, 4, 8],
  );
});

test("eager mount strategy fails N=5 and 10N=50 O(1) IPC budgets", () => {
  const r = evaluatePerfContract({ mountStrategy: "eager" });
  assert.equal(r.ok, false);
  assert.equal(r.checks.find((c) => c.id === "n5-startup-webview157-ipc-le-5")?.passed, false);
  assert.equal(r.checks.find((c) => c.id === "n50-lazy-mount-startup-ipc-o1")?.passed, false);
});

test("full-image OTA mode fails <=15% delta and changed-block proportionality checks", () => {
  const r = evaluatePerfContract({ otaMode: "full-image" });
  assert.equal(r.ok, false);
  assert.equal(r.checks.find((c) => c.id === "n5-ota-delta-le-15pct")?.passed, false);
  assert.equal(r.checks.find((c) => c.id === "n50-ota-delta-proportional-to-changed-blocks-only")?.passed, false);
});

test("CLI --check --json exits 0 with valid report", () => {
  const proc = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "perf-awai-os-ota-webview-ipc.mts"), "--check", "--json"],
    { encoding: "utf8" },
  );
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.wallClockMs, "unmeasured");
  assert.equal(parsed.liveCuttlefishStatus, "unmeasured");
});
