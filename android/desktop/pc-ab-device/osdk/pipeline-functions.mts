// Palantir OSDK Functions for Awai OS CI / CS / CD1 (Delivery) / CD2 (Deployment) & TOC Governance.
//
// Pure, deterministic, fail-closed TypeScript functions paired 1:1 with pipeline-ontology.mts
// (zero runtime dependency on @osdk/maker so Node/CLI/Yataverse execute directly without maker global state):
//   1. evaluateCiReadiness      (CI)
//   2. evaluateCsFailClosed     (CS)
//   3. evaluateCdDeliveryGate   (CD1: Continuous Delivery — release-ready automated, human ship judgment)
//   4. evaluateCdDeploymentGate (CD2: Continuous Deployment — auto-deploy eligible rings + canary rollback)
//   5. computeTocPipelineDrum   (TOC 5 Focusing Steps + Drum-Buffer-Rope + Flow Efficiency)
//   6. generateDailyKaizenPlan  (Daily single-constraint improvement engine)

export const PIPELINE_PHASES = ["ci", "cs", "cd-delivery", "cd-deployment"] as const;
export type PipelinePhase = (typeof PIPELINE_PHASES)[number];

export const PIPELINE_STAGE_STATUSES = [
  "queued",
  "running",
  "passed",
  "failed",
  "blocked",
  "awaiting-human-approval",
  "rolled-back",
] as const;
export type PipelineStageStatus = (typeof PIPELINE_STAGE_STATUSES)[number];

export const EXECUTION_PLANES = ["awai-vm-linux", "awai-vm-android", "gad-baremetal-kvm", "github-actions"] as const;
export type ExecutionPlane = (typeof EXECUTION_PLANES)[number];

export const ROBOTNIX_MODES = ["eval-only", "staging-and-efi", "full-img-ota"] as const;
export type RobotnixMode = (typeof ROBOTNIX_MODES)[number];

export const ROBOTNIX_CACHE_LAYERS = [
  "zero-os-rebuild",
  "efi-golden-staging",
  "prebuilt-app-overlay",
  "base-os-derivation",
] as const;
export type RobotnixCacheLayerKind = (typeof ROBOTNIX_CACHE_LAYERS)[number];

export const CI_STAGE_KINDS = [
  "robotnix-eval",
  "robotnix-efi-golden",
  "robotnix-ab-staging",
  "robotnix-full-img",
  "osdk-compile-test",
  "cuttlefish-ui-89",
  "vm-boot-test",
] as const;
export type CiStageKind = (typeof CI_STAGE_KINDS)[number];

export const CS_GATE_KINDS = [
  "zero-sh-mjs-lint",
  "secret-and-key-scan",
  "avb-dmverity-check",
  "green-cross-egress-audit",
  "sbom-provenance-slsa",
  "cve-dependency-gate",
  "sepolicy-neverallow-check",
] as const;
export type CsGateKind = (typeof CS_GATE_KINDS)[number];

export const CS_VERDICTS = ["pass", "fail", "unknown"] as const;
export type CsVerdict = (typeof CS_VERDICTS)[number];

export const CD_ARTIFACT_KINDS = ["factory-image", "ota-package", "efi-gbl", "robotnix-img", "osdk-bundle"] as const;
export type CdArtifactKind = (typeof CD_ARTIFACT_KINDS)[number];

export const SIGNING_STATES = ["unsigned", "vm-test-key", "owner-1password-signed"] as const;
export type SigningState = (typeof SIGNING_STATES)[number];

export const HUMAN_APPROVAL_STATES = ["pending", "approved", "rejected", "held"] as const;
export type HumanApprovalState = (typeof HUMAN_APPROVAL_STATES)[number];

export const CD2_CHANNELS = ["cuttlefish-ci", "gad-kvm-staging", "canary-fleet", "production-ota"] as const;
export type Cd2Channel = (typeof CD2_CHANNELS)[number];

export const CD2_AUTO_DEPLOY_CHANNELS: readonly Cd2Channel[] = ["cuttlefish-ci", "gad-kvm-staging"];
export const CD2_HUMAN_GATED_CHANNELS: readonly Cd2Channel[] = ["canary-fleet", "production-ota"];

export const ROLLOUT_STATES = [
  "queued",
  "deploying",
  "verifying-canary",
  "live",
  "rolled-back",
  "blocked-human-gate",
] as const;
export type RolloutState = (typeof ROLLOUT_STATES)[number];

export const TOC_DRUM_RESOURCES = [
  "ci-robotnix-disk",
  "ci-build-compute",
  "cs-security-gate",
  "cd1-human-approval-buffer",
  "cd2-rollout-canary",
  "balanced-flow",
] as const;
export type TocDrumResource = (typeof TOC_DRUM_RESOURCES)[number];

export const GOLDRATT_ZONES = ["green", "yellow", "red"] as const;
export type GoldrattZone = (typeof GOLDRATT_ZONES)[number];

export const LEGACY_PIPELINE_KINDS = [
  "github-workflow",
  "manual-build-script",
  "debug-harness",
  "ota-delivery-script",
] as const;
export type LegacyPipelineKind = (typeof LEGACY_PIPELINE_KINDS)[number];

export const CUTOVER_STATES = [
  "shadow",
  "canary",
  "ready-for-cutover",
  "replaced",
  "retired",
] as const;
export type CutoverState = (typeof CUTOVER_STATES)[number];

export interface PipelineFunctionSpec {
  apiName: string;
  phase: PipelinePhase | "toc-governance" | "daily-kaizen";
  description: string;
  inputs: readonly string[];
  outputs: readonly string[];
  failClosedInvariants: readonly string[];
}

