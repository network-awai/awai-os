import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AWAI_4808_DECISION, computeInputsDigest, computeTotals } from "./common-release-decision.mts";
import { assess, loadShipProfile, measured, offerable, rank, resolveProfile, validate, type ShipCommon, type ShipProfile, type TargetProfile, type Value } from "./ship-os.mts";

const PROFILE_7735HS = fileURLToPath(new URL("./ship-os-7735hs.json", import.meta.url));
const readJson = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const at = "2026-12-08T00:00:00Z";
const profile = (vals: Record<string, Record<string, Value>>, optional: string[] = []): ShipProfile => ({
  profileId: "p", issueKey: "X-1", device: "d", platformConstraints: [],
  criteria: ["a", "b", "c"].map(id => ({ id, label: id, required: !optional.includes(id), probe: "", basis: "" })),
  candidates: Object.entries(vals).map(([build, ms]) => ({
    build, label: build,
    measurements: Object.fromEntries(Object.entries(ms).map(([k, value]) => [k, { value, at, source: value === "unknown" ? "" : "s" }])),
  })),
});

test("ships only when every required criterion is measured pass", () => {
  const p = profile({ good: { a: "pass", b: "pass", c: "pass" } });
  assert.equal(assess(p, p.candidates[0]).verdict, "ship");
});

test("unknown is never counted as pass", () => {
  const p = profile({ k: { a: "pass", b: "unknown", c: "pass" } });
  const a = assess(p, p.candidates[0]);
  assert.equal(a.verdict, "unknown");
  assert.deepEqual(a.unknown, ["b"]);
});

test("a missing measurement is unknown, and any failure means not-ship", () => {
  const p = profile({ k: { a: "pass", c: "fail" } });
  const a = assess(p, p.candidates[0]);
  assert.equal(a.verdict, "not-ship");
  assert.deepEqual(a.failed, ["c"]);
  assert.deepEqual(a.unknown, ["b"]);
});

test("optional criteria do not block shipping", () => {
  const p = profile({ k: { a: "pass", b: "pass", c: "fail" } }, ["c"]);
  assert.equal(assess(p, p.candidates[0]).verdict, "ship");
});

test("rank puts the fewest failures first, then the fewest unknowns", () => {
  const p = profile({ x: { a: "fail", b: "pass", c: "pass" }, y: { a: "pass", b: "unknown", c: "unknown" }, z: { a: "pass", b: "pass", c: "unknown" } });
  assert.deepEqual(rank(p).map(a => a.build), ["z", "y", "x"]);
});

test("a measured value needs its source, and criteria must exist", () => {
  const p = profile({ k: { a: "pass" } });
  p.candidates[0].measurements.a.source = "";
  assert.throws(() => validate(p), /needs its source/);
  const q = profile({ k: { zz: "pass" } as Record<string, Value> });
  assert.throws(() => validate(q), /unknown criterion zz/);
});

test("a later measurement counts and the first one stays; its date must be later", () => {
  const p = profile({ k: { a: "pass", b: "pass", c: "pass" } }), k = p.candidates[0];
  k.later = [{ criterion: "a", value: "fail", at: "2026-12-31T00:00:00Z", source: "s" }];
  validate(p);
  assert.deepEqual(assess(p, k).failed, ["a"]);
  assert.equal(k.measurements.a.value, "pass");
  k.later.push({ ...k.later[0], value: "pass" });
  assert.throws(() => validate(p), /needs a later date/);
  k.later = [{ criterion: "zz", value: "fail", at: "2026-12-31T00:00:00Z", source: "s" }];
  assert.throws(() => validate(p), /unknown criterion zz/);
});

test("a criterion that asks for signers passes only with a complete reading without a public or unread one", () => {
  const p = profile({ k: { a: "pass", b: "pass", c: "pass" } }), k = p.candidates[0], m = k.measurements.a;
  p.criteria[0].evidence = "signers";
  assert.deepEqual(assess(p, k).unknown, ["a"]);
  m.signers = { targetFilesSha256: "a".repeat(64), packages: 200, publicAosp: [], unread: [] };
  assert.equal(rank(p)[0].verdict, "ship");
  m.signers.publicAosp = ["SYSTEM/app/X/X.apk"];
  assert.throws(() => validate(p), /a pass with 1 public/);
  m.value = "fail";
  assert.deepEqual(rank(p)[0].failed, ["a"]);
  m.signers = { ...m.signers, packages: 0 };
  assert.throws(() => validate(p), /incomplete signer evidence/);
  const common: ShipCommon = { schema: "awai.ship-common.v1", issueKey: "X-1", note: "", criteria: [p.criteria[0]] };
  const own = { id: "a2", label: "", required: true, probe: "", basis: "", specializes: "a" };
  assert.equal(resolveProfile({ ...p, targetId: "t", commonCriteria: "c.json", restated: {}, criteria: [own] }, common).criteria[0].evidence, "signers");
});

test("the customer index may keep the builds it offered before the signers were read, only for that criterion", () => {
  const p = loadShipProfile(PROFILE_7735HS);
  assert.deepEqual(rank(p).filter(offerable).map(a => a.build).sort(), ["1796450145", "1796450146", "1796450147"]);
  p.candidates.find(k => k.build === "1796450147")!.measurements["avb-ab"].value = "fail";
  assert.deepEqual(rank(p).filter(offerable).map(a => a.build).sort(), ["1796450145", "1796450146"]);
  assert.equal(offerable(undefined), false);
});

