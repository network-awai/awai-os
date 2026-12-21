// Verifies AWAI-4581 DesignDecision records deterministically, and cross-checks them against
// canonical west-manifest design-decision-policy.mts when available in the local workspace.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  AWAI_4581_DESIGN_DECISIONS,
  CANONICAL_CRITERIA_SET_V2,
  computeInputsDigest,
  computeTotals,
  designDecisionSummaries,
} from "./shipping-agent-ops-decisions.mts";

test("AWAI-4581 DesignDecision records use canonical design-default@2026-12-18.2 weights and unique winners", () => {
  assert.equal(AWAI_4581_DESIGN_DECISIONS.length, 3);
  const weightSum = CANONICAL_CRITERIA_SET_V2.criteria.reduce((a, c) => a + c.weight, 0);
  assert.equal(weightSum, 16);

  for (const entry of AWAI_4581_DESIGN_DECISIONS) {
    assert.equal(entry.input.criteriaSetId, "design-default@2026-12-18.2");
    assert.equal(entry.input.secretsLogged, false);
    assert.equal(entry.input.mutatesPort8788, false);
    assert.equal(entry.input.hold, false);
    assert.ok(!("criteria" in entry.input));
    assert.ok(!("weights" in entry.input));
    assert.match(entry.expectedInputsDigest, /^[0-9a-f]{64}$/);
    assert.equal(computeInputsDigest(entry.input), entry.expectedInputsDigest);

    const totals = computeTotals(entry.input);
    assert.deepEqual(totals, entry.expectedTotals);
    const sorted = Object.entries(totals).sort((a, b) => b[1] - a[1]);
    assert.equal(sorted[0][0], entry.expectedWinner);
    assert.ok(sorted[0][1] > sorted[1][1], `${entry.input.decisionId}: winner must not tie`);
    assert.equal(entry.expectedOutcome, "agent-executes");
  }

  const summaries = designDecisionSummaries();
  assert.equal(summaries.length, 3);
  for (const s of summaries) {
    assert.equal(s.authority, "assessment-only");
    assert.equal(s.proposalOnly, true);
  }
});

test("AWAI-4581 DesignDecision records match canonical west-manifest design-decision-policy.mts when present", async (t) => {
  const policyPath = path.join(
    homedir(),
    "github/com-junkawasaki/west-manifest/docs/process-cycle/ontology/design-decision-policy.mts",
  );
  if (!existsSync(policyPath)) {
    t.skip("west-manifest checkout not present");
    return;
  }
  const mod = (await import(pathToFileURL(policyPath).href)) as {
    DESIGN_CRITERIA_SETS: Record<string, unknown>;
    evaluateDesignDecision: (input: unknown, now?: Date) => {
      winner: string | null;
      outcome: string;
      inputsDigest: string;
      options: Array<{ id: string; total: number | null }>;
      requiresOwner: boolean;
    };
    recomputeDesignDecision: (record: unknown, input: unknown, now?: Date) => {
      ok: boolean;
      mismatches: string[];
    };
  };
  assert.deepEqual(mod.DESIGN_CRITERIA_SETS["design-default@2026-12-18.2"], CANONICAL_CRITERIA_SET_V2);

  for (const entry of AWAI_4581_DESIGN_DECISIONS) {
    const now = new Date(entry.evaluatedAt);
    const record = mod.evaluateDesignDecision(entry.input, now);
    assert.equal(record.winner, entry.expectedWinner, entry.input.decisionId);
    assert.equal(record.outcome, entry.expectedOutcome, entry.input.decisionId);
    assert.equal(record.requiresOwner, false, entry.input.decisionId);
    assert.equal(record.inputsDigest, entry.expectedInputsDigest, entry.input.decisionId);
    for (const o of record.options) {
      assert.equal(o.total, entry.expectedTotals[o.id], `${entry.input.decisionId}/${o.id}`);
    }
    const recompute = mod.recomputeDesignDecision(record, entry.input, now);
    assert.equal(recompute.ok, true, recompute.mismatches.join("; "));
  }
});
