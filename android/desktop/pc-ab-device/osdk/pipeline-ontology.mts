// Awai OS CI / CS / CD (Delivery) / CD (Deployment) + Robotnix + TOC Ontology (awai-os-cicscd-toc).
//
// Defines the full end-to-end software & OS delivery lifecycle in Palantir OSDK (@osdk/maker):
//   - CI  (Continuous Integration): fast automated test, OSDK compile, Cuttlefish UI, and Robotnix evaluation/builds.
//   - CS  (Continuous Security):    fail-closed security gates (Zero-.sh/.mjs, secret/key scan, AVB/dm-verity,
//                                   Green-Cross ADR-2608130100 egress/loopback audit, SBOM/SLSA, CVE, sepolicy).
//   - CD1 (Continuous Delivery):    automates everything to a verified, release-ready artifact; preserves explicit
//                                   human ship judgment for production release (never fabricates owner approval).
//   - CD2 (Continuous Deployment):  automates deployment end-to-end on eligible channels (cuttlefish-ci,
//                                   gad-kvm-staging) after CI+CS+CD1 pass, and enforces fail-closed human-approved
//                                   signed promotion + automated canary rollback for canary-fleet / production-ota.
//   - TOC (Theory of Constraints):  5 Focusing Steps + Drum-Buffer-Rope (DBR) + Flow Efficiency + Goldratt buffer
//                                   zones across all four phases, driving daily single-constraint Kaizen.
//
// Self-contained: imports only @osdk/maker so Yataverse / local-server.mts can load pipeline-ontology.json unchanged.
import {
  defineCreateObjectAction,
  defineInterface,
  defineLink,
  defineModifyInterfaceObjectAction,
  defineModifyObjectAction,
  defineObject,
  defineSharedPropertyType,
} from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const integer = { type: "integer" } as const;
const double = { type: "double" } as const;
const boolean = { type: "boolean" } as const;

// ---------------------------------------------------------------------------
// Canonical Domain Enums & Constants
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 1. Shared Property Types (for Interface conformance)
// ---------------------------------------------------------------------------

export const sptStageId = defineSharedPropertyType({
  apiName: "pipelineStageId",
  displayName: "Pipeline Stage ID",
  type: "string",
  description: "Unique identifier of a CI, CS, CD1, or CD2 stage execution record.",
});

export const sptRunId = defineSharedPropertyType({
  apiName: "pipelineRunId",
  displayName: "Pipeline Run ID",
  type: "string",
  description: "Parent end-to-end PipelineRun primary key.",
});

export const sptPhase = defineSharedPropertyType({
  apiName: "pipelinePhase",
  displayName: "Pipeline Phase",
  type: "string",
  description: "ci | cs | cd-delivery | cd-deployment.",
});

export const sptStageStatus = defineSharedPropertyType({
  apiName: "pipelineStageStatus",
  displayName: "Stage Status",
  type: "string",
  description: "queued | running | passed | failed | blocked | awaiting-human-approval | rolled-back.",
});

export const sptExecutionPlane = defineSharedPropertyType({
  apiName: "pipelineExecutionPlane",
  displayName: "Execution Plane",
  type: "string",
  description: "gad-baremetal-kvm | awai-vm-android (canonical) | awai-vm-linux (retired ADR-0011) | github-actions (non-canonical, fail-closed per codex:awai-ci-execution-plane; never macOS GUI/TCC).",
});

export const sptCommitSha = defineSharedPropertyType({
  apiName: "pipelineCommitSha",
  displayName: "Commit SHA",
  type: "string",
  description: "Pinned 40-char or short git commit SHA evaluated by this stage.",
});

export const sptTouchTimeSeconds = defineSharedPropertyType({
  apiName: "pipelineTouchTimeSeconds",
  displayName: "Touch Time (s)",
  type: "double",
  description: "Active value-adding processing duration in seconds (TOC touch time).",
});

export const sptWaitTimeSeconds = defineSharedPropertyType({
  apiName: "pipelineWaitTimeSeconds",
  displayName: "Wait Time (s)",
  type: "double",
  description: "Queue, approval, or I/O idle waiting duration in seconds (TOC wait time).",
});

export const sptEvidenceSha256 = defineSharedPropertyType({
  apiName: "pipelineEvidenceSha256",
  displayName: "Evidence SHA-256",
  type: "string",
  description: "Tamper-evident SHA-256 digest of stage verification output or artifact.",
});

export const sptRecordedAt = defineSharedPropertyType({
  apiName: "pipelineRecordedAt",
  displayName: "Recorded At",
  type: "timestamp",
  description: "RFC 3339 UTC timestamp when the record was persisted.",
});

