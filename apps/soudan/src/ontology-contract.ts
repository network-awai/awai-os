export const APP_SCOPE = "network.itonami.soudan";
export const ONTOLOGY_RID = "ri.ontology.yataverse.ontology.soudan";
export const VIRTUAL_ORIGIN = "https://soudan-osdk.invalid";

export const OBJECT_TYPES = [
  "ConsultationDraft", "TimelineEvent", "EvidenceItem", "RecipientLawyer",
  "ConsultationMemo", "AuditRecord", "PublicGuidanceResource",
] as const;

export const DRAFT_LINKS = {
  "draft-timeline": ["timelineEvents", "TimelineEvent"],
  "draft-evidence": ["evidenceItems", "EvidenceItem"],
  "draft-recipient": ["recipientLawyers", "RecipientLawyer"],
  "draft-memo": ["consultationMemos", "ConsultationMemo"],
  "draft-audit": ["auditRecords", "AuditRecord"],
} as const;

// Semantic View and Action Types are independently named. This map is the adapter boundary.
export const ACTIONS = {
  "update-draft": "soudan.draft.update",
  "add-timeline-event": "soudan.timeline.add",
  "remove-timeline-event": "soudan.timeline.remove",
  "add-evidence-item": "soudan.evidence.add",
  "attach-evidence-hash": "soudan.evidence.attach-hash",
  "set-recipient": "soudan.recipient.set",
  "assemble-memo": "soudan.memo.assemble",
  "send-consultation-memo": "soudan.memo.send",
  "clear-draft": "soudan.draft.delete",
  "assist-text-organization": "soudan.inference.organize",
} as const;

export type OntologyBinding = Readonly<{ scope: string; rid: string; digest: string }>;

export function resolveOntology(
  entries: readonly OntologyBinding[],
  requested: OntologyBinding,
  expectedDigest: string,
): OntologyBinding {
  const matches = entries.filter(entry => entry.rid === ONTOLOGY_RID);
  if (matches.length !== 1 || matches[0].scope !== APP_SCOPE || matches[0].digest !== expectedDigest ||
      requested.scope !== APP_SCOPE || requested.rid !== ONTOLOGY_RID || requested.digest !== expectedDigest ||
      !/^[a-f0-9]{64}$/.test(expectedDigest)) {
    throw Error("soudan-ontology-binding-denied");
  }
  return Object.freeze({ ...matches[0] });
}
