import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { p256 } from "@noble/curves/nist.js";
import { accountSource, chooseAccount, restoreLinkedAccount } from "../src/identity/account-choice.js";
import { createLinkRequest, p256Did, SESSION_MS } from "../src/identity/link.js";
import { passkeyResponse } from "./signers.js";

const KEY = "otehon.account.v1", ANDROID = "Mozilla/5.0 (Linux; Android 17) Chrome/157";
const A = { accountDid: "did:example:a" }, B = { accountDid: "did:example:b" };
const bridge = { invoke() {} };

/** Both places an old version may have saved a link in. Every access is counted. */
function stores(t, { local, committed }) {
  const before = ["localStorage", "indexedDB"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const touched = { reads: 0, writes: 0 };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => { touched.reads++; return key === KEY ? local ?? null : null; },
    setItem: () => { touched.writes++; }, removeItem: () => { touched.writes++; } } });
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open: () => {
    touched.reads++;
    const open = { result: { close() {}, transaction: () => {
      const transaction = { objectStore: () => ({
        get: () => { const request = { result: committed }; queueMicrotask(() => transaction.oncomplete()); return request; },
        put: () => { touched.writes++; const request = {}; queueMicrotask(() => transaction.oncomplete()); return request; } }) };
      return transaction;
    } } };
    queueMicrotask(() => open.onsuccess());
    return open;
  } } });
  t.after(() => { for (const [name, d] of before) d ? Object.defineProperty(globalThis, name, d) : delete globalThis[name]; });
  return touched;
}
async function link(now) {
  const did = p256Did(p256.getPublicKey(p256.utils.randomSecretKey()));
  const { request } = await createLinkRequest(did, now);
  return { did, saved: { request, response: passkeyResponse(p256.utils.randomSecretKey(), request, now) } };
}

test("where the account comes from is decided once, and doubt means Awai OS", () => {
  assert.equal(accountSource({ navigator: { userAgent: ANDROID }, __TAURI_INTERNALS__: bridge }), "os");
  assert.equal(accountSource({ navigator: { userAgent: ANDROID }, location: { hostname: "tauri.localhost" } }), "os", "the app without its bridge is still the app");
  assert.equal(accountSource({ navigator: { userAgent: ANDROID }, location: { hostname: "awai.network" } }), "web", "a browser on Android is the web");
  assert.equal(accountSource({ navigator: { userAgent: "Macintosh" }, __TAURI_INTERNALS__: bridge }), "web");
  assert.equal(accountSource({}), "web");
});

test("on Android an old link is not read, not changed and not chosen", async t => {
  const { did, saved } = await link(Date.now());
  for (const store of [{ local: JSON.stringify(saved) }, { committed: saved }, { local: JSON.stringify(saved), committed: saved }, {}]) {
    const touched = stores(t, store);
    assert.equal(await restoreLinkedAccount("os", did), null);
    assert.deepEqual(touched, { reads: 0, writes: 0 });
  }
});

test("on Android only the account of Awai OS counts, in whatever order the answers come", () => {
  for (const [linked, host, expected] of [[A, null, null], [A, A, A], [A, B, B], [null, B, B], [null, null, null], [A, undefined, null]]) {
    assert.equal(chooseAccount("os", linked, host), expected);
  }
  // The old answer arrives after, and the account of Awai OS ends while the old one is still in memory.
  const seen = [[null, B], [A, B], [A, null]].map(([linked, host]) => chooseAccount("os", linked, host));
  assert.deepEqual(seen, [B, B, null]);
});

test("the web keeps its saved link until it ends or the person signs out", async t => {
  const now = Date.now(), { did, saved } = await link(now);
  stores(t, { local: JSON.stringify(saved) });
  const restored = await restoreLinkedAccount("web", did);
  assert.equal(restored.method, "passkey");
  assert.equal(chooseAccount("web", restored, null), restored);
  assert.equal(chooseAccount("web", null, B), null, "the web has no account of Awai OS");
  assert.equal(await restoreLinkedAccount("web", null), null);
  stores(t, { committed: saved });
  assert.equal((await restoreLinkedAccount("web", did)).method, "passkey");
  stores(t, { local: JSON.stringify(saved), committed: null });
  assert.equal(await restoreLinkedAccount("web", did), null, "signed out");
  const old = await link(now - SESSION_MS - 1000);
  stores(t, { committed: old.saved });
  assert.equal(await restoreLinkedAccount("web", old.did), null, "expired");
});

test("the shell has no other way to the saved link", () => {
  const main = readFileSync(new URL("../src/shell/main.cljs", import.meta.url), "utf8");
  assert.ok(!main.includes("loadSession"));
  assert.match(main, /account \(chooseAccount source app-account host-account\)/);
  assert.match(main, /\(restoreLinkedAccount source value\)/);
  assert.match(main, /local-subject \(when did-ready \(or \(some-> account /, "the conversation belongs to the chosen account");
});
