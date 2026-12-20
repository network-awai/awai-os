// Canonical bridge-side contract for Awai app protocol compatibility (item 1364, AWAI-4388/4389).
//
// The ontology source is android/agent-home/design/dapp-package-ontology.mts. This module is the
// bridge-side validator and matrix generator for the same operations module and descriptor source.
// It never claims a live connection from a manifest alone: connected/pilot status requires an
// actual bridge entry or an existing MCP Apps screen, while adapter-ready means the OSDK ontology
// and app source are present and can be adapted without claiming runtime compatibility.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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
  sourceRevision: string;
  tauriConf: string;
  ontologyPath: string;
  ontologyCounts: { objects: number; actions: number; functions: number };
  operationsModule: string | null;
  descriptorPath: string | null;
  /** MCP Apps screen ids (for example "app"), not UI source paths. */
  screens: string[];
  bridgeModule: string | null;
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

const MCP_PROTOCOL_VERSION = "2025-11-25";
const AG_UI_SPEC_VERSION = "unknown";
const A2UI_SPEC_VERSION = "unknown";
const AGENT_PLUGIN_SPEC_VERSION = "1.0.0";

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

export function deriveProtocolStatus(evidence: AppEvidence, protocol: ProtocolName): CompatibilityStatus {
  if (protocol === "mcp-app") {
    if (evidence.bridgeModule && evidence.operationsModule) return "connected";
    if (evidence.operationsModule && evidence.screens.length > 0) return "pilot";
    if (evidence.ontologyCounts.objects > 0) return "adapter-ready";
    return "missing";
  }
  if (protocol === "agent-plugin") {
    // The 2026-12-10 owner premise installs the single Itonami MCP app once through
    // plugin.json + mcp.json. Awai apps do not carry per-app agent plugins.
    if (evidence.bridgeModule && evidence.operationsModule) return "connected";
    if (evidence.operationsModule) return "adapter-ready";
    return "missing";
  }
  // AG-UI and A2UI have no direct bridge implementation in awai-os yet. OSDK sources make
  // them adapter-ready; absent ontology/operations evidence stays missing.
  if (evidence.operationsModule || evidence.ontologyCounts.objects > 0) return "adapter-ready";
  return "missing";
}

export function buildCompatibilityRow(evidence: AppEvidence): AppProtocolCompatibility {
  const mcpApp = deriveProtocolStatus(evidence, "mcp-app");
  const agUi = deriveProtocolStatus(evidence, "ag-ui");
  const a2ui = deriveProtocolStatus(evidence, "a2ui");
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

export function buildProtocolRegistry(fixture: CompatibilityEvidenceFixture): BridgeRegistry {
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

  const compatibility = fixture.apps.map(buildCompatibilityRow);
  const capabilities: ProtocolCapability[] = [];
  const mcpTools: McpToolMapping[] = [];
  const agUiMappings: AgUiMapping[] = [];
  const a2UiMappings: A2UiMapping[] = [];
  const agentPluginTargets: AgentPluginInstallTarget[] = [];

  for (const evidence of fixture.apps) {
    const row = compatibility.find((item) => item.appId === evidence.app)!;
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
        bridgeModule: protocol === "agent-plugin" ? (evidence.bridgeModule ? "packages/itonami-mcp-app/plugin.json" : "") : (evidence.bridgeModule ?? ""),
        evidencePath: evidence.evidencePaths.join("; "),
        consentMode: protocol === "mcp-app" ? "elicitation" : protocol === "agent-plugin" ? "host-managed" : "none",
        notes: status === "adapter-ready"
          ? "OSDK source exists; bridge adapter is not implemented."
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
        mappingStatus: "planned",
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
        mappingStatus: "planned",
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
        mappingStatus: "planned",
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
        mappingStatus: "planned",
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
        mappingStatus: "planned",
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
        mappingStatus: "planned",
        evidencePath: evidence.ontologyPath,
      });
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
      { protocol: "ag-ui", specVersion: AG_UI_SPEC_VERSION, transport: "event-stream", bridgeModule: "", consentMode: "none" },
      { protocol: "a2ui", specVersion: A2UI_SPEC_VERSION, transport: "surface-message", bridgeModule: "", consentMode: "none" },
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
  for (const capability of registry.capabilities) {
    if (seenCapabilities.has(capability.capabilityId)) errors.push(`duplicate capability: ${capability.capabilityId}`);
    seenCapabilities.add(capability.capabilityId);
    if (!["connected", "pilot", "adapter-ready", "missing", "unknown"].includes(capability.status)) {
      errors.push(`invalid capability status: ${capability.capabilityId}`);
    }
  }
  for (const row of registry.compatibility) {
    if (row.mcpApp === "connected" && !registry.capabilities.some((c) => c.packageId === row.packageId && c.protocol === "mcp-app" && c.bridgeModule)) {
      errors.push(`connected mcp-app without bridge: ${row.appId}`);
    }
    if (row.agentPlugin === "connected" && !registry.capabilities.some((c) => c.packageId === row.packageId && c.protocol === "agent-plugin" && c.bridgeModule)) {
      errors.push(`connected agent-plugin without bridge registration: ${row.appId}`);
    }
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const input = args[args.indexOf("--evidence") + 1] || resolve(import.meta.dirname, "protocol-evidence.json");
  const out = args[args.indexOf("--out") + 1];
  const fixture = loadCompatibilityEvidence(input);
  const registry = buildProtocolRegistry(fixture);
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
