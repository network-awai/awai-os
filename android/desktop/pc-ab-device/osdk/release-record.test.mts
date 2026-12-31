import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assessRelease, checkRecords, criteriaResults, main, readRecords, releaseTag, repoContext, requirePublishable, type ReleaseContext, type ReleaseRecord } from "./release-record.mts";
import type { ShipProfile, Value } from "./ship-os.mts";
import { PILOT } from "./sign-publish.mts";

import { buildSourcePath, sourceInputs, type BuildSource, type SourceHistory } from "./build-source.mts";
import { AWAI_4866_DECISION, computeInputsDigest, computeTotals } from "./release-source-decision.mts";

const recorded = readRecords().find((r) => r.record.tag === "awai-meiji-1796450147")!.record;
/** Three commits on one line; the second changes only the notes, the third a patch of the 7735HS. */
const [C1, C2, C3] = ["1", "2", "3"].map((c) => c.repeat(40));
const history: SourceHistory = {
  text: (_c, p) => JSON.stringify({ projects: { x: { patches: p.includes("7735hs") ? [{ patch: "pc.patch" }] : [], files: [{ source: "common.rc" }] } }, notUsed: { "x.patch": _c } }),
  blobs: (c, paths) => new Map(paths.map((p) => [p, p === "pc.patch" && c === C3 ? "new" : "old"])),
  isAncestor: (a, b) => a <= b,
};
const built = (target: string, build: string, awaiOs: string | null, why?: string): BuildSource =>
  ({ schema: "awai.build-source.v1", target, build, awaiOs, why, inputsSha256: awaiOs ? sourceInputs(target, awaiOs, history) : undefined, targetFilesSha256: "b".repeat(64),
    signing: { signedTargetFilesSha256: "c".repeat(64), otaFullSha256: recorded.targets[0].artifacts.find((a) => a.role === "ota-full")!.sha256 } });
/** The repository's context with images that show their commit and with 1796450147 as if no package in it had a public key. */
const repo = repoContext();
const clean = structuredClone(repo.profile("7735hs")), k147 = clean.candidates.find((c) => c.build === "1796450147")!;
delete k147.later;
k147.measurements["user-release-keys"].signers = { targetFilesSha256: "a".repeat(64), packages: 200, publicAosp: [], unread: [] };
const base: ReleaseContext = { ...repo, history, source: (t, b) => built(t, b, C1), profile: (id) => (id === "7735hs" ? clean : repo.profile(id)) };
const real: ReleaseRecord = { ...recorded, targets: recorded.targets.map((t) => ({ ...t, awaiOs: C1 })) };
const ARM_BUILD = "1796450160";

/** A second target whose profile has the same criteria as the 7735HS, measured as given. */
function withArm(values: (id: string) => Value | undefined): { ctx: ReleaseContext; record: ReleaseRecord } {
  const pc = base.profile("7735hs");
  const measurements = Object.fromEntries(pc.criteria.flatMap((c) => {
    const value = values(c.id);
    return value ? [[c.id, { value, at: "2026-12-29T00:00:00Z", source: "test", ...(c.evidence ? { signers: k147.measurements[c.id].signers } : {}) }]] : [];
  }));
  const arm: ShipProfile = { ...pc, profileId: "arm64-test", candidates: [{ build: ARM_BUILD, label: "test", measurements }] };
  const target = { ...base.products.targets[0], id: "arm64-test", arch: "arm64", abi: "arm64-v8a", pcHardware: false };
  const ctx: ReleaseContext = { ...base, products: { ...base.products, targets: [...base.products.targets, target] }, profile: (id) => (id === "arm64-test" ? arm : base.profile(id)) };
  const record = structuredClone(real);
  record.targets.push({ id: "arm64-test", build: ARM_BUILD, awaiOs: C1, criteria: criteriaResults(arm, ARM_BUILD),
    artifacts: real.targets[0].artifacts.map(({ from: _f, ...a }) => ({ ...a, name: a.name.replace("7735hs-", "arm64-test-") })) });
  record.tag = releaseTag(record.codename, record.targets.map((t) => t.build));
  return { ctx, record };
}

