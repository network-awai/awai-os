// Standing delegations: decisions the agent takes itself when every guard holds (owner decision 2026-12-09).
//
// TOC: the owner had become the constraint of the RC loop and of gad's disk buffer. Every RC and every
// deletion waited for a chat approval although the agent had already measured everything the owner was
// asked about. A delegation subordinates those decisions to measured guards instead: the agent gathers
// the facts, this evaluator checks each guard, and the agent acts only when all pass. Any failed guard,
// any unknown fact, or anything outside the policy's scope goes back to the owner with the failed guards
// named. The agent never widens a policy; only the owner edits delegation.json.
//
//   node delegate.mts check POLICY_ID FACTS.json [--in delegation.json]
//   node delegate.mts grant-limit FACTS.json --state SIGNER_STATE_DIR --limit N --hours H --basis TEXT
import { readFileSync, writeFileSync, existsSync } from "node:fs";

export type Guard =
  | { id: string; text: string; fact: string; op: "true" }
  | { id: string; text: string; fact: string; op: "false" }
  | { id: string; text: string; fact: string; op: ">=" | "<="; value: number }
  | { id: string; text: string; fact: string; op: "in"; values: string[] };
export type Policy = { policyId: string; status: "active" | "suspended"; grantedBy: string; grantedAt: string;
  scope: string; allows: string[]; neverAllows: string[]; guards: Guard[]; onFail: string; review: string };
export type Delegation = { schema: string; policies: Policy[] };
export type Facts = Record<string, boolean | number | string | null | undefined>;
export type Verdict = { policyId: string; allowed: boolean; failed: { id: string; text: string; got: unknown }[];
  unknown: string[] };

function holds(g: Guard, v: Facts[string]): boolean {
  switch (g.op) {
    case "true": return v === true;
    case "false": return v === false;
    case ">=": return typeof v === "number" && v >= g.value;
    case "<=": return typeof v === "number" && v <= g.value;
    case "in": return typeof v === "string" && g.values.includes(v);
  }
}

/** Every guard must hold; a missing fact is unknown and fails closed. A suspended policy allows nothing. */
export function evaluate(p: Policy, facts: Facts): Verdict {
  const failed: Verdict["failed"] = [], unknown: string[] = [];
  if (p.status !== "active") failed.push({ id: "policy-active", text: "policy is active", got: p.status });
  for (const g of p.guards) {
    const v = facts[g.fact];
    if (v === undefined || v === null) { unknown.push(g.fact); failed.push({ id: g.id, text: g.text, got: "unknown" }); continue; }
    if (!holds(g, v)) failed.push({ id: g.id, text: g.text, got: v });
  }
  return { policyId: p.policyId, allowed: failed.length === 0, failed, unknown };
}

/** Structural checks: unique ids, guards present, an onFail route, and nothing both allowed and forbidden. */
export function validate(d: Delegation): string[] {
  const errs: string[] = [], ids = new Set<string>();
  for (const p of d.policies) {
    if (ids.has(p.policyId)) errs.push(`duplicate policy ${p.policyId}`); ids.add(p.policyId);
    if (!p.guards.length) errs.push(`${p.policyId}: no guards`);
    if (!p.onFail) errs.push(`${p.policyId}: no onFail route`);
    const g = new Set<string>();
    for (const x of p.guards) { if (g.has(x.id)) errs.push(`${p.policyId}: duplicate guard ${x.id}`); g.add(x.id); }
    for (const a of p.allows) if (p.neverAllows.includes(a)) errs.push(`${p.policyId}: ${a} both allowed and never allowed`);
  }
  return errs;
}

function main(argv: string[]) {
  const i = argv.indexOf("--in");
  const d: Delegation = JSON.parse(readFileSync(i >= 0 ? argv[i + 1] : new URL("./delegation.json", import.meta.url), "utf8"));
  if (argv[0] === "validate") { const e = validate(d); console.log(e.length ? e.join("\n") : "ok"); process.exitCode = e.length ? 1 : 0; return; }
  if (argv[0] === "grant-limit") {
    const arg = (k: string) => { const j = argv.indexOf(k); return j >= 0 ? argv[j + 1] : undefined; };
    const state = arg("--state"), limit = Number(arg("--limit")), hours = Number(arg("--hours") ?? 12), basis = arg("--basis");
    if (!state || !existsSync(state) || !Number.isInteger(limit) || !(hours > 0 && hours <= 24) || !basis) {
      console.error("usage: delegate.mts grant-limit FACTS.json --state DIR --limit N --hours H<=24 --basis TEXT"); process.exitCode = 2; return; }
    const p = d.policies.find(x => x.policyId === "signer-limit")!;
    const facts = { ...JSON.parse(readFileSync(argv[1], "utf8")), requestedLimit: limit };
    const v = evaluate(p, facts);
    for (const f of v.failed) console.log(`  failed ${f.id}: ${f.text} (got ${JSON.stringify(f.got)})`);
    if (!v.allowed) { console.log(`signer-limit: refused -> ${p.onFail}`); process.exitCode = 1; return; }
    const expires = new Date(Date.now() + hours * 3600e3).toISOString();
    writeFileSync(`${state}/limit.json`, JSON.stringify({ policy: "signer-limit", limit, expires, basis, decidedAt: new Date().toISOString() }) + "\n");
    console.log(`signer-limit: allowed, limit ${limit} until ${expires}`);
    return;
  }
  if (argv[0] !== "check" || !argv[1] || !argv[2]) { console.error("usage: delegate.mts check POLICY FACTS.json | validate"); process.exitCode = 2; return; }
  const p = d.policies.find(x => x.policyId === argv[1]);
  if (!p) { console.error(`no policy ${argv[1]}`); process.exitCode = 2; return; }
  const v = evaluate(p, JSON.parse(readFileSync(argv[2], "utf8")));
  console.log(v.allowed ? `${p.policyId}: allowed (${p.guards.length} guards hold)` : `${p.policyId}: refused -> ${p.onFail}`);
  for (const f of v.failed) console.log(`  failed ${f.id}: ${f.text} (got ${JSON.stringify(f.got)})`);
  process.exitCode = v.allowed ? 0 : 1;
}
if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
