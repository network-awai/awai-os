export const REPO_FULL_NAME = "network-awai/app-burauza" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-burauza-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.burauzabrowsingontology" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppBurauza" as const;
export const ONTOLOGY_DISPLAY_NAME = "Burauza Browsing Ontology" as const;
export const ONTOLOGY_SUMMARY = "Ontology for tracking user browsing sessions, bookmarks, tabs, and download artifacts within the Burauza browser application." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "burauzaBrowsingOntologyToRepositoryAnchor",
    "fromObject": "BrowsingSession",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "burauzaBrowsingOntologyToCanonicalParent",
    "fromObject": "BrowsingSession",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 15 as const;
export const SDK_PACKAGE_NAME = "@itonami/burauza-browsing-ontology-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "BrowsingSession": "sessionId",
  "BrowserTab": "tabId",
  "Bookmark": "bookmarkId",
  "BookmarkFolder": "folderId",
  "DownloadArtifact": "downloadId",
  "BrowsingHistoryEntry": "historyEntryId"
} as const;
export const ACTION_BINDINGS = {
  "create-browsing-session": {
    "objectType": "BrowsingSession",
    "primaryKey": "sessionId"
  },
  "close-browsing-session": {
    "objectType": "BrowsingSession",
    "primaryKey": "sessionId"
  },
  "add-bookmark": {
    "objectType": "Bookmark",
    "primaryKey": "bookmarkId"
  },
  "cancel-download": {
    "objectType": "DownloadArtifact",
    "primaryKey": "downloadId"
  },
  "create-bookmark-folder": {
    "objectType": "BookmarkFolder",
    "primaryKey": "folderId"
  },
  "clear-browsing-history": {
    "objectType": "BrowsingHistoryEntry",
    "primaryKey": "historyEntryId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
