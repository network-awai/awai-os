// Generates Burauza's Itonami operations contract from the compiled app ontology catalog.
// Run with `node operations/generate.mts` after changing osdk/ontology.json.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ontology = JSON.parse(readFileSync(resolve(root, "osdk/ontology.json"), "utf8"));
const metadata = JSON.parse(readFileSync(resolve(root, "osdk/ontology-metadata.json"), "utf8"));
const tauri = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));

const objects = Object.keys(ontology.ontology.objectTypes).filter((name) => metadata.objectTypes[name]);
const actions = Object.keys(ontology.ontology.actionTypes);
const functions: string[] = [];
const appId = tauri.identifier as string;
const screen = { id: "app", title: tauri.productName as string, displayModes: ["inline", "fullscreen"], connectDomains: [] as string[] };
const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const kebab = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
const operationName = (objectName: string) => `list_${kebab(objectName)}`;
const actionOperationName = (actionName: string) => snake(actionName);

const inputSchema = (actionName: string) => {
  const meta = metadata.actionTypes[actionName];
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [name, parameter] of Object.entries(meta.parameters) as Array<[string, any]>) {
    const type = parameter.dataType.type;
    if (type === "timestamp") properties[name] = { type: "string", format: "date-time" };
    else if (type === "integer" || type === "long") properties[name] = { type: "integer" };
    else if (type === "double" || type === "float") properties[name] = { type: "number" };
    else if (type === "boolean") properties[name] = { type: "boolean" };
    else properties[name] = { type: "string" };
    const options = parameter.validation?.defaultValidation?.allowedValues?.options as Array<{ value: unknown }> | undefined;
    if (options) (properties[name] as Record<string, unknown>).enum = options.map((entry) => entry.value);
    if (parameter.required) required.push(name);
  }
  return { type: "object", properties, required, additionalProperties: false };
};

const operations = [
  ...objects.map((objectName) => ({
    name: operationName(objectName),
    title: `${objectName} を読む`,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: screen.id,
    input: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 500 } }, additionalProperties: false },
  })),
  ...actions.map((actionName) => ({
    name: actionOperationName(actionName),
    title: metadata.actionTypes[actionName].displayName ?? actionName,
    readOnly: false,
    destructive: actionName === "clear-browsing-history" || actionName === "cancel-download",
    openWorld: false,
    screen: screen.id,
    input: inputSchema(actionName),
    consent: `Burauza の ${actionName} を実行します。この端末のブラウザ記録だけが変わります。`,
  })),
];

const descriptor = {
  schema: "awai.app.operations.v1",
  appId,
  packageId: appId,
  app: {
    appId,
    title: tauri.productName,
    version: tauri.version,
    description: "Burauza browser workspace. Tabs, bookmarks, history and downloads stay on this device.",
  },
  screen,
  operationsModule: "operations/burauza.mts",
  bridgeRegistration: {
    registry: "packages/itonami-mcp-app/apps.json",
    appId,
    prefix: "burauza",
    operations: "../../apps/burauza/operations/burauza.mts",
  },
  operations: operations.map((operation) => Object.fromEntries(Object.entries(operation).filter(([key]) => key !== "consent"))),
  screenTools: [
    { name: "get_state", title: "Burauza の画面が状態を読む", readOnly: true, destructive: false, openWorld: false, visibility: ["app"], screen: screen.id },
    { name: "put_state", title: "Burauza の画面が状態を保存する", readOnly: false, destructive: true, openWorld: false, visibility: ["app"], screen: screen.id },
  ],
  mcpTools: operations.map((operation) => ({
    toolName: `burauza_${operation.name}`,
    operationId: operation.name,
    readOnly: operation.readOnly,
    destructive: operation.destructive,
    openWorld: operation.openWorld,
    consentRequired: !operation.readOnly,
    resourceUri: `ui://${appId}/${screen.id}`,
  })),
  agUiMappings: [
    ...objects.map((objectName) => ({
      operationId: operationName(objectName), eventName: "STATE_SNAPSHOT", stateField: objectName,
      sourceKind: "object", sourceApiName: objectName, direction: "state", mappingStatus: "implemented",
    })),
    ...actions.map((actionName) => ({
      operationId: actionOperationName(actionName), eventName: "ACTION_REQUEST", actionName,
      sourceKind: "action", sourceApiName: actionName, direction: "action", consentRequired: true, mappingStatus: "implemented",
    })),
  ],
  a2UiMappings: [
    ...objects.map((objectName) => ({
      operationId: operationName(objectName), surfaceId: `burauza-${kebab(objectName)}`, componentType: "List",
      dataField: objectName, sourceKind: "object", sourceApiName: objectName, mappingStatus: "implemented",
    })),
    ...actions.map((actionName) => ({
      operationId: actionOperationName(actionName), surfaceId: "burauza-actions", componentType: "Button", dataField: actionOperationName(actionName),
      actionName, sourceKind: "action", sourceApiName: actionName, mappingStatus: "implemented",
    })),
    ...functions.map((functionName) => ({
      operationId: snake(functionName), surfaceId: "burauza-functions", componentType: "Text", dataField: functionName,
      sourceKind: "function", sourceApiName: functionName, mappingStatus: "implemented",
    })),
  ],
  catalog: { source: "osdk/ontology.json", objects, actions, functions, toolCount: operations.length },
};

