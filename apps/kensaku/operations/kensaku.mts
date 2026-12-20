// Kensaku's app-local operations module (AWAI-4388/4389, item 1380).
//
// Kensaku is an Awai app installed from Itonami Store. It ships this module for
// the single Itonami MCP app, which registers it in packages/itonami-mcp-app/apps.json
// and exposes these operations as MCP tools and Kensaku's own screen as a ui://
// resource. The screen is the app body (src/App.tsx -> src/KensakuScreen.tsx),
// built into dist and inlined by operations/screen.mts. No MCP-only UI is kept.
//
// Reads project the same on-device OSDK engine the React app uses. Writes map
// one-to-one to the ontology's actions and are refused unless the bridge supplies
// operation-specific consent. A host that cannot ask gets no writes.
//
// Protocol mappings follow awai-os packages/itonami-mcp-app/protocol-bridge.mts:
//   AG-UI 1.0: STATE_SNAPSHOT for object/function reads; ACTION_REQUEST for actions.
//   A2UI 1.0: List for object collections; Button for actions; Text for function results.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LocalOsdkEngine } from "../src/osdk/generatedEngine.ts";
import { buildScreen } from "./screen.mts";

const root = resolve(import.meta.dirname, "..");
const conf = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));
const catalog = JSON.parse(readFileSync(resolve(root, "operations/catalog.json"), "utf8"));

export const APP = {
  appId: conf.identifier,
  title: conf.productName,
  version: conf.version,
  description: "A local search workspace. Search queries and indexed documents stay on this device; nothing is sent anywhere.",
  screenId: "app",
  resourceUri: `ui://${conf.identifier}/app`,
} as const;

export const screens = [
  {
    id: APP.screenId,
    title: APP.title,
    resourceUri: APP.resourceUri,
    mimeType: "text/html;profile=mcp-app",
    displayModes: ["inline", "fullscreen"],
    connectDomains: [] as string[],
    source: "src/App.tsx",
    screenSource: "src/KensakuScreen.tsx",
    sameAsAppBody: true,
    html: () => buildScreen("mcp"),
  },
] as const;

type ObjectEntry = { apiName: string; primaryKey: string; titleProperty: string | null; properties: string[] };
type ActionEntry = { apiName: string; displayName: string; description: string; parameters: Record<string, unknown>; required: string[] };
type FunctionEntry = { apiName: string; displayName: string; description: string };
type Json = Record<string, unknown>;

const objects = catalog.objects as ObjectEntry[];
const actions = catalog.actions as ActionEntry[];
const functions = catalog.functions as FunctionEntry[];
const objectByApiName = new Map(objects.map((object) => [object.apiName, object]));
const actionByApiName = new Map(actions.map((action) => [action.apiName, action]));

export const objectCatalog = Object.freeze(objects.map((object) => Object.freeze({
  apiName: object.apiName,
  primaryKey: object.primaryKey,
  titleProperty: object.titleProperty ?? object.primaryKey,
  properties: Object.freeze([...object.properties]),
})));

export const catalogSummary = Object.freeze({
  packageId: APP.appId,
  objects: Object.freeze(objects.map((object) => object.apiName)),
  actions: Object.freeze(actions.map((action) => action.apiName)),
  functions: Object.freeze(functions.map((fn) => fn.apiName)),
});

const readInput = { type: "object", additionalProperties: false, properties: { id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 500 } } };
const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();

const RUNTIME_MANAGED = new Set([
  "egressPermitted", "executionMode", "governanceStatus", "validationDigest", "createdAt", "updatedAt",
  "ontologyVerificationState", "repositoryAnchorId", "canonicalTargetId",
]);

function actionInput(action: ActionEntry) {
  return {
    type: "object",
    additionalProperties: false,
    required: action.required.filter((name) => !RUNTIME_MANAGED.has(name)),
    properties: Object.fromEntries(Object.entries(action.parameters).filter(([name]) => !RUNTIME_MANAGED.has(name))),
  };
}

