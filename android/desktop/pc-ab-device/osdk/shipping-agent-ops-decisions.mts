// Canonical DesignDecision records for AWAI-4581 (item:1423) — Shipping-Image Agent Ops,
// Enrolled vs Ephemeral Delegation, Overlay/Esc x2 Recovery, and MCP + Agent Plugin Packaging.
//
// Uses canonical criteria set `design-default@2026-12-18.2` from com-junkawasaki/west-manifest
// docs/process-cycle/ontology/design-decision-policy.mts (never invents or overrides weights).
// Assessment/proposal only (OSDK `Data != Authority`).
import { createHash } from "node:crypto";

export const DESIGN_DECISION_SCOPE = "codex:design-decision-scoring" as const;
export const DESIGN_DECISION_VERSION = "2026-12-18.1" as const;
export const HANDAN_SCOPE = "codex:awai-4581" as const;
export const EVALUATED_AT = "2026-12-21T05:30:00.000Z" as const;

export const CANONICAL_CRITERIA_SET_V2 = {
  id: "design-default",
  version: "2026-12-18.2",
  source:
    "codex:design-decision-scoring; owner directive 2026-12-18 (Bot item 1314 follow-up: measure the unknown costs, add a cost criterion, re-decide)",
  criteria: [
    {
      id: "verified-goal-throughput",
      weight: 4,
      meaning: "more independently verified Goal units per week",
      source: "JUN-1841 Handan TOC Throughput",
    },
    {
      id: "reversibility",
      weight: 3,
      meaning: "easier and verified rollback",
      source: "handan-deploy-policy.mts rollback / owner-gates-policy.mts computeConsentScope (KOTOBA-164)",
    },
    {
      id: "canonical-source-alignment",
      weight: 3,
      meaning: "keeps one canonical .mts / Ontology SDK source and generated projections",
      source: "JUN-1823 / JUN-1841 canonical .mts governance",
    },
    {
      id: "impact-containment",
      weight: 2,
      meaning: "smaller impact scope (owned repo before owned org before public)",
      source: "owner-gates-policy.mts computeConsentScope (KOTOBA-164)",
    },
    {
      id: "operational-simplicity",
      weight: 1,
      meaning: "fewer moving parts and dependencies to operate",
      source: "owner-gates-policy.mts evaluateRuntimeDependency (KOTOBA-262)",
    },
    {
      id: "cost-performance",
      weight: 3,
      meaning:
        "lower monthly cost for the same verified work; scored by cost-performance-policy.mts costPerformanceScores from measured / public-listed intervals, and missing (owner decides) while the cost interval is indeterminate",
      source:
        "owner directive 2026-12-18 (Bot item 1314 follow-up); docs/research/cost-performance-1314-addendum-2026-12-18.md",
    },
  ],
  rationale:
    "Weight 3 puts cost in the second tier with reversibility and canonical-source alignment and below verified-goal-throughput (4): cost per unit of verified work matters, but cheaper unverified work is no gain (JUN-1841). The weight was fixed before the re-decision was scored; at 4 or more it can flip the 2026-12-18 CI plane decision (see the addendum), and that is recorded rather than hidden.",
  validation:
    "pending: set under the owner directive by the implementing agent, which earns no reward from the CI plane outcome; an independent verifier must confirm the weight against comparable decisions before it counts as an adopted trial weight (JUN-1841); until then it is the canonical default with this note",
  supersedes: "design-default@2026-12-18.1",
} as const;

export const CRITERIA_SET_ID = "design-default@2026-12-18.2" as const;

export type DesignOptionInput = {
  id: string;
  title: string;
  gate: {
    features: {
      physicalPresence: boolean;
      legalOrContract: boolean;
      realMoney: boolean;
      thirdPartyImpact: boolean;
    };
  };
};

export type DesignScoreInput = {
  optionId: string;
  criterionId: string;
  score: number;
  evidence: string[];
};

export type DesignDecisionInput = {
  decisionId: string;
  question: string;
  scope: string;
  criteriaSetId: typeof CRITERIA_SET_ID;
  options: DesignOptionInput[];
  scores: DesignScoreInput[];
  hold: boolean;
  observedAt: string;
  secretsLogged: false;
  mutatesPort8788: false;
};

export type RecordedDesignDecision = {
  input: DesignDecisionInput;
  evaluatedAt: string;
  expectedWinner: string;
  expectedTotals: Record<string, number>;
  expectedOutcome: "agent-executes";
  expectedInputsDigest: string;
};

const NO_OWNER_GATE = {
  physicalPresence: false,
  legalOrContract: false,
  realMoney: false,
  thirdPartyImpact: false,
} as const;

