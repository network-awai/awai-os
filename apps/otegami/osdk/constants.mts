export const REPO_FULL_NAME = "network-awai/app-otegami" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-otegami-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.otegamimailontology" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppOtegami" as const;
export const ONTOLOGY_DISPLAY_NAME = "Otegamai Mail Ontology" as const;
export const ONTOLOGY_SUMMARY = "Domain ontology for the network-awai/app-otegami mail system, modelling route rules, message threads, drafts, verification runs, and mail bindings with fail-closed admission semantics." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "otegamiMailOntologyToRepositoryAnchor",
    "fromObject": "MailRouteRule",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "otegamiMailOntologyToCanonicalParent",
    "fromObject": "MailRouteRule",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 5 as const;
export const SDK_PACKAGE_NAME = "@itonami/otegami-mail-ontology-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "MailRouteRule": "ruleId",
  "MailThread": "threadId",
  "MailDraft": "draftId",
  "OtehonVerificationRun": "runId",
  "MailBinding": "bindingId",
  "MailLabel": "labelId"
} as const;
export const ACTION_BINDINGS = {
  "create-mail-route-rule": {
    "objectType": "MailRouteRule",
    "primaryKey": "ruleId"
  },
  "archive-mail-thread": {
    "objectType": "MailThread",
    "primaryKey": "threadId"
  },
  "record-otehon-verification-run": {
    "objectType": "OtehonVerificationRun",
    "primaryKey": "runId"
  },
  "create-mail-draft": {
    "objectType": "MailDraft",
    "primaryKey": "draftId"
  },
  "bind-route-rule-to-component": {
    "objectType": "MailBinding",
    "primaryKey": "bindingId"
  },
  "create-mail-label": {
    "objectType": "MailLabel",
    "primaryKey": "labelId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
