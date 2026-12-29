import assert from "node:assert/strict";
import { createPublicKey, verify as edVerify } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadShipProfile } from "../../../android/desktop/pc-ab-device/osdk/ship-os.mts";
import worker from "../src/worker.js";
import { CUSTOMER_INDEXES } from "../src/customer-indexes.js";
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

const customerBase = "https://ota.awai.network/v1/pc/";
const UNSHIPPABLE_BUILDS = new Set(["1796450140", "1796450141", "1796450142", "1796450144"]);
const isRehearsal = (build) => {
  const n = Number(build);
  return Number.isInteger(n) && n >= 1796450900 && n <= 1796450999;
};

test("generated Worker customer index agrees with the audit JSON", async () => {
  const audit = await readFile(new URL("../indexes/customer-indexes.json", import.meta.url), "utf8");
  assert.deepEqual(CUSTOMER_INDEXES, JSON.parse(audit));
});

test("customer feed serves 1796450143->1796450145, 1796450145->1796450146, 1796450146->1796450147, 200 [] for 1796450147, and 404 otherwise", async () => {
  const hop143Url = `${customerBase}Generic_x86_64/1796450143/builds.json`;
  const hop143Response = await worker.fetch(new Request(hop143Url));
  assert.equal(hop143Response.status, 200);
  assert.equal(hop143Response.headers.get("content-type"), "application/json");
  assert.equal(hop143Response.headers.get("cache-control"), "no-store");
  assert.equal(hop143Response.headers.get("x-content-type-options"), "nosniff");
  const hop143Offers = await hop143Response.json();
  assert.equal(hop143Offers.length, 1);
  assert.equal(hop143Offers[0].datetime, 1796450145);
  assert.equal(hop143Offers[0].files.length, 1);
  assert.equal(hop143Offers[0].files[0].sha256, "c369078cd9f7d64b589daf3aae2c5657cbf26a1ee5291ac81b024e5e77523b5f");
  assert.equal(hop143Offers[0].files[0].size, 1318897820);
  assert.ok(hop143Offers[0].awai_manifest);
  assert.ok(hop143Offers[0].awai_manifest_signature);

  const hop145Url = `${customerBase}Generic_x86_64/1796450145/builds.json`;
  const hop145Response = await worker.fetch(new Request(hop145Url));
  assert.equal(hop145Response.status, 200);
  assert.equal(hop145Response.headers.get("content-type"), "application/json");
  assert.equal(hop145Response.headers.get("cache-control"), "no-store");
  assert.equal(hop145Response.headers.get("x-content-type-options"), "nosniff");
  const hop145Offers = await hop145Response.json();
  assert.equal(hop145Offers.length, 1);
  assert.equal(hop145Offers[0].datetime, 1796450146);
  assert.equal(hop145Offers[0].files.length, 1);
  assert.equal(hop145Offers[0].files[0].sha256, "f75eade90991b1797dd5e711b575cc6acb8403304e928d9f6eb5346c0ca7b6f7");
  assert.equal(hop145Offers[0].files[0].size, 1318959594);
  assert.ok(hop145Offers[0].awai_manifest);
  assert.ok(hop145Offers[0].awai_manifest_signature);

  const promotedUrl = `${customerBase}Generic_x86_64/1796450146/builds.json`;
  const response = await worker.fetch(new Request(promotedUrl));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const offers = await response.json();
  assert.equal(offers.length, 1);
  assert.equal(offers[0].datetime, 1796450147);
  assert.equal(offers[0].files.length, 1);
  assert.equal(offers[0].files[0].sha256, "3b0845d4283182ce06ce764f151131577d6b284b2aeea292b4dd38e3cc8fa014");
  assert.equal(offers[0].files[0].size, 1319000479);
  assert.ok(offers[0].awai_manifest);
  assert.ok(offers[0].awai_manifest_signature);

  const headResponse = await worker.fetch(new Request(promotedUrl, { method: "HEAD" }));
  assert.equal(headResponse.status, 200);
  assert.equal(headResponse.headers.get("content-type"), "application/json");
  assert.equal(headResponse.headers.get("cache-control"), "no-store");
  assert.equal(headResponse.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await headResponse.text(), "");

  const currentResponse = await worker.fetch(new Request(`${customerBase}Generic_x86_64/1796450147/builds.json`));
  assert.equal(currentResponse.status, 200);
  assert.equal(currentResponse.headers.get("content-type"), "application/json");
  assert.equal(currentResponse.headers.get("cache-control"), "no-store");
  assert.equal(currentResponse.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await currentResponse.json(), []);

  for (const url of [
    `${customerBase}unknown_device/1796450143/builds.json`,
    `${customerBase}Generic_x86_64/1796450138/builds.json`,
    `${customerBase}Generic_x86_64/1796450142/builds.json`,
    `${customerBase}Generic_x86_64/1796450144/builds.json`,
    `${customerBase}Generic_x86_64/9999999999/builds.json`,
    `${hop143Url}?x=1`,
    `${hop145Url}?x=1`,
    `${promotedUrl}?x=1`,
    `${customerBase}Generic_x86_64/iso.json`,
    `${customerBase}pilot/1796450143/builds.json`,
    `${customerBase}constructor/toString/builds.json`,
  ]) {
    const res = await worker.fetch(new Request(url));
    assert.equal(res.status, 404, url);
    assert.equal(res.headers.get("content-type"), "application/json", url);
    assert.equal(res.headers.get("cache-control"), "no-store", url);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", url);
    assert.deepEqual(await res.json(), { error: "not-found" }, url);
  }

  const postResponse = await worker.fetch(new Request(promotedUrl, { method: "POST" }));
  assert.equal(postResponse.status, 405);
  assert.equal(postResponse.headers.get("allow"), "GET, HEAD");
});

