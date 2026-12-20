export const REPO_FULL_NAME = "network-awai/app-memo" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-memo-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.appmemonotes" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppMemo" as const;
export const ONTOLOGY_DISPLAY_NAME = "Memo Notes Ontology" as const;
export const ONTOLOGY_SUMMARY = "A personal notes domain ontology covering notes, checklists, labels, sharing, reminders, and pinning, modeled after the app-memo repository's OSDK object types." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "appMemoNotesToRepositoryAnchor",
    "fromObject": "Note",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "appMemoNotesToCanonicalParent",
    "fromObject": "Note",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 3 as const;
export const SDK_PACKAGE_NAME = "@itonami/app-memo-notes-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "Note": "noteId",
  "Checklist": "checklistId",
  "ChecklistItem": "checklistItemId",
  "Label": "labelId",
  "NoteShare": "shareId",
  "Reminder": "reminderId"
} as const;
export const ACTION_BINDINGS = {
  "create-note": {
    "objectType": "Note",
    "primaryKey": "noteId"
  },
  "update-note": {
    "objectType": "Note",
    "primaryKey": "noteId"
  },
  "archive-note": {
    "objectType": "Note",
    "primaryKey": "noteId"
  },
  "share-note": {
    "objectType": "NoteShare",
    "primaryKey": "shareId"
  },
  "set-reminder": {
    "objectType": "Reminder",
    "primaryKey": "reminderId"
  },
  "pin-note": {
    "objectType": "Note",
    "primaryKey": "noteId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
