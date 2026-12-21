// Shashin's operations for the Itonami MCP app (AWAI-4388/4389, item 1380).
// Shashin is an Awai app: a Tauri APK / desktop app installed from Itonami
// Store. The Itonami MCP app loads this module once and offers these
// operations as MCP tools and the app body as ui://network.awai.shashin/app.
//
// descriptor.json is generated from osdk/ontology.json and its compiled
// metadata. The same descriptor carries MCP, AG-UI and A2UI mappings. Reads
// and Functions run in the app's OSDK runtime; actions run through the same
// VALIDATE_ONLY -> VALIDATE_AND_EXECUTE runtime and KOTOBA-164 consent gate.
// The MCP host asks for operation-specific consent before calling any write;
// a host that cannot ask gets no writes (packages/itonami-mcp-app/server.mts).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ACTION_BINDINGS, type ActionApiName } from "../osdk/constants.mts";
import type { StoredRecord } from "../osdk/rules.mts";
import { createDomainOsdkRuntime, type DomainOsdkRuntime } from "../osdk/runtime.mts";
import descriptor from "./descriptor.json" with { type: "json" };
import { buildScreen } from "./screen.mts";

const repo = resolve(import.meta.dirname, "..");
const HOST = "awai.shell.host.v1";
const STATE_SCHEMA = "awai.ontology.records.v1";

type CatalogObject = { apiName: string; displayName: string; primaryKey: string; titleProperty: string; properties: string[] };
type CatalogAction = { apiName: ActionApiName; displayName: string; objectType: string; input: Record<string, unknown>; destructive: boolean };
type Catalog = { objects: CatalogObject[]; actions: CatalogAction[]; functions: string[] };

const ontology: any = JSON.parse(readFileSync(join(repo, "osdk/ontology.json"), "utf8")).ontology;
const catalog: Catalog = {
  objects: descriptor.catalog.objects.map((apiName: string) => {
    const objectType = ontology.objectTypes[apiName].objectType;
    return {
      apiName,
      displayName: objectType.displayMetadata?.displayName ?? apiName,
      primaryKey: objectType.primaryKeys[0] ?? "",
      titleProperty: objectType.titlePropertyTypeRid ?? "",
      properties: Object.keys(objectType.propertyTypes),
    };
  }),
  actions: descriptor.catalog.actions.map((apiName: string) => {
    const action = ontology.actionTypes[apiName].actionType;
    const rule = action.actionTypeLogic.logic?.rules?.[0] ?? {};
    return {
      apiName: apiName as ActionApiName,
      displayName: action.metadata.displayName ?? apiName,
      objectType: action.metadata.entities?.affectedObjectTypes?.[0] ?? Object.values(rule)[0]?.objectTypeId ?? "",
      input: descriptor.operations.find((operation) => operation.name === apiName.replace(/-/g, "_"))?.input ?? {},
      destructive: rule.type === "deleteObjectRule",
    };
  }),
  functions: descriptor.catalog.functions,
};

export const app = descriptor.app;
export const screenId = descriptor.screen.id;
export const screens = [{ ...descriptor.screen, html: () => buildScreen() }];

const consentMessages: Record<string, string> = Object.fromEntries(
  catalog.actions.map((action) => {
    const effect = action.destructive ? "This removes the selected item from Shashin." : "This changes data stored by Shashin on this device.";
    return [action.apiName.replace(/-/g, "_"), `Shashin: ${action.displayName} on ${action.objectType}. ${effect} One operation only.`];
  }),
);
consentMessages.put_state = "Shashin's own screen wants to save its library. This changes data on this device only.";

export const operations = [
  ...descriptor.operations.map((operation) => ({
    ...operation,
    ...(operation.name in consentMessages ? { consent: (_args: Record<string, unknown>) => consentMessages[operation.name] } : {}),
  })),
  ...descriptor.screenTools.map((operation) => ({
    ...operation,
    input: operation.name === "put_state"
      ? { type: "object", properties: { expectedRevision: { type: "integer", minimum: 0 }, data: { type: "object" } }, required: ["expectedRevision", "data"], additionalProperties: false }
      : { type: "object", properties: {}, additionalProperties: false },
    ...(operation.name in consentMessages ? { consent: (_args: Record<string, unknown>) => consentMessages[operation.name] } : {}),
  })),
];

/** Path for the app's local ontology state when run by the MCP server. */
export function statePath(): string {
  const base = platform() === "darwin" ? join(homedir(), "Library", "Application Support")
    : process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return process.env.SHASHIN_STATE ?? join(base, app.appId, "operations-state.json");
}

type Envelope = { schema: string; revision: number; data: unknown };

function envelope(): Envelope {
  const path = statePath();
  if (!existsSync(path)) return { schema: HOST, revision: 0, data: null };
  const value = JSON.parse(readFileSync(path, "utf8")) as Partial<Envelope>;
  if (value?.schema !== HOST || !Number.isSafeInteger(value.revision) || value.revision! < 0 || !Object.hasOwn(value, "data")) {
    throw Object.assign(new Error("unreadable-state"), { code: "unreadable-state" });
  }
  return value as Envelope;
}

