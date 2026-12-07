import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { criticalPath, decide, pertMean, toOsdkObjects, type Decisions, type Task } from "./decide.mts";

const data = (): Decisions => JSON.parse(readFileSync(new URL("./decisions-7735hs.json", import.meta.url), "utf8"));
const task = (taskId: string, likely: number, dependsOn: string[] = [], gate = "none"): Task => ({
  taskId, questionId: "q", issueKey: "X-1", title: taskId, gate, optimisticHours: likely, likelyHours: likely, pessimisticHours: likely,
  dependsOn, estimateBasis: "test", confidence: "high",
});
const question = (options: Decisions["questions"][0]["options"], tasks: Task[]): Decisions => ({
  schema: "awai.7735hs.decisions.v1", recordedAt: "2026-12-07T00:00:00Z", issueKey: "X-1", goal: "g", facts: [], tasks,
  questions: [{ questionId: "q", issueKey: "X-1", question: "q?", method: "toc-cpm", options }],
});
const option = (optionId: string, taskIds: string[], extra: Partial<Decisions["questions"][0]["options"][0]> = {}) =>
  ({ optionId, label: optionId, taskIds, breaksRequirement: "", failureProbability: 0, reworkHours: 0, ...extra });

test("PERT mean weighs the likely value four times", () => {
  assert.equal(pertMean({ optimisticHours: 1, likelyHours: 2, pessimisticHours: 9 }), 3);
});

test("the critical path is the longest chain, and every dependency must be in the plan", () => {
  const cp = criticalPath([task("a", 1), task("b", 5, ["a"]), task("c", 2, ["a"]), task("d", 1, ["b", "c"])]);
  assert.deepEqual(cp.path, ["a", "b", "d"]);
  assert.equal(cp.hours, 7);
  assert.throws(() => criticalPath([task("a", 1, ["missing"])]), /needs missing/);
  assert.throws(() => criticalPath([task("a", 1, ["b"]), task("b", 1, ["a"])]), /cycle/);
  assert.deepEqual(criticalPath([task("a", 1), task("b", 1)], { b: ["a"] }).path, ["a", "b"]);
});

test("an infeasible option ranks last however cheap it is", () => {
  const [r] = decide(question([option("cheap", [], { breaksRequirement: "too small" }), option("real", ["a"])], [task("a", 3)]));
  assert.deepEqual(r.ranking.map((s) => s.optionId), ["real", "cheap"]);
  assert.equal(r.recommendedOptionId, "real");
});

test("fewer owner approvals win over a shorter lead time (the owner is the constraint)", () => {
  const tasks = [task("sign1", 1, [], "owner-approval"), task("sign2", 1, [], "owner-approval"), task("slow", 20, ["sign1"])];
  const [r] = decide(question([option("two-signings", ["sign1", "sign2"]), option("one-signing", ["sign1", "slow"])], tasks));
  assert.equal(r.recommendedOptionId, "one-signing");
  assert.match(r.rationale, /1 owner approvals instead of 2/);
});

test("lead times within one standard deviation tie, and the expected cost decides", () => {
  const wide = (id: string, o: number, m: number, p: number): Task => ({ ...task(id, m), optimisticHours: o, pessimisticHours: p });
  const tasks = [wide("x", 1, 10, 40), wide("y", 1, 11, 40), task("extra", 5)];
  const [r] = decide(question([option("fast-but-costly", ["x", "extra"]), option("slow-but-cheap", ["y"])], tasks));
  assert.equal(r.recommendedOptionId, "slow-but-cheap");
  assert.match(r.rationale, /within one standard deviation/);
});

test("every option of the 7735HS decisions names known tasks and a complete plan", () => {
  const d = data();
  const known = new Set(d.tasks.map((t) => t.taskId));
  for (const q of d.questions) for (const o of q.options) for (const id of o.taskIds) assert.ok(known.has(id), `${o.optionId}: ${id}`);
  for (const t of d.tasks) assert.ok(["none", "owner-approval", "standing-approval"].includes(t.gate), t.taskId);
  for (const t of d.tasks) assert.ok(t.optimisticHours <= t.likelyHours && t.likelyHours <= t.pessimisticHours, t.taskId);
  assert.doesNotThrow(() => decide(d));
});

test("the 7735HS recommendations as computed on 2026-12-07", () => {
  const r = Object.fromEntries(decide(data()).map((x) => [x.issueKey, x]));
  assert.equal(r["AWAI-4333"].recommendedOptionId, "4333-batch");
  assert.equal(r["AWAI-4332"].recommendedOptionId, "4332-relocate");
  assert.equal(r["AWAI-4332"].ranking.at(-1)!.optionId, "4332-keep-16g");
  assert.equal(r["AWAI-4331"].recommendedOptionId, "4331-acceptance-cases");
  const sep = r["AWAI-4333"].ranking.find((s) => s.optionId === "4333-separate")!;
  assert.equal(sep.ownerApprovals, 3);
  assert.equal(r["AWAI-4333"].ranking[0].ownerApprovals, 2);
  assert.ok(r["AWAI-4331"].breakEvenUses! > 3 && r["AWAI-4331"].breakEvenUses! < 6);
});

test("the objects fit the compiled awai-7735hs-decisions ontology", () => {
  const compiled = JSON.parse(readFileSync(new URL("./decision-ontology.json", import.meta.url), "utf8"));
  const declared = new Map<string, Set<string>>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const ot = (node as { objectType?: { apiName?: string; propertyTypes?: object } }).objectType;
    if (ot?.apiName && ot.propertyTypes) declared.set(ot.apiName, new Set(Object.keys(ot.propertyTypes)));
    Object.values(node).forEach(walk);
  };
  walk(compiled);
  const d = data();
  const objects = toOsdkObjects(d, decide(d));
  for (const [type, rows] of Object.entries(objects)) {
    const props = declared.get(type);
    assert.ok(props, `ontology lacks ${type}`);
    for (const row of rows) for (const key of Object.keys(row)) assert.ok(props.has(key), `${type}.${key} is not declared`);
  }
  for (const action of ["record-decision-question", "record-decision-option", "record-plan-task", "record-option-score", "record-recommendation"])
    assert.ok(JSON.stringify(compiled).includes(`"${action}"`), action);
});
