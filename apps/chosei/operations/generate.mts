// Generates Chosei's Itonami operations catalog and descriptor from the checked-in OSDK
// ontology and metadata. Run with `node operations/generate.mts --write` after ontology changes;
// run with `--check` in CI. Generated SDK files are never touched here.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ir = JSON.parse(readFileSync(resolve(root, "osdk/ontology.json"), "utf8"));
const metadata = JSON.parse(readFileSync(resolve(root, "osdk/ontology-metadata.json"), "utf8"));
const tauri = JSON.parse(readFileSync(resolve(root, "ui/src-tauri/tauri.conf.json"), "utf8"));

type Param = { dataType?: { type?: string }; type?: string; required?: boolean; displayName?: string; description?: string; validation?: any };

const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const kebab = (value: string) => value.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
const toSchema = (parameter: Param): Record<string, unknown> => {
  const type = parameter.dataType?.type ?? parameter.type;
  if (type === "integer" || type === "long") return { type: "integer" };
  if (type === "double" || type === "float" || type === "decimal") return { type: "number" };
  if (type === "boolean") return { type: "boolean" };
  if (type === "timestamp" || type === "date") return { type: "string", format: "date-time" };
  if (type === "array" || type === "list") return { type: "array", items: {} };
  if (type === "object" || type === "struct") return { type: "object" };
  const result: Record<string, unknown> = { type: "string" };
  const options = parameter.validation?.defaultValidation?.allowedValues?.options as Array<{ value: unknown }> | undefined;
  if (options) result.enum = options.map((option) => option.value);
  return result;
};

const objects = Object.entries(ir.ontology.objectTypes as Record<string, any>)
  .filter(([key]) => metadata.objectTypes?.[key] && !key.startsWith("gov.") && !key.startsWith("oac."))
  .map(([key, entry]) => {
    const spec = entry.objectType;
    const display = metadata.objectTypes?.[spec.apiName] ?? metadata.objectTypes?.[key] ?? {};
    const properties = Object.keys(spec.propertyTypes ?? {});
    return {
      apiName: spec.apiName ?? key,
      key,
      displayName: display.objectType?.displayName ?? display.displayName ?? spec.apiName ?? key,
      pluralDisplayName: display.objectType?.pluralDisplayName ?? `${spec.apiName ?? key}s`,
      primaryKey: String(spec.primaryKeys?.[0] ?? display.objectType?.primaryKey ?? "id"),
      titleProperty: ["title", "displayName", "name", "requestId", "slotId", "availabilityId", "decisionId", "invitationId", "participantId"].find((candidate) => properties.includes(candidate)) ?? null,
      properties,
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const actions = Object.entries(ir.ontology.actionTypes as Record<string, any>)
  .map(([key, entry]) => {
    const spec = entry.actionType;
    const display = metadata.actionTypes?.[key] ?? {};
    const parameters = display.parameters ?? spec.metadata?.parameters ?? {};
    return {
      apiName: spec.metadata?.apiName ?? key,
      key,
      displayName: display.displayName ?? spec.metadata?.displayMetadata?.displayName ?? key,
      description: display.description ?? spec.metadata?.displayMetadata?.description ?? "",
      objectType: display.operations?.find((operation: any) => operation.objectTypeApiName)?.objectTypeApiName ?? null,
      parameters: Object.fromEntries(Object.entries(parameters).map(([name, parameter]) => [name, {
        ...toSchema(parameter as Param),
        ...((parameter as Param).description || (parameter as Param).displayName ? { description: (parameter as Param).description || (parameter as Param).displayName } : {}),
      }])),
      required: Object.entries(parameters).filter(([, parameter]) => (parameter as Param).required).map(([name]) => name),
    };
  })
  .sort((a, b) => a.apiName.localeCompare(b.apiName));

const functions = Object.entries(ir.ontology.queryTypes ?? {})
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
  description: "Find a time that suits everyone: requests, candidate slots, availability, and decisions stay on this device.",
};
const screen = {
  id: "app",
  title: app.title,
  resourceUri: `ui://${app.appId}/app`,
  mimeType: "text/html;profile=mcp-app",
  displayModes: ["inline", "fullscreen"],
  connectDomains: [] as string[],
  source: "ui/src/App.tsx",
  screenSource: "ui/src/ChoseiScreen.tsx",
  sameAsAppBody: true,
};

const catalog = {
  schema: "awai.app.operations-catalog.v1",
  appId: app.appId,
  ontology: {
    rid: ir.ontology.rid ?? "ri.ontology.main.ontology.network-awai-app-chosei-v1",
    apiName: ir.ontology.apiName ?? "networkAwaiAppChosei",
    source: "osdk/ontology.json",
    metadataSource: "osdk/ontology-metadata.json",
  },
  objects,
  actions,
  functions,
};

const reads = objects.map((object) => ({
  name: `${snake(object.apiName)}_read`,
  operationId: `${snake(object.apiName)}_read`,
  title: `${object.displayName} を読む`,
  readOnly: true,
  destructive: false,
  openWorld: false,
  screen: screen.id,
  resourceUri: screen.resourceUri,
  sourceKind: "object" as const,
  sourceApiName: object.apiName,
  input: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 500 } }, additionalProperties: false },
}));
const functionReads = functions.map((fn) => ({
  name: snake(fn.apiName),
  operationId: snake(fn.apiName),
  title: `${fn.displayName} を読む`,
  readOnly: true,
  destructive: false,
  openWorld: false,
  screen: screen.id,
  resourceUri: screen.resourceUri,
  sourceKind: "function" as const,
  sourceApiName: fn.apiName,
  input: { type: "object", properties: {}, additionalProperties: false },
}));
const writes = actions.map((action) => ({
  name: snake(action.apiName),
  operationId: snake(action.apiName),
  title: action.displayName,
  readOnly: false,
  destructive: /delete|remove|clear|revoke|cancel/.test(action.apiName),
  openWorld: false,
  screen: screen.id,
  resourceUri: screen.resourceUri,
  sourceKind: "action" as const,
  sourceApiName: action.apiName,
  consentRequired: true,
  input: {
    type: "object",
    properties: Object.fromEntries(Object.entries(action.parameters).filter(([name]) => !["executionMode", "egressPermitted", "governanceStatus", "validationDigest"].includes(name))),
    required: action.required.filter((name) => !["executionMode", "egressPermitted", "governanceStatus", "validationDigest"].includes(name)),
    additionalProperties: false,
  },
}));
const operations = [...reads, ...functionReads, ...writes];

