import assert from "node:assert/strict";
import { test } from "node:test";
import { beginSensitiveSurface, openGaka, screenTool, screenToolsAvailable } from "../src/screen-tools.js";

test("opening Gaka uses one fixed local command and verifies the package result", async (t) => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Android" }, configurable: true });
  const calls = [];
  let result = { schema: "awai.local-app-launch.v1", packageId: "network.awai.gaka", opened: true };
  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (...args) => {
      calls.push(args);
      return result;
    }
  };
  t.after(() => {
    delete globalThis.__TAURI_INTERNALS__;
    Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
  });
  await openGaka();
  assert.deepEqual(calls, [["awai_screen_tools", { action: "open-gaka" }]]);
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" }, configurable: true,
  });
  await openGaka();
  assert.deepEqual(calls[1], ["awai_screen_tools", { action: "open-gaka" }]);
  assert.equal(screenToolsAvailable(), false);
  result = { ...result, packageId: "unexpected.app" };
  await assert.rejects(openGaka(), /invalid-gaka-launch-result/);
  await assert.rejects(() => screenTool("open-gaka"), /screen-tools-unavailable/);
  delete globalThis.__TAURI_INTERNALS__;
  await assert.rejects(openGaka(), /gaka-unavailable/);
});

test("sensitive acknowledgements gate use and cleanup across overlapping surfaces", async (t) => {
  const result = { schema: "awai.screen-tools.result.v1", state: "stopped-sensitive-surface" };
  const calls = [];
  globalThis.__TAURI_INTERNALS__ = {
    invoke(command, args) {
      const { promise, resolve, reject } = Promise.withResolvers();
      calls.push({ command, ...args, resolve, reject });
      return promise;
    },
  };
  t.after(() => delete globalThis.__TAURI_INTERNALS__);

  const view = beginSensitiveSurface();
  const signing = beginSensitiveSurface();
  const [registration] = calls;
  assert.equal(registration.command, "awai_screen_tools");
  assert.equal(registration.action, "sensitive-document");
  assert.equal(calls.length, 1);
  registration.resolve(result);
  await new Promise(setImmediate);
  const [, first, second] = calls;
  assert.equal(first.documentId, registration.documentId);
  assert.equal(second.documentId, registration.documentId);
  assert.equal(first.command, "awai_screen_tools");
  assert.equal(first.action, "sensitive-enter");
  assert.equal(second.action, "sensitive-enter");
  assert.notEqual(first.token, second.token);

  const closeView = view.release();
  assert.equal(view.release(), closeView);
  assert.equal(calls.length, 3);
  first.resolve(result);
  await view.ready;
  await new Promise(setImmediate);
  assert.equal(calls[3].action, "sensitive-leave");
  assert.equal(calls[3].token, first.token);
  calls[3].resolve(result);
  await closeView;

  const closeSigning = signing.release();
  second.reject(new Error("native-entry-failed"));
  await assert.rejects(signing.ready, /native-entry-failed/);
  await new Promise(setImmediate);
  assert.equal(calls[4].action, "sensitive-leave");
  assert.equal(calls[4].token, second.token);
  calls[4].resolve(result);
  await closeSigning;
});