export const sptCsVerdict = defineSharedPropertyType({
  apiName: "securityCsVerdict",
  displayName: "CS Verdict",
  type: "string",
  description: "Fail-closed Continuous Security verdict: pass | fail | unknown (unknown blocks promotion).",
});

export const sptSbomDigestSha256 = defineSharedPropertyType({
  apiName: "securitySbomDigestSha256",
  displayName: "SBOM Digest SHA-256",
  type: "string",
  description: "SHA-256 digest of the software bill of materials / provenance manifest.",
});

export const sptTocDrumResource = defineSharedPropertyType({
  apiName: "tocDrumResource",
  displayName: "TOC Drum Resource",
  type: "string",
  description: "Active bottleneck constraint resource (excludes pure calendar lead-time).",
});

export const sptTocBufferZone = defineSharedPropertyType({
  apiName: "tocBufferZone",
  displayName: "TOC Goldratt Buffer Zone",
  type: "string",
  description: "green | yellow | red buffer penetration classification.",
});

// ---------------------------------------------------------------------------
// 2. Interfaces (Polymorphic Palantir OSDK Contracts)
// ---------------------------------------------------------------------------

export const pipelineExecutionStageInterface = defineInterface({
  apiName: "PipelineExecutionStage",
  displayName: "Pipeline Execution Stage",
  description:
    "Polymorphic contract shared by every CI, CS, CD1 (Delivery), and CD2 (Deployment) record for uniform TOC touch/wait telemetry, execution plane binding, and SHA-256 evidence.",
  status: { type: "active" },
  properties: {
    pipelineStageId: sptStageId,
    pipelineRunId: sptRunId,
    pipelinePhase: sptPhase,
    pipelineStageStatus: sptStageStatus,
    pipelineExecutionPlane: sptExecutionPlane,
    pipelineCommitSha: sptCommitSha,
    pipelineTouchTimeSeconds: sptTouchTimeSeconds,
    pipelineWaitTimeSeconds: sptWaitTimeSeconds,
    pipelineEvidenceSha256: sptEvidenceSha256,
    pipelineRecordedAt: sptRecordedAt,
  },
});

export const securityAttestedArtifactInterface = defineInterface({
  apiName: "SecurityAttestedArtifact",
  displayName: "Security Attested Artifact",
  description:
    "Fail-closed Continuous Security attestation contract enforced across CS gates and CD1 Delivery candidates.",
  status: { type: "active" },
  properties: {
    securityCsVerdict: sptCsVerdict,
    securitySbomDigestSha256: sptSbomDigestSha256,
    pipelineCommitSha: sptCommitSha,
    pipelineEvidenceSha256: sptEvidenceSha256,
  },
});

export const tocGovernedNodeInterface = defineInterface({
  apiName: "TocGovernedNode",
  displayName: "TOC Governed Node",
  description:
    "Theory of Constraints (Drum-Buffer-Rope & Goldratt Zone) governance contract across runs, snapshots, and daily Kaizen records.",
  status: { type: "active" },
  properties: {
    tocDrumResource: sptTocDrumResource,
    tocBufferZone: sptTocBufferZone,
    pipelineRecordedAt: sptRecordedAt,
  },
});

// ---------------------------------------------------------------------------
// 3. ObjectTypes (CI, CS, CD1, CD2, Robotnix, TOC, Daily Kaizen, Policy)
// ---------------------------------------------------------------------------

export const pipelineRun = defineObject({
  apiName: "PipelineRun",
  displayName: "Pipeline Run",
  pluralDisplayName: "Pipeline Runs",
  description: "End-to-end commit pipeline run spanning CI -> CS -> CD1 (Delivery) -> CD2 (Deployment) under TOC.",
  primaryKeyPropertyApiName: "runId",
  titlePropertyApiName: "displayName",
  implementsInterfaces: [
    {
      implements: tocGovernedNodeInterface,
      propertyMapping: [
        { interfaceProperty: "tocDrumResource", mapsTo: "drumResource" },
        { interfaceProperty: "tocBufferZone", mapsTo: "bufferZone" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "startedAt" },
      ],
    },
  ],
  properties: {
    runId: string,
    displayName: string,
    repo: string,
    commitSha: string,
    branch: string,
    policyId: string,
    /** eval-only | staging-and-efi | full-img-ota */
    robotnixMode: string,
    /** ci | cs | cd-delivery | cd-deployment */
    currentPhase: string,
    /** queued | running | passed | failed | blocked | awaiting-human-approval | rolled-back */
    overallStatus: string,
    totalTouchSeconds: double,
    totalWaitSeconds: double,
    flowEfficiencyPct: double,
    drumResource: string,
    bufferZone: string,
    startedAt: timestamp,
    finishedAt: timestamp,
  },
});

