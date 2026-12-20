export const REPO_FULL_NAME = "cloud-itonami/app-itonami-bunsho" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.cloud-itonami-app-itonami-bunsho-v1" as const;
export const ONTOLOGY_NAMESPACE = "cloud.itonami.itonamibunsho" as const;
export const ONTOLOGY_API_NAME = "cloudItonamiAppItonamiBunsho" as const;
export const ONTOLOGY_DISPLAY_NAME = "Itonami Bunsho Document Ontology" as const;
export const ONTOLOGY_SUMMARY = "Ontology for the Itonami Bunsho document dapp covering document lifecycle, local storage, gateway routing, and Kotoba S-form validation." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "itonamiBunshoToRepositoryAnchor",
    "fromObject": "BunshoDocument",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "itonamiBunshoToCanonicalParent",
    "fromObject": "BunshoDocument",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 14 as const;
export const SDK_PACKAGE_NAME = "@itonami/itonami-bunsho-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "BunshoDocument": "entityId",
  "DocumentGateway": "entityId",
  "TransactionalStorage": "entityId",
  "KotobaSform": "entityId",
  "CrossHostSession": "entityId",
  "ValidationEvidence": "entityId"
} as const;
export const ACTION_BINDINGS = {
  "create-bunsho-document": {
    "objectType": "BunshoDocument",
    "primaryKey": "entityId"
  },
  "promote-document-to-draft": {
    "objectType": "BunshoDocument",
    "primaryKey": "entityId"
  },
  "initiate-cross-host-transfer": {
    "objectType": "CrossHostSession",
    "primaryKey": "entityId"
  },
  "run-form-validation": {
    "objectType": "KotobaSform",
    "primaryKey": "entityId"
  },
  "archive-storage-backup": {
    "objectType": "TransactionalStorage",
    "primaryKey": "entityId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
