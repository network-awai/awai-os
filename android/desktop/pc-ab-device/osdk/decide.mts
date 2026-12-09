#!/usr/bin/env node
// decide.mts: compute the recommendation for each DecisionQuestion of awai-7735hs-decisions (AWAI-4335).
//
//   node decide.mts [--json] [--objects] [decisions-7735hs.json]
//
// The rule, in order (README "Ship decisions"):
//   1. Hard requirements. An option with a breaksRequirement is infeasible and ranks last.
//   2. Theory of constraints. The owner's approvals are the constraint resource of the ship line: every task
//      with gate owner-approval spends it. Fewer owner approvals ranks first (exploit the constraint; batch the
//      work so it passes the constraint once).
//   3. Critical path. Each task's expected duration is the PERT mean (o + 4m + p) / 6. The longest path through
//      the option's task graph (CPM) plus failureProbability x reworkHours is the expected lead time.
//   4. Expected cost: the sum of the task means, plus the expected rework, plus perUnitHours x the likely units.
//   For method break-even (a reusable investment off the ship path): cost(n) = fixedHours + perUseHours x n for n
//   uses, ranked at the likely forecast; the break-even use count and the low/high forecasts are reported.
//
// Pure functions; nothing is written anywhere. --objects prints the objects in the shape of the
// awai-7735hs-decisions ontology (record-decision-question / record-decision-option / record-plan-task).
import { readFileSync, writeFileSync } from "node:fs";

export type Task = {
  taskId: string; questionId: string; issueKey: string; title: string; gate: string;
  optimisticHours: number; likelyHours: number; pessimisticHours: number;
  dependsOn: string[]; estimateBasis: string; confidence: string;
  /** Which fact a field's value rests on, by field name (AWAI-4347). */
  basisFacts?: Record<string, string>;
};
export type Option = {
  optionId: string; label: string; taskIds: string[]; extraDependsOn?: Record<string, string[]>;
  breaksRequirement: string; failureProbability: number; reworkHours: number;
  perUnitHours?: number; fixedHours?: number; perUseHours?: number; note?: string; sharedWith?: string;
  /** Which fact a field's value rests on, by field name (AWAI-4347): explains a score change by its cause. */
  basisFacts?: Record<string, string>;
};
export type Forecast = { low: number; likely: number; high: number; basis: string; confidence: string };
export type Choice = { optionId: string; decidedBy: string; decidedAt: string; source: string };
/**
 * A rule the decisions must keep (AWAI-4357). A question whose kind matches appliesTo is "rule-blocked" until
 * it complies: when requireOwnerChoice, the owner must have chosen (decidedBy names the owner); every
 * requiredBoundaries entry must be listed in the question's boundaries. Rules live in the data, so the agent and
 * the owner change them by a reviewed PR to the decisions file, not by memory.
 */
export type Rule = {
  ruleId: string; appliesTo: string; statement: string; requireOwnerChoice: boolean;
  requiredBoundaries: string[]; source: string;
};
export type Question = {
  questionId: string; issueKey: string; question: string; method: string; options: Option[];
  unitsForecast?: Forecast; usesForecast?: Forecast;
  /** measure-first: measurements the ranking waits on. */
  measurementsNeeded?: string[];
  /** The owner's choice, when one was given. */
  choice?: Choice;
  /** What kind of decision this is, for the rules (for example "unit-debug": a debug step that changes a fleet unit's state). */
  kind?: string;
  /** The limits the chosen path keeps (for example "no-account-linking"). */
  boundaries?: string[];
  /** The fleet unit the question is about (for example "609cbf"), for standing policies. */
  unit?: string;
};
/**
 * A standing policy (AWAI-4357 TT, toc-unit-readback.json inj-standing-policy): the owner approves it once, and
 * from then on a choice recorded as decidedBy "policy:<policyId>" meets a rule's requireOwnerChoice, but only when
 * the policy is approved, not revoked, not expired at the choice time, covers the question's kind and unit, and
 * allowlists the chosen option. A draft policy never counts. The agent writes drafts; only the owner approves.
 */
export type StandingPolicy = {
  policyId: string; appliesTo: string; units: string[]; allowedOptions: string[]; forbidden: string[];
  status: "draft" | "approved" | "revoked"; expiresAt: string; statement: string;
  approvedBy?: string; approvedAt?: string; source?: string;
  uses?: { questionId: string; optionId: string; at: string }[];
};
export type Decisions = { schema: string; recordedAt: string; issueKey: string; goal: string; facts: unknown[]; tasks: Task[]; questions: Question[]; rules?: Rule[]; standingPolicies?: StandingPolicy[] };