const descriptor = {
  schema: "awai.app.operations.v1",
  appId: app.appId,
  packageId: app.appId,
  prefix: "chosei",
  app,
  screen,
  operationsModule: "operations/chosei.mts",
  catalogPath: "operations/catalog.json",
  bridgeRegistration: {
    registry: "packages/itonami-mcp-app/apps.json",
    appId: app.appId,
    prefix: "chosei",
    operations: "../../apps/chosei/operations/chosei.mts",
  },
  operations,
  screenTools: [
    { name: "get_state", title: "Chosei の画面が状態を読む", readOnly: true, destructive: false, openWorld: false, visibility: ["app"], screen: screen.id },
    { name: "put_state", title: "Chosei の画面が状態を保存する", readOnly: false, destructive: true, openWorld: false, visibility: ["app"], screen: screen.id },
  ],
  mcpTools: operations.map((operation) => ({
    toolName: `chosei_${operation.name}`,
    operationId: operation.operationId,
    sourceKind: operation.sourceKind,
    sourceApiName: operation.sourceApiName,
    readOnly: operation.readOnly,
    destructive: operation.destructive,
    openWorld: operation.openWorld,
    consentRequired: !operation.readOnly,
    resourceUri: screen.resourceUri,
    screenId: screen.id,
  })),
  agUiMappings: [
    ...objects.map((object) => ({
      operationId: `${snake(object.apiName)}_read`, eventName: "STATE_SNAPSHOT", stateField: object.apiName,
      sourceKind: "object", sourceApiName: object.apiName, direction: "state", mappingStatus: "implemented",
    })),
    ...functions.map((fn) => ({
      operationId: snake(fn.apiName), eventName: "STATE_SNAPSHOT", stateField: fn.apiName,
      sourceKind: "function", sourceApiName: fn.apiName, direction: "output", mappingStatus: "implemented",
    })),
    ...actions.map((action) => ({
      operationId: snake(action.apiName), eventName: "ACTION_REQUEST", actionName: action.apiName,
      sourceKind: "action", sourceApiName: action.apiName, direction: "action", consentRequired: true, mappingStatus: "implemented",
    })),
  ],
  a2UiMappings: [
    ...objects.map((object) => ({
      operationId: `${snake(object.apiName)}_read`, surfaceId: `chosei-${kebab(object.apiName)}`, componentType: "List",
      dataField: object.apiName, sourceKind: "object", sourceApiName: object.apiName, mappingStatus: "implemented",
    })),
    ...actions.map((action) => ({
      operationId: snake(action.apiName), surfaceId: "chosei-actions", componentType: "Button", dataField: action.apiName,
      actionName: action.apiName, sourceKind: "action", sourceApiName: action.apiName, mappingStatus: "implemented",
    })),
    ...functions.map((fn) => ({
      operationId: snake(fn.apiName), surfaceId: "chosei-functions", componentType: "Text", dataField: fn.apiName,
      sourceKind: "function", sourceApiName: fn.apiName, mappingStatus: "implemented",
    })),
  ],
  catalog: { source: "osdk/ontology.json", objects: objects.map((object) => object.apiName), actions: actions.map((action) => action.apiName), functions: functions.map((fn) => fn.apiName), toolCount: operations.length },
};

if (process.argv.includes("--write")) {
  writeFileSync(resolve(root, "operations/catalog.json"), JSON.stringify(catalog, null, 2) + "\n");
  writeFileSync(resolve(root, "operations/descriptor.json"), JSON.stringify(descriptor, null, 2) + "\n");
  console.log(`Generated ${operations.length} Chosei operations (${reads.length} reads, ${writes.length} consent-gated writes)`);
} else if (process.argv.includes("--check")) {
  for (const [name, value] of [["catalog.json", catalog], ["descriptor.json", descriptor]]) {
    const current = readFileSync(resolve(root, "operations", name), "utf8");
    if (current !== JSON.stringify(value, null, 2) + "\n") {
      process.stderr.write(`operations/${name} is out of date; run node operations/generate.mts --write\n`);
      process.exit(1);
    }
  }
} else {
  process.stdout.write(JSON.stringify(descriptor, null, 2) + "\n");
}
