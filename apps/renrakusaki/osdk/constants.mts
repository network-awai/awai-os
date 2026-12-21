export const REPO_FULL_NAME = "network-awai/app-renrakusaki" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-renrakusaki-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.renrakusakicontacts" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppRenrakusaki" as const;
export const ONTOLOGY_DISPLAY_NAME = "Renrakusaki Contact Ontology" as const;
export const ONTOLOGY_SUMMARY = "A domain ontology for managing contact identities, organizations, groups, and transmission consents within the Renrakusaki network-awai application." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "renrakusakiContactsToRepositoryAnchor",
    "fromObject": "ContactIdentity",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "renrakusakiContactsToCanonicalParent",
    "fromObject": "ContactIdentity",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 2 as const;
export const SDK_PACKAGE_NAME = "@itonami/renrakusaki-contacts-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "ContactIdentity": "entityId",
  "Organization": "entityId",
  "ContactGroup": "entityId",
  "TransmissionConsent": "entityId",
  "FollowRelationship": "entityId",
  "ContactShare": "entityId"
} as const;
export const ACTION_BINDINGS = {
  "create-contact-identity": {
    "objectType": "ContactIdentity",
    "primaryKey": "entityId"
  },
  "update-contact-identity": {
    "objectType": "ContactIdentity",
    "primaryKey": "entityId"
  },
  "grant-transmission-consent": {
    "objectType": "TransmissionConsent",
    "primaryKey": "entityId"
  },
  "revoke-transmission-consent": {
    "objectType": "TransmissionConsent",
    "primaryKey": "entityId"
  },
  "share-contact-identity": {
    "objectType": "ContactShare",
    "primaryKey": "entityId"
  },
  "revoke-contact-share": {
    "objectType": "ContactShare",
    "primaryKey": "entityId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
