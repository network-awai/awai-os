// DesignDecision for the part of Awai OS that offers an agent API and earns after the machine is switched on: where it lives
// (AWAI-4961).
//
// Scored with the canonical criteria set design-default@2026-12-18.2 (com-junkawasaki/west-manifest,
// design-decision-policy.mts); no weight is set here. Assessment only: a score grants no authority.
import { CRITERIA_SET_ID, type DesignDecisionInput, type DesignScoreInput, type RecordedDesignDecision } from "./shipping-agent-ops-decisions.mts";

const NO_OWNER_GATE = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false } as const;
const CRITERIA = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;

const scores = (optionId: string, rows: [number, string][]): DesignScoreInput[] =>
  CRITERIA.map((criterionId, i) => ({ optionId, criterionId, score: rows[i][0], evidence: [rows[i][1]] }));

const INPUT: DesignDecisionInput = {
  decisionId: "awai-4961.where-the-agent-server-runs",
  question: "What on Awai OS offers the agent API and does paid jobs after every start, once the owner has agreed?",
  scope: "codex:AWAI-4961",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-extend-provider-host", title: "Extend network.awai.providerhost", gate: { features: NO_OWNER_GATE } },
    { id: "b-own-app", title: "A new app network.awai.hataraku with its own user, a specialUse foreground service and its own model processes", gate: { features: NO_OWNER_GATE } },
    { id: "c-system-service", title: "A native system service in the OS image", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-extend-provider-host", [
      [4, "its foreground service is dataSync (android/provider-host/AndroidManifest.xml), which Android 15 and later do not start from BOOT_COMPLETED and stop after six hours a day; it asks the owner again for every offer; it has never run on a device"],
      [8, "an app; removing it restores the device"],
      [6, "keeps the ADR 0051 host, but its consent is one per offer and not the Delegation of contribution-floor.mts"],
      [4, "it reads the model through the inference broker, the process the owner's own apps use, so jobs of others would share it"],
      [5, "one app less, but two kinds of consent and two kinds of start in it"],
      [8, "no paid service; the signed-order code would be rewritten"],
    ]),
    ...scores("b-own-app", [
      [8, "specialUse has no ban at boot and no time limit; the app installs on the present image, so it can be tested without an OS build"],
      [9, "an APK; removing it removes its data, its keys and its engine"],
      [8, "signs the records of ai-server-records.mts and passes its vectors; the engine is the pin of apps/murakumo/pins.json"],
      [9, "own user and own model processes; no permission of another app and no provider, so personal data of other apps cannot reach it"],
      [7, "one package with one service; a second inference engine beside Murakumo's"],
      [8, "no paid service; 40 MB of engine libraries a second time"],
    ]),
    ...scores("c-system-service", [
      [4, "needs a full image build and an OTA for every change; gad has about 38 GB free and a build needs more"],
      [5, "comes off only with another OS image"],
      [6, "the rules can be the same, but SELinux policy and init files are added that no other product app has"],
      [4, "a system user reachable from the network face is a larger loss than an app's"],
      [4, "SELinux domain, init service and key access of its own"],
      [4, "one long build for each try"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T08:50:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4961_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-31T08:55:00.000Z",
  expectedWinner: "b-own-app",
  expectedTotals: { "a-extend-provider-host": 95, "b-own-app": 132, "c-system-service": 73 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "f3c0b53a650daa1d5d48267f9e03972027e693ac795ae46278d99ba98bd6e519",
};

const NAME_INPUT: DesignDecisionInput = {
  decisionId: "awai-4961.what-the-app-is-called",
  question: "What is the Android app called that offers this machine's AI and lends its free time?",
  scope: "codex:AWAI-4961",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-hataraku", title: "Hataraku, network.awai.hataraku, with AI サーバー in small type beside it", gate: { features: NO_OWNER_GATE } },
    { id: "b-awai-server", title: "Awai Server, network.awai.server", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-hataraku", [
      [8, "docs/app-ownership.md: Hataraku is the screen to lend a machine's spare resources and to stop; one name for one purpose"],
      [8, "renamed before the first install and the first merge; afterwards an application ID cannot be changed without a new install"],
      [9, "the owner's rule of 15 and 16 December 2026: apps, bots and roles carry Japanese everyday words in roman letters, no English nouns"],
      [8, "a name; the web screen of app-hataraku stays as it is"],
      [7, "no second name to explain, but the web screen and the Android app share one"],
      [8, "no cost"],
    ]),
    ...scores("b-awai-server", [
      [6, "says what it is to people who know the word server, and hides that Hataraku exists for the same purpose"],
      [8, "the same"],
      [2, "an English noun, against the owner's rule"],
      [8, "a name"],
      [5, "two names for one purpose"],
      [8, "no cost"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T09:20:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4961_NAME_DECISION: RecordedDesignDecision = {
  input: NAME_INPUT,
  evaluatedAt: "2026-12-31T09:25:00.000Z",
  expectedWinner: "a-hataraku",
  expectedTotals: { "a-hataraku": 130, "b-awai-server": 99 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "03742584cbca0dc7abb59a84746e8ad13d56830a95a2b5b155f5259ea2fb6834",
};
