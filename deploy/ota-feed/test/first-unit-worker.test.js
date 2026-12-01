import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import worker from "../src/worker.js";

const origin = "https://ota-private.test";
// A valid empty ZIP is enough to test byte delivery and range boundaries.
const zip = Buffer.from("504b0506000000000000000000000000000000000000", "hex");
const sha256 = createHash("sha256").update(zip).digest("hex");
const pin = {
  device: "fixture-pc", installedBuild: "fixture-build", sha256,
  key: `private/${sha256}.zip`, version: "fixture-upload", bytes: zip.length,
};
const index = `${origin}/v1/pc/first-unit/${pin.device}/${pin.installedBuild}/builds.json`;
const packageUrl = new URL(`${sha256}.zip`, index).href;
const etag = `"${sha256}"`;
const first = { fingerprint: "a".repeat(64), subject: "fixture-first", generation: 2 };
const second = { fingerprint: "b".repeat(64), subject: "fixture-second", generation: 2 };

function fixture() {
  const { device, installedBuild } = pin;
  const scope = { device, installedBuild, sha256 };
  const identities = new Map([first, second].map(({ fingerprint, subject, generation }) =>
    [fingerprint, { ...scope, subject, generation }],
  ));
  const reads = [];
  const state = {
    grant: { subject: first.subject, generation: first.generation, expiresAt: Date.now() + 60_000, state: "active" },
    readHook() {},
    version: pin.version,
    canceled: 0,
  };
  const env = {
    FIRST_UNIT_ORIGIN: origin,
    FIRST_UNIT_ARTIFACT: JSON.stringify(pin),
    FIRST_UNIT_AUTHORITY: {
      async fetch(url, init) {
        assert.equal(url, "https://authority.internal/first-unit");
        assert.equal(init.method, "POST");
        const { fingerprint, ...requestedScope } = JSON.parse(init.body);
        assert.deepEqual(requestedScope, { origin, ...scope });
        return Response.json({ identity: identities.get(fingerprint), grant: state.grant });
      },
    },
    FIRST_UNIT_BUCKET: {
      async head(key) {
        reads.push({ key, method: "head" });
        return { version: state.version, size: zip.length };
      },
      async get(key, options) {
        const range = options?.range;
        reads.push({ key, method: "get", range });
        await state.readHook();
        const data = range ? zip.subarray(range.offset, range.offset + range.length) : zip;
        const body = new ReadableStream({
          pull(controller) { controller.enqueue(data); controller.close(); },
          cancel() { state.canceled++; },
        }, { highWaterMark: 0 });
        return { version: state.version, size: zip.length, body, range };
      },
    },
  };
  function fetch(url, identity, init, tlsOverrides) {
    const request = new Request(url, init);
    // Test-only stand-in for metadata supplied by the inbound Cloudflare edge.
    if (identity) Object.defineProperty(request, "cf", {
      value: { tlsClientAuth: {
        certPresented: "1", certVerified: "SUCCESS", certRevoked: "0",
        certFingerprintSHA256: identity.fingerprint, ...tlsOverrides,
      } },
    });
    return worker.fetch(request, env);
  }
  return { fetch, env, reads, state };
}

const operations = [
  [index], [index, { method: "HEAD" }], [packageUrl], [packageUrl, { method: "HEAD" }],
  [packageUrl, { headers: { Range: "bytes=0-7" } }],
  [packageUrl, { headers: { Range: "bytes=8-", "If-Range": etag } }],
];

