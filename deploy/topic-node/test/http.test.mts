// Runs both services through the loopback HTTP adapter on real sockets. usage: node --test test/http.test.mts
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { once } from "node:events";
import { serve } from "../http.mts";
import { createMailbox, MAX_BODY as MAILBOX_MAX } from "../../awai-mailbox/mailbox.mts";
import { createRelay, MAX_BODY as RELAY_MAX } from "../../awai-link/relay/relay.mts";

async function start(handler, maxBody) {
  const server = serve(handler, { port: 0, maxBody });
  await once(server, "listening");
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

const topic = () => randomBytes(16).toString("hex");

// Sends a body in chunks with no content-length, so only the adapter's own limit can stop it.
function chunked(origin, path, total) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}${path}`, { method: "POST" }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", (error) => (error.code === "ECONNRESET" || error.code === "EPIPE" ? resolve(413) : reject(error)));
    const chunk = Buffer.alloc(8192, 65);
    let sent = 0;
    const pump = () => {
      while (sent < total) {
        sent += chunk.length;
        if (!req.write(chunk)) return req.once("drain", pump);
      }
      req.end();
    };
    pump();
  });
}

async function firstLines(origin, path, count) {
  const control = new AbortController();
  const response = await fetch(`${origin}${path}`, { signal: control.signal });
  const lines = [];
  let buffer = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const parts = buffer.split("\n");
    buffer = parts.pop();
    lines.push(...parts.map((text) => JSON.parse(text)));
    if (lines.length >= count) break;
  }
  control.abort();
  return { status: response.status, headers: response.headers, lines };
}

test("mailbox over HTTP: store, stream, and refusals keep their status", async () => {
  const mailbox = createMailbox();
  const { server, origin } = await start(mailbox, MAILBOX_MAX + 1);
  try {
    const t = topic();
    const body = randomBytes(96).toString("base64url");
    assert.equal((await fetch(`${origin}/${t}`, { method: "POST", body })).status, 200);
    const got = await firstLines(origin, `/${t}/json`, 2);
    assert.equal(got.status, 200);
    assert.deepEqual(got.lines, [{ event: "open" }, { event: "message", message: body }]);
    assert.equal((await fetch(`${origin}/${t}`, { method: "POST", body: "{\"prompt\":\"hello\"}" })).status, 400);
    assert.equal((await fetch(`${origin}/${t}`, { method: "OPTIONS" })).status, 405);
    for (let i = 0; i < 50 && mailbox.stats().streams > 0; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(mailbox.stats().streams, 0, "the aborted stream was released");
    assert.equal(await chunked(origin, `/${topic()}`, 1024 * 1024), 413, "1 MiB without content-length");
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("relay over HTTP: CORS preflight, /v1/ route, and a closed stream is released", async () => {
  const relay = createRelay({ maxStreams: 1 });
  const { server, origin } = await start(relay, RELAY_MAX + 1);
  try {
    const t = topic();
    const preflight = await fetch(`${origin}/v1/${t}`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
    assert.equal((await fetch(`${origin}/v1/${t}`, { method: "POST", body: "sealed" })).status, 200);
    const got = await firstLines(origin, `/v1/${t}/json`, 2);
    assert.deepEqual(got.lines, [{ event: "open" }, { event: "message", message: "sealed" }]);
    // The aborted stream must free its slot; the next subscriber would get 503 otherwise.
    for (let i = 0; i < 50 && relay.stats().streams > 0; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(relay.stats().streams, 0);
    assert.equal((await firstLines(origin, `/${t}/json`, 1)).status, 200);
    assert.equal(await chunked(origin, `/${topic()}`, 64 * 1024), 413);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
