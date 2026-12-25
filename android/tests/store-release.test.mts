// Every Store release from r116 on, and whatever store/latest publishes (AWAI-4687). A new release needs no new test file.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { authentic, verifyKeyList } from "../client/key-list.js";
import { ageClasses, CHECKED_FILE, readChecked, unprovenUpdates, withAgeClass, type Artifact, type Catalog, type Entry } from "../next-catalog.mts";

const root = resolve(import.meta.dirname, "../.."), dist = join(root, "store/distribution"), latest = join(root, "store/latest");
const now = Math.floor(Date.now() / 1000);
const read = (p: string): Buffer => readFileSync(p);
const json = (p: string): any => JSON.parse(readFileSync(p, "utf8"));
const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const enc = (s: string) => new TextEncoder().encode(s), b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const apkOf = (e: Entry): Artifact => e.artifacts.find((a) => a.kind === "apk")!;
const keys = () => { const env = json(join(latest, "keys-envelope.json")); return verifyKeyList(enc(env.raw), b64(env.signature), new Uint8Array(read(join(root, "store/keys/store-root.der"))), now, 0); };
const ageless = ({ minimumAge: _, ...e }: Entry) => e;
const releases = new Map(readdirSync(dist).flatMap((d) => readdirSync(join(dist, d)).flatMap((f) => {
  const m = /^catalog-rev(\d+)-raw\.json$/.exec(f); return m ? [[Number(m[1]), { dir: join(dist, d), file: join(dist, d, f) }] as const] : []; })));

for (const [revision, { dir, file }] of releases) if (revision >= 116) test(`r${revision}: signed by a listed catalog key; only its own APKs differ from r${revision - 1}`, async () => {
  const env = json(join(dir, "catalog-envelope.json")), catalog: Catalog = json(file), before: Catalog = json(releases.get(revision - 1)!.file);
  assert.equal(env.raw, readFileSync(file, "utf8"));
  assert.equal(await authentic(await keys(), "catalog", enc(env.raw), b64(env.signature)), true);
  assert.equal(await authentic(await keys(), "catalog", enc(env.raw.replace(`"revision":${revision}`, `"revision":${revision + 1}`)), b64(env.signature)), false);
  assert.equal(catalog.revision, revision);
  assert.deepEqual(catalog.apps.map((e) => e.id), before.apps.map((e) => e.id), "installed Stores refuse a catalog with an app they do not know");
  // Up to r117 a carried entry kept the publisher name it once had; from r118 on there is one name (AWAI-3882).
  const { publisher } = json(join(root, "store/catalog-source/series-apps.json"));
  const carried = (e: Entry): Entry => (revision >= 118 ? { ...e, publisher } : e);
  const checked = existsSync(join(dir, CHECKED_FILE)) ? readChecked(join(dir, CHECKED_FILE)) : [];
  const own = new Set(readdirSync(dir).filter((f) => f.endsWith(".apk")));
  assert.ok(own.size > 0 || catalog.apps.some((e, i) => e.minimumAge !== before.apps[i]!.minimumAge), "a release changes an APK or an age class");
  catalog.apps.forEach((e, i) => {
    const old = before.apps[i]!, apk = apkOf(e), f = basename(apk.asset);
    if (!own.delete(f)) return assert.deepEqual(ageless(e), ageless(carried(old)), e.id);
    assert.deepEqual([apk.bytes, apk.sha256, apk.signerSha256], [read(join(dir, f)).length, sha256(read(join(dir, f))), apkOf(old).signerSha256], e.id);
    assert.equal(e.publisher, carried(old).publisher, e.id);
    assert.ok(e.versionCode > old.versionCode, e.id);
    assert.deepEqual(unprovenUpdates(e.id, apk.sha256, before, checked), [], `${e.id}: no app check over the published build found a person's files again (AWAI-4697)`);
  });
  assert.deepEqual([...own], [], "every APK of the directory is listed");
});

test("the newest catalog and Home use one table of age classes: every app has a row, and a stated class is the approved one", () => {
  const newest: Catalog = json(releases.get(Math.max(...releases.keys()))!.file), classes = ageClasses();
  for (const e of newest.apps) {
    const approved = withAgeClass(e, classes).minimumAge; // no row for this app and signer throws
    // A class approved after this release is stated by the next one; a class that is stated has to be approved.
    if (e.minimumAge !== undefined) assert.equal(e.minimumAge, approved, e.id);
  }
});

test("store/latest: the pointer is signed by a listed pointer key and pins files of this repository byte for byte", async () => {
  const env = json(join(latest, "pointer-envelope.json")), v = JSON.parse(env.raw);
  assert.equal(await authentic(await keys(), "pointer", enc(env.raw), b64(env.signature)), true);
  assert.equal(v.schema, "itonami.store.latest.v1");
  assert.ok(v.sequence >= 6);
  assert.ok(v.expiresAt - v.issuedAt <= 31 * 86400);
  assert.deepEqual(v.pins, json(join(root, "android/online-pins.dev.json")));
  const at = (url: string): string => {
    const m = /^\/network-awai\/awai-os\/([0-9a-f]{40})\/(store\/distribution\/[a-z0-9-]+\/[A-Za-z0-9._-]+)$/.exec(new URL(url).pathname);
    assert.ok(m && m[1] === v.pins.revision, url); return join(root, m[2]!); };
  const catalog = JSON.parse(json(at(v.pins.catalog.url)).raw) as Catalog;
  // Dates are not a failure here: the change that renews an expired catalog has to pass too. `next-catalog.mts expiry` watches them.
  assert.deepEqual(Object.keys(v.pins.apks).sort(), catalog.apps.map((e) => e.id).sort());
  for (const p of [v.pins.catalog, ...Object.values<any>(v.pins.apks)]) if (existsSync(at(p.url)) || process.env.CI)
    assert.deepEqual([sha256(read(at(p.url))), read(at(p.url)).length], [p.sha256, p.maxBytes], p.url);
  for (const e of catalog.apps) assert.equal(v.pins.apks[e.id].sha256, apkOf(e).sha256, e.id);
});
