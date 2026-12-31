import assert from "node:assert/strict";
import test from "node:test";
import { AWAI_5088_DECISION, computeInputsDigest, computeTotals } from "./launcher-bar-decision.mts";

test("the recorded decision on the launcher's bar still computes to the same totals", () => {
  const d = AWAI_5088_DECISION, totals = computeTotals(d.input);
  assert.deepEqual([computeInputsDigest(d.input), totals], [d.expectedInputsDigest, d.expectedTotals]);
  assert.equal(Object.entries(totals).sort((a, b) => b[1] - a[1])[0][0], d.expectedWinner);
});
