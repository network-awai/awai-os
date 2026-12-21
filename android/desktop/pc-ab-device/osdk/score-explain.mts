#!/usr/bin/env node
// score-explain.mts: why an option's score changed between two versions of the decision data (AWAI-4347).
//
//   node score-explain.mts <before.json> [after.json] [--json | --objects]
//
// The score functions are the ones decide.mts ranks by (SCORE_FUNCTIONS below): expected cost, expected lead
// time, owner approvals and feasibility. For each option present in both versions, every input that differs
// (a task field, a task added or removed, an option field, a forecast) is one player, and the change in each
// score is split among them by Shapley value: the average, over every order of applying the changes to the
// "before" data, of the score change the input causes when it is applied. Contributions add up exactly to the
// change (efficiency), so nothing is left unexplained; inputs that interact (perUseHours x uses) share the
// interaction evenly. Above MAX_PLAYERS changed inputs it falls back to one-at-a-time and reports the residual.
//
// The cause of an input change is the fact named in that task's or option's basisFacts for the field, if any.
// Pure functions; nothing is written anywhere. --objects prints ScoreFunction / ScoreSnapshot / ScoreChange /
// ScoreContribution / DecisionFact rows for the awai-7735hs-decisions ontology.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { scoreOption, type Decisions, type Option, type Question, type Score, type Task } from "./decide.mts";

export const SCORE_FUNCTIONS = {
  "expected-cost-v1": {
    metric: "expectedCostHours",
    formula: "toc-cpm / measure-first: sum of PERT means (o+4m+p)/6 of the option's tasks + failureProbability x reworkHours + perUnitHours x units.likely; break-even: fixedHours + perUseHours x uses.likely + failureProbability x reworkHours",
  },
  "expected-lead-time-v1": {
    metric: "expectedLeadTimeHours",
    formula: "longest path through the option's tasks (CPM over PERT means, dependsOn + extraDependsOn) + failureProbability x reworkHours",
  },
  "owner-approvals-v1": { metric: "ownerApprovals", formula: "count of the option's tasks whose gate is owner-approval" },
  "feasible-v1": { metric: "feasible", formula: "1 when breaksRequirement is empty, else 0" },
} as const;
export type FunctionId = keyof typeof SCORE_FUNCTIONS;
const METRIC = (s: Score, f: FunctionId) => { const v = s[SCORE_FUNCTIONS[f].metric]; return typeof v === "boolean" ? Number(v) : v as number; };
export const MAX_PLAYERS = 10;

/** One changed input of an option. apply() writes the "after" value into a copy of the data. */
type Player = { ref: string; kind: "task" | "option" | "forecast" | "question"; field: string; before: unknown; after: unknown; causeFactId: string; apply: (d: Decisions) => void };

const clone = <T,>(x: T): T => structuredClone(x);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const round = (x: number) => Math.round(x * 1000) / 1000;
const qOf = (d: Decisions, id: string) => d.questions.find((q) => q.questionId === id);
const oOf = (q: Question | undefined, id: string) => q?.options.find((o) => o.optionId === id);

