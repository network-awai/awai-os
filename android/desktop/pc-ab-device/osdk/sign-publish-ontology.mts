// Signing and OTA publish ontology (awai-sign-publish; codex:osdk-sign-publish, Orca item 1336, AWAI-4296 / AWAI-4332 follow-up).
//
// Owner request 2026-12-19: Ontology SDK use in Awai OS development at 95% or more in every area. Every signing
// and pilot-feed publish step is an Action (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE with the matching receipt) or a
// read-only Function. sign-publish.mts is the executor; the Python and Swift signers and publish-index.py stay as
// the implementation, reached only through their Action.
//
// Keys never enter this ontology: a run records key roles, pinned certificate / public-key SHA-256, ledger line
// numbers and artifact SHA-256 only. The delegated signing ledger, its STOP file and its limits are unchanged and
// remain the authority on what may be signed. Pilot publish Actions address only the pilot feed; deploying a
// customer feed index change via deploy-feed-worker requires customerChange=true and owner approval.
// publish-common-release publishes a release that covers one or more targets and always needs owner approval.
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineModifyObjectAction, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const boolean = { type: "boolean" } as const;
const integer = { type: "integer" } as const;

/** The Actions. Each runs VALIDATE_ONLY first and VALIDATE_AND_EXECUTE only with the matching receipt. */
export const SIGN_PUBLISH_ACTION_NAMES = [
  "sign-factory-evaluation",
  "publish-factory-evaluation",
  "publish-common-release",
  "sign-build",
  "delegated-sign",
  "make-ota-manifest",
  "sign-ota-manifest",
  "sign-efi",
  "upload-release-asset",
  "publish-index",
  "feed-pr",
  "merge-feed-pr",
  "deploy-feed-worker",
];
/** The read-only Functions. */
export const SIGN_PUBLISH_FUNCTION_NAMES = ["factory-key-status", "ledger-status", "manifest-verify", "release-asset-readback", "feed-readback", "customer-feed-readback", "manifest-key-present", "common-release-agreement"];

export const signPublishRun = defineObject({
  apiName: "SignPublishRun",
  displayName: "Sign / Publish Run",
  pluralDisplayName: "Sign / Publish Runs",
  description: "One VALIDATE_ONLY or VALIDATE_AND_EXECUTE run of a signing or pilot-feed publish Action, with its receipt and audit evidence.",
  primaryKeyPropertyApiName: "runId",
  titlePropertyApiName: "runId",
  properties: {
    runId: string,
    /** One of SIGN_PUBLISH_ACTION_NAMES. */
    actionName: string,
    /** The build (incremental) the run is for. */
    build: string,
    /** VALIDATE_ONLY | VALIDATE_AND_EXECUTE */
    mode: string,
    /** allow-validate-only | allow-execute | fail-closed-block */
    decision: string,
    /** JSON: fail-closed reasons. */
    reasons: string,
    /** JSON: the validated parameters (paths, hashes, roles; never key material). */
    params: string,
    /** JSON: the facts the validation read (ledger tip, limits, hashes, git state). */
    facts: string,
    validateReceiptDigest: string,
    /** The sign-build run a delegated-sign run belongs to. */
    parentRunId: string,
    /** validated | executing | done | failed | refused */
    state: string,
    resultSummary: string,
    /** JSON: what the execute step produced (output SHA-256, ledger line, PR, Worker version, probe status). */
    result: string,
    evidenceSha256: string,
    policyVersion: string,
    issueKey: string,
    /** True for sign-efi, sign-manifest-owner, publish-common-release, a customer feed change and owner-gated scripts. */
    requiresOwner: boolean,
    approvalRef: string,
    /** Line number of this run in the hash-chained audit file. */
    auditLine: integer,
    at: timestamp,
    updatedAt: timestamp,
  },
});

export const signedArtifact = defineObject({
  apiName: "SignedArtifact",
  displayName: "Signed Artifact",
  pluralDisplayName: "Signed Artifacts",
  description: "One file a signing Action produced or a publish Action shipped, by SHA-256.",
  primaryKeyPropertyApiName: "sha256",
  titlePropertyApiName: "name",
  properties: {
    sha256: string,
    name: string,
    size: integer,
    /** vbmeta-sig | payload-sig | whole-file-sig | apk | ota-zip | ota-manifest | ota-manifest-sig | efi | feed-index */
    kind: string,
    build: string,
    /** The key role that signed it (for example ota-release, release-2026-12, uefi-db-v2). */
    keyRole: string,
    /** The delegated ledger line (n), when the delegated signer made it. */
    ledgerLine: integer,
    /** Public URL once uploaded (GitHub release asset); empty before. */
    url: string,
    producedByRunId: string,
    pilotOnly: boolean,
    at: timestamp,
  },
});

export const recordSignPublishRun = defineCreateObjectAction({ objectType: signPublishRun, apiName: "record-sign-publish-run", displayName: "Record sign / publish run", primaryKeyOption: "userInput" });
export const completeSignPublishRun = defineModifyObjectAction({ objectType: signPublishRun, apiName: "complete-sign-publish-run", displayName: "Complete sign / publish run" });
export const recordSignedArtifact = defineCreateObjectAction({ objectType: signedArtifact, apiName: "record-signed-artifact", displayName: "Record signed artifact", primaryKeyOption: "userInput" });
