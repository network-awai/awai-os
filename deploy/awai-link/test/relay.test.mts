// Runs the link relay in Node, as it runs on an Awai node, with mocked timers. usage: node --test test/relay.test.mts
// RELAY_MODULE names another module file, for negative controls.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const modulePath = resolve(process.env.RELAY_MODULE ?? new URL("../relay/relay.mts", import.meta.url).pathname);
const { createRelay } = await import(pathToFileURL(modulePath).href);

mock.timers.enable({ apis: ["setInterval", "setTimeout"] });

let now = 1_800_000_000_000;
Date.now = () => now;

function relay(options) {
  const box = createRelay(options);
  const call = (method, path, body, headers = {}) =>
    box.fetch(new Request(`https://relay.awai.network${path}`, { method, body, headers }));
  return { call, box };
}

const topic = () => randomBytes(16).toString("hex");
const sealed = () => randomBytes(96).toString("base64url");

async function events(response, count) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const seen = [];
  let buffer = "";
  while (seen.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    seen.push(...lines.map((text) => JSON.parse(text)));
  }
  await reader.cancel();
  return seen;
}

test("a stored message reaches a later subscriber, on the /v1/ and the bare route alike", async () => {
  const { call } = relay();
  const t = topic();
  const body = sealed();
  assert.equal((await call("POST", `/v1/${t}`, body)).status, 200);
  for (const path of [`/v1/${t}/json`, `/${t}/json`]) {
    const response = await call("GET", path);
    assert.equal(response.headers.get("content-type"), "application/x-ndjson; charset=utf-8");
    assert.deepEqual(await events(response, 2), [{ event: "open" }, { event: "message", message: body }], path);
  }
});

test("a message published after subscribing reaches the open stream", async () => {
  const { call } = relay();
  const t = topic();
  const response = await call("GET", `/${t}/json`);
  const body = sealed();
  await call("POST", `/${t}`, body);
  assert.deepEqual(await events(response, 2), [{ event: "open" }, { event: "message", message: body }]);
});

test("topics are apart", async () => {
  const { call } = relay();
  const [a, b] = [topic(), topic()];
  await call("POST", `/${a}`, sealed());
  assert.deepEqual(await events(await call("GET", `/${b}/json`), 1), [{ event: "open" }]);
});

test("only a 32-hex topic and the two routes exist; OPTIONS answers the CORS preflight", async () => {
  const { call } = relay();
  const t = topic();
  for (const path of ["/", `/${t.slice(1)}`, `/${t}0`, `/${t.toUpperCase()}`, `/${t}/json/x`, `/v2/${t}`, `/x/${t}`]) {
    assert.equal((await call("POST", path, sealed())).status, 404, path);
  }
  assert.equal((await call("GET", `/${t}`)).status, 405);
  assert.equal((await call("POST", `/${t}/json`, sealed())).status, 405);
  assert.equal((await call("PUT", `/${t}`, sealed())).status, 405);
  const preflight = await call("OPTIONS", `/${t}`);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
});

test("answers carry the CORS headers and no-store", async () => {
  const { call } = relay();
  const response = await call("POST", `/${topic()}`, sealed());
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("an empty body is refused, and a body over 4 KiB is refused in UTF-8 bytes, declared or not", async () => {
  const { call, box } = relay();
  const t = topic();
  assert.equal((await call("POST", `/${t}`, "")).status, 400);
  assert.equal((await call("POST", `/${t}`, "あ".repeat(1366))).status, 413, "4098 bytes in 1366 characters");
  assert.equal((await call("POST", `/${t}`, sealed(), { "content-length": "4097" })).status, 413);
  assert.equal(box.store.size, 0);
  assert.equal((await call("POST", `/${t}`, "A".repeat(4096))).status, 200);
});

test("a topic holds at most 8 messages", async () => {
  const { call } = relay();
  const t = topic();
  for (let i = 0; i < 8; i += 1) assert.equal((await call("POST", `/${t}`, sealed())).status, 200);
  assert.equal((await call("POST", `/${t}`, sealed())).status, 429);
});

test("the store holds the message text and nothing from the request", async () => {
  const { call, box } = relay();
  const t = topic();
  const body = sealed();
  await call("POST", `/${t}`, body, { "x-forwarded-for": "203.0.113.7", "user-agent": "phone" });
  assert.deepEqual(box.store.get(t).messages, [body]);
  const held = JSON.stringify([...box.store].map(([k, v]) => [k, v.messages, v.expires]));
  assert.ok(!held.includes("203.0.113.7") && !held.includes("phone"));
});

test("a topic expires 10 minutes after its last message, and is then empty and free", async () => {
  const { call, box } = relay();
  const t = topic();
  const start = now;
  try {
    await call("POST", `/${t}`, sealed());
    now = start + 5 * 60_000;
    const late = sealed();
    await call("POST", `/${t}`, late);
    now = start + 14 * 60_000;
    assert.equal((await events(await call("GET", `/${t}/json`), 3)).length, 3, "still alive 9 minutes after the last");
    now = start + 15 * 60_000;
    assert.deepEqual(await events(await call("GET", `/${t}/json`), 1), [{ event: "open" }]);
    assert.equal(box.store.size, 0);
    for (let i = 0; i < 8; i += 1) assert.equal((await call("POST", `/${t}`, sealed())).status, 200);
  } finally {
    now = start;
  }
});

test("the whole process is bounded: past its stored bytes or open streams it answers 503", async () => {
  const { call, box } = relay({ maxStoredBytes: 4096, maxStreams: 1 });
  const [a, b] = [topic(), topic()];
  assert.equal((await call("POST", `/${a}`, "A".repeat(3000))).status, 200);
  assert.equal((await call("POST", `/${b}`, "A".repeat(3000))).status, 503);
  assert.equal(box.store.has(b), false);
  const first = await call("GET", `/${a}/json`);
  assert.equal(first.status, 200);
  assert.equal((await call("GET", `/${b}/json`)).status, 503);
  await first.body.cancel();
});

test("no Durable Object or other platform state is used", () => {
  const source = readFileSync(modulePath, "utf8");
  for (const word of ["DurableObject", "idFromName", "env.TOPIC", "state.storage", "setAlarm"]) assert.ok(!source.includes(word), word);
});

test("the expiry timer itself drops the topic 10 minutes after the last message, not the first", async () => {
  const { call, box } = relay();
  const t = topic();
  const start = now;
  const advance = (ms) => { now += ms; mock.timers.tick(ms); };
  try {
    await call("POST", `/${t}`, sealed());
    advance(5 * 60_000);
    await call("POST", `/${t}`, sealed());
    advance(6 * 60_000);
    assert.equal(box.store.get(t)?.messages.length, 2, "11 minutes after the first, 6 after the last");
    advance(4 * 60_000);
    assert.equal(box.store.size, 0, "the timer dropped it without a request");
    assert.equal(box.stats().storedBytes, 0);
  } finally {
    now = start;
  }
});
