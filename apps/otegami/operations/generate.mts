// Generates Otegami's Itonami operations catalog, descriptor, and module from the
// checked-in OSDK ontology. Run with `node operations/generate.mts --write`;
// `--check` verifies the checked-in outputs without touching generated SDKs.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ontology = JSON.parse(readFileSync(resolve(root, "osdk/ontology.json"), "utf8"));
const metadata = JSON.parse(readFileSync(resolve(root, "osdk/ontology-metadata.json"), "utf8"));
const tauri = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));

type Param = { dataType?: { type?: string }; type?: string; required?: boolean; displayName?: string; description?: string; validation?: any };
type ObjectEntry = { apiName: string; key: string; displayName: string; pluralDisplayName: string; primaryKey: string; titleProperty: string; properties: string[] };
type ActionEntry = { apiName: string; key: string; displayName: string; description: string; objectType: string | null; parameters: Record<string, Record<string, unknown>>; required: string[] };
type FunctionEntry = { apiName: string; displayName: string; description: string };

const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const kebab = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase().replaceAll("_", "-");
const jsonSchema = (parameter: Param): Record<string, unknown> => {
  const type = parameter.dataType?.type ?? parameter.type;
  if (type === "integer" || type === "long") return { type: "integer" };
  if (type === "double" || type === "float" || type === "decimal") return { type: "number" };
  if (type === "boolean") return { type: "boolean" };
  if (type === "timestamp" || type === "date") return { type: "string", format: "date-time" };
  if (type === "array" || type === "list") return { type: "array", items: {} };
  if (type === "object" || type === "struct") return { type: "object" };
  const result: Record<string, unknown> = { type: "string" };
  const options = parameter.validation?.defaultValidation?.allowedValues?.options as Array<{ value?: unknown }> | undefined;
  if (Array.isArray(options)) result.enum = options.map((option) => option.value);
  return result;
};

