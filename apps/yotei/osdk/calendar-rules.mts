// Calendar decision rules consolidated into Yotei (codex:awai-app-wamei-rename).
//
// Each function is a faithful TypeScript port of a pure Kotoba core that used
// to live in a separate repository. The original sources are kept verbatim
// under ../kotoba/calendar/ and ../aiueos/ so the ports can be re-audited.
//
//   eventValid / overlaps / boundedCalendarValid / addOrReplaceEvent
//     <- cloud-itonami/app-itonami-calendar src/calendar/{model,validate}.kotoba
//   slugFormOk / idClass / resolveJudgment
//     <- network-awai/app-calendar aiueos/calendar_ids.cljk
//   hasNextPage / pageDefault / rangeJudgment / deleteJudgment
//     <- network-awai/app-calendar aiueos/calendar_page.cljk
//   updateJudgment / patchAdmissible / nextSequence / defaultOf
//     <- network-awai/app-calendar aiueos/calendar_update.cljk
//
// All rules are pure and fail closed.

/** Bounded Kotoba profile: at most 8 events per calendar. */
export const BOUNDED_EVENT_LIMIT = 8;

export interface BoundedEvent {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

/** An event occupies time only when start < end. */
export function eventValid(event: BoundedEvent): boolean {
  return event.start < event.end;
}

/** Half-open [start, end) overlap; an invalid event never overlaps. */
export function overlaps(left: BoundedEvent, right: BoundedEvent): boolean {
  if (!eventValid(left) || !eventValid(right)) return false;
  return left.start < right.end && right.start < left.end;
}

/** A bounded calendar is valid when it holds <= 8 events and all are valid. */
export function boundedCalendarValid(events: readonly BoundedEvent[]): boolean {
  if (events.length > BOUNDED_EVENT_LIMIT) return false;
  return events.every(eventValid);
}

/** Persistent add: an event with an existing id replaces it in place. */
export function addOrReplaceEvent(events: readonly BoundedEvent[], event: BoundedEvent): BoundedEvent[] {
  const index = events.findIndex((e) => e.id === event.id);
  if (index === -1) return [...events, event];
  const next = [...events];
  next[index] = event;
  return next;
}

// --- event IDs (calendar_ids) ---------------------------------------------

export const ID_CLASS = { unresolved: 0, eid: 1, did: 2, slug: 3 } as const;
export const RESOLVE_BITS = { ok: 0, badSlugForm: 1, needsLookup: 2 } as const;

/** Slug form: 6..32 characters, [0-9a-z] only. */
export function slugFormOk(nChars: number, nIllegal: number): boolean {
  return nChars >= 6 && nChars <= 32 && nIllegal === 0;
}

/** Resolution precedence: empty -> unresolved, then eid, DID, bare slug. */
export function idClass(flags: {
  isEmpty: boolean;
  isEid: boolean;
  isDidEvent: boolean;
  isValidSlug: boolean;
}): number {
  if (flags.isEmpty) return ID_CLASS.unresolved;
  if (flags.isEid) return ID_CLASS.eid;
  if (flags.isDidEvent) return ID_CLASS.did;
  if (flags.isValidSlug) return ID_CLASS.slug;
  return ID_CLASS.unresolved;
}

export function resolveJudgment(nChars: number, nIllegal: number, idClassCode: number): number {
  if (idClassCode === ID_CLASS.unresolved) return RESOLVE_BITS.needsLookup;
  return slugFormOk(nChars, nIllegal) ? RESOLVE_BITS.ok : RESOLVE_BITS.badSlugForm;
}

/** Classify a raw id string with the same precedence as calendar_ids. */
export function classifyEventId(raw: string): { idClass: number; judgment: number } {
  const slug = raw.startsWith("cal:event:")
    ? raw.slice("cal:event:".length)
    : raw.startsWith("did:web:") && raw.includes(":event:")
      ? raw.slice(raw.lastIndexOf(":event:") + ":event:".length)
      : raw;
  const nIllegal = [...slug].filter((c) => !/[0-9a-z]/.test(c)).length;
  const cls = idClass({
    isEmpty: raw.length === 0,
    isEid: raw.startsWith("cal:event:"),
    isDidEvent: raw.startsWith("did:web:") && raw.includes(":event:"),
    isValidSlug: slugFormOk(slug.length, nIllegal),
  });
  return { idClass: cls, judgment: resolveJudgment(slug.length, nIllegal, cls) };
}

// --- paging and delete (calendar_page) ------------------------------------

export const PAGE_DEFAULTS = { offset: 0, limit: 50 } as const;
export const MUTATION_JUDGMENT = { proceed: 0, notFound: 1, conflict: 2 } as const;

export function hasNextPage(offset: number, limit: number, total: number): boolean {
  return offset + limit < total;
}

export function pageDefault(which: "offset" | "limit"): number {
  return PAGE_DEFAULTS[which];
}

/** startsAfter is inclusive, startsBefore exclusive; an absent bound passes. */
export function rangeJudgment(startsAt: number, window: { startsAfter?: number; startsBefore?: number }): boolean {
  const afterOk = window.startsAfter === undefined || startsAt >= window.startsAfter;
  const beforeOk = window.startsBefore === undefined || startsAt < window.startsBefore;
  return afterOk && beforeOk;
}

/** ifSequence conflict rule shared by update and delete (conflict = HTTP 412). */
function sequenceJudgment(hasEvent: boolean, storedSeq: number, ifSeq: number | undefined): number {
  if (!hasEvent) return MUTATION_JUDGMENT.notFound;
  if (ifSeq !== undefined && storedSeq !== ifSeq) return MUTATION_JUDGMENT.conflict;
  return MUTATION_JUDGMENT.proceed;
}

export function deleteJudgment(hasEvent: boolean, storedSeq: number, ifSeq?: number): number {
  return sequenceJudgment(hasEvent, storedSeq, ifSeq);
}

// --- update (calendar_update) ---------------------------------------------

export function updateJudgment(hasEvent: boolean, storedSeq: number, ifSeq?: number): number {
  return sequenceJudgment(hasEvent, storedSeq, ifSeq);
}

/** A patch field applies only when it is present and has a value. */
export function patchAdmissible(present: boolean, hasValue: boolean): boolean {
  return present && hasValue;
}

export function nextSequence(storedSeq: number): number {
  return storedSeq + 1;
}

/** Create-time defaults from the calendar mapping. */
export const EVENT_DEFAULTS = {
  allDay: false,
  visibility: "private",
  status: "confirmed",
  sequence: 0,
  calendarId: "primary",
} as const;

export function defaultOf<K extends keyof typeof EVENT_DEFAULTS>(field: K): (typeof EVENT_DEFAULTS)[K] {
  return EVENT_DEFAULTS[field];
}
