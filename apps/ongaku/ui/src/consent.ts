// Ongaku's playlist publication hand-off, behind the canonical kotoba-client-runtime broker.
// The app supplies only the operation declaration and browser-action handler; the vendored
// runtime owns consent UI, allow arming, and per-operation approval.
import {
  createClientConsentHost,
  createClientOperationBroker,
  type ClientOperationBroker,
} from "../vendor/awai-ui/kotoba-client-runtime.js";

export const PUBLISH_SELECTOR = Object.freeze({
  capability: "awai.ongaku.publish",
  service: "user-selected-recipient",
  operation: "publish-playlist",
});

export function publishOperation() {
  return Object.freeze({
    ...PUBLISH_SELECTOR,
    consent: "each-operation",
    "data-categories": Object.freeze(["playlist-name", "playlist-visibility"]),
    endpoint: Object.freeze({ "browser-action": "publish", recipient: "user-selected-app" }),
    disclosure: Object.freeze({
      recipient: "利用者がこの端末で選ぶ相手",
      country: "JP",
      data: Object.freeze(["プレイリストの名前", "公開の範囲"]),
      "special-care": false,
      purpose: "プレイリストの公開範囲を共有する",
      frequency: "one-time",
    }),
  });
}

export function createPublishBroker(onApprove: (payload: { playlistId: string; visibility: string }) => Promise<unknown>): ClientOperationBroker {
  const operation = publishOperation();
  const descriptor = Object.freeze({
    schema: "kotoba.app.client-runtime.v1",
    target: "browser",
    profile: "restricted-wasm-v1",
    entry: "index.html",
    "local-state": { adapter: "memory", schema: "awai.ongaku.consent.v1", version: 1 },
    workers: [],
    operations: [operation],
  });
  return createClientOperationBroker({
    runtime: descriptor,
    requestedCapabilities: [PUBLISH_SELECTOR.capability],
    approvedOperations: descriptor.operations,
    hostSupportedOperations: [[PUBLISH_SELECTOR.capability, PUBLISH_SELECTOR.service, PUBLISH_SELECTOR.operation]],
    consentHost: createClientConsentHost(),
    browserAdapters: {
      [PUBLISH_SELECTOR.service]: {
        [PUBLISH_SELECTOR.operation]: async ({ payload }: { payload: { playlistId: string; visibility: string } }) => onApprove(payload),
      },
    },
  });
}

export async function publishThroughCanonicalConsent(playlistId: string, visibility: string, onApprove: (payload: { playlistId: string; visibility: string }) => Promise<unknown>) {
  const broker = createPublishBroker(onApprove);
  return broker.invoke(PUBLISH_SELECTOR, { playlistId, visibility });
}
