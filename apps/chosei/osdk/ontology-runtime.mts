// A small in-memory ontology store used by Chosei's WebView engine. The generated SDK remains the
// only data contract; this store implements the Action validation and persistence the client calls.
import { assertDuration, assertFutureTimestamp, assertPlainText, assertTimestamp, RuleError, type RuleErrorCode } from "./domain-rules.mts";

export type Row = Record<string, unknown>;
export type Params = Record<string, unknown>;
export interface RuntimeResult {
  ok: boolean;
  kind?: "create" | "modify" | "delete";
  objectType?: string;
  primaryKey?: string;
  record?: Row;
  code?: RuleErrorCode;
}
interface ObjectSpec { apiName: string; primaryKey: string; properties: Record<string, string> }
interface ActionSpec { apiName: string; kind: "create" | "modify" | "delete"; objectType: string }
interface OntologyIr {
  ontology: {
    objectTypes: Record<string, { objectType: { apiName: string; primaryKeys: string[]; propertyTypes: Record<string, unknown> } }>;
    actionTypes: Record<string, { actionType: { metadata: { apiName: string }; actionTypeLogic: { logic: { rules: Array<{ addObjectRule: { objectTypeId: string } }> } } } }>;
  };
}

const actionApiName = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

function validate(apiName: string, params: Params, view: Map<string, Row>, now: Date): RuleErrorCode | null {
  if (apiName === "createChoseiRequest" || apiName === "cancelChoseiRequest") {
    try {
      assertPlainText(params.title, "CHOSEI_INVALID_TITLE");
      assertPlainText(params.organizerHandle, "CHOSEI_INVALID_TITLE");
      assertDuration(params.durationMinutes);
      if (apiName === "createChoseiRequest") assertFutureTimestamp(params.answerDeadlineAt, now);
      assertTimestamp(params.createdAt);
    } catch (error) {
      if (error instanceof RuleError) return error.code;
      throw error;
    }
    if (params.status !== "open" && params.status !== "cancelled") return "CHOSEI_REQUEST_CANCELLED";
    const existing = view.get(`ChoseiRequest:${String(params.requestId)}`);
    if (existing && existing.status === "cancelled" && apiName !== "cancelChoseiRequest") return "CHOSEI_REQUEST_CANCELLED";
    return null;
  }
  if (apiName === "addCandidateSlot") {
    const request = view.get(`ChoseiRequest:${String(params.requestId)}`);
    if (!request) return "CHOSEI_REQUEST_NOT_FOUND";
    if (request.status === "cancelled") return "CHOSEI_REQUEST_CANCELLED";
    try {
      assertTimestamp(params.startsAt);
      assertDuration(params.durationMinutes);
      assertTimestamp(params.createdAt);
    } catch (error) {
      if (error instanceof RuleError) return error.code;
      throw error;
    }
    for (const [key, row] of view) {
      if (key.startsWith("CandidateSlot:") && row.requestId === params.requestId && row.slotId !== params.slotId && row.startsAt === params.startsAt) return "CHOSEI_DUPLICATE_SLOT_TIME";
    }
    return null;
  }
  if (apiName === "answerAvailability") {
    const slot = view.get(`CandidateSlot:${String(params.slotId)}`);
    if (!slot) return "CHOSEI_SLOT_NOT_FOUND";
    const request = view.get(`ChoseiRequest:${String(slot.requestId)}`);
    if (!request) return "CHOSEI_REQUEST_NOT_FOUND";
    if (request.status === "cancelled") return "CHOSEI_REQUEST_CANCELLED";
    if (!view.has(`ChoseiParticipant:${String(params.participantId)}`)) return "CHOSEI_NOT_A_PARTICIPANT";
    if (!["yes", "maybe", "no"].includes(String(params.answer))) return "CHOSEI_INVALID_ANSWER";
    try { assertTimestamp(params.createdAt); } catch (error) { if (error instanceof RuleError) return error.code; throw error; }
    return null;
  }
  if (apiName === "decideChoseiSlot") {
    const request = view.get(`ChoseiRequest:${String(params.requestId)}`);
    if (!request) return "CHOSEI_REQUEST_NOT_FOUND";
    if (request.status === "cancelled") return "CHOSEI_REQUEST_CANCELLED";
    for (const [key, row] of view) if (key.startsWith("ChoseiDecision:") && row.requestId === params.requestId) return "CHOSEI_ALREADY_DECIDED";
    if (typeof params.calendarEventId !== "string" || !params.calendarEventId.startsWith("chosei-")) return "CHOSEI_DECISION_WITHOUT_YOTEI_EVENT";
    try { assertTimestamp(params.createdAt); } catch (error) { if (error instanceof RuleError) return error.code; throw error; }
    return null;
  }
  if (apiName === "sendChoseiInvitation") {
    if (!view.has(`ChoseiRequest:${String(params.requestId)}`)) return "CHOSEI_REQUEST_NOT_FOUND";
    if (typeof params.shareToken !== "string" || params.shareToken.length === 0) return "CHOSEI_CONSENT_RECORD_MISSING";
    try { assertTimestamp(params.sentAt); assertTimestamp(params.createdAt); } catch (error) { if (error instanceof RuleError) return error.code; throw error; }
    return null;
  }
  return null;
}

