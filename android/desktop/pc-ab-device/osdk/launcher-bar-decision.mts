// DesignDecision for AWAI-4953: where is the launcher's bar that stays after an unlock repaired for build 150 (AWAI-5088)?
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
  decisionId: "awai-5088.launcher-bar-after-unlock",
  question: "Where is the bar repaired that stays over Home and every app after an unlock, for build 150?",
  scope: "codex:AWAI-4953",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-home-now-launcher-next-build", title: "Home starts an invisible screen after an unlock, so the launcher looks again; the launcher follows with the next normal OS build", gate: { features: NO_OWNER_GATE } },
    { id: "b-launcher-for-150", title: "The launcher looks again by itself when the lock screen goes; 150 waits for an OS build with it", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-home-now-launcher-next-build", [
      [9, "seven checks in the virtual PC passed on the day the fault was found; Home gets a new version for 150 in any case"],
      [9, "an app update takes it back, without an OS update"],
      [6, "it works around the launcher, where the cause is; the issue stays open for that"],
      [8, "one screen that no other app can start and one receiver for a protected broadcast; about a second of the bar stays over an app"],
      [7, "one small activity in Home that goes when the launcher is repaired"],
      [9, "no OS build"],
    ]),
    ...scores("b-launcher-for-150", [
      [4, "an OS build with a mount, a new comparison and a new trial before 150 can be signed"],
      [7, "only an OS update takes it back"],
      [10, "the repair is where the cause is"],
      [7, "removes the bar after an unlock and beside the PIN prompt, but changes the system launcher shortly before a release"],
      [6, "the mount is a root step of the owner, and a swapped OS module needs a new rule in derived-source.mts"],
      [3, "a build and a trial for each of the two products"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T21:23:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_5088_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-31T21:30:00.000Z",
  expectedWinner: "a-home-now-launcher-next-build",
  expectedTotals: { "a-home-now-launcher-next-build": 131, "b-launcher-for-150": 96 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "4146f1c4e8f7b78db30af9ca6d0bef14901ddbbcac6805f2b47e596e8394f3d7",
};
export { computeInputsDigest, computeTotals };
