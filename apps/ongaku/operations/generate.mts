// Derive Ongaku's operations catalog and Itonami bridge descriptor from the compiled OSDK
// ontology. This is the only hand-maintained projection: object/action names, parameter
// types, required fields, enum values and display names all come from osdk/ontology.json and
// osdk/ontology-metadata.json. Run with `node operations/generate.mts` to refresh.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ontology = JSON.parse(readFileSync(resolve(root, "osdk/ontology.json"), "utf8"));
const metadata = JSON.parse(readFileSync(resolve(root, "osdk/ontology-metadata.json"), "utf8"));
const tauri = JSON.parse(readFileSync(resolve(root, "ui/src-tauri/tauri.conf.json"), "utf8"));

const objects = Object.keys(ontology.ontology.objectTypes).filter((name) => metadata.objectTypes[name]);
const actions = Object.keys(ontology.ontology.actionTypes);
const functions = Object.keys(ontology.ontology.queryTypes ?? {});
const appId = tauri.identifier as string;
const screenId = "app";
const resourceUri = "ui://" + appId + "/" + screenId;
const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const kebab = (value: string) => snake(value).replace(/_/g, "-");
const objectOperationName = (name: string) => `list_${snake(name)}`;
const actionOperationName = (name: string) => snake(name);

const inputSchema = (actionName: string) => {
  const meta = metadata.actionTypes[actionName];
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  // These are runtime envelopes supplied by the bridge after consent. They are not user intent.
  const runtimeFields = new Set(["executionMode", "egressPermitted", "governanceStatus", "validationDigest"]);
  for (const [name, parameter] of Object.entries(meta.parameters) as Array<[string, any]>) {
    if (runtimeFields.has(name)) continue;
    const type = parameter.dataType.type;
    if (type === "timestamp") properties[name] = { type: "string", format: "date-time" };
    else if (type === "integer" || type === "long") properties[name] = { type: "integer" };
    else if (type === "double" || type === "float" || type === "decimal") properties[name] = { type: "number" };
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
    name: objectOperationName(objectName),
    title: `${metadata.objectTypes[objectName].displayName ?? objectName} を読む`,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: screenId,
    sourceKind: "object",
    sourceApiName: objectName,
    input: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 500 } }, additionalProperties: false },
  })),
  ...functions.map((functionName) => ({
    name: snake(functionName),
    title: `${metadata.queryTypes?.[functionName]?.displayName ?? functionName} を読む`,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: screenId,
    sourceKind: "function",
    sourceApiName: functionName,
    input: { type: "object", properties: {}, additionalProperties: false },
  })),
  ...actions.map((actionName) => ({
    name: actionOperationName(actionName),
    title: metadata.actionTypes[actionName].displayName ?? actionName,
    readOnly: false,
    destructive: actionName === "revoke-library-grant",
    openWorld: false,
    screen: screenId,
    sourceKind: "action",
    sourceApiName: actionName,
    input: inputSchema(actionName),
    consent: `音楽の「${metadata.actionTypes[actionName].displayName ?? actionName}」を実行します。この端末の音楽ライブラリだけが変わります。`,
  })),
];

const screenTools = [
  { name: "get_state", title: "Ongaku の画面が状態を読む", readOnly: true, destructive: false, openWorld: false, visibility: ["app"], screen: screenId },
  { name: "put_state", title: "Ongaku の画面が状態を保存する", readOnly: false, destructive: true, openWorld: false, visibility: ["app"], screen: screenId },
];

