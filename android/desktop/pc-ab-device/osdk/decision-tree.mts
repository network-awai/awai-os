// Which decisions really need the owner, and what happens if the owner says nothing (AWAI-4357).
//
// The owner had become the constraint: 14 questions waited, and the work behind them waited too. Each question now walks
// a small tree (decision-queue.json). It ends at the agent, at a measurement, at nothing (the question went away), or at the
// owner. A question that ends at the owner always says what happens without an answer. That is never the thing being asked
// for, so nothing is done in the owner's name, and other work goes on meanwhile.
//
// Owner, 2026-12-11: 「判断も osdk agent で 制約理論, tree に基づいて判断, linear initiative を指標に」. So the agent judges every question:
// judge() compares the options on the constraint first, then on the Linear initiative. A question whose best option is to leave
// things as they are needs nobody. Only a change of a RESERVED kind still goes to the owner, with the agent's choice in it.
//
// The tree grants nothing. Delegated work still goes through delegate.mts, whose policies only the owner edits; a fact that
// is missing sends the question to the owner. At most ASK_MAX questions are put to the owner, once a day, soonest first.
//
//   node decision-tree.mts [list|ask|objects|check] [--in decision-queue.json] [--blockers blockers-7735hs.json] [--now ISO]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** What only the owner decides. Being asked to keep things moving does not move any of these. */
export const RESERVED = ["ship", "other-unit-or-channel", "signing-key", "boot-chain", "wipe", "access-grant", "credential", "money", "message-to-others",
  "permanent-deletion", "others-repository", "production-deploy", "delegation-scope", "owner-hold"] as const;
/** The owner's until 2026-12-11. Now judged like the rest, so only what cannot be undone, or is not the owner's own, goes back. */
export const JUDGED = ["architecture", "owner-policy"] as const;
export const ASK_MAX = 3;
const HOUR = 3600e3;

/** One way to settle a question. Effects are 1 better, 0 none or not measured, -1 worse, each against things as they are. */
export type Option = {
  id: string; label: string;
  /** Exactly one option leaves things as they are. */
  asIs?: boolean;
  /** On the present constraint (the drum). */
  constraint: -1 | 0 | 1;
  /** On the measure of the item's Linear initiative. */
  initiative: -1 | 0 | 1;
  /** A standing rule it would break. Such an option is never chosen. */
  breaks?: string;
  basis: string;
};
export type Initiative = { id: string; name: string; measure: string; value: string; health: string; readAt: string };
export type Item = {
  itemId: string; issueKey: string; question: string;
  /** Proposed needsOwner actions (blockerId/actionId) and route edges or questions this item stands for. */
  covers: string[];
  /** Still to be decided? false closes the item. */
  live: boolean;
  /** One of RESERVED, or "none". Null is unknown. */
  reserved: string | null;
  /** The result of delegate.mts for a policy that covers it. */
  delegated?: { policyId: string; allowed: boolean };
  /** A measurement that would settle it, when there is one. */
  measure?: string;
  reversible: boolean | null;
  /** Only this owner's own repositories and machines, and no other session's work. */
  ownWork: boolean | null;
  due?: string;
  /** What happens without an answer. Required for anything that ends at the owner. */
  withoutAnswer?: string;
  /** Does other work stand still until the owner answers, even so? */
  standsStill?: boolean;
  answer?: { text: string; at: string; source: string };
  /** The Linear initiative the options are measured against. */
  initiative?: string;
  options?: Option[];
};
export type End = "agent" | "measure" | "closed" | "owner";
export type Route = { itemId: string; end: End; path: string[]; state: "open" | "answered" | "default-taken"; reason: string };

/** The agent's choice. The constraint comes first, then the initiative. No measured gain means leaving things as they are. */
export function judge(i: Item): Option | undefined {
  const ok = (i.options ?? []).filter((o) => o.asIs || !o.breaks), asIs = ok.find((o) => o.asIs);
  const gain = (o: Option) => o.constraint > 0 || (o.constraint === 0 && o.initiative > 0);
  return ok.filter((o) => !o.asIs && gain(o)).sort((a, b) => b.constraint - a.constraint || b.initiative - a.initiative)[0] ?? asIs;
}

/** Walk one item. Every step that cannot be answered goes to the owner. */
export function route(i: Item, now: Date): Route {
  const path: string[] = [];
  const at = (end: End, reason: string): Route => ({ itemId: i.itemId, end, path, reason, state: i.answer ? "answered" : end === "owner" && i.due && Date.parse(i.due) <= now.getTime() ? "default-taken" : "open" });
  path.push(`live:${i.live ? "yes" : "no"}`);
  if (!i.live) return at("closed", "no longer a question");
  path.push(`reserved:${i.reserved ?? "unknown"}`);
  if (i.reserved === null) return at("owner", "not known whether only the owner decides this");
  const pick = judge(i);
  if (pick) { path.push(`judged:${pick.id}`); if (pick.asIs) return at("agent", `leave it as it is: ${pick.basis}`); }
  if (i.reserved !== "none" && !(JUDGED as readonly string[]).includes(i.reserved)) return at("owner", i.reserved);
  if (i.delegated) { path.push(`delegated:${i.delegated.allowed ? "yes" : "no"}`); if (i.delegated.allowed) return at("agent", i.delegated.policyId); }
  if (i.measure) { path.push("measure:yes"); return at("measure", i.measure); }
  path.push(`reversible:${i.reversible ?? "unknown"}`, `own-work:${i.ownWork ?? "unknown"}`);
  if (i.reversible === true && i.ownWork === true) return at("agent", pick ? `${pick.label}: ${pick.basis}` : "can be undone, and touches only the owner's own work");
  return at("owner", i.reversible === true ? "touches somebody else's work" : "cannot be undone, or not known");
}