test("Worker serves the selected device via the dedicated origin and pinned R2 object", async () => {
  const { fetch, reads } = fixture();
  const responses = [];
  for (const [url, init] of operations) responses.push(await fetch(url, first, init));
  assert.deepEqual(responses.map(response => response.status), [200, 200, 200, 200, 206, 206]);
  for (const response of responses) assert.equal(response.headers.get("cache-control"), "private, no-store");
  const [listing, indexHead, full, head, prefix, resume] = responses;
  assert.deepEqual(await listing.json(), [{ files: [{ url: packageUrl, size: zip.length, sha256 }] }]);
  assert.equal(indexHead.body, null);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), zip);
  assert.equal(head.body, null);
  assert.equal(head.headers.get("content-length"), String(zip.length));
  assert.equal(head.headers.get("etag"), etag);
  assert.equal(prefix.headers.get("content-range"), `bytes 0-7/${zip.length}`);
  assert.equal(resume.headers.get("content-range"), `bytes 8-${zip.length - 1}/${zip.length}`);
  assert.equal(resume.headers.get("content-length"), String(zip.length - 8));
  assert.deepEqual(Buffer.concat([
    Buffer.from(await prefix.arrayBuffer()), Buffer.from(await resume.arrayBuffer()),
  ]), zip);
  assert.deepEqual(reads.map(read => read.method), ["head", "head", "get", "head", "get", "get"]);
  assert(reads.every(read => read.key === pin.key));
  assert.deepEqual(reads.at(-1).range, { offset: 8, length: zip.length - 8 });
  assert.equal((await fetch(packageUrl, first, { headers: { Range: "bytes=8-", "If-Range": '"old"' } })).status, 416);
  assert.equal(reads.length, 6);
});

test("Worker denies same-model/build second device and known URL with forged headers", async () => {
  const { fetch, reads } = fixture();
  for (const [url, init] of operations) {
    assert.equal((await fetch(url, second, init)).status, 403);
    assert.equal((await fetch(url, undefined, {
      ...init, headers: {
        ...init?.headers, "Cf-Client-Cert-Sha256": first.fingerprint,
        "X-Device-Subject": first.subject, "X-Enrollment-Generation": String(first.generation),
      },
    })).status, 403);
  }
  for (const fields of [{ certRevoked: "1" }, { certVerified: "NONE" }, { certPresented: "0" }]) {
    assert.equal((await fetch(packageUrl, first, undefined, fields)).status, 403);
  }
  assert.equal(reads.length, 0);
});

test("Worker rechecks current stop, revocation and enrollment on resume and during an R2 read", async () => {
  const { fetch, reads, state } = fixture();
  const active = state.grant;
  const prefix = await fetch(packageUrl, first, operations[4][1]);
  assert.equal(prefix.status, 206);
  await prefix.arrayBuffer();
  for (const grant of [
    { ...active, state: "revoked" }, { ...active, state: "stopped" },
    { ...active, generation: 3 }, { ...active, expiresAt: Date.now() - 1 }, undefined,
  ]) {
    state.grant = grant;
    for (const [url, init] of operations) assert.equal((await fetch(url, first, init)).status, 403);
  }
  assert.equal(reads.length, 1);
  state.grant = active;
  state.readHook = () => { state.grant = { ...active, state: "stopped" }; };
  const response = await fetch(packageUrl, first, operations[5][1]);
  assert.equal(response.status, 403);
  assert.equal(response.body, null);
  assert.equal(state.canceled, 1);
});

test("Worker fails closed on object replacement or missing bindings and isolates the public origin", async () => {
  const { fetch, env, state, reads } = fixture();
  const privatePath = new URL(packageUrl).pathname;
  const pilotPath = "/v1/pc/pilot/fixture-pc/fixture-build/builds.json";
  assert.equal((await fetch(`https://ota.awai.network${privatePath}`, first)).status, 404);
  assert.equal((await fetch(`${origin}${pilotPath}`, first)).status, 404);
  assert.deepEqual(await (await fetch(`https://ota.awai.network${pilotPath}`)).json(), []);
  assert.equal(reads.length, 0);
  state.version = "replacement";
  for (const [url, init] of operations) assert.equal((await fetch(url, first, init)).status, 503);
  assert.equal(state.canceled, 3);
  delete env.FIRST_UNIT_AUTHORITY;
  assert.equal((await fetch(packageUrl, first)).status, 503);
  env.FIRST_UNIT_ORIGIN = "https://ota.awai.network";
  assert.equal((await fetch(`https://ota.awai.network${privatePath}`, first)).status, 404);
});
