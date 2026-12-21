// Validation rules for every Yotei action. Declared parameter types, required flags and allowed
// values are enforced from ontology.json by ontology-runtime.mts; these rules add the checks that
// need the current state (fail-closed, one RuleError code per reason).
import { EVENT_DEFAULTS, overlaps } from "./calendar-rules.mts";
import { assertConsent } from "./consent.mts";
import { DEFAULT_CALENDAR_ID } from "./constants.mts";
import { assertNoContactData, fail, ms, type DomainRule, type Row, type StoreView } from "./ontology-runtime.mts";
import { MAX_TITLE_LENGTH } from "./semantic-view.mts";

export const MAX_EVENT_MINUTES = 14 * 24 * 60;
export const MAX_REMINDER_LEAD_MINUTES = 4 * 7 * 24 * 60;
export const MAX_RECURRENCE_INTERVAL = 999;

const get = (v: StoreView, type: string, id: unknown, code: string): Row => v.get(type, String(id)) ?? fail(code);
const liveEvent = (v: StoreView, id: unknown) => {
  const e = get(v, "CalendarEvent", id, "EVENT_NOT_FOUND");
  if (e.status === "cancelled") fail("EVENT_CANCELLED");
  return e;
};
const span = (e: Row) => ({ id: String(e.eventId), start: ms(e.scheduledAt), end: ms(e.scheduledAt) + Number(e.durationMinutes) * 60_000 });

/** A valid IANA time zone (or UTC). Intl rejects unknown zones with a RangeError. */
export function assertTimeZone(tz: unknown): void {
  if (tz === undefined) return;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: String(tz) });
  } catch {
    fail("TIME_ZONE_UNKNOWN");
  }
}

function assertDuration(minutes: unknown, allDay: boolean): void {
  const n = Number(minutes);
  if (!Number.isInteger(n) || n < 1 || n > MAX_EVENT_MINUTES) fail("DURATION_OUT_OF_RANGE");
  if (allDay && n % 1440 !== 0) fail("ALL_DAY_DURATION_NOT_WHOLE_DAYS");
}

function assertTitle(title: unknown): void {
  if (title === undefined) return;
  const t = String(title).trim();
  if (!t) fail("TITLE_REQUIRED");
  if (t.length > MAX_TITLE_LENGTH) fail("TITLE_TOO_LONG");
  assertNoContactData(title);
}

function assertCalendar(v: StoreView, calendarId: unknown): void {
  if (calendarId === undefined || calendarId === DEFAULT_CALENDAR_ID) return;
  get(v, "Calendar", calendarId, "CALENDAR_NOT_FOUND");
}

const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
function assertRecurrence(r: Row, event: Row): void {
  const interval = Number(r.interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > MAX_RECURRENCE_INTERVAL) fail("INTERVAL_OUT_OF_RANGE");
  if (r.count !== undefined && r.until !== undefined) fail("COUNT_OR_UNTIL");
  if (r.count !== undefined && (!Number.isInteger(r.count) || Number(r.count) < 1)) fail("COUNT_OUT_OF_RANGE");
  if (r.until !== undefined && ms(r.until) < ms(event.scheduledAt)) fail("UNTIL_BEFORE_START");
  if (r.byWeekday !== undefined) {
    if (r.frequency !== "weekly") fail("BY_WEEKDAY_ONLY_WEEKLY");
    const days = String(r.byWeekday).split(",");
    if (new Set(days).size !== days.length || days.some((d) => !WEEKDAYS.includes(d))) fail("BY_WEEKDAY_INVALID");
  }
  if (r.excludedStarts !== undefined && String(r.excludedStarts) !== "") {
    for (const s of String(r.excludedStarts).split(",")) ms(s);
  }
}

function consentOf(p: Row, audience: unknown, now: Date): string {
  return assertConsent(
    { audience, actorKind: p.actorKind, humanConfirmed: p.ownerConfirmed, consentRecordDigest: p.consentRecordDigest, consentExpiresAt: p.consentExpiresAt },
    now,
  );
}