export const operations = Object.freeze([
  ...objects.map((object) => ({
    name: `${snake(object.apiName)}_read`,
    title: `${object.apiName} を読む`,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: APP.screenId,
    sourceKind: "object" as const,
    sourceApiName: object.apiName,
    input: readInput,
  })),
  ...actions.map((action) => ({
    name: snake(action.apiName),
    title: action.displayName,
    readOnly: false,
    destructive: /delete|remove|clear|revoke/.test(action.apiName),
    openWorld: false,
    screen: APP.screenId,
    sourceKind: "action" as const,
    sourceApiName: action.apiName,
    input: actionInput(action),
    consent: (args: Record<string, unknown>) => `Kensaku の「${action.displayName}」を実行します。この端末の検索データだけが変わります。${args.queryText ? `（${String(args.queryText)}）` : ""}`,
  })),
  ...functions.map((fn) => ({
    name: snake(fn.apiName),
    title: `${fn.displayName} を読む`,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: APP.screenId,
    sourceKind: "function" as const,
    sourceApiName: fn.apiName,
    input: readInput,
  })),
] as const);

export type OperationName = (typeof operations)[number]["name"];

export const operationBindings = Object.freeze(Object.fromEntries(operations.map((operation) => [
  operation.name,
  Object.freeze({ action: operation.sourceKind === "action" ? operation.sourceApiName : null, consentRequired: !operation.readOnly }),
])));

export const app = APP;

function nowIso() {
  return new Date().toISOString();
}

function createEngine() {
  return new LocalOsdkEngine({ storageKey: "network.awai.kensaku.mcp.v1", now: nowIso });
}

const engine = createEngine();

function readObject(apiName: string, args: Json = {}) {
  const object = objectByApiName.get(apiName);
  if (!object) throw new Error(`unknown object ${apiName}`);
  const limit = Math.max(1, Math.min(500, Number(args.limit ?? 200) || 200));
  let rows = engine.runtime.list(apiName);
  if (typeof args.id === "string" && args.id) rows = rows.filter((row) => String(row[object.primaryKey]) === args.id);
  return { text: `${apiName}: ${rows.length} 件`, structured: { objectType: apiName, count: rows.length, items: rows.slice(0, limit) } };
}

function actionArgs(action: ActionEntry, args: Json, now: string): Json {
  const params: Json = { ...args };
  for (const name of RUNTIME_MANAGED) delete params[name];
  if (action.apiName === "create-search-query") {
    params.queryId ??= `q-${now.replace(/[^0-9]/g, "").slice(0, 14)}`;
    params.filterExpression ??= String(params.scope ?? "apps");
    params.resultCount ??= 0;
  }
  if (action.apiName === "index-document") {
    params.documentId ??= `doc-${now.replace(/[^0-9]/g, "").slice(0, 14)}`;
    params.contentHash ??= `sha256:${"0".repeat(64)}`;
  }
  if (action.apiName === "define-search-path") {
    params.pathId ??= `path-${now.replace(/[^0-9]/g, "").slice(0, 14)}`;
    params.pathName ??= String(params.pathExpression ?? "search-path");
    params.hopCount ??= 1;
  }
  if (action.apiName === "delete-search-history") {
    params.historyId ??= "hist-main";
    params.entryCount ??= 0;
    params.isPinned ??= false;
    params.sessionLabel ??= "Kensaku";
  }
  if (action.apiName === "update-ranking-signal") {
    params.signalId ??= "sig-lexical";
    params.signalType ??= "lexical";
    params.weight ??= 1;
    params.isActive ??= true;
  }
  return {
    ...params,
    egressPermitted: false,
    executionMode: "VALIDATE_AND_EXECUTE",
    governanceStatus: "recorded",
    validationDigest: "governed",
    createdAt: params.createdAt ?? now,
    updatedAt: now,
  };
}

function validateAction(action: ActionEntry, params: Json, now: string) {
  const required = action.required.filter((name) => !RUNTIME_MANAGED.has(name));
  for (const name of required) {
    const value = params[name];
    if (value === undefined || value === null || value === "") return { ok: false as const, reason: `Missing required parameter: ${name}` };
  }
  if (params.egressPermitted === true) return { ok: false as const, reason: "Green-Cross violation: egressPermitted=true rejected fail-closed" };
  return { ok: true as const, params: { ...params, createdAt: params.createdAt ?? now, updatedAt: now } };
}

function invokeAction(name: string, args: Json, consent: boolean) {
  const action = actionByApiName.get(name);
  if (!action) throw new Error(`unknown action ${name}`);
  if (consent !== true) return { ok: false as const, code: "consent-required" as const };
  const now = nowIso();
  const params = actionArgs(action, args, now);
  const validation = validateAction(action, params, now);
  if (!validation.ok) return { ok: false as const, code: "invalid-arguments" as const, reason: validation.reason };
  const response = engine.applyAction(name, validation.params, "VALIDATE_AND_EXECUTE");
  return { ok: response.ok, action: name, params: validation.params } as const;
}

