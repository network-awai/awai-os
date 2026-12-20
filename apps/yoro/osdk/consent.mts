// KOTOBA-164 consent scope. Consent UI and approval are owned by kotoba-client-runtime.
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
export function computeConsentScope(i: ConsentDimensions): ConsentScopeTier | null {
  const r = REVERSIBILITY.indexOf(i.reversibility);
  const s = IMPACT.indexOf(i.impactScope);
  const t = TRANSMISSION.indexOf(i.externalTransmission);
  const p = PERSONAL.indexOf(i.personalData);
  if (r < 0 || s < 0 || t < 0 || p < 0) return null;
  if ((r === 2 && s >= 2) || (p === 2 && t === 2)) return "owner-only";
  if (r === 2 || p === 2 || s >= 2 || (p === 1 && t === 2)) return "explicit-per-operation";
  if (r === 1 || t >= 1 || s === 1 || p === 1) return "notice-record";
  return "none";
}
export const AUDIENCE_DIMENSIONS = {
  self: { reversibility: "reversible", impactScope: "self-sandbox", externalTransmission: "none", personalData: "none" },
  "owned-org": { reversibility: "reversible", impactScope: "owned-org", externalTransmission: "owned-destinations", personalData: "pseudonymous" },
  "external-link": { reversibility: "reversible", impactScope: "third-party", externalTransmission: "owned-destinations", personalData: "pseudonymous" },
  "external-send": { reversibility: "irreversible", impactScope: "third-party", externalTransmission: "external", personalData: "pseudonymous" },
} as const satisfies Record<string, ConsentDimensions>;
export type Audience = keyof typeof AUDIENCE_DIMENSIONS;
export const AUDIENCES = Object.keys(AUDIENCE_DIMENSIONS) as Audience[];
