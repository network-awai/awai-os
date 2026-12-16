// Minimal WebView client for direct authenticated Itonami -> Awai Inference Broker Binder IPC
// (AWAI-4309 §1, AwaiSpec msg_3bac3c26b132).
//
// Security invariants:
// - Exposes ONLY minimal readiness + target model state { ready, model, reason } to UI.
// - Never receives, stores, or forwards consent tokens, vmSessionIds, or Broker internals.
// - Readiness check and per-operation inference execution remain strictly independent:
//   every generate() call triggers Broker's native per-operation consent Activity.
// - Fails closed on malformed responses, disconnects, or pin mismatches.

export const BROKER_RESULT_SCHEMA = "awai.inference.broker.result.v1";

const MAX_PROMPT_BYTES = 8192;
const MAX_OUTPUT_BYTES = 65536;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const encoder = new TextEncoder();

export function invalidateBrokerStatus(reason = "broker-disconnected") {
  const cleanReason = typeof reason === "string" && reason.trim() ? reason.trim() : "broker-disconnected";
  return Object.freeze({
    ready: false,
    model: null,
    reason: cleanReason,
  });
}

export function normalizeBrokerStatus(raw) {
  if (!raw || typeof raw !== "object") {
    return invalidateBrokerStatus("broker-unavailable");
  }
  const ready = raw.ready === true;
  const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : null;
  const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : null;
  if (!ready || !model) {
    return Object.freeze({
      ready: false,
      model: null,
      reason: reason ?? "broker-unavailable",
    });
  }
  return Object.freeze({
    ready: true,
    model,
    reason: null,
  });
}

export function createBrokerInferenceClient({
  invoke = null,
  uuid = () => crypto.randomUUID(),
} = {}) {
  const call = (request) => {
    const fn = typeof invoke === "function" ? invoke : globalThis.__TAURI_INTERNALS__?.invoke;
    if (typeof fn !== "function") {
      return Promise.reject(new Error("broker-unavailable"));
    }
    return fn("awai_inference_broker", { request });
  };

  async function status() {
    try {
      const raw = await call({ action: "status" });
      return normalizeBrokerStatus(raw);
    } catch (e) {
      const msg = typeof e === "string" ? e : (e?.message || "broker-unavailable");
      return invalidateBrokerStatus(msg);
    }
  }

  async function generate({ prompt, messages, maxTokens = 128 } = {}) {
    let normalizedMessages = null;
    if (messages !== undefined && messages !== null) {
      if (!Array.isArray(messages) || messages.length === 0 || messages.length > 16) {
        throw new Error("invalid-request");
      }
      let totalBytes = 0;
      normalizedMessages = [];
      for (const entry of messages) {
        if (
          !entry ||
          typeof entry !== "object" ||
          (entry.role !== "system" && entry.role !== "user" && entry.role !== "assistant") ||
          typeof entry.content !== "string" ||
          !entry.content.trim()
        ) {
          throw new Error("invalid-request");
        }
        totalBytes += encoder.encode(entry.content).length;
        normalizedMessages.push({ role: entry.role, content: entry.content });
      }
      if (totalBytes > MAX_PROMPT_BYTES) {
        const err = new Error("prompt-too-long");
        err.code = "prompt-too-long";
        throw err;
      }
    }
    if (normalizedMessages === null) {
      if (typeof prompt !== "string" || !prompt.trim()) {
        throw new Error("invalid-request");
      }
      if (encoder.encode(prompt).length > MAX_PROMPT_BYTES) {
        const err = new Error("prompt-too-long");
        err.code = "prompt-too-long";
        throw err;
      }
    }
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 256) {
      throw new Error("invalid-request");
    }
    const requestId = uuid();
    if (typeof requestId !== "string" || !UUID_RE.test(requestId)) {
      throw new Error("invalid-request-id");
    }
    // Never forward any consent token or session ID from WebView: native plugin must always
    // invoke Broker's per-operation user consent Activity before executing inference.
    const requestPayload = {
      action: "generate",
      requestId,
      prompt: typeof prompt === "string" && prompt.trim() ? prompt : normalizedMessages[normalizedMessages.length - 1].content,
      maxTokens,
    };
    if (normalizedMessages !== null) {
      requestPayload.messages = normalizedMessages;
    }
    let result;
    try {
      result = await call(requestPayload);
    } catch (e) {
      const code = typeof e === "string" ? e : (e?.message || "broker-unavailable");
      const err = new Error(code);
      err.code = code;
      throw err;
    }
    if (
      !result ||
      typeof result !== "object" ||
      result.schema !== BROKER_RESULT_SCHEMA ||
      result.requestId !== requestId ||
      result.remote !== false ||
      typeof result.model !== "string" ||
      !result.model.trim() ||
      typeof result.text !== "string" ||
      !result.text.trim() ||
      encoder.encode(result.text).length > MAX_OUTPUT_BYTES
    ) {
      throw new Error("invalid-broker-result");
    }
    return Object.freeze({
      schema: BROKER_RESULT_SCHEMA,
      requestId: result.requestId,
      model: result.model.trim(),
      text: result.text,
      outputTokens: Number.isSafeInteger(result.outputTokens) ? result.outputTokens : 0,
      remote: false,
    });
  }

  return Object.freeze({
    status,
    generate,
    invalidateStatus: invalidateBrokerStatus,
  });
}

export const brokerInference = createBrokerInferenceClient();
