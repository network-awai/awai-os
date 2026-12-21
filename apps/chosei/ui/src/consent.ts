import {
  createClientConsentHost,
  createClientOperationBroker,
  type ClientOperationBroker,
} from "../vendor/awai-ui/kotoba-client-runtime.js";

export const SHARE_SELECTOR = Object.freeze({
  capability: "awai.chosei.share",
  service: "user-selected-recipient",
  operation: "share-scheduling-request",
});

export function shareOperation() {
  return Object.freeze({
    ...SHARE_SELECTOR,
    consent: "each-operation",
    "data-categories": Object.freeze(["scheduling-title", "candidate-times"]),
    endpoint: Object.freeze({ "browser-action": "share", recipient: "user-selected-app" }),
    disclosure: Object.freeze({
      recipient: "利用者がこの端末で選ぶ相手",
      country: "JP",
      data: Object.freeze(["日程調整の名前と候補日時"]),
      "special-care": false,
      purpose: "選んだ相手と日程調整を共有する",
      frequency: "one-time",
    }),
  });
}

export function createShareBroker(onApprove: (payload: { invitationId: string; title: string }) => Promise<unknown>): ClientOperationBroker {
  const operation = shareOperation();
  const descriptor = Object.freeze({
    schema: "kotoba.app.client-runtime.v1",
    target: "browser",
    profile: "restricted-wasm-v1",
    entry: "index.html",
    "local-state": { adapter: "memory", schema: "awai.chosei.consent.v1", version: 1 },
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
        [SHARE_SELECTOR.operation]: async ({ payload }: { payload: { invitationId: string; title: string } }) => onApprove(payload),
      },
    },
  });
}

export async function shareThroughCanonicalConsent(invitationId: string, title: string, onApprove: () => Promise<unknown>) {
  const broker = createShareBroker(async () => onApprove());
  return broker.invoke(SHARE_SELECTOR, { invitationId, title });
}
