import assert from "node:assert/strict";
import test from "node:test";

import { FDROID_PREFIX, serveFdroid } from "../src/fdroid.js";
import worker from "../src/worker.js";

const entry = new URL(FDROID_PREFIX + "entry.jar", "https://ota.awai.network");
const asset = "a".repeat(64) + ".jar";
const release = { tag: "standard-apps-01", files: { "entry.jar": { asset, bytes: 3 } } };
const upstream = `https://github.com/network-awai/awai-os/releases/download/${release.tag}/${asset}`;
const cdn = "https://release-assets.githubusercontent.com/asset?token=fixture";

test("an unconfigured release returns 404 without contacting GitHub", async () => {
  const response = await serveFdroid(new Request(entry), entry, null,
    async () => assert.fail("unexpected upstream fetch"));
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("the Worker routes unlisted repository paths to the F-Droid handler", async () => {
  const response = await worker.fetch(new Request(new URL("unlisted.txt", entry)));
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), "");
});

for (const method of ["GET", "HEAD"]) {
  test(`F-Droid ${method} streams the staged release asset from the approved CDN`, async () => {
    const calls = [];
    const request = new Request(entry, { method, headers: { authorization: "Bearer fixture" } });
    const fetchAsset = async (url, options) => {
      calls.push(url);
      assert.deepEqual(options, { method, redirect: "manual", headers: { "accept-encoding": "identity" } });
      if (calls.length === 1) return new Response(null, { status: 302, headers: { location: cdn } });
      return new Response(method === "HEAD" ? null : "jar", { headers: { "content-length": "3" } });
    };
    const response = await serveFdroid(request, entry, release, fetchAsset);
    assert.deepEqual(calls, [upstream, cdn]);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/java-archive");
    assert.equal(response.headers.get("content-length"), "3");
    assert.equal(response.headers.get("location"), null);
    assert.equal(await response.text(), method === "HEAD" ? "" : "jar");
  });
}

test("unknown and query-based paths have no upstream fetch", async () => {
  for (const path of ["constructor", "different.apk", "entry.jar?test=1"]) {
    const url = new URL(path, entry);
    const response = await serveFdroid(new Request(url), url, release, async () => assert.fail("unexpected fetch"));
    assert.equal(response.status, 404);
  }
});

test("redirects outside the approved CDN are refused", async () => {
  const response = await serveFdroid(new Request(entry), entry, release, async url => {
    assert.equal(url, upstream);
    return new Response(null, { status: 302, headers: { location: "https://example.invalid/asset" } });
  });
  assert.equal(response.status, 502);
});

test("the upstream response must agree with the staged byte count", async () => {
  const response = await serveFdroid(new Request(entry), entry, release, async () =>
    new Response("extra", { headers: { "content-length": "5" } }));
  assert.equal(response.status, 502);
});