test("pilot routes remain intact for 1796450143, 1796450144, 1796450145, 1796450146, 1796450147, 1796450148, and 1796450149", async () => {
  for (const incr of ["1796450143", "1796450144"]) {
    const res = await worker.fetch(new Request(`${base}Generic_x86_64/${incr}/builds.json`));
    assert.equal(res.status, 200, incr);
    assert.equal(res.headers.get("cache-control"), "no-store", incr);
    const body = await res.json();
    assert.equal(body.length, 1, incr);
    assert.equal(body[0].datetime, 1796450145, incr);
  }
  const offered146 = await worker.fetch(new Request(`${base}Generic_x86_64/1796450145/builds.json`));
  assert.equal(offered146.status, 200);
  assert.equal(offered146.headers.get("cache-control"), "no-store");
  const offered146Body = await offered146.json();
  assert.equal(offered146Body.length, 1);
  assert.equal(offered146Body[0].datetime, 1796450146);
  const offered147 = await worker.fetch(new Request(`${base}Generic_x86_64/1796450146/builds.json`));
  assert.equal(offered147.status, 200);
  assert.equal(offered147.headers.get("cache-control"), "no-store");
  const offered147Body = await offered147.json();
  assert.equal(offered147Body.length, 1);
  assert.equal(offered147Body[0].datetime, 1796450147);
  const offered149From147 = await worker.fetch(new Request(`${base}Generic_x86_64/1796450147/builds.json`));
  assert.equal(offered149From147.status, 200);
  assert.equal(offered149From147.headers.get("cache-control"), "no-store");
  const offered149From147Body = await offered149From147.json();
  assert.equal(offered149From147Body.length, 1);
  assert.equal(offered149From147Body[0].datetime, 1796450149);
  assert.equal(offered149From147Body[0].files[0].sha256, "d1ff84ed9984d58a490f844267dce2a69fbfc6b454131ab3ea54f8aaf204c120");
  assert.equal(offered149From147Body[0].files[0].size, 66099813);
  const offered149From148 = await worker.fetch(new Request(`${base}Generic_x86_64/1796450148/builds.json`));
  assert.equal(offered149From148.status, 200);
  assert.equal(offered149From148.headers.get("cache-control"), "no-store");
  const offered149From148Body = await offered149From148.json();
  assert.equal(offered149From148Body.length, 1);
  assert.equal(offered149From148Body[0].datetime, 1796450149);
  assert.equal(offered149From148Body[0].files[0].sha256, "c2e8fa7574e309dadb02e51cdf38f9bd1e997547ea1e9b5e6425cf809940d9b6");
  assert.equal(offered149From148Body[0].files[0].size, 17476841);
  const latest = await worker.fetch(new Request(`${base}Generic_x86_64/1796450149/builds.json`));
  assert.equal(latest.status, 200);
  assert.equal(latest.headers.get("cache-control"), "no-store");
  assert.deepEqual(await latest.json(), []);
});

test("customer feed fail-closed safety guard: only 8/8 ship, non-UNSHIPPABLE, non-rehearsal, release-2026-12 signed offers", async () => {
  const profile = loadShipProfile(
    fileURLToPath(new URL("../../../android/desktop/pc-ab-device/osdk/ship-os-7735hs.json", import.meta.url)),
  );
  const required = profile.criteria.filter((c) => c.required).map((c) => c.id);
  assert.equal(required.length, 8);
  const byBuild = new Map(profile.candidates.map((c) => [c.build, c]));

  const pubRaw = Buffer.from(
    (await readFile(new URL("../../../android/release-signing/keys/release-2026-12.pub", import.meta.url), "utf8")).trim(),
    "base64",
  );
  assert.equal(pubRaw.length, 32);
  const pubKey = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pubRaw]),
    format: "der",
    type: "spki",
  });

  for (const [key, offers] of Object.entries(CUSTOMER_INDEXES)) {
    assert.match(key, /^Generic_x86_64\/\d{1,12}$/, key);
    const incr = key.split("/")[1];
    assert.equal(isRehearsal(incr), false, `rehearsal source key: ${key}`);
    assert.ok(Array.isArray(offers), key);
    for (const offer of offers) {
      const build = String(offer.datetime);
      assert.equal(UNSHIPPABLE_BUILDS.has(build), false, `UNSHIPPABLE build in customer feed: ${build}`);
      assert.equal(isRehearsal(build), false, `rehearsal build in customer feed: ${build}`);
      const candidate = byBuild.get(build);
      assert.ok(candidate, `build missing from ship-os-7735hs.json: ${build}`);
      for (const id of required) {
        assert.equal(candidate.measurements[id]?.value, "pass", `${build} failed required criterion ${id}`);
      }
      assert.equal(offer.files.length, 1, `${key} must pin one file`);
      const file = offer.files[0];
      const manifestBytes = Buffer.from(offer.awai_manifest, "base64");
      const signatureBytes = Buffer.from(offer.awai_manifest_signature, "base64");
      assert.equal(edVerify(null, manifestBytes, pubKey, signatureBytes), true, `${key} manifest signature invalid`);
      const manifest = JSON.parse(manifestBytes.toString("utf8"));
      assert.equal(manifest.schema, "awai.os.release-manifest.v1");
      assert.equal(manifest.kind, "pc-ab-ota");
      assert.equal(manifest.target, "pc-x86_64");
      assert.equal(manifest.keyId, "release-2026-12");
      assert.equal(manifest.rehearsal, undefined);
      assert.deepEqual(manifest.files, {
        [file.filename]: { bytes: file.size, sha256: file.sha256 },
      });
    }
  }
});