export const RULES: Record<string, DomainRule> = {
  // --- events ---------------------------------------------------------------
  "save-calendar-event": (p, v, { target }) => {
    assertTitle(p.title);
    const isAllDay = (p.isAllDay ?? target?.isAllDay ?? EVENT_DEFAULTS.allDay) as boolean;
    assertDuration(p.durationMinutes, isAllDay);
    assertTimeZone(p.timeZone);
    assertCalendar(v, p.calendarId);
    assertNoContactData(p.location);
    if (target && target.actorKind === "human" && p.actorKind === "agent" && target.status === "cancelled" && p.status === "scheduled")
      fail("AGENT_CANNOT_REVIVE_CANCELLED");
    return {
      calendarId: p.calendarId ?? target?.calendarId ?? DEFAULT_CALENDAR_ID,
      timeZone: p.timeZone ?? target?.timeZone ?? "UTC",
      isAllDay,
    };
  },
  "update-calendar-event": (p, v, { target }) => {
    if (target!.status === "cancelled") fail("EVENT_CANCELLED");
    const keys = ["title", "scheduledAt", "durationMinutes", "timeZone", "calendarId", "isAllDay", "location"];
    if (keys.every((k) => p[k] === undefined)) fail("NOTHING_TO_UPDATE");
    assertTitle(p.title);
    assertDuration(p.durationMinutes ?? target!.durationMinutes, (p.isAllDay ?? target!.isAllDay ?? false) as boolean);
    assertTimeZone(p.timeZone);
    assertCalendar(v, p.calendarId);
    assertNoContactData(p.location);
    if (ms(p.updatedAt) < ms(target!.updatedAt)) fail("STALE_UPDATE");
  },
  "delete-calendar-event": (_p, v, { target }) => {
    const id = target!.eventId;
    const deps: Array<[string, string]> = [
      ["CalendarAttendee", "ATTENDEES"], ["ReminderRule", "REMINDERS"], ["RecurrenceRule", "RECURRENCE"],
      ["ScheduleProposal", "PROPOSALS"], ["CalendarResource", "RESOURCES"],
    ];
    for (const [type, code] of deps) if (v.list(type).some((x) => x.eventId === id)) fail(`EVENT_HAS_${code}`);
    if (v.list("OverlapCheck").some((x) => x.eventId === id || x.otherEventId === id)) fail("EVENT_HAS_OVERLAP_CHECKS");
  },

  // --- calendars --------------------------------------------------------------
  "create-calendar": (p, v) => {
    if (p.calendarId === DEFAULT_CALENDAR_ID) fail("CALENDAR_ID_RESERVED");
    assertTimeZone(p.timeZone);
    assertNoContactData(p.displayName);
    assertNoContactData(p.description);
    if (p.isPrimary === true && v.list("Calendar").some((c) => c.ownerHandle === p.ownerHandle && c.isPrimary === true)) fail("PRIMARY_CALENDAR_EXISTS");
    return { isVisible: true, updatedAt: p.createdAt };
  },
  "update-calendar": (p, _v, { target }) => {
    if (["displayName", "description", "timeZone", "color", "isVisible"].every((k) => p[k] === undefined)) fail("NOTHING_TO_UPDATE");
    if (p.isVisible === false && target!.isPrimary === true) fail("PRIMARY_CALENDAR_ALWAYS_VISIBLE");
    assertTimeZone(p.timeZone);
    assertNoContactData(p.displayName);
    assertNoContactData(p.description);
  },
  "delete-calendar": (_p, v, { target }) => {
    if (target!.isPrimary === true) fail("PRIMARY_CALENDAR_UNDELETABLE");
    if (v.list("CalendarEvent").some((e) => e.calendarId === target!.calendarId)) fail("CALENDAR_HAS_EVENTS");
    if (v.list("CalendarShare").some((s) => s.calendarId === target!.calendarId)) fail("CALENDAR_HAS_SHARES");
  },

  // --- recurrence -------------------------------------------------------------
  "set-recurrence-rule": (p, v) => {
    const e = liveEvent(v, p.eventId);
    if (v.list("RecurrenceRule").some((r) => r.eventId === p.eventId)) fail("EVENT_ALREADY_RECURS");
    assertRecurrence(p, e);
    return { updatedAt: p.createdAt };
  },
  "update-recurrence-rule": (p, v, { target }) => {
    if (["frequency", "interval", "byWeekday", "count", "until", "excludedStarts"].every((k) => p[k] === undefined)) fail("NOTHING_TO_UPDATE");
    const merged: Row = { ...target!, ...Object.fromEntries(Object.entries(p).filter(([, x]) => x !== undefined)) };
    // Switching between COUNT and UNTIL drops the other bound.
    if (p.count !== undefined) delete merged.until;
    if (p.until !== undefined) delete merged.count;
    if (merged.frequency !== "weekly") delete merged.byWeekday;
    assertRecurrence(merged, liveEvent(v, target!.eventId));
    return {
      count: merged.count,
      until: merged.until,
      byWeekday: merged.byWeekday,
    };
  },
  "delete-recurrence-rule": () => {},

  // --- proposals --------------------------------------------------------------
  "propose-schedule-change": (p, v) => {
    liveEvent(v, p.eventId);
    if (!String(p.summary).trim()) fail("SUMMARY_REQUIRED");
    assertNoContactData(p.summary);
  },
  "confirm-schedule-proposal": (p, _v, { target }) => {
    // Upsert of an existing pending proposal; never creates one.
    if (!target) fail("PROPOSAL_NOT_FOUND");
    if (target!.decision !== "pending") fail("PROPOSAL_ALREADY_DECIDED");
    if (target!.eventId !== p.eventId) fail("PROPOSAL_EVENT_MISMATCH");
  },
  "withdraw-schedule-proposal": (_p, _v, { target }) => {
    if (target!.decision !== "pending") fail("PROPOSAL_ALREADY_DECIDED");
  },

  // --- reminders --------------------------------------------------------------
  "set-reminder-rule": (p, v, { target }) => {
    liveEvent(v, p.eventId);
    if (target && target.eventId !== p.eventId) fail("REMINDER_EVENT_MISMATCH");
    const lead = Number(p.leadMinutes);
    if (!Number.isInteger(lead) || lead < 0 || lead > MAX_REMINDER_LEAD_MINUTES) fail("LEAD_OUT_OF_RANGE");
    assertNoContactData(p.label);
  },
  "delete-reminder-rule": () => {},

  // --- attendees (renrakusaki Person) -----------------------------------------
  "add-calendar-attendee": (p, v, { now }) => {
    liveEvent(v, p.eventId);
    assertNoContactData(p.attendeeLabel);
    const others = v.list("CalendarAttendee").filter((a) => a.eventId === p.eventId);
    if (others.some((a) => a.personId === p.personId)) fail("ALREADY_ATTENDING");
    if (p.attendeeRole === "organizer") {
      if (others.some((a) => a.attendeeRole === "organizer")) fail("ORGANIZER_EXISTS");
      if (p.responseStatus !== "accepted") fail("ORGANIZER_ATTENDS");
    } else if (p.responseStatus !== "needs-action") fail("INVITE_STARTS_UNANSWERED");
    // Sending an invitation outside the owned org is external transmission (KOTOBA-164).
    return { consentScope: consentOf(p, p.audience, now) };
  },
  "respond-to-invitation": (_p, v, { target }) => {
    liveEvent(v, target!.eventId);
    if (target!.attendeeRole === "organizer") fail("ORGANIZER_ATTENDS");
  },
  "update-calendar-attendee": (p, v, { target }) => {
    liveEvent(v, target!.eventId);
    if (target!.attendeeRole === "organizer") fail("ORGANIZER_ROLE_FIXED");
    if (p.attendeeRole === target!.attendeeRole) fail("ROLE_UNCHANGED");
  },
  "remove-calendar-attendee": (_p, _v, { target }) => {
    if (target!.attendeeRole === "organizer") fail("ORGANIZER_ROLE_FIXED");
  },

  // --- sharing (renrakusaki Person) -------------------------------------------
  "share-calendar": (p, v, { now }) => {
    get(v, "Calendar", p.calendarId, "CALENDAR_NOT_FOUND");
    if (v.list("CalendarShare").some((s) => s.calendarId === p.calendarId && s.granteePersonId === p.granteePersonId && s.state === "active")) fail("ALREADY_SHARED");
    if (p.accessRole === "owner" && p.audience !== "owned-org") fail("OWNER_ROLE_ONLY_IN_OWNED_ORG");
    return { consentScope: consentOf(p, p.audience, now), updatedAt: p.createdAt };
  },
  "update-calendar-share": (p, _v, { target, now }) => {
    if (target!.state !== "active") fail("SHARE_REVOKED");
    if (p.accessRole === target!.accessRole) fail("ROLE_UNCHANGED");
    if (p.accessRole === "owner" && target!.audience !== "owned-org") fail("OWNER_ROLE_ONLY_IN_OWNED_ORG");
    return { consentScope: consentOf(p, target!.audience, now) };
  },
  "revoke-calendar-share": (_p, _v, { target }) => {
    if (target!.state !== "active") fail("SHARE_REVOKED");
    return { updatedAt: _p.revokedAt };
  },
  "delete-calendar-share": (_p, _v, { target }) => {
    if (target!.state !== "revoked") fail("REVOKE_BEFORE_DELETE");
  },

  // --- resources --------------------------------------------------------------
  "assign-calendar-resource": (p, v) => {
    const e = liveEvent(v, p.eventId);
    if (!Number.isInteger(p.capacity) || Number(p.capacity) < 1) fail("CAPACITY_OUT_OF_RANGE");
    assertNoContactData(p.resourceName);
    for (const r of v.list("CalendarResource")) {
      if (r.resourceName !== p.resourceName) continue;
      const other = v.get("CalendarEvent", String(r.eventId));
      if (other && other.status !== "cancelled" && overlaps(span(e), span(other))) fail("RESOURCE_BUSY");
    }
  },
  "update-calendar-resource": (p) => {
    if (p.capacity === undefined && p.isAvailable === undefined) fail("NOTHING_TO_UPDATE");
    if (p.capacity !== undefined && (!Number.isInteger(p.capacity) || Number(p.capacity) < 1)) fail("CAPACITY_OUT_OF_RANGE");
  },
  "release-calendar-resource": () => {},

  // --- overlap checks ---------------------------------------------------------
  "check-event-overlap": (p, v) => {
    if (p.eventId === p.otherEventId) fail("SAME_EVENT");
    const a = get(v, "CalendarEvent", p.eventId, "EVENT_NOT_FOUND");
    const b = get(v, "CalendarEvent", p.otherEventId, "EVENT_NOT_FOUND");
    if (p.overlaps !== overlaps(span(a), span(b))) fail("OVERLAP_CLAIM_WRONG");
  },
  "delete-overlap-check": () => {},
};
