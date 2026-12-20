// Awai apps and the Itonami MCP app: how Tauri apps reach agent hosts (AWAI-4388, AWAI-4389).
// Status: CANONICAL BRIDGE CONTRACT (2026-12-20); the 2026-12-10 owner premise remains the design baseline.
// Home's build does not import design/. Design record: docs/otehon/dapp-package-osdk-design-20261210.md.
//
// Owner decision 2026-12-10 (AWAI-4389), which replaces the per-app plugin idea of the first version:
// - An Awai app is one Tauri app, packed as an APK / desktop bundle and installed from Itonami Store. It does not
//   install into agent hosts. It ships an operations module: its local operations (with read-only / destructive /
//   open-world hints) and its screens.
// - The Itonami MCP app connects Awai apps to agent hosts and carries the conversation between them. It is the one
//   package installed into agents (agent-plugins.org plugin.json + mcp.json, Claude Code and Codex copies). It offers
//   each connected Awai app's operations as MCP tools and its screens as MCP Apps ui:// resources.
// - Bots run in the Itonami MCP app; "Itonami dapp" (bot, wallet, DID; distribution index §0) names that side.
//
// Installing anywhere, and every write through the Itonami MCP app, is an external operation under the
// app-environment contract: fresh, operation-specific consent that names the app, the operation and what changes.
// An agent host's own tool approval is not that consent. A host that cannot ask the user gets no writes.
// Spec versions are pinned per target; a target whose version is not pinned is `unknown` and generates nothing.
import { defineCreateObjectAction, defineLink, defineModifyObjectAction, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const integer = { type: "integer" } as const;
const timestamp = { type: "timestamp" } as const;

/** One Tauri app. Kind follows the distribution index §0: a bot profile makes it an Itonami dapp. */
export const dappPackage = defineObject({
  apiName: "DappPackage",
  displayName: "Dapp Package",
  pluralDisplayName: "Dapp Packages",
  description: "A Tauri app: an Awai app (APK / desktop, from Itonami Store) or the Itonami MCP app (into agent hosts).",
  primaryKeyPropertyApiName: "packageId",
  titlePropertyApiName: "packageId",
  properties: {
    /** tauri.conf.json identifier, e.g. network.itonami.yotei. Must be unique across orgs. */
    packageId: string,
    /** owner/repo on GitHub. */
    repo: string,
    /** awai-app | itonami-mcp-app */
    kind: string,
    /** Tauri version from src-tauri/Cargo.toml, e.g. 3.0.0-alpha.6. */
    tauriVersion: string,
    version: string,
    /** Path of the kotoba.app.client-runtime.v1 descriptor; its declared operations become MCP tools. */
    descriptorPath: string,
    /** hermes/profiles/<name> for an Itonami dapp; empty for an Awai app. */
    botProfile: string,
    /** DID of the dapp (Itonami dapp only; distribution index §0 requires one). */
    did: string,
  },
});

/** A place an install can come from, and the spec it follows. */
export const installTarget = defineObject({
  apiName: "InstallTarget",
  displayName: "Install Target",
  pluralDisplayName: "Install Targets",
  description: "An install format. Awai apps: itonami-store. The Itonami MCP app: agent-plugin, claude-plugin, codex-plugin, mcpb, mcp-registry.",
  primaryKeyPropertyApiName: "targetId",
  titlePropertyApiName: "targetId",
  properties: {
    /** itonami-store | mcp-server | mcp-apps | agent-plugin | codex-plugin | claude-plugin | mcpb | mcp-registry */
    targetId: string,
    /** Where the spec is published (schema URL or spec page). */
    specUrl: string,
    /** Pinned spec version, or unknown. A target with unknown generates nothing. */
    specVersion: string,
    /** Files the target reads, e.g. plugin.json, mcp.json, .codex-plugin/plugin.json. */
    files: string,
    /** Who installs: itonami-store (device), mcp-host, agent-cli. */
    installer: string,
  },
});

/** A generated install file or bundle for one package and one target. */
export const packageArtifact = defineObject({
  apiName: "PackageArtifact",
  displayName: "Package Artifact",
  pluralDisplayName: "Package Artifacts",
  description: "A file or bundle generated from a package for one install target.",
  primaryKeyPropertyApiName: "artifactId",
  titlePropertyApiName: "path",
  properties: {
    /** packageId + ":" + targetId + ":" + path */
    artifactId: string,
    packageId: string,
    targetId: string,
    path: string,
    sha256: string,
    /** Signer key fingerprint, as itonami.store.bundled.v1 records it; empty until signed. */
    signerSha256: string,
    /** Source revision the file was generated from. */
    sourceRevision: string,
    /** generated | verified | missing | unknown */
    status: string,
  },
});

/** An MCP Apps screen: a tool whose result renders a ui:// resource from the package's own assets. */
export const mcpAppScreen = defineObject({
  apiName: "McpAppScreen",
  displayName: "MCP App Screen",
  pluralDisplayName: "MCP App Screens",
  description: "A ui:// screen of a package, shown by an MCP host in a sandboxed frame (ADR 0026 D12).",
  primaryKeyPropertyApiName: "screenId",
  titlePropertyApiName: "resourceUri",
  properties: {
    screenId: string,
    packageId: string,
    /** ui://<packageId>/<screen> */
    resourceUri: string,
    /** The tool whose _meta.ui.resourceUri points here; it is one of the descriptor's declared operations. */
    toolName: string,
    /** inline | fullscreen | pip */
    displayMode: string,
    /** Tool hints, from the descriptor: true | false. */
    readOnlyHint: string,
    destructiveHint: string,
    openWorldHint: string,
    /** CSP origins, from the descriptor's remote operations (ADR 0026 D12). */
    connectOrigins: string,
  },
});

/** One install of one package from one target onto one host. */
export const installRequest = defineObject({
  apiName: "InstallRequest",
  displayName: "Install Request",
  pluralDisplayName: "Install Requests",
  description: "An install the user asked for. Runs only after consent that names the package, target and host.",
  primaryKeyPropertyApiName: "requestId",
  titlePropertyApiName: "requestId",
  properties: {
    requestId: string,
    packageId: string,
    targetId: string,
    /** device | an agent host name (claude-code, codex, an MCP host). */
    host: string,
    /** What the install can reach, shown in the consent: files, network origins, declared operations. */
    reach: string,
    /** requested | approved | denied | installed | failed */
    status: string,
    /** Consent record of the app-environment contract; empty until answered. */
    consentId: string,
    requestedAt: timestamp,
    decidedAt: timestamp,
    /** sha256 of the artifact that was installed, read back after install. */
    installedSha256: string,
  },
});

/** One local operation an Awai app offers through the Itonami MCP app (its operations module). */
export const appOperation = defineObject({
  apiName: "AwaiAppOperation",
  displayName: "Awai App Operation",
  pluralDisplayName: "Awai App Operations",
  description: "A local operation of an Awai app, offered to agent hosts as an MCP tool by the Itonami MCP app.",
  primaryKeyPropertyApiName: "operationId",
  titlePropertyApiName: "toolName",
  properties: {
    /** packageId + ":" + name */
    operationId: string,
    packageId: string,
    name: string,
    /** Tool name in the Itonami MCP app: <prefix>_<name>, e.g. yotei_add_event. */
    toolName: string,
    /** true | false: MCP tool annotations. A write (readOnly false) asks the user first. */
    readOnly: string,
    destructive: string,
    openWorld: string,
    /** McpAppScreen.screenId the result is shown in, or empty. */
    screenId: string,
  },
});

/** An Awai app connected to the Itonami MCP app (packages/itonami-mcp-app/apps.json). */
export const mcpAppConnection = defineObject({
  apiName: "ItonamiMcpAppConnection",
  displayName: "Itonami MCP App Connection",
  pluralDisplayName: "Itonami MCP App Connections",
  description: "An Awai app the Itonami MCP app loads; the blocker counts these against all Tauri apps.",
  primaryKeyPropertyApiName: "packageId",
  titlePropertyApiName: "packageId",
  properties: {
    packageId: string,
    /** Tool name prefix, e.g. yotei. */
    prefix: string,
    /** Path of the operations module, e.g. apps/yotei/operations/yotei.mts. */
    operationsModule: string,
    /** in-process (pilot) | android-provider | desktop-ipc: how the Itonami MCP app reaches the app. */
    bridge: string,
    /** connected | unknown */
    status: string,
  },
});

/**
 * One protocol capability exposed by a package through the shared operations module and descriptor.
 * The four protocol families are deliberately separate: a package can be MCP Apps connected while AG-UI,
 * A2UI, or an agent plugin target is only adapter-ready. No status is inferred from another protocol.
 */
export const agentProtocolCapability = defineObject({
  apiName: "AgentProtocolCapability",
  displayName: "Agent Protocol Capability",
  pluralDisplayName: "Agent Protocol Capabilities",
  description: "A protocol capability of a package: MCP Apps, AG-UI, A2UI, or agent plugin.",
  primaryKeyPropertyApiName: "capabilityId",
  titlePropertyApiName: "capabilityId",
  properties: {
    /** packageId + ":" + protocol */
    capabilityId: string,
    packageId: string,
    /** mcp-app | ag-ui | a2ui | agent-plugin */
    protocol: string,
    /** Pinned protocol or target spec version; unknown when not pinned. */
    specVersion: string,
    /** connected | pilot | adapter-ready | missing | unknown */
    status: string,
    /** Shared source of truth: operations-module, descriptor, plugin-manifest, or missing. */
    sourceModule: string,
    /** Path of the kotoba.app.client-runtime.v1 descriptor, when present. */
    descriptorPath: string,
    /** Bridge-side implementation path; empty until implemented. */
    bridgeModule: string,
    /** Bridge registration path (apps.json) for an app loaded by the shared bridge; empty when unregistered. */
    bridgeRegistration: string,
    /** Repository evidence path and, when applicable, pinned source revision. */
    evidencePath: string,
    /** elicitation | app-card | host-managed | none */
    consentMode: string,
    /** Short boundary statement; never used as authority. */
    notes: string,
  },
});

/** One OSDK Object, Action, or Function mapping to an MCP tool and optional ui:// screen. */
export const mcpToolMapping = defineObject({
  apiName: "McpToolMapping",
  displayName: "MCP Tool Mapping",
  pluralDisplayName: "MCP Tool Mappings",
  description: "Mapping from an OSDK source object, action, or function to an MCP tool and its ui:// screen.",
  primaryKeyPropertyApiName: "mappingId",
  titlePropertyApiName: "toolName",
  properties: {
    /** packageId + ":mcp:" + toolName */
    mappingId: string,
    packageId: string,
    operationId: string,
    toolName: string,
    /** object | action | function */
    sourceKind: string,
    /** OSDK object, action, or function API name. */
    sourceApiName: string,
    /** ui://<packageId>/<screen>, or empty when the tool has no screen. */
    resourceUri: string,
    screenId: string,
    /** JSON Schema for the MCP inputSchema. */
    inputSchema: string,
    /** implemented | planned: whether the bridge currently implements this mapping. */
    mappingStatus: string,
    /** true | false */
    readOnly: string,
    destructive: string,
    openWorld: string,
    /** true when the host must elicit before calling a write. */
    consentRequired: string,
    evidencePath: string,
  },
});

/** One mapping from an OSDK source to AG-UI events, state, and actions. */
export const agUiMapping = defineObject({
  apiName: "AgUiMapping",
  displayName: "AG-UI Mapping",
  pluralDisplayName: "AG-UI Mappings",
  description: "Mapping from an OSDK Object, Action, or Function to AG-UI event, state, and action messages.",
  primaryKeyPropertyApiName: "mappingId",
  titlePropertyApiName: "eventName",
  properties: {
    /** packageId + ":ag-ui:" + operationId */
    mappingId: string,
    packageId: string,
    operationId: string,
    /** AG-UI event name, e.g. STATE_SNAPSHOT, STATE_DELTA, or ACTION_RESULT. */
    eventName: string,
    /** State field emitted or consumed; empty for stateless tools. */
    stateField: string,
    /** AG-UI action name, or empty for a read-only state projection. */
    actionName: string,
    /** object | action | function */
    sourceKind: string,
    sourceApiName: string,
    /** input | output | state | action */
    direction: string,
    /** JSON Schema or a named descriptor schema. */
    payloadSchema: string,
    /** App operations module this mapping is bound to. */
    operationsModule: string,
    /** Bridge-side adapter entrypoint that implements this mapping. */
    bridgeModule: string,
    /** Pinned upstream AG-UI specification version. */
    specVersion: string,
    /** implemented | planned: whether the bridge currently implements this mapping. */
    mappingStatus: string,
    evidencePath: string,
  },
});

/** One mapping from an OSDK source or MCP screen to an A2UI surface and component. */
export const a2UiMapping = defineObject({
  apiName: "A2UiMapping",
  displayName: "A2UI Mapping",
  pluralDisplayName: "A2UI Mappings",
  description: "Mapping from an OSDK Object, Action, Function, or MCP screen to an A2UI surface and component.",
  primaryKeyPropertyApiName: "mappingId",
  titlePropertyApiName: "componentType",
  properties: {
    /** packageId + ":a2ui:" + surfaceId + ":" + componentType */
    mappingId: string,
    packageId: string,
    operationId: string,
    /** Stable A2UI surface identifier. */
    surfaceId: string,
    /** Standard A2UI component type, e.g. Text, Card, List, Button, TextField. */
    componentType: string,
    /** Data-model field bound to the component. */
    dataField: string,
    /** Action name emitted by the component, or empty for a read-only component. */
    actionName: string,
    /** object | action | function | screen */
    sourceKind: string,
    sourceApiName: string,
    /** JSON Schema or a named descriptor schema. */
    payloadSchema: string,
    /** App operations module this mapping is bound to. */
    operationsModule: string,
    /** Bridge-side adapter entrypoint that implements this mapping. */
    bridgeModule: string,
    /** Pinned upstream A2UI specification version. */
    specVersion: string,
    /** implemented | planned: whether the bridge currently implements this mapping. */
    mappingStatus: string,
    evidencePath: string,
  },
});

/** One agent plugin install target generated from a package's shared manifest sources. */
export const agentPluginInstallTarget = defineObject({
  apiName: "AgentPluginInstallTarget",
  displayName: "Agent Plugin Install Target",
  pluralDisplayName: "Agent Plugin Install Targets",
  description: "An agent plugin install target: plugin.json, mcp.json, Codex copy, or Claude Code copy.",
  primaryKeyPropertyApiName: "targetId",
  titlePropertyApiName: "targetId",
  properties: {
    /** packageId + ":" + targetId */
    targetId: string,
    packageId: string,
    /** agent-plugin | codex-plugin | claude-plugin | mcp-server | mcp-apps */
    targetKind: string,
    /** agent-plugins.org | codex | claude-code | mcp */
    installer: string,
    /** Path to plugin.json, .codex-plugin/plugin.json, or .claude-plugin/plugin.json. */
    manifestPath: string,
    /** Path to mcp.json, or empty when the target uses the main manifest only. */
    mcpManifestPath: string,
    /** Entry point for the stdio server, or empty for manifest-only targets. */
    serverEntry: string,
    /** stdio | streamable-http | manifest-only */
    transport: string,
    /** Pinned spec version, or unknown when not pinned. */
    specVersion: string,
    /** connected | pilot | adapter-ready | missing | unknown */
    status: string,
    evidencePath: string,
  },
});

/** One row of the standard 13 app compatibility matrix, derived from repository evidence. */
export const appProtocolCompatibility = defineObject({
  apiName: "AppProtocolCompatibility",
  displayName: "App Protocol Compatibility",
  pluralDisplayName: "App Protocol Compatibility",
  description: "A standard app's protocol compatibility row, with separate evidence per protocol family.",
  primaryKeyPropertyApiName: "compatibilityId",
  titlePropertyApiName: "appId",
  properties: {
    /** appId + ":standard13" */
    compatibilityId: string,
    appId: string,
    packageId: string,
    appName: string,
    repo: string,
    /** Pinned source revision, or unknown when the fixture was not pinned. */
    sourceRevision: string,
    /** connected | pilot | adapter-ready | missing | unknown */
    mcpApp: string,
    /** connected | pilot | adapter-ready | missing | unknown */
    agUi: string,
    /** connected | pilot | adapter-ready | missing | unknown */
    a2ui: string,
    /** connected | pilot | adapter-ready | missing | unknown */
    agentPlugin: string,
    /** connected | pilot | adapter-ready | missing | unknown */
    overallStatus: string,
    /** Comma-separated repository evidence paths and pinned revisions. */
    evidencePaths: string,
    notes: string,
  },
});

// ---------------------------------------------------------------- links

export const packageArtifacts = defineLink({
  apiName: "packageArtifacts",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: packageArtifact, metadata: { apiName: "artifacts" } },
  manyForeignKeyProperty: "packageId",
});
export const targetArtifacts = defineLink({
  apiName: "targetArtifacts",
  one: { object: installTarget, metadata: { apiName: "target" } },
  toMany: { object: packageArtifact, metadata: { apiName: "artifacts" } },
  manyForeignKeyProperty: "targetId",
});
export const packageScreens = defineLink({
  apiName: "packageScreens",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: mcpAppScreen, metadata: { apiName: "screens" } },
  manyForeignKeyProperty: "packageId",
});
export const packageInstalls = defineLink({
  apiName: "packageInstalls",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: installRequest, metadata: { apiName: "installs" } },
  manyForeignKeyProperty: "packageId",
});