const descriptor = {
  schema: "awai.app.operations.v1",
  appId,
  packageId: appId,
  app: {
    appId,
    title: tauri.productName,
    version: tauri.version,
    description: "A local music library on Palantir OSDK and Kotoba OaC. Songs, playlists, sessions and grants stay on this device; writes ask for operation-specific consent.",
  },
  screen: { id: screenId, title: tauri.productName, displayModes: ["inline", "fullscreen"], connectDomains: [] },
  operationsModule: "operations/ongaku.mts",
  bridgeRegistration: {
    registry: "packages/itonami-mcp-app/apps.json",
    appId,
    prefix: "ongaku",
    operations: "../../apps/ongaku/operations/ongaku.mts",
  },
  operations: operations.map(({ consent: _consent, ...operation }) => operation),
  screenTools,
  mcpTools: operations.map((operation) => ({
    toolName: `ongaku_${operation.name}`,
    operationId: operation.name,
    sourceKind: operation.sourceKind,
    sourceApiName: operation.sourceApiName,
    readOnly: operation.readOnly,
    destructive: operation.destructive,
    openWorld: operation.openWorld,
    consentRequired: !operation.readOnly,
    resourceUri,
    screenId,
    mappingStatus: "implemented",
  })),
  agUiMappings: [
    ...objects.map((objectName) => ({
      operationId: objectOperationName(objectName),
      eventName: "STATE_SNAPSHOT",
      stateField: objectName,
      sourceKind: "object",
      sourceApiName: objectName,
      direction: "state",
      mappingStatus: "implemented",
    })),
    ...functions.map((functionName) => ({
      operationId: snake(functionName),
      eventName: "STATE_SNAPSHOT",
      stateField: functionName,
      sourceKind: "function",
      sourceApiName: functionName,
      direction: "output",
      mappingStatus: "implemented",
    })),
    ...actions.map((actionName) => ({
      operationId: actionOperationName(actionName),
      eventName: "ACTION_REQUEST",
      actionName,
      sourceKind: "action",
      sourceApiName: actionName,
      direction: "action",
      consentRequired: true,
      mappingStatus: "implemented",
    })),
  ],
  a2UiMappings: [
    ...objects.map((objectName) => ({
      operationId: objectOperationName(objectName),
      surfaceId: "ongaku-" + kebab(objectName),
      componentType: "List",
      dataField: objectName,
      sourceKind: "object",
      sourceApiName: objectName,
      mappingStatus: "implemented",
    })),
    ...functions.map((functionName) => ({
      operationId: snake(functionName),
      surfaceId: "ongaku-functions",
      componentType: "Text",
      dataField: functionName,
      sourceKind: "function",
      sourceApiName: functionName,
      mappingStatus: "implemented",
    })),
    ...actions.map((actionName) => ({
      operationId: actionOperationName(actionName),
      surfaceId: "ongaku-actions",
      componentType: "Button",
      dataField: actionName,
      actionName,
      sourceKind: "action",
      sourceApiName: actionName,
      mappingStatus: "implemented",
    })),
  ],
  catalog: { source: "osdk/ontology.json", metadataSource: "osdk/ontology-metadata.json", objects, actions, functions, toolCount: operations.length },
};

