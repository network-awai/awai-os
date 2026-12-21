import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { clientRuntimeProblems } from "../vendor/kotoba-client-runtime.js";
import { chatOperation } from "../src/bot-chat-contract.js";
import { createEgovHostBroker } from "../src/egov-host.js";
import { createSaifuHostBroker } from "../src/saifu-host.js";
import {
  CANONICAL_OPERATION_RE,
  DEFAULT_RELAY_ORIGIN,
  LEGACY_OPERATION_ALIASES,
  LEGACY_OPERATION_SUNSET,
  createBroker,
  normalizeOperationSelector,
  osOperations,
  phoneOperations,
  runtimeDescriptor,
} from "../src/runtime.js";

const shellRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(shellRoot, "../..");
const descriptorPath = path.join(repoRoot, "apps/itonami/app-descriptor.json");

function withFakeConsentDocument(fn) {
  const prevDoc = globalThis.document;
  const dialogs = [];
  function makeEl(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      style: {},
      children: [],
      isConnected: true,
      open: false,
      disabled: false,
      hidden: false,
      tabIndex: 0,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      remove() { this.isConnected = false; },
      focus() { doc.activeElement = this; },
      showModal() { this.open = true; if (typeof this.onShow === "function") this.onShow(); },
      close() { this.open = false; },
      addEventListener(type, cb) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(cb);
      },
      removeEventListener(type, cb) {
        listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== cb));
      },
      dispatch(type, event = {}) {
        for (const cb of [...(listeners.get(type) ?? [])]) cb({ currentTarget: this, preventDefault() {}, ...event });
      },
      findByClass(cls) {
        if (this.className === cls) return this;
        for (const c of this.children) {
          const hit = c.findByClass?.(cls);
          if (hit) return hit;
        }
        return null;
      },
      findButtons() {
        const out = [];
        if (this.tagName === "BUTTON") out.push(this);
        for (const c of this.children) if (c.findButtons) out.push(...c.findButtons());
        return out;
      },
    };
    if (tag === "dialog") dialogs.push(el);
    return el;
  }
  const doc = {
    body: makeEl("body"),
    activeElement: null,
    defaultView: {
      performance,
      MouseEvent: class MouseEvent {},
      requestAnimationFrame(cb) { queueMicrotask(cb); return 1; },
      cancelAnimationFrame() {},
    },
    createElement: makeEl,
  };
  globalThis.document = doc;
  return Promise.resolve()
    .then(() => fn({ doc, dialogs }))
    .finally(() => { globalThis.document = prevDoc; });
}

test("apps/itonami/app-descriptor.json exists, conforms to closed-world schema, and matches otehon/shell runtime 1:1", async () => {
  const raw = await readFile(descriptorPath, "utf8");
  const descriptor = JSON.parse(raw);
  const expected = runtimeDescriptor("index.html", osOperations(DEFAULT_RELAY_ORIGIN));
  assert.deepEqual(descriptor, expected, "app-descriptor.json drifted from runtimeDescriptor(osOperations)");

  const capabilities = [...new Set(descriptor.operations.map((op) => op.capability))];
  assert.deepEqual(clientRuntimeProblems(descriptor, capabilities, ["https://tauri.localhost"]), []);
  assert.deepEqual(clientRuntimeProblems(descriptor, capabilities, []), []);

  assert.equal(descriptor.schema, "kotoba.app.client-runtime.v1");
  assert.equal(descriptor.target, "browser");
  assert.equal(descriptor.profile, "trusted-page-v1");
  assert.equal(descriptor.entry, "index.html");
  assert.deepEqual(descriptor.workers, []);
  assert.equal(descriptor.operations.length, 18);
  for (const op of descriptor.operations) {
    assert.equal(op.consent, "each-operation");
  }
});

