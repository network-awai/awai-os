import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PIPELINE_POLICY,
  PIPELINE_FUNCTION_SPECS,
  computeTocPipelineDrum,
  evaluateCdDeliveryGate,
  evaluateCdDeploymentGate,
  evaluateCiReadiness,
  evaluateCsFailClosed,
  evaluateCutoverReadiness,
  generateDailyKaizenPlan,
  planRobotnixLayeredBuild,
  type CdDeliveryCandidateRecord,
  type CsSecurityGateRecord,
} from "./pipeline-functions.mts";
import {
  auditLegacyCutover,
  createEmptyPipelineState,
  executeOsdkPipeline,
  measureRobotnixCapability,
  runDailyKaizenCycle,
} from "./pipeline-ops.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("compiled pipeline-ontology.json contains Interfaces, SharedPropertyTypes, Objects, Links, and Actions", () => {
  const ir = JSON.parse(readFileSync(path.join(HERE, "pipeline-ontology.json"), "utf8")) as {
    ontology: {
      sharedPropertyTypes: Record<string, unknown>;
      interfaceTypes: Record<string, unknown>;
      objectTypes: Record<string, unknown>;
      linkTypes: Record<string, unknown>;
      actionTypes: Record<string, unknown>;
    };
  };
  assert.equal(Object.keys(ir.ontology.sharedPropertyTypes).length, 14);
  assert.equal(Object.keys(ir.ontology.interfaceTypes).length, 3);
  assert.equal(Object.keys(ir.ontology.objectTypes).length, 11);
  assert.equal(Object.keys(ir.ontology.linkTypes).length, 10);
  assert.equal(Object.keys(ir.ontology.actionTypes).length, 16);
  assert.equal(PIPELINE_FUNCTION_SPECS.length, 8);
});

test("measureRobotnixCapability accurately detects pinned rev, eval readiness, and gad disk deficit", () => {
  const snap = measureRobotnixCapability({
    runId: "run:test-robotnix",
    skipRemote: true,
    gadFreeGiBOverride: 47.2,
    nowIso: "2026-12-12T04:00:00Z",
  });
  assert.equal(snap.robotnixRev, "b731f1aa2bfd26763714495a12ad50f6a9bd12ca");
  assert.equal(snap.androidVersion, 17);
  assert.equal(snap.apiLevel, 37);
  assert.equal(snap.evalOk, true);
  assert.equal(snap.efiGoldenOk, true);
  assert.equal(snap.abStagingOk, true);
  assert.equal(snap.fullImgBuilt, false);
  assert.equal(snap.diskRequiredGiB, 250);
  assert.equal(snap.gadFreeGiB, 47.2);
  assert.equal(snap.diskGapGiB, 202.8);
  assert.match(snap.blockingGap, /full-img-not-built/);
  assert.match(snap.blockingGap, /gad-disk-deficit-202\.8GiB/);
});

test("end-to-end OSDK CI -> CS -> CD1 (Delivery) -> CD2 (cuttlefish-ci auto-deploy) succeeds & records receipts", () => {
  const state = createEmptyPipelineState();
  const res = executeOsdkPipeline({
    state,
    robotnixMode: "eval-only",
    targetChannel: "cuttlefish-ci",
    skipRemote: true,
    gadFreeGiBOverride: 47.2,
    nowIso: "2026-12-12T04:05:00Z",
  });

  assert.equal(res.ciResult.ciReady, true);
  assert.equal(res.csResult.csPassed, true);
  assert.equal(res.csResult.verdict, "pass");
  assert.equal(res.cd1Result?.deliveryReady, true);
  assert.equal(res.cd1Result?.humanShipDecisionRequired, true);
  assert.equal(res.cd1Result?.productionShipAllowed, false); // CD1 preserves human ship decision!
  assert.equal(res.cd2Result?.mode, "continuous-deployment-auto");
  assert.equal(res.cd2Result?.deployAllowed, true);
  assert.equal(res.cd2Rollout?.rolloutState, "live");
  assert.equal(res.tocSnapshot.drumResource, "ci-robotnix-disk");
  assert.equal(res.run.overallStatus, "passed");
  assert.ok(state.receipts.some((r) => r.mode === "VALIDATE_ONLY" && r.result === "VALID"));
  assert.ok(state.receipts.some((r) => r.mode === "VALIDATE_AND_EXECUTE" && r.result === "VALID"));
});