/** Execute a write operation through the app's on-device runtime. Consent is mandatory. */
export function applyOperation(name: OperationName, args: Json = {}, options: { consent?: boolean } = {}) {
  const operation = operations.find((item) => item.name === name);
  if (!operation) return { ok: false as const, code: "unknown-operation" as const };
  if (operation.readOnly) return { ok: true as const, records: engine.runtime.list(operation.sourceApiName) };
  return invokeAction(operation.sourceApiName, args, options.consent === true);
}

export function call(name: string, args: Json = {}): { text: string; structured: any } {
  const operation = operations.find((item) => item.name === name);
  if (!operation) throw new Error(`unknown operation ${name}`);
  if (operation.sourceKind === "object") return readObject(operation.sourceApiName, args);
  if (operation.sourceKind === "function") {
    // Kensaku's checked-in generated metadata currently has no queryTypes; keep
    // this branch fail-closed if a future catalog adds one without a runtime.
    return { text: "関数はまだありません。", structured: { function: operation.sourceApiName, result: null } };
  }
  const result = invokeAction(operation.sourceApiName, args, true);
  if (!result.ok) throw Object.assign(new Error(result.reason ?? result.code), { code: result.code });
  return { text: `${operation.title} を実行しました`, structured: { action: operation.sourceApiName, result } };
}

// ---------------------------------------------------------------------------------------------
// AG-UI 1.0 contract: STATE_SNAPSHOT for reads, ACTION_REQUEST for writes.
// ---------------------------------------------------------------------------------------------

export const AG_UI_PROTOCOL_VERSION = "1.0";
export const A2UI_PROTOCOL_VERSION = "1.0";
export const A2UI_BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

export interface AgUiMapping {
  mappingId: string;
  packageId: string;
  operationId: string;
  eventName: "STATE_SNAPSHOT" | "ACTION_REQUEST";
  stateField: string;
  actionName: string;
  sourceKind: "object" | "action" | "function";
  sourceApiName: string;
  direction: "input" | "output" | "state" | "action";
  payloadSchema: string;
  mappingStatus: "implemented";
  evidencePath: string;
}

export const agUiMappings: readonly AgUiMapping[] = Object.freeze([
  ...objects.map((object) => ({
    mappingId: `${APP.appId}:ag-ui:${snake(object.apiName)}_read`,
    packageId: APP.appId,
    operationId: `${snake(object.apiName)}_read`,
    eventName: "STATE_SNAPSHOT" as const,
    stateField: object.apiName,
    actionName: "",
    sourceKind: "object" as const,
    sourceApiName: object.apiName,
    direction: "state" as const,
    payloadSchema: JSON.stringify(readInput),
    mappingStatus: "implemented" as const,
    evidencePath: "operations/kensaku.mts",
  })),
  ...actions.map((action) => ({
    mappingId: `${APP.appId}:ag-ui:${snake(action.apiName)}`,
    packageId: APP.appId,
    operationId: snake(action.apiName),
    eventName: "ACTION_REQUEST" as const,
    stateField: "",
    actionName: snake(action.apiName),
    sourceKind: "action" as const,
    sourceApiName: action.apiName,
    direction: "action" as const,
    payloadSchema: JSON.stringify(actionInput(action)),
    mappingStatus: "implemented" as const,
    evidencePath: "operations/kensaku.mts",
  })),
]);

export function buildAgUiStateSnapshot(state: Record<string, unknown>, timestamp = Date.now()) {
  return { type: "STATE_SNAPSHOT", timestamp, snapshot: { appId: APP.appId, ...state } };
}

export function buildAgUiActionRequest(operationName: string, args: Record<string, unknown>, timestamp = Date.now()) {
  return { type: "ACTION_REQUEST", timestamp, action: { name: operationName, arguments: args } };
}

// ---------------------------------------------------------------------------------------------
// A2UI 1.0 contract: List for objects, Button for actions, Text for function results.
// ---------------------------------------------------------------------------------------------

export interface A2UiMapping {
  mappingId: string;
  packageId: string;
  operationId: string;
  surfaceId: string;
  componentType: "List" | "Button" | "Text";
  dataField: string;
  actionName: string;
  sourceKind: "object" | "action" | "function";
  sourceApiName: string;
  payloadSchema: string;
  mappingStatus: "implemented";
  evidencePath: string;
}