export const packageOperations = defineLink({
  apiName: "packageOperations",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: appOperation, metadata: { apiName: "operations" } },
  manyForeignKeyProperty: "packageId",
});

export const packageProtocolCapabilities = defineLink({
  apiName: "packageProtocolCapabilities",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: agentProtocolCapability, metadata: { apiName: "capabilities" } },
  manyForeignKeyProperty: "packageId",
});
export const packageMcpToolMappings = defineLink({
  apiName: "packageMcpToolMappings",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: mcpToolMapping, metadata: { apiName: "mcpTools" } },
  manyForeignKeyProperty: "packageId",
});
export const packageAgUiMappings = defineLink({
  apiName: "packageAgUiMappings",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: agUiMapping, metadata: { apiName: "agUiMappings" } },
  manyForeignKeyProperty: "packageId",
});
export const packageA2UiMappings = defineLink({
  apiName: "packageA2UiMappings",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: a2UiMapping, metadata: { apiName: "a2UiMappings" } },
  manyForeignKeyProperty: "packageId",
});
export const packageAgentPluginTargets = defineLink({
  apiName: "packageAgentPluginTargets",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: agentPluginInstallTarget, metadata: { apiName: "agentPluginTargets" } },
  manyForeignKeyProperty: "packageId",
});
export const packageCompatibility = defineLink({
  apiName: "packageCompatibility",
  one: { object: dappPackage, metadata: { apiName: "package" } },
  toMany: { object: appProtocolCompatibility, metadata: { apiName: "compatibility" } },
  manyForeignKeyProperty: "packageId",
});

