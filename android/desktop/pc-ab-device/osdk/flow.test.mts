import { test } from "node:test";
import assert from "node:assert/strict";
import { admit, flow } from "./flow.mts";

const at = "2026-12-08T00:00:00Z";
const item = (key: string, idleDays: number) => ({ key, state: "In Progress", createdAt: at, updatedAt: new Date(Date.parse(at) - idleDays * 86_400_000).toISOString() });
const input = { measuredAt: at, windowDays: 7, completedInWindow: 14, inProgress: [item("A", 30), item("B", 1), item("C", 10), item("D", 20), item("E", 2), item("F", 9), item("G", 0)], todo: 3, backlog: 9, targetLeadDays: 2, drum: "A" };

test("Little's law, limit and excess", () => {
  const f = flow(input);
  assert.equal(f.throughputPerDay, 2);
  assert.equal(f.leadTimeDays, 3.5);
  assert.equal(f.wipLimit, 4);
  assert.equal(f.excessWip, 3);
  assert.equal(f.staleOver7d, 4);
  assert.equal(f.staleOver14d, 2);
});

test("put back the longest-idle items, only as many as the excess, never fresh ones", () => {
  assert.deepEqual(flow(input).putBack.map(x => x.key), ["A", "D", "C"]);
  assert.deepEqual(flow({ ...input, inProgress: [item("X", 1), item("Y", 2)], completedInWindow: 0 }).putBack, []);
});

test("rope: the drum and its feeders start; others wait while over the limit", () => {
  const f = flow(input);
  assert.equal(admit(f, "A", false).admitted, true);
  assert.equal(admit(f, "Z", true).admitted, true);
  assert.equal(admit(f, "Z", false).admitted, false);
  assert.equal(admit(flow({ ...input, inProgress: [item("B", 1)] }), "Z", false).admitted, true);
});

test("zero throughput gives an infinite lead time and a limit of 1", () => {
  const f = flow({ ...input, completedInWindow: 0 });
  assert.equal(f.leadTimeDays, Infinity);
  assert.equal(f.wipLimit, 1);
});