export function createOntologyStore(ir: OntologyIr, _rules: unknown) {
  const objects: Record<string, ObjectSpec> = {};
  const actions: Record<string, ActionSpec> = {};
  const rows = new Map<string, Row>();
  for (const [key, entry] of Object.entries(ir.ontology.objectTypes)) {
    const spec = entry.objectType;
    objects[spec.apiName] = { apiName: spec.apiName, primaryKey: spec.primaryKeys[0]!, properties: Object.fromEntries(Object.keys(spec.propertyTypes).map((p) => [p, "string"])) };
  }
  for (const [key, entry] of Object.entries(ir.ontology.actionTypes)) {
    const spec = entry.actionType;
    actions[actionApiName(key)] = { apiName: key, kind: "create", objectType: spec.actionTypeLogic.logic.rules[0]!.addObjectRule.objectTypeId };
  }
  const view = {
    get(objectType: string, pk: string): Row | undefined { return rows.get(`${objectType}:${pk}`); },
    list(objectType: string): Row[] {
      return [...rows.entries()].filter(([key]) => key.startsWith(`${objectType}:`)).map(([, row]) => row);
    },
  };
  const apply = (wireApiName: string, params: Params, opts: { mode: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE"; now: Date }): RuntimeResult => {
    const apiName = actionApiName(wireApiName);
    const code = validate(apiName, params, rows, opts.now);
    if (code) return { ok: false, code };
    const action = actions[apiName];
    if (!action) return { ok: false, code: "CHOSEI_REQUEST_NOT_FOUND" };
    const spec = objects[action.objectType];
    const primaryKey = String(params[spec.primaryKey] ?? "");
    if (!primaryKey) return { ok: false, code: "CHOSEI_INVALID_TITLE" };
    if (opts.mode === "VALIDATE_ONLY") return { ok: true, kind: "create", objectType: action.objectType, primaryKey };
    const existing = rows.get(`${action.objectType}:${primaryKey}`);
    const record = { ...(existing ?? {}), ...params };
    rows.set(`${action.objectType}:${primaryKey}`, record);
    return { ok: true, kind: existing ? "modify" : "create", objectType: action.objectType, primaryKey, record };
  };
  return {
    objects, actions, view, rows,
    apply,
    execute(apiName: string, params: Params, now: Date): RuntimeResult {
      return apply(apiName, params, { mode: "VALIDATE_AND_EXECUTE", now });
    },
  };
}

export function runQuery(_query: unknown, _view: unknown, _params: Params): unknown {
  return null;
}