export const ciBuildStage = defineObject({
  apiName: "CiBuildStage",
  displayName: "CI Build Stage",
  pluralDisplayName: "CI Build Stages",
  description: "Continuous Integration stage: Robotnix eval/staging/img, OSDK compile/tests, Cuttlefish 89-check UI, VM boot.",
  primaryKeyPropertyApiName: "stageId",
  titlePropertyApiName: "displayName",
  interfaceActionsEnabled: true,
  implementsInterfaces: [
    {
      implements: pipelineExecutionStageInterface,
      propertyMapping: [
        { interfaceProperty: "pipelineStageId", mapsTo: "stageId" },
        { interfaceProperty: "pipelineRunId", mapsTo: "runId" },
        { interfaceProperty: "pipelinePhase", mapsTo: "phase" },
        { interfaceProperty: "pipelineStageStatus", mapsTo: "status" },
        { interfaceProperty: "pipelineExecutionPlane", mapsTo: "executionPlane" },
        { interfaceProperty: "pipelineCommitSha", mapsTo: "commitSha" },
        { interfaceProperty: "pipelineTouchTimeSeconds", mapsTo: "touchTimeSeconds" },
        { interfaceProperty: "pipelineWaitTimeSeconds", mapsTo: "waitTimeSeconds" },
        { interfaceProperty: "pipelineEvidenceSha256", mapsTo: "evidenceSha256" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "recordedAt" },
      ],
    },
  ],
  properties: {
    stageId: string,
    runId: string,
    displayName: string,
    phase: string,
    /** robotnix-eval | robotnix-efi-golden | robotnix-ab-staging | robotnix-full-img | osdk-compile-test | cuttlefish-ui-89 | vm-boot-test */
    stageKind: string,
    status: string,
    executionPlane: string,
    commitSha: string,
    robotnixUsed: boolean,
    nixCacheHitRatePct: double,
    diskFreeGiB: double,
    testsPassed: integer,
    testsFailed: integer,
    reproducibleDigest: string,
    touchTimeSeconds: double,
    waitTimeSeconds: double,
    evidenceSha256: string,
    summary: string,
    recordedAt: timestamp,
  },
});

export const csSecurityGate = defineObject({
  apiName: "CsSecurityGate",
  displayName: "CS Security Gate",
  pluralDisplayName: "CS Security Gates",
  description:
    "Continuous Security fail-closed gate (Zero-.sh/.mjs, secret/key scan, AVB/dm-verity, Green-Cross ADR-2608130100, SBOM/SLSA, CVE, sepolicy).",
  primaryKeyPropertyApiName: "gateId",
  titlePropertyApiName: "displayName",
  interfaceActionsEnabled: true,
  implementsInterfaces: [
    {
      implements: pipelineExecutionStageInterface,
      propertyMapping: [
        { interfaceProperty: "pipelineStageId", mapsTo: "gateId" },
        { interfaceProperty: "pipelineRunId", mapsTo: "runId" },
        { interfaceProperty: "pipelinePhase", mapsTo: "phase" },
        { interfaceProperty: "pipelineStageStatus", mapsTo: "status" },
        { interfaceProperty: "pipelineExecutionPlane", mapsTo: "executionPlane" },
        { interfaceProperty: "pipelineCommitSha", mapsTo: "commitSha" },
        { interfaceProperty: "pipelineTouchTimeSeconds", mapsTo: "touchTimeSeconds" },
        { interfaceProperty: "pipelineWaitTimeSeconds", mapsTo: "waitTimeSeconds" },
        { interfaceProperty: "pipelineEvidenceSha256", mapsTo: "evidenceSha256" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "recordedAt" },
      ],
    },
    {
      implements: securityAttestedArtifactInterface,
      propertyMapping: [
        { interfaceProperty: "securityCsVerdict", mapsTo: "csVerdict" },
        { interfaceProperty: "securitySbomDigestSha256", mapsTo: "sbomDigestSha256" },
        { interfaceProperty: "pipelineCommitSha", mapsTo: "commitSha" },
        { interfaceProperty: "pipelineEvidenceSha256", mapsTo: "evidenceSha256" },
      ],
    },
  ],
  properties: {
    gateId: string,
    runId: string,
    displayName: string,
    phase: string,
    /** zero-sh-mjs-lint | secret-and-key-scan | avb-dmverity-check | green-cross-egress-audit | sbom-provenance-slsa | cve-dependency-gate | sepolicy-neverallow-check */
    gateKind: string,
    status: string,
    executionPlane: string,
    commitSha: string,
    /** pass | fail | unknown (fail-closed: only pass allows promotion) */
    csVerdict: string,
    criticalFindings: integer,
    highFindings: integer,
    zeroShellMjsVerified: boolean,
    secretScanClean: boolean,
    greenCrossReviewed: boolean,
    sbomDigestSha256: string,
    remediationRequired: string,
    touchTimeSeconds: double,
    waitTimeSeconds: double,
    evidenceSha256: string,
    recordedAt: timestamp,
  },
});

