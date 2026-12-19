import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/worker.js";
import { REPORT_TTL_SECONDS, parseReport } from "../src/report.js";

const URL_ = "https://ota.awai.network/v1/report";
const good = {
  schema: "awai.boot-report.v1",
  serialSha256: "e8fc7e1ae6fe960be4f43b7681bd8ebad061a08fc8adc271e8d8bbc457f837dd",
  build: "1796450142",
  slot: "b",
  vbstate: "green",
  dataKiB: 480000000,
  bootCount: 12,
  userUnlocked: false,
};
const kv = () => {
  const puts = [];
  return { puts, BOOT_REPORTS: { put: async (key, value, options) => puts.push({ key, value: JSON.parse(value), options }) } };
};
const post = (body, env, headers = {}) => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return worker.fetch(new Request(URL_, {
    method: "POST",
    body: text,
    headers: { "content-type": "application/json", "content-length": String(new TextEncoder().encode(text).length), ...headers },
  }), env);
};

test("a listed unit's report is stored under its unit id with a TTL and no request data", async () => {
  const env = kv();
  const response = await post(good, env);
  assert.equal(response.status, 204);
  assert.equal(env.puts.length, 1);
  const [{ key, value, options }] = env.puts;
  assert.match(key, /^boot\/7735hs-609cbf\/\d{4}-\d\d-\d\dT/);
  assert.deepEqual(Object.keys(value).sort(),
    ["bootCount", "build", "dataKiB", "receivedAt", "slot", "unit", "userUnlocked", "vbstate"]);
  assert.equal(value.unit, "7735hs-609cbf");
  assert.equal(value.build, "1796450142");
  assert.equal(options.expirationTtl, REPORT_TTL_SECONDS);
  assert.ok(!JSON.stringify(value).includes(good.serialSha256), "the serial hash is not stored");
});

test("an unknown unit gets 404 and nothing is stored", async () => {
  const env = kv();
  const response = await post({ ...good, serialSha256: "0".repeat(64) }, env);
  assert.equal(response.status, 404);
  assert.equal(env.puts.length, 0);
});

test("bad fields, extra fields and a wrong schema are refused", async () => {
  for (const [body, error] of [
    [{ ...good, slot: "c" }, "bad-slot"],
    [{ ...good, vbstate: "unknown" }, "bad-vbstate"],
    [{ ...good, build: "1796450142; rm" }, "bad-build"],
    [{ ...good, dataKiB: -1 }, "bad-dataKiB"],
    [{ ...good, schema: "v0" }, "bad-schema"],
    [{ ...good, ip: "1.2.3.4" }, "fields"],
    [(({ bootCount, ...rest }) => rest)(good), "fields"],
    ["[1]", "not-an-object"],
    ["{", "not-json"],
  ]) {
    const env = kv();
    const response = await post(body, env);
    assert.equal(response.status, 400, error);
    assert.deepEqual(await response.json(), { error });
    assert.equal(env.puts.length, 0);
  }
  assert.equal(parseReport(JSON.stringify(good)).unit, "7735hs-609cbf");
});

test("only a small JSON POST is accepted", async () => {
  const env = kv();
  assert.equal((await worker.fetch(new Request(URL_), env)).status, 405);
  assert.equal((await post(good, env, { "content-type": "text/plain" })).status, 415);
  assert.equal((await post({ ...good, build: "1".repeat(600) }, env)).status, 413);
  assert.equal((await worker.fetch(new Request(`${URL_}?x=1`, { method: "POST", body: "{}" }), env)).status, 404);
  assert.equal(env.puts.length, 0);
});

test("without the storage binding a valid report gets 503", async () => {
  assert.equal((await post(good, {})).status, 503);
});

test("the feed paths are unchanged by the report route", async () => {
  const response = await worker.fetch(new Request("https://ota.awai.network/v1/pc/pilot/x/1/builds.json"), {});
  assert.equal(response.status, 200);
});
