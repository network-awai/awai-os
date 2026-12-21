// Generates Bunsho's Itonami operations contract from the compiled app ontology catalog.
// Run with `node operations/generate.mts` after changing osdk/ontology.json.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ontology = JSON.parse(readFileSync(resolve(root, "osdk/ontology.json"), "utf8"));
const metadata = JSON.parse(readFileSync(resolve(root, "osdk/ontology-metadata.json"), "utf8"));
const tauri = JSON.parse(readFileSync(resolve(root, "ui/src-tauri/tauri.conf.json"), "utf8"));

const objects = Object.keys(ontology.ontology.objectTypes).filter((name) => metadata.objectTypes[name]);
const actions = Object.keys(ontology.ontology.actionTypes);
const functions = Object.keys(metadata.queryTypes ?? {});
const appId = tauri.identifier as string;
const prefix = "bunsho";
const screen = { id: "app", title: tauri.productName as string, displayModes: ["inline", "fullscreen"], connectDomains: [] as string[] };
const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const kebab = (value: string) => value.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
const operationName = (objectName: string) => `list_${snake(objectName)}`;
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
  const all = { type: "object", properties, required, additionalProperties: false };
  // The MCP surface accepts the concise operation fields. The generated OSDK
  // governance fields stay available for callers that provide the full record.
  const concise: Record<string, unknown> = {
    "create-bunsho-document": { documentTitle: { type: "string" }, contentCid: { type: "string" }, headingCount: { type: "integer", minimum: 0 } },
    "promote-document-to-draft": { entityId: { type: "string" }, documentTitle: { type: "string" }, contentCid: { type: "string" }, headingCount: { type: "integer", minimum: 0 } },
    "initiate-cross-host-transfer": { originHost: { type: "string" }, targetHost: { type: "string" }, transferProgress: { type: "number", minimum: 0, maximum: 1 } },
    "run-form-validation": { formName: { type: "string" }, fieldCount: { type: "integer", minimum: 0 } },
    "archive-storage-backup": { storageBackend: { type: "string" }, backupCount: { type: "integer", minimum: 0 } },
  }[actionName];
  if (!concise) return all;
  return { type: "object", properties: { ...properties, ...concise }, additionalProperties: false };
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
    destructive: actionName === "archive-storage-backup",
    openWorld: false,
    screen: screen.id,
    input: inputSchema(actionName),
    consent: `Bunsho の ${actionName} を実行します。この端末の文書だけが変わります。`,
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
    description: "Bunsho is a local document workspace. Its operations stay on this device and writes ask for operation-specific consent.",
  },
  screen,
  operationsModule: "operations/bunsho.mts",
  bridgeRegistration: {
    registry: "packages/itonami-mcp-app/apps.json",
    appId,
    prefix,
    operations: `../../apps/${prefix}/operations/${prefix}.mts`,
  },
  operations: operations.map(({ consent: _consent, ...operation }) => operation),
  screenTools: [
    { name: "get_state", title: "Bunsho の画面が状態を読む", readOnly: true, destructive: false, openWorld: false, visibility: ["app"], screen: screen.id },
    { name: "put_state", title: "Bunsho の画面が状態を保存する", readOnly: false, destructive: true, openWorld: false, visibility: ["app"], screen: screen.id },
  ],
  mcpTools: operations.map((operation) => ({
    toolName: `${prefix}_${operation.name}`,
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
      operationId: operationName(objectName), surfaceId: `${prefix}-${kebab(objectName)}`, componentType: "List",
      dataField: objectName, sourceKind: "object", sourceApiName: objectName, mappingStatus: "implemented",
    })),
    ...actions.map((actionName) => ({
      operationId: actionOperationName(actionName), surfaceId: `${prefix}-actions`, componentType: "Button", dataField: actionOperationName(actionName),
      actionName, sourceKind: "action", sourceApiName: actionName, mappingStatus: "implemented",
    })),
    ...functions.map((functionName) => ({
      operationId: snake(functionName), surfaceId: `${prefix}-functions`, componentType: "Text", dataField: functionName,
      sourceKind: "function", sourceApiName: functionName, mappingStatus: "implemented",
    })),
  ],
  catalog: { source: "osdk/ontology.json", objects, actions, functions, toolCount: operations.length },
};

