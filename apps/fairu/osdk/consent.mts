// Consent-scope rule for external transmission (KOTOBA-164).
// The scope is computed from reversibility, impact scope, external
// transmission and personal data. It is deterministic and fails closed: an
// action that sends data outside the device needs a consent receipt whose
// scope matches the computed one, and an agent can never stand in for the
// data owner on an owner-scoped transmission.

export const IMPACT_SCOPES = ["self", "device", "named-recipients", "public"] as const;
export type ImpactScope = (typeof IMPACT_SCOPES)[number];

export const CONSENT_SCOPES = ["none", "confirm", "owner"] as const;
export type ConsentScope = (typeof CONSENT_SCOPES)[number];

export const ACTORS = ["user", "agent"] as const;
export type Actor = (typeof ACTORS)[number];

export interface ConsentInput {
  readonly reversible: boolean;
  readonly impactScope: ImpactScope;
  readonly externalTransmission: boolean;
  readonly personalData: boolean;
}

export interface ConsentDecision {
  readonly scope: ConsentScope;
  readonly requiresOwner: boolean;
  readonly reasons: readonly string[];
}

export function evaluateConsentScope(input: ConsentInput): ConsentDecision {
  const reasons: string[] = [];
  if (!input.externalTransmission && (input.impactScope === "self" || input.impactScope === "device")) {
    return { scope: "none", requiresOwner: false, reasons: ["stays on the device"] };
  }
  if (input.impactScope === "public") reasons.push("anyone with the link can read it");
  if (!input.reversible) reasons.push("cannot be taken back");
  if (input.personalData) reasons.push("carries personal data");
  if (reasons.length > 0) return { scope: "owner", requiresOwner: true, reasons };
  return { scope: "confirm", requiresOwner: false, reasons: ["reversible transmission to named recipients"] };
}

const CONSENT_RECEIPT_ID = /^consent-[a-z0-9][a-z0-9-]{2,63}$/;

/**
 * Checks the consent fields an external-transmission action must carry.
 * Returns a rejection reason, or undefined when the transmission may proceed.
 */
export function checkConsent(decision: ConsentDecision, params: Record<string, unknown>): string | undefined {
  if (decision.scope === "none") return undefined;
  const receipt = params.consentReceiptId;
  if (typeof receipt !== "string" || !CONSENT_RECEIPT_ID.test(receipt)) {
    return `Consent required (KOTOBA-164, scope=${decision.scope}): missing or malformed consentReceiptId`;
  }
  if (params.consentScope !== decision.scope) {
    return `Consent scope mismatch (KOTOBA-164): receipt says ${String(params.consentScope)}, rule requires ${decision.scope}`;
  }
  const actor = params.actor ?? "user";
  if (!ACTORS.includes(actor as Actor)) return `Unknown actor: ${String(actor)}`;
  if (decision.requiresOwner && actor !== "user") {
    return "Owner-scoped transmission (KOTOBA-164): an agent cannot substitute the data owner's consent";
  }
  return undefined;
}
