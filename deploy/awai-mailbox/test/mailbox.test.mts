// Runs the mailbox in Node, as it runs on an Awai node, with mocked timers. usage: node --test test/mailbox.test.mts
// MAILBOX_MODULE names another module file, for the negative controls in the README.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const modulePath = resolve(process.env.MAILBOX_MODULE ?? new URL("../mailbox.mts", import.meta.url).pathname);
const { createMailbox } = await import(pathToFileURL(modulePath).href);

// The intervals and timeouts of open streams would keep Node running; nothing here needs them to fire.
mock.timers.enable({ apis: ["setInterval", "setTimeout"] });

let now = 1_800_000_000_000;
Date.now = () => now;

function mailbox(options) {
  const box = createMailbox(options);
  const call = (method, path, body, headers = {}) =>
    box.fetch(new Request(`https://mailbox.awai.network${path}`, { method, body, headers }));
  return { call, box };
}

const topic = () => randomBytes(16).toString("hex");
const sealed = (size = 96) => randomBytes(size).toString("base64url");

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

test("a stored message reaches a later subscriber", async () => {
  const { call } = mailbox();
  const t = topic();
  const body = sealed();
  assert.equal((await call("POST", `/${t}`, body)).status, 200);
  const response = await call("GET", `/${t}/json`);
  assert.equal(response.headers.get("content-type"), "application/x-ndjson; charset=utf-8");
  assert.deepEqual(await events(response, 2), [{ event: "open" }, { event: "message", message: body }]);
});

test("a message published after subscribing reaches the open stream", async () => {
  const { call } = mailbox();
  const t = topic();
  const response = await call("GET", `/${t}/json`);
  const body = sealed();
  await call("POST", `/${t}`, body);
  assert.deepEqual(await events(response, 2), [{ event: "open" }, { event: "message", message: body }]);
});

test("topics are apart", async () => {
  const { call } = mailbox();
  const [a, b] = [topic(), topic()];
  await call("POST", `/${a}`, sealed());
  const got = await events(await call("GET", `/${b}/json`), 1);
  assert.deepEqual(got, [{ event: "open" }]);
});

test("only a 32-hex topic and the two routes exist", async () => {
  const { call } = mailbox();
  const t = topic();
  for (const path of ["/", `/${t.slice(1)}`, `/${t}0`, `/${t.toUpperCase()}`, `/${t}/json/x`, `/${t}/raw`, `/x/${t}`]) {
    assert.equal((await call("POST", path, sealed())).status, 404, path);
  }
  assert.equal((await call("GET", `/${t}`)).status, 405);
  assert.equal((await call("POST", `/${t}/json`, sealed())).status, 405);
  assert.equal((await call("PUT", `/${t}`, sealed())).status, 405);
  assert.equal((await call("OPTIONS", `/${t}`)).status, 405);
});

test("no CORS header is sent", async () => {
  const { call } = mailbox();
  const response = await call("POST", `/${topic()}`, sealed());
  for (const name of response.headers.keys()) assert.ok(!name.startsWith("access-control-"), name);
});

test("only base64url ciphertext is stored: a plaintext prompt is refused", async () => {
  const { call, box } = mailbox();
  const t = topic();
  const prompt = JSON.stringify({ kind: "awai.compute-order/1", prompt: "Summarise the week. ".repeat(4) });
  assert.equal((await call("POST", `/${t}`, prompt)).status, 400);
  assert.equal((await call("POST", `/${t}`, `${sealed()}=`)).status, 400);
  assert.equal((await call("POST", `/${t}`, sealed(32))).status, 400, "shorter than an HPKE key and tag");
  assert.equal((await call("POST", `/${t}`, "")).status, 400);
  assert.equal(box.store.size, 0);
});

test("the store holds the ciphertext and its expiry, and nothing else", async () => {
  const { call, box } = mailbox();
  const t = topic();
  const body = sealed();
  await call("POST", `/${t}`, body, { "x-forwarded-for": "203.0.113.7", "user-agent": "buyer-bot" });
  assert.deepEqual([...box.store.keys()], [t]);
  assert.deepEqual(box.store.get(t), [{ message: body, expires: now + 3600_000 }]);
  assert.ok(!JSON.stringify([...box.store]).includes("203.0.113.7"));
  assert.ok(!JSON.stringify([...box.store]).includes("buyer-bot"));
});