export const cdDeliveryCandidate = defineObject({
  apiName: "CdDeliveryCandidate",
  displayName: "CD1 Delivery Candidate",
  pluralDisplayName: "CD1 Delivery Candidates",
  description:
    "Continuous Delivery (CD1): release-ready artifact produced automatically once CI+CS pass; production ship decision remains explicitly human.",
  primaryKeyPropertyApiName: "candidateId",
  titlePropertyApiName: "releaseLabel",
  interfaceActionsEnabled: true,
  implementsInterfaces: [
    {
      implements: pipelineExecutionStageInterface,
      propertyMapping: [
        { interfaceProperty: "pipelineStageId", mapsTo: "candidateId" },
        { interfaceProperty: "pipelineRunId", mapsTo: "runId" },
        { interfaceProperty: "pipelinePhase", mapsTo: "phase" },
        { interfaceProperty: "pipelineStageStatus", mapsTo: "status" },
        { interfaceProperty: "pipelineExecutionPlane", mapsTo: "executionPlane" },
        { interfaceProperty: "pipelineCommitSha", mapsTo: "commitSha" },
        { interfaceProperty: "pipelineTouchTimeSeconds", mapsTo: "touchTimeSeconds" },
        { interfaceProperty: "pipelineWaitTimeSeconds", mapsTo: "waitTimeSeconds" },
        { interfaceProperty: "pipelineEvidenceSha256", mapsTo: "evidenceSha256" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "recordedAt" },
      ],
    },
    {
      implements: securityAttestedArtifactInterface,
      propertyMapping: [
        { interfaceProperty: "securityCsVerdict", mapsTo: "csVerdict" },
        { interfaceProperty: "securitySbomDigestSha256", mapsTo: "sbomDigestSha256" },
        { interfaceProperty: "pipelineCommitSha", mapsTo: "commitSha" },
        { interfaceProperty: "pipelineEvidenceSha256", mapsTo: "evidenceSha256" },
      ],
    },
  ],
  properties: {
    candidateId: string,
    runId: string,
    releaseLabel: string,
    phase: string,
    status: string,
    executionPlane: string,
    commitSha: string,
    /** factory-image | ota-package | efi-gbl | robotnix-img | osdk-bundle */
    artifactKind: string,
    artifactSha256: string,
    /** unsigned | vm-test-key | owner-1password-signed */
    signingState: string,
    csVerdict: string,
    sbomDigestSha256: string,
    deliveryReady: boolean,
    /** pending | approved | rejected | held (never fabricated by automation) */
    humanApprovalState: string,
    approvedBy: string,
    approvedAt: timestamp,
    approvalRef: string,
    storeExpiryAt: timestamp,
    blockedReasons: string,
    touchTimeSeconds: double,
    waitTimeSeconds: double,
    evidenceSha256: string,
    recordedAt: timestamp,
  },
});

export const cdDeploymentRollout = defineObject({
  apiName: "CdDeploymentRollout",
  displayName: "CD2 Deployment Rollout",
  pluralDisplayName: "CD2 Deployment Rollouts",
  description:
    "Continuous Deployment (CD2): automated rollout for eligible channels (cuttlefish-ci, gad-kvm-staging) and human-gated signed canary/production OTA with automatic rollback.",
  primaryKeyPropertyApiName: "rolloutId",
  titlePropertyApiName: "displayName",
  interfaceActionsEnabled: true,
  implementsInterfaces: [
    {
      implements: pipelineExecutionStageInterface,
      propertyMapping: [
        { interfaceProperty: "pipelineStageId", mapsTo: "rolloutId" },
        { interfaceProperty: "pipelineRunId", mapsTo: "runId" },
        { interfaceProperty: "pipelinePhase", mapsTo: "phase" },
        { interfaceProperty: "pipelineStageStatus", mapsTo: "status" },
        { interfaceProperty: "pipelineExecutionPlane", mapsTo: "executionPlane" },
        { interfaceProperty: "pipelineCommitSha", mapsTo: "commitSha" },
        { interfaceProperty: "pipelineTouchTimeSeconds", mapsTo: "touchTimeSeconds" },
        { interfaceProperty: "pipelineWaitTimeSeconds", mapsTo: "waitTimeSeconds" },
        { interfaceProperty: "pipelineEvidenceSha256", mapsTo: "evidenceSha256" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "recordedAt" },
      ],
    },
  ],
  properties: {
    rolloutId: string,
    runId: string,
    candidateId: string,
    displayName: string,
    phase: string,
    status: string,
    executionPlane: string,
    commitSha: string,
    /** cuttlefish-ci | gad-kvm-staging | canary-fleet | production-ota */
    targetChannel: string,
    autoDeployEligible: boolean,
    /** queued | deploying | verifying-canary | live | rolled-back | blocked-human-gate */
    rolloutState: string,
    canaryHealthScore: double,
    rollbackTargetSha256: string,
    deployedUnits: integer,
    failedUnits: integer,
    rollbackTriggered: boolean,
    rollbackReason: string,
    touchTimeSeconds: double,
    waitTimeSeconds: double,
    evidenceSha256: string,
    recordedAt: timestamp,
  },
});