// ---------------------------------------------------------------- actions

/** Build step: generate one target's files from the package sources. Not a user action. */
export const generateArtifactAction = defineCreateObjectAction({
  objectType: packageArtifact,
  apiName: "generate-artifact",
  displayName: "Generate Artifact",
  description: "Generate a target's install files from tauri.conf.json, the descriptor and the bot profile.",
  // A generated file is not signed or verified by the generator.
  excludedProperties: ["signerSha256"],
});

/** The user asks to install a package from a target onto a host. */
export const requestInstallAction = defineCreateObjectAction({
  objectType: installRequest,
  apiName: "request-install",
  displayName: "Request Install",
  description: "Ask to install a package. Nothing is installed until the user answers the consent.",
  excludedProperties: ["status", "consentId", "decidedAt", "installedSha256"],
});

/** The user's answer to the consent for one install. Status only. */
export const answerInstallAction = defineModifyObjectAction({
  objectType: installRequest,
  apiName: "answer-install",
  displayName: "Answer Install",
  description: "Approve or deny one install. Approval covers this package, target and host only.",
  excludedProperties: ["packageId", "targetId", "host", "reach", "requestedAt", "installedSha256"],
});

/** The installer records what it installed, read back from the host. */
export const recordInstallAction = defineModifyObjectAction({
  objectType: installRequest,
  apiName: "record-install",
  displayName: "Record Install",
  description: "Record installed or failed, with the sha256 read back from the host.",
  excludedProperties: ["packageId", "targetId", "host", "reach", "requestedAt", "consentId", "decidedAt"],
});

