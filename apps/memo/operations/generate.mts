// Generates Memo's Itonami operations contract from the compiled app ontology catalog.
// Run with `node operations/generate.mts` after changing osdk/ontology.json.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ontology = JSON.parse(readFileSync(resolve(root, "osdk/ontology.json"), "utf8"));
const metadata = JSON.parse(readFileSync(resolve(root, "osdk/ontology-metadata.json"), "utf8"));
const tauri = JSON.parse(readFileSync(resolve(root, "ui/src-tauri/tauri.conf.json"), "utf8"));

const objects = Object.keys(ontology.ontology.objectTypes).filter((name) => metadata.objectTypes[name]);
const actions = Object.keys(ontology.ontology.actionTypes);
const functions: string[] = [];
const appId = tauri.identifier as string;
const screen = { id: "app", title: tauri.productName as string, resourceUri: `ui://${appId}/app`, mimeType: "text/html;profile=mcp-app", displayModes: ["inline", "fullscreen"], connectDomains: [] as string[], source: "ui/src/App.tsx", screenSource: "ui/src/MemoScreen.tsx", sameAsAppBody: true };
const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const kebab = (value: string) => value.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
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
    sourceKind: "object" as const,
    sourceApiName: objectName,
    input: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 500 } }, additionalProperties: false },
  })),
  ...actions.map((actionName) => ({
    name: actionOperationName(actionName),
    title: metadata.actionTypes[actionName].displayName ?? actionName,
    readOnly: false,
    destructive: ["archive-note", "share-note"].includes(actionName),
    openWorld: actionName === "share-note",
    screen: screen.id,
    sourceKind: "action" as const,
    sourceApiName: actionName,
    input: inputSchema(actionName),
    consent: `Memo の ${actionName} を実行します。この端末のメモだけが変わります。`,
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
    description: "Memo is a local notes app. Its operations stay on this device and writes ask for operation-specific consent.",
  },
  screen,
  operationsModule: "operations/memo.mts",
  bridgeRegistration: {
    schema: "itonami.mcp-app.apps.v1",
    file: "packages/itonami-mcp-app/apps.json",
    registry: "packages/itonami-mcp-app/apps.json",
    entry: {
      appId,
      prefix: "memo",
      operations: "../../apps/memo/operations/memo.mts",
    },
  },
  operations: operations.map(({ consent: _consent, ...operation }) => operation),
  screenTools: [
    { name: "get_state", title: "Memo の画面が状態を読む", readOnly: true, destructive: false, openWorld: false, visibility: ["app"], screen: screen.id },
    { name: "put_state", title: "Memo の画面が状態を保存する", readOnly: false, destructive: true, openWorld: false, visibility: ["app"], screen: screen.id },
  ],
  mcpTools: operations.map((operation) => ({
    toolName: `memo_${operation.name}`,
    operationId: operation.name,
    sourceKind: operation.sourceKind,
    sourceApiName: operation.sourceApiName,
    readOnly: operation.readOnly,
    destructive: operation.destructive,
    openWorld: operation.openWorld,
    consentRequired: !operation.readOnly,
    resourceUri: `ui://${appId}/${screen.id}`,
    screenId: screen.id,
    mappingStatus: "implemented",
    evidencePath: "operations/memo.mts",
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
    ...functions.map((functionName) => ({
      operationId: snake(functionName), eventName: "STATE_SNAPSHOT", stateField: functionName,
      sourceKind: "function", sourceApiName: functionName, direction: "output", mappingStatus: "implemented",
    })),
  ],
  a2UiMappings: [
    ...objects.map((objectName) => ({
      operationId: operationName(objectName), surfaceId: `memo-${kebab(objectName)}`, componentType: "List",
      dataField: objectName, sourceKind: "object", sourceApiName: objectName, mappingStatus: "implemented",
    })),
    ...actions.map((actionName) => ({
      operationId: actionOperationName(actionName), surfaceId: "memo-actions", componentType: "Button", dataField: actionOperationName(actionName),
      actionName, sourceKind: "action", sourceApiName: actionName, mappingStatus: "implemented",
    })),
    ...functions.map((functionName) => ({
      operationId: snake(functionName), surfaceId: "memo-functions", componentType: "Text", dataField: functionName,
      sourceKind: "function", sourceApiName: functionName, mappingStatus: "implemented",
    })),
  ],
  catalog: { source: "osdk/ontology.json", objects, actions, functions, toolCount: operations.length },
};

const descriptorText = JSON.stringify(descriptor, null, 2) + "\n";
const consentByOperation = Object.fromEntries(operations.filter((operation) => "consent" in operation).map((operation) => [operation.name, operation.consent]));
const moduleText = `// Memo's operations for the Itonami MCP app (AWAI-4388/4389, item 1380).
// Generated by operations/generate.mts from osdk/ontology.json and descriptor.json.
// The app keeps the same generated OSDK ontology and rules; the Itonami host supplies
// operation-specific consent before every write.
import { createMemoEngine } from "../ui/src/runtime.ts";
import descriptor from "./descriptor.json" with { type: "json" };
import { buildScreen } from "./screen.mts";

let engine = createMemoEngine();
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
    ...(operation.name === "put_state" ? { consent: (_args: Record<string, unknown>) => "Memo の画面の状態を保存します。この端末のメモだけが変わります。" } : {}),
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
  const next = createMemoEngine();
  const createActions: Record<string, string> = { Note: "create-note", Reminder: "set-reminder", NoteShare: "share-note" };
  for (const [objectName, action] of Object.entries(createActions)) {
    const rows = data[objectName] ?? [];
    if (!Array.isArray(rows)) throw Object.assign(new Error("state-invalid"), { code: "state-invalid" });
    for (const row of rows) {
      if (!row || typeof row !== "object") throw Object.assign(new Error("state-invalid"), { code: "state-invalid" });
      const result = next.execute(action, row as Record<string, unknown>);
      if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
    }
  }
  engine = next;
  return { text: "state saved", structured: readState() };
};
const snakeAction = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();

export function call(name: string, args: Record<string, unknown> = {}) {
  const readOperation = descriptor.operations.find((operation) => operation.name === name && operation.readOnly);
  if (readOperation) {
    const objectName = descriptor.catalog.objects.find((objectName) => "list_" + objectName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase() === name);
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
`;
if (process.argv.includes("--check")) {
  for (const [name, value] of [["descriptor.json", descriptorText], ["memo.mts", moduleText]]) {
    const current = readFileSync(resolve(root, "operations", name), "utf8");
    if (current !== value) { console.error(`operations/${name} is out of date; run node operations/generate.mts --write`); process.exit(1); }
  }
  console.log("Memo operations descriptor and module match the OSDK ontology");
} else {
  writeFileSync(resolve(root, "operations/descriptor.json"), descriptorText);
  writeFileSync(resolve(root, "operations/memo.mts"), moduleText);
  console.log(`Generated ${operations.length} Memo operations (${objects.length} reads, ${actions.length} consent-gated writes)`);
}
