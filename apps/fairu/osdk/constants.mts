import { ENTRY_CATEGORIES, GRANT_ACCESS_LEVELS, PROVIDER_KINDS, VOLUME_KINDS } from "./enums.mts";
import type { ActionRule } from "./rules.mts";

export const REPO_FULL_NAME = "network-awai/app-fairu" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-fairu-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.appfilesconfinement" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppFairu" as const;
export const ONTOLOGY_DISPLAY_NAME = "Awai Files Ontology" as const;
export const ONTOLOGY_SUMMARY = "User ontology for the Awai Files app (Files by Google counterpart): source providers, volumes, folders, file entries, folder access grants and trash, with move, copy and delete actions and list-folder, large-file and duplicate Functions." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "appFilesConfinementToRepositoryAnchor",
    "fromObject": "Entry",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "appFilesConfinementToCanonicalParent",
    "fromObject": "Entry",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  },
  {
    "apiName": "entryStoredInHozonFile",
    "fromObject": "Entry",
    "targetObject": "hozon.File",
    "targetOntology": "network-awai/app-hozon (ri.ontology.main.ontology.network-awai-app-hozon-v1)",
    "foreignKey": "hozonFileId"
  }
] as const;
export const MD_DOCS_INDEXED = 2 as const;
export const SDK_PACKAGE_NAME = "@itonami/app-fairu-confinement-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

/** Kotoba OaC companion settings for generate-oac.mts. */
export const KOTOBA_COMPANION = {
  ontologyId: "network.awai.appfilesconfinement.ontology",
  prefix: "app-fairu",
  iriBase: "https://itonami.cloud/ns/app-fairu-confinement#",
  verificationState: "hypothesis",
  imports: ["lang/ontology-as-code.kotoba", "west-manifest/docs/process-cycle/ontology/oac/governance-core.kotoba", "itonami/ontology/oac-keisan-shushu.kotoba"],
  externalOntologies: {
    "gov.RepositoryAnchor": "west-manifest.governance-core",
    "oac.SekaiShushuDomain": "itonami.oac.keisan.shushu",
    "hozon.File": "network-awai/app-hozon",
  },
} as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

/** User-data object types (osdk/ontology.mts). */
export const OBJECT_TYPE_PRIMARY_KEYS = {
  "SourceProvider": "providerId",
  "Volume": "volumeId",
  "Folder": "folderId",
  "Entry": "entryId",
  "Grant": "grantId"
} as const;

/** Repository-management object types (osdk/repo-meta.mts, namespace "repometa"). */
export const REPO_META_NAMESPACE = "repometa" as const;
export const REPO_META_OBJECT_TYPES = ["CatalogItem", "ConfinementPolicy", "ConformanceTestSuite"] as const;

/** Other apps' object types this ontology links to by reference. */
export const CROSS_APP_REFERENCES = [
  { "apiName": "hozon.File", "ownerRepo": "network-awai/app-hozon", "ownerApiName": "File", "primaryKey": "fileId" }
] as const;

const ACTIVE = { lifecycleState: ["active"] } as const;
const MOUNTED = { mountState: ["mounted"] } as const;

