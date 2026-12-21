// Yotei operations for the Itonami MCP app (AWAI-4389, AWAI-4594).
// Reads and writes run through the checked-in OSDK runtime
// (osdk/ontology-runtime.mts with osdk/domain-rules.mts). Writes go through
// VALIDATE_ONLY then VALIDATE_AND_EXECUTE and need operation-specific
// consent at the bridge; a host that cannot ask gets no writes.
// Envelope stays awai.shell.host.v1 over itonami.yotei.state.v1 pilot
// events; OSDK records live under data.osdkRecords in the same file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import vm from "node:vm";
import descriptor from "./descriptor.json" with { type: "json" };
import { buildScreen } from "./screen.mts";
import ir from "../osdk/ontology.json" with { type: "json" };
import { createOntologyStore, loadActionSpecs, runQuery } from "../osdk/ontology-runtime.mts";
import { RULES } from "../osdk/domain-rules.mts";
import { QUERY_TYPES } from "../osdk/functions.mts";
import { UPSERT_ACTIONS } from "../osdk/constants.mts";
type Json = Record<string, unknown>;
const appDir = resolve(import.meta.dirname, "..");
const repo = resolve(appDir, "../..");
if (!(globalThis as any).ItonamiDomain) {
  const ctx: any = { window: {}, console };
  vm.runInNewContext(readFileSync(join(repo, "android/client/generated/domain.js"), "utf8"), ctx);
  (globalThis as any).ItonamiDomain = ctx.window.ItonamiDomain;
}
const { decode } = await import("../src/model.js");
export const app = descriptor.app;
export const APP = { ...descriptor.app, screenId: descriptor.screen.id, resourceUri: descriptor.screen.resourceUri };
export const screens = [{ ...descriptor.screen, html: () => buildScreen("mcp") }];
const HOST = "awai.shell.host.v1";
const PILOT = "itonami.yotei.state.v1";
const dataDir = platform() === "darwin" ? join(homedir(), "Library", "Application Support") : process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
const statePath = () => process.env.YOTEI_STATE ?? join(dataDir, app.tauriAppId, "operations-state.json");
interface Envelope { schema: string; revision: number; data: any }
function rawEnvelope(): Envelope {
  if (!existsSync(statePath())) return { schema: HOST, revision: 0, data: null };
  const v = JSON.parse(readFileSync(statePath(), "utf8"));
  if (v?.schema === HOST && Number.isSafeInteger(v.revision) && Object.hasOwn(v, "data")) return { schema: HOST, revision: v.revision, data: v.data };
  return { schema: HOST, revision: 1, data: decode(v) };
}
function pilotState(): any {
  const d = rawEnvelope().data;
  if (d === null || d === undefined) return decode(null);
  if (d.schema === PILOT && Array.isArray(d.events)) return decode(d);
  return decode(null);
}
function osdkRecords(): Record<string, Json[]> {
  const r = rawEnvelope().data?.osdkRecords;
  return r && typeof r === "object" && !Array.isArray(r) ? r as Record<string, Json[]> : {};
}
function writeEnvelope(data: unknown, expectedRevision: number): Envelope {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw Object.assign(new Error("invalid-revision"), { code: "invalid-revision" });
  const cur = rawEnvelope();
  if (cur.revision !== expectedRevision) throw Object.assign(new Error("state-conflict"), { code: "state-conflict" });
  const next: Envelope = { schema: HOST, revision: expectedRevision + 1, data };
  const p = statePath(); mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p + String.fromCharCode(10) + ".tmp", JSON.stringify(next) + String.fromCharCode(10)); renameSync(p + String.fromCharCode(10) + ".tmp", p);
  return next;
}

