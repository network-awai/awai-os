import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  STANDARD_13,
  aggregateStatus,
  buildProtocolRegistry,
  createStatusReadAdapter,
  deriveProtocolStatus,
  loadCompatibilityEvidence,
  loadOperationModules,
  renderCompatibilityMatrix,
  summarizeMatrix,
  validateProtocolRegistry,
} from "../protocol-bridge.mts";

const here = import.meta.dirname;
const fixturePath = resolve(here, "../protocol-evidence.json");

test("the pinned standard 13 fixture is complete and derives honest statuses", async () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  assert.deepEqual(fixture.apps.map((app) => app.app), [...STANDARD_13]);
  const registry = buildProtocolRegistry(fixture, await loadOperationModules(fixture, fixturePath));
  assert.deepEqual(validateProtocolRegistry(registry), []);
  assert.equal(registry.compatibility.length, 13);

  const yotei = registry.compatibility.find((row) => row.appId === "yotei");
  assert.ok(yotei);
  assert.equal(yotei.packageId, "network.awai.yotei");
  assert.equal(yotei.mcpApp, "connected");
  assert.equal(yotei.agentPlugin, "connected");
  assert.equal(yotei.agUi, "connected");
  assert.equal(yotei.a2ui, "connected");

  const shashin = registry.compatibility.find((row) => row.appId === "shashin");
  assert.ok(shashin);
  assert.equal(shashin.mcpApp, "connected");
  assert.equal(shashin.agUi, "connected");
  assert.equal(shashin.a2ui, "connected");
  assert.equal(shashin.agentPlugin, "connected");

  const summary = summarizeMatrix(registry);
  assert.equal(summary.total, 13);
  assert.equal(summary.mcpApp.connected, 13);
  assert.equal(summary.mcpApp["adapter-ready"], 0);
  assert.equal(summary.agentPlugin.connected, 13);
  assert.equal(summary.agentPlugin.missing, 0);
  assert.equal(summary.agUi.connected, 13);
  assert.equal(summary.agUi["adapter-ready"], 0);
  assert.equal(summary.a2ui.connected, 13);
  assert.equal(summary.a2ui["adapter-ready"], 0);
  assert.equal(summary.overall.connected, 13);
  assert.equal(summary.overall["adapter-ready"], 0);

  const matrix = renderCompatibilityMatrix(registry);
  assert.match(matrix, /\| yotei \| network\.awai\.yotei \| 7939149a1ad6 \| connected \| connected \| connected \| connected \| connected \|/);
  assert.match(matrix, /\| renrakusaki \| network\.awai\.renrakusaki \| 9371a2c89c1d \| connected \| connected \| connected \| connected \| connected \|/);
  assert.match(matrix, /\| otegami \| network\.awai\.otegami \| 6baf012be469 \| connected \| connected \| connected \| connected \| connected \|/);
});

test("no fake connected status without a bridge or plugin manifests", () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  const registry = buildProtocolRegistry(fixture);
  registry.capabilities.find((capability) => capability.packageId === "network.awai.shashin" && capability.protocol === "mcp-app")!.bridgeModule = "";
  registry.compatibility.find((row) => row.appId === "shashin")!.mcpApp = "connected";
  assert.ok(validateProtocolRegistry(registry).some((error) => error.includes("connected mcp-app without bridge: shashin")));

  registry.capabilities.find((capability) => capability.packageId === "network.awai.shashin" && capability.protocol === "agent-plugin")!.bridgeRegistration = "";
  registry.compatibility.find((row) => row.appId === "shashin")!.agentPlugin = "connected";
  assert.ok(validateProtocolRegistry(registry).some((error) => error.includes("connected agent-plugin without bridge registration: shashin")));
});

