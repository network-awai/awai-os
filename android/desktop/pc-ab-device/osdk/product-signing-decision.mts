// DesignDecision for AWAI-4885: where the product signing of a whole target-files archive runs.
//
// Scored with the canonical criteria set design-default@2026-12-18.2 (com-junkawasaki/west-manifest,
// design-decision-policy.mts); no weight is set here. Assessment only: a score grants no authority.
import { CRITERIA_SET_ID, type DesignDecisionInput, type DesignScoreInput, type RecordedDesignDecision } from "./shipping-agent-ops-decisions.mts";

const NO_OWNER_GATE = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false } as const;
const CRITERIA = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;

const scores = (optionId: string, rows: [number, string][]): DesignScoreInput[] =>
  CRITERIA.map((criterionId, i) => ({ optionId, criterionId, score: rows[i][0], evidence: [rows[i][1]] }));

const INPUT: DesignDecisionInput = {
  decisionId: "awai-4885.where-signing-runs",
  question: "Where do the AOSP signing tools run for a whole target-files archive, when the keys may not leave the owner's Mac and the archive is on gad?",
  scope: "codex:AWAI-4885",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-gad-tools-mac-signer", title: "releasetools on gad; a session on the Mac holds the keys in memory and answers digests over SSH", gate: { features: NO_OWNER_GATE } },
    { id: "b-mac-vm-key-pipes", title: "releasetools in a Linux VM on the Mac; each tool reads its key from a pipe", gate: { features: NO_OWNER_GATE } },
    { id: "c-mac-vm-key-tmpfs", title: "as on 3 December: releasetools in a Linux VM on the Mac with all keys in its memory disk", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-gad-tools-mac-signer", [
      [9, "measured in the rehearsal of 2026-12-30 on two arm64 archives (3.9 GB signed): 6 min 16 s and 9 min 38 s on a busy host, 968 signatures by 101 roles, of which the signatures themselves took under 3 min over a relay with 200 to 750 ms round trip"],
      [8, "new files and Actions; the December way stays possible, and no key or image format changes"],
      [8, "AOSP's own hooks (signing_helper, java_path, payload_signer) and unmodified releasetools of the build; runs as build-ops Actions on the build host"],
      [8, "a key is in one process on the Mac and in no file; gad can ask for any signature while the session is open, which the log, a limit and `stop` bound"],
      [6, "one SSH relay and one signing process more, but no VM and no transfer of images"],
      [9, "the archive stays where it was built; the Mac makes RSA signatures only"],
    ]),
    ...scores("b-mac-vm-key-pipes", [
      [5, "signapk and apexer open a key file more than once, so each call needs a wrapper; not tried. The archive (2.9 GB, PC 5.5 GB) crosses the link twice: 1.4 MB/s was measured on 2026-12-30, with 24 connections"],
      [8, "a separate tool; nothing it leaves has to be undone"],
      [4, "a second Linux host beside the build host, and AGENTS.md has retired Linux VMs"],
      [8, "keys stay on the Mac, but in every process of the tools instead of one"],
      [3, "VM, x86 emulation, file sharing and transfers; December's failures were spaces in shared paths and an x86 JVM crash under Rosetta"],
      [4, "December's run under emulation took 62 to 76 min for the PC archive, plus 33 min of checks, plus the transfers"],
    ]),
    ...scores("c-mac-vm-key-tmpfs", [
      [6, "shown twice for the PC in December (AWAI-3064, AWAI-4252); the same transfers as b"],
      [8, "a separate tool; nothing it leaves has to be undone"],
      [2, "puts private keys into files, which the task and AGENTS.md forbid, and uses a Linux VM"],
      [4, "99 keys as files in a VM for up to 115 min, readable by each program there"],
      [4, "VM, x86 emulation, file sharing and transfers, but unwrapped tools"],
      [4, "the same run times as b"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-30T10:51:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4885_SIGNING_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-30T10:53:57.000Z",
  expectedWinner: "a-gad-tools-mac-signer",
  expectedTotals: { "a-gad-tools-mac-signer": 133, "b-mac-vm-key-pipes": 87, "c-mac-vm-key-tmpfs": 78 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "dadc9fcb1a26beceeacb0d78dc21c67c08e85f61c6f4952c4c57bf3e9fcc42a1",
};

// AWAI-4953: the PC and arm64 are both ready to be signed. One sitting of the owner for both, or two?
const SITTING_INPUT: DesignDecisionInput = {
  decisionId: "awai-4953.one-sitting-or-two",
  question: "The PC image and the arm64 image both need product keys. Are they signed in one sitting of the owner, and does one process hold the keys of both?",
  scope: "codex:AWAI-4953",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-one-sitting-session-per-product", title: "one sitting and one prompt; three processes: the apps' keys, the PC's keys, the arm64 keys", gate: { features: NO_OWNER_GATE } },
    { id: "b-one-sitting-one-session", title: "one sitting and one prompt; one process with the keys of both products", gate: { features: NO_OWNER_GATE } },
    { id: "c-two-sittings", title: "arm64 in one sitting, the PC in another", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-one-sitting-session-per-product", [
      [9, "rehearsed on 2026-12-31: both products signed with one start of the driver; the PC is signed while the arm64 images are built, so the second product adds little time"],
      [8, "one product can fail or be stopped and the other goes on; nothing is published, and a signed image that is not used has no effect"],
      [9, "the session, the table and the Actions stay per target, as they are; the driver starts them three times"],
      [8, "no process holds an OTA, AVB or Secure Boot key of both products, and an image or loader with a key of the other one is refused; the PC's keys are in memory in the same hour as those of arm64"],
      [6, "three processes, two logs of signatures to read instead of one"],
      [8, "one prompt and one stay of the owner; 210 key reads instead of 108, because each product reads the OS keys for itself"],
    ]),
    ...scores("b-one-sitting-one-session", [
      [9, "as a"],
      [6, "a failure of the session ends both products"],
      [3, "the session and the table know one target; both would have to change, against the rule in AGENTS.md that keeps the keys of the two products apart"],
      [3, "gad could ask one process for the PC's AVB signature while it works on an arm64 image; only the caller's care would prevent a mix-up"],
      [7, "one process"],
      [9, "one prompt, 110 key reads"],
    ]),
    ...scores("c-two-sittings", [
      [6, "the second product waits for another evening of the owner; the first sitting was already moved once"],
      [8, "as a"],
      [9, "as a"],
      [9, "as a, and the keys of the two products are never in memory on the same day"],
      [7, "one session at a time, but the preparation, the checks and the runbook twice"],
      [6, "two prompts and two stays; the apps of both are signed in the first, or their keys are read twice"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T11:49:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4953_SITTING_DECISION: RecordedDesignDecision = {
  input: SITTING_INPUT,
  evaluatedAt: "2026-12-31T11:50:00.000Z",
  expectedWinner: "a-one-sitting-session-per-product",
  expectedTotals: { "a-one-sitting-session-per-product": 133, "b-one-sitting-one-session": 103, "c-two-sittings": 118 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "98444b1572946475ee05691dd84b8022d18391240f304cdd201e9cf2c15d55e3",
};
