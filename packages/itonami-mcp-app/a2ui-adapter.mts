// Canonical A2UI 1.0 adapter for Awai app operations modules.
//
// Upstream contract: https://github.com/google/A2UI/blob/main/specification/v1_0/docs/a2ui_protocol.md
// and its JSON schemas in specification/v1_0/json. Pinned protocol version: 1.0.
// This adapter only produces declarative surfaces and renderer-to-agent envelopes;
// it never executes an app write. Action envelopes are handed back to the MCP
// server's operation-specific consent gate.

export const A2UI_PROTOCOL_VERSION = "1.0";
export const A2UI_BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

export interface A2UiOperation {
  name: string;
  readOnly: boolean;
  destructive: boolean;
  openWorld: boolean;
  sourceKind?: "object" | "action" | "function" | "screen";
  input?: Record<string, unknown>;
  screen?: string;
  visibility?: string[];
}

export interface A2UiAppModule {
  app: { appId: string; title?: string };
  operations: readonly A2UiOperation[];
}

export interface A2UiMapping {
  mappingId: string;
  packageId: string;
  operationId: string;
  surfaceId: string;
  componentType: string;
  dataField: string;
  actionName: string;
  sourceKind: "object" | "action" | "function" | "screen";
  sourceApiName: string;
  payloadSchema: string;
  operationsModule: string;
  bridgeModule: string;
  specVersion: string;
  mappingStatus: "implemented" | "planned";
  evidencePath: string;
}

export interface A2UiComponent {
  id: string;
  component: string;
  [key: string]: unknown;
}

export interface A2UiSurface {
  version: "1.0";
  createSurface: { surfaceId: string; catalogId: string; sendDataModel: true };
  updateComponents?: { surfaceId: string; components: A2UiComponent[] };
  updateDataModel?: { surfaceId: string; path?: string; value: unknown };
  deleteSurface?: { surfaceId: string };
}

/** Map each operations-module entry to A2UI 1.0 surface/component records. */
export function mapA2UiModule(
  mod: A2UiAppModule,
  evidencePath: string,
  prefix: string,
  binding: { operationsModule?: string; bridgeModule?: string; specVersion?: string } = {},
): A2UiMapping[] {
  const surfaceId = `${prefix}-${mod.app.appId}`;
  return mod.operations.map((operation) => {
    const operationId = `${mod.app.appId}:${operation.name}`;
    const base = {
      packageId: mod.app.appId,
      operationId,
      surfaceId,
      dataField: `${prefix}.${operation.name}`,
      sourceApiName: operation.name,
      payloadSchema: JSON.stringify(operation.input ?? { type: "object" }),
      operationsModule: binding.operationsModule ?? evidencePath,
      bridgeModule: binding.bridgeModule ?? "packages/itonami-mcp-app/a2ui-adapter.mts",
      specVersion: binding.specVersion ?? A2UI_PROTOCOL_VERSION,
      mappingStatus: "implemented" as const,
      evidencePath,
    };
    if (operation.readOnly) {
      const isFunction = operation.sourceKind === "function";
      return {
        ...base,
        mappingId: `${mod.app.appId}:a2ui:${operation.name}:${isFunction ? "Text" : "List"}`,
        componentType: isFunction ? "Text" : "List",
        actionName: "",
        sourceKind: isFunction ? "function" as const : "object" as const,
      };
    }
    return {
      ...base,
      mappingId: `${mod.app.appId}:a2ui:${operation.name}:Button`,
      componentType: "Button",
      actionName: `${prefix}_${operation.name}`,
      sourceKind: "action" as const,
    };
  });
}

/** Project the operations module into A2UI 1.0 surface messages for a renderer. */
export function buildA2UiSurface(
  mod: A2UiAppModule,
  prefix: string,
): A2UiSurface[] {
  const surfaceId = `${prefix}-${mod.app.appId}`;
  const components: A2UiComponent[] = [];
  const children: string[] = [];
  mod.operations.forEach((operation, index) => {
    const id = `op_${index}`;
    const field = `${prefix}.${operation.name}`;
    if (operation.readOnly) {
      if (operation.sourceKind === "function") {
        components.push({ id, component: "Text", text: { "@path": `/${field}` } });
      } else {
        components.push({ id, component: "List", children: { componentId: `${id}_item`, path: `/${field}` } });
        components.push({ id: `${id}_item`, component: "Text", text: { "@path": `/${field}` } });
      }
    } else {
      const labelId = `op_${index}_label`;
      components.push(
        { id: labelId, component: "Text", text: operation.name },
        {
          id,
          component: "Button",
          child: labelId,
          variant: operation.destructive ? "primary" : "default",
          action: { event: { name: `${prefix}_${operation.name}`, context: { operation: operation.name } } },
        },
      );
    }
    children.push(id);
    if (operation.readOnly && operation.sourceKind !== "function") children.push(`${id}_item`);
  });
  components.unshift({ id: "root", component: "Column", children });
  return [
    { version: "1.0", createSurface: { surfaceId, catalogId: A2UI_BASIC_CATALOG_ID, sendDataModel: true } },
    { version: "1.0", updateComponents: { surfaceId, components } },
  ];
}

