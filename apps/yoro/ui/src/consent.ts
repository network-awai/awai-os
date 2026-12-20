// Yoro's external action hand-off, behind the canonical kotoba-client-runtime broker.
import { createClientConsentHost, createClientOperationBroker, type ClientOperationBroker } from "../vendor/awai-ui/kotoba-client-runtime.js";

export const ARCHIVE_SELECTOR = Object.freeze({ capability: "awai.yoro.archive", service: "user-selected-space", operation: "archive-space" });

export function archiveOperation() {
  return Object.freeze({
    ...ARCHIVE_SELECTOR,
    consent: "each-operation",
    "data-categories": Object.freeze(["space-name"]),
    endpoint: Object.freeze({ "browser-action": "archive", recipient: "user-selected-app" }),
    disclosure: Object.freeze({
      recipient: "利用者がこの端末で選ぶ相手",
      country: "JP",
      data: Object.freeze(["スペースの名前"]),
      "special-care": false,
      purpose: "選んだスペースをアーカイブする",
      frequency: "one-time",
    }),
  });
}

export function createArchiveBroker(onApprove: (payload: { spaceId: string; name: string }) => Promise<unknown>): ClientOperationBroker {
  const operation = archiveOperation();
  const descriptor = Object.freeze({
    schema: "kotoba.app.client-runtime.v1", target: "browser", profile: "restricted-wasm-v1", entry: "index.html",
    "local-state": { adapter: "memory", schema: "awai.yoro.consent.v1", version: 1 }, workers: [], operations: [operation],
  });
  return createClientOperationBroker({
    runtime: descriptor, requestedCapabilities: [ARCHIVE_SELECTOR.capability], approvedOperations: descriptor.operations,
    hostSupportedOperations: [[ARCHIVE_SELECTOR.capability, ARCHIVE_SELECTOR.service, ARCHIVE_SELECTOR.operation]],
    consentHost: createClientConsentHost(),
    browserAdapters: { [ARCHIVE_SELECTOR.service]: { [ARCHIVE_SELECTOR.operation]: async ({ payload }: { payload: { spaceId: string; name: string } }) => onApprove(payload) } },
  });
}

export async function archiveThroughCanonicalConsent(spaceId: string, name: string, onApprove: (payload: { spaceId: string; name: string }) => Promise<unknown>) {
  return createArchiveBroker(onApprove).invoke(ARCHIVE_SELECTOR, { spaceId, name });
}
