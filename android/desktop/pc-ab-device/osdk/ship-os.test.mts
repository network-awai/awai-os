import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assess, rank, validate, type ShipProfile, type Value } from "./ship-os.mts";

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

test("the 7735HS profile: RC 147, RC 146 and RC 145 reach 8/8 ship (pilot only for 147), RC 143 is 7/8, RC 144 is not-ship", () => {
  const p: ShipProfile = JSON.parse(readFileSync(new URL("./ship-os-7735hs.json", import.meta.url), "utf8"));
  const r = rank(p);
  assert.deepEqual(r.filter(a => a.verdict === "ship").map(a => a.build), ["1796450147", "1796450146", "1796450145"]);
  assert.equal(r[0].build, "1796450147");
  assert.equal(r[0].passed, 8);
  assert.deepEqual(r[0].failed, []);
  assert.deepEqual(r[0].unknown, []);
  const c146 = r.find(a => a.build === "1796450146")!;
  assert.equal(c146.verdict, "ship");
  assert.equal(c146.passed, 8);
  assert.deepEqual(c146.failed, []);
  assert.deepEqual(c146.unknown, []);
  const c145 = r.find(a => a.build === "1796450145")!;
  assert.equal(c145.verdict, "ship");
  assert.equal(c145.passed, 8);
  assert.deepEqual(c145.failed, []);
  assert.deepEqual(c145.unknown, []);
  const c143 = r.find(a => a.build === "1796450143")!;
  assert.deepEqual(c143.failed, []);
  assert.deepEqual(c143.unknown, ["ota-from-installed"]);
  assert.equal(c143.passed, 7);
  const c132 = r.find(a => a.build === "1796450132")!;
  assert.deepEqual(c132.failed, ["data-full-disk"]);
  assert.deepEqual(c132.unknown, ["ota-from-installed"]);
  const c144 = r.find(a => a.build === "1796450144")!;
  assert.equal(c144.verdict, "not-ship");
  assert.equal(c144.passed, 7);
  assert.deepEqual(c144.failed, ["ota-from-installed"]);
  assert.deepEqual(c144.unknown, []);
  const c148 = r.find(a => a.build === "1796450148")!;
  assert.equal(c148.verdict, "unknown");
  assert.equal(c148.passed, 4);
  assert.deepEqual(c148.failed, []);
  assert.deepEqual(c148.unknown, ["product-signed-ota", "boots-on-fleet-unit", "ota-from-installed", "data-full-disk"]);
  const c149 = r.find(a => a.build === "1796450149")!;
  assert.equal(c149.verdict, "unknown");
  assert.equal(c149.passed, 4);
  assert.deepEqual(c149.failed, []);
  assert.deepEqual(c149.unknown, ["product-signed-ota", "boots-on-fleet-unit", "ota-from-installed", "data-full-disk"]);
});
