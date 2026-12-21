// Query types (Functions) for Yotei: the questions the Google Calendar-style UI asks of the store.
// Recurring events are expanded in the event's own time zone, so a weekly 09:00 meeting stays at
// 09:00 local time across daylight-saving changes.
import { DEFAULT_CALENDAR_ID } from "./constants.mts";
import { defineQuery, fail, ms, type QueryType, type Row, type StoreView } from "./ontology-runtime.mts";

export const MAX_OCCURRENCES = 2000;
export const MAX_RANGE_DAYS = 400;

const listOf = <T,>(of: T) => ({ type: "list", of }) as const;
const EVENT = { type: "object", objectType: "CalendarEvent" } as const;
const OCCURRENCE_STRUCT = { type: "struct", fields: { event: EVENT, start: { type: "timestamp" }, end: { type: "timestamp" } } } as const;
const OCCURRENCE = listOf(OCCURRENCE_STRUCT);
const iso = (t: number) => new Date(t).toISOString();

export interface Occurrence {
  readonly event: Row;
  readonly start: string;
  readonly end: string;
}

// --- time zone arithmetic ---------------------------------------------------
interface Wall {
  y: number;
  mo: number; // 1-12
  d: number;
  h: number;
  mi: number;
  s: number;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function wallOf(t: number, tz: string): Wall {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    fmtCache.set(tz, f);
  }
  const parts = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { y: +parts.year, mo: +parts.month, d: +parts.day, h: +parts.hour, mi: +parts.minute, s: +parts.second };
}
const wallUtc = (w: Wall) => Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
/** The instant whose wall-clock time in `tz` is `w` (a skipped local time moves forward by the gap). */
export function zonedInstant(w: Wall, tz: string): number {
  const guess = wallUtc(w);
  const off1 = wallUtc(wallOf(guess, tz)) - guess;
  const t = guess - off1;
  const off2 = wallUtc(wallOf(t, tz)) - t;
  return off1 === off2 ? t : guess - off2;
}
const daysInMonth = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();
const weekdayOf = (w: Wall) => (new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay() + 6) % 7; // MO=0
const addDays = (w: Wall, n: number): Wall => {
  const t = new Date(Date.UTC(w.y, w.mo - 1, w.d + n));
  return { ...w, y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

/** RFC 5545 subset: occurrence starts of a rule (FREQ/INTERVAL/BYDAY/COUNT/UNTIL, EXDATE). */
export function expandStarts(event: Row, rule: Row | undefined, rangeEnd: number): number[] {
  const first = ms(event.scheduledAt);
  if (!rule) return [first];
  const tz = String(event.timeZone ?? "UTC");
  const w0 = wallOf(first, tz);
  const interval = Number(rule.interval ?? 1);
  const until = rule.until === undefined ? Number.POSITIVE_INFINITY : ms(rule.until);
  const count = rule.count === undefined ? Number.POSITIVE_INFINITY : Number(rule.count);
  const excluded = new Set(String(rule.excludedStarts ?? "").split(",").filter(Boolean).map((s) => ms(s)));
  const out: number[] = [];
  let produced = 0;
  const emit = (w: Wall): boolean => {
    const t = zonedInstant(w, tz);
    if (t < first) return true;
    if (t > until || t >= rangeEnd || produced >= count) return false;
    produced += 1;
    if (!excluded.has(t)) out.push(t);
    if (out.length > MAX_OCCURRENCES) fail("TOO_MANY_OCCURRENCES");
    return true;
  };
  for (let i = 0; i < 100_000; i++) {
    if (rule.frequency === "daily") {
      if (!emit(addDays(w0, i * interval))) break;
    } else if (rule.frequency === "weekly") {
      const days = rule.byWeekday ? String(rule.byWeekday).split(",").map((d) => WEEKDAYS.indexOf(d)).sort() : [weekdayOf(w0)];
      const weekStart = addDays(w0, -weekdayOf(w0) + i * 7 * interval);
      let more = true;
      for (const d of days) if (!(more = emit(addDays(weekStart, d)))) break;
      if (!more) break;
    } else if (rule.frequency === "monthly") {
      const m = w0.mo - 1 + i * interval;
      const y = w0.y + Math.floor(m / 12);
      const mo = (m % 12) + 1;
      if (w0.d > daysInMonth(y, mo)) continue; // e.g. the 31st skips short months
      if (!emit({ ...w0, y, mo })) break;
    } else if (rule.frequency === "yearly") {
      const y = w0.y + i * interval;
      if (w0.d > daysInMonth(y, w0.mo)) continue; // Feb 29 only in leap years
      if (!emit({ ...w0, y })) break;
    } else fail("FREQUENCY_UNSUPPORTED");
  }
  return out;
}

function assertRange(from: string, to: string): [number, number] {
  const a = ms(from);
  const b = ms(to);
  if (b <= a) fail("RANGE_EMPTY");
  if (b - a > MAX_RANGE_DAYS * 86_400_000) fail("RANGE_TOO_LONG");
  return [a, b];
}

/** Occurrences of live events in [from, to), optionally of some calendars only. */
export function occurrences(v: StoreView, from: number, to: number, keep: (e: Row) => boolean): Occurrence[] {
  const rules = new Map(v.list("RecurrenceRule").map((r) => [r.eventId, r]));
  const out: Occurrence[] = [];
  for (const e of v.list("CalendarEvent")) {
    if (e.status === "cancelled" || !keep(e)) continue;
    const dur = Number(e.durationMinutes) * 60_000;
    for (const s of expandStarts(e, rules.get(e.eventId), to)) {
      if (s + dur > from && s < to) out.push({ event: e, start: iso(s), end: iso(s + dur) });
    }
  }
  return out.sort((a, b) => ms(a.start) - ms(b.start) || String(a.event.eventId).localeCompare(String(b.event.eventId)));
}

const ownedCalendars = (v: StoreView, ownerHandle: string) => {
  const own = v.list("Calendar").filter((c) => c.ownerHandle === ownerHandle);
  const ids = new Set(own.map((c) => c.calendarId));
  if (own.some((c) => c.isPrimary === true)) ids.add(DEFAULT_CALENDAR_ID);
  return ids;
};

export const eventsInRange = defineQuery({
  apiName: "eventsInRange",
  displayName: "Events in range",
  description: "Occurrences of scheduled events overlapping [from, to), recurring events expanded; one calendar, or every visible calendar.",
  parameters: {
    from: { dataType: { type: "timestamp" }, required: true },
    to: { dataType: { type: "timestamp" }, required: true },
    calendarId: { dataType: { type: "string" }, required: false },
  },
  output: OCCURRENCE,
  run(v, p: { from: string; to: string; calendarId?: string }) {
    const [a, b] = assertRange(p.from, p.to);
    const hidden = new Set(v.list("Calendar").filter((c) => c.isVisible === false).map((c) => c.calendarId));
    return occurrences(v, a, b, (e) => (p.calendarId === undefined ? !hidden.has(e.calendarId) : e.calendarId === p.calendarId));
  },
});

function busyIntervals(v: StoreView, ownerHandle: string, a: number, b: number) {
  const ids = ownedCalendars(v, ownerHandle);
  // All-day events do not block time (Google Calendar's default "free" transparency).
  return occurrences(v, a, b, (e) => ids.has(e.calendarId) && e.isAllDay !== true);
}

export const freeBusy = defineQuery({
  apiName: "freeBusy",
  displayName: "Free / busy",
  description: "Merged busy intervals of an owner's calendars in [from, to), clipped to the range; all-day events count as free.",
  parameters: {
    ownerHandle: { dataType: { type: "string" }, required: true },
    from: { dataType: { type: "timestamp" }, required: true },
    to: { dataType: { type: "timestamp" }, required: true },
  },
  output: listOf({ type: "struct", fields: { start: { type: "timestamp" }, end: { type: "timestamp" } } }),
  run(v, p: { ownerHandle: string; from: string; to: string }) {
    const [a, b] = assertRange(p.from, p.to);
    const merged: Array<[number, number]> = [];
    for (const o of busyIntervals(v, p.ownerHandle, a, b)) {
      const s = Math.max(ms(o.start), a);
      const e = Math.min(ms(o.end), b);
      const last = merged[merged.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    return merged.map(([s, e]) => ({ start: iso(s), end: iso(e) }));
  },
});

export const conflicts = defineQuery({
  apiName: "conflicts",
  displayName: "Conflicts",
  description: "Pairs of an owner's timed occurrences that overlap in [from, to), across all of their calendars.",
  parameters: {
    ownerHandle: { dataType: { type: "string" }, required: true },
    from: { dataType: { type: "timestamp" }, required: true },
    to: { dataType: { type: "timestamp" }, required: true },
  },
  output: listOf({ type: "struct", fields: { first: OCCURRENCE_STRUCT, second: OCCURRENCE_STRUCT } } as const),
  run(v, p: { ownerHandle: string; from: string; to: string }) {
    const [a, b] = assertRange(p.from, p.to);
    const occ = busyIntervals(v, p.ownerHandle, a, b);
    const out: Array<{ first: Occurrence; second: Occurrence }> = [];
    for (let i = 0; i < occ.length; i++) {
      for (let j = i + 1; j < occ.length && ms(occ[j].start) < ms(occ[i].end); j++) {
        if (occ[i].event.eventId !== occ[j].event.eventId) out.push({ first: occ[i], second: occ[j] });
      }
    }
    return out;
  },
});

export const pendingInvitations = defineQuery({
  apiName: "pendingInvitations",
  displayName: "Pending invitations",
  description: "Invitations a Person (renrakusaki) has not answered, for live events, soonest first.",
  parameters: { personId: { dataType: { type: "string" }, required: true } },
  output: listOf({ type: "struct", fields: { attendee: { type: "object", objectType: "CalendarAttendee" }, event: EVENT } }),
  run(v, p: { personId: string }) {
    return v
      .list("CalendarAttendee")
      .filter((x) => x.personId === p.personId && x.responseStatus === "needs-action")
      .map((attendee) => ({ attendee, event: v.get("CalendarEvent", String(attendee.eventId)) }))
      .filter((x): x is { attendee: Row; event: Row } => !!x.event && x.event.status !== "cancelled")
      .sort((x, y) => ms(x.event.scheduledAt) - ms(y.event.scheduledAt) || String(x.attendee.attendeeId).localeCompare(String(y.attendee.attendeeId)));
  },
});

export const calendarList = defineQuery({
  apiName: "calendarList",
  displayName: "Calendar list",
  description: "The calendars an owner has (primary first) and those shared with a Person, with the access role of each.",
  parameters: {
    ownerHandle: { dataType: { type: "string" }, required: false },
    personId: { dataType: { type: "string" }, required: false },
  },
  output: listOf({ type: "struct", fields: { calendar: { type: "object", objectType: "Calendar" }, accessRole: { type: "string" } } }),
  run(v, p: { ownerHandle?: string; personId?: string }) {
    if (p.ownerHandle === undefined && p.personId === undefined) fail("OWNER_OR_PERSON_REQUIRED");
    const own = v
      .list("Calendar")
      .filter((c) => c.ownerHandle === p.ownerHandle)
      .sort((a, b) => Number(b.isPrimary === true) - Number(a.isPrimary === true) || String(a.displayName).localeCompare(String(b.displayName)))
      .map((calendar) => ({ calendar, accessRole: "owner" }));
    const shared = v
      .list("CalendarShare")
      .filter((s) => s.granteePersonId === p.personId && s.state === "active")
      .map((s) => ({ calendar: v.get("Calendar", String(s.calendarId))!, accessRole: String(s.accessRole) }))
      .filter((x) => !!x.calendar)
      .sort((a, b) => String(a.calendar.displayName).localeCompare(String(b.calendar.displayName)));
    return [...own, ...shared];
  },
});

export const QUERY_TYPES: Record<string, QueryType<any, any>> = {
  eventsInRange,
  freeBusy,
  conflicts,
  pendingInvitations,
  calendarList,
};
