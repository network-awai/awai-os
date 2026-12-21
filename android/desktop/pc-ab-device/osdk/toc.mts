// TOC thinking process as checked data (AWAI-4381).
//
// UDE -> CRT (root causes) -> Evaporating Cloud (assumptions, injections) -> FRT (desired effects, NBR with trims)
// -> PRT (obstacles, intermediate objectives) -> TT (steps with an actor). The checker fails when a link is
// missing, so the tree cannot be left half-built. The metric is owner touches per cycle: what the last cycle
// needed, what is left with the TT steps done so far, and what is left once every TT step is done.
//
//   node toc.mts check  --in toc-unit-readback.json
//   node toc.mts report --in toc-unit-readback.json
import { readFileSync } from "node:fs";

export type Touch = { touchId: string; what: string; rootCauses: string[]; irreducible?: boolean; source: string };
export type Injection = { id: string; statement: string; addresses: string[]; tt: string[] };
export type TtStep = { id: string; actor: "agent" | "owner"; io: string; action: string; effect: string; state: "proposed" | "in-progress" | "done" | "refused"; irreducible?: boolean };
export type Toc = {
  schema: string; issueKey: string; goal: string;
  ownerTouches: { metric: string; unit: string; target: number; baselineCycle: string; observed: Touch[] };
  ude: { id: string; statement: string }[];
  crt: { rootCauses: { id: string; statement: string }[]; links: { from: string; to: string }[] };
  cloud: { objective: string; needB: string; needC: string; wantD: string; wantDPrime: string;
    assumptions: { id: string; arrow: string; statement: string; valid: boolean; injection?: string }[] };
  frt: { injections: Injection[]; desiredEffects: { id: string; statement: string; from: string[] }[];
    nbr: { id: string; injection: string; statement: string; trim: string }[] };
  prt: { obstacles: { id: string; statement: string; io: string }[]; intermediateObjectives: { id: string; statement: string }[] };
  tt: TtStep[];
};

/** Every broken link in the tree. An empty list means the thinking process is complete. */
export function check(t: Toc): string[] {
  const errs: string[] = [];
  const ids = (xs: { id: string }[]) => new Set(xs.map(x => x.id));
  const ude = ids(t.ude), rc = ids(t.crt.rootCauses), inj = ids(t.frt.injections), io = ids(t.prt.intermediateObjectives), tt = ids(t.tt);
  for (const l of t.crt.links) {
    if (!rc.has(l.from)) errs.push(`crt link from unknown root cause ${l.from}`);
    if (!ude.has(l.to)) errs.push(`crt link to unknown UDE ${l.to}`);
  }
  for (const u of t.ude) if (!t.crt.links.some(l => l.to === u.id)) errs.push(`UDE ${u.id} has no root cause`);
  for (const r of t.crt.rootCauses) if (!t.frt.injections.some(i => i.addresses.includes(r.id))) errs.push(`root cause ${r.id} has no injection`);
  for (const a of t.cloud.assumptions) {
    if (!a.valid && !a.injection) errs.push(`invalid assumption ${a.id} has no injection`);
    if (a.injection && !inj.has(a.injection)) errs.push(`assumption ${a.id} names unknown injection ${a.injection}`);
  }
  for (const i of t.frt.injections) {
    for (const r of i.addresses) if (!rc.has(r)) errs.push(`injection ${i.id} addresses unknown root cause ${r}`);
    if (!i.tt.length) errs.push(`injection ${i.id} has no TT step`);
    for (const s of i.tt) if (!tt.has(s)) errs.push(`injection ${i.id} names unknown TT step ${s}`);
  }
  for (const d of t.frt.desiredEffects) for (const f of d.from) if (!inj.has(f)) errs.push(`desired effect ${d.id} from unknown injection ${f}`);
  for (const n of t.frt.nbr) {
    if (!inj.has(n.injection)) errs.push(`NBR ${n.id} on unknown injection ${n.injection}`);
    if (!n.trim.trim()) errs.push(`NBR ${n.id} has no trim`);
  }
  for (const i of t.frt.injections) if (!t.frt.nbr.some(n => n.injection === i.id)) errs.push(`injection ${i.id} has no NBR checked`);
  for (const o of t.prt.obstacles) if (!io.has(o.io)) errs.push(`obstacle ${o.id} names unknown IO ${o.io}`);
  for (const o of t.prt.intermediateObjectives) if (!t.tt.some(s => s.io === o.id)) errs.push(`IO ${o.id} has no TT step`);
  for (const s of t.tt) if (!io.has(s.io)) errs.push(`TT step ${s.id} names unknown IO ${s.io}`);
  for (const x of t.ownerTouches.observed) for (const r of x.rootCauses) if (!rc.has(r)) errs.push(`touch ${x.touchId} names unknown root cause ${r}`);
  for (const x of t.ownerTouches.observed) if (!x.irreducible && !x.rootCauses.length) errs.push(`touch ${x.touchId} is neither irreducible nor traced to a root cause`);
  return errs;
}