test("all declared Itonami operations use canonical noun.verb with zero legacy hyphenated names", async () => {
  const descriptor = JSON.parse(await readFile(descriptorPath, "utf8"));
  const allDeclared = [
    ...osOperations(DEFAULT_RELAY_ORIGIN, "https://support.invalid", "https://compute.invalid"),
    ...phoneOperations(DEFAULT_RELAY_ORIGIN),
  ];
  const legacyOpNames = new Set(Object.keys(LEGACY_OPERATION_ALIASES).map((key) => key.split("/")[2]));

  for (const op of [...descriptor.operations, ...allDeclared]) {
    assert.match(op.operation, CANONICAL_OPERATION_RE, `non-canonical operation: ${op.operation}`);
    assert.ok(!op.operation.includes("-"), `hyphenated operation forbidden: ${op.operation}`);
    assert.ok(!legacyOpNames.has(op.operation), `legacy operation forbidden in declaration: ${op.operation}`);
  }

  // Every legacy alias entry must point to a real canonical operation in the runtime declarations.
  const declaredKeys = new Set(allDeclared.map((op) => `${op.capability}/${op.service}/${op.operation}`));
  for (const [legacyKey, canonicalOp] of Object.entries(LEGACY_OPERATION_ALIASES)) {
    const [capability, service, legacyOp] = legacyKey.split("/");
    assert.ok(legacyOp.includes("-"), `expected hyphenated legacy key: ${legacyKey}`);
    assert.match(canonicalOp, CANONICAL_OPERATION_RE, `alias target must be canonical noun.verb: ${canonicalOp}`);
    assert.ok(declaredKeys.has(`${capability}/${service}/${canonicalOp}`),
      `stale legacy alias target not declared in runtime: ${legacyKey} -> ${canonicalOp}`);
  }
});

test("unknown operation names fail closed at broker and host boundaries", async () => {
  await withFakeConsentDocument(async ({ dialogs }) => {
    const broker = createBroker("index.html", osOperations(DEFAULT_RELAY_ORIGIN));
    for (const selector of [
      { capability: "itonami-bot-chat", service: "itonami-muse-conversation", operation: "unknown.op" },
      { capability: "itonami-bot-chat", service: "itonami-muse-conversation", operation: "message.delete" },
      { capability: "itonami-bot-chat", service: "itonami-muse-conversation", operation: "" },
      { capability: "awai-wallet", service: "itonami-muse-conversation", operation: "send-message" },
      { capability: "itonami-bot-chat", service: "other-service", operation: "message.send" },
      null,
    ]) {
      await assert.rejects(
        broker.invoke(selector, { input: "https://21mbp.tail110d8b.ts.net:8443/v1/bot-chat/turn", init: { method: "POST" } }),
        /not eligible and supported/,
      );
    }
    assert.equal(dialogs[0].open, false, "unknown operations must never open consent dialog");
  });

  let egovCalls = 0;
  const egovHost = createEgovHostBroker({ invoke: async () => { egovCalls++; } });
  await assert.rejects(
    egovHost.invoke({ capability: "awai-egov", service: "e-gov-law-api", operation: "statute.delete" },
      { lawId: "342AC0000000081", article: "MainProvision-Article_22" }),
    /egov-operation-not-supported/,
  );
  assert.equal(egovCalls, 0);

  let saifuCalls = 0;
  const saifuHost = createSaifuHostBroker({ invoke: async () => { saifuCalls++; } });
  await assert.rejects(
    saifuHost.invoke({ capability: "awai-wallet", service: "optimism-public-rpc", operation: "balance.write" },
      { address: "0x00000000000000000000000000000000000000AB" }),
    /saifu-operation-not-supported/,
  );
  assert.equal(saifuCalls, 0);
});