export const PIPELINE_FUNCTION_SPECS: readonly PipelineFunctionSpec[] = [
  {
    apiName: "evaluateCiReadiness",
    phase: "ci",
    description: "Evaluates CI stages (OSDK compile/test, Robotnix eval/efi-golden/ab-staging/img, Cuttlefish 89 UI) and calculates CI flow efficiency & Robotnix cache hit rate.",
    inputs: ["PipelineRun", "CiBuildStage[]", "RobotnixCapabilitySnapshot"],
    outputs: ["ciReady", "failedStages", "missingRequiredStages", "avgNixCacheHitRatePct", "ciTouchSeconds", "ciWaitSeconds"],
    failClosedInvariants: ["Any failed or missing required CI stage blocks CS/CD1 promotion."],
  },
  {
    apiName: "evaluateCsFailClosed",
    phase: "cs",
    description: "Fail-closed Continuous Security evaluator over CsSecurityGate objects (Zero-.sh/.mjs, secrets, AVB, Green-Cross, SBOM, CVE, sepolicy).",
    inputs: ["PipelineRun", "CsSecurityGate[]", "PipelinePolicyContract"],
    outputs: ["csPassed", "verdict", "blockingGates", "criticalTotal", "highTotal", "sbomVerified"],
    failClosedInvariants: [
      "csVerdict === 'unknown' or 'fail' blocks promotion.",
      "criticalFindings > 0 blocks promotion.",
      "requireZeroShMjs && !zeroShellMjsVerified blocks promotion.",
      "!secretScanClean || !greenCrossReviewed blocks promotion.",
    ],
  },
  {
    apiName: "evaluateCdDeliveryGate",
    phase: "cd-delivery",
    description: "Computes CD1 Continuous Delivery readiness: verifies CI+CS pass, immutable SHA-256 artifact, and separates automated delivery-ready state from human ship approval.",
    inputs: ["PipelineRun", "CiBuildStage[]", "CsSecurityGate[]", "CdDeliveryCandidate", "PipelinePolicyContract"],
    outputs: ["deliveryReady", "humanShipDecisionRequired", "productionShipAllowed", "blockedReasons"],
    failClosedInvariants: [
      "deliveryReady requires CI pass + CS pass + non-empty artifactSha256 + non-empty sbomDigestSha256.",
      "productionShipAllowed requires deliveryReady + humanApprovalState === 'approved' + approvalRef + signingState === 'owner-1password-signed'.",
    ],
  },
  {
    apiName: "evaluateCdDeploymentGate",
    phase: "cd-deployment",
    description: "Computes CD2 Continuous Deployment eligibility (auto-deploy non-prod rings vs human-gated prod OTA) and automatic canary rollback trigger.",
    inputs: ["CdDeliveryCandidate", "CdDeploymentRollout", "PipelinePolicyContract"],
    outputs: ["deployAllowed", "mode", "shouldRollback", "blockedReasons"],
    failClosedInvariants: [
      "cuttlefish-ci & gad-kvm-staging auto-deploy ONLY when deliveryReady === true.",
      "canary-fleet & production-ota FAIL CLOSED unless humanApprovalState === 'approved' && signingState === 'owner-1password-signed'.",
      "canaryHealthScore < policy.minCanaryHealthScore || failedUnits > 0 triggers mandatory rollback.",
    ],
  },
  {
    apiName: "computeTocPipelineDrum",
    phase: "toc-governance",
    description: "Applies TOC 5 Focusing Steps + Drum-Buffer-Rope across CI/CS/CD1/CD2 and Robotnix disk capacity, excluding pure calendar lead-time from Drum selection.",
    inputs: ["PipelineRun[]", "CiBuildStage[]", "CsSecurityGate[]", "CdDeliveryCandidate[]", "CdDeploymentRollout[]", "RobotnixCapabilitySnapshot", "PipelinePolicyContract"],
    outputs: ["drumPhase", "drumResource", "drumUtilizationPct", "flowEfficiencyPct", "bufferZone", "exploitAction", "subordinateRule", "elevatePlan"],
    failClosedInvariants: [
      "Calendar lead-time is never selected as Drum.",
      "Robotnix disk deficit (gadFreeGiB < minGadFreeGiBForRobotnix) surfaces ci-robotnix-disk constraint explicitly.",
      "Pending CD1 approvals >= approvalBufferCap raises red zone & subordinates new starts.",
    ],
  },
  {
    apiName: "generateDailyKaizenPlan",
    phase: "daily-kaizen",
    description: "Selects exactly ONE highest-leverage constraint improvement per day based on the active TOC Drum snapshot and Robotnix readiness gaps.",
    inputs: ["TocBottleneckSnapshot", "RobotnixCapabilitySnapshot", "DailyPipelineImprovement[]"],
    outputs: ["dateJst", "targetConstraint", "hypothesis", "recommendedAction", "expectedDeltaMetric", "deduplicated"],
    failClosedInvariants: ["Enforces single-constraint daily focus (WIP=1 improvement per day) and avoids repeating an already-open identical improvement."],
  },
  {
    apiName: "planRobotnixLayeredBuild",
    phase: "ci",
    description: "Classifies changed paths into minimum-cache-diff Robotnix build layers (zero-os-rebuild, efi-golden-staging, prebuilt-app-overlay, base-os-derivation) to avoid full 250 GiB AOSP rebuilds.",
    inputs: ["string[] (changedPaths)", "RobotnixCapabilitySnapshot", "PipelinePolicyContract"],
    outputs: ["layerKind", "nixTargets", "avoidedFullAospRebuild", "savedMinutes", "savedDiskGiB", "allowedOnCurrentDisk", "rebuiltApps", "ccacheRecommended", "rationale"],
    failClosedInvariants: [
      "base-os-derivation fails closed when gadFreeGiB < policy.minGadFreeGiBForRobotnix.",
      "High-churn app/UI paths route strictly to prebuilt-app-overlay without invalidating base OS derivation hash.",
    ],
  },
  {
    apiName: "evaluateCutoverReadiness",
    phase: "toc-governance",
    description:
      "Fail-closed stability gate deciding when existing legacy workflows, debug harnesses, and manual build/delivery scripts may be fully replaced by the OSDK CI/CS/CD1/CD2 + Robotnix pipeline.",
    inputs: ["PipelineRun[]", "RobotnixCapabilitySnapshot", "LegacyPipelineReplacement[]", "boolean (debugCycleStable)"],
    outputs: ["cutoverReady", "consecutiveGreenDeliveryRuns", "requiredGreenDeliveryRuns", "eligibleReplacements", "heldReplacements", "blockedReasons"],
    failClosedInvariants: [
      "Requires debugCycleStable === true AND >= requiredGreenDeliveryRuns (default 3) consecutive green OSDK CI->CS->CD1->CD2 runs.",
      "Manual AOSP/OTA build scripts remain held until robotnix.fullImgBuilt === true.",
      "Prioritizes retiring legacy workflows containing forbidden .mjs/.sh references first.",
    ],
  },
];

// ---------------------------------------------------------------------------
// Typed OSDK Record Shapes (1:1 parity with pipeline-ontology.mts)
// ---------------------------------------------------------------------------

export interface PipelinePolicyRecord {
  policyId: string;
  name: string;
  csFailClosed: boolean;
  requireZeroShMjs: boolean;
  cd1RequiresHumanShipForProduction: boolean;
  cd2AutoDeployChannelsCsv: string;
  minCanaryHealthScore: number;
  maxWipRuns: number;
  approvalBufferCap: number;
  minGadFreeGiBForRobotnix: number;
  canonicalCiExecutionPlanesCsv: string;
  forbidGithubHostedCanonicalExecution: boolean;
  updatedAt: string;
}

export const DEFAULT_PIPELINE_POLICY: PipelinePolicyRecord = {
  policyId: "policy:awai-os-cicscd-v1",
  name: "Awai OS CI/CS/CD1/CD2 Fail-Closed TOC Policy v1",
  csFailClosed: true,
  requireZeroShMjs: true,
  cd1RequiresHumanShipForProduction: true,
  cd2AutoDeployChannelsCsv: CD2_AUTO_DEPLOY_CHANNELS.join(","),
  minCanaryHealthScore: 0.95,
  maxWipRuns: 3,
  approvalBufferCap: 5,
  minGadFreeGiBForRobotnix: 250,
  canonicalCiExecutionPlanesCsv: "gad-baremetal-kvm,awai-vm-android,baremetal-kvm-selfhost,pc-7735hs-awai-os",
  forbidGithubHostedCanonicalExecution: true,
  updatedAt: "2026-12-16T00:00:00Z",
};

export interface PipelineRunRecord {
  runId: string;
  displayName: string;
  repo: string;
  commitSha: string;
  branch: string;
  policyId: string;
  robotnixMode: RobotnixMode;
  currentPhase: PipelinePhase;
  overallStatus: PipelineStageStatus;
  totalTouchSeconds: number;
  totalWaitSeconds: number;
  flowEfficiencyPct: number;
  drumResource: TocDrumResource;
  bufferZone: GoldrattZone;
  startedAt: string;
  finishedAt: string;
}

export interface CiBuildStageRecord {
  stageId: string;
  runId: string;
  displayName: string;
  phase: "ci";
  stageKind: CiStageKind;
  status: PipelineStageStatus;
  executionPlane: ExecutionPlane;
  commitSha: string;
  robotnixUsed: boolean;
  nixCacheHitRatePct: number;
  diskFreeGiB: number;
  testsPassed: number;
  testsFailed: number;
  reproducibleDigest: string;
  touchTimeSeconds: number;
  waitTimeSeconds: number;
  evidenceSha256: string;
  summary: string;
  recordedAt: string;
}

