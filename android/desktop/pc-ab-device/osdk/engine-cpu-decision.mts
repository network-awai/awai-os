// DesignDecision for AWAI-5074: how the text engine of Murakumo gets the fast CPU instructions on x86_64.
//
// Scored with the canonical criteria set design-default@2026-12-18.2 (com-junkawasaki/west-manifest,
// design-decision-policy.mts); no weight is set here. Assessment only: a score grants no authority.
import { CRITERIA_SET_ID, type DesignDecisionInput, type DesignScoreInput, type RecordedDesignDecision } from "./shipping-agent-ops-decisions.mts";

const NO_OWNER_GATE = { physicalPresence: false, legalOrContract: false, realMoney: false, thirdPartyImpact: false } as const;
const CRITERIA = ["verified-goal-throughput", "reversibility", "canonical-source-alignment", "impact-containment", "operational-simplicity", "cost-performance"] as const;

const scores = (optionId: string, rows: [number, string][]): DesignScoreInput[] =>
  CRITERIA.map((criterionId, i) => ({ optionId, criterionId, score: rows[i]![0], evidence: [rows[i]![1]] }));

const INPUT: DesignDecisionInput = {
  decisionId: "awai-5074.fast-cpu-library",
  question: "How does the text engine take the fast CPU instructions when it starts, on x86_64, without breaking a CPU that lacks them?",
  scope: "codex:AWAI-4961",
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    { id: "a-one-more-library", title: "all libraries of today stay, one fast CPU library is added, and it takes the place of the plain one only after it has loaded", gate: { features: NO_OWNER_GATE } },
    { id: "b-ggml-all-variants", title: "GGML_BACKEND_DL with GGML_CPU_ALL_VARIANTS; ggml looks through a folder and picks", gate: { features: NO_OWNER_GATE } },
    { id: "c-two-engines", title: "a second whole engine with the fast instructions; the app picks one of the two", gate: { features: NO_OWNER_GATE } },
  ],
  scores: [
    ...scores("a-one-more-library", [
      [9, "ggml has the two calls it needs (ggml_backend_load, ggml_backend_unload), and nothing else in the engine calls the CPU library directly (read from the symbol tables)"],
      [9, "without the one file the engine is the one of today"],
      [8, "the same pinned source and the same flags as ggml's own variant 'haswell', in a second pass of build-native.py"],
      [9, "ggml, ggml-base, ggml-cpu and llama keep their bytes, and so does arm64; the fast library is opened by its full path inside the app"],
      [7, "one short file and one build pass more"],
      [8, "one library more in the app, about 1.4 MB"],
    ]),
    ...scores("b-ggml-all-variants", [
      [4, "ggml lists a folder, but the libraries of this app stay inside the APK, where there is no folder to list"],
      [6, "ggml, ggml-base and ggml-cpu all change"],
      [9, "ggml's own way"],
      [4, "it opens every variant to ask it, does not check that the system saves the wide registers, and also loads a library that an environment variable names"],
      [5, "14 variants are built, and 12 of them have to be left out by hand"],
      [6, "a longer build; the size is that of a when only two are kept"],
    ]),
    ...scores("c-two-engines", [
      [7, "works, but the measuring program could not measure the CPU library of the app by its SHA-256, because it would be a part of a larger file"],
      [9, "without the second engine it is the one of today"],
      [6, "the same source, linked in a second way that nothing else uses"],
      [8, "the engine of today keeps its bytes; two whole engines have to stay equal in what they do"],
      [6, "a second kind of build and a choice in Java"],
      [6, "about 6 MB more"],
    ]),
  ],
  hold: false,
  observedAt: "2026-12-31T23:40:00.000Z",
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_5074_CPU_DECISION: RecordedDesignDecision = {
  input: INPUT,
  evaluatedAt: "2026-12-31T23:45:00.000Z",
  expectedWinner: "a-one-more-library",
  expectedTotals: { "a-one-more-library": 136, "b-ggml-all-variants": 92, "c-two-engines": 113 },
  expectedOutcome: "agent-executes",
  expectedInputsDigest: "7f4ad0d707580b07a29266d8033709bb51c6387cf0101c53175d968449f71bfc",
};
