// Shortest route to a goal state (Dijkstra), AWAI-4349.
//
// A route graph has states (what is true about the unit) and edges (actions that move it from one state to the next).
// An edge's weight is its cost in hours, plus an owner penalty when the owner must act: under TOC the owner's time
// is the scarce resource, so a path that needs the owner less wins at equal cost. Edges already done weigh 0.
// Edges that were tried and failed stay in the graph with their attempts, but are not used; that keeps the record
// of what was tried and makes the planner move on to the next cheapest edge.
//
//   node route.mts plan --in route-609cbf.json
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type EdgeState = "proposed" | "done" | "failed";
export interface Attempt { at: string; result: string }
export interface Edge {
  actionId: string; from: string; to: string; label: string;
  costHours: number; needsOwner: boolean; state: EdgeState; basis: string; attempts?: Attempt[];
}
export interface Route {
  routeId: string; issueKey: string; ownerPenaltyHours: number;
  current: string; goal: string; states: Record<string, string>; edges: Edge[];
}
export interface Plan { reachable: boolean; costHours: number; ownerSteps: number; path: Edge[] }

export function weight(e: Edge, ownerPenaltyHours: number): number {
  if (e.state === "done") return 0;
  return e.costHours + (e.needsOwner ? ownerPenaltyHours : 0);
}

export function plan(r: Route, from = r.current, to = r.goal): Plan {
  if (!(from in r.states) || !(to in r.states)) throw new Error(`unknown state ${from in r.states ? to : from}`);
  for (const e of r.edges) {
    if (!(e.from in r.states) || !(e.to in r.states)) throw new Error(`edge ${e.actionId} names an unknown state`);
    if (e.costHours < 0) throw new Error(`edge ${e.actionId} has a negative cost`);
  }
  const dist = new Map<string, number>(Object.keys(r.states).map(s => [s, Infinity]));
  const prev = new Map<string, Edge>();
  const open = new Set(Object.keys(r.states));
  dist.set(from, 0);
  while (open.size) {
    let u = "", best = Infinity;
    for (const s of open) if (dist.get(s)! < best) { best = dist.get(s)!; u = s; }
    if (!u || u === to) break;
    open.delete(u);
    for (const e of r.edges) {
      if (e.from !== u || e.state === "failed" || !open.has(e.to)) continue;
      const d = best + weight(e, r.ownerPenaltyHours);
      if (d < dist.get(e.to)!) { dist.set(e.to, d); prev.set(e.to, e); }
    }
  }
  if (dist.get(to) === Infinity) return { reachable: false, costHours: Infinity, ownerSteps: 0, path: [] };
  const path: Edge[] = [];
  for (let s = to; s !== from; s = prev.get(s)!.from) path.unshift(prev.get(s)!);
  return {
    reachable: true, path,
    costHours: Math.round(path.reduce((t, e) => t + (e.state === "done" ? 0 : e.costHours), 0) * 100) / 100,
    ownerSteps: path.filter(e => e.needsOwner && e.state !== "done").length,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...argv] = process.argv.slice(2);
  const i = argv.indexOf("--in");
  if (cmd !== "plan" || i < 0) { console.error("usage: route.mts plan --in ROUTE.json"); process.exit(2); }
  const r: Route = JSON.parse(readFileSync(argv[i + 1], "utf8"));
  const p = plan(r);
  console.log(`${r.routeId}: ${r.current} -> ${r.goal}`);
  if (!p.reachable) { console.log("  no route: every remaining edge has failed; add or redefine an edge"); process.exit(1); }
  console.log(`  cost ${p.costHours} h, owner steps ${p.ownerSteps} (owner penalty ${r.ownerPenaltyHours} h each)`);
  p.path.forEach((e, n) => console.log(`  ${n + 1}. ${e.actionId} [${e.needsOwner ? "owner" : "agent"}${e.state === "done" ? ", done" : ""}] ${e.from} -> ${e.to}: ${e.label}`));
  const failed = r.edges.filter(e => e.state === "failed");
  if (failed.length) console.log(`  tried and failed: ${failed.map(e => e.actionId).join(", ")}`);
}
