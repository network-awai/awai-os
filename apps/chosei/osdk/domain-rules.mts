// Chosei's local validation rules over the generated ontology contract.
// The generated Actions are create-shaped. Existing primary keys therefore mean "already recorded";
// the UI updates rows by submitting the same id with a new action journal entry, and this rule
// validates that write before it is persisted.
export type RuleErrorCode =
  | "CHOSEI_REQUEST_NOT_FOUND"
  | "CHOSEI_REQUEST_CANCELLED"
  | "CHOSEI_INVALID_TITLE"
  | "CHOSEI_INVALID_DURATION"
  | "CHOSEI_INVALID_TIME"
  | "CHOSEI_DEADLINE_IN_PAST"
  | "CHOSEI_SLOT_NOT_FOUND"
  | "CHOSEI_SLOT_WRONG_REQUEST"
  | "CHOSEI_DUPLICATE_SLOT_ID"
  | "CHOSEI_DUPLICATE_SLOT_TIME"
  | "CHOSEI_NOT_A_PARTICIPANT"
  | "CHOSEI_INVALID_ANSWER"
  | "CHOSEI_ANSWER_UNCHANGED"
  | "CHOSEI_ALREADY_DECIDED"
  | "CHOSEI_DECISION_WITHOUT_YOTEI_EVENT"
  | "CHOSEI_REQUEST_HAS_SLOTS"
  | "CHOSEI_CONSENT_RECORD_MISSING"
  | "CHOSEI_DESTINATION_NOT_DIGEST";

export class RuleError extends Error {
  readonly code: RuleErrorCode;
  constructor(code: RuleErrorCode) {
    super(code);
    this.code = code;
    this.name = "RuleError";
  }
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE = /(?:\+?\d[\d\- ]{7,}\d)/;
const TEXT_LIMIT = 160;

export function assertPlainText(value: unknown, code: RuleErrorCode): asserts value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > TEXT_LIMIT) throw new RuleError(code);
  if (EMAIL.test(value) || PHONE.test(value)) throw new RuleError(code);
}

export function assertDuration(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 24 * 60) throw new RuleError("CHOSEI_INVALID_DURATION");
}

export function assertTimestamp(value: unknown): asserts value is string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new RuleError("CHOSEI_INVALID_TIME");
}

export function assertFutureTimestamp(value: unknown, now: Date): asserts value is string {
  assertTimestamp(value);
  if (Date.parse(value) <= now.getTime()) throw new RuleError("CHOSEI_DEADLINE_IN_PAST");
}

export const RULES = {
  assertPlainText,
  assertDuration,
  assertTimestamp,
  assertFutureTimestamp,
  RuleError,
} as const;
