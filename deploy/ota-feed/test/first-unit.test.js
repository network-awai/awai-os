import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import test from "node:test";

import { createFirstUnitOta } from "../src/first-unit.js";

const origin = "https://ota-private.test";
const device = "fixture-pc";
const installedBuild = "fixture-build";
const zip = Buffer.from(
  "UEsDBBQAAAAAAAAAIQDTj4+WFQAAABUAAAALAAAAZml4dHVyZS50eHRzeW50aGV0aWMgT1RBIGZpeHR1cmVQSwECFAMUAAAAAAAAACEA04+PlhUAAAAVAAAACwAAAAAAAAAAAAAAgAEAAAAAZml4dHVyZS50eHRQSwUGAAAAAAEAAQA5AAAAPgAAAAAA",
  "base64",
);
const sha256 = createHash("sha256").update(zip).digest("hex");
const bytes = zip.length;
const indexUrl = `${origin}/v1/pc/first-unit/${device}/${installedBuild}/builds.json`;
const zipUrl = new URL(`${sha256}.zip`, indexUrl).href;
const first = Object.freeze({ subject: "fixture-first", generation: 2 });
const second = Object.freeze({ subject: "fixture-second", generation: 2 });
const { publicKey, privateKey } = generateKeyPairSync("ed25519");

function signedPin(pin = { bytes, sha256 }) {
  const manifest = Buffer.from(JSON.stringify(pin));
  return { manifest, signature: sign(null, manifest, privateKey) };
}

function fixture() {
  let grant = { ...first, state: "active", expiresAt: Date.now() + 60_000 };
  const verified = [];
  const starts = [];
  const receipt = Object.freeze({ status: "fixture-accepted", sequence: 1 });
  const options = {
    origin, device, installedBuild, zip, sha256, signedManifest: signedPin(),
    verifyManifest({ manifest, signature }) {
      assert(verify(null, manifest, publicKey, signature));
      return JSON.parse(manifest);
    },
    readGrant(scope) {
      assert.deepEqual(scope, { device, installedBuild, sha256 });
      if (grant instanceof Error) throw grant;
      return grant;
    },
    verifyPackage(input) {
      verified.push(input);
      return true;
    },
    startAb(input) {
      starts.push(input);
      return receipt;
    },
  };
  return { options, verified, starts, receipt, setGrant: value => { grant = value; } };
}

const request = (url, method = "GET", headers = {}) => new Request(url, { method, headers });
const etag = `"${sha256}"`;
const operations = [
  request(indexUrl), request(indexUrl, "HEAD"), request(zipUrl), request(zipUrl, "HEAD"),
  request(zipUrl, "GET", { Range: "bytes=0-7" }),
  request(zipUrl, "GET", { Range: "bytes=8-", "If-Range": etag }),
];

test("first unit gets the pinned index, ZIP HEAD, full ZIP, and exact resumable ranges", async () => {
  const ota = await createFirstUnitOta(fixture().options);
  const responses = await Promise.all(operations.map(operation => ota.fetch(operation, first)));
  assert.deepEqual(responses.map(response => response.status), [200, 200, 200, 200, 206, 206]);
  for (const response of responses) assert.equal(response.headers.get("cache-control"), "private, no-store");
  const [index, indexHead, full, zipHead, partial, resume] = responses;
  assert.deepEqual(await index.json(), [{ files: [{ url: zipUrl, size: bytes, sha256 }] }]);
  assert.equal(await indexHead.text(), "");
  assert.equal(zipHead.headers.get("etag"), etag);
  assert.equal(zipHead.headers.get("content-length"), String(bytes));
  assert.equal(await zipHead.text(), "");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), zip);
  assert.equal(partial.headers.get("content-range"), `bytes 0-7/${bytes}`);
  assert.equal(resume.headers.get("content-range"), `bytes 8-${bytes - 1}/${bytes}`);
  assert.deepEqual(Buffer.concat([
    Buffer.from(await partial.arrayBuffer()), Buffer.from(await resume.arrayBuffer()),
  ]), zip);
  for (const headers of [
    { Range: "bytes=0-7,8-9" }, { Range: `bytes=${bytes}-` }, { Range: "bytes=-0" },
    { Range: "bytes=8-", "If-Range": '"old"' }, { "If-Range": etag },
  ]) {
    assert.equal((await ota.fetch(request(zipUrl, "GET", headers), first)).status, 416);
  }
});

