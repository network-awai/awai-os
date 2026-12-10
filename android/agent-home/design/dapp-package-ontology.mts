// Awai apps and Itonami dapps wrapped one by one in Tauri, installable through compatibility specs.
// Design ontology (AWAI-4388). Status: PROPOSAL. Home's build does not import design/.
//
// Owner request 2026-12-10: wrap each Awai app and Itonami dapp in Tauri, and make install work through
// compatibility specs such as MCP Apps and agent plugins. Design record: docs/otehon/dapp-package-osdk-design-20261210.md.
//
// The idea: one Tauri package is the app. Every install format is generated from the same three sources
// (tauri.conf.json, the kotoba.app.client-runtime.v1 descriptor, and the bot profile when the package is an
// Itonami dapp), never hand-written, so the formats cannot drift apart:
// - Itonami Store: the signed APK / desktop bundle in an itonami.store.bundled.v1 catalog (already implemented).
// - MCP server: the package's own stdio binary, exposing the descriptor's declared operations as tools.
// - MCP Apps: each tool that has a screen points at a ui:// resource served from the package's own web assets.
// - Agent plugin: agent-plugins.org plugin.json + mcp.json (+ skills), and the Codex and Claude Code copies.
// - MCP bundle (.mcpb) and MCP registry server.json, for hosts that install servers from those.
//
// Installing anywhere is an external operation under the app-environment contract: fresh, operation-specific
// consent that names the package, the target and what the install can reach. An agent host's own tool approval
// is not that consent, and that consent does not approve the package's later tool calls.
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
  description: "An Awai app or Itonami dapp wrapped in Tauri; the source every install format is generated from.",
  primaryKeyPropertyApiName: "packageId",
  titlePropertyApiName: "packageId",
  properties: {
    /** tauri.conf.json identifier, e.g. network.itonami.yotei. Must be unique across orgs. */
    packageId: string,
    /** owner/repo on GitHub. */
    repo: string,
    /** itonami-dapp | awai-app */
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
  description: "An install format: Itonami Store, MCP server, MCP Apps, agent plugin, Codex, Claude Code, MCP bundle, MCP registry.",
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