export interface CsSecurityGateRecord {
  gateId: string;
  runId: string;
  displayName: string;
  phase: "cs";
  gateKind: CsGateKind;
  status: PipelineStageStatus;
  executionPlane: ExecutionPlane;
  commitSha: string;
  csVerdict: CsVerdict;
  criticalFindings: number;
  highFindings: number;
  zeroShellMjsVerified: boolean;
  secretScanClean: boolean;
  greenCrossReviewed: boolean;
  sbomDigestSha256: string;
  remediationRequired: string;
  touchTimeSeconds: number;
  waitTimeSeconds: number;
  evidenceSha256: string;
  recordedAt: string;
}

export interface CdDeliveryCandidateRecord {
  candidateId: string;
  runId: string;
  releaseLabel: string;
  phase: "cd-delivery";
  status: PipelineStageStatus;
  executionPlane: ExecutionPlane;
  commitSha: string;
  artifactKind: CdArtifactKind;
  artifactSha256: string;
  signingState: SigningState;
  csVerdict: CsVerdict;
  sbomDigestSha256: string;
  deliveryReady: boolean;
  humanApprovalState: HumanApprovalState;
  approvedBy: string;
  approvedAt: string;
  approvalRef: string;
  storeExpiryAt: string;
  blockedReasons: string;
  touchTimeSeconds: number;
  waitTimeSeconds: number;
  evidenceSha256: string;
  recordedAt: string;
}

export interface CdDeploymentRolloutRecord {
  rolloutId: string;
  runId: string;
  candidateId: string;
  displayName: string;
  phase: "cd-deployment";
  status: PipelineStageStatus;
  executionPlane: ExecutionPlane;
  commitSha: string;
  targetChannel: Cd2Channel;
  autoDeployEligible: boolean;
  rolloutState: RolloutState;
  canaryHealthScore: number;
  rollbackTargetSha256: string;
  deployedUnits: number;
  failedUnits: number;
  rollbackTriggered: boolean;
  rollbackReason: string;
  touchTimeSeconds: number;
  waitTimeSeconds: number;
  evidenceSha256: string;
  recordedAt: string;
}

export interface RobotnixCapabilitySnapshotRecord {
  snapshotId: string;
  runId: string;
  robotnixRev: string;
  androidVersion: number;
  apiLevel: number;
  manifestProjects: number;
  evalOk: boolean;
  efiGoldenOk: boolean;
  abStagingOk: boolean;
  fullImgBuilt: boolean;
  ciWorkflowWired: boolean;
  diskRequiredGiB: number;
  gadFreeGiB: number;
  diskGapGiB: number;
  releaseSigningReady: boolean;
  standardAppsWired: boolean;
  singleSuperLayoutSet: boolean;
  contentHashLockReady: boolean;
  prebuiltOverlayWired: boolean;
  blockingGap: string;
  measuredAt: string;
}

export interface RobotnixCacheLayerRecord {
  layerId: string;
  runId: string;
  displayName: string;
  phase: "ci";
  layerKind: RobotnixCacheLayerKind;
  status: PipelineStageStatus;
  executionPlane: ExecutionPlane;
  commitSha: string;
  baseOsRevisionsSha256: string;
  derivationHash: string;
  nixTargetsCsv: string;
  changedPathsCount: number;
  cacheHit: boolean;
  avoidedFullAospRebuild: boolean;
  savedMinutes: number;
  savedDiskGiB: number;
  nixStorePath: string;
  rebuiltAppsCsv: string;
  ccacheEnabled: boolean;
  touchTimeSeconds: number;
  waitTimeSeconds: number;
  evidenceSha256: string;
  recordedAt: string;
}

export interface TocBottleneckSnapshotRecord {
  snapshotId: string;
  runId: string;
  windowDate: string;
  drumPhase: PipelinePhase;
  drumResource: TocDrumResource;
  drumUtilizationPct: number;
  avgCiLeadSeconds: number;
  avgCsLeadSeconds: number;
  avgCd1LeadSeconds: number;
  avgCd2LeadSeconds: number;
  flowEfficiencyPct: number;
  wipCount: number;
  wipCap: number;
  approvalQueueCount: number;
  approvalBufferCap: number;
  bufferZone: GoldrattZone;
  exploitAction: string;
  subordinateRule: string;
  elevatePlan: string;
  measuredAt: string;
}

export interface DailyPipelineImprovementRecord {
  improvementId: string;
  snapshotId: string;
  dateJst: string;
  targetConstraint: TocDrumResource;
  bufferZone: GoldrattZone;
  hypothesis: string;
  actionTaken: string;
  beforeMetric: string;
  afterMetric: string;
  deltaPct: number;
  outcome: "improved" | "neutral" | "regressed" | "planned";
  prUrl: string;
  linearIssueKey: string;
  recordedAt: string;
}

export interface LegacyPipelineReplacementRecord {
  replacementId: string;
  policyId: string;
  legacyPath: string;
  legacyKind: LegacyPipelineKind;
  replacementPhase: PipelinePhase | "debug-cycle";
  cutoverState: CutoverState;
  priorityOrder: number;
  hasForbiddenShMjs: boolean;
  requiresFullRobotnixImg: boolean;
  consecutiveGreenRuns: number;
  requiredGreenRuns: number;
  debugCycleStable: boolean;
  deliveryCycleStable: boolean;
  replacementTarget: string;
  drumResource: TocDrumResource;
  bufferZone: GoldrattZone;
  verifiedAt: string;
}

// ---------------------------------------------------------------------------
// Helper math
// ---------------------------------------------------------------------------

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computeFlowEfficiencyPct(touchSeconds: number, waitSeconds: number): number {
  const total = Math.max(0, touchSeconds) + Math.max(0, waitSeconds);
  if (total <= 0) return 0;
  return round2((Math.max(0, touchSeconds) / total) * 100);
}

export function goldrattZoneFromRatio(penetrationRatio: number): GoldrattZone {
  if (penetrationRatio >= 0.67) return "red";
  if (penetrationRatio >= 0.33) return "yellow";
  return "green";
}

// ---------------------------------------------------------------------------
// Function 1: evaluateCiReadiness (CI)
// ---------------------------------------------------------------------------

export const REQUIRED_CI_STAGES_BY_MODE: Record<RobotnixMode, readonly CiStageKind[]> = {
  "eval-only": ["osdk-compile-test", "robotnix-eval"],
  "staging-and-efi": ["osdk-compile-test", "robotnix-eval", "robotnix-efi-golden", "robotnix-ab-staging"],
  "full-img-ota": [
    "osdk-compile-test",
    "robotnix-eval",
    "robotnix-efi-golden",
    "robotnix-ab-staging",
    "robotnix-full-img",
    "cuttlefish-ui-89",
  ],
};

export interface CiReadinessResult {
  ciReady: boolean;
  requiredStages: readonly CiStageKind[];
  passedStages: CiStageKind[];
  failedStages: CiStageKind[];
  missingRequiredStages: CiStageKind[];
  avgNixCacheHitRatePct: number;
  ciTouchSeconds: number;
  ciWaitSeconds: number;
  flowEfficiencyPct: number;
  reasons: string[];
}

