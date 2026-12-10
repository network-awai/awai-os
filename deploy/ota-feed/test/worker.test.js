import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import worker from "../src/worker.js";
import { INDEXES } from "../src/indexes.js";
import { VM_ARM64_BUILDS } from "../src/vm-arm64-builds.js";

// Transport measurements, 2026-11-24: yataverse 16 MiB PUT verified, 32 MiB
// HTTP 413, CAR import verified but file-path GET 404. A 55-byte raw block
// serves 206. GitHub raw returned 206 for a 55,456,456-byte APK. A 1.8 GB
// GitHub release asset returned 302 to the signed asset URL, then 206.
const base = "https://ota.awai.network/v1/pc/pilot/";
const device = "virtio_x86_64";
const key = `${device}/987654321`;
const index = (entry = key, method = "GET") =>
  worker.fetch(new Request(`${base}${entry}/builds.json`, { method }));

test("offers are JSON with no-store and preserve URL, size and SHA-256", async () => {
  const sha256 = "a".repeat(64);
  const url = `https://github.com/network-awai/awai-os/releases/download/pilot-1/${sha256}.zip`;
  const offer = [{ files: [{ url, size: 1800000000, sha256 }] }];
  INDEXES[key] = offer;
  try {
    const response = await index();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), offer);
  } finally {
    delete INDEXES[key];
  }
});

test("HEAD has the index headers and no body", async () => {
  const response = await index(key, "HEAD");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), "");
});

test("explicit withdrawal returns 200 and an empty array", async () => {
  INDEXES[key] = [];
  try {
    const response = await index();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), []);
  } finally {
    delete INDEXES[key];
  }
});

test("unknown device returns 200 and an empty array", async () => {
  const response = await index("unsupported_device/987654321");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), []);
});

test("installer feed returns a signed offer independently of the OS index", async () => {
  const installer = `${base}${device}/iso.json`;
  const offer = [{ url: "https://example.test/installer.iso", manifest: "signed-bytes", signature: "signature" }];
  INDEXES[`iso:${device}`] = offer;
  try {
    const response = await worker.fetch(new Request(installer));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), offer);
    assert.deepEqual(await (await index()).json(), []);
    assert.deepEqual(await (await worker.fetch(new Request(`${base}unknown/iso.json`))).json(), []);
    assert.equal(await (await worker.fetch(new Request(installer, { method: "HEAD" }))).text(), "");
  } finally {
    delete INDEXES[`iso:${device}`];
  }
});

test("old payload routes and unrelated paths return 404", async () => {
  const sha = "a".repeat(64);
  for (const url of [`${base}blobs/${sha}.zip`, `${base}${sha}.zip`, new URL("/health", base)]) {
    const response = await worker.fetch(new Request(url, { headers: { Range: "bytes=0-99" } }));
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "not-found" });
  }
});

test("index rejects POST", async () => {
  const response = await index(key, "POST");
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET, HEAD");
});

test("generated Worker index agrees with the audit JSON", async () => {
  const audit = await readFile(new URL("../indexes/indexes.json", import.meta.url), "utf8");
  assert.deepEqual(INDEXES, JSON.parse(audit));
});

const vmBuildsUrl = "https://ota.awai.network/v1/vm/arm64/builds.json";

test("VM ARM64 builds catalog GET and HEAD return 200 with schema and headers", async () => {
  const response = await worker.fetch(new Request(vmBuildsUrl));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const body = await response.json();
  assert.deepEqual(body, {
    schema: "awai-vm-arm64-builds/v1",
    device: "lineage_sdk_awai_arm64",
    abi: "arm64-v8a",
    builds: [],
  });

  const headResponse = await worker.fetch(new Request(vmBuildsUrl, { method: "HEAD" }));
  assert.equal(headResponse.status, 200);
  assert.equal(headResponse.headers.get("content-type"), "application/json");
  assert.equal(headResponse.headers.get("cache-control"), "no-store");
  assert.equal(headResponse.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await headResponse.text(), "");
});

test("VM ARM64 builds catalog rejects query strings with 404 and POST with 405", async () => {
  const withQuery = await worker.fetch(new Request(`${vmBuildsUrl}?x=1`));
  assert.equal(withQuery.status, 404);
  assert.equal(withQuery.headers.get("content-type"), "application/json");
  assert.equal(withQuery.headers.get("cache-control"), "no-store");
  assert.equal(withQuery.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await withQuery.json(), { error: "not-found" });

  const headWithQuery = await worker.fetch(new Request(`${vmBuildsUrl}?x=1`, { method: "HEAD" }));
  assert.equal(headWithQuery.status, 404);
  assert.equal(await headWithQuery.text(), "");

  const postResponse = await worker.fetch(new Request(vmBuildsUrl, { method: "POST" }));
  assert.equal(postResponse.status, 405);
  assert.equal(postResponse.headers.get("allow"), "GET, HEAD");
  assert.equal(postResponse.headers.get("content-type"), "application/json");
  assert.equal(postResponse.headers.get("cache-control"), "no-store");
  assert.equal(postResponse.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await postResponse.json(), { error: "method-not-allowed" });
});

test("VM ARM64 builds catalog serves multi-version builds in descending datetime order", async () => {
  const original = VM_ARM64_BUILDS.builds;
  const fixtureBuilds = [
    {
      id: "awai-meiji-arm64-avd-1796540200",
      version: "24.1",
      buildId: "1796540200",
      datetime: 1796540200,
      apiLevel: "37.1",
      tagId: "awai",
      channel: "pilot",
      url: `https://github.com/network-awai/awai-os/releases/download/vm-2/${"b".repeat(64)}.zip`,
      sha256: "b".repeat(64),
      size: 1600000000,
      notes: "Newer pilot build",
    },
    {
      id: "awai-meiji-arm64-avd-1796540000",
      version: "24.0",
      buildId: "1796540000",
      datetime: 1796540000,
      apiLevel: "37.0",
      tagId: "awai",
      channel: "stable",
      url: `https://github.com/network-awai/awai-os/releases/download/vm-1/${"a".repeat(64)}.zip`,
      sha256: "a".repeat(64),
      size: 1500000000,
    },
  ];
  VM_ARM64_BUILDS.builds = fixtureBuilds;
  try {
    const response = await worker.fetch(new Request(vmBuildsUrl));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.schema, "awai-vm-arm64-builds/v1");
    assert.equal(body.device, "lineage_sdk_awai_arm64");
    assert.equal(body.abi, "arm64-v8a");
    assert.deepEqual(body.builds, fixtureBuilds);
    assert.ok(body.builds[0].datetime > body.builds[1].datetime);
  } finally {
    VM_ARM64_BUILDS.builds = original;
  }
});

test("generated VM ARM64 builds module agrees with the audit JSON", async () => {
  const audit = await readFile(new URL("../indexes/vm-arm64-builds.json", import.meta.url), "utf8");
  assert.deepEqual(VM_ARM64_BUILDS, JSON.parse(audit));
});
