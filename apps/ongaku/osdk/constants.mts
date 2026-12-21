export const REPO_FULL_NAME = "network-awai/app-ongaku" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-ongaku-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.ongakumusiclibrary" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppOngaku" as const;
export const ONTOLOGY_DISPLAY_NAME = "Ongaku Music Library" as const;
export const ONTOLOGY_SUMMARY = "A music library ontology modelling artists, albums, tracks, playlists, playback sessions and library grants, enforcing the two-capability split between library-read and audio-output access." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "ongakuMusicLibraryToRepositoryAnchor",
    "fromObject": "Artist",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "ongakuMusicLibraryToCanonicalParent",
    "fromObject": "Artist",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 2 as const;
export const SDK_PACKAGE_NAME = "@itonami/ongaku-music-library-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "Artist": "artistId",
  "Album": "albumId",
  "Track": "trackId",
  "Playlist": "playlistId",
  "PlaybackSession": "sessionId",
  "LibraryGrant": "grantId"
} as const;
export const ACTION_BINDINGS = {
  "register-artist": {
    "objectType": "Artist",
    "primaryKey": "artistId"
  },
  "catalog-album": {
    "objectType": "Album",
    "primaryKey": "albumId"
  },
  "create-playlist": {
    "objectType": "Playlist",
    "primaryKey": "playlistId"
  },
  "start-playback-session": {
    "objectType": "PlaybackSession",
    "primaryKey": "sessionId"
  },
  "grant-library-access": {
    "objectType": "LibraryGrant",
    "primaryKey": "grantId"
  },
  "revoke-library-grant": {
    "objectType": "LibraryGrant",
    "primaryKey": "grantId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
