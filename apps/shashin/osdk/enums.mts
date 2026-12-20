// Closed vocabularies shared by the ontology, the runtime rules and the Functions.
export const MEDIA_KINDS = ["photo", "video"] as const;
export const LIFECYCLE_STATES = ["active", "trashed"] as const;
export const DATE_SOURCES = ["exif", "file-modified", "fallback", "user"] as const;
export const EDIT_KINDS = ["orient", "crop", "filter", "adjust"] as const;
export const EDIT_STATES = ["applied", "reverted"] as const;
export const ORIENT_DEGREES = [90, 180, 270] as const;
export const SHARE_GRANTEE_KINDS = ["person", "link"] as const;
export const SHARE_STATES = ["active", "revoked"] as const;
