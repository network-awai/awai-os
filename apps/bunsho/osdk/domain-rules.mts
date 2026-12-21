// Domain rules for the five create actions in the generated Bunsho SDK.
// The existing .kotoba editor keeps its own snapshot contract; these rules only
// govern the OSDK-owned frame/list/save records and fail closed on egress.
import { fail, type DomainRule, type Row } from "./ontology-runtime.mts";

function requiredText(value: unknown, code: string): string {
  if (typeof value !== "string") return fail(code);
  const text = value.trim();
  if (!text) fail(code);
  return text;
}

function base(p: Row, extra: Row = {}): Row {
  return {
    egressPermitted: false,
    executionMode: "VALIDATE_AND_EXECUTE",
    governanceStatus: "recorded",
    updatedAt: p.updatedAt ?? p.createdAt,
    ...extra,
  };
}

export const RULES: Record<string, DomainRule> = {
  "create-bunsho-document": (p) => {
    requiredText(p.documentTitle, "DOCUMENT_TITLE_REQUIRED");
    requiredText(p.contentCid, "CONTENT_CID_REQUIRED");
    if (!Number.isInteger(p.headingCount) || Number(p.headingCount) < 0) fail("HEADING_COUNT_INVALID");
    return base(p, { isDraft: p.isDraft ?? true });
  },
  "promote-document-to-draft": (p) => {
    requiredText(p.documentTitle, "DOCUMENT_TITLE_REQUIRED");
    requiredText(p.contentCid, "CONTENT_CID_REQUIRED");
    if (!Number.isInteger(p.headingCount) || Number(p.headingCount) < 0) fail("HEADING_COUNT_INVALID");
    return base(p, { isDraft: true });
  },
  "initiate-cross-host-transfer": (p) => {
    requiredText(p.originHost, "ORIGIN_HOST_REQUIRED");
    requiredText(p.targetHost, "TARGET_HOST_REQUIRED");
    if (typeof p.transferProgress !== "number" || p.transferProgress < 0 || p.transferProgress > 1) fail("TRANSFER_PROGRESS_INVALID");
    return base(p, { isPrivate: p.isPrivate ?? true });
  },
  "run-form-validation": (p) => {
    requiredText(p.formName, "FORM_NAME_REQUIRED");
    if (!Number.isInteger(p.fieldCount) || Number(p.fieldCount) < 0) fail("FIELD_COUNT_INVALID");
    return base(p, { isImmutable: p.isImmutable ?? true });
  },
  "archive-storage-backup": (p) => {
    requiredText(p.storageBackend, "STORAGE_BACKEND_REQUIRED");
    if (!Number.isInteger(p.backupCount) || Number(p.backupCount) < 0) fail("BACKUP_COUNT_INVALID");
    return base(p, { isRestartSafe: p.isRestartSafe ?? true });
  },
};
