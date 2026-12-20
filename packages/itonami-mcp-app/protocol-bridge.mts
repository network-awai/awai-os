// Canonical bridge-side contract for Awai app protocol compatibility (item 1364, AWAI-4388/4389).
//
// The ontology source is android/agent-home/design/dapp-package-ontology.mts. This module is the
// bridge-side validator and matrix generator for the same operations module and descriptor source.
// It never claims a live connection from a manifest alone: connected/pilot status requires an
// actual bridge entry or an existing MCP Apps screen, while adapter-ready means the OSDK ontology
// and app source are present and can be adapted without claiming runtime compatibility.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildAgUiTools, mapAgUiModule } from "./ag-ui-adapter.mts";
import { mapA2UiModule } from "./a2ui-adapter.mts";
import { buildAgUiActionEvents, buildAgUiActionResult, buildAgUiRunFinished, buildAgUiRunStarted, buildAgUiStateSnapshot } from "./ag-ui-adapter.mts";
import { buildA2UiAction, buildA2UiSurface, buildA2UiToolMetadata } from "./a2ui-adapter.mts";

export const STANDARD_13 = [
  "shashin",
  "renrakusaki",
  "burauza",
  "memo",
  "ongaku",
  "yotei",
  "chosei",
  "bunsho",
  "otegami",
  "hozon",
  "yoro",
  "fairu",
  "kensaku",
] as const;

export type StandardApp = (typeof STANDARD_13)[number];
export type ProtocolName = "mcp-app" | "ag-ui" | "a2ui" | "agent-plugin";
export type CompatibilityStatus = "connected" | "pilot" | "adapter-ready" | "missing" | "unknown";

export interface ProtocolCapability {
  capabilityId: string;
  packageId: string;
  protocol: ProtocolName;
  specVersion: string;
  status: CompatibilityStatus;
  sourceModule: string;
  descriptorPath: string;
  bridgeModule: string;
  bridgeRegistration: string;
  evidencePath: string;
  consentMode: string;
  notes: string;
}

export interface McpToolMapping {
  mappingId: string;
  packageId: string;
  operationId: string;
  toolName: string;
  sourceKind: "object" | "action" | "function";
  sourceApiName: string;
  resourceUri: string;
  screenId: string;
  inputSchema: string;
  mappingStatus: "implemented" | "planned";
  readOnly: boolean;
  destructive: boolean;
  openWorld: boolean;
  consentRequired: boolean;
  evidencePath: string;
}

