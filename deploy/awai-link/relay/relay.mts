// relay.awai.network: carries sealed link answers between a phone and a device.
// It speaks the two routes of ntfy that awai.link.v1 uses, so Otehon and its test relay stay
// interchangeable. Only ciphertext passes through, under a random topic, and it expires with the
// link request. Nothing is logged, and it stores nothing else.
//
// The messages live in the memory of one process on an Awai node. No Durable Object holds them
// (ADR 0031 decision 1, AWAI-4280). A restart loses them, as the 10-minute expiry would.

// AWAI-3884: /v1/<topic> is the current route shape (a literal segment, so the
// client-runtime descriptor for it is not a generic rail). The bare routes stay
// for clients built before the prefix; both name the same topic.
const TOPIC = /^\/(?:v1\/)?([0-9a-f]{32})(\/json)?$/;
export const MAX_BODY = 4096;
const MAX_MESSAGES = 8;
const TTL_MS = 10 * 60 * 1000;
const KEEPALIVE_MS = 30 * 1000;
const MAX_QUEUED = 64;

const CORS = {
  // Any origin may use it: a request carries no credentials, and an answer opens only for the device.
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

const reply = (status, body = null, headers = {}) => new Response(body, { status, headers: { ...CORS, ...headers } });
const line = (event) => new TextEncoder().encode(`${JSON.stringify(event)}\n`);
const size = (message) => new TextEncoder().encode(message).length;

// One process holds every topic. A topic and its messages are dropped 10 minutes after its last
// message. `maxStoredBytes` and `maxStreams` bound the whole process; past either the relay answers
// 503 and stores nothing.
export function createRelay({ maxStoredBytes = 64 * 1024 * 1024, maxStreams = 4096 } = {}) {
  const store = new Map(); // topic -> { messages, expires, timer }
  const listeners = new Map(); // topic -> Set of senders
  let storedBytes = 0;
  let streams = 0;

  const drop = (topic) => {
    const entry = store.get(topic);
    if (!entry) return;
    clearTimeout(entry.timer);
    storedBytes -= entry.messages.reduce((sum, m) => sum + size(m), 0);
    store.delete(topic);
  };

  const messagesOf = (topic) => {
    const entry = store.get(topic);
    if (entry && entry.expires <= Date.now()) drop(topic);
    return store.get(topic)?.messages ?? [];
  };

  const publish = async (topic, request) => {
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY) return reply(413);
    const message = await request.text();
    if (message.length === 0) return reply(400);
    if (size(message) > MAX_BODY) return reply(413);
    const messages = messagesOf(topic);
    if (messages.length >= MAX_MESSAGES) return reply(429);
    if (storedBytes + size(message) > maxStoredBytes) return reply(503);
    const entry = store.get(topic) ?? { messages: [], expires: 0, timer: null };
    clearTimeout(entry.timer);
    entry.messages = [...messages, message];
    entry.expires = Date.now() + TTL_MS;
    entry.timer = setTimeout(() => drop(topic), TTL_MS);
    entry.timer.unref?.();
    store.set(topic, entry);
    storedBytes += size(message);
    for (const send of listeners.get(topic) ?? []) send({ event: "message", message });
    return reply(200, JSON.stringify({ event: "message" }), { "content-type": "application/json" });
  };

  const subscribe = (topic) => {
    if (streams >= maxStreams) return reply(503);
    streams += 1;
    let open = true;
    let controller;
    // A client that goes away cancels the stream, which ends the subscription at once.
    const readable = new ReadableStream({ start: (c) => { controller = c; }, cancel: () => close() });
    // A client that stops reading is dropped once 64 events wait for it.
    const send = (event) => {
      if (!open) return;
      if (controller.desiredSize !== null && controller.desiredSize < -MAX_QUEUED) return close();
      controller.enqueue(line(event));
    };
    const keepalive = setInterval(() => send({ event: "keepalive" }), KEEPALIVE_MS);
    const limit = setTimeout(() => close(), TTL_MS);
    function close() {
      if (!open) return;
      open = false;
      streams -= 1;
      clearInterval(keepalive);
      clearTimeout(limit);
      const set = listeners.get(topic);
      set?.delete(send);
      if (set?.size === 0) listeners.delete(topic);
      try { controller.close(); } catch { /* already cancelled */ }
    }
    if (!listeners.has(topic)) listeners.set(topic, new Set());
    listeners.get(topic).add(send);
    send({ event: "open" });
    for (const message of messagesOf(topic)) send({ event: "message", message });
    return reply(200, readable, { "content-type": "application/x-ndjson; charset=utf-8" });
  };

  return {
    async fetch(request) {
      if (request.method === "OPTIONS") return reply(204);
      const match = TOPIC.exec(new URL(request.url).pathname);
      if (!match) return reply(404);
      const stream = Boolean(match[2]);
      if (stream ? request.method !== "GET" : request.method !== "POST") return reply(405);
      return stream ? subscribe(match[1]) : publish(match[1], request);
    },
    // For the tests: what the process holds.
    store,
    stats: () => ({ topics: store.size, storedBytes, streams }),
  };
}
