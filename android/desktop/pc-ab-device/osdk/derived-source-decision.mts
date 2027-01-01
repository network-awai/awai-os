// DesignDecision for AWAI-4953: how does an image show its awai-os commit when it was not built from an empty output directory?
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

const INPUT: DesignDecisionInput = {
  decisionId: "awai-4953.derived-image-source",
  question: "How does an image show its awai-os commit when only apps changed since the full build it goes back to?",
  scope: "codex:AWAI-4953",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-explained-differences", title: "The record names the full build and code explains every difference to it; one difference without a reason refuses it", gate: { features: NO_OWNER_GATE } },
    { id: "b-new-full-build", title: "Only a new full build from an empty output directory shows a commit", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-explained-differences", [
      [9, "measured on 1796452023 and 1796452024: about a minute for each comparison, and every difference has a reason"],
      [9, "a check in build-source.mts and one record for each image; a revert is a code revert and the image shows no commit again"],
      [8, "commit, lock and source record are read again from Git and compared with the image; that an unchanged file is what a new build would make rests on the full build"],
      // Note (2027-01-01, KOTOBA-1131): derived-source.mts also accepts another file when a changed input that the
      // record explains names it and the file differs only in order or comments, and a graphics file of the vendor
      // image (PART_ENTRY in recompile-parts.mts) when the record shows how it was compiled again with its patch.
      // Note (2027-01-01, AWAI-5170): the same holds for the keyboard table, whose file before and after is pinned (KEY_TABLE), and for Agent access.
      [8, "the rule covers apps, build properties, two lists and the images made from these; any other file, a changed kernel or an unnamed input refuses the image"],
      [6, "one more program and a record of about 30 entries for each image"],
      [9, "no build; it runs on the archives that are there"],
    ]),
    ...scores("b-new-full-build", [
      [4, "hours on gad for each product and after every change of an app, and the app signatures have to exist before it starts"],
      [9, "nothing changes in the rule"],
      [10, "the whole image comes from one commit and an empty directory"],
      [7, "the build needs a mount as root on a shared host"],
      [7, "one known way, but the mount is a root step of the owner, and the host has to be free"],
      [3, "two full builds and the disk space for both"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T19:05:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4953_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-31T19:06:00.000Z",
  expectedWinner: "a-explained-differences",
  expectedTotals: { "a-explained-differences": 136, "b-new-full-build": 103 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "06779c2bcac9e9ed0af56dbb332303697679aa657db48e996c244fd51c457c3d",
};
export { computeInputsDigest, computeTotals };