/** Record a package's protocol capability; status is evidence, not authority. */
export const recordProtocolCapabilityAction = defineCreateObjectAction({
  objectType: agentProtocolCapability,
  apiName: "record-protocol-capability",
  displayName: "Record Protocol Capability",
  description: "Record one protocol capability and its evidence path for a package.",
});

/** Record one OSDK-to-MCP tool/screen mapping. */
export const recordMcpToolMappingAction = defineCreateObjectAction({
  objectType: mcpToolMapping,
  apiName: "record-mcp-tool-mapping",
  displayName: "Record MCP Tool Mapping",
  description: "Record an OSDK Object, Action, or Function mapping to an MCP tool and ui:// screen.",
});

/** Record one OSDK-to-AG-UI mapping. */
export const recordAgUiMappingAction = defineCreateObjectAction({
  objectType: agUiMapping,
  apiName: "record-ag-ui-mapping",
  displayName: "Record AG-UI Mapping",
  description: "Record an OSDK source mapping to AG-UI events, state, and actions.",
});

/** Record one OSDK-to-A2UI mapping. */
export const recordA2UiMappingAction = defineCreateObjectAction({
  objectType: a2UiMapping,
  apiName: "record-a2ui-mapping",
  displayName: "Record A2UI Mapping",
  description: "Record an OSDK source or MCP screen mapping to an A2UI surface and component.",
});

/** Record one agent plugin install target. */
export const recordAgentPluginTargetAction = defineCreateObjectAction({
  objectType: agentPluginInstallTarget,
  apiName: "record-agent-plugin-target",
  displayName: "Record Agent Plugin Target",
  description: "Record an agent plugin manifest target and its pinned spec version.",
});

/** Record one standard-app compatibility row. */
export const recordAppProtocolCompatibilityAction = defineCreateObjectAction({
  objectType: appProtocolCompatibility,
  apiName: "record-app-protocol-compatibility",
  displayName: "Record App Protocol Compatibility",
  description: "Record a standard app's per-protocol compatibility evidence.",
});
