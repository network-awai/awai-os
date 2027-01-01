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

const NETWORK_INPUT: DesignDecisionInput = {
  decisionId: "awai-4961.how-other-computers-reach-it",
  question: "How do other computers of the same network reach the machine's AI once the owner has opened the door to them, in this first version?",
  scope: "codex:AWAI-4961",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-plain-with-warning", title: "Plain HTTP with a key, and the warning read before it is switched on", gate: { features: NO_OWNER_GATE } },
    { id: "b-own-certificate", title: "TLS with a certificate the machine makes, its fingerprint on the screen", gate: { features: NO_OWNER_GATE } },
    { id: "c-both", title: "Both, chosen by the owner of the machine", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-plain-with-warning", [
      [8, "the usual chat programs take an http address and a key; core/Face.java already speaks it and can be checked on the virtual device now"],
      [9, "off from the start and closed with one press; the keys are not bound to the transport (core/Lan.java), so TLS can go in front later"],
      [7, "the same form as the own door on 127.0.0.1"],
      [4, "whoever can listen in the network reads the questions and the key; the page says so before the switch, and the door takes one subnet only"],
      [9, "one address and one key; no certificate that somebody has to install or that runs out"],
      [8, "no cost"],
    ]),
    ...scores("b-own-certificate", [
      [4, "most programs refuse a certificate they do not know until somebody installs it on each computer; none of that is built or tried"],
      [8, "can be switched off too; certificates installed on other computers stay there"],
      [7, "the same API behind TLS"],
      [8, "nobody in the network reads along, as long as people compare the fingerprint"],
      [4, "a certificate to make, to renew and to install on every computer, and a new one when the address changes"],
      [7, "no fee; more work on each computer"],
    ]),
    ...scores("c-both", [
      [5, "the plain way works now, the other one still has to be built and tried"],
      [8, "each can be switched off"],
      [7, "the same API twice"],
      [6, "protects those who choose it; the others are as open as with plain HTTP"],
      [3, "two addresses, two explanations and a choice most people cannot judge"],
      [6, "no fee; both have to be kept"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T11:44:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

/** For the first version only. An encrypted way has to exist before a customer gets the machine (the coordinator's condition, open on AWAI-5011). */
export const AWAI_4961_NETWORK_DECISION: RecordedDesignDecision = {
  input: NETWORK_INPUT,
  evaluatedAt: "2026-12-31T11:49:00.000Z",
  expectedWinner: "a-plain-with-warning",
  expectedTotals: { "a-plain-with-warning": 121, "b-own-certificate": 102, "c-both": 98 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "d65fb6d97f3e23c6b9fe0bb5f4535c1c48b3c7e4e7045c6cea085400736e093c",
};

const ENCRYPTED_INPUT: DesignDecisionInput = {
  decisionId: "awai-5011.how-the-way-from-other-computers-is-encrypted",
  question: "How is the way from other computers of the network to the machine's AI encrypted, so that the caller finds out when it is another machine, without a specialist?",
  scope: "codex:AWAI-4961",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-install-the-certificate", title: "TLS with the machine's own certificate, which people install on every computer after they compared the fingerprint", gate: { features: NO_OWNER_GATE } },
    { id: "b-the-key-proves-the-certificate", title: "TLS with the machine's own certificate, and a small program on the caller's computer that lets the machine prove with the key that the certificate is its own", gate: { features: NO_OWNER_GATE } },
    { id: "c-public-name", title: "A public name for each machine below one of our zones, with a certificate of a public authority (as plex.direct does)", gate: { features: { ...NO_OWNER_GATE, thirdPartyImpact: true } } },
    { id: "d-awai-net", title: "Through the transport of Murakumo Net, with its app on both sides", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-install-the-certificate", [
      [4, "OpenAI's Python client does not read the certificates of the operating system but its own list, so installing one there is not enough for every program (openai-python issue 1204; docs/advanced/ssl.md of httpx 0.28.1)"],
      [6, "can be switched off, but a trusted certificate stays on every computer until somebody removes it"],
      [7, "the same API behind TLS"],
      [5, "safe only when people compare 64 letters; whoever does not is not told, and an installed root may speak for other places too"],
      [3, "several steps with administrator rights on each computer, and again when the certificate changes"],
      [7, "no fee; more work on each computer"],
    ]),
    ...scores("b-the-key-proves-the-certificate", [
      [7, "every program that takes an address and a key goes on as it is, with http://127.0.0.1 as the address; the small program has to be built, and packed for Windows and macOS before a customer gets it"],
      [8, "closing the program or the door ends it; nothing is installed among the trusted certificates"],
      [8, "the same API, the same keys; the program on the caller's computer is the own door of core/Face.java once more"],
      [9, "nobody can skip the check: without the proof the program sends neither key nor question; the key has 160 random bits, so the proof does not give it away"],
      [6, "one program with one address in it; nothing to compare, nothing that runs out"],
      [7, "no fee; one program to keep"],
    ]),
    ...scores("c-public-name", [
      [6, "every program works without a step, but only with a name service and a certificate service that we run for each machine; none of that exists"],
      [5, "names of machines stay in the public logs of certificates for ever"],
      [4, "no new public certificate and no DNS without the owner (AWAI-5011)"],
      [7, "checked by every program by itself; some routers refuse public names that lead to private addresses (reports for plex.direct)"],
      [5, "an office without internet loses it when the certificate runs out"],
      [5, "a service that has to run as long as the machines do"],
    ]),
    ...scores("d-awai-net", [
      [3, "its app on the caller's computer is for Awai OS; a customer's Windows or macOS computer cannot use it yet"],
      [7, "can be switched off"],
      [7, "the own transport of the platform"],
      [6, "would lead from outside into the machine through a second app"],
      [4, "enrolment of every computer"],
      [6, "no fee; two apps to keep"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T17:55:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_5011_DECISION: RecordedDesignDecision = {
  input: ENCRYPTED_INPUT,
  evaluatedAt: "2026-12-31T18:00:00.000Z",
  expectedWinner: "b-the-key-proves-the-certificate",
  expectedTotals: { "a-install-the-certificate": 89, "b-the-key-proves-the-certificate": 121, "c-public-name": 85, "d-awai-net": 88 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "d8ad9e6bbeec86ef187da7edc49b087d7aca3c0d620e73384479ffa588428c96",
};

const MODEL_PLACE_INPUT: DesignDecisionInput = {
  decisionId: "awai-5014.where-the-model-lies",
  question: "How does the AI model get onto a 7735HS that is sold, so that the machine answers after it is switched on and nobody has to do anything else?",
  scope: "codex:AWAI-4961",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-in-the-image", title: "A model of at most 4B inside the image of Awai OS", gate: { features: NO_OWNER_GATE } },
    { id: "b-own-read-only-area", title: "A partition of its own, written by the installer and mounted read only, outside the two slots", gate: { features: NO_OWNER_GATE } },
    { id: "c-copied-on-the-bench", title: "Copied onto each running machine before it is sent", gate: { features: NO_OWNER_GATE } },
    { id: "d-customer-downloads", title: "The customer downloads it after the first start", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-in-the-image", [
      [7, "a like form answered on a virtual device (AWAI-4961); in build 1796450147 a slot has about 4.3 GiB left, so 8B and 14B do not fit"],
      [5, "comes off only with another OS image"],
      [8, "the place exists and the app reads it (/product/etc/hataraku/models); covered by verified boot"],
      [5, "every update of the OS carries the model, about 2.5 GB more than the 1.3 GB of today"],
      [8, "no new part in the installer or in the start"],
      [5, "2.5 GB more for every machine and every update"],
    ]),
    ...scores("b-own-read-only-area", [
      [7, "16 GiB that no machine uses today hold 8B and 14B, not 30B-A3B; read in the sources on 2027-01-01, not tried"],
      [7, "an older build starts and ignores it, without an AI; a newer model goes into the data of the app, because an OTA cannot write the area"],
      [6, "not covered by verified boot, so the app checks the SHA-256; the boot loader, its keys and the rule of the TPM stay as they are"],
      [8, "the slots, the OTA and the user data do not change; when the area is missing the start has to go on, which a test has to show"],
      [4, "a step in the signed installer, a mount after the first boot stage, SELinux labels, and the model as a file beside the image at every installation"],
      [9, "takes the unused 16 GiB; an update of the OS gets no bigger"],
    ]),
    ...scores("c-copied-on-the-bench", [
      [4, "somebody has to do it for each machine, and the machine has to run for it"],
      [8, "a file in the data of the app"],
      [6, "no new part, but a step by hand that no record of the image shows"],
      [8, "one machine at a time"],
      [3, "work by hand on every machine, and again after a reset"],
      [5, "no fee; the time of a person for each machine"],
    ]),
    ...scores("d-customer-downloads", [
      [3, "needs a network, a consent and 5 to 9 GB before the first answer, so switching on is not enough"],
      [9, "a file in the data of the app; it can be deleted"],
      [7, "the way Murakumo Net already takes, with consent for each download"],
      [8, "nothing is in the image"],
      [7, "nothing to do before the machine is sent"],
      [7, "no fee; the line of the customer"],
    ]),
  ],
  hold: false,
  observedAt: "2027-01-01T01:45:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

/** Only the way. Writing the area needs an installer signed with the owner's approval, and a first test on the virtual PC; no image gets the app or a model before the owner agrees. */
export const AWAI_5014_DECISION: RecordedDesignDecision = {
  input: MODEL_PLACE_INPUT,
  evaluatedAt: "2027-01-01T01:50:00.000Z",
  expectedWinner: "b-own-read-only-area",
  expectedTotals: { "a-in-the-image": 100, "b-own-read-only-area": 114, "c-copied-on-the-bench": 92, "d-customer-downloads": 104 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "287f1dffdfc013c807c932f1bc339e72668280970531cb151f46186f6bd44f6f",
};
