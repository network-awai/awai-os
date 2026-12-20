export const REPO_FULL_NAME = "network-awai/app-yoro" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-yoro-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.yorochatontology" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppYoro" as const;
export const ONTOLOGY_DISPLAY_NAME = "Yoro Chat Ontology" as const;
export const ONTOLOGY_SUMMARY = "A chat-domain ontology for the Yoro application covering spaces, members, messages, threads, mentions, and reactions with agent-chat support." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "yoroChatOntologyToRepositoryAnchor",
    "fromObject": "Space",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "yoroChatOntologyToCanonicalParent",
    "fromObject": "Space",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 10 as const;
export const SDK_PACKAGE_NAME = "@itonami/yoro-chat-ontology-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "Space": "spaceId",
  "Member": "memberId",
  "Message": "messageId",
  "Thread": "threadId",
  "Mention": "mentionId",
  "Reaction": "reactionId"
} as const;
export const ACTION_BINDINGS = {
  "create-space": {
    "objectType": "Space",
    "primaryKey": "spaceId"
  },
  "post-message": {
    "objectType": "Message",
    "primaryKey": "messageId"
  },
  "edit-message": {
    "objectType": "Message",
    "primaryKey": "messageId"
  },
  "archive-space": {
    "objectType": "Space",
    "primaryKey": "spaceId"
  },
  "add-reaction": {
    "objectType": "Reaction",
    "primaryKey": "reactionId"
  },
  "start-thread": {
    "objectType": "Thread",
    "primaryKey": "threadId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
