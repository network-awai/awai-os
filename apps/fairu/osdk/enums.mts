// Closed vocabularies shared by the ontology, the runtime rules and the Functions.
export const PROVIDER_KINDS = ["local-fs", "document-provider", "hozon"] as const;
export const VOLUME_KINDS = ["internal", "sd-card", "usb", "hozon"] as const;
export const MOUNT_STATES = ["mounted", "ejected"] as const;
export const LIFECYCLE_STATES = ["active", "trashed"] as const;
export const ENTRY_CATEGORIES = ["image", "video", "audio", "document", "apk", "archive", "other"] as const;
export const GRANT_ACCESS_LEVELS = ["read", "read-write"] as const;
export const GRANT_STATES = ["active", "revoked"] as const;
