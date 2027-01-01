// DesignDecision for AWAI-4953: which Home the next PC and arm64 images hold.
//
// Scored with the canonical criteria set design-default@2026-12-18.2 (com-junkawasaki/west-manifest,
// design-decision-policy.mts); no weight is set here. Assessment only: a score grants no authority.
import { CRITERIA_SET_ID, type DesignDecisionInput, type DesignScoreInput, type RecordedDesignDecision } from "./shipping-agent-ops-decisions.mts";

const NO_OWNER_GATE = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false } as const;
const CRITERIA = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;

const scores = (optionId: string, rows: [number, string][]): DesignScoreInput[] =>
  CRITERIA.map((criterionId, i) => ({ optionId, criterionId, score: rows[i][0], evidence: [rows[i][1]] }));

const INPUT: DesignDecisionInput = {
  decisionId: "awai-4953.home-of-the-next-images",
  question: "Do the next PC and arm64 images keep Home 26, or do they get the new Home that is built from main with the form service off?",
  scope: "codex:AWAI-4953",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-new-home-both", title: "the new Home in both images", gate: { features: NO_OWNER_GATE } },
    { id: "b-home-26-both", title: "Home 26 in both images; the new Home in the release after", gate: { features: NO_OWNER_GATE } },
    { id: "c-new-home-arm64-only", title: "the new Home on arm64, Home 26 on the PC", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-new-home-both", [
      [9, "the way from Home to Itonami to Murakumo was tried with Home 49 and Itonami 1006; a screen reader moves between the items of Home since #1496; Home passes its own network check (home-check-plan.json, #1564)"],
      [6, "a device that has the new Home cannot go back to 26 in place; the previous slot stays until the update is marked good. That the data of the Home before is kept has to be shown in the update from 147, before the image is signed"],
      [9, "the image is built from main, and so is this Home; the launcher in it asks Home before it opens an app (#1489), which came to main after Home 26 was built"],
      [8, "one version on both products, checked on a device and in both trial images before the sitting"],
      [8, "one APK for both; the lock, the check and the signature are done once"],
      [7, "one more app to sign, in seconds, and one more trial image, which the other new apps need anyway"],
    ]),
    ...scores("b-home-26-both", [
      [4, "seen on 2026-12-31 in the trial 1796452017: the screen reader reads Home as one page only; Home 26 does not pass home-check-plan.json; the way to Murakumo was not tried with it"],
      [8, "nothing changes for the data of Home"],
      [3, "the image would hold an app that main no longer has"],
      [4, "each device would get a Home that fails its network check, until the release after"],
      [9, "nothing to do now"],
      [6, "nothing to do now, but the same work and one more update of every device later"],
    ]),
    ...scores("c-new-home-arm64-only", [
      [5, "helps arm64 only; the PCs in use are the devices that people have"],
      [6, "as a, for arm64"],
      [4, "two products from one source with two versions of the same app"],
      [5, "as b for the PC"],
      [4, "two locks, two checks and two states to explain"],
      [5, "most of the work of a for half of the effect"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T12:05:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4953_HOME_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-31T12:10:00.000Z",
  expectedWinner: "a-new-home-both",
  expectedTotals: { "a-new-home-both": 126, "b-home-26-both": 84, "c-new-home-arm64-only": 79 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "52dfe840e8cff6eeb9836252dc0e4b317047ec0bf7c02045598e938cda9a73ac",
};
