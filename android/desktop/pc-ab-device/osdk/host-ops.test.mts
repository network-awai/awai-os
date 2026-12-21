import assert from "node:assert/strict";
import { test } from "node:test";
import { executeGate, validateGate } from "./gates.mts";
import { HOST_OPS } from "./host-ops.mts";

test("every host operation validates against this repository; payloads never run on the host", () => {
  for (const g of HOST_OPS) {
    const v = validateGate({ gateId: g.id }, undefined, HOST_OPS);
    if (g.kind === "payload") assert.deepEqual([v.ok, v.reasons.length], [false, 1], g.id);
    else assert.equal(v.ok, true, `${g.id}: ${v.reasons}`);
    for (const p of g.programs) assert.match(v.programDigests[p] ?? "", /^[0-9a-f]{64}$/, p);
  }
});

test("operations take only the program's own arguments, and run needs the plan's receipt", () => {
  const ids = new Set(HOST_OPS.map(g => g.id));
  assert.equal(ids.size, HOST_OPS.length, "unique ids");
  for (const g of HOST_OPS.filter(x => x.kind !== "payload")) {
    assert.equal(g.passthrough, true, g.id);
    assert.equal(g.steps.length, 1, g.id);
  }
  const r = executeGate({ gateId: "persistence-disk-witness", args: ["/nonexistent.json"] }, "0".repeat(64), undefined, HOST_OPS);
  assert.equal(r.ok, false);
  assert.match(r.reasons[0], /receipt does not match/);
});
