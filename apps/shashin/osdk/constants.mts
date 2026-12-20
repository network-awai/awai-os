import { DATE_SOURCES, EDIT_KINDS, MEDIA_KINDS, SHARE_GRANTEE_KINDS } from "./enums.mts";
import type { ActionRule } from "./rules.mts";

export const REPO_FULL_NAME = "network-awai/app-shashin" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-shashin-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.appphotos" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppShashin" as const;
export const ONTOLOGY_DISPLAY_NAME = "Awai Photos Ontology" as const;
export const ONTOLOGY_SUMMARY = "User ontology for Awai Photos (Google Photos counterpart): photos stored as hozon Files, photo metadata, albums, people (face groups linked to renrakusaki contacts), consent-gated shares, edits, favorites and trash, with date-range, album, person and favorites Functions." as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "appPhotosToRepositoryAnchor",
    "fromObject": "Photo",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "appPhotosToCanonicalParent",
    "fromObject": "Photo",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  },
  {
    "apiName": "photoStoredInHozonFile",
    "fromObject": "Photo",
    "targetObject": "hozon.File",
    "targetOntology": "network-awai/app-hozon (ri.ontology.main.ontology.network-awai-app-hozon-v1)",
    "foreignKey": "hozonFileId"
  },
  {
    "apiName": "faceGroupIsPerson",
    "fromObject": "FaceGroup",
    "targetObject": "renrakusaki.Person",
    "targetOntology": "network-awai/app-renrakusaki (ri.ontology.main.ontology.network-awai-app-renrakusaki-v1)",
    "foreignKey": "renrakusakiPersonId"
  },
  {
    "apiName": "shareWithPerson",
    "fromObject": "Share",
    "targetObject": "renrakusaki.Person",
    "targetOntology": "network-awai/app-renrakusaki (ri.ontology.main.ontology.network-awai-app-renrakusaki-v1)",
    "foreignKey": "granteePersonId"
  }
] as const;
export const MD_DOCS_INDEXED = 2 as const;
export const SDK_PACKAGE_NAME = "@itonami/app-shashin-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

/** Kotoba OaC companion settings for generate-oac.mts. */
export const KOTOBA_COMPANION = {
  ontologyId: "network.awai.appphotos.ontology",
  prefix: "app-shashin",
  iriBase: "https://itonami.cloud/ns/app-shashin#",
  verificationState: "hypothesis",
  imports: ["lang/ontology-as-code.kotoba", "west-manifest/docs/process-cycle/ontology/oac/governance-core.kotoba", "itonami/ontology/oac-keisan-shushu.kotoba"],
  externalOntologies: {
    "gov.RepositoryAnchor": "west-manifest.governance-core",
    "oac.SekaiShushuDomain": "itonami.oac.keisan.shushu",
    "hozon.File": "network-awai/app-hozon",
    "renrakusaki.Person": "network-awai/app-renrakusaki",
  },
} as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

/** User-data object types (osdk/ontology.mts). */
export const OBJECT_TYPE_PRIMARY_KEYS = {
  "Photo": "photoId",
  "PhotoMetadata": "metadataId",
  "Album": "albumId",
  "AlbumItem": "albumItemId",
  "FaceGroup": "faceGroupId",
  "FaceTag": "faceTagId",
  "Share": "shareId",
  "Edit": "editId"
} as const;

/** Repository-management object types (osdk/repo-meta.mts, namespace "repometa"). */
export const REPO_META_NAMESPACE = "repometa" as const;
export const REPO_META_OBJECT_TYPES = ["PermissionGrant"] as const;

/** Other apps' object types this ontology links to by reference. */
export const CROSS_APP_REFERENCES = [
  { "apiName": "hozon.File", "ownerRepo": "network-awai/app-hozon", "ownerApiName": "File", "primaryKey": "fileId" },
  { "apiName": "renrakusaki.Person", "ownerRepo": "network-awai/app-renrakusaki", "ownerApiName": "Person", "primaryKey": "personId" }
] as const;

const ACTIVE = { lifecycleState: ["active"] } as const;
const ACTIVE_PHOTO = { photoId: { objectType: "Photo", state: ACTIVE } } as const;
/** Sharing photos sends personal data outside the device: always owner scope. */
const SHARE_CONSENT = {
  audienceParam: "granteeKind",
  impact: { person: "named-recipients", link: "public" },
  reversible: true,
  personalData: true,
} as const;

