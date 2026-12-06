import {
  defineCreateObjectAction,
  defineDeleteObjectAction,
  defineLink,
  defineModifyObjectAction,
  defineObject,
} from "@osdk/maker";

const text = { type: "string" } as const;
const integer = { type: "integer" } as const;

function object(apiName: string, displayName: string, pluralDisplayName: string, properties: Record<string, typeof text | typeof integer>) {
  return defineObject({
    apiName,
    displayName,
    pluralDisplayName,
    primaryKeyPropertyApiName: "id",
    titlePropertyApiName: "id",
    properties: { id: text, ...properties },
  });
}

export const consultationDraft = object("ConsultationDraft", "Consultation Draft", "Consultation Drafts", {
  title: text, jurisdiction: text, category: text, summary: text, questions: text,
});
export const timelineEvent = object("TimelineEvent", "Timeline Event", "Timeline Events", {
  draftId: text, when: text, description: text,
});
export const evidenceItem = object("EvidenceItem", "Evidence Item", "Evidence Items", {
  draftId: text, sourceUrl: text, observedAt: text, label: text, fileName: text, byteSize: integer, sha256: text,
});
export const recipientLawyer = object("RecipientLawyer", "Recipient Lawyer", "Recipient Lawyers", {
  draftId: text, name: text, office: text, contact: text,
});
export const consultationMemo = object("ConsultationMemo", "Consultation Memo", "Consultation Memos", {
  draftId: text, text,
});
export const auditRecord = object("AuditRecord", "Audit Record", "Audit Records", {
  draftId: text, actorKind: text, operation: text, occurredAt: text, outcome: text, targetKind: text, gateName: text,
});
export const publicGuidanceResource = object("PublicGuidanceResource", "Public Guidance Resource", "Public Guidance Resources", {
  title: text, url: text,
});

function draftLink(apiName: string, name: string, target: ReturnType<typeof defineObject>) {
  return defineLink({
    apiName,
    one: { object: consultationDraft, metadata: { apiName: name } },
    toMany: { object: target, metadata: { apiName: "draft" } },
    manyForeignKeyProperty: "draftId",
  });
}

export const draftTimeline = draftLink("draft-timeline", "timelineEvents", timelineEvent);
export const draftEvidence = draftLink("draft-evidence", "evidenceItems", evidenceItem);
export const draftRecipient = draftLink("draft-recipient", "recipientLawyers", recipientLawyer);
export const draftMemo = draftLink("draft-memo", "consultationMemos", consultationMemo);
export const draftAudit = draftLink("draft-audit", "auditRecords", auditRecord);

function modify(objectType: ReturnType<typeof defineObject>, apiName: string, displayName: string, excludedProperties: string[] = []) {
  return defineModifyObjectAction({ objectType, apiName, displayName, excludedProperties });
}

function create(objectType: ReturnType<typeof defineObject>, apiName: string, displayName: string) {
  return defineCreateObjectAction({ objectType, apiName, displayName, primaryKeyOption: "userInput" });
}

export const updateDraft = modify(consultationDraft, "update-draft", "Update Draft");
export const addTimelineEvent = create(timelineEvent, "add-timeline-event", "Add Timeline Event");
const draftProperties = ["title", "jurisdiction", "category", "summary", "questions"];
export const removeTimelineEvent = defineDeleteObjectAction({
  objectType: timelineEvent, apiName: "remove-timeline-event", displayName: "Remove Timeline Event",
});
export const addEvidenceItem = create(evidenceItem, "add-evidence-item", "Add Evidence Item");
export const attachEvidenceHash = modify(evidenceItem, "attach-evidence-hash", "Attach Evidence Hash", ["draftId", "sourceUrl", "observedAt", "label"]);
export const setRecipient = create(recipientLawyer, "set-recipient", "Set Recipient");
export const assembleMemo = modify(consultationDraft, "assemble-memo", "Assemble Memo", draftProperties);
export const sendConsultationMemo = modify(consultationMemo, "send-consultation-memo", "Send Consultation Memo", ["draftId", "text"]);
export const clearDraft = defineDeleteObjectAction({ objectType: consultationDraft, apiName: "clear-draft", displayName: "Clear Draft" });
export const assistTextOrganization = modify(consultationDraft, "assist-text-organization", "Assist Text Organization", draftProperties);