test("CD2 fails closed on production-ota until human CD1 approval AND owner-1password-signed exist", () => {
  const state = createEmptyPipelineState();
  const res = executeOsdkPipeline({
    state,
    robotnixMode: "eval-only",
    targetChannel: "production-ota",
    skipRemote: true,
    gadFreeGiBOverride: 47.2,
    nowIso: "2026-12-12T04:06:00Z",
  });

  assert.equal(res.cd1Result?.deliveryReady, true);
  assert.equal(res.cd2Result?.mode, "continuous-delivery-human-gated");
  assert.equal(res.cd2Result?.deployAllowed, false);
  assert.equal(res.cd2Rollout?.rolloutState, "blocked-human-gate");
  assert.equal(res.run.overallStatus, "awaiting-human-approval");
  assert.ok(state.receipts.some((r) => r.actionName === "execute-cd-deployment" && r.result === "INVALID"));

  // Once approved & owner-1password-signed, production-ota gate passes, and unhealthy canary triggers rollback.
  const approvedCandidate: CdDeliveryCandidateRecord = {
    ...res.cd1Candidate!,
    humanApprovalState: "approved",
    approvedBy: "owner:jun",
    approvedAt: "2026-12-12T04:10:00Z",
    approvalRef: "linear:AWAI-4349#ship-go",
    signingState: "owner-1password-signed",
  };
  const healthyProd = evaluateCdDeploymentGate(
    approvedCandidate,
    {
      targetChannel: "production-ota",
      commitSha: approvedCandidate.commitSha,
      canaryHealthScore: 0.99,
      failedUnits: 0,
      rollbackTargetSha256: "prev-stable-sha256",
    },
    DEFAULT_PIPELINE_POLICY,
  );
  assert.equal(healthyProd.deployAllowed, true);
  assert.equal(healthyProd.shouldRollback, false);

  const unhealthyCanary = evaluateCdDeploymentGate(
    approvedCandidate,
    {
      targetChannel: "production-ota",
      commitSha: approvedCandidate.commitSha,
      canaryHealthScore: 0.82,
      failedUnits: 1,
      rollbackTargetSha256: "prev-stable-sha256",
    },
    DEFAULT_PIPELINE_POLICY,
  );
  assert.equal(unhealthyCanary.shouldRollback, true);
  assert.match(unhealthyCanary.rollbackReason, /automatic rollback/i);
});

test("CS fail-closed rejects unknown verdict, critical findings, or .sh/.mjs violation and blocks CD1", () => {
  const run = { runId: "run:cs-neg", commitSha: "abc1234567890", robotnixMode: "eval-only" as const };
  const badGates: CsSecurityGateRecord[] = [
    {
      gateId: "cs:1",
      runId: run.runId,
      displayName: "Zero .sh/.mjs",
      phase: "cs",
      gateKind: "zero-sh-mjs-lint",
      status: "failed",
      executionPlane: "awai-vm-linux",
      commitSha: run.commitSha,
      csVerdict: "fail",
      criticalFindings: 1,
      highFindings: 0,
      zeroShellMjsVerified: false,
      secretScanClean: true,
      greenCrossReviewed: true,
      sbomDigestSha256: "a".repeat(64),
      remediationRequired: "Remove bad.sh",
      touchTimeSeconds: 0.2,
      waitTimeSeconds: 0,
      evidenceSha256: "b".repeat(64),
      recordedAt: "2026-12-12T04:00:00Z",
    },
  ];
  const cs = evaluateCsFailClosed(run, badGates, DEFAULT_PIPELINE_POLICY);
  assert.equal(cs.csPassed, false);
  assert.equal(cs.verdict, "fail");
  assert.ok(cs.missingGates.length >= 3);

  const cd1 = evaluateCdDeliveryGate(
    run,
    [],
    badGates,
    {
      candidateId: "cd1:neg",
      runId: run.runId,
      releaseLabel: "neg",
      phase: "cd-delivery",
      status: "blocked",
      executionPlane: "awai-vm-linux",
      commitSha: run.commitSha,
      artifactKind: "osdk-bundle",
      artifactSha256: "c".repeat(64),
      signingState: "vm-test-key",
      csVerdict: "fail",
      sbomDigestSha256: "a".repeat(64),
      deliveryReady: false,
      humanApprovalState: "pending",
      approvedBy: "",
      approvedAt: "",
      approvalRef: "",
      storeExpiryAt: "",
      blockedReasons: "",
      touchTimeSeconds: 0.1,
      waitTimeSeconds: 0,
      evidenceSha256: "d".repeat(64),
      recordedAt: "2026-12-12T04:00:00Z",
    },
    DEFAULT_PIPELINE_POLICY,
  );
  assert.equal(cd1.deliveryReady, false);
  assert.equal(cd1.productionShipAllowed, false);
});

