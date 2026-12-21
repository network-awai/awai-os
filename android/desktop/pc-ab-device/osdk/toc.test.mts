import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { check, remainingTouches, touchReport, type Toc } from "./toc.mts";
import { compile, moves, validate, type Book } from "./kvm.mts";

const toc = (): Toc => JSON.parse(readFileSync(new URL("./toc-unit-readback.json", import.meta.url), "utf8"));
const book = (): Book => JSON.parse(readFileSync(new URL("./kvm-playbooks.json", import.meta.url), "utf8"));

test("the unit-readback thinking process has no broken links", () => {
  assert.deepEqual(check(toc()), []);
});

test("the checker finds a UDE without a root cause, an injection without an NBR and an IO without a TT step", () => {
  const t = toc();
  t.ude.push({ id: "ude-orphan", statement: "x" });
  t.frt.nbr = t.frt.nbr.filter(n => n.injection !== "inj-playbooks");
  t.tt = t.tt.filter(s => s.io !== "io-screen-built");
  const errs = check(t);
  assert.ok(errs.includes("UDE ude-orphan has no root cause"));
  assert.ok(errs.includes("injection inj-playbooks has no NBR checked"));
  assert.ok(errs.includes("IO io-screen-built has no TT step"));
});

test("owner touches: 9 in the RC 126 cycle, 1 (the OTA approval) once every TT step is done", () => {
  const r = touchReport(toc());
  assert.equal(r.baseline, 9);
  assert.equal(r.projected, 1);
  assert.equal(r.projectedTouches[0].touchId, "t-ota-approval");
  assert.deepEqual(toc().tt.filter(s => s.actor === "owner" && !s.irreducible).map(s => s.id), ["tt-policy-approve"]);
});

test("a touch stays until every TT step of its injection is done", () => {
  const t = toc();
  const done = new Set(t.tt.map(s => s.id).filter(id => id !== "tt-policy-approve"));
  const left = remainingTouches(t, done).map(x => x.touchId);
  assert.ok(left.includes("t-firstrun-choice"));
  assert.ok(left.includes("t-pin-choice"));
  assert.ok(!left.includes("t-record-1"));
});

test("playbooks validate and every one starts and ends at a checkpoint", () => {
  assert.deepEqual(validate(book()), []);
});

test("validation rejects a typed PIN and a move before park", () => {
  const b = book();
  b.playbooks.push({ id: "bad", purpose: "x", verifiedOn: "never", steps: [
    { op: "checkpoint", name: "a", expect: [] }, { op: "move", x: 10, y: 10 },
    ...["Digit1", "Digit2", "Digit3", "Digit4"].map(key => ({ op: "key" as const, key })),
    { op: "checkpoint", name: "b", expect: [] }] });
  const errs = validate(b);
  assert.ok(errs.includes("bad: move before park"));
  assert.ok(errs.some(e => e.startsWith("bad: 4 digit keys")));
});

test("moves split into steps of at most 127 counts and reach the target", () => {
  const m = moves(0, 0, 300, 50);
  const sum = m.reduce((a, c) => { const q = new URLSearchParams((c as { path: string }).path.split("?")[1]); return [a[0] + +q.get("delta_x")!, a[1] + +q.get("delta_y")!]; }, [0, 0]);
  assert.deepEqual(sum, [300, 50]);
  assert.equal(m.length, 3);
});

test("compile cuts segments at checkpoints and never emits a secret value", () => {
  const p = book().playbooks.find(x => x.id === "settings-open-screen-lock")!;
  const segs = compile(p);
  assert.equal(segs.filter(s => s.checkpoint).length, p.steps.filter(s => s.op === "checkpoint").length);
  const flat = JSON.stringify(segs);
  assert.ok(flat.includes('"secret":"test-pin"'));
  assert.ok(!/Digit\d/.test(flat));
});