/** Why a policy does not cover this choice, or "" when it does. */
export function policyGap(p: StandingPolicy | undefined, q: Question, optionId: string, at: string): string {
  if (!p) return "no such policy";
  if (p.status !== "approved") return `policy ${p.policyId} is ${p.status}`;
  if (!p.approvedBy || !/owner/i.test(p.approvedBy)) return `policy ${p.policyId} has no owner approval`;
  if (Date.parse(at) >= Date.parse(p.expiresAt)) return `policy ${p.policyId} expired ${p.expiresAt}`;
  if (p.approvedAt && Date.parse(at) < Date.parse(p.approvedAt)) return `choice is older than policy ${p.policyId}`;
  if (q.kind !== p.appliesTo) return `policy ${p.policyId} does not cover kind ${q.kind}`;
  if (!q.unit || !p.units.includes(q.unit)) return `policy ${p.policyId} does not cover unit ${q.unit ?? "(none)"}`;
  if (!p.allowedOptions.includes(optionId)) return `policy ${p.policyId} does not allow ${optionId}`;
  return "";
}

/** Whether a recorded choice counts as the owner's: the owner chose, or an approved standing policy covers it. */
export function ownerChoiceGap(q: Question, policies: StandingPolicy[] = []): string {
  if (!q.choice) return "needs the owner's choice";
  if (/owner/i.test(q.choice.decidedBy)) return "";
  const m = /^policy:(.+)$/.exec(q.choice.decidedBy);
  if (!m) return "needs the owner's choice";
  const gap = policyGap(policies.find((p) => p.policyId === m[1]), q, q.choice.optionId, q.choice.decidedAt);
  return gap ? `needs the owner's choice (${gap})` : "";
}

/** A quote must not carry a secret: a run of 4 to 8 digits on its own reads like a PIN or code (nbr-record-leak). */
export function quoteLeak(quote: string): string {
  if (/(?<![\d:./-])\d{4,8}(?![\d:./-])/.test(quote)) return "the quote holds a 4-8 digit number (PIN or code?); record the decision words only";
  if (/password|パスワード|psk|passcode|暗証/i.test(quote) && /[:=：]\s*\S/.test(quote)) return "the quote looks like it holds a credential";
  return "";
}

/** Record a choice in the decisions (AWAI-4357 tt-auto-record). Throws instead of writing anything doubtful. */
export function recordChoice(d: Decisions, a: { questionId: string; optionId: string; by: string; quote: string; at: string }): Decisions {
  const q = d.questions.find((x) => x.questionId === a.questionId);
  if (!q) throw new Error(`no question ${a.questionId}`);
  if (!q.options.some((o) => o.optionId === a.optionId)) throw new Error(`${a.optionId} is not an option of ${a.questionId}`);
  if (q.choice) throw new Error(`${a.questionId} already has a choice (${q.choice.optionId}); add a new question to change it`);
  const leak = quoteLeak(a.quote);
  if (leak) throw new Error(leak);
  const choice: Choice = { optionId: a.optionId, decidedBy: a.by, decidedAt: a.at, source: a.quote };
  const policies = (d.standingPolicies ?? []).map((p) => ({ ...p }));
  const m = /^policy:(.+)$/.exec(a.by);
  if (m) {
    const p = policies.find((x) => x.policyId === m[1]);
    const gap = policyGap(p, q, a.optionId, a.at);
    if (gap) throw new Error(gap);
    p!.uses = [...(p!.uses ?? []), { questionId: a.questionId, optionId: a.optionId, at: a.at }];
  } else if (!/owner/i.test(a.by)) throw new Error(`decidedBy must name the owner or a policy:<id>, got ${a.by}`);
  return { ...d, standingPolicies: d.standingPolicies ? policies : undefined, questions: d.questions.map((x) => x === q ? { ...q, choice } : x) };
}

/** Which rules a question breaks, as "ruleId: what is missing". Empty when it complies or no rule applies. */
export function ruleViolations(rules: Rule[] = [], q: Question, policies: StandingPolicy[] = []): string[] {
  const out: string[] = [];
  for (const r of rules) {
    if (!q.kind || r.appliesTo !== q.kind) continue;
    const gap = r.requireOwnerChoice ? ownerChoiceGap(q, policies) : "";
    if (gap) out.push(`${r.ruleId}: ${gap}`);
    const have = new Set(q.boundaries ?? []);
    const missing = r.requiredBoundaries.filter((b) => !have.has(b));
    if (missing.length) out.push(`${r.ruleId}: boundaries missing ${missing.join(", ")}`);
  }
  return out;
}