export function evaluateCiReadiness(
  run: Pick<PipelineRunRecord, "runId" | "commitSha" | "robotnixMode">,
  ciStages: readonly CiBuildStageRecord[],
  robotnix?: Pick<RobotnixCapabilitySnapshotRecord, "evalOk" | "fullImgBuilt" | "diskGapGiB" | "blockingGap"> | null,
): CiReadinessResult {
  const stages = ciStages.filter((s) => s.runId === run.runId);
  const requiredStages = REQUIRED_CI_STAGES_BY_MODE[run.robotnixMode] ?? REQUIRED_CI_STAGES_BY_MODE["eval-only"];
  const byKind = new Map<CiStageKind, CiBuildStageRecord>();
  for (const s of stages) {
    byKind.set(s.stageKind, s);
  }

  const passedStages: CiStageKind[] = [];
  const failedStages: CiStageKind[] = [];
  const missingRequiredStages: CiStageKind[] = [];
  const reasons: string[] = [];

  for (const req of requiredStages) {
    const rec = byKind.get(req);
    if (!rec) {
      missingRequiredStages.push(req);
      reasons.push(`Missing required CI stage: ${req}`);
    } else if (rec.status !== "passed" || rec.testsFailed > 0) {
      failedStages.push(req);
      reasons.push(`CI stage failed (${req}): status=${rec.status}, testsFailed=${rec.testsFailed}`);
    } else if (rec.commitSha !== run.commitSha) {
      failedStages.push(req);
      reasons.push(`CI stage commit mismatch (${req}): ${rec.commitSha} != ${run.commitSha}`);
    } else {
      passedStages.push(req);
    }
  }

  // Also fail closed if any non-required recorded CI stage failed on this run.
  for (const s of stages) {
    if (!requiredStages.includes(s.stageKind) && (s.status === "failed" || s.testsFailed > 0)) {
      failedStages.push(s.stageKind);
      reasons.push(`Additional CI stage failed (${s.stageKind}): status=${s.status}, testsFailed=${s.testsFailed}`);
    }
  }

  if (run.robotnixMode === "full-img-ota" && robotnix && !robotnix.fullImgBuilt) {
    reasons.push(`Robotnix full img not built (${robotnix.blockingGap || `disk gap ${robotnix.diskGapGiB} GiB`})`);
  }

  const nixStages = stages.filter((s) => s.robotnixUsed);
  const avgNixCacheHitRatePct =
    nixStages.length > 0
      ? round2(nixStages.reduce((sum, s) => sum + s.nixCacheHitRatePct, 0) / nixStages.length)
      : 0;
  const ciTouchSeconds = round2(stages.reduce((sum, s) => sum + Math.max(0, s.touchTimeSeconds), 0));
  const ciWaitSeconds = round2(stages.reduce((sum, s) => sum + Math.max(0, s.waitTimeSeconds), 0));

  return {
    ciReady: reasons.length === 0 && passedStages.length === requiredStages.length,
    requiredStages,
    passedStages,
    failedStages,
    missingRequiredStages,
    avgNixCacheHitRatePct,
    ciTouchSeconds,
    ciWaitSeconds,
    flowEfficiencyPct: computeFlowEfficiencyPct(ciTouchSeconds, ciWaitSeconds),
    reasons,
  };
}

// ---------------------------------------------------------------------------
// Function 2: evaluateCsFailClosed (CS: Continuous Security)
// ---------------------------------------------------------------------------

export const REQUIRED_CS_GATES: readonly CsGateKind[] = [
  "zero-sh-mjs-lint",
  "secret-and-key-scan",
  "green-cross-egress-audit",
  "sbom-provenance-slsa",
];

export interface CsEvaluationResult {
  csPassed: boolean;
  verdict: CsVerdict;
  blockingGates: CsGateKind[];
  missingGates: CsGateKind[];
  criticalTotal: number;
  highTotal: number;
  sbomVerified: boolean;
  csTouchSeconds: number;
  csWaitSeconds: number;
  reasons: string[];
}