test("the 7735HS profile: no build ships since the signers are read; RC 147 and RC 149 have public test keys (AWAI-4890)", () => {
  const p = loadShipProfile(PROFILE_7735HS);
  const r = rank(p);
  assert.deepEqual(r.filter(a => a.verdict === "ship"), []);
  for (const [build, count] of [["1796450147", 22], ["1796450149", 23]] as const) {
    const k = p.candidates.find(x => x.build === build)!, m = measured(p, k, "user-release-keys")!;
    assert.equal(k.measurements["user-release-keys"].value, "pass", "the first record stays");
    assert.deepEqual([m.value, m.signers!.publicAosp.length], ["fail", count]);
    assert.ok(m.source.includes(m.signers!.targetFilesSha256.slice(0, 8)));
  }
  const of = (build: string) => { const { passed, failed, unknown } = r.find(a => a.build === build)!; return { passed, failed, unknown }; };
  assert.deepEqual(of("1796450147"), { passed: 7, failed: ["user-release-keys"], unknown: [] });
  for (const build of ["1796450145", "1796450146"]) assert.deepEqual(of(build), { passed: 7, failed: [], unknown: ["user-release-keys"] });
  const c143 = r.find(a => a.build === "1796450143")!;
  assert.deepEqual(c143.failed, []);
  assert.deepEqual(c143.unknown, ["user-release-keys", "ota-from-installed"]);
  assert.equal(c143.passed, 6);
  const c132 = r.find(a => a.build === "1796450132")!;
  assert.deepEqual(c132.failed, ["data-full-disk"]);
  assert.deepEqual(c132.unknown, ["user-release-keys", "ota-from-installed"]);
  const c144 = r.find(a => a.build === "1796450144")!;
  assert.equal(c144.verdict, "not-ship");
  assert.equal(c144.passed, 6);
  assert.deepEqual(c144.failed, ["ota-from-installed"]);
  assert.deepEqual(c144.unknown, ["user-release-keys"]);
  const open = ["product-signed-ota", "boots-on-fleet-unit", "ota-from-installed", "data-full-disk"];
  assert.deepEqual(of("1796450148"), { passed: 3, failed: [], unknown: ["user-release-keys", ...open] });
  assert.deepEqual(of("1796450149"), { passed: 3, failed: ["user-release-keys"], unknown: open });
});

test("the split keeps the 7735HS bar: same criteria, and the same assessment for every recorded build", () => {
  const before: ShipProfile = { ...readJson("./ship-os-7735hs.json"), ...readJson("./ship-os-7735hs.criteria-baseline.json") };
  delete (before as Partial<TargetProfile>).commonCriteria;
  const after = loadShipProfile(PROFILE_7735HS);
  assert.deepEqual(after.criteria.map(({ common: _c, ...c }) => c), before.criteria);
  assert.ok(after.candidates.length >= 11);
  assert.deepEqual(rank(after), rank(before));
});

test("only the boot criterion of 7735HS names its hardware; the rest is the common bar", () => {
  const t: TargetProfile = readJson("./ship-os-7735hs.json");
  assert.deepEqual(t.criteria.map(c => [c.id, c.specializes]), [["boots-on-fleet-unit", "boots-on-target"]]);
  const common: ShipCommon = readJson("./ship-common.json");
  assert.doesNotMatch(JSON.stringify(common.criteria), /TPM|GBL|609|LBA|Comet/);
  assert.deepEqual(loadShipProfile(PROFILE_7735HS).criteria.map(c => c.common), common.criteria.map(c => c.id));
});

test("a target cannot drop a common criterion, make it optional or skip the common file", () => {
  const common: ShipCommon = { schema: "awai.ship-common.v1", issueKey: "X-1", note: "", criteria: ["a", "b"].map(id => ({ id, label: id, required: true, probe: "", basis: "" })) };
  const target = (over: Partial<TargetProfile>): TargetProfile => ({
    profileId: "t", targetId: "t", issueKey: "X-1", device: "d", commonCriteria: "c.json", restated: {}, criteria: [], candidates: [{ build: "1", label: "1", measurements: {} }], platformConstraints: [], ...over,
  });
  const own = (id: string, more = {}) => ({ id, label: id, required: true, probe: "", basis: "", ...more });
  const bare = resolveProfile(target({}), common);
  assert.deepEqual(rank(bare)[0].unknown, ["a", "b"]);
  assert.equal(rank(bare)[0].verdict, "unknown");
  assert.deepEqual(resolveProfile(target({ criteria: [own("x"), own("b2", { specializes: "b" })] }), common).criteria.map(c => c.id), ["a", "b2", "x"]);
  assert.throws(() => resolveProfile(target({ restated: { a: { required: false } as object } }), common), /cannot restate required/);
  assert.throws(() => resolveProfile(target({ restated: { z: { label: "z" } } }), common), /unknown common criterion z/);
  assert.throws(() => resolveProfile(target({ criteria: [own("a")] }), common), /restate it instead/);
  assert.throws(() => resolveProfile(target({ criteria: [own("a2", { specializes: "a", required: false })] }), common), /must stay required/);
  assert.throws(() => resolveProfile(target({ criteria: [own("a2", { specializes: "a" }), own("a3", { specializes: "a" })] }), common), /replaced twice/);
  assert.throws(() => rank(target({}) as unknown as ShipProfile), /not resolved/);
});

test("the AWAI-4808 DesignDecision recomputes to its recorded totals, winner and digest", () => {
  const d = AWAI_4808_DECISION, totals = computeTotals(d.input);
  assert.equal(computeInputsDigest(d.input), d.expectedInputsDigest);
  assert.deepEqual(totals, d.expectedTotals);
  const [first, second] = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  assert.equal(first[0], d.expectedWinner);
  assert.ok(first[1] > second[1]);
});
