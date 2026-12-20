// Generates operations/descriptor.json from osdk/ontology.json and
// osdk/ontology-metadata.json. The descriptor is the shared source for the
// operations module, MCP tool mappings, AG-UI mappings and A2UI mappings.
// Run with --write after an ontology change.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const source = resolve(repo, "osdk/ontology.json");
const metadataSource = resolve(repo, "osdk/ontology-metadata.json");
const conf = JSON.parse(readFileSync(resolve(repo, "src-tauri/tauri.conf.json"), "utf8"));
const target = resolve(repo, "operations/descriptor.json");

type TypeRef = { type: string; [key: string]: unknown };
type Param = {
  dataType: TypeRef;
  description?: string;
  displayName?: string;
  required?: boolean;
  validation?: { defaultValidation?: { allowedValues?: { options?: Array<{ value: unknown }> } } };
};

const ontology: any = JSON.parse(readFileSync(source, "utf8")).ontology;
const metadata: any = JSON.parse(readFileSync(metadataSource, "utf8"));

function jsonType(t: TypeRef): Record<string, unknown> {
  switch (t.type) {
    case "string": return { type: "string" };
    case "boolean": return { type: "boolean" };
    case "integer": return { type: "integer" };
    case "long": return { type: "integer" };
    case "timestamp": return { type: "string", format: "date-time" };
    case "object": return { type: "object", additionalProperties: true };
    case "array": return { type: "array" };
    default: return {};
  }
}

function actionInput(action: any): Record<string, unknown> {
  const validations = action.actionType.actionTypeLogic.validation.parameterValidations;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [name, entry] of Object.entries(validations)) {
    const validation = entry.defaultValidation?.validation;
    const allowed = validation?.allowedValues;
    const options = allowed?.type === "oneOf" ? allowed.oneOf?.oneOf?.labelledValues ?? [] : [];
    const enumValues = options.map((option) => option.value?.string).filter((value): value is string => typeof value === "string");
    // The generated metadata wraps parameters under the action type. Keep its
    // primitive shape; object references use an object schema and are resolved
    // by the local OSDK runtime from either a primary key or { primaryKey }.
    const parameter = action.actionType.metadata.parameters?.[name];
    const dataType = (parameter?.type ?? { type: "string" }) as TypeRef;
    properties[name] = {
      ...jsonType(dataType),
      ...(enumValues.length ? { enum: enumValues } : {}),
    };
    if (validation?.required?.type === "required") required.push(name);
  }
  return { type: "object", properties, required, additionalProperties: false };
}

const objects = Object.entries(ontology.objectTypes).map(([apiName, entry]) => ({
  apiName,
  displayName: entry.objectType.displayMetadata?.displayName ?? apiName,
  description: entry.objectType.displayMetadata?.description ?? "",
  primaryKey: entry.objectType.primaryKeys[0] ?? "",
  titleProperty: entry.objectType.titlePropertyTypeRid ?? "",
  properties: Object.keys(entry.objectType.propertyTypes),
})).sort((a, b) => a.apiName.localeCompare(b.apiName));

const actions = Object.entries(ontology.actionTypes).map(([apiName, entry]) => {
  const action = entry.actionType;
  const rule = action.actionTypeLogic.logic?.rules?.[0] ?? {};
  const objectType = action.metadata.entities?.affectedObjectTypes?.[0] ?? Object.values(rule)[0]?.objectTypeId ?? "";
  return {
    apiName,
    displayName: action.metadata.displayName ?? apiName,
    description: action.metadata.description ?? "",
    objectType,
    input: actionInput(entry),
    destructive: rule.type === "deleteObjectRule",
  };
}).sort((a, b) => a.apiName.localeCompare(b.apiName));