/** Problems that would let the owner become the constraint again. */
export function check(items: Item[], open: string[], initiatives?: Initiative[]): string[] {
  const e: string[] = [], seen = new Set<string>(), covered = new Set(items.flatMap((i) => i.covers));
  for (const i of items) {
    if (seen.has(i.itemId)) e.push(`${i.itemId}: listed twice`); seen.add(i.itemId);
    if (i.reserved !== null && i.reserved !== "none" && ![...RESERVED, ...JUDGED].includes(i.reserved as never)) e.push(`${i.itemId}: ${i.reserved} is not a reserved kind`);
    if (i.options && i.options.filter((o) => o.asIs).length !== 1) e.push(`${i.itemId}: needs exactly one option that leaves things as they are`);
    if (i.options && new Set(i.options.map((o) => o.id)).size !== i.options.length) e.push(`${i.itemId}: two options have one id`);
    if (initiatives && i.options && !initiatives.some((x) => x.id === i.initiative)) e.push(`${i.itemId}: no Linear initiative to measure it against`);
    if (route(i, new Date(0)).end === "owner" && !i.answer) {
      if (initiatives && !i.options) e.push(`${i.itemId}: goes to the owner without the agent's judgement`);
      if (!i.withoutAnswer) e.push(`${i.itemId}: does not say what happens without an answer`);
      if (i.standsStill && !i.due) e.push(`${i.itemId}: work stands still and there is no date`);
    }
  }
  for (const o of open) if (!covered.has(o)) e.push(`${o}: waits for the owner but is not in the queue`);
  return e;
}

/** Proposed actions that wait for the owner in the blocker list. */
export const waiting = (doc: { blockers: { blockerId: string; actions: { actionId: string; needsOwner: boolean; state: string }[] }[] }): string[] =>
  doc.blockers.flatMap((b) => b.actions.filter((a) => a.needsOwner && a.state === "proposed").map((a) => `${b.blockerId}/${a.actionId}`));

/** What to put to the owner today: dated questions within the week, soonest first. Nothing else is worth an interruption. */
export function ask(items: Item[], now: Date): Item[] {
  return items.filter((i) => { const r = route(i, now); return r.end === "owner" && r.state === "open" && i.due && Date.parse(i.due) - now.getTime() < 7 * 24 * HOUR; })
    .sort((a, b) => Date.parse(a.due!) - Date.parse(b.due!) || Number(b.standsStill ?? false) - Number(a.standsStill ?? false)).slice(0, ASK_MAX);
}
export function summary(items: Item[], now: Date) {
  const r = items.map((i) => ({ i, r: route(i, now) })), n = (f: (x: (typeof r)[0]) => boolean) => r.filter(f).length;
  return { total: items.length, owner: n((x) => x.r.end === "owner" && x.r.state === "open"), standsStill: n((x) => x.r.end === "owner" && x.r.state === "open" && !!x.i.standsStill), agent: n((x) => x.r.end === "agent" && x.r.state === "open"), measure: n((x) => x.r.end === "measure"), closed: n((x) => x.r.end === "closed") };
}
/** Rows for the DecisionRouting objects of awai-7735hs-decisions. */
export const objects = (items: Item[], now: Date) => items.map((i) => { const r = route(i, now); return { action: "record-decision-routing", params: { routingId: `${i.itemId}@${now.toISOString()}`, itemId: i.itemId, issueKey: i.issueKey, question: i.question, routedAt: now.toISOString(), endsAt: r.end, path: r.path.join(" > "), reason: r.reason, state: r.state, withoutAnswer: i.withoutAnswer ?? "", standsStill: i.standsStill ?? false, ...(i.due ? { due: i.due } : {}) } }; });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2), arg = (k: string, d: string) => { const n = argv.indexOf(k); return n >= 0 ? argv[n + 1] : d; };
  const read = (f: string) => JSON.parse(readFileSync(f.startsWith("./") ? new URL(f, import.meta.url) : f, "utf8"));
  const queue = read(arg("--in", "./decision-queue.json")), items: Item[] = queue.items, now = new Date(arg("--now", new Date().toISOString())), cmd = argv[0] && !argv[0].startsWith("--") ? argv[0] : "list";
  if (cmd === "check") { const e = check(items, waiting(read(arg("--blockers", "./blockers-7735hs.json"))), queue.initiatives ?? []); console.log(e.join("\n") || "ok"); process.exitCode = e.length ? 1 : 0; }
  else if (cmd === "objects") console.log(JSON.stringify(objects(items, now), null, 1));
  else if (cmd === "ask") for (const i of ask(items, now)) console.log(`${i.due} ${i.itemId}: ${i.question}\n  the agent's choice: ${judge(i)?.label ?? "none"}\n  without an answer: ${i.withoutAnswer}`);
  else if (cmd === "list") { for (const i of items) { const r = route(i, now); console.log(`${r.end.padEnd(7)} ${r.state.padEnd(13)} ${i.itemId}  (${r.path.join(" > ")})${i.live ? `  ${r.reason}` : ""}`); } console.log(JSON.stringify(summary(items, now))); }
  else { console.error("usage: decision-tree.mts [list|ask|objects|check]"); process.exitCode = 2; }
}