test("another unit on the same model/build and request-supplied identity get no ZIP or handoff", async () => {
  const data = fixture();
  const ota = await createFirstUnitOta(data.options);
  for (const identity of [second, null, { ...first, generation: 1 }]) {
    for (const operation of operations) {
      const response = await ota.fetch(operation, identity);
      assert.equal(response.status, 403);
      assert.equal(await response.text(), "");
    }
    assert.equal((await ota.apply(identity, sha256, zip)).status, "denied");
  }
  assert.equal((await ota.fetch(request(indexUrl, "GET", {
    "X-Device-Subject": first.subject, "X-Enrollment-Generation": String(first.generation),
  }))).status, 403);
  const otherDigest = "0".repeat(64);
  assert.equal((await ota.fetch(request(new URL(`${otherDigest}.zip`, indexUrl)), first)).status, 404);
  assert.deepEqual(await ota.apply(first, otherDigest, zip), { status: "denied", reason: "digest-mismatch" });
  assert.equal(data.starts.length, 0);
  assert.equal(data.verified.length, 0);
});

test("authorized apply hands the exact immutable verified input and preserves the A/B receipt", async () => {
  const data = fixture();
  const ota = await createFirstUnitOta(data.options);
  const downloaded = Buffer.concat(await Promise.all(operations.slice(-2).map(async operation =>
    Buffer.from(await (await ota.fetch(operation, first)).arrayBuffer()),
  )));
  const pending = ota.apply(first, sha256, downloaded);
  downloaded.fill(0);
  assert.equal(await pending, data.receipt);
  assert.equal(data.starts.length, 1);
  assert.equal(data.starts[0], data.verified[0]);
  assert(Object.isFrozen(data.starts[0]));
  assert.equal(data.starts[0].sha256, sha256);
  assert.equal(data.starts[0].bytes, bytes);
  assert.deepEqual(Buffer.from(await data.starts[0].zip.arrayBuffer()), zip);
});

test("stopped, revoked, expired, rotated and unavailable deny all operations and emit safe receipts", async () => {
  const data = fixture();
  const ota = await createFirstUnitOta(data.options);
  const active = { ...first, state: "active", expiresAt: Date.now() + 60_000 };
  for (const [grant, reason] of [
    [{ ...active, state: "stopped" }, "stopped"],
    [{ ...active, state: "revoked" }, "revoked"],
    [{ ...active, expiresAt: Date.now() - 1 }, "expired"],
    [{ ...active, generation: 3 }, "enrollment-mismatch"],
    [undefined, "authorization-unavailable"],
    [new Error("internal lookup detail"), "authorization-unavailable"],
  ]) {
    data.setGrant(grant);
    for (const operation of operations) assert.equal((await ota.fetch(operation, first)).status, 403);
    assert.deepEqual(await ota.apply(first, sha256, zip), { status: "denied", reason });
  }
  assert.equal(data.starts.length, 0);
});

test("stop during package verification denies at apply start with zero handoffs", async () => {
  const data = fixture();
  let completeVerification;
  let enterVerification;
  const verifying = new Promise(resolve => { enterVerification = resolve; });
  data.options.verifyPackage = () => {
    enterVerification();
    return new Promise(resolve => { completeVerification = resolve; });
  };
  const ota = await createFirstUnitOta(data.options);
  const acquired = await (await ota.fetch(request(zipUrl), first)).blob();
  const applying = ota.apply(first, sha256, acquired);
  await verifying;
  data.setGrant({ state: "stopped" });
  completeVerification(true);
  assert.deepEqual(await applying, { status: "denied", reason: "stopped" });
  assert.equal(data.starts.length, 0);
});

test("unsigned/tampered release pins and invalid ZIP signatures, lengths or digests fail closed", async () => {
  const data = fixture();
  const tampered = signedPin();
  tampered.signature[0] ^= 0xff;
  await assert.rejects(createFirstUnitOta({ ...data.options, signedManifest: tampered }));
  for (const pin of [{ bytes: bytes + 1, sha256 }, { bytes, sha256: "0".repeat(64) }]) {
    await assert.rejects(createFirstUnitOta({ ...data.options, signedManifest: signedPin(pin) }), /signed pin/);
  }
  const ota = await createFirstUnitOta({ ...data.options, verifyPackage: () => false });
  const wrongBytes = Buffer.from(zip);
  wrongBytes[0] ^= 0xff;
  for (const candidate of [zip, zip.subarray(1), wrongBytes]) {
    assert.deepEqual(await ota.apply(first, sha256, candidate), {
      status: "denied", reason: "verification-failed",
    });
  }
  assert.equal(data.starts.length, 0);
});