writeFileSync(resolve(root, "operations/descriptor.json"), JSON.stringify(descriptor, null, 2) + "\n");
const consentByOperation = Object.fromEntries(operations.filter((operation) => "consent" in operation).map((operation) => [operation.name, (operation as { consent?: string }).consent]));
writeFileSync(resolve(root, "operations/burauza.mts"), `// Burauza's operations for the Itonami MCP app (AWAI-4388/4389, item 1380).
// Generated by operations/generate.mts from osdk/ontology.json and descriptor.json.
// The app keeps the same generated OSDK ontology and local engine; the Itonami host supplies
// operation-specific consent before every write.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ACTION_BINDINGS } from "../osdk/constants.mts";
import { LocalOntologyEngine, STORAGE_KEY, type KeyValueStore, type Row } from "../src/osdk/engine.ts";
import descriptor from "./descriptor.json" with { type: "json" };
import { buildScreen } from "./screen.mts";

const appDir = resolve(import.meta.dirname, "..");
const conf = JSON.parse(readFileSync(resolve(appDir, "src-tauri/tauri.conf.json"), "utf8"));
const RUNTIME_PARAMETERS = new Set(["executionMode", "egressPermitted", "governanceStatus", "validationDigest"]);
const operationName = (objectName: string) => "list_" + objectName.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
const consent: Record<string, string> = ${JSON.stringify(consentByOperation, null, 2)};

export const APP = { ...descriptor.app, screenId: descriptor.screen.id, resourceUri: \`ui://\${descriptor.appId}/\${descriptor.screen.id}\` } as const;
export const app = APP;
export const screens = [{ ...descriptor.screen, resourceUri: APP.resourceUri, mimeType: "text/html;profile=mcp-app", html: () => buildScreen("mcp"), source: "src/App.tsx", sameAsAppBody: true }];
export const operations = Object.freeze([
  ...descriptor.operations.map((operation) => ({
    ...operation,
    ...(operation.name in consent ? { consent: (_args: Record<string, unknown>) => consent[operation.name] } : {}),
  })),
  ...descriptor.screenTools.map((operation) => ({
    ...operation,
    input: operation.name === "put_state"
      ? { type: "object", properties: { expectedRevision: { type: "integer", minimum: 0 }, data: { type: "object" } }, required: ["expectedRevision", "data"], additionalProperties: false }
      : { type: "object", properties: {}, additionalProperties: false },
    ...(operation.name === "put_state" ? { consent: (_args: Record<string, unknown>) => "Burauza の画面の状態を保存します。この端末のブラウザ記録だけが変わります。" } : {}),
  })),
] as const);

type StoredEnvelope = { schema: "awai.shell.host.v1"; revision: number; data: Record<string, unknown> | null };
type Snapshot = { schema: "awai.ontology.snapshot.v1"; objects: Record<string, Row[]> };
const emptySnapshot = (): Snapshot => ({ schema: "awai.ontology.snapshot.v1", objects: Object.fromEntries(descriptor.catalog.objects.map((name) => [name, []])) });
const dataDir = () => platform() === "darwin" ? join(homedir(), "Library", "Application Support") : process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
const statePath = () => process.env.BURAUZA_STATE ?? join(dataDir(), descriptor.appId, "operations-state.json");
function readEnvelope(): StoredEnvelope {
  const path = statePath();
  if (!existsSync(path)) return { schema: "awai.shell.host.v1", revision: 0, data: null };
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (raw?.schema === "awai.shell.host.v1" && Number.isSafeInteger(raw.revision)) return { schema: raw.schema, revision: raw.revision, data: raw.data ?? null };
  return { schema: "awai.shell.host.v1", revision: 1, data: raw };
}
function writeEnvelope(data: Snapshot, expectedRevision = readEnvelope().revision): StoredEnvelope {
  const current = readEnvelope();
  if (current.revision !== expectedRevision) throw Object.assign(new Error("state-conflict"), { code: "state-conflict" });
  const next: StoredEnvelope = { schema: "awai.shell.host.v1", revision: current.revision + 1, data };
  const path = statePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path + ".tmp", JSON.stringify(next) + "\\n", { mode: 0o600 });
  renameSync(path + ".tmp", path);
  return next;
}
function snapshotFromEnvelope(envelope: StoredEnvelope): Snapshot {
  const data = envelope.data as Partial<Snapshot> | null;
  if (data?.schema === "awai.ontology.snapshot.v1" && data.objects) {
    const objects = emptySnapshot().objects;
    for (const [type, rows] of Object.entries(data.objects)) if (Array.isArray(rows) && Object.hasOwn(objects, type)) objects[type] = rows.map((row) => ({ ...row }));
    return { schema: "awai.ontology.snapshot.v1", objects };
  }
  return emptySnapshot();
}
function memoryStorage(snapshot: Snapshot): KeyValueStore & { readonly current: () => Snapshot } {
  let raw = JSON.stringify(snapshot);
  return { getItem: (key) => key === STORAGE_KEY ? raw : null, setItem: (key, value) => { if (key === STORAGE_KEY) raw = value; }, current: () => JSON.parse(raw) as Snapshot };
}
function persistentStorage(): KeyValueStore {
  const adapter = memoryStorage(snapshotFromEnvelope(readEnvelope()));
  return { getItem: adapter.getItem, setItem: (key, value) => { adapter.setItem(key, value); if (key === STORAGE_KEY) writeEnvelope(JSON.parse(value) as Snapshot); } };
}
export function createLocalRuntime(storage?: KeyValueStore) {
  const adapter = storage ?? persistentStorage();
  return { engine: new LocalOntologyEngine({ storage: adapter }), storage: adapter };
}
export function snapshot(runtime: { engine: LocalOntologyEngine }) {
  return { schema: "awai.ontology.snapshot.v1", objects: Object.fromEntries(descriptor.catalog.objects.map((name) => [name, runtime.engine.list(name)])) };
}
function readObject(engine: LocalOntologyEngine, objectName: string, args: Record<string, unknown>) {
  const rows = engine.list(objectName);
  const limit = Math.max(1, Math.min(500, Number(args.limit ?? 200)));
  return { text: rows.length + " 件", structured: { [objectName]: rows.slice(0, limit), count: rows.length } };
}
function actionParams(apiName: string, args: Record<string, unknown>, now: Date) {
  const params: Record<string, unknown> = { ...args };
  const binding = ACTION_BINDINGS[apiName as keyof typeof ACTION_BINDINGS];
  if (!binding) throw new Error("unknown action " + apiName);
  const object = descriptor.catalog.objects.find((name) => name === binding.objectType);
  const pk = object ? (JSON.parse(readFileSync(resolve(appDir, "osdk/ontology.json"), "utf8")).ontology.objectTypes[object].objectType.primaryKeys[0]) : "id";
  if (!params[pk]) params[pk] = "op-" + now.getTime().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  const timestamp = now.toISOString();
  params.egressPermitted = false;
  params.executionMode = "VALIDATE_AND_EXECUTE";
  params.validationDigest = "governed";
  params.governanceStatus = "recorded";
  if (!params.createdAt) params.createdAt = timestamp;
  if (!params.updatedAt) params.updatedAt = timestamp;
  if (apiName === "create-browsing-session") { params.startedAt ??= timestamp; params.endedAt ??= timestamp; params.isActive ??= true; }
  if (apiName === "close-browsing-session") { params.startedAt ??= timestamp; params.endedAt ??= timestamp; params.isActive = false; }
  if (apiName === "add-bookmark") params.visitCount ??= 0;
  if (apiName === "cancel-download") params.isCancelled = true;
  if (apiName === "create-bookmark-folder") { params.depth ??= 0; params.isDefault ??= false; }
  if (apiName === "clear-browsing-history") { params.url ??= "awai://cleared"; params.visitedAt ??= timestamp; params.visitDurationSeconds ??= 0; }
  return params;
}
export function applyOperation(runtime: { engine: LocalOntologyEngine }, operation: string, args: Record<string, unknown> = {}, options: { consent?: boolean; now?: Date; mode?: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE" } = {}) {
  const item = descriptor.operations.find((candidate) => candidate.name === operation);
  if (!item) return { ok: false as const, code: "unknown-operation" as const };
  if (!item.readOnly && options.consent !== true) return { ok: false as const, code: "consent-required" as const };
  if (item.readOnly) {
    const object = descriptor.catalog.objects.find((name) => operationName(name) === operation);
    return object ? { ok: true as const, records: runtime.engine.list(object) } : { ok: false as const, code: "unknown-object" as const };
  }
  const action = descriptor.catalog.actions.find((name) => name.replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase() === operation);
  if (!action) return { ok: false as const, code: "unknown-action" as const };
  const now = options.now ?? new Date();
  const params = actionParams(action, args, now);
  const validation = runtime.engine.validateAction(action, { ...params, executionMode: "VALIDATE_ONLY" });
  runtime.engine.auditLog.push({ method: "POST", path: "actions/" + action, mode: "VALIDATE_ONLY", actionApiName: action, result: validation ? "INVALID" : "VALID" });
  if (validation) return { ok: false as const, code: "validation-failed" as const, message: validation };
  if ((options.mode ?? "VALIDATE_AND_EXECUTE") === "VALIDATE_ONLY") return { ok: true as const, action, parameters: params };
  const executed = runtime.engine.executeAction(action, { ...params, executionMode: "VALIDATE_AND_EXECUTE" });
  runtime.engine.auditLog.push({ method: "POST", path: "actions/" + action, mode: "VALIDATE_AND_EXECUTE", actionApiName: action, result: executed ? "INVALID" : "VALID" });
  return executed ? { ok: false as const, code: "action-failed" as const, message: executed } : { ok: true as const, action, parameters: params };
}
const snakeAction = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
export function call(name: string, args: Record<string, unknown> = {}) {
  const runtime = createLocalRuntime();
  if (name === "get_state") { const envelope = readEnvelope(); return { text: "revision " + envelope.revision, structured: envelope }; }
  if (name === "put_state") { const envelope = writeEnvelope(args.data as Snapshot, Number(args.expectedRevision)); return { text: "保存しました（revision " + envelope.revision + "）", structured: envelope }; }
  const readOperation = descriptor.operations.find((operation) => operation.name === name && operation.readOnly);
  if (readOperation) {
    const object = descriptor.catalog.objects.find((objectName) => operationName(objectName) === name);
    if (!object) throw new Error("unknown object for operation " + name);
    return readObject(runtime.engine, object, args);
  }
  const actionName = descriptor.operations.find((operation) => operation.name === name && !operation.readOnly) && descriptor.catalog.actions.find((candidate) => snakeAction(candidate) === name);
  if (!actionName) throw new Error("unknown operation " + name);
  const result = applyOperation(runtime, name, args, { consent: true });
  if (!result.ok) throw Object.assign(new Error(result.message ?? result.code), { code: result.code });
  return { text: actionName + " を実行しました", structured: { operation: actionName, result } };
}
export const objectCatalog = Object.freeze(descriptor.catalog.objects.map((name) => ({ apiName: name })));
export const catalog = Object.freeze({ packageId: descriptor.appId, objects: descriptor.catalog.objects, actions: descriptor.catalog.actions, functions: descriptor.catalog.functions });
export const agUiMappings = descriptor.agUiMappings;
export const a2UiMappings = descriptor.a2UiMappings;
export const contract = Object.freeze({ schema: descriptor.schema, agUi: Object.freeze({ events: Object.freeze(["STATE_SNAPSHOT", "ACTION_REQUEST"]), mappings: agUiMappings }), a2ui: Object.freeze({ components: Object.freeze(["List", "Button", "Text"]), mappings: a2UiMappings }) });
export const protocolEvidence = () => ({ packageId: descriptor.appId, appId: "burauza", operationsModule: "operations/burauza.mts", screens: screens.map((screen) => ({ id: screen.id, resourceUri: APP.resourceUri, sameAsAppBody: true })), operations: operations.map((operation) => ({ ...operation, binding: { action: operation.readOnly ? null : operation.name, consentRequired: !operation.readOnly } })), agUiMappings, a2UiMappings, mcpTools: descriptor.mcpTools });
export { conf };
if (import.meta.url === \`file://\${process.argv[1]}\`) process.stdout.write(JSON.stringify(protocolEvidence(), null, 2) + "\\n");
`);
console.log(`Generated ${operations.length} Burauza operations (${objects.length} reads, ${actions.length} consent-gated writes)`);
