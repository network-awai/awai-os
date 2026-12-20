export const REPO_FULL_NAME = "network-awai/app-chosei" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-chosei-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.choseischeduling" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppChosei" as const;
export const ONTOLOGY_DISPLAY_NAME = "Chosei Scheduling Ontology" as const;
export const ONTOLOGY_SUMMARY = "A scheduling ontology that models multi-person time coordination through requests, candidate slots, availability answers, and confirmed decisions." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "choseiSchedulingToRepositoryAnchor",
    "fromObject": "ChoseiRequest",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "choseiSchedulingToCanonicalParent",
    "fromObject": "ChoseiRequest",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 2 as const;
export const SDK_PACKAGE_NAME = "@itonami/chosei-scheduling-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "ChoseiRequest": "requestId",
  "CandidateSlot": "slotId",
  "Availability": "availabilityId",
  "ChoseiParticipant": "participantId",
  "ChoseiDecision": "decisionId",
  "ChoseiInvitation": "invitationId"
} as const;
export const ACTION_BINDINGS = {
  "create-chosei-request": {
    "objectType": "ChoseiRequest",
    "primaryKey": "requestId"
  },
  "add-candidate-slot": {
    "objectType": "CandidateSlot",
    "primaryKey": "slotId"
  },
  "answer-availability": {
    "objectType": "Availability",
    "primaryKey": "availabilityId"
  },
  "decide-chosei-slot": {
    "objectType": "ChoseiDecision",
    "primaryKey": "decisionId"
  },
  "send-chosei-invitation": {
    "objectType": "ChoseiInvitation",
    "primaryKey": "invitationId"
  },
  "cancel-chosei-request": {
    "objectType": "ChoseiRequest",
    "primaryKey": "requestId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