export const robotnixCapabilitySnapshot = defineObject({
  apiName: "RobotnixCapabilitySnapshot",
  displayName: "Robotnix Capability Snapshot",
  pluralDisplayName: "Robotnix Capability Snapshots",
  description:
    "Observed state of Robotnix adoption in Awai OS (eval/EFI-golden/staging vs full img/OTA build readiness and disk/signing gaps).",
  primaryKeyPropertyApiName: "snapshotId",
  titlePropertyApiName: "blockingGap",
  properties: {
    snapshotId: string,
    runId: string,
    robotnixRev: string,
    androidVersion: integer,
    apiLevel: integer,
    manifestProjects: integer,
    evalOk: boolean,
    efiGoldenOk: boolean,
    abStagingOk: boolean,
    fullImgBuilt: boolean,
    ciWorkflowWired: boolean,
    diskRequiredGiB: double,
    gadFreeGiB: double,
    diskGapGiB: double,
    releaseSigningReady: boolean,
    standardAppsWired: boolean,
    singleSuperLayoutSet: boolean,
    contentHashLockReady: boolean,
    prebuiltOverlayWired: boolean,
    blockingGap: string,
    measuredAt: timestamp,
  },
});

export const robotnixCacheLayer = defineObject({
  apiName: "RobotnixCacheLayer",
  displayName: "Robotnix Cache Layer",
  pluralDisplayName: "Robotnix Cache Layers",
  description:
    "2-layer Robotnix cache-minimization record classifying each commit into zero-os-rebuild, efi-golden-staging, prebuilt-app-overlay, or base-os-derivation to avoid unnecessary 250 GiB AOSP full rebuilds.",
  primaryKeyPropertyApiName: "layerId",
  titlePropertyApiName: "displayName",
  interfaceActionsEnabled: true,
  implementsInterfaces: [
    {
      implements: pipelineExecutionStageInterface,
      propertyMapping: [
        { interfaceProperty: "pipelineStageId", mapsTo: "layerId" },
        { interfaceProperty: "pipelineRunId", mapsTo: "runId" },
        { interfaceProperty: "pipelinePhase", mapsTo: "phase" },
        { interfaceProperty: "pipelineStageStatus", mapsTo: "status" },
        { interfaceProperty: "pipelineExecutionPlane", mapsTo: "executionPlane" },
        { interfaceProperty: "pipelineCommitSha", mapsTo: "commitSha" },
        { interfaceProperty: "pipelineTouchTimeSeconds", mapsTo: "touchTimeSeconds" },
        { interfaceProperty: "pipelineWaitTimeSeconds", mapsTo: "waitTimeSeconds" },
        { interfaceProperty: "pipelineEvidenceSha256", mapsTo: "evidenceSha256" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "recordedAt" },
      ],
    },
  ],
  properties: {
    layerId: string,
    runId: string,
    displayName: string,
    phase: string,
    /** zero-os-rebuild | efi-golden-staging | prebuilt-app-overlay | base-os-derivation */
    layerKind: string,
    status: string,
    executionPlane: string,
    commitSha: string,
    baseOsRevisionsSha256: string,
    derivationHash: string,
    nixTargetsCsv: string,
    changedPathsCount: integer,
    cacheHit: boolean,
    avoidedFullAospRebuild: boolean,
    savedMinutes: double,
    savedDiskGiB: double,
    nixStorePath: string,
    rebuiltAppsCsv: string,
    ccacheEnabled: boolean,
    touchTimeSeconds: double,
    waitTimeSeconds: double,
    evidenceSha256: string,
    recordedAt: timestamp,
  },
});