export function changedInputs(before: Decisions, after: Decisions, questionId: string, optionId: string): Player[] {
  const qb = qOf(before, questionId)!, qa = qOf(after, questionId)!;
  const ob = oOf(qb, optionId)!, oa = oOf(qa, optionId)!;
  const players: Player[] = [];
  const optFields = new Set([...Object.keys(ob), ...Object.keys(oa)].filter((k) => !["label", "note", "basisFacts", "optionId"].includes(k)));
  for (const field of optFields) {
    const b = (ob as Record<string, unknown>)[field], a = (oa as Record<string, unknown>)[field];
    if (same(b, a)) continue;
    players.push({ ref: `option:${optionId}.${field}`, kind: "option", field, before: b ?? null, after: a ?? null, causeFactId: oa.basisFacts?.[field] ?? "",
      apply: (d) => { const o = oOf(qOf(d, questionId), optionId) as Record<string, unknown>; if (a === undefined) delete o[field]; else o[field] = clone(a); } });
  }
  // A method change brings its forecast with it (break-even cannot be scored without usesForecast): one player.
  const methodChanged = qb.method !== qa.method;
  if (methodChanged) players.push({ ref: `question:${questionId}.method`, kind: "question", field: "method+usesForecast", before: [qb.method, qb.usesForecast?.likely ?? null], after: [qa.method, qa.usesForecast?.likely ?? null], causeFactId: "",
    apply: (d) => { const q = qOf(d, questionId)!; q.method = qa.method; q.usesForecast = qa.usesForecast ? clone(qa.usesForecast) : undefined; } });
  for (const f of ["usesForecast", "unitsForecast"] as const) {
    const b = qb[f]?.likely, a = qa[f]?.likely;
    if (b === a || (methodChanged && f === "usesForecast")) continue;
    players.push({ ref: `forecast:${questionId}.${f}.likely`, kind: "forecast", field: `${f}.likely`, before: b ?? null, after: a ?? null, causeFactId: "",
      apply: (d) => { const q = qOf(d, questionId)!; q[f] = qa[f] ? clone(qa[f]) : undefined; } });
  }
  const tb = new Map(before.tasks.map((t) => [t.taskId, t])), ta = new Map(after.tasks.map((t) => [t.taskId, t]));
  const ids = new Set([...ob.taskIds, ...oa.taskIds].flatMap((id) => [id, ...(ta.get(id)?.dependsOn ?? []), ...(tb.get(id)?.dependsOn ?? [])]));
  for (const id of ids) {
    const b = tb.get(id), a = ta.get(id);
    if (!a || !b) {
      if (!a && !b) continue;
      players.push({ ref: `task:${id}`, kind: "task", field: "(task)", before: b ? "present" : "absent", after: a ? "present" : "absent", causeFactId: "",
        apply: (d) => { d.tasks = d.tasks.filter((t) => t.taskId !== id); if (a) d.tasks.push(clone(a)); } });
      continue;
    }
    for (const field of ["optimisticHours", "likelyHours", "pessimisticHours", "gate", "dependsOn"] as const) {
      if (same(b[field], a[field])) continue;
      players.push({ ref: `task:${id}.${field}`, kind: "task", field, before: b[field], after: a[field], causeFactId: a.basisFacts?.[field] ?? "",
        apply: (d) => { const t = d.tasks.find((x) => x.taskId === id) as Task; (t as Record<string, unknown>)[field] = clone(a[field]); } });
    }
  }
  return players;
}

function evaluate(base: Decisions, players: Player[], subset: number, questionId: string, optionId: string, f: FunctionId): number {
  const d = clone(base);
  players.forEach((p, i) => { if (subset & (1 << i)) p.apply(d); });
  const q = qOf(d, questionId)!;
  // a task referenced but absent in this mixed state (added by one player, needed by another) scores as zero time
  const known = new Set(d.tasks.map((t) => t.taskId));
  const o: Option = { ...oOf(q, optionId)!, taskIds: oOf(q, optionId)!.taskIds.filter((id) => known.has(id)) };
  for (const t of d.tasks) t.dependsOn = t.dependsOn.filter((x) => known.has(x));
  if (o.extraDependsOn) o.extraDependsOn = Object.fromEntries(Object.entries(o.extraDependsOn).map(([k, v]) => [k, v.filter((x) => known.has(x) && o.taskIds.includes(x))]));
  return METRIC(scoreOption(d, q, o), f);
}

const factorial = (n: number): number => (n <= 1 ? 1 : n * factorial(n - 1));
/** Shapley value of each player for score function f; exact for up to MAX_PLAYERS players. */
export function shapley(base: Decisions, players: Player[], questionId: string, optionId: string, f: FunctionId) {
  const n = players.length, memo = new Map<number, number>();
  const v = (s: number) => { let x = memo.get(s); if (x === undefined) { x = evaluate(base, players, s, questionId, optionId, f); memo.set(s, x); } return x; };
  if (n > MAX_PLAYERS) {
    const values = players.map((_, i) => v(1 << i) - v(0));
    return { values, residual: v((1 << n) - 1) - v(0) - values.reduce((a, b) => a + b, 0), method: "one-at-a-time" as const };
  }
  const values = players.map((_, i) => {
    let phi = 0;
    for (let s = 0; s < 1 << n; s++) {
      if (s & (1 << i)) continue;
      const size = s.toString(2).replace(/0/g, "").length;
      phi += (factorial(size) * factorial(n - size - 1) / factorial(n)) * (v(s | (1 << i)) - v(s));
    }
    return phi;
  });
  return { values, residual: 0, method: "shapley" as const };
}