const consentByOperation = Object.fromEntries(operations.filter((operation) => "consent" in operation).map((operation) => [operation.name, operation.consent]));
mkdirSync(resolve(root, "operations"), { recursive: true });
writeFileSync(resolve(root, "operations/descriptor.json"), JSON.stringify(descriptor, null, 2) + "\n");
const moduleSource = [
  "// Ongaku's operations for the Itonami MCP app (AWAI-4388/4389, item 1380).",
  "// Generated by operations/generate.mts from osdk/ontology.json and descriptor.json.",
  "// The app keeps its generated OSDK ontology and rules; the Itonami host supplies",
  "// operation-specific consent before every write.",
  'import { createOngakuEngine } from "../ui/src/runtime.ts";',
  'import descriptor from "./descriptor.json" with { type: "json" };',
  'import { buildScreen } from "./screen.mts";',
  "",
  "let engine = createOngakuEngine();",
  "export const app = descriptor.app;",
  "export const screens = [{ ...descriptor.screen, html: () => buildScreen() }];",
  "const screenId = descriptor.screen.id;",
  'const resourceUri = "ui://" + app.appId + "/" + screenId;',
  "const consent: Record<string, string> = " + JSON.stringify(consentByOperation, null, 2) + ";",
  "export const operations = [",
  "  ...descriptor.operations.map((operation) => ({",
  "    ...operation,",
  "    ...(operation.name in consent ? { consent: (_args: Record<string, unknown>) => consent[operation.name] } : {}),",
  "  })),",
  "  ...descriptor.screenTools.map((operation) => ({",
  "    ...operation,",
  "    input: operation.name === 'put_state'",
  "      ? { type: 'object', properties: { expectedRevision: { type: 'integer', minimum: 0 }, data: { type: 'object' } }, required: ['expectedRevision', 'data'], additionalProperties: false }",
  "      : { type: 'object', properties: {}, additionalProperties: false },",
  "    ...(operation.name === 'put_state' ? { consent: (_args: Record<string, unknown>) => 'Ongaku の画面の状態を保存します。この端末の音楽ライブラリだけが変わります。' } : {}),",
  "  })),",
  "];",
  "",
  "const read = (objectName: string, limit: number) => {",
  "  const rows = engine.view.list(objectName);",
  '  return { text: rows.length + " 件", structured: { [objectName]: rows.slice(0, limit), count: rows.length } };',
  "};",
  "const snapshot = () => ({ schema: 'awai.ontology-journal.v1', entries: engine.journal.map((entry) => ({ a: entry.a, p: entry.p, t: entry.t })) });",
  "",
  "export function call(name: string, args: Record<string, unknown> = {}) {",
  "  if (name === 'get_state') return { text: engine.journal.length + ' entries', structured: { revision: engine.journal.length, data: snapshot() } };",
  "  if (name === 'put_state') {",
  "    if (Number(args.expectedRevision) !== engine.journal.length) throw Object.assign(new Error('state-conflict'), { code: 'state-conflict' });",
  "    const data = args.data as { schema?: string; entries?: Array<{ a: string; p: Record<string, unknown>; t: string }> };",
  "    if (data?.schema !== 'awai.ontology-journal.v1' || !Array.isArray(data.entries)) throw new Error('invalid-state');",
  "    const fresh = createOngakuEngine();",
  "    for (const entry of data.entries) {",
  "      const result = fresh.execute(entry.a, entry.p, new Date(entry.t));",
  "      if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });",
  "    }",
  "    engine = fresh;",
  "    return { text: 'saved ' + data.entries.length + ' entries', structured: { revision: data.entries.length, data } };",
  "  }",
  '  const readOperation = descriptor.catalog.objects.find((objectName) => "list_" + objectName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase() === name);',
  "  if (readOperation) return read(readOperation, Number(args.limit ?? 200));",
  '  const functionName = (descriptor.catalog.functions as string[]).find((candidate) => candidate.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase() === name);',
  "  if (functionName) {",
  "    const result = engine.query(functionName, args);",
  "    return { text: JSON.stringify(result), structured: { function: functionName, result } };",
  "  }",
  '  const actionName = descriptor.catalog.actions.find((candidate) => candidate.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase() === name);',
  '  if (!descriptor.operations.some((operation) => operation.name === name && !operation.readOnly)) throw new Error("unknown operation " + name);',
  '  if (!actionName) throw new Error("unknown operation " + name);',
  '  const params = { ...args, executionMode: "VALIDATE_AND_EXECUTE", egressPermitted: false, governanceStatus: "recorded", validationDigest: "mcp-validated" };',
  "  const result = engine.execute(actionName, params);",
  "  if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });",
  '  return { text: actionName + " を実行しました", structured: { operation: actionName, result } };',
  "}",
  "",
  "export const protocol = {",
  '  schema: "awai.app.operations-protocol.v1",',
  "  appId: app.appId,",
  '  operationsModule: "operations/ongaku.mts",',
  '  descriptorPath: "operations/descriptor.json",',
  "  screenId,",
  "  resourceUri,",
  '  mcp: { transport: "stdio", serverModule: "packages/itonami-mcp-app/server.mts", tools: descriptor.mcpTools },',
  "  agUi: descriptor.agUiMappings,",
  "  a2ui: descriptor.a2UiMappings,",
  "};",
  "",
  "export default { app, screens, operations, call, protocol };",
  "",
].join("\n");
writeFileSync(resolve(root, "operations/ongaku.mts"), moduleSource);
writeFileSync(resolve(root, "operations/catalog.json"), JSON.stringify({ schema: "awai.app.operations-catalog.v1", appId, ontology: { rid: ontology.ontology.rid, apiName: ontology.ontology.apiName, source: "osdk/ontology.json", metadataSource: "osdk/ontology-metadata.json" }, objects: objects.map((name) => ({ apiName: name, displayName: metadata.objectTypes[name].displayName ?? name, primaryKey: metadata.objectTypes[name].primaryKey, titleProperty: metadata.objectTypes[name].titleProperty ?? null, properties: Object.keys(metadata.objectTypes[name].properties ?? {}) })), actions: actions.map((name) => ({ apiName: name, displayName: metadata.actionTypes[name].displayName ?? name, description: metadata.actionTypes[name].description ?? "", objectType: metadata.actionTypes[name].operations?.find((operation: any) => operation.objectTypeApiName)?.objectTypeApiName ?? null, parameters: metadata.actionTypes[name].parameters ?? {}, required: Object.entries(metadata.actionTypes[name].parameters ?? {}).filter(([, parameter]) => (parameter as any).required).map(([key]) => key) })), functions } , null, 2) + "\n");
console.log(`Generated ${operations.length} Ongaku operations (${objects.length} reads, ${actions.length} consent-gated writes)`);
