// codex:awai-network-oac-wave3: decision-ontology results implement west-manifest gov/GovernorDecision.
// Tests that read the pinned module need a west-manifest checkout; the sandboxed CI plane has none, so
// those are skipped there (as in owner-gates-runtime.test.mts) and the pin format and adapter are covered here.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { Result } from "./decide.mts";
import { governanceCoreMismatches, loadGovernanceCore, readGovernanceCorePin, toGovernorDecision } from "./governance-core-runtime.mts";

const pin = readGovernanceCorePin();
let real: ReturnType<typeof loadGovernanceCore> | null = null;
try {
  real = loadGovernanceCore();
} catch {
  real = null;
}

const result = (over: Partial<Result> = {}): Result => ({
  questionId: "q1", issueKey: "AWAI-1", question: "which path", method: "toc-cpm", recommendedOptionId: "a", rationale: "fewer owner approvals",
  status: "open", measurementsNeeded: [], ruleViolations: [],
  ranking: [{ optionId: "a", label: "a", feasible: true, breaksRequirement: "", ownerApprovals: 1, criticalPath: [], criticalPathHours: 1, expectedLeadTimeHours: 1, expectedCostHours: 1, leadTimeSdHours: 0, rank: 1 }],
  ...over,
});

test("pin: west-manifest d735f058, sha256 per file; a different checkout fails closed", () => {
  assert.equal(pin.commit, "d735f0580960e1aec2d205caa2d2ad654700b06a");
  assert.equal(pin.path, "docs/process-cycle/ontology/oac");
  const dir = mkdtempSync(join(tmpdir(), "gc-"));
  writeFileSync(join(dir, "governance-core.kotoba"), "; not the pinned module\n");
  assert.equal(governanceCoreMismatches(dir, pin).length, 2);
  assert.throws(() => loadGovernanceCore(dir, pin), /does not match pin/);
});

test("adapter: owner approvals pending or a rule block require the owner; authority is assessment-only", () => {
  const at = "2026-12-16T05:00:00.000Z";
  assert.equal(toGovernorDecision(result(), at).requiresOwner, true);
  assert.equal(toGovernorDecision(result({ status: "decided", choice: { optionId: "a", decidedBy: "owner", decidedAt: at, source: "s" } }), at).requiresOwner, false);
  assert.equal(toGovernorDecision(result({ status: "rule-blocked", ruleViolations: ["needs owner choice"] }), at).requiresOwner, true);
  const zero = result({ ranking: [{ ...result().ranking[0]!, ownerApprovals: 0 }] });
  const d = toGovernorDecision(zero, at);
  assert.equal(d.requiresOwner, false);
  assert.equal(d.authority, "assessment-only");
  assert.match(d.digest, /^[0-9a-f]{64}$/);
});

test("real module: the adapter carries exactly the gov/GovernorDecision properties", { skip: real === null && "no west-manifest checkout matching the pin" }, () => {
  const d = toGovernorDecision(result(), "2026-12-16T05:00:00.000Z");
  assert.deepEqual(Object.keys(d).sort(), real!.interfaceProperties("GovernorDecision").sort());
});
