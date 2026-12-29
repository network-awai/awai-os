import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import {
  GOLDEN_JOURNEY_SCHEMA,
  LIVE_CUTTLEFISH_TARGET,
  runAllGoldenJourneys,
  runAwaifsMountPersistJourney,
  runCuttlefishBootWebviewJourney,
  runOtaDeltaRollbackJourney,
  runSandboxEgressIsolationJourney,
} from "./awai-os-golden-journeys.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

test("gj-awai-os-01-cuttlefish-boot-webview passes deterministically with honest unmeasured live marker", async () => {
  const r = await runCuttlefishBootWebviewJourney();
  assert.equal(r.journeyId, "gj-awai-os-01-cuttlefish-boot-webview");
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.executionMode, "osdk-contract-deterministic");
  assert.equal(r.liveCuttlefishTarget, LIVE_CUTTLEFISH_TARGET);
  assert.equal(r.liveCuttlefishExecuted, false);
  assert.equal(r.liveCuttlefishStatus, "unmeasured");
  assert.equal(r.realDeviceAcceptanceCompleted, false);
  assert.equal(r.macosGuiTccUsed, false);
  assert.equal(r.proposalOnly, true);
  assert.equal(r.grantsAuthority, false);
  assert.equal(r.dataEqualsAuthority, false);
  assert.ok(r.checks.every((c) => c.passed));
});

test("gj-awai-os-02-ota-delta-rollback passes deterministically and isolates physical flashing as owner-only", async () => {
  const r = await runOtaDeltaRollbackJourney();
  assert.equal(r.journeyId, "gj-awai-os-02-ota-delta-rollback");
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.executionMode, "osdk-contract-deterministic");
  assert.equal(r.liveCuttlefishExecuted, false);
  assert.equal(r.liveCuttlefishStatus, "unmeasured");
  assert.equal(r.physicalFlashAttempted, false);
  assert.equal(r.physicalFlashRequiresOwner, true);
  assert.equal(r.realDeviceAcceptanceCompleted, false);
  assert.equal(r.macosGuiTccUsed, false);
  assert.ok(r.checks.every((c) => c.passed));
});

test("gj-awai-os-03-awaifs-mount-persist verifies snapshot round-trip SHA-256 parity with zero host mounts", async () => {
  const r = await runAwaifsMountPersistJourney();
  assert.equal(r.journeyId, "gj-awai-os-03-awaifs-mount-persist");
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.executionMode, "osdk-contract-deterministic");
  assert.equal(r.liveCuttlefishExecuted, false);
  assert.equal(r.liveCuttlefishStatus, "unmeasured");
  assert.equal(r.hostMountsCount, 0);
  assert.equal(r.macosWorktreesCreated, 0);
  assert.equal(r.macosGuiTccUsed, false);
  assert.ok(r.checks.every((c) => c.passed));
});

test("gj-awai-os-04-sandbox-egress-isolation enforces --network=none, ADR-0093 zero secrets, and zero leftovers", async () => {
  const r = await runSandboxEgressIsolationJourney();
  assert.equal(r.journeyId, "gj-awai-os-04-sandbox-egress-isolation");
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.executionMode, "osdk-contract-deterministic");
  assert.equal(r.liveCuttlefishExecuted, false);
  assert.equal(r.liveCuttlefishStatus, "unmeasured");
  assert.equal(r.networkMode, "none");
  assert.equal(r.egressDenied, true);
  assert.equal(r.leftoverProcessCount, 0);
  assert.equal(r.secretsDetected, 0);
  assert.equal(r.macosGuiTccUsed, false);
  assert.ok(r.checks.every((c) => c.passed));
});

test("suite runner CLI emits valid JSON with all four canonical journeys", async () => {
  const report = await runAllGoldenJourneys();
  assert.equal(report.ok, true);
  assert.equal(report.schema, GOLDEN_JOURNEY_SCHEMA);
  assert.equal(report.journeys.length, 4);

  const proc = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, "tests/golden-journeys/awai-os-golden-journeys.mts"), "--check", "--json"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.liveCuttlefishStatus, "unmeasured");
  assert.deepEqual(
    parsed.journeys.map((j: { journeyId: string }) => j.journeyId),
    [
      "gj-awai-os-01-cuttlefish-boot-webview",
      "gj-awai-os-02-ota-delta-rollback",
      "gj-awai-os-03-awaifs-mount-persist",
      "gj-awai-os-04-sandbox-egress-isolation",
    ],
  );
});