export const tocBottleneckSnapshot = defineObject({
  apiName: "TocBottleneckSnapshot",
  displayName: "TOC Bottleneck Snapshot",
  pluralDisplayName: "TOC Bottleneck Snapshots",
  description:
    "Theory of Constraints 5-Focusing-Steps & Drum-Buffer-Rope diagnostic across CI, CS, CD1, and CD2.",
  primaryKeyPropertyApiName: "snapshotId",
  titlePropertyApiName: "drumResource",
  implementsInterfaces: [
    {
      implements: tocGovernedNodeInterface,
      propertyMapping: [
        { interfaceProperty: "tocDrumResource", mapsTo: "drumResource" },
        { interfaceProperty: "tocBufferZone", mapsTo: "bufferZone" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "measuredAt" },
      ],
    },
  ],
  properties: {
    snapshotId: string,
    runId: string,
    windowDate: string,
    drumPhase: string,
    drumResource: string,
    drumUtilizationPct: double,
    avgCiLeadSeconds: double,
    avgCsLeadSeconds: double,
    avgCd1LeadSeconds: double,
    avgCd2LeadSeconds: double,
    flowEfficiencyPct: double,
    wipCount: integer,
    wipCap: integer,
    approvalQueueCount: integer,
    approvalBufferCap: integer,
    bufferZone: string,
    exploitAction: string,
    subordinateRule: string,
    elevatePlan: string,
    measuredAt: timestamp,
  },
});

export const dailyPipelineImprovement = defineObject({
  apiName: "DailyPipelineImprovement",
  displayName: "Daily Pipeline Improvement",
  pluralDisplayName: "Daily Pipeline Improvements",
  description:
    "Daily TOC Kaizen cycle record targeting the single primary CI/CS/CD1/CD2 Drum constraint.",
  primaryKeyPropertyApiName: "improvementId",
  titlePropertyApiName: "targetConstraint",
  implementsInterfaces: [
    {
      implements: tocGovernedNodeInterface,
      propertyMapping: [
        { interfaceProperty: "tocDrumResource", mapsTo: "targetConstraint" },
        { interfaceProperty: "tocBufferZone", mapsTo: "bufferZone" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "recordedAt" },
      ],
    },
  ],
  properties: {
    improvementId: string,
    snapshotId: string,
    dateJst: string,
    targetConstraint: string,
    bufferZone: string,
    hypothesis: string,
    actionTaken: string,
    beforeMetric: string,
    afterMetric: string,
    deltaPct: double,
    /** improved | neutral | regressed | planned */
    outcome: string,
    prUrl: string,
    linearIssueKey: string,
    recordedAt: timestamp,
  },
});

export const pipelinePolicyContract = defineObject({
  apiName: "PipelinePolicyContract",
  displayName: "Pipeline Policy Contract",
  pluralDisplayName: "Pipeline Policy Contracts",
  description: "Fail-closed CI/CS/CD1/CD2 governance contract (Zero-.sh/.mjs, CS fail-closed, CD1 human ship gate, TOC WIP/buffer caps).",
  primaryKeyPropertyApiName: "policyId",
  titlePropertyApiName: "name",
  properties: {
    policyId: string,
    name: string,
    csFailClosed: boolean,
    requireZeroShMjs: boolean,
    cd1RequiresHumanShipForProduction: boolean,
    /** Comma-separated channels eligible for automated CD2 Continuous Deployment. */
    cd2AutoDeployChannelsCsv: string,
    minCanaryHealthScore: double,
    maxWipRuns: integer,
    approvalBufferCap: integer,
    minGadFreeGiBForRobotnix: double,
    /** codex:awai-ci-execution-plane: comma-separated canonical Awai CI/CS/CD execution planes. */
    canonicalCiExecutionPlanesCsv: string,
    /** codex:awai-ci-execution-plane: GitHub-hosted Actions runners are never the canonical execution path. */
    forbidGithubHostedCanonicalExecution: boolean,
    updatedAt: timestamp,
  },
});

export const awaiPrCheckReceipt = defineObject({
  apiName: "AwaiPrCheckReceipt",
  displayName: "Awai PR Check Receipt",
  pluralDisplayName: "Awai PR Check Receipts",
  description:
    "OSDK receipt for an owned-org PR head check executed on the Awai VM / Awai network execution plane (gad bare-metal KVM, docker --network=none) and mirrored to the PR head as GitHub commit status awai-vm/osdk-check (AWAI-4352 / codex:awai-ci-execution-plane).",
  primaryKeyPropertyApiName: "receiptDigest",
  titlePropertyApiName: "runId",
  properties: {
    receiptDigest: string,
    runId: string,
    policyId: string,
    repo: string,
    prNumber: integer,
    headSha: string,
    statusContext: string,
    /** success | failure | error */
    state: string,
    executionPlane: string,
    hostId: string,
    /** canonical | fail-closed (evaluateCiExecutionPlane) */
    planeDecision: string,
    admissionDigest: string,
    gatesPassed: integer,
    gatesTotal: integer,
    durationMs: integer,
    networkPolicy: string,
    recordedAt: timestamp,
  },
});

