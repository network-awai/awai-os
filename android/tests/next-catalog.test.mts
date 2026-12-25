import test from "node:test";
import assert from "node:assert/strict";
import { expiry, nextCatalog, nextPins, type ApkFacts, type Catalog, type Pins } from "../next-catalog.mts";

const h = (c: string): string => c.repeat(64);
const entry = (id: string, versionCode: number) => ({ id, name: id, versionCode, versionName: "0.1.0", artifacts: [
  { platform: "android", runtime: "android", kind: "apk", asset: `packages/${id.split(".").pop()}.apk`, bytes: 10, sha256: h("a"), signerSha256: h("5") },
  { platform: "nixos", runtime: "browser", kind: "bundled-web", asset: "bundled:x", bytes: 1, sha256: h("b") }] });
const base: Catalog = { schema: "itonami.store.bundled.v1", revision: 7, expiresAt: 1, apps: [entry("network.awai.one", 1000), entry("network.awai.two", 1000)] };
const apk: ApkFacts = { package: "network.awai.one", versionCode: 2000, versionName: "0.2.0", abis: ["arm64-v8a", "x86_64"], signers: [h("5")], debuggable: false, bytes: 20, sha256: h("c") };
const make = (over: Partial<ApkFacts> = {}, id = "network.awai.one") => nextCatalog(base, 8, new Map([[id, { ...apk, ...over }]]), 1000, "Awai Network LLC");

test("the named app gets its new APK; everything else is carried forward, with the one publisher name", () => {
  const c = make();
  assert.deepEqual([c.revision, c.expiresAt], [8, 1000 + 30 * 86_400]);
  assert.deepEqual(c.apps[1], { ...base.apps[1], publisher: "Awai Network LLC" });
  assert.equal(c.apps[0]!.publisher, "Awai Network LLC");
  assert.throws(() => nextCatalog(base, 8, new Map([["network.awai.one", apk]]), 1, " "), /no publisher name/);
  assert.deepEqual([c.apps[0]!.versionCode, c.apps[0]!.versionName, c.apps[0]!.artifacts[0]!.sha256, c.apps[0]!.artifacts[0]!.bytes], [2000, "0.2.0", h("c"), 20]);
  assert.deepEqual(c.apps[0]!.artifacts[1], base.apps[0]!.artifacts[1]);
});

test("refused: an app installed Stores do not know, an older or equal version, another signer, a debug build, a missing ABI, a skipped revision", () => {
  assert.throws(() => make({ package: "network.awai.memo" }, "network.awai.memo"), /installed Stores would refuse the whole catalog/);
  assert.throws(() => make({ package: "network.awai.two" }), /the APK is network\.awai\.two/);
  assert.throws(() => make({ versionCode: 1000 }), /not above 1000/);
  assert.throws(() => make({ signers: [h("6")] }), /not the published/);
  assert.throws(() => make({ debuggable: true }), /debuggable/);
  assert.throws(() => make({ abis: ["arm64-v8a"] }), /no code for x86_64/);
  assert.throws(() => nextCatalog(base, 9, new Map([["network.awai.one", apk]]), 1, "Awai Network LLC"), /revision must be 8/);
});

test("pins: every file is read from the one new commit, with the digest it had", () => {
  const old: Pins = { revision: "1".repeat(40), catalog: { url: "x", sha256: h("0"), maxBytes: 1 }, apks: Object.fromEntries(base.apps.map((e) =>
    [e.id, { url: `https://raw.githubusercontent.com/network-awai/awai-os/${"1".repeat(40)}/store/distribution/old/${e.id}.apk`, sha256: h("a"), maxBytes: 10 }])) };
  const commit = "2".repeat(40), envelope = new TextEncoder().encode("{}");
  const p = nextPins(old, make(), envelope, "store/distribution/new", commit, new Set(["one.apk"]));
  assert.equal(p.apks["network.awai.one"]!.url, `https://raw.githubusercontent.com/network-awai/awai-os/${commit}/store/distribution/new/one.apk`);
  assert.equal(p.apks["network.awai.two"]!.url, `https://raw.githubusercontent.com/network-awai/awai-os/${commit}/store/distribution/old/network.awai.two.apk`);
  assert.deepEqual([p.apks["network.awai.one"]!.sha256, p.apks["network.awai.two"]!.sha256, p.catalog.maxBytes], [h("c"), h("a"), 2]);
  assert.throws(() => nextPins(old, make(), envelope, "store/distribution/new", commit, new Set()), /neither in/);
});

test("expiry: names what has to be renewed; a missing date counts as due", () => {
  const day = 86_400, all = { keys: 172 * day, catalog: 30 * day, pointer: 30 * day };
  assert.deepEqual(expiry(all, 0), { days: { keys: 172, catalog: 30, pointer: 30 }, renew: [] });
  assert.deepEqual(expiry({ ...all, keys: 29 * day, pointer: 6 * day }, 0).renew, ["keys", "pointer"]);
  assert.deepEqual(expiry({ ...all, catalog: Number.NaN }, 0).renew, ["catalog"]);
});
