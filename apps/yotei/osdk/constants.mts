export const REPO_FULL_NAME = "network-awai/app-yotei" as const;
export const ONTOLOGY_RID = "ri.ontology.main.ontology.network-awai-app-yotei-v1" as const;
export const ONTOLOGY_NAMESPACE = "network.awai.yoteicalendarontology" as const;
export const ONTOLOGY_API_NAME = "networkAwaiAppYotei" as const;
export const ONTOLOGY_DISPLAY_NAME = "Yotei Calendar Ontology" as const;
export const ONTOLOGY_SUMMARY = "A domain ontology for the Yotei scheduling application, modelling calendars, events, attendees, resources, recurrence rules, reminder rules, schedule proposals, and overlap checks within a Palantir Fo" as const;
export const INTERFACE_API_NAME = "gov.DomainGovernedArtifact" as const;
export const CROSS_ONTOLOGY_MODE = true as const;
export const ONTOLOGY_VERIFICATION_STATE = "hypothesis" as const;
export const CANONICAL_PARENT_OBJECT = "oac.SekaiShushuDomain" as const;
export const CANONICAL_PARENT_INTERFACE = "gov.DomainGovernedArtifact" as const;
export const IMPORTED_ONTOLOGY_REFS = ["west-manifest.governance-core (gov.DomainGovernedArtifact, gov.RepositoryAnchor)","itonami.oac.keisan.shushu (oac.SekaiShushuDomain)"] as const;
export const CROSS_ONTOLOGY_LINKS = [
  {
    "apiName": "yoteiCalendarOntologyToRepositoryAnchor",
    "fromObject": "Calendar",
    "targetObject": "gov.RepositoryAnchor",
    "targetOntology": "west-manifest.governance-core",
    "foreignKey": "repositoryAnchorId"
  },
  {
    "apiName": "yoteiCalendarOntologyToCanonicalParent",
    "fromObject": "Calendar",
    "targetObject": "oac.SekaiShushuDomain",
    "targetOntology": "itonami.oac.keisan.shushu",
    "foreignKey": "canonicalTargetId"
  }
] as const;
export const MD_DOCS_INDEXED = 3 as const;
export const SDK_PACKAGE_NAME = "@itonami/yotei-calendar-ontology-osdk/1" as const;
export const GREEN_CROSS_ADR = "ADR-2608130100" as const;
export const CREDENTIAL_CARDS_ADR = "ADR-0093" as const;
export const RESERVED_YATAVERSE_PORT = 8788 as const;

export const EXECUTION_MODES = ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const GOVERNANCE_STATUSES = ["admitted", "passed", "recorded", "blocked"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const OBJECT_TYPE_PRIMARY_KEYS = {
  "Calendar": "calendarId",
  "CalendarEvent": "eventId",
  "CalendarAttendee": "attendeeId",
  "Person": "personId",
  "CalendarResource": "resourceId",
  "ScheduleProposal": "proposalId"
} as const;
export const ACTION_BINDINGS = {
  "create-calendar": {
    "objectType": "Calendar",
    "primaryKey": "calendarId"
  },
  "save-calendar-event": {
    "objectType": "CalendarEvent",
    "primaryKey": "eventId"
  },
  "propose-schedule-change": {
    "objectType": "ScheduleProposal",
    "primaryKey": "proposalId"
  },
  "confirm-schedule-proposal": {
    "objectType": "ScheduleProposal",
    "primaryKey": "proposalId"
  },
  "assign-calendar-resource": {
    "objectType": "CalendarResource",
    "primaryKey": "resourceId"
  },
  "respond-to-invitation": {
    "objectType": "CalendarAttendee",
    "primaryKey": "attendeeId"
  }
} as const;
export type ActionApiName = keyof typeof ACTION_BINDINGS;

/** Create actions used as save-or-update by the UI. */
export const UPSERT_ACTIONS = ["save-calendar-event", "confirm-schedule-proposal", "set-reminder-rule"] as const;

/** The default calendar used when a caller omits calendarId. */
export const DEFAULT_CALENDAR_ID = "primary" as const;

/** Cross-app Person references are linked, never copied. */
export const CROSS_APP_REFERENCES = [
  { objectType: "Person", primaryKey: "personId", repo: "network-awai/app-renrakusaki", via: "CalendarAttendee.personId", linkType: "yotei-attendee-person" },
  { objectType: "Person", primaryKey: "personId", repo: "network-awai/app-renrakusaki", via: "CalendarShare.granteePersonId", linkType: "yotei-share-person" },
] as const;

export const REPO_META_NAMESPACE = "network.awai.yotei.repo-meta" as const;
export const REPO_META_OBJECT_TYPES = [] as const;
