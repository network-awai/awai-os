// Consent gate for external transmission (sending, inviting, sharing outside the user's sandbox).
//
// computeConsentScope is the KOTOBA-164 consent-scope rule (com-junkawasaki/west-manifest
// docs/process-cycle/ontology/owner-gates-policy.mts, rule 4), the same function app-chosei uses:
// the tier is the maximum of reversibility, impact scope, external transmission and personal data.
// assertConsent applies it to one operation and fails closed.
import { fail } from "./ontology-runtime.mts";

export type ConsentScopeTier = "none" | "notice-record" | "explicit-per-operation" | "owner-only";
export interface ConsentDimensions {
  reversibility: "reversible" | "reversible-with-cost" | "irreversible";
  impactScope: "self-sandbox" | "owned-org" | "third-party" | "public";
  externalTransmission: "none" | "owned-destinations" | "external";
  personalData: "none" | "pseudonymous" | "identifiable";
}

const REVERSIBILITY = ["reversible", "reversible-with-cost", "irreversible"] as const;
const IMPACT = ["self-sandbox", "owned-org", "third-party", "public"] as const;
const TRANSMISSION = ["none", "owned-destinations", "external"] as const;
const PERSONAL = ["none", "pseudonymous", "identifiable"] as const;

/** Deterministic consent tier: max of the four risk dimensions (KOTOBA-164). */
export function computeConsentScope(i: ConsentDimensions): ConsentScopeTier | null {
  const r = REVERSIBILITY.indexOf(i.reversibility as never);
  const s = IMPACT.indexOf(i.impactScope as never);
  const t = TRANSMISSION.indexOf(i.externalTransmission as never);
  const p = PERSONAL.indexOf(i.personalData as never);
  if (r < 0 || s < 0 || t < 0 || p < 0) return null;
  if ((r === 2 && s >= 2) || (p === 2 && t === 2)) return "owner-only";
  if (r === 2 || p === 2 || s >= 2 || (p === 1 && t === 2)) return "explicit-per-operation";
  if (r === 1 || t >= 1 || s === 1 || p === 1) return "notice-record";
  return "none";
}

/**
 * Fixed dimensions per audience. Sharing inside the user's own sandbox needs no consent; a
 * revocable share to people in the owned organization is a notice record; anything reaching
 * third parties is at least explicit-per-operation, and an irreversible send to them is owner-only.
 */
export const AUDIENCE_DIMENSIONS = {
  "self": { reversibility: "reversible", impactScope: "self-sandbox", externalTransmission: "none", personalData: "none" },
  "owned-org": { reversibility: "reversible", impactScope: "owned-org", externalTransmission: "owned-destinations", personalData: "pseudonymous" },
  "external-link": { reversibility: "reversible", impactScope: "third-party", externalTransmission: "owned-destinations", personalData: "pseudonymous" },
  "external-send": { reversibility: "irreversible", impactScope: "third-party", externalTransmission: "external", personalData: "pseudonymous" },
} as const satisfies Record<string, ConsentDimensions>;
export type Audience = keyof typeof AUDIENCE_DIMENSIONS;
export const AUDIENCES = Object.keys(AUDIENCE_DIMENSIONS) as Audience[];

const SHA256 = /^[0-9a-f]{64}$/;

export interface ConsentInput {
  audience: unknown;
  actorKind: unknown;
  /** The person confirmed this exact operation in the app (needed for owner-only). */
  humanConfirmed?: unknown;
  consentRecordDigest?: unknown;
  consentExpiresAt?: unknown;
}

/** Fail-closed KOTOBA-164 check for one operation; returns the tier it was admitted at. */
export function assertConsent(input: ConsentInput, now: Date): ConsentScopeTier {
  const dims = (AUDIENCE_DIMENSIONS as Record<string, ConsentDimensions>)[String(input.audience)];
  const tier = dims ? computeConsentScope(dims) : null;
  if (tier === null) fail("CONSENT_UNKNOWN_AUDIENCE");
  if (tier === "none") return tier!;
  if (input.actorKind !== "human") fail("CONSENT_HUMAN_ONLY");
  if (tier === "notice-record") return tier;
  if (typeof input.consentRecordDigest !== "string" || !SHA256.test(input.consentRecordDigest)) fail("CONSENT_RECORD_MISSING");
  const expires = typeof input.consentExpiresAt === "string" ? Date.parse(input.consentExpiresAt) : Number.NaN;
  if (!Number.isFinite(expires) || expires <= now.getTime()) fail("CONSENT_EXPIRED");
  if (tier === "owner-only" && input.humanConfirmed !== true) fail("CONSENT_OWNER_CONFIRMATION_REQUIRED");
  return tier!;
}