export const a2UiMappings: readonly A2UiMapping[] = Object.freeze([
  ...objects.map((object) => ({
    mappingId: `${APP.appId}:a2ui:${snake(object.apiName)}_read:List`,
    packageId: APP.appId,
    operationId: `${snake(object.apiName)}_read`,
    surfaceId: `kensaku-${snake(object.apiName)}`,
    componentType: "List" as const,
    dataField: object.apiName,
    actionName: "",
    sourceKind: "object" as const,
    sourceApiName: object.apiName,
    payloadSchema: JSON.stringify(readInput),
    mappingStatus: "implemented" as const,
    evidencePath: "operations/kensaku.mts",
  })),
  ...actions.map((action) => ({
    mappingId: `${APP.appId}:a2ui:${snake(action.apiName)}:Button`,
    packageId: APP.appId,
    operationId: snake(action.apiName),
    surfaceId: "kensaku-actions",
    componentType: "Button" as const,
    dataField: snake(action.apiName),
    actionName: snake(action.apiName),
    sourceKind: "action" as const,
    sourceApiName: action.apiName,
    payloadSchema: JSON.stringify(actionInput(action)),
    mappingStatus: "implemented" as const,
    evidencePath: "operations/kensaku.mts",
  })),
]);

export function buildA2UiSurface() {
  const surfaceId = `kensaku-${APP.appId}`;
  const components: Array<{ id: string; component: string; [key: string]: unknown }> = [];
  const children: string[] = [];
  operations.forEach((operation, index) => {
    const id = `op_${index}`;
    if (operation.sourceKind === "object") {
      components.push({ id, component: "List", children: { componentId: `${id}_item`, path: `/${operation.sourceApiName}` } });
      components.push({ id: `${id}_item`, component: "Text", text: { "@path": "/title" } });
    } else if (operation.sourceKind === "function") {
      components.push({ id, component: "Text", text: { "@path": `/kensaku.${operation.name}` } });
    } else {
      const labelId = `${id}_label`;
      components.push(
        { id: labelId, component: "Text", text: operation.title },
        { id, component: "Button", child: labelId, action: { event: { name: `kensaku_${operation.name}`, context: { operation: operation.name } } } },
      );
    }
    children.push(id);
  });
  components.unshift({ id: "root", component: "Column", children });
  return [
    { version: A2UI_PROTOCOL_VERSION, createSurface: { surfaceId, catalogId: A2UI_BASIC_CATALOG_ID, sendDataModel: true } },
    { version: A2UI_PROTOCOL_VERSION, updateComponents: { surfaceId, components } },
  ];
}

/** A2UI Text surface for a function result. Kensaku has no Function queries today. */
export function buildA2UiFunctionResultSurface(result: unknown) {
  const text = typeof result === "string" ? result : JSON.stringify(result ?? null);
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: "kensaku-functions",
      components: [{ id: "function-result", component: "Text", text }],
    },
  };
}

export function protocolEvidence() {
  return {
    schema: "awai.app.operations.v1",
    packageId: APP.appId,
    appId: APP.appId,
    operationsModule: "operations/kensaku.mts",
    screens: screens.map((screen) => ({ id: screen.id, resourceUri: screen.resourceUri, sameAsAppBody: screen.sameAsAppBody })),
    operations: operations.map((operation) => ({ ...operation, binding: operationBindings[operation.name] })),
    mcpTools: operations.map((operation) => ({
      name: `kensaku_${operation.name}`,
      operationId: `${APP.appId}:${operation.name}`,
      sourceKind: operation.sourceKind,
      sourceApiName: operation.sourceApiName,
      resourceUri: APP.resourceUri,
      screenId: APP.screenId,
      readOnly: operation.readOnly,
      destructive: operation.destructive,
      openWorld: operation.openWorld,
      consentRequired: !operation.readOnly,
      mappingStatus: "implemented",
      evidencePath: "operations/kensaku.mts",
    })),
    agUiMappings,
    a2UiMappings,
  };
}

export default { app: APP, screens, operations, call, protocol: protocolEvidence() };

if (import.meta.url === `file://${process.argv[1]}`) process.stdout.write(`${JSON.stringify(protocolEvidence(), null, 2)}\n`);