export const ACTION_BINDINGS = {
  "register-source-provider": {
    objectType: "SourceProvider", primaryKey: "providerId", kind: "create",
    required: ["providerName", "providerKind", "registeredAt"],
    enums: { providerKind: PROVIDER_KINDS },
    defaults: { providerActive: true },
  },
  "deactivate-source-provider": {
    objectType: "SourceProvider", primaryKey: "providerId", kind: "modify",
    required: ["providerActive"],
    enums: { providerActive: [false] },
    requireState: { providerActive: [true] },
  },
  "mount-volume": {
    objectType: "Volume", primaryKey: "volumeId", kind: "create",
    required: ["volumeName", "volumeKind", "providerId", "totalBytes", "freeBytes"],
    enums: { volumeKind: VOLUME_KINDS },
    nonNegative: ["totalBytes", "freeBytes"],
    references: { providerId: { objectType: "SourceProvider", state: { providerActive: [true] } } },
    defaults: { mountState: "mounted" },
  },
  "eject-volume": {
    objectType: "Volume", primaryKey: "volumeId", kind: "modify",
    required: ["mountState"],
    enums: { mountState: ["ejected"] },
    requireState: MOUNTED,
  },
  "create-folder": {
    objectType: "Folder", primaryKey: "folderId", kind: "create",
    required: ["folderName", "volumeId"], optional: ["parentFolderId"],
    references: { volumeId: { objectType: "Volume", state: MOUNTED }, parentFolderId: { objectType: "Folder", state: ACTIVE } },
    defaults: { lifecycleState: "active" },
  },
  "rename-folder": {
    objectType: "Folder", primaryKey: "folderId", kind: "modify",
    required: ["folderName"], requireState: ACTIVE,
  },
  "trash-folder": {
    objectType: "Folder", primaryKey: "folderId", kind: "modify",
    required: ["lifecycleState"], optional: ["trashedAt"],
    enums: { lifecycleState: ["trashed"] }, requireState: ACTIVE, stampNow: ["trashedAt"],
  },
  "restore-folder": {
    objectType: "Folder", primaryKey: "folderId", kind: "modify",
    required: ["lifecycleState"],
    enums: { lifecycleState: ["active"] }, requireState: { lifecycleState: ["trashed"] },
    references: { parentFolderId: { objectType: "Folder", state: ACTIVE } },
    clear: ["trashedAt"],
  },
  "delete-folder": {
    objectType: "Folder", primaryKey: "folderId", kind: "delete",
    requireState: { lifecycleState: ["trashed"] },
  },
  "index-entry": {
    objectType: "Entry", primaryKey: "entryId", kind: "create",
    required: ["entryName", "volumeId", "folderId", "mimeType", "category", "sizeBytes", "contentSha256", "modifiedAt", "isHidden"],
    optional: ["hozonFileId"],
    enums: { category: ENTRY_CATEGORIES },
    nonNegative: ["sizeBytes"],
    references: { volumeId: { objectType: "Volume", state: MOUNTED }, folderId: { objectType: "Folder", state: ACTIVE } },
    defaults: { lifecycleState: "active" },
  },
  "rename-entry": {
    objectType: "Entry", primaryKey: "entryId", kind: "modify",
    required: ["entryName"], requireState: ACTIVE,
  },
  "move-entry": {
    objectType: "Entry", primaryKey: "entryId", kind: "modify",
    required: ["folderId", "volumeId"], requireState: ACTIVE,
    references: { volumeId: { objectType: "Volume", state: MOUNTED }, folderId: { objectType: "Folder", state: ACTIVE } },
  },
  "copy-entry": {
    objectType: "Entry", primaryKey: "entryId", kind: "create",
    required: ["copiedFromEntryId", "folderId", "volumeId"],
    references: {
      copiedFromEntryId: { objectType: "Entry", state: ACTIVE },
      volumeId: { objectType: "Volume", state: MOUNTED },
      folderId: { objectType: "Folder", state: ACTIVE },
    },
    copyFrom: { param: "copiedFromEntryId", fields: ["entryName", "mimeType", "category", "sizeBytes", "contentSha256", "modifiedAt", "isHidden", "hozonFileId"] },
    defaults: { lifecycleState: "active" },
  },
  "trash-entry": {
    objectType: "Entry", primaryKey: "entryId", kind: "modify",
    required: ["lifecycleState"], optional: ["trashedAt"],
    enums: { lifecycleState: ["trashed"] }, requireState: ACTIVE, stampNow: ["trashedAt"],
  },
  "restore-entry": {
    objectType: "Entry", primaryKey: "entryId", kind: "modify",
    required: ["lifecycleState"],
    enums: { lifecycleState: ["active"] }, requireState: { lifecycleState: ["trashed"] },
    references: { folderId: { objectType: "Folder", state: ACTIVE } },
    clear: ["trashedAt"],
  },
  "delete-entry": {
    objectType: "Entry", primaryKey: "entryId", kind: "delete",
    requireState: { lifecycleState: ["trashed"] },
  },
  "link-entry-to-hozon-file": {
    objectType: "Entry", primaryKey: "entryId", kind: "modify",
    required: ["hozonFileId"], requireState: ACTIVE,
  },
  "grant-folder-access": {
    objectType: "Grant", primaryKey: "grantId", kind: "create",
    required: ["folderId", "granteeAppId", "accessLevel", "issuedAt", "expiresAt"],
    enums: { accessLevel: GRANT_ACCESS_LEVELS },
    references: { folderId: { objectType: "Folder", state: ACTIVE } },
    defaults: { grantState: "active" },
  },
  "revoke-grant": {
    objectType: "Grant", primaryKey: "grantId", kind: "modify",
    required: ["grantState"], optional: ["revokedAt"],
    enums: { grantState: ["revoked"] }, requireState: { grantState: ["active"] }, stampNow: ["revokedAt"],
  },
} as const satisfies Readonly<Record<string, ActionRule>>;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
