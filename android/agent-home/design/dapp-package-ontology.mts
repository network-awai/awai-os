// Awai apps and the Itonami MCP app: how Tauri apps reach agent hosts (AWAI-4388, AWAI-4389). Status: PROPOSAL.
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
