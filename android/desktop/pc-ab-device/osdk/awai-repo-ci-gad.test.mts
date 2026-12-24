import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { containerOfRun, MAX_CONTAINER_MS, QUIET_MS, runOf, sweep, type SweepDeps } from "./awai-repo-ci-gad.mts";

const RUN = "rci-0123456789ab-web-my1sexx4";
const LATER = Date.now() + QUIET_MS + 60_000;

function setup(t: TestContext, patch: Partial<SweepDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), "rci-sweep-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const add = (name: string) => {
    mkdirSync(join(root, name, "sub"), { recursive: true });
    writeFileSync(join(root, name, "sub", "file"), "x".repeat(5000));
  };
  const receipts: Array<Record<string, unknown>> = [], stopped: string[] = [];
  const deps: SweepDeps = { root, nowMs: LATER, containers: () => [], processPaths: () => ["/", "/home/gad"], removeContainer: (n) => void stopped.push(n), receipt: (r) => void receipts.push(r), ...patch };
  return { root, add, deps, receipts, stopped, has: (n: string) => existsSync(join(root, n)) };
}

test("a dead run's folder and store are removed, with one receipt line each", (t) => {
  const s = setup(t);
  s.add(RUN);
  s.add(`${RUN}.store`);
  sweep(s.deps);
  assert.equal(s.has(RUN) || s.has(`${RUN}.store`), false);
  assert.deepEqual(s.receipts.map((r) => [r.removed, r.name, r.run]), [["folder", RUN, RUN], ["folder", `${RUN}.store`, RUN]]);
  assert.ok(s.receipts.every((r) => (r.bytes as number) >= 4096));
  assert.deepEqual(sweep(s.deps), []);
});

test("a running job stays: its container exists", (t) => {
  const s = setup(t, { containers: () => [{ name: `${RUN}-test`, createdAtMs: LATER - 30 * 60_000 }] });
  s.add(RUN);
  s.add(`${RUN}.store`);
  assert.deepEqual(sweep(s.deps), []);
  assert.ok(s.has(RUN) && s.has(`${RUN}.store`));
  assert.deepEqual(s.stopped, []);
});

test("a job between two phases stays: no container, but one of its folders was written a moment ago", (t) => {
  const s = setup(t, { nowMs: Date.now() + QUIET_MS - 60_000 });
  s.add(RUN);
  s.add(`${RUN}.store`);
  assert.deepEqual(sweep(s.deps), []);
  assert.ok(s.has(RUN) && s.has(`${RUN}.store`));
});

test("a folder that a process uses stays, and so does its store", (t) => {
  const s = setup(t);
  s.add(RUN);
  s.add(`${RUN}.store`);
  assert.deepEqual(sweep({ ...s.deps, processPaths: () => [join(s.root, RUN, "sub")] }), []);
  assert.ok(s.has(RUN) && s.has(`${RUN}.store`));
  // a neighbour whose name only starts the same is not a use
  assert.equal(sweep({ ...s.deps, processPaths: () => [join(s.root, `${RUN}0`)] }).length, 2);
});

test("names that are not runs of this CI stay", (t) => {
  const s = setup(t);
  const others = ["prci-0123456789ab-my1sexx4", "rci-xyz-web", "rci-0123456789ab", "awai-qa-explore1", ".pnpm-store", `x${RUN}`];
  others.forEach(s.add);
  assert.deepEqual(sweep(s.deps), []);
  assert.ok(others.every(s.has));
  assert.equal(runOf(`${RUN}.store`), RUN);
  assert.equal(runOf("../etc"), null);
});

test("nothing is removed when Docker or the processes cannot be read", (t) => {
  const fail = () => { throw new Error("no answer"); };
  const s = setup(t);
  s.add(RUN);
  assert.deepEqual(sweep({ ...s.deps, containers: fail }), []);
  assert.deepEqual(sweep({ ...s.deps, processPaths: fail }), []);
  assert.ok(s.has(RUN));
});

test("a container older than any step may run is removed; a younger one and a foreign one stay", (t) => {
  const s = setup(t, {
    containers: () => [
      { name: `${RUN}-test`, createdAtMs: LATER - MAX_CONTAINER_MS - 1 },
      { name: "rci-ba9876543210-web-my1seqh7-test", createdAtMs: LATER - MAX_CONTAINER_MS + 60_000 },
      { name: "awai-supply-a", createdAtMs: 0 },
    ],
  });
  assert.deepEqual(sweep(s.deps).map((r) => [r.removed, r.name]), [["container", `${RUN}-test`]]);
  assert.deepEqual(s.stopped, [`${RUN}-test`]);
});

test("a container name that Docker's limit cut still belongs to its run", () => {
  const long = `rci-0123456789ab-${"j".repeat(37)}-my1sexx4`;
  assert.ok(containerOfRun(`${long}-install-1`.slice(0, 63), long));
  assert.ok(containerOfRun(`${RUN}-install-1`, RUN));
  assert.equal(containerOfRun(`${RUN}0-test`, RUN), false);
});
