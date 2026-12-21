import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Decisions, Task } from "./decide.mts";
import { explainChanges, toScoreObjects } from "./score-explain.mts";

const task = (taskId: string, likely: number, gate = "none", dependsOn: string[] = []): Task => ({
  taskId, questionId: "q", issueKey: "X-1", title: taskId, gate, optimisticHours: likely, likelyHours: likely, pessimisticHours: likely, dependsOn, estimateBasis: "t", confidence: "high",
});
const base = (): Decisions => ({
  schema: "awai.7735hs.decisions.v1", recordedAt: "2026-12-07T00:00:00Z", issueKey: "X-1", goal: "g",
  facts: [{ id: "f-double", statement: "two builds per release", source: "test" }],
  tasks: [task("a", 2), task("b", 3, "none", ["a"])],
  questions: [{ questionId: "q", issueKey: "X-1", question: "q?", method: "break-even", usesForecast: { low: 1, likely: 10, high: 20, basis: "t", confidence: "low" },
    options: [{ optionId: "o", label: "o", taskIds: ["a", "b"], breaksRequirement: "", failureProbability: 0, reworkHours: 0, fixedHours: 5, perUseHours: 1 }] }],
});

test("contributions add up exactly to each score change, and name their cause (Shapley efficiency)", () => {
  const before = base(), after = base();
  const o = after.questions[0].options[0];
  o.perUseHours = 2; o.basisFacts = { perUseHours: "f-double" };
  after.questions[0].usesForecast!.likely = 20;
  const [c] = explainChanges(before, after);
  assert.equal(c.before["expected-cost-v1"], 15);
  assert.equal(c.after["expected-cost-v1"], 45);
  const sum = c.contributions.reduce((s, x) => s + (x.deltas["expected-cost-v1"] ?? 0), 0);
  assert.equal(Math.round(sum * 1000) / 1000, 30);
  // perUse x uses interact: Shapley splits the interaction evenly (1->2 at uses 10..20 = 15, uses 10->20 at perUse 1..2 = 15)
  const per = c.contributions.find((x) => x.field === "perUseHours")!;
  assert.equal(per.deltas["expected-cost-v1"], 15);
  assert.equal(per.causeFactId, "f-double");
  assert.equal(c.method, "shapley");
});

test("a task estimate moves the lead time along the critical path and the owner gate moves approvals", () => {
  const before = base(), after = base();
  before.questions[0].method = after.questions[0].method = "toc-cpm";
  after.tasks[0].likelyHours = after.tasks[0].pessimisticHours = 4;
  after.tasks[1].gate = "owner-approval";
  const [c] = explainChanges(before, after);
  const a = c.contributions.find((x) => x.ref === "task:a.likelyHours")!;
  assert.ok(a.deltas["expected-lead-time-v1"]! > 0);
  assert.equal(c.contributions.find((x) => x.ref === "task:b.gate")!.deltas["owner-approvals-v1"], 1);
  assert.equal(c.after["owner-approvals-v1"], 1);
});

test("unchanged options produce no change, and the rows fit the compiled ontology", () => {
  const before = base();
  assert.deepEqual(explainChanges(before, base()), []);
  const after = base(); after.questions[0].options[0].fixedHours = 6;
  const objects = toScoreObjects(before, after, explainChanges(before, after), "r1", "r2", "2026-12-07T00:00:00Z");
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
  for (const [type, rows] of Object.entries(objects)) {
    const props = declared.get(type);
    assert.ok(props, `ontology lacks ${type}`);
    for (const row of rows as object[]) for (const key of Object.keys(row)) assert.ok(props.has(key), `${type}.${key} is not declared`);
  }
  for (const l of ["decision-option-snapshots", "score-snapshot-changes-from", "score-snapshot-changes-to", "score-change-contributions", "decision-fact-contributions"])
    assert.ok(JSON.stringify(compiled).includes(`"${l}"`), l);
  assert.equal(objects.ScoreChange[0].costDeltaHours, 1);
  assert.equal(objects.ScoreContribution[0].inputRef, "option:o.fixedHours");
});

test("the 2026-12-07 revision (#723 -> #724): the dev unit cost rose by 15 h because of the double build", () => {
  const after = JSON.parse(readFileSync(new URL("./decisions-7735hs.json", import.meta.url), "utf8")) as Decisions;
  const before = structuredClone(after);
  const dev = before.questions.find((q) => q.questionId === "q-dev-flavor")!.options.find((o) => o.optionId === "dev-userdebug-devkey")!;
  dev.perUseHours = 0.3; delete dev.basisFacts;
  const c = explainChanges(before, after).find((x) => x.optionId === "dev-userdebug-devkey")!;
  assert.equal(Math.round((c.after["expected-cost-v1"]! - c.before["expected-cost-v1"]!) * 100) / 100, 15);
  assert.equal(c.contributions[0].causeFactId, "variant-double-build");
});