export function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(",")}}`;
}

export function computeInputsDigest(input: DesignDecisionInput): string {
  return createHash("sha256")
    .update(
      stableJson({
        scope: DESIGN_DECISION_SCOPE,
        version: DESIGN_DECISION_VERSION,
        criteriaSet: CANONICAL_CRITERIA_SET_V2,
        decisionId: input.decisionId,
        question: input.question,
        handanScope: input.scope,
        options: input.options,
        scores: input.scores,
        hold: input.hold,
      }),
    )
    .digest("hex");
}

export function computeTotals(input: DesignDecisionInput): Record<string, number> {
  const weights = new Map<string, number>(
    CANONICAL_CRITERIA_SET_V2.criteria.map((c) => [c.id, c.weight]),
  );
  const totals: Record<string, number> = {};
  for (const o of input.options) {
    let sum = 0;
    for (const c of CANONICAL_CRITERIA_SET_V2.criteria) {
      const s = input.scores.find((x) => x.optionId === o.id && x.criterionId === c.id);
      if (!s) throw new Error(`missing score ${o.id}/${c.id}`);
      sum += s.score * (weights.get(c.id) ?? 0);
    }
    totals[o.id] = sum;
  }
  return totals;
}

function v2Scores(
  optionId: string,
  values: readonly [number, number, number, number, number, number],
  evidence: readonly [string[], string[], string[], string[], string[], string[]],
): DesignScoreInput[] {
  return CANONICAL_CRITERIA_SET_V2.criteria.map((c, i) => ({
    optionId,
    criterionId: c.id,
    score: values[i],
    evidence: evidence[i],
  }));
}

const D1_INPUT: DesignDecisionInput = {
  decisionId: "awai-4581.enrolled-vs-ephemeral-delegation",
  question:
    "How should shipping Awai OS (user/release-keys) separate long-lived fleet/owner controller access from 30-minute ephemeral AgentLease revocation without opening unauthenticated TCP 5555?",
  scope: HANDAN_SCOPE,
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    {
      id: "a-dango-enrolled-plus-ephemeral-lease",
      title:
        "Dual-tier EnrolledController (dango/caveat-wire-v1 metadata + ADB fingerprint pin) vs ephemeral AgentLease; ephemeral Stop/Esc x2/expiry/reboot unpairs only non-enrolled keys and fails closed to full wipe when zero valid enrolled controllers remain; TCP 5555 stays closed",
      gate: { features: NO_OWNER_GATE },
    },
    {
      id: "b-blanket-revoke-all-keys",
      title:
        "Keep blanket clearDebuggingKeys() and adb_wifi_enabled=0 on every Stop, Esc x2, expiry, or reboot",
      gate: { features: NO_OWNER_GATE },
    },
    {
      id: "c-unauthenticated-tcp-5555",
      title:
        "Re-enable unauthenticated service.adb.tcp.port=5555 on shipping user/release-keys builds",
      gate: { features: NO_OWNER_GATE },
    },
  ],
  scores: [
    ...v2Scores("a-dango-enrolled-plus-ephemeral-lease", [9, 9, 9, 9, 6, 9], [
      ["AWAI-4581: preserves enrolled fleet/owner controller across ephemeral task stops without manual re-pair"],
      ["EnrolledControllerPolicy.java: fail-closed fallback clears all keys when zero valid enrolled controllers remain; explicit forget-enrolled-controller revokes immediately"],
      ["west-manifest owner-gates-policy.mts LAUNCH_DELEGATION_DANGO_WIRE=dango/caveat-wire-v1; device-ops-ontology.mts EnrolledController"],
      ["AWAI-3682 / ADR-2608130100: TCP 5555 remains closed; ephemeral task keys are strictly unpaired on Stop/Esc x2/expiry/reboot"],
      ["Adds pure-Java EnrolledControllerPolicy + LeaseAuditLedger inside existing AwaiAgentAccess app with zero new daemons"],
      ["Zero extra cloud hosts, tokens, or paid services; runs 100% locally on existing device and workstation"],
    ]),
    ...v2Scores("b-blanket-revoke-all-keys", [3, 9, 5, 9, 9, 6], [
      ["7735hs-609cbf 1796450145: Turn off/Stop wipes controller keys and forces manual re-pairing on every cycle"],
      ["AgentLease.java: blanket clearDebuggingKeys() is immediately reversible via physical re-pair"],
      ["Conflicts with AWAI-4581 owner directive and dango scoped delegation separation"],
      ["Minimal attack surface, TCP 5555 stays closed"],
      ["Simplest state machine (single boolean lease)"],
      ["Zero infra cost, but recurring manual re-pair latency lowers verified throughput per week"],
    ]),
    ...v2Scores("c-unauthenticated-tcp-5555", [7, 2, 0, 0, 8, 9], [
      ["Removes manual re-pair friction but violates shipping gate so cannot ship"],
      ["Exposes unauthenticated full-shell LAN access across user/release-keys images"],
      ["Violates AWAI-3682 virt-common-user-no-adb-tcp.patch and Green-Cross ADR-2608130100"],
      ["Network-wide unauthenticated root-equivalent shell risk on customer devices"],
      ["Single product prop change"],
      ["Zero extra infra cost"],
    ]),
  ],
  hold: false,
  observedAt: EVALUATED_AT,
  secretsLogged: false,
  mutatesPort8788: false,
};

const D2_INPUT: DesignDecisionInput = {
  decisionId: "awai-4581.shipping-control-and-overlay-recovery",
  question:
    "How should shipping Awai OS grant Layer B overlay visibility, capture Esc x2 safe stop with audit receipts, fix pairEndpointPresent=false, and migrate role.HOME?",
  scope: HANDAN_SCOPE,
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    {
      id: "a-system-server-default-op-plus-a11y-esc-x2",
      title:
        "Keep AwaiAgentAccess non-platform-signed; promote OP_SYSTEM_ALERT_WINDOW MODE_DEFAULT->MODE_ALLOWED in AdbService.java (respecting user revoke); keep overlay FLAG_NOT_FOCUSABLE and dispatch Esc x2 from ScreenNavigationService (capabilities=137) + AgentAccessActivity with hash-chained LeaseAuditLedger; fix PairingSessionState broadcast race; add grant-agent-access-overlay and migrate-home-role OSDK procedures",
      gate: { features: NO_OWNER_GATE },
    },
    {
      id: "b-focusable-overlay-and-platform-key",
      title:
        "Make LeaseOverlayService focusable for key capture and platform-sign AwaiAgentAccess",
      gate: { features: NO_OWNER_GATE },
    },
    {
      id: "c-manual-adb-post-boot",
      title:
        "Leave SYSTEM_ALERT_WINDOW un-granted and Esc x2 unimplemented on shipping images; set manually via adb per device",
      gate: { features: NO_OWNER_GATE },
    },
  ],
  scores: [
    ...v2Scores("a-system-server-default-op-plus-a11y-esc-x2", [9, 9, 9, 9, 6, 9], [
      ["AWAI-4581 / item:1317 & item:1328: works out-of-the-box on shipping images with check-privapp 0 violations"],
      ["AdbService MODE_DEFAULT guard respects explicit user revocation; Esc x2 passes single Esc untouched; pure-Java tests verify pairing order"],
      ["Preserves 2026-12-08 non-platform-key decision; extends device-procedures.mts with grant-agent-access-overlay and migrate-home-role"],
      ["Narrow MatchSystemOnly + PRIV + SYSTEM_EXT guard; EscStopReceiver is strictly stop-only; zero new privileged permissions"],
      ["One small frameworks/base patch (AdbService.java), 4 pure-Java helpers, and small ScreenNavigationService key filter"],
      ["Zero extra services or cost; avoids platform-key custody churn"],
    ]),
    ...v2Scores("b-focusable-overlay-and-platform-key", [4, 3, 2, 3, 4, 6], [
      ["Focusable overlay blocks keyboard input in foreground apps during active leases"],
      ["Requires platform-key re-signing rotation and hurts app UX reversibility"],
      ["Contradicts AWAI-4341 2026-12-08 owner decision keeping AwaiAgentAccess off the platform key"],
      ["Platform signature dramatically widens blast radius of any bug in AwaiAgentAccess"],
      ["Fewer cross-app intents, but high key-custody complexity"],
      ["No extra infra cost, higher signing/review overhead"],
    ]),
    ...v2Scores("c-manual-adb-post-boot", [2, 8, 4, 8, 8, 6], [
      ["7735hs-609cbf 1796450145: leaves overlay=unavailable-no-overlay-permission and no Esc x2 stop"],
      ["No framework change, easy to revert"],
      ["Fails AWAI-4581 directive to make shipping images agent-ready immediately"],
      ["Limited impact since nothing is granted"],
      ["Zero code changes in frameworks/base"],
      ["No infra cost, repeated manual setup per device"],
    ]),
  ],
  hold: false,
  observedAt: EVALUATED_AT,
  secretsLogged: false,
  mutatesPort8788: false,
};

const D3_INPUT: DesignDecisionInput = {
  decisionId: "awai-4581.mcp-and-agent-plugin-packaging",
  question:
    "How should Awai OS expose device operations as an MCP server and portable Agent Plugin for Itonami, Manimani Bots, and Orca?",
  scope: HANDAN_SCOPE,
  criteriaSetId: CRITERIA_SET_ID,
  options: [
    {
      id: "a-zero-dep-ts-osdk-mcp-plugin",
      title:
        "Zero-dependency Node 24 TypeScript stdio MCP server (protocol 2025-11-25) under android/desktop/pc-ab-device/mcp/ wrapping device-ops.mts and device-procedures.mts in-process with mandatory VALIDATE_ONLY -> VALIDATE_AND_EXECUTE, ADR-0093 recursive redaction, and AWAI-4143 / agent-plugins.org 1.0.0 manifests",
      gate: { features: NO_OWNER_GATE },
    },
    {
      id: "b-raw-adb-mcp-shell-wrapper",
      title: "Build an MCP server that shells out directly to adb / ssh / kvm commands",
      gate: { features: NO_OWNER_GATE },
    },
    {
      id: "c-separate-network-daemon",
      title: "Run a persistent HTTP/WebSocket MCP daemon listening on the LAN",
      gate: { features: NO_OWNER_GATE },
    },
  ],
  scores: [
    ...v2Scores("a-zero-dep-ts-osdk-mcp-plugin", [9, 9, 10, 9, 8, 9], [
      ["All 13 read-only tools/resources and 15 two-phase state-changing tools immediately discoverable by Orca, Claude, Codex, and Itonami"],
      ["Zero external deps, stdio transport, easy revert in single directory; receipt-gated execution prevents accidental replay"],
      ["Matches packages/itonami-mcp-app/ (protocol 2025-11-25, agent-plugins.org 1.0.0) and strictly enforces codex:device-ops-ontology"],
      ["No listening sockets, strict ADR-0093 output redaction strips 6-digit codes/op:// URIs/private keys, owner gates fail closed"],
      ["Reuses existing device-ops.mts and device-procedures.mts in-process with zero new runtime dependencies"],
      ["Zero extra hosting, process, or paid dependency cost"],
    ]),
    ...v2Scores("b-raw-adb-mcp-shell-wrapper", [5, 4, 1, 2, 7, 9], [
      ["Fast to prototype but bypasses receipts and audit ledger"],
      ["No validate/execute receipt separation or rollback binding"],
      ["Directly violates codex:device-ops-ontology (ad-hoc adb/ssh/kvm fail closed)"],
      ["Unbounded shell surface risks leaking 6-digit codes or corrupting OTA state"],
      ["Simple wrapper script"],
      ["Zero extra infra cost"],
    ]),
    ...v2Scores("c-separate-network-daemon", [6, 5, 4, 3, 3, 5], [
      ["Network discoverable but adds auth/TLS lifecycle before shipping"],
      ["Requires stopping/rotating daemon and TLS state across devices"],
      ["Diverges from stdio agent-plugins.org 1.0.0 pattern in packages/itonami-mcp-app"],
      ["Expands network attack surface unnecessarily on LAN"],
      ["Adds TLS cert management, port allocation, and service supervision"],
      ["Higher memory/maintenance footprint than on-demand stdio"],
    ]),
  ],
  hold: false,
  observedAt: EVALUATED_AT,
  secretsLogged: false,
  mutatesPort8788: false,
};

export const AWAI_4581_DESIGN_DECISIONS: readonly RecordedDesignDecision[] = [
  {
    input: D1_INPUT,
    evaluatedAt: EVALUATED_AT,
    expectedWinner: "a-dango-enrolled-plus-ephemeral-lease",
    expectedTotals: computeTotals(D1_INPUT),
    expectedOutcome: "agent-executes",
    expectedInputsDigest: computeInputsDigest(D1_INPUT),
  },
  {
    input: D2_INPUT,
    evaluatedAt: EVALUATED_AT,
    expectedWinner: "a-system-server-default-op-plus-a11y-esc-x2",
    expectedTotals: computeTotals(D2_INPUT),
    expectedOutcome: "agent-executes",
    expectedInputsDigest: computeInputsDigest(D2_INPUT),
  },
  {
    input: D3_INPUT,
    evaluatedAt: EVALUATED_AT,
    expectedWinner: "a-zero-dep-ts-osdk-mcp-plugin",
    expectedTotals: computeTotals(D3_INPUT),
    expectedOutcome: "agent-executes",
    expectedInputsDigest: computeInputsDigest(D3_INPUT),
  },
];

export function designDecisionSummaries() {
  return AWAI_4581_DESIGN_DECISIONS.map((d) => ({
    decisionId: d.input.decisionId,
    scope: d.input.scope,
    criteriaSetId: d.input.criteriaSetId,
    winner: d.expectedWinner,
    totals: d.expectedTotals,
    outcome: d.expectedOutcome,
    inputsDigest: d.expectedInputsDigest,
    evaluatedAt: d.evaluatedAt,
    authority: "assessment-only" as const,
    proposalOnly: true as const,
  }));
}