export interface AgUiMapping {
  mappingId: string;
  packageId: string;
  operationId: string;
  eventName: string;
  stateField: string;
  actionName: string;
  sourceKind: "object" | "action" | "function";
  sourceApiName: string;
  direction: "input" | "output" | "state" | "action";
  payloadSchema: string;
  operationsModule: string;
  bridgeModule: string;
  specVersion: string;
  mappingStatus: "implemented" | "planned";
  evidencePath: string;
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

export interface AgentPluginInstallTarget {
  targetId: string;
  packageId: string;
  targetKind: "agent-plugin" | "codex-plugin" | "claude-plugin" | "mcp-server" | "mcp-apps";
  installer: "agent-plugins.org" | "codex" | "claude-code" | "mcp";
  manifestPath: string;
  mcpManifestPath: string;
  serverEntry: string;
  transport: "stdio" | "streamable-http" | "manifest-only";
  specVersion: string;
  status: CompatibilityStatus;
  evidencePath: string;
}

export interface AppProtocolCompatibility {
  compatibilityId: string;
  appId: string;
  packageId: string;
  appName: string;
  repo: string;
  sourceRevision: string;
  mcpApp: CompatibilityStatus;
  agUi: CompatibilityStatus;
  a2ui: CompatibilityStatus;
  agentPlugin: CompatibilityStatus;
  overallStatus: CompatibilityStatus;
  evidencePaths: string;
  notes: string;
}

export interface AppEvidence {
  app: StandardApp;
  repo: string;
  appId: string;
  packageId: string;
  /** Android package identity when it differs from the bridge/package identity. */
  androidAppId?: string | null;
  /** Tauri desktop identifier when it differs from the bridge/Android identity. */
  tauriAppId?: string | null;
  sourceRevision: string;
  tauriConf: string;
  ontologyPath: string;
  ontologyCounts: { objects: number; actions: number; functions: number };
  operationsModule: string | null;
  descriptorPath: string | null;
  /** MCP Apps screen ids (for example "app"), not UI source paths. */
  screens: string[];
  bridgeModule: string | null;
  /** apps.json entry that registers this app's operations module with the shared bridge. */
  bridgeRegistration?: string | null;
  /** The app operations module has opted into the shared AG-UI 1.0 adapter. */
  agUiMappingImplemented?: boolean;
  /** The app operations module has opted into the shared A2UI 1.0 adapter. */
  a2uiMappingImplemented?: boolean;
  evidencePaths: string[];
}

export interface BridgeRegistry {
  schema: "awai.protocol-bridge.v1";
  ontologySource: string;
  ontologyCompiled: string;
  protocols: Array<{
    protocol: ProtocolName;
    specVersion: string;
    transport: string;
    bridgeModule: string;
    consentMode: string;
  }>;
  capabilities: ProtocolCapability[];
  mcpTools: McpToolMapping[];
  agUiMappings: AgUiMapping[];
  a2UiMappings: A2UiMapping[];
  agentPluginTargets: AgentPluginInstallTarget[];
  compatibility: AppProtocolCompatibility[];
}

export interface CompatibilityEvidenceFixture {
  schema: "awai.standard13.protocol-evidence.v1";
  capturedAt: string;
  note: string;
  ontologyCatalog: Record<StandardApp, { objects: string[]; actions: string[]; functions: string[] }>;
  apps: AppEvidence[];
}

export type AppOperationsModule = {
  app: { appId: string; title?: string; version?: string; description?: string };
  operations: ReadonlyArray<{
    name: string;
    title?: string;
    readOnly: boolean;
    destructive: boolean;
    openWorld: boolean;
    input?: Record<string, unknown>;
    screen?: string;
    visibility?: string[];
  }>;
};

export interface ImplementedProtocolMappings {
  agUi?: boolean;
  a2ui?: boolean;
}

const MCP_PROTOCOL_VERSION = "2025-11-25";
export const AG_UI_SPEC_VERSION = "1.0";
export const A2UI_SPEC_VERSION = "1.0";
const AGENT_PLUGIN_SPEC_VERSION = "1.0.0";
export const AG_UI_BRIDGE_MODULE = "packages/itonami-mcp-app/ag-ui-adapter.mts";
export const A2UI_BRIDGE_MODULE = "packages/itonami-mcp-app/a2ui-adapter.mts";

const statusRank: Record<CompatibilityStatus, number> = {
  missing: 0,
  unknown: 1,
  "adapter-ready": 2,
  pilot: 3,
  connected: 4,
};

export function aggregateStatus(statuses: CompatibilityStatus[]): CompatibilityStatus {
  return statuses.reduce<CompatibilityStatus>((best, status) =>
    statusRank[status] > statusRank[best] ? status : best, "missing");
}

export function deriveProtocolStatus(
  evidence: AppEvidence,
  protocol: ProtocolName,
  mappings: ImplementedProtocolMappings = {},
): CompatibilityStatus {
  const bridgeRegistered = Boolean(evidence.bridgeModule && evidence.bridgeRegistration);
  const hasCatalog = evidence.ontologyCounts.objects > 0;
  if (protocol === "mcp-app") {
    if (bridgeRegistered && evidence.operationsModule && evidence.screens.length > 0 && hasCatalog) return "connected";
    if (evidence.operationsModule && evidence.screens.length > 0) return "pilot";
    if (hasCatalog) return "adapter-ready";
    return "missing";
  }
  if (protocol === "agent-plugin") {
    // The 2026-12-10 owner premise installs the single Itonami MCP app once through
    // plugin.json + mcp.json. Awai apps do not carry per-app agent plugins.
    if (bridgeRegistered && evidence.operationsModule) return "connected";
    if (evidence.operationsModule) return "adapter-ready";
    return "missing";
  }
  if (protocol === "ag-ui") {
    if (bridgeRegistered && evidence.operationsModule && hasCatalog && mappings.agUi === true) return "connected";
    if (evidence.operationsModule || evidence.ontologyCounts.objects > 0) return "adapter-ready";
    return "missing";
  }
  if (protocol === "a2ui") {
    if (bridgeRegistered && evidence.operationsModule && hasCatalog && mappings.a2ui === true) return "connected";
    if (evidence.operationsModule || evidence.ontologyCounts.objects > 0) return "adapter-ready";
    return "missing";
  }
  if (evidence.operationsModule || evidence.ontologyCounts.objects > 0) return "adapter-ready";
  return "missing";
}

export function buildCompatibilityRow(
  evidence: AppEvidence,
  mappings: ImplementedProtocolMappings = {},
): AppProtocolCompatibility {
  const mcpApp = deriveProtocolStatus(evidence, "mcp-app");
  const agUi = deriveProtocolStatus(evidence, "ag-ui", mappings);
  const a2ui = deriveProtocolStatus(evidence, "a2ui", mappings);
  const agentPlugin = deriveProtocolStatus(evidence, "agent-plugin");
  return {
    compatibilityId: `${evidence.appId}:standard13`,
    appId: evidence.app,
    packageId: evidence.packageId,
    appName: evidence.app,
    repo: evidence.repo,
    sourceRevision: evidence.sourceRevision,
    mcpApp,
    agUi,
    a2ui,
    agentPlugin,
    overallStatus: aggregateStatus([mcpApp, agUi, a2ui, agentPlugin]),
    evidencePaths: evidence.evidencePaths.join("; "),
    notes: "Derived from pinned source evidence; no live runtime qualification is implied.",
  };
}

export function buildProtocolRegistry(
  fixture: CompatibilityEvidenceFixture,
  operationModules: Partial<Record<StandardApp, AppOperationsModule>> = {},
): BridgeRegistry {
  if (fixture.schema !== "awai.standard13.protocol-evidence.v1") {
    throw new Error(`unexpected evidence schema: ${fixture.schema}`);
  }
  if (fixture.apps.length !== STANDARD_13.length) {
    throw new Error(`expected ${STANDARD_13.length} standard apps, found ${fixture.apps.length}`);
  }
  const seen = new Set<string>();
  for (const app of fixture.apps) {
    if (!(STANDARD_13 as readonly string[]).includes(app.app)) throw new Error(`unknown standard app: ${app.app}`);
    if (seen.has(app.app)) throw new Error(`duplicate standard app: ${app.app}`);
    seen.add(app.app);
  }
  for (const app of STANDARD_13) {
    if (!seen.has(app)) throw new Error(`missing standard app: ${app}`);
  }

  const implementedByApp = new Map<StandardApp, ImplementedProtocolMappings>();
  for (const evidence of fixture.apps) {
    const operationModule = operationModules[evidence.app];
    const bridgeRegistered = Boolean(evidence.bridgeModule && (evidence.bridgeRegistration || evidence.operationsModule && evidence.screens.length > 0));
    const hasCatalog = evidence.ontologyCounts.objects > 0;
    if (!operationModule || !bridgeRegistered || !hasCatalog || (evidence.agUiMappingImplemented !== true && evidence.a2uiMappingImplemented !== true)) {
      implementedByApp.set(evidence.app, { agUi: false, a2ui: false });
      continue;
    }
    const evidencePath = evidence.operationsModule ?? evidence.ontologyPath;
    const binding = { operationsModule: evidence.operationsModule ?? evidence.ontologyPath, bridgeModule: evidence.bridgeModule ?? undefined, specVersion: AG_UI_SPEC_VERSION };
    const agUiMappings = mapAgUiModule(operationModule, evidencePath, evidence.app, binding);
    const a2uiMappings = mapA2UiModule(operationModule, evidencePath, evidence.app, { ...binding, specVersion: A2UI_SPEC_VERSION });
    implementedByApp.set(evidence.app, {
      agUi: evidence.agUiMappingImplemented === true && agUiMappings.length > 0 && agUiMappings.every((mapping) => mapping.mappingStatus === "implemented"),
      a2ui: evidence.a2uiMappingImplemented === true && a2uiMappings.length > 0 && a2uiMappings.every((mapping) => mapping.mappingStatus === "implemented"),
    });
  }
  const compatibility = fixture.apps.map((evidence) => buildCompatibilityRow(evidence, implementedByApp.get(evidence.app)));
  const capabilities: ProtocolCapability[] = [];
  const mcpTools: McpToolMapping[] = [];
  const agUiMappings: AgUiMapping[] = [];
  const a2UiMappings: A2UiMapping[] = [];
  const agentPluginTargets: AgentPluginInstallTarget[] = [];

  for (const evidence of fixture.apps) {
    const row = compatibility.find((item) => item.appId === evidence.app)!;
    const operationModule = operationModules[evidence.app];
    const bridgeRegistered = Boolean(evidence.bridgeModule && (evidence.bridgeRegistration || evidence.operationsModule && evidence.screens.length > 0));
    const hasCatalog = evidence.ontologyCounts.objects > 0;
    const mappings = implementedByApp.get(evidence.app);
    for (const protocol of ["mcp-app", "ag-ui", "a2ui", "agent-plugin"] as const) {
      const status = protocol === "mcp-app" ? row.mcpApp : protocol === "ag-ui" ? row.agUi : protocol === "a2ui" ? row.a2ui : row.agentPlugin;
      capabilities.push({
        capabilityId: `${evidence.packageId}:${protocol}`,
        packageId: evidence.packageId,
        protocol,
        specVersion: protocol === "mcp-app" ? MCP_PROTOCOL_VERSION : protocol === "agent-plugin" ? AGENT_PLUGIN_SPEC_VERSION : protocol === "ag-ui" ? AG_UI_SPEC_VERSION : A2UI_SPEC_VERSION,
        status,
        sourceModule: evidence.operationsModule ?? (evidence.ontologyPath ? evidence.ontologyPath : "missing"),
        descriptorPath: evidence.descriptorPath ?? "",
        bridgeModule: protocol === "agent-plugin"
          ? (evidence.bridgeModule ? "packages/itonami-mcp-app/plugin.json" : "")
          : protocol === "ag-ui"
            ? (evidence.bridgeModule ? AG_UI_BRIDGE_MODULE : "")
            : protocol === "a2ui"
              ? (evidence.bridgeModule ? A2UI_BRIDGE_MODULE : "")
              : (evidence.bridgeModule ?? ""),
        bridgeRegistration: evidence.bridgeRegistration ?? "",
        evidencePath: evidence.evidencePaths.join("; "),
        consentMode: protocol === "mcp-app" ? "elicitation" : protocol === "agent-plugin" ? "host-managed" : protocol === "ag-ui" || protocol === "a2ui" ? "elicitation" : "none",
        notes: status === "adapter-ready"
          ? protocol === "ag-ui" || protocol === "a2ui"
            ? "OSDK source exists; this app has not opted into the implemented adapter and bridge registration."
            : "OSDK source exists; bridge adapter is not implemented."
          : status === "pilot"
            ? "Operations module and screen exist; in-process pilot only."
            : status === "connected"
              ? "Bridge registration and operations module exist."
              : "No direct bridge evidence.",
      });
    }
    const catalog = fixture.ontologyCatalog[evidence.app];
    if (!catalog) throw new Error(`missing ontology catalog: ${evidence.app}`);
    for (const objectName of catalog.objects) {
      const operationId = `${evidence.packageId}:object:${objectName}`;
      const toolName = `${evidence.app}_${objectName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()}_read`;
      mcpTools.push({
        mappingId: `${evidence.packageId}:mcp:${toolName}`,
        packageId: evidence.packageId,
        operationId,
        toolName,
        sourceKind: "object",
        sourceApiName: objectName,
        resourceUri: evidence.screens[0] ? `ui://${evidence.packageId}/${evidence.screens[0]}` : "",
        screenId: evidence.screens[0] ?? "",
        inputSchema: JSON.stringify({ type: "object", properties: {}, additionalProperties: false }),
        mappingStatus: "planned",
        readOnly: true,
        destructive: false,
        openWorld: false,
        consentRequired: false,
        evidencePath: evidence.ontologyPath,
      });
      agUiMappings.push({
        mappingId: `${evidence.packageId}:ag-ui:${objectName}`,
        packageId: evidence.packageId,
        operationId,
        eventName: "STATE_SNAPSHOT",
        stateField: objectName,
        actionName: "",
        sourceKind: "object",
        sourceApiName: objectName,
        direction: "state",
        payloadSchema: JSON.stringify({ type: "object", description: `${objectName} state snapshot` }),
        operationsModule: evidence.operationsModule ?? evidence.ontologyPath,
        bridgeModule: evidence.bridgeModule ?? "",
        specVersion: AG_UI_SPEC_VERSION,
        mappingStatus: operationModule && bridgeRegistered && hasCatalog && mappings?.agUi === true ? "implemented" : "planned",
        evidencePath: evidence.ontologyPath,
      });
      a2UiMappings.push({
        mappingId: `${evidence.packageId}:a2ui:${objectName}:List`,
        packageId: evidence.packageId,
        operationId,
        surfaceId: `${evidence.app}-${objectName}`,
        componentType: "List",
        dataField: objectName,
        actionName: "",
        sourceKind: "object",
        sourceApiName: objectName,
        payloadSchema: JSON.stringify({ type: "array", items: { type: "object" } }),
        operationsModule: evidence.operationsModule ?? evidence.ontologyPath,
        bridgeModule: evidence.bridgeModule ?? "",
        specVersion: A2UI_SPEC_VERSION,
        mappingStatus: operationModule && bridgeRegistered && hasCatalog && mappings?.a2ui === true ? "implemented" : "planned",
        evidencePath: evidence.ontologyPath,
      });
    }
    for (const actionName of catalog.actions) {
      const operationId = `${evidence.packageId}:action:${actionName}`;
      const toolName = `${evidence.app}_${actionName.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase()}`;
      mcpTools.push({
        mappingId: `${evidence.packageId}:mcp:${toolName}`,
        packageId: evidence.packageId,
        operationId,
        toolName,
        sourceKind: "action",
        sourceApiName: actionName,
        resourceUri: evidence.screens[0] ? `ui://${evidence.packageId}/${evidence.screens[0]}` : "",
        screenId: evidence.screens[0] ?? "",
        inputSchema: JSON.stringify({ type: "object", properties: {}, additionalProperties: false }),
        mappingStatus: "planned",
        readOnly: false,
        destructive: false,
        openWorld: false,
        consentRequired: true,
        evidencePath: evidence.ontologyPath,
      });
      agUiMappings.push({
        mappingId: `${evidence.packageId}:ag-ui:${actionName}`,
        packageId: evidence.packageId,
        operationId,
        eventName: "ACTION_REQUEST",
        stateField: "",
        actionName,
        sourceKind: "action",
        sourceApiName: actionName,
        direction: "action",
        payloadSchema: JSON.stringify({ type: "object", description: `${actionName} action payload` }),
        operationsModule: evidence.operationsModule ?? evidence.ontologyPath,
        bridgeModule: evidence.bridgeModule ?? "",
        specVersion: AG_UI_SPEC_VERSION,
        mappingStatus: operationModule && bridgeRegistered && hasCatalog && mappings?.agUi === true ? "implemented" : "planned",
        evidencePath: evidence.ontologyPath,
      });
      a2UiMappings.push({
        mappingId: `${evidence.packageId}:a2ui:${actionName}:Button`,
        packageId: evidence.packageId,
        operationId,
        surfaceId: `${evidence.app}-actions`,
        componentType: "Button",
        dataField: actionName,
        actionName,
        sourceKind: "action",
        sourceApiName: actionName,
        payloadSchema: JSON.stringify({ type: "object", description: `${actionName} action payload` }),
        operationsModule: evidence.operationsModule ?? evidence.ontologyPath,
        bridgeModule: evidence.bridgeModule ?? "",
        specVersion: A2UI_SPEC_VERSION,
        mappingStatus: operationModule && bridgeRegistered && hasCatalog && mappings?.a2ui === true ? "implemented" : "planned",
        evidencePath: evidence.ontologyPath,
      });
    }
    for (const functionName of catalog.functions) {
      const operationId = `${evidence.packageId}:function:${functionName}`;
      const toolName = `${evidence.app}_${functionName.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase()}`;
      mcpTools.push({
        mappingId: `${evidence.packageId}:mcp:${toolName}`,
        packageId: evidence.packageId,
        operationId,
        toolName,
        sourceKind: "function",
        sourceApiName: functionName,
        resourceUri: evidence.screens[0] ? `ui://${evidence.packageId}/${evidence.screens[0]}` : "",
        screenId: evidence.screens[0] ?? "",
        inputSchema: JSON.stringify({ type: "object", properties: {}, additionalProperties: false }),
        mappingStatus: "planned",
        readOnly: true,
        destructive: false,
        openWorld: false,
        consentRequired: false,
        evidencePath: evidence.ontologyPath,
      });
      agUiMappings.push({
        mappingId: `${evidence.packageId}:ag-ui:${functionName}`,
        packageId: evidence.packageId,
        operationId,
        eventName: "STATE_SNAPSHOT",
        stateField: functionName,
        actionName: "",
        sourceKind: "function",
        sourceApiName: functionName,
        direction: "output",
        payloadSchema: JSON.stringify({ type: "object", description: `${functionName} result` }),
        operationsModule: evidence.operationsModule ?? evidence.ontologyPath,
        bridgeModule: evidence.bridgeModule ?? "",
        specVersion: AG_UI_SPEC_VERSION,
        mappingStatus: operationModule && bridgeRegistered && hasCatalog && mappings?.agUi === true ? "implemented" : "planned",
        evidencePath: evidence.ontologyPath,
      });
      a2UiMappings.push({
        mappingId: `${evidence.packageId}:a2ui:${functionName}:Text`,
        packageId: evidence.packageId,
        operationId,
        surfaceId: `${evidence.app}-functions`,
        componentType: "Text",
        dataField: functionName,
        actionName: "",
        sourceKind: "function",
        sourceApiName: functionName,
        payloadSchema: JSON.stringify({ type: "string", description: `${functionName} result` }),
        operationsModule: evidence.operationsModule ?? evidence.ontologyPath,
        bridgeModule: evidence.bridgeModule ?? "",
        specVersion: A2UI_SPEC_VERSION,
        mappingStatus: operationModule && bridgeRegistered && hasCatalog && mappings?.a2ui === true ? "implemented" : "planned",
        evidencePath: evidence.ontologyPath,
      });
    }
    if (operationModule && bridgeRegistered && hasCatalog && mappings?.agUi === true) {
      for (let index = agUiMappings.length - 1; index >= 0; index -= 1) {
        if (agUiMappings[index].packageId === evidence.packageId) agUiMappings.splice(index, 1);
      }
      agUiMappings.push(...mapAgUiModule(operationModule, evidence.operationsModule ?? evidence.ontologyPath, evidence.app, {
        operationsModule: evidence.operationsModule ?? evidence.ontologyPath,
        bridgeModule: evidence.bridgeModule ?? AG_UI_BRIDGE_MODULE,
        specVersion: AG_UI_SPEC_VERSION,
      }));
    }
    if (operationModule && bridgeRegistered && hasCatalog && mappings?.a2ui === true) {
      for (let index = a2UiMappings.length - 1; index >= 0; index -= 1) {
        if (a2UiMappings[index].packageId === evidence.packageId) a2UiMappings.splice(index, 1);
      }
      a2UiMappings.push(...mapA2UiModule(operationModule, evidence.operationsModule ?? evidence.ontologyPath, evidence.app, {
        operationsModule: evidence.operationsModule ?? evidence.ontologyPath,
        bridgeModule: evidence.bridgeModule ?? A2UI_BRIDGE_MODULE,
        specVersion: A2UI_SPEC_VERSION,
      }));
    }
  }

  agentPluginTargets.push({
    targetId: "itonami-mcp-app:agent-plugin",
    packageId: "itonami-mcp-app",
    targetKind: "agent-plugin",
    installer: "agent-plugins.org",
    manifestPath: "packages/itonami-mcp-app/plugin.json",
    mcpManifestPath: "packages/itonami-mcp-app/mcp.json",
    serverEntry: "packages/itonami-mcp-app/server.mts",
    transport: "stdio",
    specVersion: AGENT_PLUGIN_SPEC_VERSION,
    status: "connected",
    evidencePath: "packages/itonami-mcp-app/plugin.json; packages/itonami-mcp-app/mcp.json; packages/itonami-mcp-app/server.mts",
  });

  return {
    schema: "awai.protocol-bridge.v1",
    ontologySource: "android/agent-home/design/dapp-package-ontology.mts",
    ontologyCompiled: "android/agent-home/design/dapp-package-ontology.json",
    protocols: [
      { protocol: "mcp-app", specVersion: MCP_PROTOCOL_VERSION, transport: "stdio", bridgeModule: "packages/itonami-mcp-app/server.mts", consentMode: "elicitation" },
      { protocol: "ag-ui", specVersion: AG_UI_SPEC_VERSION, transport: "event-stream", bridgeModule: AG_UI_BRIDGE_MODULE, consentMode: "elicitation" },
      { protocol: "a2ui", specVersion: A2UI_SPEC_VERSION, transport: "surface-message", bridgeModule: A2UI_BRIDGE_MODULE, consentMode: "elicitation" },
      { protocol: "agent-plugin", specVersion: AGENT_PLUGIN_SPEC_VERSION, transport: "stdio", bridgeModule: "packages/itonami-mcp-app/plugin.json", consentMode: "host-managed" },
    ],
    capabilities,
    mcpTools,
    agUiMappings,
    a2UiMappings,
    agentPluginTargets,
    compatibility,
  };
}

export function validateProtocolRegistry(registry: BridgeRegistry): string[] {
  const errors: string[] = [];
  if (registry.schema !== "awai.protocol-bridge.v1") errors.push(`invalid schema: ${registry.schema}`);
  const seenCapabilities = new Set<string>();
  const protocolRows = new Map(registry.protocols.map((protocol) => [protocol.protocol, protocol]));
  for (const capability of registry.capabilities) {
    if (seenCapabilities.has(capability.capabilityId)) errors.push(`duplicate capability: ${capability.capabilityId}`);
    seenCapabilities.add(capability.capabilityId);
    if (!["connected", "pilot", "adapter-ready", "missing", "unknown"].includes(capability.status)) {
      errors.push(`invalid capability status: ${capability.capabilityId}`);
    }
    const declared = protocolRows.get(capability.protocol);
    if (capability.status === "connected") {
      if (!declared || !declared.bridgeModule || !declared.specVersion || declared.specVersion === "unknown") errors.push(`connected ${capability.protocol} without pinned bridge contract: ${capability.packageId}`);
      if (!capability.bridgeModule) errors.push(`connected ${capability.protocol} without bridge module: ${capability.packageId}`);
      if (!capability.sourceModule || capability.sourceModule === "missing") errors.push(`connected ${capability.protocol} without source module: ${capability.packageId}`);
      if (!capability.bridgeRegistration) errors.push(`connected ${capability.protocol} without bridge registration: ${capability.packageId}`);
    }
  }
  for (const row of registry.compatibility) {
    const hasBridge = (protocol: ProtocolName) => registry.capabilities.some((c) => c.packageId === row.packageId && c.protocol === protocol && c.bridgeModule && c.bridgeRegistration && c.sourceModule && c.sourceModule !== "missing");
    if (row.mcpApp === "connected" && !hasBridge("mcp-app")) {
      errors.push(`connected mcp-app without bridge: ${row.appId}`);
    }
    const agUiForApp = registry.agUiMappings.filter((m) => m.packageId === row.packageId);
    if (row.agUi === "connected" && (!hasBridge("ag-ui") || agUiForApp.length === 0 || !agUiForApp.every((m) => m.mappingStatus === "implemented"))) {
      errors.push(`connected ag-ui without implemented mapping and bridge: ${row.appId}`);
    }
    const a2UiForApp = registry.a2UiMappings.filter((m) => m.packageId === row.packageId);
    if (row.a2ui === "connected" && (!hasBridge("a2ui") || a2UiForApp.length === 0 || !a2UiForApp.every((m) => m.mappingStatus === "implemented"))) {
      errors.push(`connected a2ui without implemented mapping and bridge: ${row.appId}`);
    }
    if (row.agentPlugin === "connected" && !hasBridge("agent-plugin")) {
      errors.push(`connected agent-plugin without bridge registration: ${row.appId}`);
    }
  }
  for (const protocol of ["ag-ui", "a2ui"] as const) {
    const declared = registry.protocols.find((item) => item.protocol === protocol);
    if (!declared?.bridgeModule || declared.specVersion === "unknown") errors.push(`${protocol} adapter is not pinned and implemented`);
  }
  for (const target of registry.agentPluginTargets) {
    if (!target.manifestPath) errors.push(`agent plugin target missing manifest: ${target.targetId}`);
    if (!target.mcpManifestPath) errors.push(`agent plugin target missing mcp manifest: ${target.targetId}`);
    if (target.transport === "stdio" && !target.serverEntry) errors.push(`stdio target missing server entry: ${target.targetId}`);
  }
  return errors;
}

export function summarizeMatrix(registry: BridgeRegistry) {
  const count = (protocol: "mcpApp" | "agUi" | "a2ui" | "agentPlugin") => {
    const result: Record<CompatibilityStatus, number> = { connected: 0, pilot: 0, "adapter-ready": 0, missing: 0, unknown: 0 };
    for (const row of registry.compatibility) result[row[protocol]] += 1;
    return result;
  };
  const overall: Record<CompatibilityStatus, number> = { connected: 0, pilot: 0, "adapter-ready": 0, missing: 0, unknown: 0 };
  for (const row of registry.compatibility) overall[row.overallStatus] += 1;
  return { total: registry.compatibility.length, mcpApp: count("mcpApp"), agUi: count("agUi"), a2ui: count("a2ui"), agentPlugin: count("agentPlugin"), overall };
}

/** Read-only bridge view used by status/read adapters before any write capability exists. */
export interface StatusReadAdapter {
  readonly packageId: string;
  readonly readOnly: true;
  read(input: Record<string, unknown>): Promise<{ content: Array<{ type: "text"; text: string }>; structuredContent: Record<string, unknown> }>;
}

export function createStatusReadAdapter(registry: BridgeRegistry, app: StandardApp): StatusReadAdapter {
  const row = registry.compatibility.find((item) => item.appId === app);
  if (!row) throw new Error(`no compatibility row for ${app}`);
  return Object.freeze({
    packageId: row.packageId,
    readOnly: true as const,
    async read(input: Record<string, unknown>) {
      return {
        content: [{ type: "text", text: `${row.appId}: ${row.overallStatus}` }],
        structuredContent: {
          appId: row.appId,
          packageId: row.packageId,
          sourceRevision: row.sourceRevision,
          statuses: { mcpApp: row.mcpApp, agUi: row.agUi, a2ui: row.a2ui, agentPlugin: row.agentPlugin },
          input: input ?? {},
        },
      };
    },
  });
}

/** Library entrypoint the MCP server can call for AG-UI and A2UI projections of one registered app. */
export function createProtocolAdapters(
  app: StandardApp,
  prefix: string,
  mod: AppOperationsModule,
  operationsModule = mod.app.appId,
): {
  agUi: {
    tools: ReturnType<typeof buildAgUiTools>;
    mappings: ReturnType<typeof mapAgUiModule>;
    stateSnapshot: ReturnType<typeof buildAgUiStateSnapshot>;
    actionEvents: typeof buildAgUiActionEvents;
    actionResult: typeof buildAgUiActionResult;
    runStarted: typeof buildAgUiRunStarted;
    runFinished: typeof buildAgUiRunFinished;
  };
  a2ui: {
    mappings: ReturnType<typeof mapA2UiModule>;
    surface: ReturnType<typeof buildA2UiSurface>;
    toolMetadata: typeof buildA2UiToolMetadata;
    action: typeof buildA2UiAction;
  };
} {
  return {
    agUi: {
      tools: buildAgUiTools(mod, prefix),
      mappings: mapAgUiModule(mod, operationsModule, app, { operationsModule, bridgeModule: AG_UI_BRIDGE_MODULE, specVersion: AG_UI_SPEC_VERSION }),
      stateSnapshot: buildAgUiStateSnapshot,
      actionEvents: buildAgUiActionEvents,
      actionResult: buildAgUiActionResult,
      runStarted: buildAgUiRunStarted,
      runFinished: buildAgUiRunFinished,
    },
    a2ui: {
      mappings: mapA2UiModule(mod, operationsModule, app, { operationsModule, bridgeModule: A2UI_BRIDGE_MODULE, specVersion: A2UI_SPEC_VERSION }),
      surface: buildA2UiSurface,
      toolMetadata: buildA2UiToolMetadata,
      action: buildA2UiAction,
    },
  };
}

export function renderCompatibilityMatrix(registry: BridgeRegistry): string {
  const rows = registry.compatibility.map((row) =>
    `| ${row.appId} | ${row.packageId} | ${row.sourceRevision.slice(0, 12)} | ${row.mcpApp} | ${row.agUi} | ${row.a2ui} | ${row.agentPlugin} | ${row.overallStatus} | ${row.evidencePaths} |`,
  );
  const summary = summarizeMatrix(registry);
  return [
    "# Standard 13 app protocol compatibility matrix",
    "",
    "Generated from `packages/itonami-mcp-app/protocol-evidence.json` by `packages/itonami-mcp-app/protocol-bridge.mts`.",
    "This matrix records source evidence and bridge implementation status. It does not claim live device or host qualification.",
    "",
    `- Total apps: ${summary.total}`,
    `- MCP App: connected ${summary.mcpApp.connected}, pilot ${summary.mcpApp.pilot}, adapter-ready ${summary.mcpApp["adapter-ready"]}, missing ${summary.mcpApp.missing}`,
    `- AG-UI: connected ${summary.agUi.connected}, pilot ${summary.agUi.pilot}, adapter-ready ${summary.agUi["adapter-ready"]}, missing ${summary.agUi.missing}`,
    `- A2UI: connected ${summary.a2ui.connected}, pilot ${summary.a2ui.pilot}, adapter-ready ${summary.a2ui["adapter-ready"]}, missing ${summary.a2ui.missing}`,
    `- Agent plugin: connected ${summary.agentPlugin.connected}, pilot ${summary.agentPlugin.pilot}, adapter-ready ${summary.agentPlugin["adapter-ready"]}, missing ${summary.agentPlugin.missing}`,
    `- Overall: connected ${summary.overall.connected}, pilot ${summary.overall.pilot}, adapter-ready ${summary.overall["adapter-ready"]}, missing ${summary.overall.missing}`,
    "",
    "| App | Package | Revision | MCP App | AG-UI | A2UI | Agent plugin | Overall | Evidence |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

export function loadCompatibilityEvidence(path: string): CompatibilityEvidenceFixture {
  return JSON.parse(readFileSync(path, "utf8")) as CompatibilityEvidenceFixture;
}

/** Load only the app operations modules named by an evidence fixture; no manifest-only claim is made. */
export async function loadOperationModules(
  fixture: CompatibilityEvidenceFixture,
  fixturePath: string,
): Promise<Partial<Record<StandardApp, AppOperationsModule>>> {
  const modules: Partial<Record<StandardApp, AppOperationsModule>> = {};
  for (const evidence of fixture.apps) {
    if (!evidence.operationsModule) continue;
    const modulePath = resolve(fixturePath, "..", evidence.operationsModule);
    const loaded = await import(pathToFileURL(modulePath).href) as AppOperationsModule;
    if (loaded.app?.appId !== evidence.packageId) throw new Error(`operations module ${evidence.operationsModule} does not match ${evidence.packageId}`);
    modules[evidence.app] = loaded;
  }
  return modules;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const input = option("--evidence") || resolve(import.meta.dirname, "protocol-evidence.json");
  const out = option("--out");
  const fixture = loadCompatibilityEvidence(input);
  const registry = buildProtocolRegistry(fixture, await loadOperationModules(fixture, input));
  const errors = validateProtocolRegistry(registry);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  const matrix = renderCompatibilityMatrix(registry);
  if (out) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(out, matrix);
  } else {
    process.stdout.write(matrix);
  }
  console.log(JSON.stringify(summarizeMatrix(registry)));
}
