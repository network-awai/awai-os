import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { plan, weight, type Edge, type Route } from "./route.mts";

const e = (actionId: string, from: string, to: string, costHours: number, needsOwner = false, state: Edge["state"] = "proposed"): Edge =>
  ({ actionId, from, to, label: "", costHours, needsOwner, state, basis: "" });
const graph = (edges: Edge[], ownerPenaltyHours = 1): Route =>
  ({ routeId: "r", issueKey: "X-1", ownerPenaltyHours, current: "a", goal: "d", states: { a: "", b: "", c: "", d: "" }, edges });

test("weight adds the owner penalty and done edges cost nothing", () => {
  assert.equal(weight(e("x", "a", "b", 0.5, true), 1), 1.5);
  assert.equal(weight(e("x", "a", "b", 0.5, false), 1), 0.5);
  assert.equal(weight(e("x", "a", "b", 9, true, "done"), 1), 0);
});

test("picks the cheapest path, not the fewest edges", () => {
  const p = plan(graph([e("direct", "a", "d", 5), e("ab", "a", "b", 1), e("bc", "b", "c", 1), e("cd", "c", "d", 1)]));
  assert.deepEqual(p.path.map(x => x.actionId), ["ab", "bc", "cd"]);
  assert.equal(p.costHours, 3);
});

test("the owner penalty prefers the agent path at equal cost", () => {
  const p = plan(graph([e("owner", "a", "d", 1, true), e("ab", "a", "b", 0.5), e("bd", "b", "d", 0.8)]));
  assert.deepEqual(p.path.map(x => x.actionId), ["ab", "bd"]);
  assert.equal(p.ownerSteps, 0);
});

test("failed edges are skipped, and the planner moves to the next cheapest", () => {
  const p = plan(graph([e("cheap", "a", "d", 0.1, false, "failed"), e("ad", "a", "d", 2, true)]));
  assert.deepEqual(p.path.map(x => x.actionId), ["ad"]);
  assert.equal(p.ownerSteps, 1);
});

test("unreachable when every edge to the goal failed", () => {
  const p = plan(graph([e("x", "a", "d", 0.1, false, "failed")]));
  assert.equal(p.reachable, false);
});

test("unknown states and negative costs are refused", () => {
  assert.throws(() => plan(graph([e("x", "a", "z", 1)])), /unknown state/);
  assert.throws(() => plan(graph([e("x", "a", "d", -1)])), /negative/);
});

test("route-609cbf.json: valid, reachable, and every failed edge records an attempt", () => {
  const r: Route = JSON.parse(readFileSync(new URL("./route-609cbf.json", import.meta.url), "utf8"));
  const p = plan(r);
  assert.equal(p.reachable, true);
  // At the goal the path is empty; otherwise it must end at the goal.
  if (r.current === r.goal) assert.equal(p.path.length, 0);
  else assert.equal(p.path.at(-1)!.to, r.goal);
  for (const x of r.edges.filter(x => x.state === "failed")) assert.ok(x.attempts?.length, `${x.actionId} has no attempt`);
});
