import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { criticalPath, decide, pertMean, ruleViolations, toOsdkObjects, type Decisions, type Task, ownerChoiceGap, recordChoice, quoteLeak } from "./decide.mts";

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
  const r = Object.fromEntries(decide(data()).map((x) => [x.questionId, x]));
  assert.equal(r["q-4333"].recommendedOptionId, "4333-batch");
  assert.equal(r["q-4332"].recommendedOptionId, "4332-relocate");
  assert.equal(r["q-4332"].ranking.at(-1)!.optionId, "4332-keep-16g");
  assert.equal(r["q-4331"].recommendedOptionId, "4331-acceptance-cases");
  // product signing is delegated (AWAI-4298), so only the installer db signing is an owner approval
  const sep = r["q-4333"].ranking.find((s) => s.optionId === "4333-separate")!;
  assert.equal(sep.ownerApprovals, 2);
  assert.equal(r["q-4333"].ranking[0].ownerApprovals, 1);
  assert.ok(r["q-4331"].breakEvenUses! > 3 && r["q-4331"].breakEvenUses! < 6);
  for (const id of ["q-4333", "q-4332", "q-4331", "q-eth-ipv4", "q-gms-equivalent"]) assert.equal(r[id].status, "decided", id);
  assert.equal(r["q-eth-ipv4"].recommendedOptionId, "eth-dhcp-inet-tag");
  assert.equal(r["q-pxe-first"].recommendedOptionId, "pxe-bios-disk-first");
  assert.equal(r["q-dev-flavor"].recommendedOptionId, "dev-userdebug-devkey");
  // owner question 2026-12-07: per unit, the Comet route wins below about 14 units, the setup "Agent access" step above
  assert.equal(r["q-adb-path"].recommendedOptionId, "adb-comet-setup");
  assert.ok(r["q-adb-path"].breakEvenUses! > 10 && r["q-adb-path"].breakEvenUses! < 20);
  assert.equal(r["q-proximity"].status, "awaiting-measurement");
  assert.equal(r["q-proximity"].ranking.at(-1)!.optionId, "prox-nearby-gms");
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

test("an owner choice is recorded next to the recommendation, and must name an option (AWAI-4339)", () => {
  const d = question([option("a", ["t"]), option("b", ["t", "u"])], [task("t", 1), task("u", 1)]);
  d.questions[0].choice = { optionId: "b", decidedBy: "owner", decidedAt: "2026-12-07T00:00:00Z", source: "test" };
  const [r] = decide(d);
  assert.equal(r.status, "decided");
  assert.equal(r.recommendedOptionId, "a");
  assert.match(r.rationale, /owner chose b, not the recommendation/);
  const q = toOsdkObjects(d, [r]).DecisionQuestion[0];
  assert.equal(q.chosenOptionId, "b");
  assert.equal(q.status, "decided");
  d.questions[0].choice!.optionId = "missing";
  assert.throws(() => decide(d), /chosen option missing is not an option/);
});

test("measure-first is provisional, names its measurements and still ranks infeasible options last", () => {
  const d = question([option("gms", [], { breaksRequirement: "no GMS" }), option("ble", [], { failureProbability: 0.4, reworkHours: 2 }), option("lan", [])], []);
  d.questions[0].method = "measure-first";
  assert.throws(() => decide(d), /needs measurementsNeeded/);
  d.questions[0].measurementsNeeded = ["iw list"];
  const [r] = decide(d);
  assert.equal(r.status, "awaiting-measurement");
  assert.deepEqual(r.ranking.map((s) => s.optionId), ["lan", "ble", "gms"]);
  assert.match(r.rationale, /provisional.*iw list.*Ruled out by a hard requirement: gms/);
});

test("every recorded question keeps all of its options, rejected ones included", () => {
  const d = data();
  const objects = toOsdkObjects(d, decide(d));
  assert.equal(objects.DecisionOption.length, d.questions.reduce((n, q) => n + q.options.length, 0));
  for (const q of d.questions) assert.ok(q.options.length >= 2, `${q.questionId} records the alternatives`);
  assert.ok(objects.DecisionOption.some((o) => !o.feasible), "infeasible options are kept for comparison");
});

test("a unit-debug decision is rule-blocked until the owner chooses and every required boundary is listed (AWAI-4357)", () => {
  const rule = { ruleId: "unit-debug-owner-gate", appliesTo: "unit-debug", statement: "", requireOwnerChoice: true,
    requiredBoundaries: ["no-account-linking", "evidence-before-state-change"], source: "" };
  const base = { questionId: "q", issueKey: "AWAI-4357", question: "", method: "toc-cpm", kind: "unit-debug", options: [] };
  assert.deepEqual(ruleViolations([rule], { ...base, boundaries: ["no-account-linking"] }),
    ["unit-debug-owner-gate: needs the owner's choice", "unit-debug-owner-gate: boundaries missing evidence-before-state-change"]);
  const agentChoice = { optionId: "a", decidedBy: "agent", decidedAt: "", source: "" };
  assert.deepEqual(ruleViolations([rule], { ...base, boundaries: rule.requiredBoundaries, choice: agentChoice }), ["unit-debug-owner-gate: needs the owner's choice"]);
  const ownerChoice = { ...agentChoice, decidedBy: "Kawasaki Jun (owner)" };
  assert.deepEqual(ruleViolations([rule], { ...base, boundaries: rule.requiredBoundaries, choice: ownerChoice }), []);
  assert.deepEqual(ruleViolations([rule], { ...base, kind: "ship", choice: undefined }), [], "other kinds are not covered");
});