test("a body over 64 KiB is refused, declared or not", async () => {
  const { call } = mailbox();
  const t = topic();
  const big = "A".repeat(64 * 1024 + 1);
  assert.equal((await call("POST", `/${t}`, big)).status, 413);
  assert.equal((await call("POST", `/${t}`, sealed(), { "content-length": String(64 * 1024 + 1) })).status, 413);
  assert.equal((await call("POST", `/${t}`, "A".repeat(64 * 1024))).status, 200);
});

test("a topic holds at most 16 live messages", async () => {
  const { call } = mailbox();
  const t = topic();
  for (let i = 0; i < 16; i += 1) assert.equal((await call("POST", `/${t}`, sealed())).status, 200);
  assert.equal((await call("POST", `/${t}`, sealed())).status, 429);
});

test("the sender's expiry is kept, clamped to one hour, and must be in the future", async () => {
  const { call, box } = mailbox();
  const t = topic();
  const seconds = (ms) => String(Math.floor(ms / 1000));
  assert.equal((await call("POST", `/${t}`, sealed(), { "x-expires": seconds(now + 600_000) })).status, 200);
  assert.equal((await call("POST", `/${t}`, sealed(), { "x-expires": seconds(now + 86_400_000) })).status, 200);
  for (const bad of [seconds(now), seconds(now - 1000), "soon", "1.5", "-1", ""]) {
    assert.equal((await call("POST", `/${t}`, sealed(), { "x-expires": bad })).status, 400, bad);
  }
  const stored = box.store.get(t).map((m) => m.expires);
  assert.deepEqual(stored, [now + 600_000, now + 3600_000]);
  assert.equal(box.sweepAt(t), now + 600_000);
});

test("an expired message is not delivered, does not count, and the sweep removes it", async () => {
  const { call, box } = mailbox();
  const t = topic();
  const start = now;
  const early = sealed();
  const late = sealed();
  await call("POST", `/${t}`, early, { "x-expires": String(Math.floor((start + 60_000) / 1000)) });
  await call("POST", `/${t}`, late);
  now = start + 120_000;
  try {
    assert.deepEqual(await events(await call("GET", `/${t}/json`), 2), [{ event: "open" }, { event: "message", message: late }]);
    box.sweep(t);
    assert.deepEqual(box.store.get(t).map((m) => m.message), [late]);
    assert.equal(box.sweepAt(t), start + 3600_000);
    now = start + 3600_001;
    box.sweep(t);
    assert.equal(box.store.size, 0);
    assert.equal(box.sweepAt(t), null);
    for (let i = 0; i < 16; i += 1) assert.equal((await call("POST", `/${t}`, sealed())).status, 200);
  } finally {
    now = start;
  }
});

test("the whole process is bounded: past its stored bytes or open streams it answers 503", async () => {
  const { call, box } = mailbox({ maxStoredBytes: 1024, maxStreams: 1 });
  const [a, b] = [topic(), topic()];
  assert.equal((await call("POST", `/${a}`, sealed(600))).status, 200);
  assert.equal((await call("POST", `/${b}`, sealed(600))).status, 503, "the second body would pass 1 KiB in all");
  assert.equal(box.store.has(b), false);
  const first = await call("GET", `/${a}/json`);
  assert.equal(first.status, 200);
  assert.equal((await call("GET", `/${b}/json`)).status, 503);
  await first.body.cancel();
});

test("no Durable Object or other platform state is used", async () => {
  const source = await import("node:fs").then((fs) => fs.readFileSync(modulePath, "utf8"));
  for (const word of ["DurableObject", "idFromName", "env.TOPIC", "state.storage", "setAlarm"]) assert.ok(!source.includes(word), word);
});

test("the sweep timer itself removes each message at its own expiry", async () => {
  const { call, box } = mailbox();
  const t = topic();
  const start = now;
  const advance = (ms) => { now += ms; mock.timers.tick(ms); };
  const seconds = (ms) => String(Math.floor(ms / 1000));
  try {
    await call("POST", `/${t}`, sealed(), { "x-expires": seconds(start + 60_000) });
    await call("POST", `/${t}`, sealed(), { "x-expires": seconds(start + 120_000) });
    advance(61_000);
    assert.equal(box.store.get(t)?.length, 1, "the first expired without a request");
    advance(60_000);
    assert.equal(box.store.size, 0);
    assert.equal(box.stats().storedBytes, 0);
  } finally {
    now = start;
  }
});
