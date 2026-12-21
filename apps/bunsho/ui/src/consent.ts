// Bunsho's save hand-off goes through the canonical kotoba-client-runtime broker.
// The app supplies only the operation declaration and browser-action handler; the
// vendored runtime owns consent display, arming, and per-operation approval.
import {
  createClientConsentHost,
  createClientOperationBroker,
  type ClientOperationBroker,
} from "../vendor/awai-ui/kotoba-client-runtime.js";

export const SAVE_SELECTOR = Object.freeze({
  capability: "awai.bunsho.save",
  service: "local-document-store",
  operation: "save-document",
});

export function saveOperation() {
  return Object.freeze({
    ...SAVE_SELECTOR,
    consent: "each-operation",
    "data-categories": Object.freeze(["document-title", "document-content"]),
    endpoint: Object.freeze({ "browser-action": "save", recipient: "user-selected-app" }),
    disclosure: Object.freeze({
      recipient: "この端末の文書保存先",
      country: "JP",
      data: Object.freeze(["文書のタイトル", "文書の本文"]),
      "special-care": false,
      purpose: "作成した文書をこの端末に保存する",
      frequency: "one-time",
      withdrawal: "設定から保存済みの文書を削除できます",
    }),
  });
}

export function createSaveBroker(onApprove: (payload: { entityId: string; documentTitle: string }) => Promise<unknown>): ClientOperationBroker {
  const operation = saveOperation();
  const descriptor = Object.freeze({
    schema: "kotoba.app.client-runtime.v1",
    target: "browser",
    profile: "restricted-wasm-v1",
    entry: "index.html",
    "local-state": { adapter: "memory", schema: "awai.bunsho.consent.v1", version: 1 },
    workers: [],
    operations: [operation],
  });
  return createClientOperationBroker({
    runtime: descriptor,
    requestedCapabilities: [SAVE_SELECTOR.capability],
    approvedOperations: descriptor.operations,
    hostSupportedOperations: [[SAVE_SELECTOR.capability, SAVE_SELECTOR.service, SAVE_SELECTOR.operation]],
    consentHost: createClientConsentHost(),
    browserAdapters: {
      [SAVE_SELECTOR.service]: {
        [SAVE_SELECTOR.operation]: async ({ payload }: { payload: { entityId: string; documentTitle: string } }) => onApprove(payload),
      },
    },
  });
}

export async function saveThroughCanonicalConsent(
  entityId: string,
  documentTitle: string,
  onApprove: (payload: { entityId: string; documentTitle: string }) => Promise<unknown>,
) {
  const broker = createSaveBroker(onApprove);
  return broker.invoke(SAVE_SELECTOR, { entityId, documentTitle });
}
