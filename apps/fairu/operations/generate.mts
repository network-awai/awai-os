// Generates Fairu's Itonami operations catalog, descriptor, and app-local module
// from the compiled OSDK ontology. The generated SDK tree is never modified.
// Run with `node operations/generate.mts --write`; use `--check` in CI.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ir = JSON.parse(readFileSync(resolve(root, "osdk/ontology.json"), "utf8"));
const metadata = JSON.parse(readFileSync(resolve(root, "osdk/ontology-metadata.json"), "utf8"));
const tauri = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));

const appId = String(tauri.identifier);
const prefix = "fairu";
const screenId = "app";
const resourceUri = `ui://${appId}/${screenId}`;
const app = {
  appId,
  title: String(tauri.productName),
  version: String(tauri.version),
  description: "A local file workspace. Volumes, folders, entries and grants stay on this device; writes ask for operation-specific consent.",
};
const screen = {
  id: screenId,
  title: app.title,
  resourceUri,
  mimeType: "text/html;profile=mcp-app",
  displayModes: ["inline", "fullscreen"],
  connectDomains: [] as string[],
  source: "src/App.tsx",
  screenSource: "src/FairuScreen.tsx",
  sameAsAppBody: true,
};

const snake = (value: string) => value
  .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
  .replace(/[^a-zA-Z0-9]+/g, "_")
  .replace(/^_|_$/g, "")
  .toLowerCase();
const kebab = (value: string) => snake(value).replaceAll("_", "-");
const objectOperationName = (name: string) => `list_${snake(name)}`;
const actionOperationName = (name: string) => snake(name);
const functionOperationName = (name: string) => `run_${snake(name)}`;