const functions = Object.keys(metadata.queryTypes ?? {}).sort();
const queryInput = (name: string) => {
  const parameters = metadata.queryTypes[name]?.parameters ?? {};
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [parameterName, parameter] of Object.entries(parameters) as Array<[string, any]>) {
    properties[parameterName] = { ...jsonType(parameter.dataType), ...(parameter.description ? { description: parameter.description } : {}) };
    if (parameter.required) required.push(parameterName);
  }
  return { type: "object", properties, required, additionalProperties: false };
};
const objectNames = objects.map((object) => object.apiName);
const actionNames = actions.map((action) => action.apiName);
const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const readOperation = (apiName: string) => `list_${snake(apiName)}`;
const actionOperation = (apiName: string) => snake(apiName);
const operations = [
  ...objects.map((object) => ({
    name: readOperation(object.apiName),
    title: `${object.displayName}を読む`,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: "app",
    input: { type: "object", properties: { [object.primaryKey]: { type: "string" } }, additionalProperties: false },
  })),
  ...actions.map((action) => ({
    name: actionOperation(action.apiName),
    title: action.displayName,
    readOnly: false,
    destructive: action.destructive,
    openWorld: false,
    screen: "app",
    input: action.input,
  })),
  ...functions.map((name) => ({
    name: snake(name),
    title: metadata.queryTypes[name].displayName ?? name,
    readOnly: true,
    destructive: false,
    openWorld: false,
    screen: "app",
    input: queryInput(name),
  })),
];
const catalog = {
  schema: "awai.app.operations.v1",
  appId: "network.awai.shashin",
  packageId: "network.awai.shashin",
  app: {
    appId: "network.awai.shashin",
    title: conf.productName,
    version: conf.version,
    description: "Photos: albums, people, favorites, edits and sharing on this device.",
  },
  screen: { id: "app", title: conf.productName, displayModes: ["inline", "fullscreen"], connectDomains: [] },
  operationsModule: "operations/shashin.mts",
  bridgeRegistration: {
    registry: "packages/itonami-mcp-app/apps.json",
    appId: "network.awai.shashin",
    prefix: "shashin",
    operations: "../../apps/shashin/operations/shashin.mts",
  },
  operations,
  screenTools: [
    { name: "get_state", title: "画面の状態を読む", readOnly: true, destructive: false, openWorld: false, visibility: ["app"], screen: "app" },
    { name: "put_state", title: "画面の状態を保存する", readOnly: false, destructive: true, openWorld: false, visibility: ["app"], screen: "app" },
  ],
  mcpTools: [
    ...objects.map((object) => ({ toolName: `shashin_${readOperation(object.apiName)}`, operationId: readOperation(object.apiName), readOnly: true, destructive: false, openWorld: false, consentRequired: false, resourceUri: "ui://network.awai.shashin/app" })),
    ...actions.map((action) => ({ toolName: `shashin_${actionOperation(action.apiName)}`, operationId: actionOperation(action.apiName), readOnly: false, destructive: action.destructive, openWorld: false, consentRequired: true, resourceUri: "ui://network.awai.shashin/app" })),
    ...functions.map((name) => ({ toolName: `shashin_${snake(name)}`, operationId: snake(name), readOnly: true, destructive: false, openWorld: false, consentRequired: false, resourceUri: "ui://network.awai.shashin/app" })),
  ],
  agUiMappings: operations.map((operation) => ({
    operationId: operation.name,
    eventName: operation.readOnly ? "STATE_SNAPSHOT" : "ACTION_REQUEST",
    ...(operation.readOnly ? { stateField: operation.name } : { actionName: operation.name }),
    sourceKind: operation.name.startsWith("list_") ? "object" : operation.name in actionNames.reduce((all: Record<string, boolean>, name) => ({ ...all, [name]: true }), {}) ? "action" : "function",
    sourceApiName: operation.name,
    direction: operation.readOnly ? "state" : "action",
    mappingStatus: "implemented",
  })),
  a2UiMappings: operations.map((operation) => ({
    operationId: operation.name,
    surfaceId: operation.name.startsWith("list_") ? `shashin-${operation.name.slice(5).replaceAll("_", "-")}` : operation.readOnly ? "shashin-functions" : "shashin-actions",
    componentType: operation.name.startsWith("list_") ? "List" : operation.readOnly ? "Text" : "Button",
    dataField: operation.name.startsWith("list_") ? operation.name.slice(5) : operation.name,
    ...(operation.readOnly ? {} : { actionName: operation.name }),
    sourceKind: operation.name.startsWith("list_") ? "object" : operation.readOnly ? "function" : "action",
    sourceApiName: operation.name,
    mappingStatus: "implemented",
  })),
  catalog: { source: "osdk/ontology.json", objects: objectNames, actions: actionNames, functions, toolCount: objects.length + actions.length + functions.length },
  sourceSha256: await (async () => {
    const { createHash } = await import("node:crypto");
    return createHash("sha256").update(readFileSync(source)).digest("hex");
  })(),
};

const rendered = JSON.stringify(catalog, null, 2) + "\n";
if (process.argv.includes("--write")) writeFileSync(target, rendered);
else if (readFileSync(target, "utf8") !== rendered) {
  console.error("operations/descriptor.json is stale; run node operations/generate-catalog.mts --write");
  process.exit(1);
}
console.log(`${catalog.packageId}: ${catalog.catalog.toolCount} operations (${objects.length} reads, ${actions.length} writes, ${functions.length} functions)`);
