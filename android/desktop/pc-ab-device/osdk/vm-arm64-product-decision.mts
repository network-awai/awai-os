// DesignDecisions for the arm64 product of the Mac virtual machine: which product matches the shipping PC (AWAI-4098), and
// where its own name and the missing Bluetooth adapter are handled (AWAI-4887).
//
// Scored with the canonical criteria set design-default@2026-12-18.2 (com-junkawasaki/west-manifest,
// design-decision-policy.mts); no weight is set here. Assessment only: a score grants no authority.
import { CRITERIA_SET_ID, type DesignDecisionInput, type DesignScoreInput, type RecordedDesignDecision } from "./shipping-agent-ops-decisions.mts";

const NO_OWNER_GATE = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false } as const;
const CRITERIA = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;
const COST = "no paid service or new host; one long build on gad and a VM on an owned Mac";

const scores = (optionId: string, rows: [number, string][]): DesignScoreInput[] =>
  CRITERIA.map((criterionId, i) => ({ optionId, criterionId, score: rows[i][0], evidence: [rows[i][1]] }));

const INPUT: DesignDecisionInput = {
  decisionId: "awai-4098.vm-arm64-product",
  question: "Which arm64 product is built for the Mac virtual machine so that it matches the shipping 7735HS build and can pass every common ship criterion?",
  scope: "codex:AWAI-4098",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-generic-arm64-ab-gbl", title: "lineage_Generic_arm64 with the A/B layer of the PC product and the Awai GBL loader ported to arm64", gate: { features: NO_OWNER_GATE } },
    { id: "b-virtio-grub", title: "lineage_virtio_arm64only with its upstream GRUB", gate: { features: NO_OWNER_GATE } },
    { id: "c-virtio-gbl", title: "lineage_virtio_arm64only with GRUB replaced by the Awai GBL loader", gate: { features: NO_OWNER_GATE } },
    { id: "d-virtio-then-generic", title: "Build and boot lineage_virtio_arm64only first, then build option a for release", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-generic-arm64-ab-gbl", [
      [7, "no common criterion is ruled out: on 2026-12-29 the staged GBL f0b55183 linked for aarch64, ran under enforced Secure Boot in QEMU (an unsigned copy got Access Denied) and refused a disk without Awai partitions; an Android boot with AVB green is not shown yet"],
      [8, "a separate product and loader target; reverting the change restores the source"],
      [9, "device/mainline/generic 3d402dc5, stage-build-candidate.py, the kernel pins and the loader are those of lineage_Generic_x86_64_awai_ab"],
      [7, "changes the shared A/B stager and loader patches, so the x86_64 output has to be shown unchanged"],
      [5, "one product definition for two architectures, but the VM needs a TPM emulator and Secure Boot firmware"],
      [9, COST],
    ]),
    ...scores("b-virtio-grub", [
      [3, "boots-on-target cannot pass: GRUB does not verify AVB and the command line sets verifiedbootstate=orange (device/virt/virt-common 5da81829 BoardConfigVirtCommon.mk)"],
      [8, "a separate product; reverting the change restores the source"],
      [4, "the Awai apps and patches are shared; device tree, kernel, partitions and loader are not those of the PC"],
      [9, "new files only"],
      [7, "upstream image that starts with firmware alone"],
      [9, COST],
    ]),
    ...scores("c-virtio-gbl", [
      [5, "can reach verified boot, but the first-stage mount, persist, boot state and OTA layer of the PC has to be ported to device/virt as well"],
      [8, "a separate product; reverting the change restores the source"],
      [4, "the loader is shared; device tree, kernel and partitions are not, and the A/B layer becomes a second copy"],
      [8, "loader patches are shared, the rest is new files"],
      [4, "two A/B layers to keep in step, plus the TPM emulator and Secure Boot firmware"],
      [9, COST],
    ]),
    ...scores("d-virtio-then-generic", [
      [6, "an earlier Android screen, but its boot, OTA and data results do not count for the product that is released"],
      [8, "separate products; reverting the change restores the source"],
      [7, "ends at option a, with the virtio definition kept or removed afterwards"],
      [7, "the same shared changes as option a"],
      [3, "two products, two kernels and two boot chains during the work"],
      [7, "no paid service, but two long builds on the shared build host"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-29T15:05:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4098_PRODUCT_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-29T15:06:00.000Z",
  expectedWinner: "a-generic-arm64-ab-gbl",
  expectedTotals: { "a-generic-arm64-ab-gbl": 125, "b-virtio-grub": 100, "c-virtio-gbl": 103, "d-virtio-then-generic": 107 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "3ac4c687091c371369711f92e7a12be3e8aeabedddcabe43c32366c8527d3d00",
};

const NAME_INPUT: DesignDecisionInput = {
  decisionId: "awai-4887.vm-arm64-name-and-bluetooth",
  question: "Where does the arm64 product get a name people can read, and how does it stop the Bluetooth process that ends without an adapter?",
  scope: "codex:AWAI-4887",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-arm64-stager", title: "The arm64 product's own files, written by stage-vm-arm64.py: model name, no property override, no Bluetooth feature or HAL", gate: { features: NO_OWNER_GATE } },
    { id: "b-shared-device-files", title: "The shared device.mk, options.mk and libinit of device/mainline", gate: { features: NO_OWNER_GATE } },
    { id: "c-qemu-options", title: "QEMU: a device tree with another model and an emulated Bluetooth adapter", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-arm64-stager", [
      [8, "both causes are in the product configuration: options.mk only defaults TARGET_BLUETOOTH_HAL, and libinit replaces the model only when set_properties_from says so"],
      [9, "three edits and one new file in a script that only this target runs"],
      [8, "the shared patches stay as they are, as the script already does for the device name"],
      [9, "no file of source-record-7735hs.json changes"],
      [8, "no new step: the profile vm-arm64 already runs last"],
      [9, COST],
    ]),
    ...scores("b-shared-device-files", [
      [6, "fixes the VM too, but the PC needs both: its name comes from the firmware and it has Bluetooth"],
      [6, "the PC build 1796452002 would no longer match its recorded source"],
      [6, "one place for both targets, with a condition for each"],
      [2, "changes files of the PC product"],
      [6, "conditions per target in shared files"],
      [5, "a new full PC build"],
    ]),
    ...scores("c-qemu-options", [
      [4, "only VMs started with these options get the name; the image itself keeps the fault"],
      [9, "options of one start command"],
      [3, "the product's name would live outside the product"],
      [9, "no source changes"],
      [3, "a device tree to keep in step with each QEMU version, and an adapter that QEMU no longer has"],
      [8, "no paid service; more work at every start"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-30T12:10:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4887_NAME_DECISION: RecordedDesignDecision = {
  input: NAME_INPUT,
  evaluatedAt: "2026-12-30T12:15:00.000Z",
  expectedWinner: "a-arm64-stager",
  expectedTotals: { "a-arm64-stager": 136, "b-shared-device-files": 85, "c-qemu-options": 97 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "20b4d26233f9d299951f672e6702ff080ecaceaf636a9b256ddc7d949b39f54e",
};