test("a fixture app reaches connected only with operations, bridge registration, and both mappings", () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  const yotei = fixture.apps.find((app) => app.app === "yotei")!;
  assert.equal(yotei.androidAppId, "network.awai.yotei");
  assert.equal(yotei.tauriAppId, "network.itonami.yotei");
  const optedIn = structuredClone(fixture);
  Object.assign(optedIn.apps.find((app) => app.app === "yotei")!, {
    bridgeRegistration: "packages/itonami-mcp-app/apps.json",
    agUiMappingImplemented: true,
    a2uiMappingImplemented: true,
  });
  const module = {
    app: { appId: yotei.packageId, title: "Fixture" },
    operations: [
      { name: "read", readOnly: true, destructive: false, openWorld: false },
      { name: "write", readOnly: false, destructive: false, openWorld: false },
    ],
  };
  const complete = buildProtocolRegistry(optedIn, { yotei: module });
  assert.equal(complete.compatibility.find((row) => row.appId === "yotei")?.agUi, "connected");
  assert.equal(complete.compatibility.find((row) => row.appId === "yotei")?.a2ui, "connected");

  const noRegistration = structuredClone(optedIn);
  noRegistration.apps.find((app) => app.app === "yotei")!.bridgeRegistration = null;
  assert.equal(deriveProtocolStatus(noRegistration.apps.find((app) => app.app === "yotei")!, "ag-ui"), "adapter-ready");
  assert.equal(deriveProtocolStatus(noRegistration.apps.find((app) => app.app === "yotei")!, "a2ui"), "adapter-ready");

  const noOperations = structuredClone(optedIn);
  noOperations.apps.find((app) => app.app === "yotei")!.operationsModule = null;
  assert.equal(deriveProtocolStatus(noOperations.apps.find((app) => app.app === "yotei")!, "ag-ui"), "adapter-ready");
  assert.equal(deriveProtocolStatus(noOperations.apps.find((app) => app.app === "yotei")!, "a2ui"), "adapter-ready");

  const noAgUi = structuredClone(optedIn);
  noAgUi.apps.find((app) => app.app === "yotei")!.agUiMappingImplemented = false;
  const noAgUiRegistry = buildProtocolRegistry(noAgUi, { yotei: module });
  assert.equal(noAgUiRegistry.compatibility.find((row) => row.appId === "yotei")?.agUi, "adapter-ready");
  assert.equal(noAgUiRegistry.compatibility.find((row) => row.appId === "yotei")?.a2ui, "connected");

  const noA2Ui = structuredClone(optedIn);
  noA2Ui.apps.find((app) => app.app === "yotei")!.a2uiMappingImplemented = false;
  const noA2UiRegistry = buildProtocolRegistry(noA2Ui, { yotei: module });
  assert.equal(noA2UiRegistry.compatibility.find((row) => row.appId === "yotei")?.a2ui, "adapter-ready");
  assert.equal(noA2UiRegistry.compatibility.find((row) => row.appId === "yotei")?.agUi, "connected");
});

test("validateProtocolRegistry rejects connected mappings when a bridge entry or implementation is missing", () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  const optedIn = structuredClone(fixture);
  Object.assign(optedIn.apps.find((app) => app.app === "yotei")!, {
    bridgeRegistration: "packages/itonami-mcp-app/apps.json",
    agUiMappingImplemented: true,
    a2uiMappingImplemented: true,
  });
  const registry = buildProtocolRegistry(optedIn, { yotei: {
    app: { appId: "network.awai.yotei" },
    operations: [{ name: "read", readOnly: true, destructive: false, openWorld: false }],
  } });
  const yoteiAgUi = registry.agUiMappings.filter((mapping) => mapping.packageId === "network.awai.yotei");
  for (const mapping of yoteiAgUi) mapping.mappingStatus = "planned";
  assert.ok(validateProtocolRegistry(registry).some((error) => error.includes("connected ag-ui without implemented mapping and bridge: yotei")));
  for (const mapping of yoteiAgUi) mapping.mappingStatus = "implemented";
  yoteiAgUi[0].mappingStatus = "planned";
  assert.ok(validateProtocolRegistry(registry).some((error) => error.includes("connected ag-ui without implemented mapping and bridge: yotei")));
  registry.capabilities.find((capability) => capability.packageId === "network.awai.yotei" && capability.protocol === "a2ui")!.bridgeModule = "";
  assert.ok(validateProtocolRegistry(registry).some((error) => error.includes("connected a2ui without implemented mapping and bridge: yotei")));
});

test("the fixture rejects missing, duplicate, and unknown standard apps", () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  const missing = structuredClone(fixture);
  missing.apps.pop();
  assert.throws(() => buildProtocolRegistry(missing), /expected 13 standard apps/);

  const duplicate = structuredClone(fixture);
  duplicate.apps[1] = { ...duplicate.apps[1], app: "shashin" };
  assert.throws(() => buildProtocolRegistry(duplicate), /duplicate standard app: shashin/);

  const unknown = structuredClone(fixture);
  unknown.apps[0] = { ...unknown.apps[0], app: "unknown" as any };
  assert.throws(() => buildProtocolRegistry(unknown), /unknown standard app: unknown/);
});