export const legacyPipelineReplacement = defineObject({
  apiName: "LegacyPipelineReplacement",
  displayName: "Legacy Pipeline Replacement",
  pluralDisplayName: "Legacy Pipeline Replacements",
  description:
    "Tracks every legacy workflow, debug harness, or manual build/delivery script slated for full replacement once the OSDK CI/CS/CD1/CD2 debug & delivery cycles pass stability criteria.",
  primaryKeyPropertyApiName: "replacementId",
  titlePropertyApiName: "legacyPath",
  implementsInterfaces: [
    {
      implements: tocGovernedNodeInterface,
      propertyMapping: [
        { interfaceProperty: "tocDrumResource", mapsTo: "drumResource" },
        { interfaceProperty: "tocBufferZone", mapsTo: "bufferZone" },
        { interfaceProperty: "pipelineRecordedAt", mapsTo: "verifiedAt" },
      ],
    },
  ],
  properties: {
    replacementId: string,
    policyId: string,
    legacyPath: string,
    /** github-workflow | manual-build-script | debug-harness | ota-delivery-script */
    legacyKind: string,
    /** ci | cs | cd-delivery | cd-deployment | debug-cycle */
    replacementPhase: string,
    /** shadow | canary | ready-for-cutover | replaced | retired */
    cutoverState: string,
    priorityOrder: integer,
    hasForbiddenShMjs: boolean,
    requiresFullRobotnixImg: boolean,
    consecutiveGreenRuns: integer,
    requiredGreenRuns: integer,
    debugCycleStable: boolean,
    deliveryCycleStable: boolean,
    replacementTarget: string,
    drumResource: string,
    bufferZone: string,
    verifiedAt: timestamp,
  },
});

// ---------------------------------------------------------------------------
// 4. LinkTypes (8 Directed Ontology Relationships)
// ---------------------------------------------------------------------------

export const pipelineRunCiStages = defineLink({
  apiName: "pipelineRunCiStages",
  one: { object: pipelineRun, metadata: { apiName: "pipelineRun", displayName: "Pipeline Run", pluralDisplayName: "Pipeline Runs" } },
  toMany: { object: ciBuildStage, metadata: { apiName: "ciStages", displayName: "CI Stage", pluralDisplayName: "CI Stages" } },
  manyForeignKeyProperty: "runId",
});

export const pipelineRunCsGates = defineLink({
  apiName: "pipelineRunCsGates",
  one: { object: pipelineRun, metadata: { apiName: "pipelineRun", displayName: "Pipeline Run", pluralDisplayName: "Pipeline Runs" } },
  toMany: { object: csSecurityGate, metadata: { apiName: "csGates", displayName: "CS Gate", pluralDisplayName: "CS Gates" } },
  manyForeignKeyProperty: "runId",
});

export const pipelineRunDeliveryCandidates = defineLink({
  apiName: "pipelineRunDeliveryCandidates",
  one: { object: pipelineRun, metadata: { apiName: "pipelineRun", displayName: "Pipeline Run", pluralDisplayName: "Pipeline Runs" } },
  toMany: {
    object: cdDeliveryCandidate,
    metadata: { apiName: "deliveryCandidates", displayName: "CD1 Delivery Candidate", pluralDisplayName: "CD1 Delivery Candidates" },
  },
  manyForeignKeyProperty: "runId",
});

export const deliveryCandidateRollouts = defineLink({
  apiName: "deliveryCandidateRollouts",
  one: {
    object: cdDeliveryCandidate,
    metadata: { apiName: "deliveryCandidate", displayName: "CD1 Delivery Candidate", pluralDisplayName: "CD1 Delivery Candidates" },
  },
  toMany: {
    object: cdDeploymentRollout,
    metadata: { apiName: "deploymentRollouts", displayName: "CD2 Rollout", pluralDisplayName: "CD2 Rollouts" },
  },
  manyForeignKeyProperty: "candidateId",
});

export const pipelineRunRobotnixSnapshots = defineLink({
  apiName: "pipelineRunRobotnixSnapshots",
  one: { object: pipelineRun, metadata: { apiName: "pipelineRun", displayName: "Pipeline Run", pluralDisplayName: "Pipeline Runs" } },
  toMany: {
    object: robotnixCapabilitySnapshot,
    metadata: { apiName: "robotnixSnapshots", displayName: "Robotnix Snapshot", pluralDisplayName: "Robotnix Snapshots" },
  },
  manyForeignKeyProperty: "runId",
});

export const pipelineRunRobotnixCacheLayers = defineLink({
  apiName: "pipelineRunRobotnixCacheLayers",
  one: { object: pipelineRun, metadata: { apiName: "pipelineRun", displayName: "Pipeline Run", pluralDisplayName: "Pipeline Runs" } },
  toMany: {
    object: robotnixCacheLayer,
    metadata: { apiName: "robotnixCacheLayers", displayName: "Robotnix Cache Layer", pluralDisplayName: "Robotnix Cache Layers" },
  },
  manyForeignKeyProperty: "runId",
});