export function evaluateCsFailClosed(
  run: Pick<PipelineRunRecord, "runId" | "commitSha">,
  csGates: readonly CsSecurityGateRecord[],
  policy: PipelinePolicyRecord = DEFAULT_PIPELINE_POLICY,
  requiredGates: readonly CsGateKind[] = REQUIRED_CS_GATES,
): CsEvaluationResult {
  const gates = csGates.filter((g) => g.runId === run.runId);
  const byKind = new Map<CsGateKind, CsSecurityGateRecord>();
  for (const g of gates) {
    byKind.set(g.gateKind, g);
  }

  const blockingGates: CsGateKind[] = [];
  const missingGates: CsGateKind[] = [];
  const reasons: string[] = [];

  let criticalTotal = 0;
  let highTotal = 0;
  let sbomVerified = false;

  for (const req of requiredGates) {
    const g = byKind.get(req);
    if (!g) {
      missingGates.push(req);
      reasons.push(`Missing required CS gate (fail-closed): ${req}`);
    }
  }

  for (const g of gates) {
    criticalTotal += Math.max(0, g.criticalFindings);
    highTotal += Math.max(0, g.highFindings);
    if (g.gateKind === "sbom-provenance-slsa" && g.csVerdict === "pass" && g.sbomDigestSha256.trim().length >= 16) {
      sbomVerified = true;
    }

    const gateErrors: string[] = [];
    if (g.commitSha !== run.commitSha) {
      gateErrors.push(`commit mismatch ${g.commitSha} != ${run.commitSha}`);
    }
    if (g.csVerdict !== "pass") {
      gateErrors.push(`verdict=${g.csVerdict}`);
    }
    if (g.criticalFindings > 0) {
      gateErrors.push(`criticalFindings=${g.criticalFindings}`);
    }
    if (policy.requireZeroShMjs && !g.zeroShellMjsVerified) {
      gateErrors.push("zeroShellMjsVerified=false");
    }
    if (!g.secretScanClean) {
      gateErrors.push("secretScanClean=false");
    }
    if (!g.greenCrossReviewed) {
      gateErrors.push("greenCrossReviewed=false");
    }

    if (gateErrors.length > 0) {
      blockingGates.push(g.gateKind);
      reasons.push(`CS gate blocked (${g.gateKind}): ${gateErrors.join(", ")}`);
    }
  }

  if (!sbomVerified && requiredGates.includes("sbom-provenance-slsa")) {
    reasons.push("SBOM/SLSA provenance digest missing or unverified.");
  }

  const csTouchSeconds = round2(gates.reduce((sum, g) => sum + Math.max(0, g.touchTimeSeconds), 0));
  const csWaitSeconds = round2(gates.reduce((sum, g) => sum + Math.max(0, g.waitTimeSeconds), 0));

  const csPassed = policy.csFailClosed ? reasons.length === 0 : criticalTotal === 0 && missingGates.length === 0;
  const verdict: CsVerdict = csPassed ? "pass" : missingGates.length > 0 && blockingGates.length === 0 ? "unknown" : "fail";

  return {
    csPassed,
    verdict,
    blockingGates,
    missingGates,
    criticalTotal,
    highTotal,
    sbomVerified,
    csTouchSeconds,
    csWaitSeconds,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// Function 3: evaluateCdDeliveryGate (CD1: Continuous Delivery)
// ---------------------------------------------------------------------------

export interface CdDeliveryGateResult {
  deliveryReady: boolean;
  humanShipDecisionRequired: boolean;
  productionShipAllowed: boolean;
  blockedReasons: string[];
}

export function evaluateCdDeliveryGate(
  run: Pick<PipelineRunRecord, "runId" | "commitSha" | "robotnixMode">,
  ciStages: readonly CiBuildStageRecord[],
  csGates: readonly CsSecurityGateRecord[],
  candidate: CdDeliveryCandidateRecord,
  policy: PipelinePolicyRecord = DEFAULT_PIPELINE_POLICY,
  robotnix?: Pick<RobotnixCapabilitySnapshotRecord, "evalOk" | "fullImgBuilt" | "diskGapGiB" | "blockingGap"> | null,
): CdDeliveryGateResult {
  const blockedReasons: string[] = [];
  const ci = evaluateCiReadiness(run, ciStages, robotnix);
  const cs = evaluateCsFailClosed(run, csGates, policy);

  if (!ci.ciReady) {
    blockedReasons.push(...ci.reasons);
  }
  if (!cs.csPassed) {
    blockedReasons.push(...cs.reasons);
  }
  if (candidate.commitSha !== run.commitSha) {
    blockedReasons.push(`Candidate commit mismatch: ${candidate.commitSha} != ${run.commitSha}`);
  }
  if (!candidate.artifactSha256 || candidate.artifactSha256.trim().length < 16) {
    blockedReasons.push("CD1 requires immutable artifactSha256 digest.");
  }
  if (!candidate.sbomDigestSha256 || candidate.sbomDigestSha256.trim().length < 16) {
    blockedReasons.push("CD1 requires non-empty sbomDigestSha256.");
  }

  const deliveryReady = blockedReasons.length === 0;
  const humanShipDecisionRequired = policy.cd1RequiresHumanShipForProduction;

  const prodReasons: string[] = [...blockedReasons];
  if (humanShipDecisionRequired) {
    if (candidate.humanApprovalState !== "approved") {
      prodReasons.push(`CD1 human ship decision is '${candidate.humanApprovalState}' (requires 'approved').`);
    }
    if (!candidate.approvalRef.trim()) {
      prodReasons.push("CD1 production ship requires explicit owner approvalRef.");
    }
    if (candidate.signingState !== "owner-1password-signed") {
      prodReasons.push(`CD1 production ship requires 'owner-1password-signed', got '${candidate.signingState}'.`);
    }
  }

  return {
    deliveryReady,
    humanShipDecisionRequired,
    productionShipAllowed: deliveryReady && prodReasons.length === 0,
    blockedReasons: deliveryReady ? (prodReasons.length > 0 ? prodReasons : []) : blockedReasons,
  };
}

// ---------------------------------------------------------------------------
// Function 4: evaluateCdDeploymentGate (CD2: Continuous Deployment)
// ---------------------------------------------------------------------------

export interface CdDeploymentGateResult {
  deployAllowed: boolean;
  mode: "continuous-deployment-auto" | "continuous-delivery-human-gated";
  shouldRollback: boolean;
  rollbackReason: string;
  blockedReasons: string[];
}

export function evaluateCdDeploymentGate(
  candidate: CdDeliveryCandidateRecord,
  rollout: Pick<
    CdDeploymentRolloutRecord,
    "targetChannel" | "commitSha" | "canaryHealthScore" | "failedUnits" | "rollbackTargetSha256"
  >,
  policy: PipelinePolicyRecord = DEFAULT_PIPELINE_POLICY,
): CdDeploymentGateResult {
  const autoChannels = new Set(
    policy.cd2AutoDeployChannelsCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const isHumanGatedChannel = (CD2_HUMAN_GATED_CHANNELS as readonly string[]).includes(rollout.targetChannel);
  const isAutoChannel = !isHumanGatedChannel && autoChannels.has(rollout.targetChannel);
  const mode = isAutoChannel ? "continuous-deployment-auto" : "continuous-delivery-human-gated";

  const blockedReasons: string[] = [];
  if (!candidate.deliveryReady) {
    blockedReasons.push("CD2 blocked: CD1 deliveryReady is false.");
  }
  if (candidate.csVerdict !== "pass") {
    blockedReasons.push(`CD2 blocked: CS verdict is '${candidate.csVerdict}' (fail-closed).`);
  }
  if (rollout.commitSha !== candidate.commitSha) {
    blockedReasons.push(`CD2 commit mismatch: ${rollout.commitSha} != ${candidate.commitSha}`);
  }

  if (mode === "continuous-delivery-human-gated") {
    if (candidate.humanApprovalState !== "approved" || !candidate.approvalRef.trim()) {
      blockedReasons.push(
        `CD2 channel '${rollout.targetChannel}' requires explicit human CD1 approval (state=${candidate.humanApprovalState}).`,
      );
    }
    if (candidate.signingState !== "owner-1password-signed") {
      blockedReasons.push(
        `CD2 channel '${rollout.targetChannel}' requires owner-1password-signed artifact (got ${candidate.signingState}).`,
      );
    }
  }

  let shouldRollback = false;
  let rollbackReason = "";
  if (rollout.failedUnits > 0) {
    shouldRollback = true;
    rollbackReason = `Canary failed on ${rollout.failedUnits} unit(s); automatic rollback to ${rollout.rollbackTargetSha256 || "previous-stable"}.`;
  } else if (rollout.canaryHealthScore >= 0 && rollout.canaryHealthScore < policy.minCanaryHealthScore) {
    shouldRollback = true;
    rollbackReason = `Canary health score ${rollout.canaryHealthScore} < threshold ${policy.minCanaryHealthScore}; automatic rollback triggered.`;
  }

  return {
    deployAllowed: blockedReasons.length === 0,
    mode,
    shouldRollback,
    rollbackReason,
    blockedReasons,
  };
}

// ---------------------------------------------------------------------------
// Function 5: computeTocPipelineDrum (TOC 5 Focusing Steps + DBR)
// ---------------------------------------------------------------------------

export function computeTocPipelineDrum(input: {
  snapshotId: string;
  runId: string;
  windowDate: string;
  runs: readonly PipelineRunRecord[];
  ciStages: readonly CiBuildStageRecord[];
  csGates: readonly CsSecurityGateRecord[];
  candidates: readonly CdDeliveryCandidateRecord[];
  rollouts: readonly CdDeploymentRolloutRecord[];
  robotnix: RobotnixCapabilitySnapshotRecord;
  policy?: PipelinePolicyRecord;
  measuredAt: string;
}): TocBottleneckSnapshotRecord {
  const policy = input.policy ?? DEFAULT_PIPELINE_POLICY;

  const avgLead = (rows: readonly { touchTimeSeconds: number; waitTimeSeconds: number }[]): number => {
    if (rows.length === 0) return 0;
    return round2(rows.reduce((s, r) => s + Math.max(0, r.touchTimeSeconds) + Math.max(0, r.waitTimeSeconds), 0) / rows.length);
  };

  const avgCiLeadSeconds = avgLead(input.ciStages);
  const avgCsLeadSeconds = avgLead(input.csGates);
  const avgCd1LeadSeconds = avgLead(input.candidates);
  const avgCd2LeadSeconds = avgLead(input.rollouts);

  const allStages = [...input.ciStages, ...input.csGates, ...input.candidates, ...input.rollouts];
  const totalTouch = allStages.reduce((s, r) => s + Math.max(0, r.touchTimeSeconds), 0);
  const totalWait = allStages.reduce((s, r) => s + Math.max(0, r.waitTimeSeconds), 0);
  const flowEfficiencyPct = computeFlowEfficiencyPct(totalTouch, totalWait);

  const wipCount = input.runs.filter((r) => r.overallStatus === "running" || r.overallStatus === "queued").length;
  const approvalQueueCount = input.candidates.filter((c) => c.deliveryReady && c.humanApprovalState === "pending").length;

  const csBlockedCount = input.csGates.filter((g) => g.csVerdict !== "pass").length;
  const rolloutRollbackCount = input.rollouts.filter((r) => r.rollbackTriggered || r.failedUnits > 0).length;
  const robotnixDiskDeficit = Math.max(0, policy.minGadFreeGiBForRobotnix - input.robotnix.gadFreeGiB);

  // TOC Step 1 (Identify the single physical/policy Drum; strictly never calendar lead-time):
  let drumPhase: PipelinePhase = "ci";
  let drumResource: TocDrumResource = "balanced-flow";
  let drumUtilizationPct = 30;
  let penetrationRatio = 0.2;
  let exploitAction = "Maintain Robotnix eval/staging cache warm and keep OSDK tests green.";
  let subordinateRule = `Cap concurrent PipelineRuns at ${policy.maxWipRuns} and approval queue at ${policy.approvalBufferCap}.`;
  let elevatePlan = "Promote verified Robotnix staging into full reproducible img/OTA once storage budget is provisioned.";

  if (csBlockedCount > 0) {
    drumPhase = "cs";
    drumResource = "cs-security-gate";
    drumUtilizationPct = 100;
    penetrationRatio = 0.9;
    exploitAction = `Resolve ${csBlockedCount} failing CS fail-closed gate(s) before starting new feature slices.`;
    subordinateRule = "Halt CD1 promotion & CD2 rollouts until CS verdict returns pass with 0 critical findings.";
    elevatePlan = "Shift failing security assertions (Zero-.sh/.mjs, secret scan, Green-Cross) into pre-commit / CI fast loop.";
  } else if (approvalQueueCount >= policy.approvalBufferCap) {
    drumPhase = "cd-delivery";
    drumResource = "cd1-human-approval-buffer";
    drumUtilizationPct = round2(Math.min(100, (approvalQueueCount / Math.max(1, policy.approvalBufferCap)) * 100));
    penetrationRatio = approvalQueueCount / Math.max(1, policy.approvalBufferCap);
    exploitAction = `Batch-present ${approvalQueueCount} CD1 release candidates with crisp diff/SHA-256 receipts for single-pass owner decision.`;
    subordinateRule = "Subordinate new production candidate cuts until pending human approval buffer drops below cap.";
    elevatePlan = "Automate non-prod verification on CD2 cuttlefish-ci & gad-kvm-staging so human review focuses strictly on production ship.";
  } else if (rolloutRollbackCount > 0) {
    drumPhase = "cd-deployment";
    drumResource = "cd2-rollout-canary";
    drumUtilizationPct = 95;
    penetrationRatio = 0.85;
    exploitAction = `Inspect ${rolloutRollbackCount} rolled-back CD2 rollout(s) and add regression assertion to Cuttlefish CI.`;
    subordinateRule = "Freeze canary-fleet/production-ota promotions while canary stability is below threshold.";
    elevatePlan = "Expand automated pre-rollout smoke probes on gad-kvm-staging to catch regressions before fleet canary.";
  } else if (robotnixDiskDeficit > 0 || !input.robotnix.ciWorkflowWired) {
    drumPhase = "ci";
    drumResource = "ci-robotnix-disk";
    drumUtilizationPct = round2(
      Math.min(100, ((policy.minGadFreeGiBForRobotnix - input.robotnix.gadFreeGiB) / Math.max(1, policy.minGadFreeGiBForRobotnix)) * 100),
    );
    penetrationRatio = robotnixDiskDeficit > 0 ? Math.min(1, robotnixDiskDeficit / policy.minGadFreeGiBForRobotnix) : 0.45;
    exploitAction = !input.robotnix.ciWorkflowWired
      ? "Wire Robotnix zero-fetch checks (flake check --no-build, eval #summary, build #efi-profiles-golden, #awai-ab-staging) into OSDK CI on every PR without requiring 250 GiB."
      : `Exploit gad's current ${input.robotnix.gadFreeGiB} GiB by running lightweight Robotnix eval + efi-profiles-golden + ab-staging while keeping full img off root disk.`;
    subordinateRule = `Never run full robotnix img build on gad / while free space (${input.robotnix.gadFreeGiB} GiB) < ${policy.minGadFreeGiBForRobotnix} GiB.`;
    elevatePlan = `Attach/allocate dedicated >= 300 GiB NVMe build volume on gad for /nix/store + Robotnix full img/OTA & wire release-signing + standardApps + slotGroupBytes.`;
  } else if (wipCount >= policy.maxWipRuns || avgCiLeadSeconds > 600) {
    drumPhase = "ci";
    drumResource = "ci-build-compute";
    drumUtilizationPct = round2(Math.min(100, (wipCount / Math.max(1, policy.maxWipRuns)) * 100));
    penetrationRatio = Math.max(wipCount / Math.max(1, policy.maxWipRuns), Math.min(1, avgCiLeadSeconds / 1200));
    exploitAction = "Increase Nix binary cache hit rate & run incremental OSDK/Cuttlefish suites in parallel on gad KVM.";
    subordinateRule = `Keep active PipelineRuns <= ${policy.maxWipRuns} (DBR rope admission).`;
    elevatePlan = "Enable shared Nix binary cache across awai-vm and gad for Robotnix derivations.";
  } else if (approvalQueueCount > 0) {
    drumPhase = "cd-delivery";
    drumResource = "cd1-human-approval-buffer";
    drumUtilizationPct = round2((approvalQueueCount / Math.max(1, policy.approvalBufferCap)) * 100);
    penetrationRatio = approvalQueueCount / Math.max(1, policy.approvalBufferCap);
    exploitAction = `Keep ${approvalQueueCount} pending CD1 candidate(s) fresh and ready for owner ship decision without re-asking answered questions.`;
    subordinateRule = "Continue automated CI/CS/CD2-staging verification while awaiting owner production ship decision.";
    elevatePlan = "Eliminate avoidable manual checks before CD1 handoff (Cuttlefish 89/89 full migration).";
  }

  return {
    snapshotId: input.snapshotId,
    runId: input.runId,
    windowDate: input.windowDate,
    drumPhase,
    drumResource,
    drumUtilizationPct,
    avgCiLeadSeconds,
    avgCsLeadSeconds,
    avgCd1LeadSeconds,
    avgCd2LeadSeconds,
    flowEfficiencyPct,
    wipCount,
    wipCap: policy.maxWipRuns,
    approvalQueueCount,
    approvalBufferCap: policy.approvalBufferCap,
    bufferZone: goldrattZoneFromRatio(penetrationRatio),
    exploitAction,
    subordinateRule,
    elevatePlan,
    measuredAt: input.measuredAt,
  };
}

// ---------------------------------------------------------------------------
// Function 6: generateDailyKaizenPlan (Daily Single-Constraint Improvement)
// ---------------------------------------------------------------------------

export interface DailyKaizenPlan {
  dateJst: string;
  targetConstraint: TocDrumResource;
  bufferZone: GoldrattZone;
  hypothesis: string;
  recommendedAction: string;
  expectedDeltaMetric: string;
  deduplicated: boolean;
}

export function generateDailyKaizenPlan(
  toc: TocBottleneckSnapshotRecord,
  robotnix: RobotnixCapabilitySnapshotRecord,
  previousImprovements: readonly DailyPipelineImprovementRecord[],
  dateJst: string,
): DailyKaizenPlan {
  const alreadyPlannedToday = previousImprovements.some(
    (imp) => imp.dateJst === dateJst && imp.targetConstraint === toc.drumResource,
  );

  let hypothesis = `Exploiting ${toc.drumResource} increases CI/CS/CD1/CD2 flow efficiency (currently ${toc.flowEfficiencyPct}%).`;
  let recommendedAction = toc.exploitAction;
  let expectedDeltaMetric = "flowEfficiencyPct +5pp or lead-time -15%";

  if (toc.drumResource === "ci-robotnix-disk") {
    if (!robotnix.ciWorkflowWired) {
      hypothesis =
        "Running Robotnix zero-fetch checks (flake check --no-build, eval #summary, efi-profiles-golden, awai-ab-staging) on every PR exploits Robotnix immediately with < 2 GiB disk instead of waiting for 250 GiB full-img storage.";
      recommendedAction =
        "Automate Robotnix eval + efi-profiles-golden + awai-ab-staging through OSDK pipeline-ops run-ci and track disk gap toward >= 250 GiB volume for full img/OTA.";
      expectedDeltaMetric = `robotnix.ciWorkflowWired: false -> true; diskGapGiB tracked (${robotnix.diskGapGiB} GiB)`;
    } else if (!robotnix.releaseSigningReady) {
      hypothesis =
        "Bridging Robotnix release-signing / standardApps / single-super gaps prepares reproducible Robotnix img/OTA cutover as soon as >= 250 GiB build storage is attached on gad.";
      recommendedAction =
        "Port Robotnix build/make & tools/apksig Android 17 release-signing compatibility and wire awai.abProduct.standardApps + slotGroupBytes.";
      expectedDeltaMetric = "robotnix readiness gaps: 4 -> 3";
    }
  } else if (toc.drumResource === "cs-security-gate") {
    hypothesis = "Fixing fail-closed CS violations first prevents rework across CD1/CD2.";
    expectedDeltaMetric = "csBlockingGates -> 0 (CS verdict: pass)";
  } else if (toc.drumResource === "cd1-human-approval-buffer") {
    hypothesis = "Keeping CD1 candidates pre-verified on Cuttlefish + OSDK minimizes owner review touch time per release decision.";
    expectedDeltaMetric = `approvalQueueCount (${toc.approvalQueueCount}) -> below cap (${toc.approvalBufferCap})`;
  } else if (toc.drumResource === "cd2-rollout-canary") {
    hypothesis = "Promoting canary failure modes into pre-rollout Cuttlefish/KVM checks eliminates fleet rollbacks.";
    expectedDeltaMetric = "cd2 rollback rate -> 0%";
  }

  return {
    dateJst,
    targetConstraint: toc.drumResource,
    bufferZone: toc.bufferZone,
    hypothesis,
    recommendedAction,
    expectedDeltaMetric,
    deduplicated: alreadyPlannedToday,
  };
}

// ---------------------------------------------------------------------------
// Function 7: planRobotnixLayeredBuild (2-Layer Cache-Diff Minimization)
// ---------------------------------------------------------------------------

export interface RobotnixLayeredBuildPlan {
  layerKind: RobotnixCacheLayerKind;
  nixTargets: string[];
  avoidedFullAospRebuild: boolean;
  savedMinutes: number;
  savedDiskGiB: number;
  allowedOnCurrentDisk: boolean;
  rebuiltApps: string[];
  ccacheRecommended: boolean;
  rationale: string;
}

const BASE_OS_PATH_RE =
  /^(android\/desktop\/mainline-generic\/(patches|manifest)\/|android\/desktop\/mainline-generic\/robotnix\/(android-17|awai-pc|awai-pc-ab|manifest|source-dirs)\.nix$)/;
const EFI_STAGING_PATH_RE =
  /^(android\/desktop\/pc-ab-device\/devices\/|android\/desktop\/mainline-generic\/ab\/|android\/desktop\/mainline-bootanimation\/|android\/desktop\/mainline-generic\/robotnix\/(efi-profiles|awai-ab)\.nix$)/;
const PREBUILT_APP_PATH_RE =
  /^(android\/agent-home\/|apps\/|packages\/|android\/desktop\/mainline-generic\/robotnix\/awai-prebuilt-overlay\.nix$)/;

export function planRobotnixLayeredBuild(
  changedPaths: readonly string[],
  robotnix: Pick<RobotnixCapabilitySnapshotRecord, "gadFreeGiB" | "diskRequiredGiB" | "prebuiltOverlayWired">,
  policy: PipelinePolicyRecord = DEFAULT_PIPELINE_POLICY,
): RobotnixLayeredBuildPlan {
  const normalized = changedPaths.map((p) => p.replace(/^\/+/, "").trim()).filter(Boolean);

  const touchesBaseOs = normalized.some((p) => BASE_OS_PATH_RE.test(p));
  const touchesEfiOrStaging = normalized.some((p) => EFI_STAGING_PATH_RE.test(p));
  const appMatches = normalized.filter((p) => PREBUILT_APP_PATH_RE.test(p));

  if (touchesBaseOs) {
    const allowedOnCurrentDisk = robotnix.gadFreeGiB >= policy.minGadFreeGiBForRobotnix;
    return {
      layerKind: "base-os-derivation",
      nixTargets: [
        ".#checks.x86_64-linux.evaluation-awai-pc-ab",
        ".#checks.x86_64-linux.efi-profiles-golden",
        ".#checks.x86_64-linux.prebuilt-overlay-check",
        ...(allowedOnCurrentDisk ? [".#robotnixConfigurations.awai-pc-ab.img"] : []),
      ],
      avoidedFullAospRebuild: false,
      savedMinutes: 0,
      savedDiskGiB: 0,
      allowedOnCurrentDisk,
      rebuiltApps: [],
      ccacheRecommended: true,
      rationale: allowedOnCurrentDisk
        ? "Base OS patch/manifest changed: full Robotnix base-os-derivation rebuild required (use ccache + publish new base hash to binary cache)."
        : `Base OS patch/manifest changed, but gad free ${robotnix.gadFreeGiB} GiB < ${policy.minGadFreeGiBForRobotnix} GiB: run zero-fetch eval/checks only and fail-closed full img build until >= 250 GiB volume is attached.`,
    };
  }

  if (appMatches.length > 0) {
    const appSet = new Set<string>();
    for (const p of appMatches) {
      if (p.startsWith("android/agent-home/")) appSet.add("agent-home");
      else if (p.startsWith("apps/")) appSet.add(p.split("/")[1] ?? "app");
      else if (p.startsWith("packages/")) appSet.add(p.split("/")[1] ?? "package");
      else appSet.add("prebuilt-overlay");
    }
    const rebuiltApps = Array.from(appSet).sort();
    return {
      layerKind: "prebuilt-app-overlay",
      nixTargets: [
        ".#checks.x86_64-linux.evaluation-awai-pc-ab",
        ".#checks.x86_64-linux.prebuilt-overlay-check",
        ...(touchesEfiOrStaging ? [".#checks.x86_64-linux.efi-profiles-golden"] : []),
      ],
      avoidedFullAospRebuild: true,
      savedMinutes: 165,
      savedDiskGiB: 248,
      allowedOnCurrentDisk: true,
      rebuiltApps,
      ccacheRecommended: false,
      rationale: `App/UI layer changed (${rebuiltApps.join(", ")}): swap prebuilt APK overlay onto pinned base-os-derivation without triggering 250 GiB AOSP full rebuild.`,
    };
  }

  if (touchesEfiOrStaging) {
    return {
      layerKind: "efi-golden-staging",
      nixTargets: [
        ".#checks.x86_64-linux.evaluation-awai-pc-ab",
        ".#checks.x86_64-linux.efi-profiles-golden",
        ".#checks.x86_64-linux.prebuilt-overlay-check",
      ],
      avoidedFullAospRebuild: true,
      savedMinutes: 175,
      savedDiskGiB: 248,
      allowedOnCurrentDisk: true,
      rebuiltApps: [],
      ccacheRecommended: false,
      rationale: "EFI device profile or A/B staging changed: run Robotnix efi-profiles-golden & staging derivations (< 2 GiB) with base OS 100% cached.",
    };
  }

  return {
    layerKind: "zero-os-rebuild",
    nixTargets: [
      ".#checks.x86_64-linux.evaluation-awai-pc-ab",
      ".#checks.x86_64-linux.prebuilt-overlay-check",
    ],
    avoidedFullAospRebuild: true,
    savedMinutes: 180,
    savedDiskGiB: 249,
    allowedOnCurrentDisk: true,
    rebuiltApps: [],
    ccacheRecommended: false,
    rationale: "OSDK/CI/docs-only change: base OS & EFI derivations 100% cached (zero OS rebuild; < 1 GiB eval verification).",
  };
}

// ---------------------------------------------------------------------------
// Function 8: evaluateCutoverReadiness (Fail-Closed Full Replacement Gate)
// ---------------------------------------------------------------------------

export interface CutoverReadinessResult {
  cutoverReady: boolean;
  consecutiveGreenDeliveryRuns: number;
  requiredGreenDeliveryRuns: number;
  debugCycleStable: boolean;
  deliveryCycleStable: boolean;
  eligibleReplacements: LegacyPipelineReplacementRecord[];
  heldReplacements: LegacyPipelineReplacementRecord[];
  blockedReasons: string[];
}

export function evaluateCutoverReadiness(input: {
  runs: readonly PipelineRunRecord[];
  robotnix: Pick<RobotnixCapabilitySnapshotRecord, "ciWorkflowWired" | "prebuiltOverlayWired" | "fullImgBuilt">;
  replacements: readonly LegacyPipelineReplacementRecord[];
  debugCycleStable: boolean;
  requiredGreenDeliveryRuns?: number;
}): CutoverReadinessResult {
  const required = input.requiredGreenDeliveryRuns ?? 3;
  // Count trailing consecutive green runs (passed or awaiting-human-approval after CI+CS+CD1 pass).
  let consecutive = 0;
  for (let i = input.runs.length - 1; i >= 0; i -= 1) {
    const r = input.runs[i]!;
    if (r.overallStatus === "passed" || r.overallStatus === "awaiting-human-approval") {
      consecutive += 1;
    } else {
      break;
    }
  }

  const deliveryCycleStable =
    consecutive >= required && input.robotnix.ciWorkflowWired && input.robotnix.prebuiltOverlayWired;
  const blockedReasons: string[] = [];
  if (!input.debugCycleStable) {
    blockedReasons.push("Debug cycle not yet verified stable (requires Cuttlefish/Awai VM 0 product regressions).");
  }
  if (consecutive < required) {
    blockedReasons.push(`Delivery cycle consecutive green runs ${consecutive}/${required} below stability threshold.`);
  }
  if (!input.robotnix.ciWorkflowWired || !input.robotnix.prebuiltOverlayWired) {
    blockedReasons.push("Robotnix CI workflow and 2-layer prebuilt overlay must both be wired before cutover.");
  }

  const ordered = [...input.replacements].sort((a, b) => {
    if (a.hasForbiddenShMjs !== b.hasForbiddenShMjs) return a.hasForbiddenShMjs ? -1 : 1;
    return a.priorityOrder - b.priorityOrder;
  });

  const eligibleReplacements: LegacyPipelineReplacementRecord[] = [];
  const heldReplacements: LegacyPipelineReplacementRecord[] = [];

  for (const rep of ordered) {
    if (rep.cutoverState === "replaced" || rep.cutoverState === "retired") continue;
    const itemReady =
      input.debugCycleStable &&
      deliveryCycleStable &&
      (!rep.requiresFullRobotnixImg || input.robotnix.fullImgBuilt);
    if (itemReady) {
      eligibleReplacements.push(rep);
    } else {
      heldReplacements.push(rep);
    }
  }

  return {
    cutoverReady: blockedReasons.length === 0 && eligibleReplacements.length > 0,
    consecutiveGreenDeliveryRuns: consecutive,
    requiredGreenDeliveryRuns: required,
    debugCycleStable: input.debugCycleStable,
    deliveryCycleStable,
    eligibleReplacements,
    heldReplacements,
    blockedReasons,
  };
}

// ---------------------------------------------------------------------------
// 8. evaluateCiExecutionPlane — Awai CI execution plane rule (AWAI-4352 / codex:awai-ci-execution-plane)
//
// Owner rule (2026-12-16): CI / CS / CD for the owned orgs (cloud-itonami, network-awai,
// kotoba-lang, com-junkawasaki) runs on the Awai VM / Awai network / Awai OS execution plane
// and is recorded as an OSDK receipt. GitHub Actions on GitHub-hosted runners depends on
// billing and availability, so it is never the canonical execution path: a `github-hosted`
// plane is fail-closed and GitHub-hosted check-run outcomes are non-authoritative.
// ---------------------------------------------------------------------------

export const CI_EXECUTION_PLANE_RULE_ID = "codex:awai-ci-execution-plane" as const;
export const CI_EXECUTION_PLANE_RULE_VERSION = "2026-12-16.1" as const;

/** Canonical Awai execution planes for owned-org CI / CS / CD. */
export const CANONICAL_CI_EXECUTION_PLANES: ReadonlySet<string> = new Set([
  "gad-baremetal-kvm",
  "awai-vm-android",
  "baremetal-kvm-selfhost",
  "pc-7735hs-awai-os",
]);

/** Planes that depend on GitHub billing / hosted availability (never canonical). */
export const GITHUB_HOSTED_EXECUTION_PLANES: ReadonlySet<string> = new Set([
  "github-actions",
  "github-hosted",
]);

/** Retired by ADR-0011 (Linux Lima guest VM). */
export const RETIRED_EXECUTION_PLANES: ReadonlySet<string> = new Set(["awai-vm-linux"]);

export interface CiExecutionPlaneInput {
  executionPlane: string;
  phase: PipelinePhase;
  repo: string;
}

export interface CiExecutionPlaneDecision {
  ruleId: typeof CI_EXECUTION_PLANE_RULE_ID;
  version: typeof CI_EXECUTION_PLANE_RULE_VERSION;
  decision: "canonical" | "fail-closed";
  receiptRequired: true;
  requiresOwner: false;
  reasons: string[];
}

export function evaluateCiExecutionPlane(input: CiExecutionPlaneInput): CiExecutionPlaneDecision {
  const reasons: string[] = [];
  const plane = input.executionPlane.trim();
  if (GITHUB_HOSTED_EXECUTION_PLANES.has(plane)) {
    reasons.push(
      `${plane} is GitHub-hosted (billing/availability dependent): not a canonical ${input.phase} execution path for ${input.repo}`,
    );
  } else if (RETIRED_EXECUTION_PLANES.has(plane)) {
    reasons.push(`${plane} is retired by ADR-0011 (Android OS VM plane only)`);
  } else if (!CANONICAL_CI_EXECUTION_PLANES.has(plane)) {
    reasons.push(`unknown execution plane '${plane}' (fail-closed)`);
  }
  return {
    ruleId: CI_EXECUTION_PLANE_RULE_ID,
    version: CI_EXECUTION_PLANE_RULE_VERSION,
    decision: reasons.length === 0 ? "canonical" : "fail-closed",
    receiptRequired: true,
    requiresOwner: false,
    reasons,
  };
}

const GITHUB_HOSTED_LABEL_RE = /^(?:ubuntu|windows|macos)-(?:latest|\d[\w.-]*)(?:-arm)?$/i;

/**
 * Lists `runs-on:` values in a GitHub workflow that resolve to GitHub-hosted runners.
 * Expressions (`${{ ... }}`) are reported as hosted (fail-closed: unprovable self-hosted).
 */
export function detectGithubHostedRunners(workflowYaml: string): string[] {
  const hosted: string[] = [];
  for (const line of workflowYaml.split(/\r?\n/)) {
    const m = /^\s*runs-on:\s*(.+?)\s*(?:#.*)?$/.exec(line);
    if (!m) continue;
    const raw = m[1]!.trim();
    const labels = raw.startsWith("[")
      ? raw.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, ""))
      : [raw.replace(/^["']|["']$/g, "")];
    if (labels.some((l) => l === "self-hosted")) continue;
    if (labels.some((l) => GITHUB_HOSTED_LABEL_RE.test(l) || l.includes("${{"))) hosted.push(raw);
  }
  return hosted;
}

export type CheckRunFailureClass = "github-billing-not-started" | "code-failure";

/** Classifies a failed GitHub check-run from its annotation text. */
export function classifyCheckRunFailure(annotationsText: string): CheckRunFailureClass {
  return /job was not started because recent account payments have failed|spending limit needs to be increased/i.test(
    annotationsText,
  )
    ? "github-billing-not-started"
    : "code-failure";
}
