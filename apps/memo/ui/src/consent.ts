// Memo's external share hand-off, behind the canonical kotoba-client-runtime broker.
// The app supplies only the operation declaration and the browser-action handler; the
// vendored runtime owns the consent dialog, allow arming, and per-operation approval.
import {
  createClientConsentHost,
  createClientOperationBroker,
  type ClientOperationBroker,
} from "../vendor/awai-ui/kotoba-client-runtime.js";

export const SHARE_SELECTOR = Object.freeze({
  capability: "awai.memo.share",
  service: "user-selected-recipient",
  operation: "share-note",
});

export function shareOperation() {
  return Object.freeze({
    ...SHARE_SELECTOR,
    consent: "each-operation",
    "data-categories": Object.freeze(["memo-body"]),
    endpoint: Object.freeze({ "browser-action": "share", recipient: "user-selected-app" }),
    disclosure: Object.freeze({
      recipient: "利用者がこの端末で選ぶ相手",
      country: "JP",
      data: Object.freeze(["メモの本文"]),
      "special-care": false,
      purpose: "選んだ相手とメモを共有する",
      frequency: "one-time",
    }),
  });
}

export function createShareBroker(onApprove: (payload: { noteId: string; body: string }) => Promise<unknown>): ClientOperationBroker {
  const operation = shareOperation();
  const descriptor = Object.freeze({
    schema: "kotoba.app.client-runtime.v1",
    target: "browser",
    profile: "restricted-wasm-v1",
    entry: "index.html",
    "local-state": { adapter: "memory", schema: "awai.memo.consent.v1", version: 1 },
    workers: [],
    operations: [operation],
  });
  return createClientOperationBroker({
    runtime: descriptor,
    requestedCapabilities: [SHARE_SELECTOR.capability],
    approvedOperations: descriptor.operations,
    hostSupportedOperations: [[SHARE_SELECTOR.capability, SHARE_SELECTOR.service, SHARE_SELECTOR.operation]],
    consentHost: createClientConsentHost(),
    browserAdapters: {
      [SHARE_SELECTOR.service]: {
        [SHARE_SELECTOR.operation]: async ({ payload }: { payload: { noteId: string; body: string } }) => onApprove(payload),
      },
    },
  });
}

export async function shareThroughCanonicalConsent(noteId: string, body: string, onApprove: (payload: { noteId: string; body: string }) => Promise<unknown>) {
  const broker = createShareBroker(onApprove);
  return broker.invoke(SHARE_SELECTOR, { noteId, body });
}