const objects = Object.keys(ir.ontology.objectTypes)
  .filter((name) => Object.hasOwn(metadata.objectTypes ?? {}, name))
  .map((apiName) => {
    const spec = ir.ontology.objectTypes[apiName].objectType;
    const full = metadata.objectTypes[apiName]?.objectType ?? {};
    return {
      apiName,
      displayName: String(full.displayName ?? apiName),
      primaryKey: String(spec.primaryKeys?.[0] ?? full.primaryKey ?? "id"),
      titleProperty: String(full.titleProperty ?? spec.primaryKeys?.[0] ?? "id"),
      properties: Object.keys(spec.propertyTypes ?? {}),
      description: String(full.description ?? spec.displayMetadata?.description ?? ""),
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const RUNTIME_PARAMETERS = new Set([
  "egressPermitted",
  "executionMode",
  "governanceStatus",
  "validationDigest",
]);

const toSchema = (parameter: any): Record<string, unknown> => {
  const type = String(parameter?.dataType?.type ?? "string");
  if (type === "timestamp" || type === "date") return { type: "string", format: "date-time" };
  if (type === "integer" || type === "long") return { type: "integer" };
  if (type === "double" || type === "float" || type === "decimal") return { type: "number" };
  if (type === "boolean") return { type: "boolean" };
  if (type === "array" || type === "list") return { type: "array", items: {} };
  if (type === "object" || type === "struct" || type === "objectReference") return { type: "object" };
  return { type: "string" };
};

const actions = Object.keys(ir.ontology.actionTypes)
  .map((apiName) => {
    const full = metadata.actionTypes?.[apiName] ?? {};
    const spec = ir.ontology.actionTypes[apiName].actionType;
    const parameters = full.parameters ?? spec.metadata?.parameters ?? {};
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [name, parameter] of Object.entries(parameters) as Array<[string, any]>) {
      if (RUNTIME_PARAMETERS.has(name)) continue;
      const schema = toSchema(parameter);
      const description = parameter?.description || parameter?.displayName;
      if (description) schema.description = description;
      const options = parameter?.validation?.defaultValidation?.allowedValues?.options;
      if (Array.isArray(options)) schema.enum = options.map((entry: any) => entry.value ?? entry);
      properties[name] = schema;
      if (parameter?.required === true) required.push(name);
    }
    return {
      apiName,
      displayName: String(full.displayName ?? spec.metadata?.displayMetadata?.displayName ?? apiName),
      description: String(full.description ?? spec.metadata?.displayMetadata?.description ?? ""),
      objectType: String(full.operations?.find((operation: any) => operation.objectTypeApiName)?.objectTypeApiName ?? ""),
      parameters,
      required,
      input: { type: "object", properties, required, additionalProperties: false },
      destructive: /delete|remove|clear|revoke/.test(apiName),
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const functions = Object.entries(metadata.queryTypes ?? {})
  .map(([apiName, query]: [string, any]) => {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [name, parameter] of Object.entries(query.parameters ?? {}) as Array<[string, any]>) {
      const schema = toSchema(parameter);
      if (parameter?.description) schema.description = parameter.description;
      properties[name] = schema;
      if (parameter?.required === true) required.push(name);
    }
    return {
      apiName,
      displayName: String(query.displayName ?? apiName),
      description: String(query.description ?? ""),
      output: query.output ?? {},
      parameters: query.parameters ?? {},
      required,
      input: { type: "object", properties, required, additionalProperties: false },
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const consent = (action: (typeof actions)[number]) =>
  `Fairu の「${action.displayName}」を実行します。この端末のファイル情報だけが変わります。`;

const ontologyOperations = [
  ...objects.map((object) => ({
    name: objectOperationName(object.apiName),
    title: `${object.displayName}を読む`,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: screenId,
    sourceKind: "object" as const,
    sourceApiName: object.apiName,
    input: {
      type: "object",
      properties: {
        id: { type: "string", description: "Optional primary key filter" },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  })),
  ...actions.map((action) => ({
    name: actionOperationName(action.apiName),
    title: action.displayName,
    readOnly: false,
    destructive: action.destructive,
    openWorld: false,
    screen: screenId,
    sourceKind: "action" as const,
    sourceApiName: action.apiName,
    input: action.input,
    consentRequired: true,
  })),
  ...functions.map((fn) => ({
    name: functionOperationName(fn.apiName),
    title: `${fn.displayName}を読む`,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: screenId,
    sourceKind: "function" as const,
    sourceApiName: fn.apiName,
    input: fn.input,
  })),
];

const screenOperations = [
  {
    name: "get_state",
    title: "Fairu の画面が状態を読む",
    readOnly: true,
    destructive: false,
    openWorld: false,
    visibility: ["app"],
    sourceKind: "screen" as const,
    sourceApiName: "get_state",
    input: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "put_state",
    title: "Fairu の画面が状態を保存する",
    readOnly: false,
    destructive: false,
    openWorld: false,
    visibility: ["app"],
    sourceKind: "screen" as const,
    sourceApiName: "put_state",
    input: {
      type: "object",
      additionalProperties: false,
      required: ["expectedRevision", "data"],
      properties: {
        expectedRevision: { type: "integer", minimum: 0 },
        data: { type: "object" },
      },
    },
  },
];

const operations = [...ontologyOperations, ...screenOperations];
const mcpTools = ontologyOperations.map((operation) => ({
  toolName: `${prefix}_${operation.name}`,
  operationId: `${appId}:${operation.sourceKind}:${operation.sourceApiName}`,
  sourceKind: operation.sourceKind,
  sourceApiName: operation.sourceApiName,
  readOnly: operation.readOnly,
  destructive: operation.destructive,
  openWorld: operation.openWorld,
  consentRequired: !operation.readOnly,
  resourceUri,
  screenId,
  inputSchema: operation.input,
  mappingStatus: "implemented",
  evidencePath: "operations/fairu.mts",
}));

const agUiMappings = [
  ...objects.map((object) => ({
    mappingId: `${appId}:ag-ui:${objectOperationName(object.apiName)}:state`,
    packageId: appId,
    operationId: `${appId}:object:${object.apiName}`,
    eventName: "STATE_SNAPSHOT",
    stateField: `fairu.${objectOperationName(object.apiName)}`,
    actionName: "",
    sourceKind: "object",
    sourceApiName: object.apiName,
    direction: "state",
    payloadSchema: JSON.stringify({ type: "array", items: { type: "object" }, description: `${object.apiName} collection` }),
    mappingStatus: "implemented",
    evidencePath: "operations/fairu.mts",
  })),
  ...actions.map((action) => ({
    mappingId: `${appId}:ag-ui:${actionOperationName(action.apiName)}:action`,
    packageId: appId,
    operationId: `${appId}:action:${action.apiName}`,
    eventName: "ACTION_REQUEST",
    stateField: "",
    actionName: `${prefix}_${actionOperationName(action.apiName)}`,
    sourceKind: "action",
    sourceApiName: action.apiName,
    direction: "action",
    payloadSchema: JSON.stringify(action.input),
    mappingStatus: "implemented",
    evidencePath: "operations/fairu.mts",
  })),
  ...functions.map((fn) => ({
    mappingId: `${appId}:ag-ui:${functionOperationName(fn.apiName)}:state`,
    packageId: appId,
    operationId: `${appId}:function:${fn.apiName}`,
    eventName: "STATE_SNAPSHOT",
    stateField: `fairu.${functionOperationName(fn.apiName)}`,
    actionName: "",
    sourceKind: "function",
    sourceApiName: fn.apiName,
    direction: "output",
    payloadSchema: JSON.stringify({ type: "array", items: { type: "object" }, description: `${fn.apiName} result` }),
    mappingStatus: "implemented",
    evidencePath: "operations/fairu.mts",
  })),
];

const a2UiMappings = [
  ...objects.map((object) => ({
    mappingId: `${appId}:a2ui:${objectOperationName(object.apiName)}:List`,
    packageId: appId,
    operationId: `${appId}:object:${object.apiName}`,
    surfaceId: `fairu-${kebab(object.apiName)}`,
    componentType: "List",
    dataField: `fairu.${objectOperationName(object.apiName)}`,
    actionName: "",
    sourceKind: "object",
    sourceApiName: object.apiName,
    payloadSchema: JSON.stringify({ type: "array", items: { type: "object" } }),
    mappingStatus: "implemented",
    evidencePath: "operations/fairu.mts",
  })),
  ...actions.map((action) => ({
    mappingId: `${appId}:a2ui:${actionOperationName(action.apiName)}:Button`,
    packageId: appId,
    operationId: `${appId}:action:${action.apiName}`,
    surfaceId: "fairu-actions",
    componentType: "Button",
    dataField: `fairu.${actionOperationName(action.apiName)}`,
    actionName: `${prefix}_${actionOperationName(action.apiName)}`,
    sourceKind: "action",
    sourceApiName: action.apiName,
    payloadSchema: JSON.stringify(action.input),
    mappingStatus: "implemented",
    evidencePath: "operations/fairu.mts",
  })),
  ...functions.map((fn) => ({
    mappingId: `${appId}:a2ui:${functionOperationName(fn.apiName)}:Text`,
    packageId: appId,
    operationId: `${appId}:function:${fn.apiName}`,
    surfaceId: "fairu-functions",
    componentType: "Text",
    dataField: `fairu.${functionOperationName(fn.apiName)}`,
    actionName: "",
    sourceKind: "function",
    sourceApiName: fn.apiName,
    payloadSchema: JSON.stringify({ type: "array", items: { type: "object" } }),
    mappingStatus: "implemented",
    evidencePath: "operations/fairu.mts",
  })),
];

const catalog = {
  schema: "awai.app.operations-catalog.v1",
  appId,
  ontology: {
    rid: metadata.ontology?.rid ?? ir.ontology.rid,
    apiName: metadata.ontology?.apiName ?? ir.ontology.apiName,
    source: "osdk/ontology.json",
    metadataSource: "osdk/ontology-metadata.json",
  },
  objects,
  actions,
  functions,
  toolCount: ontologyOperations.length,
  screenToolCount: screenOperations.length,
};

const descriptor = {
  schema: "awai.app.operations.v1",
  appId,
  packageId: appId,
  prefix,
  app,
  screen,
  operationsModule: "operations/fairu.mts",
  catalogPath: "operations/catalog.json",
  bridgeRegistration: {
    file: "packages/itonami-mcp-app/apps.json",
    registry: "packages/itonami-mcp-app/apps.json",
    schema: "itonami.mcp-app.apps.v1",
    entry: {
      appId,
      prefix,
      operations: "../../apps/fairu/operations/fairu.mts",
    },
  },
  protocols: {
    mcp: {
      transport: "stdio",
      server: "packages/itonami-mcp-app/server.mts",
      consent: "elicitation-required-for-writes",
      hostWithoutElicitation: "writes-refused",
    },
    agUi: { readEvent: "STATE_SNAPSHOT", actionEvent: "ACTION_REQUEST" },
    a2ui: { objects: "List", actions: "Button", functions: "Text" },
  },
  operations: ontologyOperations.map((operation) => ({ ...operation })),
  screenTools: screenOperations.map((operation) => ({ ...operation })),
  mcpTools,
  agUiMappings,
  a2UiMappings,
  catalog: {
    source: "osdk/ontology.json",
    metadataSource: "osdk/ontology-metadata.json",
    objects: objects.map((object) => object.apiName),
    actions: actions.map((action) => action.apiName),
    functions: functions.map((fn) => fn.apiName),
    toolCount: ontologyOperations.length,
    ontologyToolCount: objects.length + actions.length + functions.length,
    screenToolCount: screenOperations.length,
  },
};

const consentByOperation = Object.fromEntries(actions.map((action) => [actionOperationName(action.apiName), consent(action)]));
consentByOperation.put_state = "Fairu の画面の状態を保存します。この端末のファイル情報だけが変わります。";
const generatedModule = `// Fairu's operations module for the single Itonami MCP app (AWAI-4388/4389, item 1380).
// Generated by operations/generate.mts from osdk/ontology.json and osdk/ontology-metadata.json.
// Reads, Functions and actions use the same on-device OSDK runtime and rules as the React app.
// Every write is consent-gated by the Itonami bridge; a host that cannot ask gets no writes.
import descriptor from "./descriptor.json" with { type: "json" };
import { buildScreen } from "./screen.mts";
import { createDomainOsdkRuntime, type DomainOsdkRuntime } from "../osdk/runtime.mts";
import { ACTION_BINDINGS, type ActionApiName } from "../osdk/constants.mts";
import metadata from "../osdk/ontology-metadata.json" with { type: "json" };

type Json = Record<string, unknown>;

export const APP = { ...descriptor.app, screenId: descriptor.screen.id, resourceUri: descriptor.screen.resourceUri };
export const app = descriptor.app;
export const screens = [{
  ...descriptor.screen,
  html: () => buildScreen("mcp"),
}];
const consentCopy: Record<string, string> = ${JSON.stringify(consentByOperation)};
export const operations = [
  ...descriptor.operations.map((operation) => ({
    ...operation,
    ...(!operation.readOnly ? {
      consent: (_args: Json) => consentCopy[operation.name] ?? "Fairu の操作を実行します。この端末のファイル情報だけが変わります。",
    } : {}),
  })),
  ...descriptor.screenTools.map((operation) => ({
    ...operation,
    ...(!operation.readOnly ? {
      consent: (_args: Json) => consentCopy[operation.name] ?? "Fairu の操作を実行します。この端末のファイル情報だけが変わります。",
    } : {}),
  })),
];
export const protocol = {
  schema: "awai.app.operations-protocol.v1",
  appId: app.appId,
  operationsModule: "operations/fairu.mts",
  descriptorPath: "operations/descriptor.json",
  screenId: descriptor.screen.id,
  resourceUri: descriptor.screen.resourceUri,
  mcp: { transport: "stdio", serverModule: "packages/itonami-mcp-app/server.mts", tools: descriptor.mcpTools },
  agUi: descriptor.agUiMappings,
  a2ui: descriptor.a2UiMappings,
};
export const contract = Object.freeze({
  schema: "awai.app.operations.v1",
  agUi: Object.freeze({ events: Object.freeze(["STATE_SNAPSHOT", "ACTION_REQUEST"]), mappings: descriptor.agUiMappings }),
  a2ui: Object.freeze({ version: "1.0", catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json", components: Object.freeze(["List", "Button", "Text"]), mappings: descriptor.a2UiMappings }),
});

export const catalog = Object.freeze({
  packageId: app.appId,
  objects: Object.freeze([...descriptor.catalog.objects]),
  actions: Object.freeze([...descriptor.catalog.actions]),
  functions: Object.freeze([...descriptor.catalog.functions]),
});

export const objectCatalog = Object.freeze(descriptor.catalog.objects.map((apiName) => {
  const object = (metadata.objectTypes as Record<string, { objectType: { primaryKey: string; titleProperty: string; properties: Record<string, unknown> } }>)[apiName].objectType;
  return {
    apiName,
    primaryKey: object.primaryKey,
    titleProperty: object.titleProperty,
    properties: Object.keys(object.properties),
  };
}));

let currentRuntime: DomainOsdkRuntime = createDomainOsdkRuntime();
const HOST_SCHEMA = "awai.shell.host.v1";
const RECORD_SCHEMA = "awai.ontology.records.v1";
let currentRevision = 0;
let currentData: unknown = null;

interface HostEnvelope {
  readonly schema: typeof HOST_SCHEMA;
  readonly revision: number;
  readonly data: unknown;
}

function recordsFromData(data: unknown): Record<string, readonly Json[]> {
  const value = data as { schema?: string; records?: Record<string, readonly Json[]> } | null;
  if (!value) return {};
  if (value.schema !== RECORD_SCHEMA || typeof value.records !== "object" || value.records === null) {
    throw Object.assign(new Error("unreadable-state"), { code: "unreadable-state" });
  }
  return value.records;
}

function envelope(): HostEnvelope {
  return { schema: HOST_SCHEMA, revision: currentRevision, data: currentData };
}

function persist(runtime: DomainOsdkRuntime) {
  currentRevision += 1;
  currentData = { schema: RECORD_SCHEMA, records: runtime.exportRecords() };
}

/** The app's durable host supplies the records; this runtime is only the in-memory executor. */
export function createLocalRuntime(initialRecords?: Readonly<Record<string, readonly Json[]>>) {
  const records = initialRecords;
  currentRuntime = createDomainOsdkRuntime({ initialRecords: records as never });
  currentRevision = 0;
  currentData = null;
  return currentRuntime;
}

export function resetRuntime() {
  currentRuntime = createDomainOsdkRuntime();
  currentRevision = 0;
  currentData = null;
  return currentRuntime;
}

export function attachRuntime(runtime: DomainOsdkRuntime) {
  currentRuntime = runtime;
  return runtime;
}

export function snapshot(runtime = currentRuntime, revision = currentRevision) {
  const records = runtime.exportRecords();
  return { revision, ...records };
}

function runtimeFor() { return currentRuntime; }

function isAction(name: string): name is ActionApiName {
  return Object.hasOwn(ACTION_BINDINGS, name);
}

function normalizeActionArgs(name: ActionApiName, args: Json): Json {
  const binding = ACTION_BINDINGS[name];
  const params: Json = { ...args };
  for (const key of ["egressPermitted", "executionMode", "governanceStatus", "validationDigest"]) delete params[key];
  for (const key of ["objectToModifyParameter", "objectToDeleteParameter"]) {
    if (!(key in params)) continue;
    const ref = params[key];
    const pk = typeof ref === "object" && ref !== null ? (ref as Json).$primaryKey ?? (ref as Json).primaryKey ?? (ref as Json).__primaryKey : ref;
    delete params[key];
    if (typeof pk === "string" && pk) params[binding.primaryKey] = pk;
  }
  return params;
}

export type OperationResult =
  | { ok: true; records: Json[]; receipt?: unknown }
  | { ok: false; code: string; reason?: string };

export function applyOperation(
  runtime: DomainOsdkRuntime,
  operationName: string,
  args: Json = {},
  options: { consent?: boolean; mode?: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE" } = {},
): OperationResult {
  const operation = operations.find((candidate) => candidate.name === operationName);
  if (!operation) return { ok: false as const, code: "unknown-operation" };
  if (operation.sourceKind === "screen") return { ok: false as const, code: "app-only-operation" };
  if (!operation.readOnly && options.consent !== true) return { ok: false as const, code: "consent-required" };
  if (operation.sourceKind === "object") {
    const rows = runtime.listObjects(operation.sourceApiName);
    return { ok: true as const, records: rows };
  }
  if (operation.sourceKind === "function") {
    const result = runtime.query(operation.sourceApiName, args);
    if (!result.ok) return { ok: false as const, code: "function-failed", reason: result.reason };
    return { ok: true as const, records: result.value ?? [] };
  }
  if (!isAction(operation.sourceApiName)) return { ok: false as const, code: "unknown-action" };
  const params = normalizeActionArgs(operation.sourceApiName, args);
  if (options.mode === "VALIDATE_ONLY") {
    const dry = runtime.executeAction(operation.sourceApiName, "VALIDATE_ONLY", { egressPermitted: false, ...params });
    return dry.ok
      ? { ok: true, records: [], receipt: dry.receipt }
      : { ok: false, code: "action-failed", reason: dry.reason };
  }
  const result = runtime.submit(operation.sourceApiName, params);
  if (result.ok) persist(runtime);
  return result.ok
    ? { ok: true, records: result.record ? [result.record] : [], receipt: result.receipt }
    : { ok: false, code: "action-failed", reason: result.reason };
}

export function call(name: string, args: Json = {}) {
  const operation = operations.find((candidate) => candidate.name === name);
  if (!operation) throw Object.assign(new Error("unknown operation " + name), { code: "unknown-operation" });
  if (name === "get_state") return { text: "Fairu state", structured: envelope() };
  if (name === "put_state") {
    const expectedRevision = Number(args.expectedRevision);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== currentRevision) {
      throw Object.assign(new Error("state-conflict"), { code: "state-conflict" });
    }
    const records = recordsFromData(args.data);
    currentRuntime = createDomainOsdkRuntime({ initialRecords: records as never });
    currentRevision += 1;
    currentData = args.data;
    return { text: "保存しました", structured: envelope() };
  }
  if (operation.sourceKind === "screen") throw Object.assign(new Error("app-only operation " + name), { code: "app-only-operation" });
  const runtime = runtimeFor();
  if (operation.sourceKind === "object") {
    const limit = Math.max(1, Math.min(500, Number(args.limit ?? 200) || 200));
    const rows = runtime.listObjects(operation.sourceApiName);
    const filtered = typeof args.id === "string" && args.id
      ? rows.filter((row) => String(row.__primaryKey ?? "") === args.id)
      : rows;
    return { text: operation.sourceApiName + ": " + filtered.length + " 件", structured: { objectType: operation.sourceApiName, count: filtered.length, items: filtered.slice(0, limit) } };
  }
  if (operation.sourceKind === "function") {
    const result = runtime.query(operation.sourceApiName, args);
    if (!result.ok) throw Object.assign(new Error(result.reason ?? "function-failed"), { code: "function-failed" });
    return { text: operation.sourceApiName + ": " + (result.value?.length ?? 0) + " 件", structured: { function: operation.sourceApiName, result: result.value ?? [] } };
  }
  if (!isAction(operation.sourceApiName)) throw Object.assign(new Error("unknown action " + name), { code: "unknown-action" });
  const result = runtime.submit(operation.sourceApiName, normalizeActionArgs(operation.sourceApiName, args));
  if (!result.ok) throw Object.assign(new Error(result.reason ?? "action-failed"), { code: "action-failed" });
  persist(runtime);
  return { text: operation.title + "を実行しました", structured: { action: operation.sourceApiName, result } };
}

// AG-UI 1.0: STATE_SNAPSHOT for object and Function reads; ACTION_REQUEST for actions.
export const AG_UI_PROTOCOL_VERSION = "1.0";
export function agUiStateSnapshot(state: Json, options: { threadId?: string; runId?: string; now?: () => Date } = {}) {
  return { type: "STATE_SNAPSHOT", name: "STATE_SNAPSHOT", threadId: options.threadId ?? "fairu-local", runId: options.runId ?? "fairu-local", timestamp: (options.now?.() ?? new Date()).toISOString(), state };
}
export function agUiActionRequest(operation: string, args: Json, options: { threadId?: string; runId?: string; now?: () => Date } = {}) {
  return { type: "ACTION_REQUEST", name: "ACTION_REQUEST", threadId: options.threadId ?? "fairu-local", runId: options.runId ?? "fairu-local", timestamp: (options.now?.() ?? new Date()).toISOString(), action: { name: operation, arguments: args } };
}
export const agUiMappings = descriptor.agUiMappings;

// A2UI 1.0: List for object collections, Button for actions, Text for Function results.
export const A2UI_PROTOCOL_VERSION = "1.0";
export const A2UI_VERSION = A2UI_PROTOCOL_VERSION;
export const A2UI_BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
export const A2UI_CATALOG_ID = A2UI_BASIC_CATALOG_ID;
export const a2UiMappings = descriptor.a2UiMappings;
export interface A2UiSurface { readonly surfaceId: string; readonly catalogId: string; readonly components: readonly Json[]; readonly dataModel: Json; }
export function a2UiObjectsSurface(objectName: string, rows: readonly Json[]) {
  const surfaceId = "fairu-" + objectName.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  const title = typeof rows[0]?.entryName === "string" ? "entryName" : typeof rows[0]?.folderName === "string" ? "folderName" : typeof rows[0]?.volumeName === "string" ? "volumeName" : typeof rows[0]?.providerName === "string" ? "providerName" : "grantId";
  return { surfaceId, catalogId: A2UI_CATALOG_ID, components: [{ id: "root", component: { id: "root", component: "List", children: { componentId: "object-row", path: "/" + objectName }, direction: "vertical" } }, { id: "object-row", component: { id: "object-row", component: "Text", text: { path: title } } }], dataModel: { [objectName]: rows } };
}
export function a2UiActionsSurface() {
  const actionOperations = operations.filter((operation) => operation.sourceKind === "action");
  return { surfaceId: "fairu-actions", catalogId: A2UI_CATALOG_ID, components: [{ id: "root", component: { id: "root", component: "Row", children: { componentId: "fairu-action-buttons", path: "/actions" } } }, ...actionOperations.flatMap((operation) => { const id = operation.name.replaceAll("_", "-"); return [{ id, component: { id, component: "Button", child: id + "-label", action: { event: { name: operation.name, context: { operation: operation.name } } } } }, { id: id + "-label", component: { id: id + "-label", component: "Text", text: operation.title } }]; })], dataModel: { actions: Object.fromEntries(actionOperations.map((operation) => [operation.name, { consentRequired: true }])) } };
}
export function a2UiFunctionResultSurface(result: unknown) {
  const text = typeof result === "string" ? result : JSON.stringify(result ?? null);
  return { surfaceId: "fairu-functions", catalogId: A2UI_CATALOG_ID, components: [{ id: "function-result", component: { id: "function-result", component: "Text", text } }], dataModel: { functionResult: text } };
}
export function a2UiCreateSurface(surfaceId: string) { return { version: A2UI_PROTOCOL_VERSION, createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, sendDataModel: true } }; }
export function a2UiUpdateComponents(surfaceId: string, components: readonly Json[]) { return { version: A2UI_PROTOCOL_VERSION, updateComponents: { surfaceId, components } }; }
export function a2UiUpdateDataModel(surfaceId: string, value: unknown, path = "/") { return { version: A2UI_PROTOCOL_VERSION, updateDataModel: { surfaceId, path, value } }; }
export function a2UiMessages(surface: A2UiSurface) { return [a2UiCreateSurface(surface.surfaceId), a2UiUpdateComponents(surface.surfaceId, surface.components), a2UiUpdateDataModel(surface.surfaceId, surface.dataModel)]; }

export function protocolEvidence() {
  return { packageId: app.appId, appId: app.appId, operationsModule: "operations/fairu.mts", screens: screens.map((screen) => ({ id: screen.id, resourceUri: screen.resourceUri, sameAsAppBody: screen.sameAsAppBody })), operations, screenTools: descriptor.screenTools, mcpTools: descriptor.mcpTools, agUiMappings, a2UiMappings };
}

export default { app, screens, operations, call, protocol, protocolEvidence };
`;

if (process.argv.includes("--write")) {
  mkdirSync(resolve(root, "operations"), { recursive: true });
  writeFileSync(resolve(root, "operations/catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`);
  writeFileSync(resolve(root, "operations/descriptor.json"), `${JSON.stringify(descriptor, null, 2)}\n`);
  writeFileSync(resolve(root, "operations/fairu.mts"), generatedModule);
  console.log(`Generated ${operations.length} Fairu operations (${objects.length} reads, ${actions.length} consent-gated writes, ${functions.length} functions)`);
} else if (process.argv.includes("--check")) {
  for (const [path, expected] of [
    ["operations/catalog.json", `${JSON.stringify(catalog, null, 2)}\n`],
    ["operations/descriptor.json", `${JSON.stringify(descriptor, null, 2)}\n`],
    ["operations/fairu.mts", generatedModule],
  ] as const) {
    if (readFileSync(resolve(root, path), "utf8") !== expected) {
      process.stderr.write(`${path} is out of date; run node operations/generate.mts --write\n`);
      process.exit(1);
    }
  }
  console.log("Fairu operations catalog, descriptor, and module match the OSDK ontology");
} else {
  process.stdout.write(`${JSON.stringify(descriptor, null, 2)}\n`);
}