export const ACTION_BINDINGS = {
  "import-photo": {
    objectType: "Photo", primaryKey: "photoId", kind: "create",
    required: ["fileName", "mimeType", "mediaKind", "widthPx", "heightPx", "sizeBytes", "contentSha256", "capturedAt", "hozonFileId"],
    enums: { mediaKind: MEDIA_KINDS },
    nonNegative: ["widthPx", "heightPx", "sizeBytes"],
    defaults: { lifecycleState: "active", isFavorite: false },
  },
  "favorite-photo": {
    objectType: "Photo", primaryKey: "photoId", kind: "modify",
    required: ["isFavorite"], optional: ["favoritedAt"],
    enums: { isFavorite: [true] }, requireState: { lifecycleState: ["active"], isFavorite: [false] }, stampNow: ["favoritedAt"],
  },
  "unfavorite-photo": {
    objectType: "Photo", primaryKey: "photoId", kind: "modify",
    required: ["isFavorite"],
    enums: { isFavorite: [false] }, requireState: { isFavorite: [true] }, clear: ["favoritedAt"],
  },
  "trash-photo": {
    objectType: "Photo", primaryKey: "photoId", kind: "modify",
    required: ["lifecycleState"], optional: ["trashedAt"],
    enums: { lifecycleState: ["trashed"] }, requireState: ACTIVE, stampNow: ["trashedAt"],
  },
  "restore-photo": {
    objectType: "Photo", primaryKey: "photoId", kind: "modify",
    required: ["lifecycleState"],
    enums: { lifecycleState: ["active"] }, requireState: { lifecycleState: ["trashed"] }, clear: ["trashedAt"],
  },
  "delete-photo": {
    objectType: "Photo", primaryKey: "photoId", kind: "delete",
    requireState: { lifecycleState: ["trashed"] },
  },
  "extract-photo-metadata": {
    objectType: "PhotoMetadata", primaryKey: "metadataId", kind: "create",
    required: ["photoId", "capturedAt", "dateSource", "hasLocation", "exifOrientation"], optional: ["cameraMake", "cameraModel"],
    enums: { dateSource: DATE_SOURCES, exifOrientation: [1, 2, 3, 4, 5, 6, 7, 8] },
    references: ACTIVE_PHOTO,
  },
  "flag-fallback-date": {
    objectType: "PhotoMetadata", primaryKey: "metadataId", kind: "modify",
    required: ["dateSource", "capturedAt"],
    enums: { dateSource: ["fallback"] }, requireState: { dateSource: ["exif", "file-modified"] },
  },
  "correct-capture-date": {
    objectType: "PhotoMetadata", primaryKey: "metadataId", kind: "modify",
    required: ["dateSource", "capturedAt"],
    enums: { dateSource: ["user"] },
  },
  "create-album": {
    objectType: "Album", primaryKey: "albumId", kind: "create",
    required: ["title"],
  },
  "rename-album": {
    objectType: "Album", primaryKey: "albumId", kind: "modify",
    required: ["title"],
  },
  "set-album-cover": {
    objectType: "Album", primaryKey: "albumId", kind: "modify",
    required: ["coverPhotoId"],
    references: { coverPhotoId: { objectType: "Photo", state: ACTIVE } },
  },
  "delete-album": {
    objectType: "Album", primaryKey: "albumId", kind: "delete",
  },
  "add-photo-to-album": {
    objectType: "AlbumItem", primaryKey: "albumItemId", kind: "create",
    required: ["albumId", "photoId", "position", "addedAt"],
    nonNegative: ["position"],
    references: { albumId: { objectType: "Album" }, ...ACTIVE_PHOTO },
  },
  "remove-photo-from-album": {
    objectType: "AlbumItem", primaryKey: "albumItemId", kind: "delete",
  },
  "create-face-group": {
    objectType: "FaceGroup", primaryKey: "faceGroupId", kind: "create",
    required: ["label"],
    defaults: { isHidden: false },
  },
  "link-face-group-to-person": {
    objectType: "FaceGroup", primaryKey: "faceGroupId", kind: "modify",
    required: ["renrakusakiPersonId"],
  },
  "hide-face-group": {
    objectType: "FaceGroup", primaryKey: "faceGroupId", kind: "modify",
    required: ["isHidden"],
  },
  "tag-face": {
    objectType: "FaceTag", primaryKey: "faceTagId", kind: "create",
    required: ["faceGroupId", "photoId", "confirmed"],
    references: { faceGroupId: { objectType: "FaceGroup" }, ...ACTIVE_PHOTO },
  },
  "untag-face": {
    objectType: "FaceTag", primaryKey: "faceTagId", kind: "delete",
  },
  "share-photo": {
    objectType: "Share", primaryKey: "shareId", kind: "create",
    required: ["photoId", "granteeKind", "sharedAt"], optional: ["granteePersonId"],
    enums: { granteeKind: SHARE_GRANTEE_KINDS },
    references: ACTIVE_PHOTO,
    defaults: { shareState: "active" },
    consent: SHARE_CONSENT,
  },
  "share-album": {
    objectType: "Share", primaryKey: "shareId", kind: "create",
    required: ["albumId", "granteeKind", "sharedAt"], optional: ["granteePersonId"],
    enums: { granteeKind: SHARE_GRANTEE_KINDS },
    references: { albumId: { objectType: "Album" } },
    defaults: { shareState: "active" },
    consent: SHARE_CONSENT,
  },
  "revoke-share": {
    objectType: "Share", primaryKey: "shareId", kind: "modify",
    required: ["shareState"], optional: ["revokedAt"],
    enums: { shareState: ["revoked"] }, requireState: { shareState: ["active"] }, stampNow: ["revokedAt"],
  },
  "apply-edit": {
    objectType: "Edit", primaryKey: "editId", kind: "create",
    required: ["photoId", "editKind", "rotationDegrees", "appliedAt"], optional: ["filterName"],
    enums: { editKind: EDIT_KINDS },
    references: ACTIVE_PHOTO,
    defaults: { editState: "applied" },
  },
  "revert-edit": {
    objectType: "Edit", primaryKey: "editId", kind: "modify",
    required: ["editState"], optional: ["revertedAt"],
    enums: { editState: ["reverted"] }, requireState: { editState: ["applied"] }, stampNow: ["revertedAt"],
  },
} as const satisfies Readonly<Record<string, ActionRule>>;
export type ActionApiName = keyof typeof ACTION_BINDINGS;