export type Score = {
  optionId: string; label: string; feasible: boolean; breaksRequirement: string;
  ownerApprovals: number; criticalPath: string[]; criticalPathHours: number;
  expectedLeadTimeHours: number; expectedCostHours: number; leadTimeSdHours: number;
  costAt?: { low: number; likely: number; high: number }; rank: number;
};
export type Result = {
  questionId: string; issueKey: string; question: string; method: string; ranking: Score[]; recommendedOptionId: string; rationale: string;
  breakEvenUses?: number; status: "open" | "decided" | "awaiting-measurement" | "rule-blocked"; measurementsNeeded: string[]; choice?: Choice;
  ruleViolations: string[];
};

const round = (x: number) => Math.round(x * 100) / 100;
export const pertMean = (t: Pick<Task, "optimisticHours" | "likelyHours" | "pessimisticHours">) =>
  (t.optimisticHours + 4 * t.likelyHours + t.pessimisticHours) / 6;
export const pertVariance = (t: Pick<Task, "optimisticHours" | "pessimisticHours">) => ((t.pessimisticHours - t.optimisticHours) / 6) ** 2;

/** Longest path through the tasks (CPM over PERT means). Every dependency must be in the set. */
export function criticalPath(tasks: Task[], extra: Record<string, string[]> = {}) {
  const byId = new Map(tasks.map((t) => [t.taskId, t]));
  const deps = (t: Task) => [...t.dependsOn, ...(extra[t.taskId] ?? [])];
  for (const t of tasks) for (const d of deps(t)) if (!byId.has(d)) throw new Error(`${t.taskId} needs ${d}, which is not in the plan`);
  const finish = new Map<string, number>();
  const before = new Map<string, string | null>();
  const visiting = new Set<string>();
  const visit = (t: Task): number => {
    const known = finish.get(t.taskId);
    if (known !== undefined) return known;
    if (visiting.has(t.taskId)) throw new Error(`cycle at ${t.taskId}`);
    visiting.add(t.taskId);
    let start = 0, from: string | null = null;
    for (const d of deps(t)) { const f = visit(byId.get(d)!); if (f > start) { start = f; from = d; } }
    visiting.delete(t.taskId);
    const f = start + pertMean(t);
    finish.set(t.taskId, f); before.set(t.taskId, from);
    return f;
  };
  let end = 0, last: string | null = null;
  for (const t of tasks) { const f = visit(t); if (f > end) { end = f; last = t.taskId; } }
  const path: string[] = [];
  for (let at = last; at; at = before.get(at) ?? null) path.unshift(at);
  const sd = Math.sqrt(path.reduce((s, id) => s + pertVariance(byId.get(id)!), 0));
  return { hours: end, path, sdHours: sd };
}

export function scoreOption(d: Decisions, q: Question, o: Option): Score {
  const byId = new Map(d.tasks.map((t) => [t.taskId, t]));
  const tasks = o.taskIds.map((id) => { const t = byId.get(id); if (!t) throw new Error(`${o.optionId}: unknown task ${id}`); return t; });
  const cp = tasks.length ? criticalPath(tasks, o.extraDependsOn) : { hours: 0, path: [], sdHours: 0 };
  const rework = o.failureProbability * o.reworkHours;
  const units = q.unitsForecast?.likely ?? 0;
  const score: Score = {
    optionId: o.optionId, label: o.label, feasible: !o.breaksRequirement, breaksRequirement: o.breaksRequirement,
    ownerApprovals: tasks.filter((t) => t.gate === "owner-approval").length,
    criticalPath: cp.path, criticalPathHours: round(cp.hours), leadTimeSdHours: round(cp.sdHours),
    expectedLeadTimeHours: round(cp.hours + rework),
    expectedCostHours: round(tasks.reduce((s, t) => s + pertMean(t), 0) + rework + (o.perUnitHours ?? 0) * units),
    rank: 0,
  };
  if (q.method === "break-even") {
    const f = q.usesForecast!;
    const cost = (n: number) => round((o.fixedHours ?? 0) + (o.perUseHours ?? 0) * n + rework);
    score.costAt = { low: cost(f.low), likely: cost(f.likely), high: cost(f.high) };
    score.expectedCostHours = score.costAt.likely;
  }
  return score;
}

