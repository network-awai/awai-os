import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { admit, projectionFactor, reclaimPlan, validate, zone, type Disk } from "./disk.mts";
import { check, touchReport, type Toc } from "./toc.mts";

const disk = (): Disk => JSON.parse(readFileSync(new URL("./disk-gad.json", import.meta.url), "utf8"));
const toc = (): Toc => JSON.parse(readFileSync(new URL("./toc-gad-disk.json", import.meta.url), "utf8"));

test("zones split the 30 GiB buffer above the 40 GiB floor into thirds", () => {
  const d = disk();
  assert.equal(zone(d, 75).zone, "green");
  assert.equal(zone(d, 60.1).zone, "green");
  assert.equal(zone(d, 55).zone, "yellow");
  assert.equal(zone(d, 45).zone, "red");
  assert.equal(zone(d, 39).zone, "below-floor");
});

test("admission scales the projection by the worst measured/projected factor", () => {
  const d = disk();
  d.measured.availGiB = 60;
  d.jobs = [{ jobId: "a", issueKey: "X", label: "", projectedGiB: 10, measuredGiB: 20, state: "done", basis: "" }];
  assert.equal(projectionFactor(d), 2);
  const j = { jobId: "b", issueKey: "X", label: "", projectedGiB: 15, state: "proposed" as const, basis: "" };
  assert.deepEqual(admit(d, j), { admitted: false, needGiB: 30, shortfallGiB: 10 });
  j.projectedGiB = 9;
  assert.equal(admit(d, j).admitted, true);
});

test("reclaim offers only proven, unheld candidates, lossless copies first", () => {
  const d = disk();
  d.measured.availGiB = 45;
  d.reclaim = [
    { id: "big-none", path: "", sizeGiB: 100, proof: { kind: "none", detail: "" }, heldBy: [], needsOwner: true, state: "candidate", basis: "" },
    { id: "held", path: "", sizeGiB: 50, proof: { kind: "regenerable", detail: "x" }, heldBy: ["vm"], needsOwner: true, state: "candidate", basis: "" },
    { id: "regen", path: "", sizeGiB: 20, proof: { kind: "regenerable", detail: "x" }, heldBy: [], needsOwner: true, state: "candidate", basis: "" },
    { id: "lossless", path: "", sizeGiB: 5, proof: { kind: "lossless-copy", detail: "sha" }, heldBy: [], needsOwner: true, state: "candidate", basis: "" },
  ];
  const p = reclaimPlan(d);
  assert.deepEqual(p.picks.map(r => r.id), ["lossless", "regen"]);
  assert.equal(p.targetGiB, 15);
  assert.equal(p.enough, true);
});

test("validate refuses a claimed proof without detail and a done job without a measured delta", () => {
  const d = disk();
  d.reclaim.push({ id: "bad", path: "", sizeGiB: 1, proof: { kind: "lossless-copy", detail: " " }, heldBy: [], needsOwner: true, state: "candidate", basis: "" });
  d.jobs.push({ jobId: "j", issueKey: "X", label: "", projectedGiB: 1, state: "done", basis: "" });
  assert.deepEqual(validate(d), ["reclaim bad claims lossless-copy without detail", "job j done without a measured delta"]);
  assert.deepEqual(validate(disk()), []);
});

test("a lossless copy deleted without the owner needs the gad-disk-reclaim verdict in its basis", () => {
  const d = disk();
  const r = { id: "lc", path: "", sizeGiB: 1, proof: { kind: "lossless-copy" as const, detail: "GitHub release asset" }, heldBy: [], needsOwner: false, state: "done" as const, basis: "deleted" };
  d.reclaim.push(r);
  assert.deepEqual(validate(d), ["reclaim lc done without the owner and without regenerable proof or a delegated lossless copy"]);
  r.basis = "delegate.mts check gad-disk-reclaim allowed (9 guards)";
  assert.deepEqual(validate(d), []);
});

test("the gad disk thinking process has no broken links and needs no owner touch per build once the TT is done", () => {
  assert.deepEqual(check(toc()), []);
  const r = touchReport(toc());
  assert.equal(r.baseline, 3);
  assert.equal(r.projected, 0);
});