/** Build the A2UI 1.0 MCP extension metadata for a tool result. */
export function buildA2UiToolMetadata(
  mod: A2UiAppModule,
  prefix: string,
  value: unknown,
): { "org.a2ui/ui": { mimeType: "application/a2ui+json"; messages: A2UiSurface[] } } {
  return {
    "org.a2ui/ui": {
      mimeType: "application/a2ui+json",
      messages: buildA2UiSurface(mod, prefix).concat([buildA2UiDataUpdate(mod, prefix, "state", value)]),
    },
  };
}

/** Build an A2UI 1.0 data-model update for one read-only state field. */
export function buildA2UiDataUpdate(
  mod: A2UiAppModule,
  prefix: string,
  operationName: string,
  value: unknown,
): A2UiSurface {
  return {
    version: "1.0",
    updateDataModel: { surfaceId: `${prefix}-${mod.app.appId}`, path: `/${prefix}.${operationName}`, value },
  };
}

/** Build the A2UI 1.0 renderer-to-agent action envelope for a mapped button. */
export function buildA2UiAction(
  actionName: string,
  surfaceId: string,
  sourceComponentId: string,
  context: Record<string, unknown>,
  timestamp = new Date().toISOString(),
): { version: "1.0"; action: { name: string; surfaceId: string; sourceComponentId: string; timestamp: string; context: Record<string, unknown> } } {
  return { version: "1.0", action: { name: actionName, surfaceId, sourceComponentId, timestamp, context } };
}

/** Build an A2UI 1.0 renderer error envelope for a failed local validation. */
export function buildA2UiError(
  surfaceId: string,
  code: string,
  message: string,
  path?: string,
): { version: "1.0"; error: { code: string; message: string; surfaceId: string; path?: string } } {
  return { version: "1.0", error: { code, message, surfaceId, ...(path ? { path } : {}) } };
}

/** Validate the A2UI envelopes emitted by this adapter against the 1.0 wire shape. */
export function validateA2UiMessage(message: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (!message || typeof message !== "object") return ["A2UI message must be an object"];
  if (message.version !== "1.0") errors.push("A2UI version must be 1.0");
  const keys = ["createSurface", "updateComponents", "updateDataModel", "deleteSurface", "action", "callAgentFunction", "rendererFunctionResponse", "error"];
  const present = keys.filter((key) => key in message);
  if (present.length !== 1) errors.push("A2UI message must contain exactly one envelope");
  const envelope = present[0];
  if (envelope === "createSurface") {
    const value = message.createSurface as Record<string, unknown> | undefined;
    if (typeof value?.surfaceId !== "string" || !value.surfaceId) errors.push("createSurface requires surfaceId");
    if (value?.components !== undefined && !Array.isArray(value.components)) errors.push("createSurface components must be an array");
  } else if (envelope === "updateComponents") {
    const value = message.updateComponents as Record<string, unknown> | undefined;
    if (typeof value?.surfaceId !== "string" || !Array.isArray(value?.components)) errors.push("updateComponents requires surfaceId and components");
    else for (const component of value.components as Array<Record<string, unknown>>) {
      if (typeof component?.id !== "string" || typeof component?.component !== "string") errors.push("each component requires id and component");
      if (component?.component === "Surface") errors.push("Surface is reserved and cannot be sent by an agent");
    }
  } else if (envelope === "updateDataModel") {
    const value = message.updateDataModel as Record<string, unknown> | undefined;
    if (typeof value?.surfaceId !== "string" || !("value" in (value ?? {}))) errors.push("updateDataModel requires surfaceId and value");
  } else if (envelope === "deleteSurface") {
    const value = message.deleteSurface as Record<string, unknown> | undefined;
    if (typeof value?.surfaceId !== "string") errors.push("deleteSurface requires surfaceId");
  } else if (envelope === "action") {
    const value = message.action as Record<string, unknown> | undefined;
    if (typeof value?.name !== "string" || typeof value?.surfaceId !== "string" || typeof value?.sourceComponentId !== "string" || typeof value?.timestamp !== "string" || !value?.context || typeof value.context !== "object") {
      errors.push("action requires name, surfaceId, sourceComponentId, timestamp and context");
    }
  } else if (envelope === "error") {
    const value = message.error as Record<string, unknown> | undefined;
    if (typeof value?.code !== "string" || typeof value?.message !== "string") errors.push("error requires code and message");
  }
  return errors;
}

/** Resolve an A2UI data binding or literal for a surface data model. */
export function resolveA2UiBinding(value: unknown, data: Record<string, unknown>): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const binding = value as Record<string, unknown>;
  if (typeof binding["@path"] === "string") {
    const path = binding["@path"];
    if (!path.startsWith("/")) return undefined;
    return path.slice(1).split("/").reduce<unknown>((current: any, part) => current?.[part.replaceAll("~1", "/").replaceAll("~0", "~")], data);
  }
  return value;
}