/** Lead-time difference that counts: zero when it is within the larger standard deviation of the two critical paths. */
export const leadTimeGap = (a: Score, b: Score) => {
  const gap = a.expectedLeadTimeHours - b.expectedLeadTimeHours;
  return Math.abs(gap) <= Math.max(a.leadTimeSdHours, b.leadTimeSdHours) ? 0 : gap;
};
const byRule = (method: string) => (a: Score, b: Score) =>
  Number(b.feasible) - Number(a.feasible) ||
  (method !== "toc-cpm" ? 0 : a.ownerApprovals - b.ownerApprovals || leadTimeGap(a, b)) ||
  a.expectedCostHours - b.expectedCostHours;

export function decide(d: Decisions): Result[] {
  if (d.schema !== "awai.7735hs.decisions.v1") throw new Error(`unknown schema ${d.schema}`);
  return d.questions.map((q) => {
    if (!["toc-cpm", "break-even", "measure-first"].includes(q.method)) throw new Error(`${q.questionId}: unknown method ${q.method}`);
    if (q.choice && !q.options.some((o) => o.optionId === q.choice!.optionId)) throw new Error(`${q.questionId}: chosen option ${q.choice.optionId} is not an option`);
    const measurementsNeeded = q.method === "measure-first" ? q.measurementsNeeded ?? [] : [];
    if (q.method === "measure-first" && !measurementsNeeded.length) throw new Error(`${q.questionId}: measure-first needs measurementsNeeded`);
    const ranking = q.options.map((o) => scoreOption(d, q, o)).sort(byRule(q.method));
    ranking.forEach((s, i) => { s.rank = i + 1; });
    const [best, next] = ranking;
    if (!best?.feasible) throw new Error(`${q.questionId}: no feasible option`);
    const violations = ruleViolations(d.rules, q, d.standingPolicies);
    const status = violations.length ? "rule-blocked" : q.choice ? "decided" : measurementsNeeded.length ? "awaiting-measurement" : "open";
    const result: Result = { questionId: q.questionId, issueKey: q.issueKey, question: q.question, method: q.method, ranking, recommendedOptionId: best.optionId, rationale: "", status, measurementsNeeded, choice: q.choice, ruleViolations: violations };
    if (q.method === "break-even") {
      const [a, b] = q.options;
      const perUseGap = Math.abs((a.perUseHours ?? 0) - (b.perUseHours ?? 0));
      const fixedGap = Math.abs((a.fixedHours ?? 0) - (b.fixedHours ?? 0)) + Math.abs(a.failureProbability * a.reworkHours - b.failureProbability * b.reworkHours);
      result.breakEvenUses = perUseGap ? round(fixedGap / perUseGap) : Infinity;
      const f = q.usesForecast!;
      result.rationale = `cost at the likely ${f.likely} uses: ${best.expectedCostHours} h vs ${next?.expectedCostHours} h; break-even at ${result.breakEvenUses} uses (forecast ${f.low}-${f.high}, ${f.confidence} confidence). Off the ship path: schedule it in the wait for an owner approval.`;
    } else if (q.method === "measure-first") {
      const out = ranking.filter((s) => !s.feasible).map((s) => s.optionId);
      result.rationale = `provisional: ranked by feasibility, then expected cost (${best.expectedCostHours} h); the ranking waits on ${measurementsNeeded.join("; ")}.` +
        (out.length ? ` Ruled out by a hard requirement: ${out.join(", ")}.` : "");
    } else {
      const why = !next ? "only option" : !next.feasible ? `the others break a requirement (${next.optionId}: ${next.breaksRequirement})`
        : best.ownerApprovals < next.ownerApprovals ? `${best.ownerApprovals} owner approvals instead of ${next.ownerApprovals} (the constraint)`
        : leadTimeGap(best, next) < 0 ? `same owner approvals (${best.ownerApprovals}); expected lead time ${best.expectedLeadTimeHours} h vs ${next.expectedLeadTimeHours} h, more than one standard deviation (${Math.max(best.leadTimeSdHours, next.leadTimeSdHours)} h)`
        : `same owner approvals (${best.ownerApprovals}) and lead times within one standard deviation (${best.expectedLeadTimeHours} h vs ${next.expectedLeadTimeHours} h); expected cost ${best.expectedCostHours} h vs ${next.expectedCostHours} h`;
      result.rationale = `${why}. Critical path: ${best.criticalPath.join(" > ")} (${best.criticalPathHours} h, sd ${best.leadTimeSdHours} h).`;
    }
    if (q.choice && q.choice.optionId !== best.optionId) result.rationale += ` The owner chose ${q.choice.optionId}, not the recommendation.`;
    if (violations.length) result.rationale += ` Rule-blocked: ${violations.join("; ")}.`;
    return result;
  });
}