const ACTION_FOR_OBJECT: Record<string, string> = {
  Calendar: "create-calendar",
  CalendarEvent: "save-calendar-event",
  ScheduleProposal: "propose-schedule-change",
  ReminderRule: "set-reminder-rule",
  CalendarAttendee: "add-calendar-attendee",
  CalendarResource: "assign-calendar-resource",
  OverlapCheck: "check-event-overlap",
  RecurrenceRule: "set-recurrence-rule",
  CalendarShare: "share-calendar",
};
const OBJECT_ORDER = ["Calendar", "CalendarEvent", "ScheduleProposal", "ReminderRule", "CalendarAttendee", "CalendarResource", "OverlapCheck", "RecurrenceRule", "CalendarShare"];
function createStore(initial?: Record<string, Json[]>) {
  const store = createOntologyStore(ir as never, RULES, { upsert: [...UPSERT_ACTIONS] });
  if (!initial) return store;
  const specs = loadActionSpecs(ir as never);
  const now = new Date();
  for (const type of OBJECT_ORDER) {
    const rows = initial[type];
    if (!Array.isArray(rows)) continue;
    const action = ACTION_FOR_OBJECT[type];
    if (!action) continue;
    const spec = specs[action];
    for (const row of rows) {
      const params: Json = {};
      for (const key of Object.keys(spec.params)) if (key in row) params[key] = (row as any)[key];
      const r = store.apply(action, params, { mode: "VALIDATE_AND_EXECUTE", now });
      if (!r.ok) throw Object.assign(new Error(r.code), { code: r.code });
    }
  }
  return store;
}
function exportRecords(store: ReturnType<typeof createOntologyStore>): Record<string, Json[]> {
  const out: Record<string, Json[]> = {};
  for (const type of Object.keys((ir as any).ontology.objectTypes)) out[type] = store.view.list(type);
  return out;
}
function pilotFromRecords(records: Record<string, Json[]>): any[] {
  return (records.CalendarEvent ?? []).map((r: any) => ({ id: String(r.eventId), title: String(r.title ?? ""), at: Date.parse(String(r.scheduledAt ?? "")) })).filter((e: any) => e.id && Number.isFinite(e.at) && e.at > 0);
}
function effectivePilot(): any {
  const fromRecords = pilotFromRecords(osdkRecords());
  if (fromRecords.length) return { schema: PILOT, events: fromRecords };
  return pilotState();
}
function syncPilotToRecords(data: any, records: Record<string, Json[]>): Record<string, Json[]> {
  const existing = new Map((records.CalendarEvent ?? []).map((r: any) => [String(r.eventId), r]));
  const next: Json[] = (data.events ?? []).map((e: any) => {
    const prev = existing.get(String(e.id)) as any;
    return prev ? { ...prev, title: e.title, scheduledAt: new Date(e.at).toISOString() } : { eventId: String(e.id), title: e.title, scheduledAt: new Date(e.at).toISOString(), durationMinutes: 60, status: "scheduled", actorKind: "agent", calendarId: "primary", timeZone: "UTC", isAllDay: false, updatedAt: new Date().toISOString() };
  });
  return { ...records, CalendarEvent: next };
}
function titles(d: any) { return (d?.events ?? []).map((e: any) => e.title); }
const consentCopy: Record<string, string> = {};
for (const op of descriptor.operations) if (!op.readOnly) consentCopy[op.name] = "Yotei の「" + op.title + String.fromCharCode(10) + "」を実行します。この端末の予定だけが変わります。";
export const operations = [
  ...descriptor.operations.map((op: any) => {
    if (op.name === "list_events") return { ...op, title: "予定を見る" };
    if (op.name === "add_event") return { ...op, title: "予定を足す", input: { type: "object", additionalProperties: false, required: ["title", "at"], properties: { title: { type: "string", minLength: 1, maxLength: 160 }, at: { type: "string", description: "Start, ISO 8601 with offset, e.g. 2026-12-11T10:00:00+09:00" } } }, consent: (a: any) => "Yotei に予定「" + a.title + String.fromCharCode(10) + "」（" + a.at + String.fromCharCode(10) + "）を足します。この端末の予定だけが変わります。" };
    if (op.name === "delete_event") return { ...op, title: "予定を消す", input: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string", minLength: 1, maxLength: 80 } } }, consent: (a: any) => { const e = effectivePilot().events.find((x: any) => x.id === a.id); return "Yotei の予定「" + (e?.title ?? a.id) + String.fromCharCode(10) + "」を消します。元に戻せません。"; } };
    return { ...op, ...(!op.readOnly ? { consent: (_a: Json) => consentCopy[op.name] } : {}) };
  }),
  ...descriptor.screenTools.map((op: any) => ({
    ...op,
    ...(op.name === "put_state" ? { consent: (a: any) => { const before = titles(pilotState()); const after = titles(a.data); const added = after.filter((t: string) => !before.includes(t)); const removed = before.filter((t: string) => !after.includes(t)); const parts = [added.length ? "足す: " + added.join("、") : "", removed.length ? "消す（元に戻せません）: " + removed.join("、") : ""].filter(Boolean); return "Yotei の予定を保存します。" + (parts.length ? parts.join(" / ") : "内容の変更") + String.fromCharCode(10) + "。この端末の予定だけが変わります。"; } } : {}),
  })),
];
export const catalog = Object.freeze({ packageId: app.appId, objects: Object.freeze([...descriptor.catalog.objects]), actions: Object.freeze([...descriptor.catalog.actions]), functions: Object.freeze([...descriptor.catalog.functions]) });
export const objectCatalog = Object.freeze(descriptor.catalog.objects.map((apiName: string) => { const spec = (ir as any).ontology.objectTypes[apiName].objectType; const props = Object.keys(spec.propertyTypes); const titleProperty = ["title", "displayName", "summary", "label", "resourceName", "attendeeLabel"].find((k) => props.includes(k)) ?? String(spec.primaryKeys[0]); return Object.freeze({ apiName, primaryKey: String(spec.primaryKeys[0]), titleProperty, properties: Object.freeze(props) }); }));
export const operationBindings = Object.freeze(Object.fromEntries(operations.map((o: any) => [o.name, Object.freeze({ action: o.sourceKind === "action" ? o.sourceApiName : null, consentRequired: !o.readOnly })])));
export const protocol = Object.freeze({ schema: "awai.app.operations-protocol.v1", appId: app.appId, operationsModule: "operations/yotei.mts", descriptorPath: "operations/descriptor.json", screenId: descriptor.screen.id, resourceUri: descriptor.screen.resourceUri, mcp: { transport: "stdio", serverModule: "packages/itonami-mcp-app/server.mts", tools: descriptor.mcpTools }, agUi: descriptor.agUiMappings, a2ui: descriptor.a2UiMappings });
export const contract = Object.freeze({ schema: "awai.app.operations.v1", agUi: Object.freeze({ events: Object.freeze(["STATE_SNAPSHOT", "ACTION_REQUEST"]), mappings: descriptor.agUiMappings }), a2ui: Object.freeze({ version: "1.0", catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json", components: Object.freeze(["List", "Button", "Text"]), mappings: descriptor.a2UiMappings }) });
export function protocolEvidence() {
  return { packageId: app.appId, appId: "yotei", operationsModule: "operations/yotei.mts", descriptorPath: "operations/descriptor.json", screens: screens.map((s: any) => ({ id: s.id, resourceUri: s.resourceUri, sameAsAppBody: s.sameAsAppBody })), operations: operations.map((o: any) => ({ ...o, binding: operationBindings[o.name] })), agUiMappings: descriptor.agUiMappings, a2UiMappings: descriptor.a2UiMappings, mcpTools: descriptor.mcpTools };
}

function buildActionParams(operationName: string, args: Json, now: Date): Json | "invalid-time" {
  const stamp = now.toISOString();
  if (operationName === "add_event") {
    const at = Date.parse(String((args as any).at ?? ""));
    if (!Number.isFinite(at) || !/([zZ]|[+-]\d\d:?\d\d)$/.test(String((args as any).at))) return "invalid-time";
    return { eventId: String((args as any).eventId ?? "op-" + now.getTime().toString(36) + "-" + Math.random().toString(36).slice(2, 8)), title: String((args as any).title ?? ""), scheduledAt: new Date(at).toISOString(), durationMinutes: 60, status: "scheduled", actorKind: "agent", updatedAt: stamp };
  }
  if (operationName === "delete_event") return { objectToDeleteParameter: String((args as any).id ?? (args as any).objectToDeleteParameter ?? "") };
  const withTime: Json = { updatedAt: stamp, ...args };
  if (operationName === "create_calendar") return { calendarId: "cal-" + now.getTime().toString(36), ownerHandle: "watashi", displayName: "", timeZone: "UTC", color: "peacock", isPrimary: false, createdAt: stamp, ...args };
  if ((operationName.startsWith("delete_") || operationName.startsWith("remove_") || operationName.startsWith("release_") || operationName.startsWith("withdraw_")) && !("objectToDeleteParameter" in withTime)) return { ...withTime, objectToDeleteParameter: String((args as any).id ?? "") };
  return withTime;
}
export function applyOperation(operationName: string, args: Json = {}, options: { consent?: boolean; mode?: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE"; now?: Date } = {}) {
  const op: any = operations.find((o: any) => o.name === operationName);
  if (!op) return { ok: false as const, code: "unknown-operation" };
  const store = createStore(osdkRecords());
  if (op.sourceKind === "object") return { ok: true as const, records: store.view.list(op.sourceApiName) };
  if (op.sourceKind === "function") {
    try { const def = (QUERY_TYPES as Record<string, any>)[op.sourceApiName]; if (!def) return { ok: false as const, code: "unknown-function" }; const value = runQuery(def, store.view, args); return { ok: true as const, records: Array.isArray(value) ? value : [value] }; }
    catch (e: any) { return { ok: false as const, code: e?.code ?? e?.message ?? "function-failed" }; }
  }
  if (!op.readOnly && options.consent !== true) return { ok: false as const, code: "consent-required" };
  const now = options.now ?? new Date();
  const params = buildActionParams(operationName, args, now);
  if (params === "invalid-time") return { ok: false as const, code: "invalid-time" };
  const dry = store.apply(op.sourceApiName, params, { mode: "VALIDATE_ONLY", now });
  if (!dry.ok) return { ok: false as const, code: dry.code };
  if (options.mode === "VALIDATE_ONLY") return { ok: true as const, records: [] as Json[], receipt: dry };
  const result = store.apply(op.sourceApiName, params, { mode: "VALIDATE_AND_EXECUTE", now });
  if (!result.ok) return { ok: false as const, code: result.code };
  return { ok: true as const, records: result.record ? [result.record] : [], receipt: result, store };
}
function persistStore(store: ReturnType<typeof createOntologyStore>, pilotOverride?: any) {
  const records = exportRecords(store);
  const fromRec = pilotFromRecords(records);
  const pilot = pilotOverride ?? (fromRec.length ? { schema: PILOT, events: fromRec } : pilotState());
  const merged = { schema: pilot.schema, events: pilot.events, osdkRecords: records };
  return writeEnvelope(merged, rawEnvelope().revision);
}
export function call(name: string, args: Json = {}) {
  if (name === "get_state") {
    const e = rawEnvelope();
    if (e.data === null) return { text: "revision " + e.revision, structured: e };
    const pilot = effectivePilot();
    return { text: "revision " + e.revision, structured: { schema: HOST, revision: e.revision, data: { schema: pilot.schema, events: pilot.events, osdkRecords: osdkRecords() } } };
  }
  if (name === "put_state") {
    if (!args || typeof args !== "object" || typeof (args as any).data !== "object" || (args as any).data === null || Array.isArray((args as any).data)) throw Object.assign(new Error("state-invalid"), { code: "state-invalid" });
    const data = decode((args as any).data);
    const records = syncPilotToRecords(data, osdkRecords());
    const next = writeEnvelope({ schema: data.schema, events: data.events, osdkRecords: records }, Number((args as any).expectedRevision));
    return { text: "保存しました（" + data.events.length + String.fromCharCode(10) + " 件）", structured: next };
  }
  const op: any = operations.find((o: any) => o.name === name);
  if (!op) throw new Error("unknown operation " + name);
  if (op.sourceKind === "object") {
    if (name === "list_events") { const events = effectivePilot().events; return { text: events.length + String.fromCharCode(10) + " 件", structured: { events } }; }
    const r = applyOperation(name, args);
    if (!r.ok) throw Object.assign(new Error(String((r as any).code)), { code: (r as any).code });
    return { text: op.sourceApiName + String.fromCharCode(10) + ": " + r.records.length + String.fromCharCode(10) + " 件", structured: { objectType: op.sourceApiName, count: r.records.length, items: r.records, [op.sourceApiName]: r.records } };
  }
  if (op.sourceKind === "function") {
    const r = applyOperation(name, args);
    if (!r.ok) throw Object.assign(new Error(String((r as any).code)), { code: (r as any).code });
    return { text: op.sourceApiName + String.fromCharCode(10) + ": " + r.records.length + String.fromCharCode(10) + " 件", structured: { function: op.sourceApiName, result: r.records } };
  }
  if (name === "add_event") {
    const r = applyOperation(name, args, { consent: true });
    if (!r.ok) throw Object.assign(new Error(String((r as any).code)), { code: (r as any).code });
    persistStore((r as any).store);
    return { text: "足しました: " + (r.records[0] as any)?.eventId, structured: { events: effectivePilot().events } };
  }
  if (name === "delete_event") {
    const id = String((args as any).id ?? "");
    if (!effectivePilot().events.some((e: any) => String(e.id) === id) && !(osdkRecords().CalendarEvent ?? []).some((x: any) => String(x.eventId) === id)) throw new Error("no event " + id);
    const r = applyOperation(name, args, { consent: true });
    if (!r.ok) throw Object.assign(new Error(String((r as any).code)), { code: (r as any).code });
    const remaining = effectivePilot().events.filter((e: any) => String(e.id) !== id);
    persistStore((r as any).store, { schema: PILOT, events: remaining });
    return { text: "消しました: " + id, structured: { events: effectivePilot().events } };
  }
  const r = applyOperation(name, args, { consent: true });
  if (!r.ok) throw Object.assign(new Error(String((r as any).code)), { code: (r as any).code });
  if ((r as any).store) persistStore((r as any).store);
  return { text: op.sourceApiName + String.fromCharCode(10) + " を実行しました", structured: { action: op.sourceApiName, result: r } };
}
if (import.meta.url === "file://" + process.argv[1]) process.stdout.write(JSON.stringify(protocolEvidence(), null, 2) + String.fromCharCode(10));