const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);
export function optionInputs(d: Decisions, questionId: string, optionId: string) {
  const q = qOf(d, questionId)!, o = oOf(q, optionId)!;
  const ids = new Set(o.taskIds);
  return { method: q.method, usesForecast: q.usesForecast?.likely ?? null, unitsForecast: q.unitsForecast?.likely ?? null,
    option: { ...o, label: undefined, note: undefined }, tasks: d.tasks.filter((t) => ids.has(t.taskId)).map((t) => ({ ...t, title: undefined, estimateBasis: undefined })) };
}

export type Contribution = { ref: string; kind: string; field: string; before: unknown; after: unknown; causeFactId: string; deltas: Partial<Record<FunctionId, number>> };
export type Change = {
  questionId: string; optionId: string; fromDigest: string; toDigest: string;
  before: Partial<Record<FunctionId, number>>; after: Partial<Record<FunctionId, number>>; method: string;
  residual: Partial<Record<FunctionId, number>>; contributions: Contribution[]; summary: string;
};

/** Every option present in both versions whose inputs changed, with each score's change split by input. */
export function explainChanges(before: Decisions, after: Decisions): Change[] {
  const out: Change[] = [];
  for (const qa of after.questions) {
    const qb = qOf(before, qa.questionId);
    if (!qb) continue;
    for (const oa of qa.options) {
      if (!oOf(qb, oa.optionId)) continue;
      const players = changedInputs(before, after, qa.questionId, oa.optionId);
      if (!players.length) continue;
      const change: Change = { questionId: qa.questionId, optionId: oa.optionId, fromDigest: digest(optionInputs(before, qa.questionId, oa.optionId)), toDigest: digest(optionInputs(after, qa.questionId, oa.optionId)),
        before: {}, after: {}, method: "", residual: {}, contributions: players.map((p) => ({ ref: p.ref, kind: p.kind, field: p.field, before: p.before, after: p.after, causeFactId: p.causeFactId, deltas: {} })), summary: "" };
      for (const f of Object.keys(SCORE_FUNCTIONS) as FunctionId[]) {
        change.before[f] = round(evaluate(before, players, 0, qa.questionId, oa.optionId, f));
        change.after[f] = round(evaluate(before, players, (1 << players.length) - 1, qa.questionId, oa.optionId, f));
        const actual = round(METRIC(scoreOption(after, qa, oa), f));
        if (actual !== change.after[f]) throw new Error(`${oa.optionId} ${f}: replaying the changed inputs gives ${change.after[f]}, the data gives ${actual}; an input is not modeled`);
        const s = shapley(before, players, qa.questionId, oa.optionId, f);
        change.method = s.method;
        change.residual[f] = round(s.residual);
        s.values.forEach((x, i) => { if (Math.abs(x) > 1e-9) change.contributions[i].deltas[f] = round(x); });
      }
      const fmt = (f: FunctionId) => `${SCORE_FUNCTIONS[f].metric} ${change.before[f]} -> ${change.after[f]}`;
      const top = [...change.contributions].sort((a, b) => Math.abs(b.deltas["expected-cost-v1"] ?? 0) - Math.abs(a.deltas["expected-cost-v1"] ?? 0))
        .filter((c) => c.deltas["expected-cost-v1"]).map((c) => `${c.ref} ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}: ${c.deltas["expected-cost-v1"]! > 0 ? "+" : ""}${c.deltas["expected-cost-v1"]} h${c.causeFactId ? ` (because ${c.causeFactId})` : ""}`);
      change.summary = `${fmt("expected-cost-v1")}; ${fmt("expected-lead-time-v1")}; ${fmt("owner-approvals-v1")}.${top.length ? ` Cost: ${top.join("; ")}.` : ""}`;
      out.push(change);
    }
  }
  return out;
}