/** The objects for the awai-7735hs-decisions ontology, property names as declared there. */
export function toOsdkObjects(d: Decisions, results: Result[], computedAt = d.recordedAt) {
  const join = (xs: string[]) => xs.join(",");
  return {
    DecisionQuestion: results.map((r) => ({
      questionId: r.questionId, issueKey: r.issueKey, question: r.question, goal: d.goal, method: r.method,
      recommendedOptionId: r.recommendedOptionId, ranking: r.ranking.map((s) => s.optionId).join(">"), rationale: r.rationale, computedAt,
      status: r.status, measurementsNeeded: r.measurementsNeeded.join(";"), chosenOptionId: r.choice?.optionId ?? "",
      decidedBy: r.choice?.decidedBy ?? "", decidedAt: r.choice?.decidedAt ?? null, decisionSource: r.choice?.source ?? "",
    })),
    DecisionOption: d.questions.flatMap((q) => q.options.map((o) => {
      const s = results.find((r) => r.questionId === q.questionId)!.ranking.find((x) => x.optionId === o.optionId)!;
      return {
        optionId: o.optionId, questionId: q.questionId, label: o.label, taskIds: join(o.taskIds), breaksRequirement: o.breaksRequirement,
        failureProbability: o.failureProbability, reworkHours: o.reworkHours, fixedHours: o.fixedHours ?? 0, perUseHours: o.perUseHours ?? 0, note: o.note ?? "", basisFacts: JSON.stringify(o.basisFacts ?? {}),
        feasible: s.feasible, ownerApprovals: s.ownerApprovals, criticalPathHours: s.criticalPathHours,
        expectedLeadTimeHours: s.expectedLeadTimeHours, expectedCostHours: s.expectedCostHours, rank: s.rank,
      };
    })),
    PlanTask: d.tasks.map((t) => ({ ...t, dependsOn: join(t.dependsOn), basisFacts: JSON.stringify(t.basisFacts ?? {}) })),
  };
}

function arg(argv: string[], name: string): string {
  const i = argv.indexOf(name);
  if (i < 0 || !argv[i + 1]) throw new Error(`missing ${name}`);
  return argv[i + 1];
}

function main(argv: string[]) {
  if (argv[0] === "record") {
    // node decide.mts record FILE --question Q --option O --by "Name (owner)"|policy:ID --quote "the decision words" [--at ISO]
    const file = argv[1];
    const d = JSON.parse(readFileSync(file, "utf8")) as Decisions;
    const i = argv.indexOf("--at");
    const next = recordChoice(d, { questionId: arg(argv, "--question"), optionId: arg(argv, "--option"), by: arg(argv, "--by"), quote: arg(argv, "--quote"), at: i >= 0 ? argv[i + 1] : new Date().toISOString().replace(/\.\d+Z$/, "Z") });
    decide(next);
    writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
    const q = next.questions.find((x) => x.questionId === arg(argv, "--question"))!;
    console.log(`recorded ${q.questionId} = ${q.choice!.optionId} (${q.choice!.decidedBy}, ${q.choice!.decidedAt})`);
    return;
  }
  const file = argv.find((a) => !a.startsWith("--")) ?? new URL("decisions-7735hs.json", import.meta.url).pathname;
  const d = JSON.parse(readFileSync(file, "utf8")) as Decisions;
  const results = decide(d);
  if (argv.includes("--objects")) return console.log(JSON.stringify(toOsdkObjects(d, results), null, 2));
  if (argv.includes("--json")) return console.log(JSON.stringify(results, null, 2));
  for (const r of results) {
    const chose = r.choice ? `\n  owner chose: ${r.choice.optionId} (${r.choice.decidedBy}, ${r.choice.decidedAt}, ${r.choice.source})` : "";
    console.log(`\n${r.issueKey} ${r.question} [${r.status}]\n  recommended: ${r.recommendedOptionId}${chose}\n  ${r.rationale}`);
    for (const v of r.ruleViolations) console.log(`  rule: ${v}`);
    for (const s of r.ranking) {
      const cost = s.costAt ? `cost ${s.costAt.low}/${s.costAt.likely}/${s.costAt.high} h (low/likely/high uses)` : `owner ${s.ownerApprovals}, lead ${s.expectedLeadTimeHours} h, cost ${s.expectedCostHours} h`;
      console.log(`  ${s.rank}. ${s.optionId}${s.feasible ? "" : " [infeasible]"}: ${cost}`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