test("CI full-img-ota mode fails closed when Robotnix full img is not built, and daily-kaizen deduplicates per JST date", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "awai-pipeline-test-"));
  try {
    const ledger = path.join(tmp, "pipeline-ledger.jsonl");
    const state = createEmptyPipelineState();

    const day1a = runDailyKaizenCycle({
      state,
      ledgerPath: ledger,
      skipRemote: true,
      gadFreeGiBOverride: 47.2,
      nowIso: "2026-12-12T04:10:00Z",
    });
    assert.equal(day1a.kaizenPlan.deduplicated, false);
    assert.equal(day1a.kaizenPlan.targetConstraint, "ci-robotnix-disk");
    assert.equal(state.dailyImprovements.length, 1);

    // Second run same JST date deduplicates daily improvement record.
    const day1b = runDailyKaizenCycle({
      state,
      ledgerPath: ledger,
      skipRemote: true,
      gadFreeGiBOverride: 47.2,
      nowIso: "2026-12-12T05:10:00Z",
    });
    assert.equal(day1b.kaizenPlan.deduplicated, true);
    assert.equal(state.dailyImprovements.length, 1);

    const lines = readFileSync(ledger, "utf8").trim().split("\n");
    assert.equal(lines.length, 2);

    // Check full-img-ota CI readiness fails closed when fullImgBuilt === false.
    const fullImgCi = evaluateCiReadiness(
      { runId: day1a.summary.run.runId, commitSha: day1a.summary.run.commitSha, robotnixMode: "full-img-ota" },
      state.ciStages,
      day1a.summary.robotnix,
    );
    assert.equal(fullImgCi.ciReady, false);
    assert.ok(fullImgCi.missingRequiredStages.includes("robotnix-full-img"));

    // Verify TOC Drum prioritizes CS block over Robotnix disk when CS fails.
    const tocWithCsFail = computeTocPipelineDrum({
      snapshotId: "toc:cs-fail",
      runId: "run:cs-fail",
      windowDate: "2026-12-12",
      runs: state.runs,
      ciStages: state.ciStages,
      csGates: [{ ...state.csGates[0]!, csVerdict: "fail", criticalFindings: 1 }],
      candidates: state.deliveryCandidates,
      rollouts: state.deploymentRollouts,
      robotnix: day1a.summary.robotnix,
      measuredAt: "2026-12-12T04:15:00Z",
    });
    assert.equal(tocWithCsFail.drumResource, "cs-security-gate");
    assert.equal(tocWithCsFail.bufferZone, "red");

    const planCs = generateDailyKaizenPlan(tocWithCsFail, day1a.summary.robotnix, [], "2026-12-12");
    assert.equal(planCs.targetConstraint, "cs-security-gate");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("planRobotnixLayeredBuild minimizes cache diffs across all 4 layers and fails closed on < 250 GiB base OS rebuilds", () => {
  const snapLowDisk = measureRobotnixCapability({
    runId: "run:layers",
    skipRemote: true,
    gadFreeGiBOverride: 47.2,
  });
  assert.equal(snapLowDisk.ciWorkflowWired, true);
  assert.equal(snapLowDisk.prebuiltOverlayWired, true);

  // Layer 0: OSDK / docs only -> zero OS rebuild (saves 180m / 249 GiB)
  const l0 = planRobotnixLayeredBuild(["android/desktop/pc-ab-device/osdk/pipeline-ops.mts"], snapLowDisk);
  assert.equal(l0.layerKind, "zero-os-rebuild");
  assert.equal(l0.avoidedFullAospRebuild, true);
  assert.equal(l0.savedMinutes, 180);

  // Layer 1: EFI device profiles -> efi-golden-staging (< 2 GiB, avoids full AOSP)
  const l1 = planRobotnixLayeredBuild(["android/desktop/pc-ab-device/devices/7735hs-shipment-1.json"], snapLowDisk);
  assert.equal(l1.layerKind, "efi-golden-staging");
  assert.equal(l1.avoidedFullAospRebuild, true);
  assert.ok(l1.nixTargets.includes(".#checks.x86_64-linux.efi-profiles-golden"));

  // Layer 2: Agent Home / apps -> prebuilt-app-overlay (swaps APKs onto pinned base OS, avoids full AOSP)
  const l2 = planRobotnixLayeredBuild(["android/agent-home/src/App.tsx", "apps/yotei/src/index.ts"], snapLowDisk);
  assert.equal(l2.layerKind, "prebuilt-app-overlay");
  assert.equal(l2.avoidedFullAospRebuild, true);
  assert.deepEqual(l2.rebuiltApps, ["agent-home", "yotei"]);
  assert.equal(l2.allowedOnCurrentDisk, true);

  // Layer 3: Base OS patch -> base-os-derivation (fails closed when gad < 250 GiB, allows with ccache when >= 250 GiB)
  const l3Blocked = planRobotnixLayeredBuild(["android/desktop/mainline-generic/patches/launcher3-pin-taskbar-by-default.patch"], snapLowDisk);
  assert.equal(l3Blocked.layerKind, "base-os-derivation");
  assert.equal(l3Blocked.avoidedFullAospRebuild, false);
  assert.equal(l3Blocked.allowedOnCurrentDisk, false);
  assert.equal(l3Blocked.ccacheRecommended, true);

  const l3Allowed = planRobotnixLayeredBuild(
    ["android/desktop/mainline-generic/patches/launcher3-pin-taskbar-by-default.patch"],
    { ...snapLowDisk, gadFreeGiB: 320 },
  );
  assert.equal(l3Allowed.allowedOnCurrentDisk, true);
  assert.ok(l3Allowed.nixTargets.includes(".#robotnixConfigurations.awai-pc-ab.img"));
});

test("auditLegacyCutover fails closed until debug & >= 3 consecutive green delivery runs pass, prioritizing .mjs/.sh workflows first", () => {
  const state = createEmptyPipelineState();
  // After 2 green runs (< 3 required), cutover MUST fail closed.
  for (let i = 0; i < 2; i += 1) {
    executeOsdkPipeline({
      state,
      skipRemote: true,
      gadFreeGiBOverride: 47.2,
      nowIso: `2026-12-12T05:0${i}:00Z`,
    });
  }
  const blocked = auditLegacyCutover({ state, debugCycleStable: true, skipRemote: true, gadFreeGiBOverride: 47.2 });
  assert.equal(blocked.readiness.cutoverReady, false);
  assert.equal(blocked.readiness.consecutiveGreenDeliveryRuns, 2);
  assert.ok(blocked.readiness.eligibleReplacements.length === 0);
  assert.ok(state.legacyReplacements.length >= 7); // remaining legacy workflows + manual AOSP + emulator-5554 debug
  assert.equal(state.legacyReplacements.some((r) => r.replacementId === "legacy:wf:android-qa-scope"), false);
  assert.equal(state.legacyReplacements.some((r) => r.replacementId === "legacy:wf:same-build-kit"), false);
  assert.equal(state.legacyReplacements.some((r) => r.replacementId === "legacy:wf:murakumo-phi-path"), false);
  assert.equal(state.legacyReplacements.some((r) => r.replacementId === "legacy:wf:otehon-yotei"), false);

  // 3rd green run unlocks cutover for CI/debug items (with .mjs workflows prioritized first!), while manual AOSP stays held until fullImgBuilt=true.
  executeOsdkPipeline({
    state,
    skipRemote: true,
    gadFreeGiBOverride: 47.2,
    nowIso: "2026-12-12T05:03:00Z",
  });
  const unlocked = auditLegacyCutover({ state, debugCycleStable: true, skipRemote: true, gadFreeGiBOverride: 47.2 });
  assert.equal(unlocked.readiness.cutoverReady, true);
  assert.equal(unlocked.readiness.consecutiveGreenDeliveryRuns, 3);
  assert.ok(unlocked.readiness.eligibleReplacements.length >= 6);
  assert.equal(unlocked.readiness.eligibleReplacements[0]!.hasForbiddenShMjs, true);
  assert.ok(unlocked.readiness.heldReplacements.some((r) => r.replacementId === "legacy:manual-aosp-full-img-build"));

  // Tracked legacy workflows already removed from disk transition to "replaced" via OSDK execute-legacy-cutover.
  state.legacyReplacements.push(
    {
      replacementId: "legacy:wf:android-qa-scope",
      policyId: state.policy.policyId,
      legacyPath: ".github/workflows/android-qa-scope.yml",
      legacyKind: "github-workflow",
      replacementPhase: "ci",
      cutoverState: "ready-for-cutover",
      priorityOrder: 11,
      hasForbiddenShMjs: true,
      requiresFullRobotnixImg: false,
      consecutiveGreenRuns: 3,
      requiredGreenRuns: 3,
      debugCycleStable: true,
      deliveryCycleStable: true,
      replacementTarget: ".github/workflows/cicscd-toc-osdk.yml + pipeline-ops.mts",
      drumResource: "ci-robotnix-disk",
      bufferZone: "yellow",
      verifiedAt: "2026-12-13T01:44:31Z",
    },
    {
      replacementId: "legacy:wf:same-build-kit",
      policyId: state.policy.policyId,
      legacyPath: ".github/workflows/same-build-kit.yml",
      legacyKind: "github-workflow",
      replacementPhase: "ci",
      cutoverState: "ready-for-cutover",
      priorityOrder: 15,
      hasForbiddenShMjs: true,
      requiresFullRobotnixImg: false,
      consecutiveGreenRuns: 3,
      requiredGreenRuns: 3,
      debugCycleStable: true,
      deliveryCycleStable: true,
      replacementTarget: ".github/workflows/cicscd-toc-osdk.yml + pipeline-ops.mts",
      drumResource: "ci-robotnix-disk",
      bufferZone: "yellow",
      verifiedAt: "2026-12-14T00:00:00Z",
    },
    {
      replacementId: "legacy:wf:murakumo-phi-path",
      policyId: state.policy.policyId,
      legacyPath: ".github/workflows/murakumo-phi-path.yml",
      legacyKind: "github-workflow",
      replacementPhase: "ci",
      cutoverState: "ready-for-cutover",
      priorityOrder: 12,
      hasForbiddenShMjs: true,
      requiresFullRobotnixImg: false,
      consecutiveGreenRuns: 3,
      requiredGreenRuns: 3,
      debugCycleStable: true,
      deliveryCycleStable: true,
      replacementTarget: ".github/workflows/cicscd-toc-osdk.yml + pipeline-ops.mts",
      drumResource: "ci-robotnix-disk",
      bufferZone: "yellow",
      verifiedAt: "2026-12-15T00:00:00Z",
    },
    {
      replacementId: "legacy:wf:otehon-yotei",
      policyId: state.policy.policyId,
      legacyPath: ".github/workflows/otehon-yotei.yml",
      legacyKind: "github-workflow",
      replacementPhase: "ci",
      cutoverState: "ready-for-cutover",
      priorityOrder: 13,
      hasForbiddenShMjs: true,
      requiresFullRobotnixImg: false,
      consecutiveGreenRuns: 3,
      requiredGreenRuns: 3,
      debugCycleStable: true,
      deliveryCycleStable: true,
      replacementTarget: ".github/workflows/cicscd-toc-osdk.yml + pipeline-ops.mts",
      drumResource: "ci-robotnix-disk",
      bufferZone: "yellow",
      verifiedAt: "2026-12-16T00:00:00Z",
    },
  );
  const afterCutover = auditLegacyCutover({ state, debugCycleStable: true, skipRemote: true, gadFreeGiBOverride: 47.2 });
  for (const id of [
    "legacy:wf:android-qa-scope",
    "legacy:wf:same-build-kit",
    "legacy:wf:murakumo-phi-path",
    "legacy:wf:otehon-yotei",
  ]) {
    const replacedRec = state.legacyReplacements.find((r) => r.replacementId === id);
    assert.equal(replacedRec?.cutoverState, "replaced");
    assert.equal(replacedRec?.bufferZone, "green");
    assert.equal(replacedRec?.hasForbiddenShMjs, false);
    assert.equal(
      afterCutover.readiness.eligibleReplacements.some((r) => r.replacementId === id),
      false,
    );
    assert.ok(
      state.receipts.some(
        (r) =>
          r.actionName === "execute-legacy-cutover" &&
          r.targetId === id &&
          r.mode === "VALIDATE_AND_EXECUTE" &&
          r.result === "VALID",
      ),
    );
  }

  // Unstable debug cycle blocks cutover even with >= 3 green delivery runs!
  const debugUnstable = evaluateCutoverReadiness({
    runs: state.runs,
    robotnix: unlocked.robotnix,
    replacements: state.legacyReplacements,
    debugCycleStable: false,
  });
  assert.equal(debugUnstable.cutoverReady, false);
});
