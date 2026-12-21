// Generates Kensaku's Itonami operations catalog and descriptor from the checked-in
// OSDK ontology metadata. Run with `node operations/generate.mts --write`; run with
// `--check` in CI. The generated SDK files remain untouched.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ir = JSON.parse(readFileSync(resolve(root, "osdk/ontology.json"), "utf8"));
const metadata = JSON.parse(readFileSync(resolve(root, "osdk/ontology-metadata.json"), "utf8"));
const tauri = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));

type Parameter = { dataType?: { type?: string }; type?: string; required?: boolean; displayName?: string; description?: string };
type ObjectEntry = { apiName: string; key: string; displayName: string; pluralDisplayName: string; primaryKey: string; titleProperty: string | null; properties: string[] };
type ActionEntry = { apiName: string; key: string; displayName: string; description: string; objectType: string | null; parameters: Record<string, Record<string, unknown>>; required: string[] };
type FunctionEntry = { apiName: string; displayName: string; description: string };

const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const kebab = (value: string) => value.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();

const toSchema = (parameter: Parameter): Record<string, unknown> => {
  const type = parameter.dataType?.type ?? parameter.type;
  if (type === "integer" || type === "long") return { type: "integer" };
  if (type === "double" || type === "float" || type === "decimal") return { type: "number" };
  if (type === "boolean") return { type: "boolean" };
  if (type === "timestamp" || type === "date") return { type: "string", format: "date-time" };
  if (type === "array" || type === "list") return { type: "array", items: {} };
  if (type === "object" || type === "struct") return { type: "object" };
  return { type: "string" };
};