test("time-bounded legacy alias bridge routes strictly through identical authorization and consent path and expires at sunset", async () => {
  const sunsetMs = Date.parse(LEGACY_OPERATION_SUNSET);
  assert.ok(Number.isFinite(sunsetMs), "LEGACY_OPERATION_SUNSET must be a valid ISO timestamp");
  assert.ok(sunsetMs > Date.now(), "LEGACY_OPERATION_SUNSET should be in the future during cutover");

  // Before sunset: translates only exact (capability, service, legacyOp) triples; preserves extra keys.
  const legacyReq = { capability: "itonami-bot-chat", service: "itonami-muse-conversation", operation: "send-message" };
  const canonicalReq = { capability: "itonami-bot-chat", service: "itonami-muse-conversation", operation: "message.send" };
  assert.deepEqual(normalizeOperationSelector(legacyReq, sunsetMs - 1), canonicalReq);
  assert.deepEqual(
    normalizeOperationSelector({ ...legacyReq, extra: true }, sunsetMs - 1),
    { ...canonicalReq, extra: true },
  );

  // After sunset: legacy alias stops translating and stays rejected by canonical broker.
  assert.deepEqual(normalizeOperationSelector(legacyReq, sunsetMs + 1), legacyReq);

  await withFakeConsentDocument(async ({ dialogs }) => {
    const narrowedBroker = createBroker("index.html", [chatOperation]);
    assert.deepEqual(narrowedBroker.operations.map((o) => o.operation), ["message.send"]);
    // 1) Legacy alias from a different (ungranted) capability is STILL refused fail-closed.
    await assert.rejects(
      narrowedBroker.invoke(
        { capability: "awai-wallet", service: "optimism-public-rpc", operation: "read-eth-balance" },
        { input: "https://mainnet.optimism.io/", init: { method: "POST" } },
      ),
      /not eligible and supported/,
    );

    // 2) Both canonical and legacy invocations pass through the identical endpoint validator.
    const badEndpointPayload = { input: "https://21mbp.tail110d8b.ts.net:8443/v1/bot-chat/wrong", init: { method: "POST" } };
    await assert.rejects(
      narrowedBroker.invoke(canonicalReq, badEndpointPayload),
      /request does not match declared service method\/path\/query/,
    );
    await assert.rejects(
      narrowedBroker.invoke(legacyReq, badEndpointPayload),
      /request does not match declared service method\/path\/query/,
    );

    // 3) Valid payload opens the IDENTICAL canonical consent dialog showing canonical `message.send`,
    //    and denying rejects without calling fetch.
    const dialog = dialogs[0];
    const scopeEl = dialog.findByClass("kotoba-client-consent-scope");
    const denyBtn = dialog.findButtons().find((b) => b.className === "kotoba-client-consent-choice");
    const renderedScopes = [];
    dialog.onShow = () => {
      renderedScopes.push(scopeEl.textContent);
      denyBtn.dispatch("click");
    };

    const prevFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => { fetchCalls++; throw new Error("unexpected-fetch"); };
    try {
      const validPayload = {
        input: "https://21mbp.tail110d8b.ts.net:8443/v1/bot-chat/turn",
        init: { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
      };
      await assert.rejects(narrowedBroker.invoke(canonicalReq, validPayload), /not approved/);
      await assert.rejects(narrowedBroker.invoke(legacyReq, validPayload), /not approved/);
      assert.equal(renderedScopes.length, 2, "both canonical and legacy invocations must prompt consent");
      assert.equal(renderedScopes[1], renderedScopes[0], "legacy bridge must render the exact same canonical consent dialog");
      assert.ok(renderedScopes[1].includes("message.send"), "consent dialog must name canonical message.send");
      assert.ok(!renderedScopes[1].includes("send-message"), "consent dialog must not expose legacy send-message");
      assert.equal(fetchCalls, 0, "neither canonical nor legacy invoke may send after denial");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

test("apps/itonami/scripts/build.mjs verifies and stages app-descriptor.json fail-closed", async () => {
  const buildScript = await readFile(path.join(repoRoot, "apps/itonami/scripts/build.mjs"), "utf8");
  assert.ok(buildScript.includes("app-descriptor.json"));
  assert.ok(buildScript.includes("clientRuntimeProblems"));
  assert.ok(buildScript.includes("CANONICAL_OPERATION_RE"));
  assert.ok(buildScript.includes("runtimeDescriptor"));
  assert.ok(buildScript.includes("descriptorSha256"));
});
