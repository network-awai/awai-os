import test from "node:test";
import assert from "node:assert/strict";
import { expiry, nextCatalog, nextPins, withPublisher, type AgeClass, type ApkFacts, type Catalog, type Checked, type Pins } from "../next-catalog.mts";

const h = (c: string): string => c.repeat(64);
const entry = (id: string, versionCode: number) => ({ id, name: id, versionCode, versionName: "0.1.0", artifacts: [
  { platform: "android", runtime: "android", kind: "apk", asset: `packages/${id.split(".").pop()}.apk`, bytes: 10, sha256: h("a"), signerSha256: h("5") },
  { platform: "nixos", runtime: "browser", kind: "bundled-web", asset: "bundled:x", bytes: 1, sha256: h("b") }] });
const base: Catalog = { schema: "itonami.store.bundled.v1", revision: 7, expiresAt: 1, apps: [entry("network.awai.one", 1000), entry("network.awai.two", 1000)] };
const apk: ApkFacts = { package: "network.awai.one", versionCode: 2000, versionName: "0.2.0", abis: ["arm64-v8a", "x86_64"], signers: [h("5")], debuggable: false, bytes: 20, sha256: h("c") };
const classes: AgeClass[] = base.apps.map((e) => ({ package: e.id, signerSha256: h("5"), minimum: "13-17", approval: null }));
const make = (over: Partial<ApkFacts> = {}, id = "network.awai.one") => nextCatalog(base, 8, new Map([[id, { ...apk, ...over }]]), classes, 1000);

test("the named app gets its new APK; everything else is carried forward unchanged", () => {
  const c = make();
  assert.deepEqual([c.revision, c.expiresAt], [8, 1000 + 30 * 86_400]);
  assert.deepEqual(c.apps[1], base.apps[1]);
  assert.deepEqual([c.apps[0]!.versionCode, c.apps[0]!.versionName, c.apps[0]!.artifacts[0]!.sha256, c.apps[0]!.artifacts[0]!.bytes], [2000, "0.2.0", h("c"), 20]);
  assert.deepEqual(c.apps[0]!.artifacts[1], base.apps[0]!.artifacts[1]);
});

test("every app gets the one publisher name; without a name nothing is made", () => {
  assert.deepEqual(withPublisher(make(), "Awai Network LLC").apps, make().apps.map((e) => ({ ...e, publisher: "Awai Network LLC" })));
  for (const none of [undefined, "", " "]) assert.throws(() => withPublisher(make(), none), /no publisher name/);
});

test("refused: an app installed Stores do not know, an older or equal version, another signer, a debug build, a missing ABI, a skipped revision", () => {
  assert.throws(() => make({ package: "network.awai.memo" }, "network.awai.memo"), /installed Stores would refuse the whole catalog/);
  assert.throws(() => make({ package: "network.awai.two" }), /the APK is network\.awai\.two/);
  assert.throws(() => make({ versionCode: 1000 }), /not above 1000/);
  assert.throws(() => make({ signers: [h("6")] }), /not the published/);
  assert.throws(() => make({ debuggable: true }), /debuggable/);
  assert.throws(() => make({ abis: ["arm64-v8a"] }), /no code for x86_64/);
  assert.throws(() => nextCatalog(base, 9, new Map([["network.awai.one", apk]]), classes, 1), /revision must be 8/);
});

test("the age class comes from the table: approved is stated, waiting is left out, no row or another signer stops", () => {
  const approve = (i: number) => classes.map((c, j) => (i === j ? { ...c, approval: "https://linear.app/kotobalabs/issue/AWAI-181" } : c));
  const c = nextCatalog(base, 8, new Map(), approve(1), 1);
  assert.deepEqual(c.apps.map((e) => e.minimumAge), [undefined, "13-17"]);
  assert.deepEqual(nextCatalog({ ...c }, 9, new Map(), classes, 1).apps.map((e) => "minimumAge" in e), [false, false], "a withdrawn approval is withdrawn from the catalog");
  assert.throws(() => nextCatalog(base, 8, new Map(), classes, 1), /no age class that changed/);
  assert.throws(() => nextCatalog(base, 8, new Map([["network.awai.one", apk]]), classes.slice(0, 1), 1), /network\.awai\.two: no row/);
  assert.throws(() => nextCatalog(base, 8, new Map([["network.awai.one", apk]]), classes.map((x) => ({ ...x, signerSha256: h("6") })), 1), /no row for signer/);
});

test("Hozon and Drive: refused until an app check of this very APK found the files of the published builds again", () => {
  const drive = entry("network.awai.drive", 1000), hozon = entry("network.awai.hozon", 1000);
  drive.artifacts[0]!.sha256 = h("d");
  const store: Catalog = { ...base, apps: [drive, hozon] }, id = "network.awai.hozon", f = { ...apk, package: id };
  const ages: AgeClass[] = store.apps.map((e) => ({ package: e.id, signerSha256: h("5"), minimum: "13-17", approval: null }));
  const over = (pkg: string, sha: string, more: Partial<Checked> = {}): Checked =>
    ({ package: id, sha256: f.sha256, complete: true, carriedOver: true, dataFoundAgain: true, over: [{ package: pkg, sha256: sha, ok: true }], ...more });
  const from = (...checked: Checked[]) => () => nextCatalog(store, 8, new Map([[id, f]]), ages, 1, checked);
  const same = over(id, h("a")), old = over("network.awai.drive", h("d"));
  assert.throws(from(), /over the published network\.awai\.hozon, network\.awai\.drive;/);
  assert.throws(from(same), /over the published network\.awai\.drive;/);
  assert.equal(from(same, old)().apps[1]!.versionCode, 2000);
  // Another APK, another published build, an app that lost the files, and a result without the field do not count.
  const { carriedOver: _, ...silent } = same;
  for (const bad of [{ ...same, sha256: h("e") }, over(id, h("e")), over(id, h("a"), { carriedOver: false }), over(id, h("a"), { dataFoundAgain: false }), over(id, h("a"), { complete: false }), silent])
    assert.throws(from(bad, old), /over the published network\.awai\.hozon;/);
  assert.throws(() => nextCatalog(store, 8, new Map([["network.awai.drive", { ...apk, package: "network.awai.drive" }]]), ages, 1, [same, old]), /over the published network\.awai\.drive;/);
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

test("explicit expiresAt extends up to the key list end and rejects past or out-of-range values", () => {
  const keyEnd = 1812990060;
  const now = 1798872600;
  const renewed = nextCatalog({ ...base, expiresAt: now + 86_400 }, 8, new Map(), classes, now, [], keyEnd, keyEnd);
  assert.equal(renewed.expiresAt, keyEnd);
  assert.throws(() => nextCatalog(base, 8, new Map(), classes, now, [], keyEnd + 1, keyEnd), /not after the key list/);
  assert.throws(() => nextCatalog(base, 8, new Map(), classes, now, [], now, keyEnd), /must be in the future/);
  assert.throws(() => nextCatalog({ ...base, expiresAt: now + 86_400 }, 8, new Map(), classes, now, [], now + 86_400, keyEnd), /no age class that changed/);
});
