// Closed vocabularies shared by the ontology, the runtime rules and the Functions.
export const LIFECYCLE_STATES = ["active", "trashed"] as const;
export const PERMISSION_TARGETS = ["file", "folder", "sharedSpace"] as const;
export const GRANTEE_KINDS = ["person", "link"] as const;
export const PERMISSION_ROLES = ["reader", "commenter", "writer"] as const;
export const SHARED_SPACE_ROLES = ["reader", "commenter", "writer", "manager"] as const;
export const PERMISSION_STATES = ["active", "revoked"] as const;
export const COMMENT_STATES = ["open", "resolved"] as const;
export const SEAL_STATES = ["sealed", "revoked"] as const;
export const PLATFORM_TYPES = ["android", "macos", "ios", "web"] as const;
