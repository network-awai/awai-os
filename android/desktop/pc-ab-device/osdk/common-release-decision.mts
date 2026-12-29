// DesignDecision for AWAI-4808: how x86_64 and arm64 Awai OS reach one ship bar, one source and one release tag.
//
// Scored with the canonical criteria set design-default@2026-12-18.2 (com-junkawasaki/west-manifest,
// design-decision-policy.mts); no weight is set here. Assessment only: a score grants no authority.
import {
  CRITERIA_SET_ID, computeInputsDigest, computeTotals, type DesignDecisionInput, type DesignScoreInput, type RecordedDesignDecision,
} from "./shipping-agent-ops-decisions.mts";

const NO_OWNER_GATE = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false } as const;
const CRITERIA = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;
const COST = "no option adds a host, a paid service or a metered resource; all run in the Awai VM CI on gad";

const scores = (optionId: string, rows: [number, string][]): DesignScoreInput[] =>
  CRITERIA.map((criterionId, i) => ({ optionId, criterionId, score: rows[i][0], evidence: [rows[i][1]] }));

const INPUT: DesignDecisionInput = {
  decisionId: "awai-4808.common-ship-bar-and-release",
  question: "How do the 7735HS PC and later targets such as the arm64 virtual machine share one ship bar, one source and one release?",
  scope: "codex:AWAI-4808",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-common-core-target-profiles", title: "Common criteria, apps and patches in one place; a small profile per target; one release record that covers the targets it declares, on top of the per-model OTA tags", gate: { features: NO_OWNER_GATE } },
    { id: "b-copy-per-target", title: "Copy the 7735HS profile, app list and patch list for each new target and keep a release per model", gate: { features: NO_OWNER_GATE } },
    { id: "c-replace-per-model-tags", title: "Replace the per-model tags with the common tag and move the OTA feed and signing Actions to it", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-common-core-target-profiles", [
      [8, "one gate decides every declared target; a new target starts with every common criterion unknown (ship-os.mts resolveProfile)"],
      [8, "the per-model tags, feed keys and installed units are untouched, so a revert is a code revert"],
      [9, "one ship-common.json and one product definition read by ship-os, the app stager and the patch applier"],
      [8, "owned repository only; no feed, key or device changes"],
      [6, "one more file kind (the release record) and a resolve step when a profile is read"],
      [9, COST],
    ]),
    ...scores("b-copy-per-target", [
      [4, "each target is checked, but nothing states that two targets are the same release"],
      [9, "separate files; deleting a target's copy undoes it"],
      [2, "three lists per target that drift; the 7735HS app table and the arm64 development image already differ (Home and Store only)"],
      [8, "owned repository only; no feed, key or device changes"],
      [7, "no new concept, but every change is made once per target"],
      [9, COST],
    ]),
    ...scores("c-replace-per-model-tags", [
      [6, "same gate as a, after the feed, the signing Actions and the customer index check are moved"],
      [2, "installed units and the signed indexes hold URLs under awai-meiji-7735hs-<build>-os-ota (sign-publish.mts PILOT.tag)"],
      [8, "one tag kind only"],
      [3, "touches the pilot and customer update path of installed units"],
      [6, "one tag kind, but a migration period with both"],
      [9, COST],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-29T11:45:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4808_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-29T11:46:00.000Z",
  expectedWinner: "a-common-core-target-profiles",
  expectedTotals: { "a-common-core-target-profiles": 132, "b-copy-per-target": 99, "c-replace-per-model-tags": 93 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "ded9a99d27310e3ed54785441eb8312c2d4d1e057d44324ed0231d62f346aa02",
};
export { computeInputsDigest, computeTotals };
