// Domain rules for the six action contracts present in the current generated SDK.
// These rules enforce the current governance-shaped Note/Reminder/NoteShare records.
import { fail, ms, type DomainRule, type Row, type StoreView } from "./ontology-runtime.mts";

const noteOf = (v: StoreView, id: unknown): Row => v.get("Note", String(id)) ?? fail("NOTE_NOT_FOUND");
function assertBody(body: unknown): void {
  if (typeof body !== "string" || !body.trim()) fail("NOTE_EMPTY");
}

export const RULES: Record<string, DomainRule> = {
  "create-note": (p) => {
    assertBody(p.body);
    return { state: p.state ?? "active", updatedAt: p.updatedAt ?? p.createdAt };
  },
  "update-note": (p, v) => {
    const target = noteOf(v, p.noteId);
    if (target.state === "trashed") fail("NOTE_IN_TRASH");
    assertBody(p.body);
    return { updatedAt: p.updatedAt ?? p.createdAt };
  },
  "archive-note": (p, v) => {
    const target = noteOf(v, p.noteId);
    if (target.state !== "active") fail("NOTE_NOT_ACTIVE");
    return { state: "archived", updatedAt: p.updatedAt ?? p.createdAt };
  },
  "pin-note": (p, v) => {
    const target = noteOf(v, p.noteId);
    if (target.state === "trashed") fail("NOTE_IN_TRASH");
    return { isPinned: true, updatedAt: p.updatedAt ?? p.createdAt };
  },
  "share-note": (p, v) => {
    const target = noteOf(v, p.noteId);
    if (target.state === "trashed") fail("NOTE_IN_TRASH");
    if (!String(p.granteePersonId ?? "").trim()) fail("SHAREE_REQUIRED");
    return { state: "active" };
  },
  "set-reminder": (p, v) => {
    const target = noteOf(v, p.noteId);
    if (target.state === "trashed") fail("NOTE_IN_TRASH");
    if (ms(p.triggerAt) <= Date.now()) fail("REMINDER_IN_PAST");
    return { state: "scheduled" };
  },
};
