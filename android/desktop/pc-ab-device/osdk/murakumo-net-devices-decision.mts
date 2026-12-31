// DesignDecision for AWAI-5001: what the list of devices in Murakumo Net holds until a person can add one.
//
// Scored with the canonical criteria set design-default@2026-12-18.2 (com-junkawasaki/west-manifest,
// design-decision-policy.mts); no weight is set here. Assessment only: a score grants no authority.
import { CRITERIA_SET_ID, type DesignDecisionInput, type DesignScoreInput, type RecordedDesignDecision } from "./shipping-agent-ops-decisions.mts";

const NO_OWNER_GATE = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false } as const;
const CRITERIA = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;

const scores = (optionId: string, rows: [number, string][]): DesignScoreInput[] =>
  CRITERIA.map((criterionId, i) => ({ optionId, criterionId, score: rows[i][0], evidence: [rows[i][1]] }));

const INPUT: DesignDecisionInput = {
  decisionId: "awai-5001.murakumo-net-device-list",
  question: "The app shipped with one device of the owner in its list. What does the next version hold, while the app has no field to add a device?",
  scope: "codex:AWAI-5001",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-empty-list-now", title: "the list is empty; the field to add a device follows in its own issue", gate: { features: NO_OWNER_GATE } },
    { id: "b-field-first", title: "design and build the field first, then ship both", gate: { features: NO_OWNER_GATE } },
    { id: "c-leave", title: "leave the device in the list", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-empty-list-now", [
      [8, "the app already has the text for an empty list, and the build, its descriptor and its content policy follow from the list; ready for the next candidate"],
      [9, "one data file; a device can be put back by the same build"],
      [9, "names of a machine come from the device or the account, not from the source (AWAI-5001)"],
      [8, "no other person sees a device of the owner; the owner misses the report of that device until the field is there"],
      [9, "no new screen, store or consent"],
      [9, "no extra build or design work before the signing session"],
    ]),
    ...scores("b-field-first", [
      [4, "needs a Figma design, a store on the device, a content policy that is not fixed at build time, and a Cuttlefish check before the candidate"],
      [7, "a new stored list has to be kept compatible"],
      [8, "the same end state as a, later"],
      [7, "the list of the present version stays with everyone for longer"],
      [4, "the fixed content policy does not allow an address that is typed in; this needs a design of its own"],
      [4, "holds up the signing session of all the apps"],
    ]),
    ...scores("c-leave", [
      [2, "the candidate would carry a private address, which this task is to remove"],
      [3, "what is published once cannot be taken back"],
      [1, "against the rule of AWAI-5001"],
      [1, "every person who installs the app sees the device"],
      [9, "nothing to do"],
      [5, "no work now, a second signing session later"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T11:20:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_5001_DEVICE_LIST_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-31T11:25:00.000Z",
  expectedWinner: "a-empty-list-now",
  expectedTotals: { "a-empty-list-now": 138, "b-field-first": 91, "c-leave": 46 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "e208e64273a2f4f8e69d7a22e1cad561b432e99536ccad31d131a001d736cebe",
};