export const pipelineRunTocSnapshots = defineLink({
  apiName: "pipelineRunTocSnapshots",
  one: { object: pipelineRun, metadata: { apiName: "pipelineRun", displayName: "Pipeline Run", pluralDisplayName: "Pipeline Runs" } },
  toMany: {
    object: tocBottleneckSnapshot,
    metadata: { apiName: "tocSnapshots", displayName: "TOC Snapshot", pluralDisplayName: "TOC Snapshots" },
  },
  manyForeignKeyProperty: "runId",
});

export const tocSnapshotDailyImprovements = defineLink({
  apiName: "tocSnapshotDailyImprovements",
  one: {
    object: tocBottleneckSnapshot,
    metadata: { apiName: "tocSnapshot", displayName: "TOC Snapshot", pluralDisplayName: "TOC Snapshots" },
  },
  toMany: {
    object: dailyPipelineImprovement,
    metadata: { apiName: "dailyImprovements", displayName: "Daily Improvement", pluralDisplayName: "Daily Improvements" },
  },
  manyForeignKeyProperty: "snapshotId",
});

export const policyGovernedRuns = defineLink({
  apiName: "policyGovernedRuns",
  one: {
    object: pipelinePolicyContract,
    metadata: { apiName: "policy", displayName: "Policy Contract", pluralDisplayName: "Policy Contracts" },
  },
  toMany: {
    object: pipelineRun,
    metadata: { apiName: "governedRuns", displayName: "Governed Run", pluralDisplayName: "Governed Runs" },
  },
  manyForeignKeyProperty: "policyId",
});

export const policyLegacyReplacements = defineLink({
  apiName: "policyLegacyReplacements",
  one: {
    object: pipelinePolicyContract,
    metadata: { apiName: "policy", displayName: "Policy Contract", pluralDisplayName: "Policy Contracts" },
  },
  toMany: {
    object: legacyPipelineReplacement,
    metadata: { apiName: "legacyReplacements", displayName: "Legacy Replacement", pluralDisplayName: "Legacy Replacements" },
  },
  manyForeignKeyProperty: "policyId",
});

export const policyAwaiPrCheckReceipts = defineLink({
  apiName: "policyAwaiPrCheckReceipts",
  one: {
    object: pipelinePolicyContract,
    metadata: { apiName: "policy", displayName: "Policy Contract", pluralDisplayName: "Policy Contracts" },
  },
  toMany: {
    object: awaiPrCheckReceipt,
    metadata: { apiName: "awaiPrCheckReceipts", displayName: "Awai PR Check Receipt", pluralDisplayName: "Awai PR Check Receipts" },
  },
  manyForeignKeyProperty: "policyId",
});

// ---------------------------------------------------------------------------
// 5. Actions (13 Fail-Closed OSDK Actions, including Interface Action)
// ---------------------------------------------------------------------------

export const startPipelineRun = defineCreateObjectAction({ objectType: pipelineRun });
export const advancePipelineRun = defineModifyObjectAction({ objectType: pipelineRun });
export const recordCiStage = defineCreateObjectAction({ objectType: ciBuildStage });
export const recordCsGate = defineCreateObjectAction({ objectType: csSecurityGate });
export const promoteCdDelivery = defineCreateObjectAction({ objectType: cdDeliveryCandidate });
export const recordHumanShipDecision = defineModifyObjectAction({ objectType: cdDeliveryCandidate });
export const executeCdDeployment = defineCreateObjectAction({ objectType: cdDeploymentRollout });
export const rollbackCdDeployment = defineModifyObjectAction({ objectType: cdDeploymentRollout });
export const recordRobotnixSnapshot = defineCreateObjectAction({ objectType: robotnixCapabilitySnapshot });
export const recordRobotnixCacheLayer = defineCreateObjectAction({ objectType: robotnixCacheLayer });
export const recordTocBottleneck = defineCreateObjectAction({ objectType: tocBottleneckSnapshot });
export const recordDailyImprovement = defineCreateObjectAction({ objectType: dailyPipelineImprovement });
export const recordLegacyReplacement = defineCreateObjectAction({ objectType: legacyPipelineReplacement });
export const executeLegacyCutover = defineModifyObjectAction({ objectType: legacyPipelineReplacement });
export const updatePipelinePolicy = defineModifyObjectAction({ objectType: pipelinePolicyContract });
export const recordAwaiPrCheckReceipt = defineCreateObjectAction({ objectType: awaiPrCheckReceipt });

/** Polymorphic interface action updating TOC touch/wait telemetry & evidence on any PipelineExecutionStage. */
export const updatePipelineStageTelemetry = defineModifyInterfaceObjectAction({
  interfaceType: pipelineExecutionStageInterface,
});

// ---------------------------------------------------------------------------
// 6. OSDK Function Contracts (implemented in pipeline-functions.mts)
// ---------------------------------------------------------------------------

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