writeFileSync(resolve(root, "operations/descriptor.json"), JSON.stringify(descriptor, null, 2) + "\n");
const consentByOperation = Object.fromEntries(operations.filter((operation) => "consent" in operation).map((operation) => [operation.name, operation.consent]));
writeFileSync(resolve(root, "operations/bunsho.mts"), `// Bunsho's operations for the Itonami MCP app (AWAI-4388/4389, item 1380).
// Generated by operations/generate.mts from osdk/ontology.json and descriptor.json.
// The app keeps the same generated OSDK ontology and rules; the Itonami host supplies
// operation-specific consent before every write.
import { createBunshoEngine } from "../ui/src/runtime.ts";
import descriptor from "./descriptor.json" with { type: "json" };
import { buildScreen } from "./screen.mts";

let engine = createBunshoEngine();
export const app = descriptor.app;
export const screens = [{ ...descriptor.screen, html: () => buildScreen() }];
const consent: Record<string, string> = ${JSON.stringify(consentByOperation, null, 2)};
export const operations = [
  ...descriptor.operations.map((operation) => ({
    ...operation,
    ...(operation.name in consent ? { consent: (_args: Record<string, unknown>) => consent[operation.name] } : {}),
  })),
  ...descriptor.screenTools.map((operation) => ({
    ...operation,
    input: operation.name === "put_state"
      ? { type: "object", properties: { expectedRevision: { type: "integer", minimum: 0 }, data: { type: "object" } }, required: ["expectedRevision", "data"], additionalProperties: false }
      : { type: "object", properties: {}, additionalProperties: false },
    ...(operation.name === "put_state" ? { consent: (_args: Record<string, unknown>) => "Bunsho の画面の状態を保存します。この端末の文書だけが変わります。" } : {}),
  })),
];

const read = (objectName: string, limit: number) => {
  const rows = engine.view.list(objectName);
  return { text: rows.length + " 件", structured: { [objectName]: rows.slice(0, limit), count: rows.length } };
};
const readState = () => ({ schema: "awai.shell.host.v1", revision: engine.journal.length, data: Object.fromEntries(descriptor.catalog.objects.map((objectName) => [objectName, engine.view.list(objectName)])) });
const putState = (args: Record<string, unknown>) => {
  const expectedRevision = Number(args.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== engine.journal.length) throw Object.assign(new Error("state-conflict"), { code: "state-conflict" });
  const data = args.data as Record<string, unknown>;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Object.assign(new Error("state-invalid"), { code: "state-invalid" });
  const next = createBunshoEngine();
  const createActions: Record<string, string> = {
    BunshoDocument: "create-bunsho-document",
    CrossHostSession: "initiate-cross-host-transfer",
    TransactionalStorage: "archive-storage-backup",
    KotobaSform: "run-form-validation",
  };
  const rowsOf = (objectName: string): Array<Record<string, unknown>> => {
    const rows = data[objectName] ?? [];
    if (!Array.isArray(rows)) throw Object.assign(new Error("state-invalid"), { code: "state-invalid" });
    return rows as Array<Record<string, unknown>>;
  };
  for (const [objectName, action] of Object.entries(createActions)) {
    for (const row of rowsOf(objectName)) {
      if (!row || typeof row !== "object") throw Object.assign(new Error("state-invalid"), { code: "state-invalid" });
      const result = next.execute(action, row);
      if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
    }
  }
  for (const row of rowsOf("BunshoDocument")) {
    if (row.isDraft === true) {
      const result = next.execute("promote-document-to-draft", row);
      if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
    }
  }
  // The remaining ontology object collections are read-only projections in this
  // app build; they are retained in the state envelope for the screen and adapters.
  for (const objectName of ["DocumentGateway", "ValidationEvidence"]) rowsOf(objectName);
  engine = next;
  return { text: "state saved", structured: readState() };
};
const snakeAction = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();

export function call(name: string, args: Record<string, unknown> = {}) {
  const readOperation = descriptor.operations.find((operation) => operation.name === name && operation.readOnly);
  if (readOperation) {
    const objectName = descriptor.catalog.objects.find((objectName) => "list_" + objectName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase() === name);
    if (!objectName) throw new Error("unknown object for operation " + name);
    return read(objectName, Number(args.limit ?? 200));
  }
  if (name === "get_state") return { text: "state", structured: readState() };
  if (name === "put_state") return putState(args);
  const actionName = descriptor.operations.find((operation) => operation.name === name && !operation.readOnly) &&
    descriptor.catalog.actions.find((candidate) => snakeAction(candidate) === name);
  if (!actionName) throw new Error("unknown operation " + name);
  const result = engine.execute(actionName, args);
  if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
  return { text: actionName + " を実行しました", structured: { operation: actionName, result } };
}
`);
console.log(`Generated ${operations.length} Bunsho operations (${objects.length} reads, ${actions.length} consent-gated writes)`);