const objects: ObjectEntry[] = Object.entries(ontology.ontology.objectTypes as Record<string, any>)
  .filter(([key]) => metadata.objectTypes?.[key] && !key.includes("."))
  .map(([key, entry]) => {
    const spec = entry.objectType;
    const display = metadata.objectTypes[key]?.objectType ?? {};
    const properties = Object.keys(spec.propertyTypes ?? {});
    const primaryKey = String(spec.primaryKeys?.[0] ?? display.primaryKey ?? "id");
    const titleProperty = ["subject", "title", "name", "displayName", "labelName", "aliasAddress", primaryKey].find((candidate) => properties.includes(candidate)) ?? primaryKey;
    return {
      apiName: spec.apiName ?? key,
      key,
      displayName: display.displayName ?? spec.apiName ?? key,
      pluralDisplayName: display.pluralDisplayName ?? `${display.displayName ?? key}s`,
      primaryKey,
      titleProperty,
      properties,
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const actions: ActionEntry[] = Object.entries(ontology.ontology.actionTypes as Record<string, any>)
  .map(([key, entry]) => {
    const spec = entry.actionType;
    const display = metadata.actionTypes[key] ?? {};
    const parameters = display.parameters ?? {};
    const required = Object.entries(parameters).filter(([, parameter]) => (parameter as Param).required).map(([name]) => name);
    return {
      apiName: spec.metadata?.apiName ?? key,
      key,
      displayName: display.displayName ?? spec.metadata?.displayMetadata?.displayName ?? key,
      description: display.description ?? spec.metadata?.displayMetadata?.description ?? "",
      objectType: display.operations?.find((operation: any) => operation.objectTypeApiName)?.objectTypeApiName ?? null,
      parameters: Object.fromEntries(Object.entries(parameters).map(([name, parameter]) => [name, {
        ...jsonSchema(parameter as Param),
        ...((parameter as Param).description || (parameter as Param).displayName ? { description: (parameter as Param).description || (parameter as Param).displayName } : {}),
      }])),
      required,
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const functions: FunctionEntry[] = Object.entries(ontology.ontology.queryTypes ?? {})
  .map(([apiName, entry]: [string, any]) => ({ apiName, displayName: entry.query?.metadata?.displayName ?? apiName, description: entry.query?.metadata?.description ?? "" }))
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const app = {
  appId: tauri.identifier,
  title: tauri.productName,
  version: tauri.version,
  description: "Otegami mail. Threads, drafts, labels and mail bindings stay on this device; writes require operation-specific consent.",
};
const screen = {
  id: "app",
  title: app.title,
  resourceUri: `ui://${app.appId}/app`,
  mimeType: "text/html;profile=mcp-app",
  displayModes: ["inline", "fullscreen"],
  connectDomains: [] as string[],
  source: "src/App.tsx",
  screenSource: "src/OtegamiScreen.tsx",
  sameAsAppBody: true,
};

const RUNTIME_MANAGED = new Set([
  "egressPermitted", "executionMode", "governanceStatus", "validationDigest",
  "createdAt", "updatedAt", "ontologyVerificationState", "repositoryAnchorId", "canonicalTargetId",
]);
const actionInput = (action: ActionEntry) => {
  const properties = Object.fromEntries(Object.entries(action.parameters).filter(([name]) => !RUNTIME_MANAGED.has(name)));
  const required = action.required.filter((name) => !RUNTIME_MANAGED.has(name));
  return { type: "object", additionalProperties: false, required, properties };
};
const readInput = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 500 } },
};
const objectOperationName = (objectName: string) => `list_${snake(objectName)}`;
const actionOperationName = (actionName: string) => snake(actionName);
const functionOperationName = (functionName: string) => snake(functionName);

const readOperations = objects.map((object) => ({
  name: objectOperationName(object.apiName),
  operationId: objectOperationName(object.apiName),
  title: `${object.displayName} を読む`,
  readOnly: true,
  destructive: false,
  openWorld: false,
  screen: screen.id,
  resourceUri: screen.resourceUri,
  sourceKind: "object" as const,
  sourceApiName: object.apiName,
  input: readInput,
}));
const functionOperations = functions.map((fn) => ({
  name: functionOperationName(fn.apiName),
  operationId: functionOperationName(fn.apiName),
  title: `${fn.displayName} を読む`,
  readOnly: true,
  destructive: false,
  openWorld: false,
  screen: screen.id,
  resourceUri: screen.resourceUri,
  sourceKind: "function" as const,
  sourceApiName: fn.apiName,
  input: readInput,
}));
const screenOperations = [
  { name: "get_state", title: "Otegami の画面が状態を読む", readOnly: true, destructive: false, openWorld: false, visibility: ["app"], screen: screen.id, input: { type: "object", properties: {}, additionalProperties: false } },
  { name: "put_state", title: "Otegami の画面が状態を保存する", readOnly: false, destructive: true, openWorld: false, visibility: ["app"], screen: screen.id, input: { type: "object", properties: { expectedRevision: { type: "integer", minimum: 0 }, data: { type: "object" } }, required: ["expectedRevision", "data"], additionalProperties: false } },
];
const writeOperations = actions.map((action) => ({
  name: actionOperationName(action.apiName),
  operationId: actionOperationName(action.apiName),
  title: action.displayName,
  readOnly: false,
  destructive: /delete|remove|clear|revoke|cancel|archive/.test(action.apiName),
  openWorld: false,
  screen: screen.id,
  resourceUri: screen.resourceUri,
  sourceKind: "action" as const,
  sourceApiName: action.apiName,
  consentRequired: true,
  input: actionInput(action),
}));
const operations = [...readOperations, ...functionOperations, ...writeOperations];

const consentByOperation = Object.fromEntries(actions.map((action) => [actionOperationName(action.apiName), `Otegami の「${action.displayName}」を実行します。この端末のメールデータだけが変わります。`]));
const catalog = {
  schema: "awai.app.operations-catalog.v1",
  appId: app.appId,
  ontology: { rid: ontology.ontology.rid ?? metadata.ontology?.rid, apiName: ontology.ontology.apiName ?? metadata.ontology?.apiName, source: "osdk/ontology.json", metadataSource: "osdk/ontology-metadata.json" },
  objects,
  actions,
  functions,
  toolCount: operations.length,
};
const descriptor = {
  schema: "awai.app.operations.v1",
  appId: app.appId,
  packageId: app.appId,
  prefix: "otegami",
  app,
  screen,
  operationsModule: "operations/otegami.mts",
  catalogPath: "operations/catalog.json",
  bridgeRegistration: {
    file: "packages/itonami-mcp-app/apps.json",
    registry: "packages/itonami-mcp-app/apps.json",
    schema: "itonami.mcp-app.apps.v1",
    entry: { appId: app.appId, prefix: "otegami", operations: "../../apps/otegami/operations/otegami.mts" },
  },
  protocols: {
    mcp: { transport: "stdio", server: "packages/itonami-mcp-app/server.mts", consent: "elicitation-required-for-writes", hostWithoutElicitation: "writes-refused" },
    agUi: { readEvent: "STATE_SNAPSHOT", actionEvent: "ACTION_REQUEST" },
    a2ui: { objects: "List", actions: "Button", functions: "Text" },
  },
  operations,
  screenTools: screenOperations,
  mcpTools: operations.map((operation) => ({
    toolName: `otegami_${operation.name}`,
    operationId: operation.operationId,
    sourceKind: operation.sourceKind,
    sourceApiName: operation.sourceApiName,
    readOnly: operation.readOnly,
    destructive: operation.destructive,
    openWorld: operation.openWorld,
    consentRequired: !operation.readOnly,
    resourceUri: screen.resourceUri,
    screenId: screen.id,
    inputSchema: operation.input,
    mappingStatus: "implemented",
    evidencePath: "operations/otegami.mts",
  })),
  agUiMappings: [
    ...objects.map((object) => ({
      mappingId: `${app.appId}:ag-ui:${objectOperationName(object.apiName)}:state`,
      packageId: app.appId,
      operationId: objectOperationName(object.apiName),
      eventName: "STATE_SNAPSHOT",
      stateField: `otegami.${objectOperationName(object.apiName)}`,
      actionName: "",
      sourceKind: "object",
      sourceApiName: object.apiName,
      direction: "state",
      payloadSchema: JSON.stringify({ type: "array", items: { type: "object" }, description: `${object.apiName} collection` }),
      mappingStatus: "implemented",
      evidencePath: "operations/otegami.mts",
    })),
    ...functions.map((fn) => ({
      mappingId: `${app.appId}:ag-ui:${functionOperationName(fn.apiName)}:state`,
      packageId: app.appId,
      operationId: functionOperationName(fn.apiName),
      eventName: "STATE_SNAPSHOT",
      stateField: `otegami.${functionOperationName(fn.apiName)}`,
      actionName: "",
      sourceKind: "function",
      sourceApiName: fn.apiName,
      direction: "output",
      payloadSchema: JSON.stringify({ type: "object", description: `${fn.apiName} result` }),
      mappingStatus: "implemented",
      evidencePath: "operations/otegami.mts",
    })),
    ...actions.map((action) => ({
      mappingId: `${app.appId}:ag-ui:${actionOperationName(action.apiName)}:action`,
      packageId: app.appId,
      operationId: actionOperationName(action.apiName),
      eventName: "ACTION_REQUEST",
      stateField: "",
      actionName: `otegami_${actionOperationName(action.apiName)}`,
      sourceKind: "action",
      sourceApiName: action.apiName,
      direction: "action",
      payloadSchema: JSON.stringify(actionInput(action)),
      mappingStatus: "implemented",
      evidencePath: "operations/otegami.mts",
    })),
  ],
  a2UiMappings: [
    ...objects.map((object) => ({
      mappingId: `${app.appId}:a2ui:${objectOperationName(object.apiName)}:List`,
      packageId: app.appId,
      operationId: objectOperationName(object.apiName),
      surfaceId: `otegami-${kebab(object.apiName)}`,
      componentType: "List",
      dataField: `otegami.${objectOperationName(object.apiName)}`,
      actionName: "",
      sourceKind: "object",
      sourceApiName: object.apiName,
      payloadSchema: JSON.stringify({ type: "array", items: { type: "object" } }),
      mappingStatus: "implemented",
      evidencePath: "operations/otegami.mts",
    })),
    ...functions.map((fn) => ({
      mappingId: `${app.appId}:a2ui:${functionOperationName(fn.apiName)}:Text`,
      packageId: app.appId,
      operationId: functionOperationName(fn.apiName),
      surfaceId: "otegami-functions",
      componentType: "Text",
      dataField: `otegami.${functionOperationName(fn.apiName)}`,
      actionName: "",
      sourceKind: "function",
      sourceApiName: fn.apiName,
      payloadSchema: JSON.stringify({ type: "string", description: `${fn.apiName} result` }),
      mappingStatus: "implemented",
      evidencePath: "operations/otegami.mts",
    })),
    ...actions.map((action) => ({
      mappingId: `${app.appId}:a2ui:${actionOperationName(action.apiName)}:Button`,
      packageId: app.appId,
      operationId: actionOperationName(action.apiName),
      surfaceId: "otegami-actions",
      componentType: "Button",
      dataField: `otegami.${actionOperationName(action.apiName)}`,
      actionName: `otegami_${actionOperationName(action.apiName)}`,
      sourceKind: "action",
      sourceApiName: action.apiName,
      payloadSchema: JSON.stringify(actionInput(action)),
      mappingStatus: "implemented",
      evidencePath: "operations/otegami.mts",
    })),
  ],
  catalog: { source: "osdk/ontology.json", metadataSource: "osdk/ontology-metadata.json", objects: objects.map((object) => object.apiName), actions: actions.map((action) => action.apiName), functions: functions.map((fn) => fn.apiName), toolCount: operations.length },
};

const moduleSource = `// Otegami's operations for the single Itonami MCP app (AWAI-4388/4389, item 1380).
// Generated by operations/generate.mts from osdk/ontology.json and osdk/ontology-metadata.json.
// The app keeps the same generated OSDK ontology and on-device runtime; the Itonami host
// supplies operation-specific consent before every write and refuses writes when it cannot ask.
import descriptor from "./descriptor.json" with { type: "json" };
import catalogData from "./catalog.json" with { type: "json" };
import { buildScreen } from "./screen.mts";
import { LocalOsdkEngine } from "../src/osdk/generatedEngine.ts";

type Json = Record<string, unknown>;
export const app = descriptor.app;
export const APP = { ...app, screenId: descriptor.screen.id, resourceUri: descriptor.screen.resourceUri } as const;
export const objectCatalog = Object.freeze(catalogData.objects);
export const screens = [{ ...descriptor.screen, html: () => buildScreen("mcp") }];
const consent: Record<string, string> = ${JSON.stringify(consentByOperation, null, 2)};
const consentOperations = descriptor.operations.map((operation) => ({
  ...operation,
  ...(operation.name in consent ? { consent: (_args: Json) => consent[operation.name] } : {}),
}));
const stateOperations = descriptor.screenTools.map((operation: any) => ({
  ...operation,
  ...(operation.name === "put_state" ? { consent: (_args: Json) => "Otegami の画面の状態を保存します。この端末のメールデータだけが変わります。" } : {}),
}));
export const operations = Object.freeze([...consentOperations, ...stateOperations]);
export const protocol = { schema: "awai.app.operations-protocol.v1", appId: app.appId, operationsModule: "operations/otegami.mts", descriptorPath: "operations/descriptor.json", screenId: descriptor.screen.id, resourceUri: descriptor.screen.resourceUri, mcp: { transport: "stdio", serverModule: "packages/itonami-mcp-app/server.mts", tools: descriptor.mcpTools }, agUi: descriptor.agUiMappings, a2ui: descriptor.a2UiMappings };
export const catalog = Object.freeze({ packageId: app.appId, objects: Object.freeze([...descriptor.catalog.objects]), actions: Object.freeze([...descriptor.catalog.actions]), functions: Object.freeze([...descriptor.catalog.functions]) });

let engine = new LocalOsdkEngine({ storageKey: "network.awai.otegami.mcp.v1" });
const HOST_SCHEMA = "awai.shell.host.v1";
const RUNTIME_MANAGED = new Set(["egressPermitted", "executionMode", "governanceStatus", "validationDigest", "createdAt", "updatedAt", "ontologyVerificationState", "repositoryAnchorId", "canonicalTargetId"]);
const snakeAction = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const readObject = (objectName: string, args: Json = {}) => {
  const object = descriptor.catalog.objects.find((candidate: string) => candidate === objectName);
  if (!object) throw new Error("unknown object " + objectName);
  const limit = Math.max(1, Math.min(500, Number(args.limit ?? 200) || 200));
  let rows = engine.runtime.list(objectName);
  if (typeof args.id === "string" && args.id) rows = rows.filter((row) => String(row.__primaryKey ?? "") === args.id);
  return { text: objectName + ": " + rows.length + " 件", structured: { objectType: objectName, count: rows.length, items: rows.slice(0, limit) } };
};
const readState = () => ({ schema: HOST_SCHEMA, revision: 0, data: { schema: "awai.ontology.snapshot.v1", objects: Object.fromEntries(descriptor.catalog.objects.map((objectName: string) => [objectName, engine.runtime.list(objectName)])) } });
const putState = (args: Json) => {
  const expectedRevision = Number(args.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== 0) throw Object.assign(new Error("state-conflict"), { code: "state-conflict" });
  const data = args.data as Json | null;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Object.assign(new Error("state-invalid"), { code: "state-invalid" });
  const objects = data.objects as Json | undefined;
  if (objects && typeof objects === "object" && !Array.isArray(objects)) {
    const storage = { getItem: () => JSON.stringify(data), setItem: () => {} };
    engine = new LocalOsdkEngine({ storage, storageKey: "network.awai.otegami.mcp.v1" });
  }
  return { text: "state saved", structured: readState() };
};
const actionParams = (apiName: string, args: Json, now = new Date().toISOString()) => {
  const params: Json = { ...args };
  for (const key of RUNTIME_MANAGED) delete params[key];
  params.egressPermitted = false;
  params.executionMode = "VALIDATE_AND_EXECUTE";
  params.governanceStatus = "recorded";
  params.validationDigest = "governed";
  params.createdAt = String(args.createdAt ?? now);
  params.updatedAt = String(args.updatedAt ?? now);
  if (apiName === "archive-mail-thread") { params.status = String(args.status ?? "archived"); params.subject = String(args.subject ?? params.threadId ?? ""); params.messageCount = Number(args.messageCount ?? 0); params.lastActivityAt = String(args.lastActivityAt ?? now); }
  if (apiName === "create-mail-draft") { params.recipientAddress = String(args.recipientAddress ?? ""); params.bodyPreview = String(args.bodyPreview ?? ""); params.hasAttachment = args.hasAttachment === true; params.threadId = args.threadId ?? null; }
  if (apiName === "create-mail-label") { params.labelName = String(args.labelName ?? ""); params.colorHex = String(args.colorHex ?? "#1e50a2"); params.isSystemLabel = args.isSystemLabel === true; params.threadId = args.threadId ?? null; }
  if (apiName === "bind-route-rule-to-component") { params.componentName = String(args.componentName ?? ""); params.wasmModulePath = String(args.wasmModulePath ?? ""); params.isActive = args.isActive !== false; params.boundAt = String(args.boundAt ?? now); params.ruleId = String(args.ruleId ?? ""); }
  if (apiName === "create-mail-route-rule") { params.nsidPrefix = String(args.nsidPrefix ?? ""); params.routeDecision = String(args.routeDecision ?? "dispatcher"); params.failClosed = args.failClosed !== false; }
  if (apiName === "record-otehon-verification-run") { params.operationStatus = String(args.operationStatus ?? "passed"); params.durationSeconds = Number(args.durationSeconds ?? 0); params.checksExecuted = Number(args.checksExecuted ?? 0); params.startedAt = String(args.startedAt ?? now); params.bindingId = String(args.bindingId ?? ""); }
  return params;
};
const applyAction = (name: string, args: Json, consentGranted: boolean) => {
  const operation = descriptor.operations.find((candidate: any) => candidate.name === name && !candidate.readOnly);
  if (!operation) return { ok: false as const, code: "unknown-operation" };
  if (!consentGranted) return { ok: false as const, code: "consent-required" };
  const actionName = String(operation.sourceApiName);
  if (!descriptor.catalog.actions.includes(actionName)) return { ok: false as const, code: "unknown-action" };
  const params = actionParams(actionName, args);
  const validation = engine.applyAction(actionName, { ...params, executionMode: "VALIDATE_ONLY" }, "VALIDATE_ONLY");
  if (!validation.ok) return { ok: false as const, code: "validation-failed" };
  const executed = engine.applyAction(actionName, { ...params, executionMode: "VALIDATE_AND_EXECUTE" }, "VALIDATE_AND_EXECUTE");
  return executed.ok ? { ok: true as const, action: actionName, params } : { ok: false as const, code: "action-failed" };
};
export function applyOperation(name: string, args: Json = {}, options: { consent?: boolean } = {}) {
  const operation = descriptor.operations.find((candidate: any) => candidate.name === name);
  if (!operation) return { ok: false as const, code: "unknown-operation" };
  if (operation.readOnly) return { ok: true as const, records: operation.sourceKind === "function" ? [] : engine.runtime.list(operation.sourceApiName) };
  return applyAction(name, args, options.consent === true);
}
export function call(name: string, args: Json = {}) {
  if (name === "get_state") return { text: "state", structured: readState() };
  if (name === "put_state") return putState(args);
  const operation = descriptor.operations.find((candidate: any) => candidate.name === name);
  if (!operation) throw Object.assign(new Error("unknown operation " + name), { code: "unknown-operation" });
  if (operation.readOnly) return readObject(operation.sourceApiName, args);
  const result = applyAction(name, args, true);
  if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
  return { text: operation.title + " を実行しました", structured: { action: result.action, result } };
}
export const AG_UI_PROTOCOL_VERSION = "1.0";
export const A2UI_PROTOCOL_VERSION = "1.0";
export const A2UI_BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
export const agUiMappings = descriptor.agUiMappings;
export const a2UiMappings = descriptor.a2UiMappings;
export function agUiStateSnapshot(state: Json, options: { threadId?: string; runId?: string; now?: () => Date } = {}) { return { type: "STATE_SNAPSHOT", name: "STATE_SNAPSHOT", threadId: options.threadId ?? "otegami-local", runId: options.runId ?? "otegami-local", timestamp: (options.now?.() ?? new Date()).toISOString(), state }; }
export function agUiActionRequest(operation: string, args: Json, options: { threadId?: string; runId?: string; now?: () => Date } = {}) { return { type: "ACTION_REQUEST", name: "ACTION_REQUEST", threadId: options.threadId ?? "otegami-local", runId: options.runId ?? "otegami-local", timestamp: (options.now?.() ?? new Date()).toISOString(), action: { name: operation, arguments: args } }; }
export function a2UiObjectsSurface(objectName: string, rows: readonly Json[]) { const surfaceId = "otegami-" + objectName.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase(); return { surfaceId, catalogId: A2UI_BASIC_CATALOG_ID, components: [{ id: "root", component: { id: "root", component: "List", children: { componentId: "object-row", path: "/" + objectName }, direction: "vertical" } }, { id: "object-row", component: { id: "object-row", component: "Text", text: { path: objectName } } }], dataModel: { [objectName]: rows } }; }
export function a2UiActionsSurface() { const actionOperations = descriptor.operations.filter((operation: any) => !operation.readOnly); return { surfaceId: "otegami-actions", catalogId: A2UI_BASIC_CATALOG_ID, components: [{ id: "root", component: { id: "root", component: "Row", children: { componentId: "otegami-action-buttons", path: "/actions" } } }, ...actionOperations.flatMap((operation: any) => { const id = operation.name.replaceAll("_", "-"); return [{ id, component: { id, component: "Button", child: id + "-label", action: { event: { name: operation.name, context: { operation: operation.name } } } } }, { id: id + "-label", component: { id: id + "-label", component: "Text", text: operation.title } }]; })], dataModel: { actions: Object.fromEntries(actionOperations.map((operation: any) => [operation.name, { consentRequired: true }])) } }; }
export function a2UiFunctionResultSurface(result: unknown) { const text = typeof result === "string" ? result : JSON.stringify(result ?? null); return { surfaceId: "otegami-functions", catalogId: A2UI_BASIC_CATALOG_ID, components: [{ id: "function-result", component: { id: "function-result", component: "Text", text } }], dataModel: { functionResult: text } }; }
export function a2UiMessages(surface: any) { return [{ version: A2UI_PROTOCOL_VERSION, createSurface: { surfaceId: surface.surfaceId, catalogId: A2UI_BASIC_CATALOG_ID, sendDataModel: true } }, { version: A2UI_PROTOCOL_VERSION, updateComponents: { surfaceId: surface.surfaceId, components: surface.components } }, { version: A2UI_PROTOCOL_VERSION, updateDataModel: { surfaceId: surface.surfaceId, path: "/", value: surface.dataModel } }]; }
export function protocolEvidence() { return { packageId: app.appId, appId: app.appId, operationsModule: "operations/otegami.mts", descriptorPath: "operations/descriptor.json", screens: screens.map((screen) => ({ id: screen.id, resourceUri: screen.resourceUri, sameAsAppBody: screen.sameAsAppBody })), operations, mcpTools: descriptor.mcpTools, agUiMappings, a2UiMappings }; }
export default { app, screens, operations, call, protocol, protocolEvidence };
`;

if (process.argv.includes("--write")) {
  writeFileSync(resolve(root, "operations/catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`);
  writeFileSync(resolve(root, "operations/descriptor.json"), `${JSON.stringify(descriptor, null, 2)}\n`);
  writeFileSync(resolve(root, "operations/otegami.mts"), moduleSource);
  console.log(`Generated ${operations.length} Otegami operations (${readOperations.length} reads, ${writeOperations.length} consent-gated writes)`);
} else if (process.argv.includes("--check")) {
  for (const [name, value] of [["catalog.json", `${JSON.stringify(catalog, null, 2)}\n`], ["descriptor.json", `${JSON.stringify(descriptor, null, 2)}\n`], ["otegami.mts", moduleSource]]) {
    const current = readFileSync(resolve(root, "operations", name), "utf8");
    if (current !== value) { console.error(`operations/${name} is out of date; run node operations/generate.mts --write`); process.exit(1); }
  }
  console.log("Otegami operations catalog, descriptor, and module match the OSDK ontology");
} else {
  process.stdout.write(JSON.stringify(descriptor, null, 2) + "\n");
}