function loadRuntime(): DomainOsdkRuntime {
  const state = envelope();
  if (state.revision === 0) return createDomainOsdkRuntime();
  const data = state.data as { schema?: string; records?: Record<string, StoredRecord[]> } | null;
  if (data?.schema !== STATE_SCHEMA || typeof data.records !== "object" || data.records === null) {
    throw Object.assign(new Error("unreadable-state"), { code: "unreadable-state" });
  }
  return createDomainOsdkRuntime({ initialRecords: data.records });
}

function writeEnvelope(data: unknown, expectedRevision: number): Envelope {
  const current = envelope();
  if (current.revision !== expectedRevision) throw Object.assign(new Error("state-conflict"), { code: "state-conflict" });
  const next: Envelope = { schema: HOST, revision: current.revision + 1, data };
  const path = statePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(next) + "\n");
  renameSync(`${path}.tmp`, path);
  return next;
}

const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const readName = (object: CatalogObject) => `list_${snake(object.apiName)}`;
const actionName = (action: CatalogAction) => snake(action.apiName);

function primaryKeyValue(object: CatalogObject, args: Record<string, unknown>): string | undefined {
  const direct = args[object.primaryKey];
  if (typeof direct === "string" && direct.trim()) return direct;
  const ref = args.objectToModifyParameter ?? args.objectToDeleteParameter;
  if (typeof ref === "string" && ref.trim()) return ref;
  if (ref && typeof ref === "object") {
    const candidate = (ref as Record<string, unknown>).$primaryKey ?? (ref as Record<string, unknown>).primaryKey ?? (ref as Record<string, unknown>).__primaryKey;
    if (typeof candidate === "string" && candidate.trim()) return candidate;
  }
  return undefined;
}

function normalizedActionArgs(action: CatalogAction, args: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined) continue;
    if (key === "objectToModifyParameter" || key === "objectToDeleteParameter") {
      const object = catalog.objects.find((item) => item.apiName === action.objectType);
      if (object) {
        const primary = primaryKeyValue(object, args);
        if (primary) normalized[object.primaryKey] = primary;
      }
      continue;
    }
    normalized[key] = value;
  }
  return normalized;
}

function objectSummary(object: CatalogObject, record: StoredRecord) {
  return {
    apiName: object.apiName,
    primaryKey: record[object.primaryKey],
    title: record[object.titleProperty] ?? record[object.primaryKey],
    properties: Object.fromEntries(object.properties.filter((key) => record[key] !== undefined).map((key) => [key, record[key]])),
  };
}

/** Executes one operation against the app's local ontology runtime. */
export function call(name: string, args: Record<string, unknown> = {}): { text: string; structured: unknown } {
  if (name === "get_state") {
    const state = envelope();
    return { text: `revision ${state.revision}`, structured: state };
  }
  if (name === "put_state") {
    const expectedRevision = Number(args.expectedRevision);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error("expectedRevision must be a non-negative integer");
    if (args.data === null || typeof args.data !== "object" || Array.isArray(args.data)) throw new Error("data must be an object");
    const next = writeEnvelope(args.data, expectedRevision);
    return { text: `saved revision ${next.revision}`, structured: next };
  }

  const object = catalog.objects.find((item) => readName(item) === name);
  if (object) {
    const runtime = loadRuntime();
    const primary = primaryKeyValue(object, args);
    if (primary) {
      const record = runtime.getObject(object.apiName, primary);
      if (!record) throw new Error(`No ${object.apiName} with ${object.primaryKey}=${primary}`);
      const summary = objectSummary(object, record);
      return { text: `${object.displayName}: ${String(summary.title)}`, structured: summary };
    }
    const records = runtime.listObjects(object.apiName).map((record) => objectSummary(object, record));
    return { text: `${records.length} ${object.displayName}`, structured: { objectType: object.apiName, items: records } };
  }

  const functionName = catalog.functions.find((candidate) => snake(candidate) === name);
  if (functionName) {
    const runtime = loadRuntime();
    const result = runtime.query(functionName, args);
    if (!result.ok) throw Object.assign(new Error(result.reason ?? "function rejected"), { code: "function-rejected" });
    const rows = result.value ?? [];
    return { text: `${rows.length} result(s)`, structured: { function: functionName, items: rows } };
  }

  const action = catalog.actions.find((item) => actionName(item) === name);
  if (action) {
    if (!(action.apiName in ACTION_BINDINGS)) throw new Error(`Action ${action.apiName} is not in the OSDK runtime`);
    const runtime = loadRuntime();
    const result = runtime.submit(action.apiName, normalizedActionArgs(action, args));
    if (!result.ok) throw Object.assign(new Error(result.reason ?? "action rejected"), { code: "action-rejected" });
    writeEnvelope({ schema: STATE_SCHEMA, records: runtime.exportRecords() }, envelope().revision);
    const record = result.record;
    const changed = record ? objectSummary(catalog.objects.find((item) => item.apiName === result.receipt?.objectType) ?? {
      apiName: result.receipt?.objectType ?? "", displayName: "", primaryKey: "", titleProperty: "", properties: [],
    }, record) : null;
    return {
      text: `${action.displayName} completed`,
      structured: { ok: true, action: action.apiName, receipt: result.receipt, changed },
    };
  }

  throw new Error(`unknown operation ${name}`);
}