test("mapping records cover MCP tools, AG-UI, A2UI, and plugin targets", async () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  const registry = buildProtocolRegistry(fixture, await loadOperationModules(fixture, fixturePath));
  assert.ok(registry.mcpTools.length >= 1);
  assert.ok(registry.agUiMappings.length >= 1);
  assert.ok(registry.a2UiMappings.length >= 1);
  assert.ok(registry.agentPluginTargets.length >= 1);
  assert.equal(registry.mcpTools[0].readOnly, true);
  assert.equal(registry.agUiMappings[0].eventName, "STATE_SNAPSHOT");
  assert.equal(registry.a2UiMappings[0].componentType, "List");
  assert.equal(registry.agentPluginTargets[0].specVersion, "1.0.0");
  assert.ok(registry.mcpTools.every((mapping) => mapping.mappingStatus === "planned"));
  assert.ok(registry.agUiMappings.some((mapping) => mapping.mappingStatus === "implemented"));
  assert.ok(registry.a2UiMappings.some((mapping) => mapping.mappingStatus === "implemented"));
  assert.ok(registry.mcpTools.every((mapping) => !mapping.resourceUri || mapping.resourceUri.startsWith(`ui://${mapping.packageId}/`)));
  assert.ok(registry.mcpTools.some((mapping) => mapping.resourceUri === "ui://network.awai.yotei/app"));
  assert.ok(registry.mcpTools.some((mapping) => mapping.resourceUri === "ui://network.awai.shashin/app"));
  assert.equal(registry.agentPluginTargets.length, 1);
  assert.equal(registry.agentPluginTargets[0].packageId, "itonami-mcp-app");
  assert.equal(registry.agentPluginTargets[0].manifestPath, "packages/itonami-mcp-app/plugin.json");
  assert.equal(aggregateStatus(["missing", "pilot", "adapter-ready"]), "pilot");
  assert.equal(deriveProtocolStatus(registry.compatibility[0] && {
    app: "shashin", repo: "network-awai/app-shashin", appId: "shashin", packageId: "network.awai.shashin",
    sourceRevision: "x", tauriConf: "src-tauri/tauri.conf.json", ontologyPath: "osdk/ontology.json",
    ontologyCounts: { objects: 1, actions: 0, functions: 0 }, operationsModule: null, descriptorPath: null,
    screens: [], bridgeModule: null, evidencePaths: [],
  }, "mcp-app"), "adapter-ready");
});

test("the bridge contract and evidence file are valid JSON and refer to the canonical ontology", () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  const registry = buildProtocolRegistry(fixture);
  assert.equal(registry.ontologySource, "android/agent-home/design/dapp-package-ontology.mts");
  assert.equal(registry.ontologyCompiled, "android/agent-home/design/dapp-package-ontology.json");
  const ontology = JSON.parse(readFileSync(resolve(here, "../../../android/agent-home/design/dapp-package-ontology.json"), "utf8")).ontology;
  for (const name of ["AgentProtocolCapability", "McpToolMapping", "AgUiMapping", "A2UiMapping", "AgentPluginInstallTarget", "AppProtocolCompatibility"]) {
    assert.ok(ontology.objectTypes[name], `missing ontology object ${name}`);
  }
  assert.ok(ontology.linkTypes["package-protocol-capabilities"]);
  assert.ok(ontology.actionTypes["record-protocol-capability"]);
  assert.equal(registry.protocols.find((protocol) => protocol.protocol === "ag-ui")?.specVersion, "1.0");
  assert.equal(registry.protocols.find((protocol) => protocol.protocol === "a2ui")?.specVersion, "1.0");
});

test("a status/read adapter is read-only and reports the same matrix row", async () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  const registry = buildProtocolRegistry(fixture, await loadOperationModules(fixture, fixturePath));
  const adapter = createStatusReadAdapter(registry, "yotei");
  assert.equal(adapter.readOnly, true);
  assert.equal(adapter.packageId, "network.awai.yotei");
  const result = await adapter.read({ request: "status" });
  assert.equal(result.structuredContent.appId, "yotei");
  assert.deepEqual(result.structuredContent.statuses, {
    mcpApp: "connected",
    agUi: "connected",
    a2ui: "connected",
    agentPlugin: "connected",
  });
  assert.match(result.content[0].text, /yotei: connected/);
});

test("the checked-in compatibility matrix has no drift", async () => {
  const fixture = loadCompatibilityEvidence(fixturePath);
  const registry = buildProtocolRegistry(fixture, await loadOperationModules(fixture, fixturePath));
  const checkedIn = readFileSync(resolve(here, "../../../docs/otehon/standard13-protocol-compatibility-matrix-20261220.md"), "utf8");
  assert.equal(checkedIn, renderCompatibilityMatrix(registry));
});