test("the 609cbf debug decisions in the data keep the rule (AWAI-4357)", () => {
  const r = Object.fromEntries(decide(data()).map((x) => [x.questionId, x]));
  assert.equal(r["q-609cbf-firstrun-path"].status, "decided");
  assert.equal(r["q-609cbf-firstrun-path"].choice!.optionId, "firstrun-walk");
  assert.equal(r["q-609cbf-firstrun-lock"].status, "decided");
  assert.equal(r["q-609cbf-firstrun-lock"].choice!.optionId, "lock-test-pin-cleared");
});

test("standing policy: only an approved, unexpired policy covering kind, unit and option counts as the owner's choice", () => {
  const d = JSON.parse(readFileSync(new URL("./decisions-7735hs.json", import.meta.url), "utf8")) as Decisions;
  const base = d.questions.find((q) => q.questionId === "q-609cbf-adb-transport")!;
  const q = { ...base, choice: { optionId: "adbt-kvm-only", decidedBy: "policy:unit-debug-609cbf-v1", decidedAt: "2026-12-10T00:00:00Z", source: "x" } };
  const draft = [{ ...d.standingPolicies![0], status: "draft" as const }];
  assert.match(ownerChoiceGap(q, draft), /is draft/);
  const ok = [{ ...draft[0], status: "approved" as const, approvedBy: "Kawasaki Jun (owner)", approvedAt: "2026-12-09T12:00:00Z" }];
  assert.equal(ownerChoiceGap(q, ok), "");
  assert.deepEqual(ruleViolations(d.rules, q, ok), []);
  assert.match(ownerChoiceGap({ ...q, choice: { ...q.choice, optionId: "adbt-agent-access" } }, ok), /does not allow adbt-agent-access/);
  assert.match(ownerChoiceGap({ ...q, choice: { ...q.choice, decidedAt: "2027-01-01T00:00:00Z" } }, ok), /expired/);
  assert.match(ownerChoiceGap({ ...q, unit: "7735hs" }, ok), /does not cover unit 7735hs/);
  assert.match(ownerChoiceGap(q, [{ ...ok[0], approvedBy: "agent" }]), /no owner approval/);
});

test("recordChoice writes the owner's words, refuses a PIN-like quote, a second choice and an uncovered policy use", () => {
  const d = JSON.parse(readFileSync(new URL("./decisions-7735hs.json", import.meta.url), "utf8")) as Decisions;
  // Independent of the live decision state: this test works on an undecided copy of the question.
  d.questions = d.questions.map((q) => q.questionId === "q-609cbf-adb-transport-2" ? { ...q, choice: undefined, outcome: undefined } as typeof q : q);
  const a = { questionId: "q-609cbf-adb-transport-2", optionId: "adbt2-owner-wifi", by: "Kawasaki Jun (owner)", quote: "Wi-Fi に入れた", at: "2026-12-09T03:10:00Z" };
  const next = recordChoice(d, a);
  assert.equal(next.questions.find((q) => q.questionId === a.questionId)!.choice!.optionId, "adbt2-owner-wifi");
  assert.equal(d.questions.find((q) => q.questionId === a.questionId)!.choice, undefined, "input is not mutated");
  assert.throws(() => recordChoice(next, a), /already has a choice/);
  assert.throws(() => recordChoice(d, { ...a, quote: "PIN は 370619 で" }), /4-8 digit/);
  assert.throws(() => recordChoice(d, { ...a, by: "agent" }), /must name the owner/);
  const pol = { ...d, standingPolicies: [{ ...d.standingPolicies![0], allowedOptions: [...d.standingPolicies![0].allowedOptions, "adbt2-kvm-only"] }] };
  const viaPolicy = recordChoice(pol, { ...a, optionId: "adbt2-kvm-only", by: "policy:unit-debug-609cbf-v1" });
  assert.equal(viaPolicy.standingPolicies![0].uses!.at(-1)!.optionId, "adbt2-kvm-only");
  assert.throws(() => recordChoice(pol, { ...a, optionId: "adbt2-rc-with-patch", by: "policy:unit-debug-609cbf-v1" }), /does not allow/);
  assert.throws(() => recordChoice(d, { ...a, optionId: "adbt2-kvm-only", by: "policy:unit-debug-609cbf-v1" }), /does not allow/);
  const drafted = { ...pol, standingPolicies: [{ ...pol.standingPolicies[0], status: "draft" as const }] };
  assert.throws(() => recordChoice(drafted, { ...a, optionId: "adbt2-kvm-only", by: "policy:unit-debug-609cbf-v1" }), /is draft/);
  assert.equal(quoteLeak("build 1796450126, 2026-12-09T02:50:00Z"), "");
});
