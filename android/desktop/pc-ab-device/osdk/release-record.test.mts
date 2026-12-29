import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assessRelease, checkRecords, criteriaResults, main, readRecords, releaseTag, repoContext, requirePublishable, type ReleaseContext, type ReleaseRecord } from "./release-record.mts";
import type { ShipProfile, Value } from "./ship-os.mts";
import { PILOT } from "./sign-publish.mts";

const base = repoContext();
const real = readRecords().find((r) => r.record.tag === "awai-meiji-1796450147")!.record;
const ARM_BUILD = "1796450160";

/** A second target whose profile has the same criteria as the 7735HS, measured as given. */
function withArm(values: (id: string) => Value | undefined): { ctx: ReleaseContext; record: ReleaseRecord } {
  const pc = base.profile("7735hs");
  const measurements = Object.fromEntries(pc.criteria.flatMap((c) => {
    const value = values(c.id);
    return value ? [[c.id, { value, at: "2026-12-29T00:00:00Z", source: "test" }]] : [];
  }));
  const arm: ShipProfile = { ...pc, profileId: "arm64-test", candidates: [{ build: ARM_BUILD, label: "test", measurements }] };
  const target = { ...base.products.targets[0], id: "arm64-test", arch: "arm64", abi: "arm64-v8a", pcHardware: false };
  const ctx: ReleaseContext = { ...base, products: { ...base.products, targets: [...base.products.targets, target] }, profile: (id) => (id === "arm64-test" ? arm : base.profile(id)) };
  const record = structuredClone(real);
  record.targets.push({ id: "arm64-test", build: ARM_BUILD, criteria: criteriaResults(arm, ARM_BUILD),
    artifacts: real.targets[0].artifacts.map(({ from: _f, ...a }) => ({ ...a, name: a.name.replace("7735hs-", "arm64-test-") })) });
  record.tag = releaseTag(record.codename, record.targets.map((t) => t.build));
  return { ctx, record };
}

test("the recorded 7735HS build is publishable, with its three artifacts and eight results", () => {
  const v = requirePublishable(real);
  assert.deepEqual(v.targets.map((t) => [t.id, t.passed, t.required]), [["7735hs", 8, 8]]);
});

test("a release with two targets needs every required criterion of both", () => {
  const all = withArm(() => "pass");
  assert.deepEqual(assessRelease(all.record, all.ctx).reasons, []);
  assert.equal(all.record.tag, `awai-meiji-${ARM_BUILD}`);
  for (const { id } of base.profile("7735hs").criteria) {
    for (const value of ["fail", "unknown", undefined] as const) {
      const { ctx, record } = withArm((c) => (c === id ? value : "pass"));
      const v = assessRelease(record, ctx);
      assert.equal(v.publishable, false, `${id} ${value}`);
      assert.deepEqual(v.reasons, [`arm64-test: ${id} ${value === "fail" ? "failed" : "is unknown"}`]);
      assert.throws(() => requirePublishable(record, ctx), /not publishable/);
    }
  }
});

test("a build nobody measured is unknown, not publishable", () => {
  const record = structuredClone(real);
  record.targets[0].build = "1796459999";
  record.tag = "awai-meiji-1796459999";
  const v = assessRelease(record, base);
  assert.equal(v.publishable, false);
  assert.equal(v.targets[0].verdict, "unknown");
});

test("a record cannot claim a result its ship profile does not have", () => {
  const { ctx, record } = withArm((id) => (id === "avb-ab" ? "unknown" : "pass"));
  record.targets[1].criteria["avb-ab"] = "pass";
  assert.match(assessRelease(record, ctx).reasons.join(), /records avb-ab as pass, the ship profile has unknown/);
  assert.match(checkRecords([{ file: `${record.tag}.json`, record }], ctx).join(), /records avb-ab as pass/);
});

test("missing artifacts, digests, targets and wrong tags are refused", () => {
  const broken = (change: (r: ReleaseRecord) => void): string => {
    const r = structuredClone(real);
    change(r);
    const v = assessRelease(r, base);
    assert.equal(v.publishable, false);
    return v.reasons.join();
  };
  assert.match(broken((r) => { r.targets = []; }), /declares no target/);
  assert.match(broken((r) => { r.targets[0].artifacts.pop(); }), /no ota-manifest-signature artifact/);
  assert.match(broken((r) => { r.targets[0].artifacts[0].sha256 = ""; }), /no SHA-256/);
  assert.match(broken((r) => { r.targets[0].artifacts[0].name = "ota.zip"; }), /must start with 7735hs-/);
  assert.match(broken((r) => { r.targets[0].id = "other"; }), /not a target/);
  assert.match(broken((r) => { r.targets.push(r.targets[0]); }), /declared twice/);
  assert.match(broken((r) => { r.tag = "awai-meiji-7735hs-1796450147-os-ota"; }), /tag must be awai-meiji-1796450147/);
  assert.match(broken((r) => { r.state = "withdrawn"; }), /withdrawn/);
});

test("the common tag and the per-model tags of installed units cannot be taken for each other", () => {
  assert.doesNotMatch(real.tag, PILOT.tag);
  for (const a of real.targets[0].artifacts) assert.match(a.from!.tag, PILOT.tag);
});

test("the per-PR check lets a draft wait but not a published record that does not pass", () => {
  const { ctx, record } = withArm((id) => (id === "boots-on-fleet-unit" ? undefined : "pass"));
  const file = `${record.tag}.json`;
  assert.deepEqual(checkRecords([{ file, record }], ctx), []);
  assert.match(checkRecords([{ file, record: { ...record, state: "published" } }], ctx).join(), /boots-on-fleet-unit is unknown/);
});

test("dry-run publishes nothing and fails on a build that does not pass", () => {
  const out: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "release-record-"));
  const run = (r: ReleaseRecord): number => {
    const file = join(dir, "r.json");
    writeFileSync(file, JSON.stringify(r));
    out.length = 0;
    return main(["dry-run", "--in", file], (s) => out.push(s));
  };
  assert.equal(run(real), 0);
  const plan = JSON.parse(out[0]);
  assert.deepEqual([plan.dryRun, plan.tagCreated, plan.wouldPublish.tag, plan.wouldPublish.assets.length], [true, false, real.tag, 3]);
  const next = structuredClone(real);
  next.targets[0].build = "1796450144";
  next.tag = "awai-meiji-1796450144";
  next.targets[0].criteria = criteriaResults(base.profile("7735hs"), "1796450144");
  assert.equal(run(next), 1);
  assert.equal(JSON.parse(out[0]).wouldPublish, null);
});