/** Rows for the awai-7735hs-decisions ontology. */
export function toScoreObjects(before: Decisions, after: Decisions, changes: Change[], fromRevision: string, toRevision: string, computedAt: string) {
  const snapId = (c: Change, side: "from" | "to") => `${c.optionId}@${side === "from" ? c.fromDigest : c.toDigest}`;
  const changeId = (c: Change) => `${c.optionId}:${c.fromDigest}->${c.toDigest}`;
  const snapshots = new Map<string, Record<string, unknown>>();
  for (const c of changes) for (const side of ["from", "to"] as const) {
    const values = side === "from" ? c.before : c.after;
    snapshots.set(snapId(c, side), { snapshotId: snapId(c, side), questionId: c.questionId, optionId: c.optionId, inputsDigest: side === "from" ? c.fromDigest : c.toDigest,
      sourceRevision: side === "from" ? fromRevision : toRevision, expectedCostHours: values["expected-cost-v1"], expectedLeadTimeHours: values["expected-lead-time-v1"],
      ownerApprovals: values["owner-approvals-v1"], feasible: values["feasible-v1"] === 1, functionIds: Object.keys(SCORE_FUNCTIONS).join(","), computedAt });
  }
  const facts = new Map([...before.facts, ...after.facts].map((f) => { const x = f as { id: string; statement: string; source: string }; return [x.id, { factId: x.id, statement: x.statement, source: x.source }]; }));
  return {
    ScoreFunction: Object.entries(SCORE_FUNCTIONS).map(([functionId, f]) => ({ functionId, metric: f.metric, formula: f.formula, sourcePath: "android/desktop/pc-ab-device/osdk/score-explain.mts" })),
    ScoreSnapshot: [...snapshots.values()],
    ScoreChange: changes.map((c) => ({ changeId: changeId(c), questionId: c.questionId, optionId: c.optionId, fromSnapshotId: snapId(c, "from"), toSnapshotId: snapId(c, "to"),
      costDeltaHours: round(c.after["expected-cost-v1"]! - c.before["expected-cost-v1"]!), leadTimeDeltaHours: round(c.after["expected-lead-time-v1"]! - c.before["expected-lead-time-v1"]!),
      ownerApprovalsDelta: c.after["owner-approvals-v1"]! - c.before["owner-approvals-v1"]!, attributionMethod: c.method, residualCostHours: c.residual["expected-cost-v1"] ?? 0, summary: c.summary, computedAt })),
    ScoreContribution: changes.flatMap((c) => c.contributions.map((x) => ({ contributionId: `${changeId(c)}#${x.ref}`, changeId: changeId(c), inputRef: x.ref, inputKind: x.kind, field: x.field,
      before: JSON.stringify(x.before), after: JSON.stringify(x.after), costDeltaHours: x.deltas["expected-cost-v1"] ?? 0, leadTimeDeltaHours: x.deltas["expected-lead-time-v1"] ?? 0,
      ownerApprovalsDelta: x.deltas["owner-approvals-v1"] ?? 0, feasibleDelta: x.deltas["feasible-v1"] ?? 0, causeFactId: x.causeFactId }))),
    DecisionFact: [...facts.values()],
  };
}

function main(argv: string[]) {
  const files = argv.filter((a) => !a.startsWith("--"));
  if (!files.length) throw new Error("usage: score-explain.mts <before.json> [after.json] [--json | --objects]");
  const before = JSON.parse(readFileSync(files[0], "utf8")) as Decisions;
  const afterFile = files[1] ?? new URL("decisions-7735hs.json", import.meta.url).pathname;
  const after = JSON.parse(readFileSync(afterFile, "utf8")) as Decisions;
  const changes = explainChanges(before, after);
  if (argv.includes("--objects")) return console.log(JSON.stringify(toScoreObjects(before, after, changes, before.recordedAt, after.recordedAt, after.recordedAt), null, 2));
  if (argv.includes("--json")) return console.log(JSON.stringify(changes, null, 2));
  for (const c of changes) console.log(`\n${c.questionId} ${c.optionId} (${c.method})\n  ${c.summary}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