const objects: ObjectEntry[] = Object.entries(ir.ontology.objectTypes as Record<string, any>)
  .filter(([key]) => metadata.objectTypes?.[key] && !key.startsWith("gov.") && !key.startsWith("oac."))
  .map(([key, entry]) => {
    const spec = entry.objectType;
    const display = metadata.objectTypes?.[spec.apiName] ?? metadata.objectTypes?.[key] ?? {};
    const properties = Object.keys(spec.propertyTypes ?? {});
    const primaryKey = String(spec.primaryKeys?.[0] ?? display.objectType?.primaryKey ?? "id");
    const titleProperty = ["title", "displayName", "name", "queryText", "pathName", "pathExpression", "storeName", "documentId"]
      .find((candidate) => properties.includes(candidate)) ?? null;
    return {
      apiName: spec.apiName ?? key,
      key,
      displayName: display.objectType?.displayName ?? display.displayName ?? spec.apiName ?? key,
      pluralDisplayName: display.objectType?.pluralDisplayName ?? `${display.objectType?.displayName ?? key}s`,
      primaryKey,
      titleProperty,
      properties,
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const actions: ActionEntry[] = Object.entries(ir.ontology.actionTypes as Record<string, any>)
  .map(([key, entry]) => {
    const spec = entry.actionType;
    const display = metadata.actionTypes?.[key] ?? {};
    const parameters = display.parameters ?? spec.metadata?.parameters ?? {};
    const required = Object.entries(parameters).filter(([, parameter]) => (parameter as Parameter).required).map(([name]) => name);
    const objectType = display.operations?.find((operation: any) => operation.objectTypeApiName)?.objectTypeApiName ?? null;
    return {
      apiName: spec.metadata?.apiName ?? key,
      key,
      displayName: display.displayName ?? spec.metadata?.displayMetadata?.displayName ?? key,
      description: display.description ?? spec.metadata?.displayMetadata?.description ?? "",
      objectType,
      parameters: Object.fromEntries(Object.entries(parameters).map(([name, parameter]) => [name, {
        ...toSchema(parameter as Parameter),
        ...((parameter as Parameter).description || (parameter as Parameter).displayName ? { description: (parameter as Parameter).description || (parameter as Parameter).displayName } : {}),
      }])),
      required,
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const functions: FunctionEntry[] = Object.entries(ir.ontology.queryTypes ?? {})
  .map(([apiName, entry]: [string, any]) => ({
    apiName,
    displayName: entry.query?.metadata?.displayName ?? apiName,
    description: entry.query?.metadata?.description ?? "",
  }))
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const app = {
  appId: tauri.identifier,
  title: tauri.productName,
  version: tauri.version,
  description: "A local search workspace. Search queries and indexed documents stay on this device; nothing is sent anywhere.",
};
const screen = {
  id: "app",
  title: app.title,
  resourceUri: `ui://${app.appId}/app`,
  mimeType: "text/html;profile=mcp-app",
  displayModes: ["inline", "fullscreen"],
  connectDomains: [] as string[],
  source: "src/App.tsx",
  screenSource: "src/KensakuScreen.tsx",
  sameAsAppBody: true,
};

const catalog = {
  schema: "awai.app.operations-catalog.v1",
  appId: app.appId,
  ontology: {
    rid: ir.ontology.rid,
    apiName: ir.ontology.apiName,
    source: "osdk/ontology.json",
    metadataSource: "osdk/ontology-metadata.json",
  },
  objects,
  actions,
  functions,
};

const RUNTIME_MANAGED = new Set([
  "egressPermitted",
  "executionMode",
  "governanceStatus",
  "validationDigest",
  "createdAt",
  "updatedAt",
  "ontologyVerificationState",
  "repositoryAnchorId",
  "canonicalTargetId",
]);
const DEFAULTED = new Set([
  "queryId",
  "filterExpression",
  "resultCount",
  "documentId",
  "contentHash",
  "pathId",
  "pathName",
  "hopCount",
  "historyId",
  "entryCount",
  "isPinned",
  "sessionLabel",
  "signalId",
  "signalType",
  "weight",
  "isActive",
]);

const actionInput = (action: ActionEntry) => {
  const properties = Object.fromEntries(Object.entries(action.parameters).filter(([name]) => !RUNTIME_MANAGED.has(name)));
  const required = action.required.filter((name) => !RUNTIME_MANAGED.has(name) && !DEFAULTED.has(name));
  return { type: "object", additionalProperties: false, required, properties };
};
const readInput = { type: "object", additionalProperties: false, properties: { id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 500 } } };

const readOperations = objects.map((object) => ({
  name: `${snake(object.apiName)}_read`,
  operationId: `${snake(object.apiName)}_read`,
  title: `${object.displayName} を読む`,
  readOnly: true,
  destructive: false,
  openWorld: false,
  resourceUri: screen.resourceUri,
  screenId: screen.id,
  sourceKind: "object" as const,
  sourceApiName: object.apiName,
}));

const writeOperations = actions.map((action) => ({
  name: snake(action.apiName),
  operationId: snake(action.apiName),
  title: action.displayName,
  readOnly: false,
  destructive: /delete|remove|clear|revoke/.test(action.apiName),
  openWorld: false,
  resourceUri: screen.resourceUri,
  screenId: screen.id,
  sourceKind: "action" as const,
  sourceApiName: action.apiName,
  consentRequired: true,
  inputSchema: actionInput(action),
}));

const functionOperations = functions.map((fn) => ({
  name: snake(fn.apiName),
  operationId: snake(fn.apiName),
  title: `${fn.displayName} を読む`,
  readOnly: true,
  destructive: false,
  openWorld: false,
  resourceUri: screen.resourceUri,
  screenId: screen.id,
  sourceKind: "function" as const,
  sourceApiName: fn.apiName,
  inputSchema: readInput,
}));

const operations = [...readOperations, ...writeOperations, ...functionOperations];

const descriptor = {
  schema: "awai.app.operations-descriptor.v1",
  appId: app.appId,
  packageId: app.appId,
  prefix: "kensaku",
  app,
  screen,
  operationsModule: "operations/kensaku.mts",
  catalogPath: "operations/catalog.json",
  bridgeRegistration: {
    registry: "packages/itonami-mcp-app/apps.json",
    appId: app.appId,
    prefix: "kensaku",
    operations: "../../apps/kensaku/operations/kensaku.mts",
  },
  mcpTools: operations.map((operation) => ({
    toolName: `kensaku_${operation.name}`,
    operationId: operation.operationId,
    sourceKind: operation.sourceKind,
    sourceApiName: operation.sourceApiName,
    readOnly: operation.readOnly,
    destructive: operation.destructive,
    openWorld: operation.openWorld,
    consentRequired: !operation.readOnly,
    resourceUri: screen.resourceUri,
    screenId: screen.id,
    inputSchema: "inputSchema" in operation ? operation.inputSchema : readInput,
  })),
  agUiMappings: operations.map((operation) => ({
    mappingId: `${app.appId}:ag-ui:${operation.name}`,
    operationId: operation.operationId,
    eventName: operation.readOnly ? "STATE_SNAPSHOT" : "ACTION_REQUEST",
    stateField: operation.readOnly ? operation.sourceApiName : "",
    actionName: operation.readOnly ? "" : operation.name,
    sourceKind: operation.sourceKind,
    sourceApiName: operation.sourceApiName,
    direction: operation.readOnly ? (operation.sourceKind === "function" ? "output" : "state") : "action",
    consentRequired: !operation.readOnly,
    mappingStatus: "implemented",
    evidencePath: "operations/kensaku.mts",
  })),
  a2UiMappings: operations.map((operation) => ({
    mappingId: `${app.appId}:a2ui:${operation.name}:${operation.readOnly ? (operation.sourceKind === "function" ? "Text" : "List") : "Button"}`,
    operationId: operation.operationId,
    surfaceId: operation.sourceKind === "action" ? "kensaku-actions" : operation.sourceKind === "function" ? "kensaku-functions" : `kensaku-${kebab(operation.sourceApiName)}`,
    componentType: operation.readOnly ? (operation.sourceKind === "function" ? "Text" : "List") : "Button",
    dataField: operation.sourceKind === "object" ? operation.sourceApiName : operation.name,
    actionName: operation.readOnly ? "" : operation.name,
    sourceKind: operation.sourceKind,
    sourceApiName: operation.sourceApiName,
    mappingStatus: "implemented",
    evidencePath: "operations/kensaku.mts",
  })),
  catalog: {
    source: "osdk/ontology.json",
    objects: objects.map((object) => object.apiName),
    actions: actions.map((action) => action.apiName),
    functions: functions.map((fn) => fn.apiName),
    toolCount: operations.length,
  },
};

const catalogText = `${JSON.stringify(catalog, null, 2)}\n`;
const descriptorText = `${JSON.stringify(descriptor, null, 2)}\n`;

if (process.argv.includes("--write")) {
  writeFileSync(resolve(root, "operations/catalog.json"), catalogText);
  writeFileSync(resolve(root, "operations/descriptor.json"), descriptorText);
  console.log(`Generated ${operations.length} Kensaku operations (${readOperations.length} reads, ${writeOperations.length} consent-gated writes, ${functionOperations.length} functions)`);
} else if (process.argv.includes("--check")) {
  const currentCatalog = readFileSync(resolve(root, "operations/catalog.json"), "utf8");
  const currentDescriptor = readFileSync(resolve(root, "operations/descriptor.json"), "utf8");
  if (currentCatalog !== catalogText || currentDescriptor !== descriptorText) {
    process.stderr.write("operations catalog or descriptor is out of date; run node operations/generate.mts --write\n");
    process.exit(1);
  }
  console.log("operations catalog and descriptor match osdk/ontology.json");
} else {
  process.stdout.write(JSON.stringify(descriptor, null, 2) + "\n");
}
