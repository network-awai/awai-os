// mailbox.awai.network: carries sealed compute orders to an Android provider, and sealed results back
// to the buyer (ADR 0051 D2, AWAI-3766). The phone and the buyer only ever connect out to it.
//
// It speaks the two ntfy routes the link relay uses: POST /<topic> and GET /<topic>/json. A topic is
// 128 random bits as 32 lowercase hex digits. A body must be base64url text, the form the host gives
// an HPKE ciphertext; anything else, a JSON prompt for one, is refused before it is stored. A message
// lasts until the sender's `x-expires` (unix seconds), and never longer than one hour.
//
// It keeps the ciphertext and its expiry in the memory of one process on an Awai node, and nothing
// else: no log, no account, no address, no header. No Durable Object holds it (ADR 0031 decision 1,
// AWAI-4280). A restart loses the live messages, as an expiry would. It sends no CORS headers,
// because no browser page is a client of it.

const TOPIC = /^\/([0-9a-f]{32})(\/json)?$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
export const MAX_BODY = 64 * 1024;
// An HPKE X25519 encapsulated key (32 bytes) and a ChaCha20-Poly1305 tag (16 bytes), as base64url.
const MIN_BODY = 64;
const MAX_MESSAGES = 16;
const MAX_TTL_MS = 60 * 60 * 1000;
const STREAM_MS = 15 * 60 * 1000;
const KEEPALIVE_MS = 30 * 1000;
const MAX_QUEUED = 64;

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

const reply = (status, body = null, headers = {}) => new Response(body, { status, headers: { ...HEADERS, ...headers } });
const line = (event) => new TextEncoder().encode(`${JSON.stringify(event)}\n`);
const live = (messages, now) => messages.filter((m) => m.expires > now);
const bytes = (messages) => messages.reduce((sum, m) => sum + m.message.length, 0);

// The expiry of a new message in milliseconds, or null when the sender's header is not a whole
// number of seconds in the future.
export function expiryOf(header, now) {
  const latest = now + MAX_TTL_MS;
  if (header === null) return latest;
  if (!/^[0-9]{1,12}$/.test(header)) return null;
  const asked = Number(header) * 1000;
  if (asked <= now) return null;
  return Math.min(asked, latest);
}

// One process holds every topic. `maxStoredBytes` and `maxStreams` bound the whole process, so many
// topics cannot exhaust the node; past either bound the mailbox answers 503 and stores nothing.
export function createMailbox({ maxStoredBytes = 256 * 1024 * 1024, maxStreams = 4096 } = {}) {
  const store = new Map(); // topic -> [{ message, expires }]
  const listeners = new Map(); // topic -> Set of senders
  const sweeps = new Map(); // topic -> { at, timer }
  let storedBytes = 0;
  let streams = 0;

  const put = (topic, messages) => {
    storedBytes += bytes(messages) - bytes(store.get(topic) ?? []);
    if (messages.length === 0) store.delete(topic);
    else store.set(topic, messages);
  };

  // The sweep runs at the earliest expiry and keeps only the messages still alive.
  const rearm = (topic) => {
    clearTimeout(sweeps.get(topic)?.timer);
    sweeps.delete(topic);
    const messages = store.get(topic);
    if (!messages) return;
    const at = Math.min(...messages.map((m) => m.expires));
    const timer = setTimeout(() => sweep(topic), Math.max(at - Date.now(), 0));
    timer.unref?.();
    sweeps.set(topic, { at, timer });
  };

  const sweep = (topic) => {
    put(topic, live(store.get(topic) ?? [], Date.now()));
    rearm(topic);
  };

  const publish = async (topic, request) => {
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY) return reply(413);
    const now = Date.now();
    const expires = expiryOf(request.headers.get("x-expires"), now);
    if (expires === null) return reply(400);
    const message = await request.text();
    if (message.length > MAX_BODY) return reply(413);
    if (message.length < MIN_BODY || !BASE64URL.test(message)) return reply(400);
    const messages = live(store.get(topic) ?? [], now);
    if (messages.length >= MAX_MESSAGES) return reply(429);
    const after = storedBytes - bytes(store.get(topic) ?? []) + bytes(messages) + message.length;
    if (after > maxStoredBytes) return reply(503);
    put(topic, [...messages, { message, expires }]);
    rearm(topic);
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
    const limit = setTimeout(() => close(), STREAM_MS);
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
    for (const { message } of live(store.get(topic) ?? [], Date.now())) send({ event: "message", message });
    return reply(200, readable, { "content-type": "application/x-ndjson; charset=utf-8" });
  };

  return {
    async fetch(request) {
      const match = TOPIC.exec(new URL(request.url).pathname);
      if (!match) return reply(404);
      const stream = Boolean(match[2]);
      if (stream ? request.method !== "GET" : request.method !== "POST") return reply(405);
      return stream ? subscribe(match[1]) : publish(match[1], request);
    },
    // For the tests: what the process holds, and when a topic is next swept.
    store,
    sweep,
    sweepAt: (topic) => sweeps.get(topic)?.at ?? null,
    stats: () => ({ topics: store.size, storedBytes, streams }),
  };
}
