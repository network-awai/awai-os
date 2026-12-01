import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import authority from "../src/first-unit-authority.js";
import worker from "../src/worker.js";

const origin = "https://ota-private.example.invalid";
const zip = Buffer.from("504b0506000000000000000000000000000000000000", "hex");
const sha256 = createHash("sha256").update(zip).digest("hex");
const fingerprint = "a".repeat(64);
const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("../migrations/first-unit/0001_grants.sql", import.meta.url), "utf8"));
const fields = [origin, "fixture-pc", "fixture-build", sha256];
const pin = { device: fields[1], installedBuild: fields[2], sha256, key: "private/ota.zip", version: "fixture", bytes: zip.length };
let primaryReads = 0;
let objectReads = 0;
let onRead = () => {};
let cancelled = 0;
const stop = db.prepare(readFileSync(new URL("../operators/stop-first-unit.sql", import.meta.url), "utf8"));
const stopGrant = (generation = 1) =>
  stop.get(...fields, fingerprint, "fixture-first", generation);
const env = {
  FIRST_UNIT_ORIGIN: origin,
  FIRST_UNIT_ARTIFACT: JSON.stringify(pin),
  FIRST_UNIT_POLICY: {
    withSession(mode) {
      assert.equal(mode, "first-primary");
      primaryReads++;
      return {
        prepare: sql => ({ bind: (...values) => ({ first: () => db.prepare(sql).get(...values) }) }),
      };
    },
  },
  FIRST_UNIT_AUTHORITY: {
    fetch: (url, init) => authority.fetch(new Request(url, init), env),
  },
  FIRST_UNIT_BUCKET: {
    head: () => { objectReads++; return { size: zip.length, version: pin.version }; },
    get: (_, { range } = {}) => {
      objectReads++;
      const data = range ? zip.subarray(range.offset, range.offset + range.length) : zip;
      onRead();
      const body = new ReadableStream({
        pull(controller) { controller.enqueue(data); controller.close(); },
        cancel() { cancelled++; },
      }, { highWaterMark: 0 });
      return { size: zip.length, version: pin.version, range, body };
    },
  },
};

const listing = `${origin}/v1/pc/first-unit/fixture-pc/fixture-build/builds.json`;
const archive = new URL(`${sha256}.zip`, listing);
const operations = [
  [listing, {}, 200],
  [archive, { method: "HEAD" }, 200],
  [archive, {}, 200],
  [archive, { headers: { Range: "bytes=0-3" } }, 206],
  [archive, { headers: { Range: "bytes=4-", "If-Range": `"${sha256}"` } }, 206],
];
function request(url, init, credential) {
  const incoming = new Request(url, init);
  if (credential) Object.defineProperty(incoming, "cf", { value: { tlsClientAuth: {
    certPresented: "1", certVerified: "SUCCESS", certRevoked: "0", certFingerprintSHA256: credential,
  } } });
  return worker.fetch(incoming, env);
}

for (const [url, init] of operations) assert.equal((await request(url, init, fingerprint)).status, 403);
assert.equal(objectReads, 0);
db.prepare("INSERT INTO first_unit_grants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
  ...fields, fingerprint, "fixture-first", 1, Date.now() + 60_000, "active");
for (const [url, init, expected] of operations) assert.equal((await request(url, init, fingerprint.toUpperCase())).status, expected);
assert.equal(objectReads, operations.length);
for (const [url, init] of operations) assert.equal((await request(url, init, "b".repeat(64))).status, 403);
assert.equal((await request(archive, { headers: { "Cf-Client-Cert-Sha256": fingerprint } })).status, 403);
assert.equal(objectReads, operations.length);
assert.equal(stopGrant(2), undefined);
assert.equal((await authority.fetch(new Request("https://authority.internal/first-unit", {
  method: "PATCH", body: JSON.stringify({ state: "stopped" }),
}), env)).status, 404);
assert.deepEqual({ ...stopGrant() }, { generation: 1, state: "stopped" });
assert.equal(stopGrant(), undefined);
for (const [url, init] of operations) assert.equal((await request(url, init, fingerprint)).status, 403);
assert.equal(objectReads, operations.length);
db.exec("UPDATE first_unit_grants SET state = 'revoked'");
for (const [url, init] of operations) assert.equal((await request(url, init, fingerprint)).status, 403);
db.prepare("UPDATE first_unit_grants SET state = 'active', expires_at = ?").run(Date.now() - 1000);
assert.equal((await request(archive, {}, fingerprint)).status, 403);
db.prepare("UPDATE first_unit_grants SET expires_at = ?").run(Date.now() + 60_000);
onRead = () => assert.deepEqual({ ...stopGrant() }, { generation: 1, state: "stopped" });
const stoppedWhileReading = await request(archive, operations.at(-1)[1], fingerprint);
assert.equal(stoppedWhileReading.status, 403);
assert.equal(stoppedWhileReading.body, null);
assert.equal(cancelled, 1);
db.close();
assert.equal((await request(archive, {}, fingerprint)).status, 403);
assert.equal(objectReads, operations.length + 1);
assert(primaryReads >= 20);
assert.equal((await authority.fetch(new Request("https://ota-private.example.invalid/first-unit", { method: "POST" }), env)).status, 404);
console.log("PASS schema, uncached primary reads, exact certificate, HEAD/GET/Range, conditional stop, stop/read race, revocation, expiry, DB failure, external URL rejection");