test("the recorded 7735HS build with a shown source commit is publishable, with its three artifacts and eight results", () => {
  const v = requirePublishable(real, base);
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

test("the record of 1796450147 stays as it was written and cannot be published: its image has public test keys", () => {
  const ctx = { ...repo, history, source: base.source }, file = `${real.tag}.json`;
  assert.equal(recorded.targets[0].criteria["user-release-keys"], "pass");
  assert.ok(assessRelease(real, ctx).reasons.includes("7735hs: user-release-keys failed"));
  assert.throws(() => requirePublishable(real, ctx), /not publishable/);
  assert.deepEqual(checkRecords([{ file, record: real }], ctx), []);
  assert.match(checkRecords([{ file, record: { ...real, state: "published" } }], ctx).join(), /user-release-keys failed/);
  // A pass that was never measured is still refused in a draft.
  const other = structuredClone(real);
  other.targets[0].build = "1796450149";
  other.tag = releaseTag(other.codename, ["1796450149"]);
  assert.match(checkRecords([{ file: `${other.tag}.json`, record: other }], ctx).join(), /records data-full-disk as pass, the ship profile has unknown/);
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

test("target-files are never an artifact, under whatever role or name", () => {
  const as = (edit: (a: ReleaseRecord["targets"][0]["artifacts"][0]) => void, source = base.source) => { const r = structuredClone(real); edit(r.targets[0].artifacts[0]); return assessRelease(r, { ...base, source }).malformed.join(); };
  assert.equal(as(() => {}), "");
  assert.match(as((a) => { a.name = "7735hs-target_files-1.zip"; }), /target-files are never published/);
  assert.match(as((a) => { a.name = "7735hs-target-files.zip"; }), /target-files are never published/);
  assert.match(as(() => {}, (t, b) => ({ ...built(t, b, C1), targetFilesSha256: real.targets[0].artifacts[0].sha256 })), /target-files are never published/);
});

test("the update packages have to be the end of the chain that starts at the archive in the build record", () => {
  const as = (edit: (s: BuildSource) => void, change: (r: ReleaseRecord) => void = () => {}) => {
    const r = structuredClone(real); change(r);
    return assessRelease(r, { ...base, source: (t, b) => { const s = built(t, b, C1); edit(s); return s; } }).reasons.join();
  };
  assert.equal(as(() => {}), "");
  assert.match(as((s) => { delete s.signing; }), /nothing shows that the update packages/);
  assert.match(as((s) => { delete s.targetFilesSha256; }), /nothing shows that the update packages/);
  assert.match(as((s) => { s.signing!.otaFullSha256 = "d".repeat(64); }), /the ota-full was not made from the signed archive/);
  assert.match(as((s) => { s.signing!.signedTargetFilesSha256 = s.targetFilesSha256!; }), /no signed archive of its own/);
  const incremental = (r: ReleaseRecord) => { r.targets[0].artifacts.push({ role: "ota-incremental", name: "7735hs-incremental.zip", bytes: 1, sha256: "e".repeat(64) }); };
  assert.match(as(() => {}, incremental), /the ota-incremental was not made from the signed archive/);
  assert.equal(as((s) => { s.signing!.otaIncrementalSha256 = "e".repeat(64); }, incremental), "");
  assert.match(as((s) => { s.signing!.signedTargetFilesSha256 = real.targets[0].artifacts[0].sha256; }), /target-files are never published/);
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
  // Its source commit is not shown and its image has public test keys, so this record is a dry run only.
  assert.equal(run(recorded), 1);
  const plan = JSON.parse(out[0]);
  assert.deepEqual([plan.dryRun, plan.tagCreated, plan.wouldPublish], [true, false, null]);
  assert.deepEqual(plan.reasons.map((r: string) => r.split(":")[1]), [" user-release-keys failed", " records user-release-keys as pass, the ship profile has fail", " the awai-os commit of build 1796450147 is not shown",
    " nothing shows that the update packages of build 1796450147 were made from the archive in its build record"]);
  const next = structuredClone(recorded);
  next.targets[0].build = "1796450144";
  next.tag = "awai-meiji-1796450144";
  next.targets[0].criteria = criteriaResults(base.profile("7735hs"), "1796450144");
  assert.equal(run(next), 1);
  assert.equal(JSON.parse(out[0]).wouldPublish, null);
});

test("a target without a shown awai-os commit is not publishable, whatever its criteria", () => {
  const { ctx, record } = withArm(() => "pass"), verdict = (r: ReleaseRecord, source: ReleaseContext["source"]) => assessRelease(r, { ...ctx, source }).reasons;
  const hidden: ReleaseContext["source"] = (t, b) => (t === "arm64-test" ? built(t, b, null, "an incremental build") : built(t, b, C1));
  const told = structuredClone(record);
  told.targets[1].awaiOs = null;
  assert.deepEqual(verdict(told, hidden), [`arm64-test: the awai-os commit of build ${ARM_BUILD} is not shown: an incremental build`]);
  // The record cannot claim a commit that no build shows, also not in a draft.
  assert.match(verdict(record, hidden).join(), new RegExp(`records the awai-os commit ${C1}, ${buildSourcePath("arm64-test", ARM_BUILD)} has none`));
  assert.match(checkRecords([{ file: `${record.tag}.json`, record }], { ...ctx, source: hidden }).join(), /records the awai-os commit/);
  assert.match(verdict(record, (t, b) => (t === "arm64-test" ? undefined : built(t, b, C1))).join(), /does not exist/);
  assert.match(verdict(record, (t, b) => ({ ...built(t, b, C1), inputsSha256: "0" })).join(), /does not hold the source/);
});

test("two targets may come from different commits only while the source of each is the same at the newest one", () => {
  const { ctx, record } = withArm(() => "pass");
  const at = (pc: string, arm: string) => {
    record.targets[0].awaiOs = pc; record.targets[1].awaiOs = arm;
    return assessRelease(record, { ...ctx, source: (t, b) => built(t, b, t === "7735hs" ? pc : arm) }).reasons;
  };
  assert.deepEqual(at(C1, C2), []);
  assert.deepEqual(at(C3, C1), [], "the change is in the image of the target it concerns");
  assert.deepEqual(at(C1, C3), ["7735hs: its source changed between 11111111 and 33333333, which arm64-test is built from"]);
  assert.deepEqual(assessRelease(record, { ...ctx, source: (t, b) => built(t, b, t === "7735hs" ? C1 : C3), history: { ...history, isAncestor: () => false } }).reasons, ["the awai-os commits of the targets are not on one line of history"]);
});

test("every recorded build source is for the build in its name and gives a commit or a reason", () => {
  for (const [target, build] of [["7735hs", "1796450147"], ["vm-arm64", "1796450906"]]) {
    const s = repoContext().source(target, build)!;
    assert.deepEqual([s.target, s.build, s.awaiOs], [target, build, null]);
    assert.ok(s.why!.length > 30);
  }
});

test("the AWAI-4866 DesignDecision recomputes to its recorded totals, winner and digest", () => {
  const d = AWAI_4866_DECISION, totals = computeTotals(d.input);
  assert.deepEqual([computeInputsDigest(d.input), totals], [d.expectedInputsDigest, d.expectedTotals]);
  assert.equal(Object.entries(totals).sort((a, b) => b[1] - a[1])[0][0], d.expectedWinner);
});
