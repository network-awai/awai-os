import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPasses, closes, evaluate, gap, numericErrors, redefine, type Blocker } from "./blockers.mts";
import { readFileSync } from "node:fs";

const disk: Blocker = {
  blockerId: "b", issueKey: "X-1", blocks: [], statement: "", metric: "free", unit: "GiB", comparator: ">=", threshold: 100,
  probe: { kind: "manual" }, measured: 63.7, actions: [
    { actionId: "owner-big", label: "", step: "elevate", needsOwner: true, costHours: 0.5, delta: 56, state: "proposed", basis: "" },
    { actionId: "small", label: "", step: "exploit", needsOwner: false, costHours: 0.5, delta: 4, state: "proposed", basis: "" },
    { actionId: "redef", label: "", step: "redefine", needsOwner: false, costHours: 3, delta: 0, newThreshold: 55, state: "proposed", basis: "" },
    { actionId: "done", label: "", step: "exploit", needsOwner: false, costHours: 0, delta: 99, state: "done", basis: "" },
  ], history: [],
};

test("gap by comparator, unmeasured is NaN", () => {
  assert.equal(+gap(disk).toFixed(1), 36.3);
  assert.equal(gap({ comparator: "<=", threshold: 0, measured: 2 }), 2);
  assert.equal(gap({ comparator: "==", threshold: 1, measured: 1 }), 0);
  assert.ok(Number.isNaN(gap({ comparator: ">=", threshold: 1, measured: undefined })));
});

test("an action that closes the gap without the owner wins; done actions are ignored", () => {
  assert.equal(closes(disk, disk.actions[2]), true);
  assert.equal(closes(disk, disk.actions[1]), false);
  const e = evaluate(disk);
  assert.equal(e.status, "open");
  assert.equal(e.next?.actionId, "redef");
});

test("without a closing owner-free action, the closing owner action comes before a partial one", () => {
  const b = { ...disk, actions: disk.actions.filter(a => a.actionId !== "redef") };
  assert.equal(evaluate(b).next?.actionId, "owner-big");
});

test("cleared, unmeasured, and no action defined", () => {
  assert.equal(evaluate({ ...disk, measured: 120 }).status, "cleared");
  assert.equal(evaluate({ ...disk, measured: undefined }).status, "unmeasured");
  assert.match(evaluate({ ...disk, actions: [] }).nextReason, /define one/);
});

test("redefinition changes the threshold and appends history", () => {
  const r = redefine(disk, "redef", "2026-12-08T00:00:00Z");
  assert.equal(r.threshold, 55);
  assert.equal(r.history.at(-1)?.from, 100);
  assert.equal(evaluate(r).status, "cleared");
  assert.throws(() => redefine(disk, "small", "t"));
});

test("http-probes checks: status and body decide pass/fail (AWAI-4366)", () => {
  assert.equal(checkPasses("2xx", 200, ""), true);
  assert.equal(checkPasses("2xx", 502, ""), false);
  assert.equal(checkPasses("not-5xx", 404, ""), true);
  assert.equal(checkPasses("not-5xx", 0, ""), false, "no response is a failure");
  assert.equal(checkPasses("json-ok", 200, '{"ok":true}'), true);
  assert.equal(checkPasses("json-ok", 200, '{"ok":false,"requested-model":"mishima"}'), false);
  assert.equal(checkPasses("json-ok", 200, "error code: 502"), false);
});

test("every action in blockers-7735hs.json has a numeric delta and costHours, so the ranker can use it", () => {
  const doc = JSON.parse(readFileSync(new URL("./blockers-7735hs.json", import.meta.url), "utf8"));
  assert.deepEqual(numericErrors(doc.blockers), []);
  assert.deepEqual(numericErrors([{ ...disk, actions: [{ ...disk.actions[0], delta: "1" as unknown as number }] }]), ["b/owner-big: delta is not a number"]);
});
