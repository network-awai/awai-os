// Build / RC operations ontology (awai-build-ops; codex:osdk-build, Orca item 1336).
//
// Owner request 2026-12-19: raise Ontology SDK use in Awai OS development to 95% or more in every area. For the
// build and RC path this means every source build, target-files staging, add_img_to_target_files run, disk and
// factory image composition, QEMU / Cuttlefish boot check, installer UKI or USB build and device-file generation is
// one BuildActionRun: VALIDATE_ONLY first, VALIDATE_AND_EXECUTE only with the receipt digest the validate run
// returned, and an evidence SHA-256 when it completes. The Python under android/desktop stays as the implementation
// of an Action; it is not run directly. BuildScript rows are the classified list of every .py / .sh under
// android/desktop/pc-ab-device (build-scripts.json): which Action or Function runs it, or why it is not an operation.
//
// build-ops.mts is the executor. It signs nothing, reads no key and never targets a device: signing and publishing
// stay with the delegated signer and its ledger, device operations with device-ops.mts.
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineModifyObjectAction, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const boolean = { type: "boolean" } as const;

export const BUILD_RUN_STATES = ["validated", "refused", "executing", "done", "failed"];
export const BUILD_SCRIPT_DISPOSITIONS = [
  "action", "function", "fleet-operation", "shipped-helper", "library", "on-device", "generated", "test", "retired", "other-scope",
];

export const buildActionRun = defineObject({
  apiName: "BuildActionRun",
  displayName: "Build Action Run",
  pluralDisplayName: "Build Action Runs",
  description: "One VALIDATE_ONLY / VALIDATE_AND_EXECUTE run of a build or RC Action (build-ops.mts).",
  primaryKeyPropertyApiName: "runId",
  titlePropertyApiName: "runId",
  properties: {
    runId: string,
    actionName: string,
    /** VALIDATE_ONLY | VALIDATE_AND_EXECUTE */
    mode: string,
    /** allow-execute | fail-closed-block */
    decision: string,
    /** JSON array of refusal reasons. */
    reasons: string,
    /** sha256 over action, run, parameters, implementation digests and policy version. */
    validateReceiptDigest: string,
    /** JSON: the validated parameters (paths and digests only; never key material). */
    parametersJson: string,
    /** hosted | fleet | local */
    implementation: string,
    /** JSON: repo path -> sha256 of the code the Action runs (or the shipped tree digest). */
    implementationSha256: string,
    fleetOperationId: string,
    /** validated | refused | executing | done | failed */
    state: string,
    approvalRef: string,
    resultSummary: string,
    evidenceSha256: string,
    issueKey: string,
    policyVersion: string,
    requiresOwner: boolean,
    at: timestamp,
    updatedAt: timestamp,
  },
});

export const buildScript = defineObject({
  apiName: "BuildScript",
  displayName: "Build Script",
  pluralDisplayName: "Build Scripts",
  description: "One .py / .sh under android/desktop/pc-ab-device and how it is reached (build-scripts.json).",
  primaryKeyPropertyApiName: "path",
  titlePropertyApiName: "path",
  properties: {
    path: string,
    /** action | function | fleet-operation | shipped-helper | library | on-device | generated | test | retired | other-scope */
    disposition: string,
    /** The Action, Function or fleet operation kind that runs it, when there is one. */
    reachedBy: string,
    /** The worker scope that owns it when it is outside codex:osdk-build. */
    ownerScope: string,
    /** How it was reached before 2026-12-19 (direct | action | not-an-operation). */
    before: string,
    reason: string,
  },
});

export const recordBuildActionRun = defineCreateObjectAction({ objectType: buildActionRun, apiName: "record-build-action-run", displayName: "Record build action run", primaryKeyOption: "userInput" });
export const completeBuildActionRun = defineModifyObjectAction({ objectType: buildActionRun, apiName: "complete-build-action-run", displayName: "Complete build action run" });
export const recordBuildScript = defineCreateObjectAction({ objectType: buildScript, apiName: "record-build-script", displayName: "Record build script", primaryKeyOption: "userInput" });
