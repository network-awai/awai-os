import assert from "node:assert/strict";
import { test } from "node:test";
import { BRIDGE_SCHEMA, createBridgeAdapter } from "../bridge.js";

// AWAI-4599 Phase 2: native bridge adapter routing and fail-closed rules.

function nativeFixture(overrides = {}) {
  const calls = [];
  let envelope = { schema: "awai.shell.host.v1", revision: 0, data: null };
  const invoke = async (command, args) => {
    calls.push([command, args]);
    if (command === "bridge_status") {
      return overrides.status ?? { schema: BRIDGE_SCHEMA, hostSchema: "awai.shell.host.v1", egress: "off" };
    }
    if (command === "bridge_read") return envelope;
    if (command === "bridge_write") {
      if (args.expectedRevision !== envelope.revision) throw new Error("state-conflict");
      envelope = { schema: "awai.shell.host.v1", revision: args.expectedRevision + 1, data: args.data };
      return envelope;
    }
    throw new Error("unknown-command");
  };
  return { calls, invoke, getEnvelope: () => envelope };
}

function localFixture() {
  let envelope = { schema: "awai.shell.host.v1", revision: 0, data: null };
  return {
    async read() { return envelope; },
    async write({ expectedRevision, data }) {
      if (expectedRevision !== envelope.revision) {
        const error = new Error("state-conflict");
        error.code = "state-conflict";
        throw error;
      }
      envelope = { schema: "awai.shell.host.v1", revision: expectedRevision + 1, data };
      return envelope;
    },
  };
}

test("native host advertising awai.bridge.v1 routes read and CAS write", async () => {
  const native = nativeFixture();
  const adapter = createBridgeAdapter({ appId: "network.awai.memo", native });
  assert.equal(adapter.info().route, "native-unprobed");
  assert.equal(await adapter.initialize(), "native");
  assert.equal(adapter.info().route, "native");
  assert.deepEqual(await adapter.read(), { schema: "awai.shell.host.v1", revision: 0, data: null });
  const written = await adapter.write({ expectedRevision: 0, data: [1] });
  assert.equal(written.revision, 1);
  assert.deepEqual(written.data, [1]);
  await assert.rejects(adapter.write({ expectedRevision: 0, data: [2] }), { code: "state-conflict" });
  assert.deepEqual(native.calls.map(([c]) => c), ["bridge_status", "bridge_read", "bridge_write", "bridge_write"]);
});

test("detected native host without awai.bridge.v1 fails closed, never downgrades", async () => {
  const native = nativeFixture({ status: { schema: "awai.shell.host.v1", egress: "off" } });
  const adapter = createBridgeAdapter({ appId: "network.awai.memo", native, local: localFixture() });
  await assert.rejects(adapter.initialize(), { code: "bridge-version-mismatch" });
  await assert.rejects(adapter.read(), { code: "bridge-version-mismatch" });
});

test("egress-on native advertisement fails closed", async () => {
  const native = nativeFixture({ status: { schema: BRIDGE_SCHEMA, hostSchema: "awai.shell.host.v1", egress: "on" } });
  const adapter = createBridgeAdapter({ appId: "network.awai.memo", native });
  await assert.rejects(adapter.initialize(), { code: "bridge-version-mismatch" });
});

test("web without native stays pilot-local through the supplied local host", async () => {
  const local = localFixture();
  const adapter = createBridgeAdapter({ appId: "network.awai.memo", local });
  assert.equal(adapter.info().route, "pilot-local");
  assert.equal(await adapter.initialize(), "pilot-local");
  const written = await adapter.write({ expectedRevision: 0, data: "web-only" });
  assert.equal(written.revision, 1);
  assert.equal(written.data, "web-only");
});

test("web without native and without local fallback fails closed", async () => {
  const adapter = createBridgeAdapter({ appId: "network.awai.memo" });
  await assert.rejects(adapter.read(), { code: "bridge-unavailable" });
});

test("oversized and invalid-revision writes are refused before any invoke", async () => {
  const native = nativeFixture();
  const adapter = createBridgeAdapter({ appId: "network.awai.memo", native });
  await adapter.initialize();
  const before = native.calls.length;
  await assert.rejects(adapter.write({ expectedRevision: 0, data: "x".repeat(131073) }), { code: "data-too-large" });
  await assert.rejects(adapter.write({ expectedRevision: -1, data: [] }), { code: "invalid-revision" });
  assert.equal(native.calls.length, before);
});

test("invalid app ids are refused", () => {
  assert.throws(() => createBridgeAdapter({ appId: "../other" }), { code: "invalid-app-id" });
});
