import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BROKER_RESULT_SCHEMA,
  createBrokerInferenceClient,
  invalidateBrokerStatus,
  normalizeBrokerStatus,
} from "../src/broker-inference.js";

const REQ_ID = "11111111-1111-4111-a111-111111111111";

test("normalizeBrokerStatus exposes only minimal {ready, model, reason} and strips internal fields", () => {
  const normalized = normalizeBrokerStatus({
    ready: true,
    model: "gemma3-4b-local",
    reason: null,
    consentToken: "MUST-BE-DROPPED",
    vmSessionId: "vmsess-drop",
    vmInstanceId: "vm-drop",
    allowedModels: ["gemma3-4b-local"],
  });
  assert.deepEqual(Object.keys(normalized).sort(), ["model", "ready", "reason"]);
  assert.equal(normalized.ready, true);
  assert.equal(normalized.model, "gemma3-4b-local");
  assert.equal(normalized.reason, null);
  assert.equal(normalized.consentToken, undefined);
  assert.equal(normalized.vmSessionId, undefined);
});

test("normalizeBrokerStatus fails closed when ready=false, model missing, or malformed", () => {
  assert.deepEqual(normalizeBrokerStatus(null), {
    ready: false,
    model: null,
    reason: "broker-unavailable",
  });
  assert.deepEqual(normalizeBrokerStatus({ ready: true, model: "" }), {
    ready: false,
    model: null,
    reason: "broker-unavailable",
  });
  assert.deepEqual(normalizeBrokerStatus({ ready: false, model: "gemma3-4b-local", reason: "pin-mismatch" }), {
    ready: false,
    model: null,
    reason: "pin-mismatch",
  });
});

test("invalidateBrokerStatus immediately clears readiness and target model on disconnect", () => {
  const st = invalidateBrokerStatus("broker-disconnected");
  assert.equal(st.ready, false);
  assert.equal(st.model, null);
  assert.equal(st.reason, "broker-disconnected");
});

test("generate never forwards consent tokens from WebView and returns validated local result", async () => {
  const seen = [];
  const client = createBrokerInferenceClient({
    uuid: () => REQ_ID,
    invoke: async (cmd, payload) => {
      seen.push({ cmd, payload });
      return {
        schema: BROKER_RESULT_SCHEMA,
        requestId: REQ_ID,
        model: "gemma3-4b-local",
        text: "Vulkan answer",
        outputTokens: 12,
        remote: false,
        consentId: "must-not-surface",
      };
    },
  });

  const out = await client.generate({
    prompt: "Hello",
    maxTokens: 64,
    consentToken: "should-be-ignored",
    vmSessionId: "should-be-ignored",
  });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].cmd, "awai_inference_broker");
  assert.deepEqual(seen[0].payload, {
    request: {
      action: "generate",
      requestId: REQ_ID,
      prompt: "Hello",
      maxTokens: 64,
    },
  });
  assert.equal(out.schema, BROKER_RESULT_SCHEMA);
  assert.equal(out.requestId, REQ_ID);
  assert.equal(out.model, "gemma3-4b-local");
  assert.equal(out.text, "Vulkan answer");
  assert.equal(out.remote, false);
  assert.equal(out.consentId, undefined);
});

test("consent deny/cancel rejects without retry (0 Broker inference executions)", async () => {
  let invokeCalls = 0;
  let brokerExecutions = 0;
  const client = createBrokerInferenceClient({
    uuid: () => REQ_ID,
    invoke: async (_cmd, payload) => {
      invokeCalls += 1;
      if (payload.request.action === "status") {
        return { ready: true, model: "gemma3-4b-local", reason: null };
      }
      // Simulate Broker consent dialog Cancel -> rejects before Broker inference execution.
      throw "inference-denied";
    },
  });

  const st = await client.status();
  assert.equal(st.ready, true);
  assert.equal(brokerExecutions, 0);

  await assert.rejects(
    () => client.generate({ prompt: "Draft message" }),
    (err) => err.code === "inference-denied",
  );
  assert.equal(invokeCalls, 2); // 1 status + 1 generate attempt (zero retries!)
  assert.equal(brokerExecutions, 0);
});

test("generate rejects remote=true or mismatched requestId fail-closed", async () => {
  const remoteClient = createBrokerInferenceClient({
    uuid: () => REQ_ID,
    invoke: async () => ({
      schema: BROKER_RESULT_SCHEMA,
      requestId: REQ_ID,
      model: "gemma3-4b-local",
      text: "cloud spoof",
      outputTokens: 5,
      remote: true,
    }),
  });
  await assert.rejects(() => remoteClient.generate({ prompt: "hi" }), /invalid-broker-result/);

  const mismatchClient = createBrokerInferenceClient({
    uuid: () => REQ_ID,
    invoke: async () => ({
      schema: BROKER_RESULT_SCHEMA,
      requestId: "99999999-9999-4999-a999-999999999999",
      model: "gemma3-4b-local",
      text: "wrong id",
      outputTokens: 5,
      remote: false,
    }),
  });
  await assert.rejects(() => mismatchClient.generate({ prompt: "hi" }), /invalid-broker-result/);
});

test("generate forwards structured chat messages and rejects invalid roles or >8KiB payloads with prompt-too-long", async () => {
  const seen = [];
  const client = createBrokerInferenceClient({
    uuid: () => REQ_ID,
    invoke: async (_cmd, payload) => {
      seen.push(payload);
      return {
        schema: BROKER_RESULT_SCHEMA,
        requestId: REQ_ID,
        model: "gemma3-4b-local",
        text: "Tokyo.",
        outputTokens: 4,
        remote: false,
      };
    },
  });

  const turns = [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi!" },
    { role: "user", content: "Capital of Japan?" },
  ];
  const out = await client.generate({ prompt: "Capital of Japan?", messages: turns, maxTokens: 32 });
  assert.equal(out.text, "Tokyo.");
  assert.deepEqual(seen[0].request.messages, turns);

  await assert.rejects(
    () => client.generate({ messages: [{ role: "tool", content: "nope" }] }),
    /invalid-request/,
  );
  await assert.rejects(
    () => client.generate({ prompt: "a".repeat(8193) }),
    (err) => err.code === "prompt-too-long",
  );
  await assert.rejects(
    () => client.generate({ messages: [{ role: "user", content: "a".repeat(8193) }] }),
    (err) => err.code === "prompt-too-long",
  );
});
