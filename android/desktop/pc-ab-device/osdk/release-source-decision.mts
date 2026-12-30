// DesignDecision for AWAI-4866: may the targets of one common release be built from different awai-os commits?
//
// Scored with the canonical criteria set design-default@2026-12-18.2 (com-junkawasaki/west-manifest,
// design-decision-policy.mts); no weight is set here. Assessment only: a score grants no authority.
import {
  computeInputsDigest, computeTotals, CRITERIA_SET_ID, type DesignDecisionInput, type DesignScoreInput, type RecordedDesignDecision,
} from "./shipping-agent-ops-decisions.mts";

const NO_OWNER_GATE = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false } as const;
const CRITERIA = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;
const scores = (optionId: string, rows: [number, string][]): DesignScoreInput[] =>
  CRITERIA.map((criterionId, i) => ({ optionId, criterionId, score: rows[i][0], evidence: [rows[i][1]] }));
const REVERT = "a check in release-record.mts; a revert is a code revert and no published release changes";
const NO_SPEND = "no added host or paid service; full builds run one after another on gad";

const INPUT: DesignDecisionInput = {
  decisionId: "awai-4866.release-source-commit",
  question: "May the targets of one common release be built from different awai-os commits?",
  scope: "codex:AWAI-4866",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-one-commit", title: "All targets are built from the same commit", gate: { features: NO_OWNER_GATE } },
    { id: "b-any-shown-commit", title: "Each target shows its commit; the commits may differ in any way", gate: { features: NO_OWNER_GATE } },
    { id: "c-same-source", title: "Each target shows its commit; they may differ only when nothing a target is built from changed between its commit and the newest one of the release", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-one-commit", [
      [5, "a fix for one target, or a merge that touches no image source, makes a new full build of every other target necessary"],
      [9, REVERT],
      [9, "one commit names the source of the whole release"],
      [9, "owned repository only; a release cannot hold two states of a common patch"],
      [9, "one comparison of two strings"],
      [6, `${NO_SPEND}; the most of them of the three options`],
    ]),
    ...scores("b-any-shown-commit", [
      [7, "no build is repeated, but nothing verifies that two targets with one tag hold the same common patches"],
      [9, REVERT],
      [3, "one tag can stand for two states of the common patches and apps, which is what AWAI-4866 is there to end"],
      [5, "a target can miss a security patch that the other target of the same release has, and the record does not say so"],
      [9, "one more field"],
      [9, NO_SPEND],
    ]),
    ...scores("c-same-source", [
      [9, "documentation, tests and the other target's own files may change without a new build; a change of common source is found and stops the release"],
      [9, REVERT],
      [9, "every target equals what the newest commit of the release describes; the source record lists what a target is built from"],
      [9, "owned repository only; a release cannot hold two states of a common patch"],
      [6, "a digest over the source record and the files it names, read at two commits"],
      [8, `${NO_SPEND}; repeated only when the source of a target changed`],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-30T00:20:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4866_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-30T00:21:00.000Z",
  expectedWinner: "c-same-source",
  expectedTotals: { "a-one-commit": 119, "b-any-shown-commit": 110, "c-same-source": 138 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "8b8ac38043bf614fab488eeb1a6a66d0efcbe5e1eb15c2d3ca89028ad380795f",
};
export { computeInputsDigest, computeTotals };