/** Root causes removed when the given TT steps are done: an injection counts once all its TT steps are done. */
export function removedRootCauses(t: Toc, done: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const i of t.frt.injections) if (i.tt.every(s => done.has(s))) for (const r of i.addresses) out.add(r);
  return out;
}

/** Owner touches still needed: irreducible ones, plus any with a root cause not yet removed. */
export function remainingTouches(t: Toc, done: Set<string>): Touch[] {
  const gone = removedRootCauses(t, done);
  return t.ownerTouches.observed.filter(x => x.irreducible || x.rootCauses.some(r => !gone.has(r)));
}

export function touchReport(t: Toc) {
  const now = new Set(t.tt.filter(s => s.state === "done").map(s => s.id));
  const all = new Set(t.tt.filter(s => s.state !== "refused").map(s => s.id));
  const baseline = t.ownerTouches.observed.length;
  const current = remainingTouches(t, now);
  const projected = remainingTouches(t, all);
  /** Owner steps the TT itself adds, once each (not per cycle). */
  const oneTime = t.tt.filter(s => s.actor === "owner" && !s.irreducible && s.state !== "done");
  return { baseline, current: current.length, projected: projected.length, target: t.ownerTouches.target, projectedTouches: projected, oneTimeOwnerSteps: oneTime };
}

function main(argv: string[]) {
  const cmd = argv[0];
  const i = argv.indexOf("--in");
  const t: Toc = JSON.parse(readFileSync(i >= 0 ? argv[i + 1] : "toc-unit-readback.json", "utf8"));
  const errs = check(t);
  if (cmd === "check") { for (const e of errs) console.log(`error: ${e}`); console.log(errs.length ? `${errs.length} broken links` : "ok"); process.exitCode = errs.length ? 1 : 0; return; }
  if (cmd !== "report") { console.error("usage: toc.mts check|report [--in FILE]"); process.exitCode = 2; return; }
  const r = touchReport(t);
  console.log(`${t.issueKey} ${t.goal}`);
  console.log(`check: ${errs.length ? `${errs.length} broken links` : "ok"}`);
  console.log(`${t.ownerTouches.metric}: baseline ${r.baseline} (${t.ownerTouches.baselineCycle}), now ${r.current}, after TT ${r.projected}, target ${r.target}`);
  for (const x of r.projectedTouches) console.log(`  left: ${x.touchId} ${x.irreducible ? "(irreducible)" : ""} ${x.what}`);
  console.log(`one-time owner steps in the TT: ${r.oneTimeOwnerSteps.length}`);
  for (const s of r.oneTimeOwnerSteps) console.log(`  owner: ${s.id} ${s.action}`);
  console.log("TT:");
  for (const s of t.tt) console.log(`  [${s.state}] ${s.actor.padEnd(5)} ${s.id}: ${s.action}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
