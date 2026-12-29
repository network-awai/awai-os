import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { manifestRevisions, verifyBuildRecord, type BuildRecord, type VerifyInputs } from "./build-record-verify.mts";

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const KERNEL = "c".repeat(40), A = "a".repeat(40), B = "b".repeat(40);
const pinnedManifest = `<manifest><default revision="${A}"/><project name="p" path="base"/><!-- <project name="old" revision="x"/> --><project name="q" revision="${B}"/><project name="mac" revision="${B}"/></manifest>`;
const kernelManifest = `<manifest><project name="k" path="kernel"\n  revision="${KERNEL}"/></manifest>`;

function fixture(): { record: BuildRecord; inputs: VerifyInputs } {
  const target = { sha256: sha("tf"), bytes: 2 }, raw = { sha256: sha("raw"), bytes: 3 };
  return {
    record: {
      schema: "awai.build-record.v1", build: "101", awaiOsRevision: A, targetFiles: target,
      sourceManifest: { sha256: sha("m"), projects: 3, unpinned: [], repositoryPinSha256: sha(pinnedManifest), differFromRepositoryPin: { kernel: { build: KERNEL, pinned: null } }, onlyInRepositoryPin: ["mac"] },
      kernel: { release: `7.1.0-g${KERNEL.slice(0, 12)}`, sha256: sha("k") },
      derivation: [{ build: "100", sha256: sha("full") }, { build: "101", sha256: target.sha256 }],
      patches: [{ patch: "1.patch", sha256: sha("one"), state: "applied" }, { patch: "2.patch", sha256: sha("two"), state: "applied, changed again later" }],
      apps: [{ path: "SYSTEM/app/One/One.apk", sha256: sha("app"), package: "network.awai.one", versionCode: "7" }],
    },
    inputs: {
      recordSha256: sha("record"), patches: { "1.patch": "one", "2.patch": "two" }, pinnedManifest, kernelManifest,
      runs: { build: "101", artifacts: { targetFiles: { ...target }, factoryRaw: raw, factoryZst: { sha256: sha("zst") } } },
      fleet: { image: { filename: "Awai-101-Factory.raw.zst", rawSha256: raw.sha256, rawBytes: raw.bytes, zstSha256: sha("zst") } },
    },
  };
}
const run = (change: (f: ReturnType<typeof fixture>) => void = () => {}) => { const f = fixture(); change(f); return verifyBuildRecord(f.record, f.inputs); };
const failed = (change: Parameters<typeof run>[0]) => { const r = run(change); return [r.status, ...r.checks.filter((c) => c.status === "fail").map((c) => c.id)]; };

test("a record whose every part agrees is complete and joined to the image", () => {
  const r = run();
  assert.equal(r.status, "complete", JSON.stringify(r.checks));
  assert.deepEqual([r.image?.rawSha256, r.patches], [sha("raw"), { total: 2, applied: 1, changedLater: 1, notFound: [] }]);
  assert.equal(JSON.stringify(run()), JSON.stringify(r));
});

test("what was not measured is never a pass", () => {
  const r = run((f) => { f.record.patches[0].state = "not found"; });
  assert.deepEqual([r.status, r.patches.notFound], ["partial", ["1.patch"]]);
  assert.equal(r.checks.find((c) => c.id === "patches-applied")?.status, "unmeasured");
  const bare = run((f) => { delete f.inputs.runs; delete f.inputs.fleet; });
  assert.deepEqual([bare.status, bare.image, bare.checks.filter((c) => c.status === "unmeasured").map((c) => c.id)], ["partial", null, ["release-target-files", "release-image"]]);
  assert.equal(run((f) => { f.record.kernel.release = "7.1.0"; }).status, "partial");
});

test("each part that disagrees fails its own check", () => {
  assert.deepEqual(failed((f) => { f.record.derivation.pop(); }), ["failed", "derivation"]);
  assert.deepEqual(failed((f) => { f.inputs.pinnedManifest += "\n"; }), ["failed", "pinned-manifest"]);
  assert.deepEqual(failed((f) => { f.record.sourceManifest.projects = 4; }), ["failed", "pinned-manifest"]);
  assert.deepEqual(failed((f) => { f.record.sourceManifest.unpinned = ["base"]; }), ["failed", "pinned-manifest"]);
  assert.deepEqual(failed((f) => { f.inputs.kernelManifest = "<manifest/>"; }), ["failed", "kernel-manifest"]);
  assert.deepEqual(failed((f) => { f.record.kernel.release = "7.1.0-g" + "d".repeat(12); }), ["failed", "kernel-source"]);
  assert.deepEqual(failed((f) => { f.inputs.patches["1.patch"] = "edited"; }), ["failed", "patch-inputs"]);
  assert.deepEqual(failed((f) => { f.inputs.patches["3.patch"] = "new"; }), ["failed", "patch-inputs"]);
  assert.deepEqual(failed((f) => { delete f.inputs.patches["1.patch"]; }), ["failed", "patch-inputs"]);
  assert.deepEqual(failed((f) => { f.record.apps[0].package = ""; }), ["failed", "apps"]);
  assert.deepEqual(failed((f) => { f.inputs.runs!.artifacts.targetFiles!.sha256 = sha("other"); }), ["failed", "release-target-files"]);
  assert.deepEqual(failed((f) => { f.inputs.runs!.build = "102"; }), ["failed", "release-target-files"]);
  assert.deepEqual(failed((f) => { f.inputs.fleet!.image.rawSha256 = sha("other"); }), ["failed", "release-image"]);
  assert.deepEqual(failed((f) => { f.inputs.fleet!.image.filename = "Awai-1010-Factory.raw.zst"; }), ["failed", "release-image"]);
  assert.throws(() => run((f) => { f.record.schema = "other"; }), /not a build record/);
});

test("an app without a versionCode is named, not refused", () => {
  const r = run((f) => { f.record.apps[0].versionCode = null; });
  assert.equal(r.status, "complete");
  assert.match(r.checks.find((c) => c.id === "apps")!.detail, /no versionCode declared: SYSTEM\/app\/One\/One\.apk/);
});

test("manifest reader: default revision, name as path, comments", () => {
  assert.deepEqual([...manifestRevisions(pinnedManifest)], [["base", A], ["q", B], ["mac", B]]);
});

// CI has no Git history, so the committed receipt is compared with the committed files here; --check repeats all of it.
test("the committed receipt of build 1796450148 belongs to its record, release evidence and fleet manifest", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url));
  const evidence = "../../../../docs/evidence/awai-3061-20261224/";
  const raw = read(evidence + "build-record-1796450148.json"), record = JSON.parse(raw.toString("utf8")) as BuildRecord;
  const receipt = JSON.parse(read(evidence + "receipt-1796450148.json").toString("utf8"));
  const fleet = JSON.parse(read("../devices/fleets/7735hs-fleet-rc148.json").toString("utf8"));
  assert.deepEqual([receipt.recordSha256, receipt.targetFilesSha256, receipt.image.rawSha256], [sha(raw), record.targetFiles.sha256, fleet.image.rawSha256]);
  assert.deepEqual([receipt.status, receipt.patches.applied, receipt.patches.changedLater, receipt.patches.notFound.length], ["partial", 20, 3, 45]);
});
