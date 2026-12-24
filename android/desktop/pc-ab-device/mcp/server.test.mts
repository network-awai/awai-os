// Tests for awai-device-ops stdio MCP server & portable Agent Plugin manifests (AWAI-4581 / AWAI-4143).
// Runs in-process and over stdio JSON-RPC with mock OSDK backends — zero live device or network calls.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { act, Journal } from "../osdk/fleet-ops.mts";
import { createDeviceOpsMcpServer, redactAndVerifyMcpValue, TOOL_DEFINITIONS } from "./server.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = "2026-12-21T05:30:00.000Z";
const SERIAL_SHA = "a".repeat(64);
const FP_SHA = "b".repeat(64);

async function makeSeededJournal() {
  const dir = mkdtempSync(path.join(tmpdir(), "awai-mcp-test-"));
  const journal = new Journal(dir);
  const writer = { journal, mirror: async () => "local:test" };
  await act(writer, "register-device", {
    deviceId: "7735hs-test",
    unitId: "unit-test",
    model: "7735HS",
    serialSha256: SERIAL_SHA,
    abi: "x86_64",
    build: "1796450145",
    buildType: "user",
    slot: "b",
    wiredMac: "aa:bb:cc:dd:ee:ff",
    updateEngineStatus: "UPDATE_STATUS_IDLE",
    otaWindow: JSON.stringify({ open: true }),
    verifiedBootState: "green",
    userState: "RUNNING_UNLOCKED",
    readbackAt: NOW,
  });
  await act(writer, "record-control-path", {
    pathId: "7735hs-test.wifi-adb",
    deviceId: "7735hs-test",
    kind: "wifi-adb",
    availability: "confirmed",
    evidence: "observed",
    endpoint: "192.0.2.10:37000",
    observedAt: NOW,
  });
  return { dir, writer };
}

function makeFakeDeps(writer: { journal: Journal; mirror: () => Promise<void> }) {
  const fakePort = {
    agentAccessState: () => ({
      ok: true,
      installed: true,
      versionCode: "3",
      hasAgentAccessActivity: true,
      hasLeaseOverlayService: true,
      hasLeaseReceiver: true,
      settingsTileResolves: true,
      grantedPermissions: { MANAGE_DEBUGGING: true },
      adbWifiEnabled: true,
      developmentSettingsEnabled: true,
      leaseServiceRunning: false,
      leaseActive: false,
      enrolledControllerCount: 1,
      escX2Armed: false,
      auditEntryCount: 2,
      lastAuditReceiptSha256: "c".repeat(64),
      rawCode: "654321",
      pairingCode: "987654",
      mdnsConnectPresent: true,
      mdnsPairingPresent: false,
      detail: "Pairing code: 123456; adb pair 192.0.2.10:37123 123456",
    }),
    screenNavState: () => ({
      ok: true,
      accessibility: { accessibilityEnabled: true, serviceEnabled: true, serviceBound: true, capabilities: 137 },
      hierarchy: { hierarchyAvailable: true, sensitiveScreenRedacted: false, nodeCount: 12, clickableCount: 3, packages: ["network.awai.home"], redaction: "ADR-0093" },
      itonami: { installed: true, postNotificationsRequested: false },
      agentAccess: { installed: true, postNotificationsRequested: true, systemAlertWindowAppOpMode: "allow" },
      detail: "ok",
    }),
    mdnsServices: () => [],
    updaterJobs: () => ({ ok: true, rows: [], scheduledJobIds: [], detail: "ok" }),
    uiNodes: () => [],
    windowState: () => ({ ok: true, keyguardShowing: false, screenOn: true, detail: "unlocked" }),
    readback: () => ({ ok: false, detail: "mock" }),
    adbConnect: () => ({ ok: true, detail: "connected" }),
    reboot: () => ({ ok: true, detail: "rebooted" }),
    userState: () => ({ ok: true, state: "RUNNING_UNLOCKED", detail: "unlocked" }),
    inputKey: () => ({ ok: true, detail: "key" }),
    inputText: () => ({ ok: true, detail: "text" }),
    agentAccessOpen: () => ({ ok: true, detail: "open" }),
    tap: () => {},
    back: () => {},
    home: () => {},
    sleep: () => {},
    triggerOtaCheck: () => ({ ok: true, detail: "ok" }),
    inspectUpdaterApk: () => ({ ok: false, detail: "mock" }),
    updaterPackageInfo: () => ({ ok: false, installed: false, isUpdatedSystemApp: false, defaultToDeviceProtectedStorage: false, detail: "mock" }),
    installUpdaterApk: () => ({ ok: false, detail: "mock" }),
    uninstallUpdaterUpdate: () => ({ ok: false, detail: "mock" }),
    legacyOsdkPackageInfo: () => ({ ok: true, packageName: "network.awai.gaka.osdk", installed: false, isDataApp: false, detail: "mock" }),
    uninstallLegacyOsdkApp: () => ({ ok: false, detail: "mock" }),
  };

  const fakeProcPort = {
    run: (step: { args: string[] }) => ({
      ok: true,
      status: 0,
      stdout: step.args.join(" ").includes("pm path network.awai.agentaccess")
        ? "package:/system/system_ext/priv-app/AwaiAgentAccess/AwaiAgentAccess.apk\n"
        : step.args.join(" ").includes("SYSTEM_ALERT_WINDOW")
          ? "SYSTEM_ALERT_WINDOW: allow\n"
          : "ok\n",
      stderr: "",
    }),
    sha256File: () => undefined,
    readFile: () => "",
    writeFile: () => {},
    fileInfo: () => undefined,
  };

  return {
    deviceOps: {
      writer,
      port: fakePort as never,
      runner: () => ({ ok: true, events: [] }),
      kv: { list: () => [], get: () => undefined },
      now: () => NOW,
      sleep: () => {},
    },
    deviceProcedures: {
      writer,
      port: fakeProcPort as never,
      now: () => NOW,
    },
  };
}

test("plugin manifests, tools-registry.json, and SKILL.md agree with server TOOL_DEFINITIONS (AWAI-4143)", () => {
  const plugin = JSON.parse(readFileSync(path.join(HERE, "plugin.json"), "utf8"));
  const claude = JSON.parse(readFileSync(path.join(HERE, ".claude-plugin/plugin.json"), "utf8"));
  const mcp = JSON.parse(readFileSync(path.join(HERE, "mcp.json"), "utf8"));
  const reg = JSON.parse(readFileSync(path.join(HERE, "tools-registry.json"), "utf8"));
  const skill = readFileSync(path.join(HERE, "skills/awai-device-ops/SKILL.md"), "utf8");

  assert.equal(plugin.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.equal(mcp.$schema, "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json");
  assert.equal(plugin.profile, "AWAI-4143");
  assert.equal(plugin.name, claude.name);
  assert.equal(plugin.version, claude.version);
  assert.equal(plugin.invariants.unauthenticatedTcp5555Forbidden, true);
  assert.equal(plugin.invariants.twoPhaseRequired, true);
  assert.ok(mcp.mcpServers["awai-device-ops"].args[0].endsWith("/server.mts"));
  assert.ok(claude.mcpServers["awai-device-ops"].args[0].endsWith("/server.mts"));
  assert.match(skill, /VALIDATE_ONLY/);
  assert.match(skill, /ADR-0093/);

  const regNames = reg.tools.map((t: { name: string }) => t.name).sort();
  const srvNames = TOOL_DEFINITIONS.map((t) => t.name).sort();
  assert.deepEqual(regNames, srvNames);

  for (const requiredRead of [
    "device_state", "control_paths", "adb_mdns", "agent_access_state", "screen_nav_state", "platform_state",
    "updater_jobs", "updater_diagnostics", "updater_ui", "boot_reports", "audio_input_state",
    "ship_os_assess", "home_role", "enrolled_controllers",
  ]) {
    assert.equal(TOOL_DEFINITIONS.find((t) => t.name === requiredRead)?.readOnly, true, requiredRead);
  }
  for (const requiredWrite of [
    "adb_connect", "readback_device", "unlock_device", "install_updater_apk",
    "uninstall_updater_update", "updater_install", "updater_reboot",
    "verify_agent_access_pairing", "verify_agent_access_lease_window",
    "comet_wake", "comet_key", "enroll_controller", "forget_enrolled_controller",
    "grant_agent_access_overlay", "migrate_home_role",
  ]) {
    assert.equal(TOOL_DEFINITIONS.find((t) => t.name === requiredWrite)?.readOnly, false, requiredWrite);
  }
});

test("ADR-0093 recursive redaction strips 6-digit codes, op:// URIs, and private keys", () => {
  const input = {
    rawCode: "123456",
    pairingCode: "654321",
    codeOnly: "789012",
    note: "Pairing code: 112233; adb pair 192.0.2.99:41234 112233",
    ref: "op://vault/item/key",
    pem: "-----BEGIN " + "PRIVATE KEY-----abc",
    safe: "hello",
  };
  const redacted = redactAndVerifyMcpValue(input) as Record<string, string>;
  const serialized = JSON.stringify(redacted);
  for (const forbidden of ["123456", "654321", "789012", "112233", "op://", "BEGIN PRIVATE KEY"]) {
    assert.equal(serialized.includes(forbidden), false, `leaked ${forbidden}`);
  }
  assert.equal(redacted.safe, "hello");
});

test("MCP server enforces ADR-0093 redaction, two-phase execution, and owner gates", async () => {
  const { dir, writer } = await makeSeededJournal();
  try {
    const srv = createDeviceOpsMcpServer(makeFakeDeps(writer));
    const init = await srv.handle({ method: "initialize" }) as { protocolVersion: string };
    assert.equal(init.protocolVersion, "2025-11-25");

    // Read-only tool redacts injected 6-digit codes and secret-named fields.
    const aa = await srv.handle({
      method: "tools/call",
      params: { name: "agent_access_state", arguments: { deviceId: "7735hs-test" } },
    }) as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(aa.isError, undefined);
    for (const secret of ["654321", "987654", "123456", "192.0.2.10:37123"]) {
      assert.equal(aa.content[0].text.includes(secret), false, `leaked ${secret}`);
    }

    // Read-only resource check.
    const resList = await srv.handle({ method: "resources/list" }) as { resources: Array<{ uri: string }> };
    assert.ok(resList.resources.some((r) => r.uri === "awai-device-ops://policy/decisions"));
    const decisionsRes = await srv.handle({
      method: "resources/read",
      params: { uri: "awai-device-ops://policy/decisions" },
    }) as { contents: Array<{ text: string }> };
    assert.match(decisionsRes.contents[0].text, /awai-4581\.enrolled-vs-ephemeral-delegation/);

    // Direct execute without validate receipt is rejected.
    const directExec = await srv.handle({
      method: "tools/call",
      params: { name: "readback_device", arguments: { mode: "execute", deviceId: "7735hs-test" } },
    }) as { isError: boolean; structuredContent: { code: string } };
    assert.equal(directExec.isError, true);
    assert.equal(directExec.structuredContent.code, "validate-receipt-required");

    // Missing mode is rejected.
    const noMode = await srv.handle({
      method: "tools/call",
      params: { name: "readback_device", arguments: { deviceId: "7735hs-test" } },
    }) as { isError: boolean; structuredContent: { code: string } };
    assert.equal(noMode.isError, true);
    assert.equal(noMode.structuredContent.code, "two-phase-required");

    // Owner-gated tools fail closed without flag + approvalRef.
    const leaseBlocked = await srv.handle({
      method: "tools/call",
      params: { name: "verify_agent_access_lease_window", arguments: { mode: "validate", deviceId: "7735hs-test" } },
    }) as { isError: boolean; structuredContent: { code: string } };
    assert.equal(leaseBlocked.isError, true);
    assert.equal(leaseBlocked.structuredContent.code, "owner-gate-required");

    const enrollBlocked = await srv.handle({
      method: "tools/call",
      params: {
        name: "enroll_controller",
        arguments: { mode: "validate", deviceId: "7735hs-test", controllerId: "gad-ctl", keyFingerprintSha256: FP_SHA, expiresHours: 24 },
      },
    }) as { isError: boolean; structuredContent: { code: string } };
    assert.equal(enrollBlocked.isError, true);
    assert.equal(enrollBlocked.structuredContent.code, "owner-gate-required");

    // Validated two-phase enroll_controller -> enrolled_controllers -> forget_enrolled_controller.
    const enrollVal = await srv.handle({
      method: "tools/call",
      params: {
        name: "enroll_controller",
        arguments: {
          mode: "validate",
          deviceId: "7735hs-test",
          controllerId: "gad-ctl",
          keyFingerprintSha256: FP_SHA,
          expiresHours: 24,
          allowEnrollController: true,
          approvalRef: "owner-test-approval",
        },
      },
    }) as { isError?: boolean; structuredContent: { runId: string; receipt: string; requiresOwner: boolean } };
    assert.equal(enrollVal.isError, undefined);
    assert.equal(enrollVal.structuredContent.requiresOwner, true);

    // Mismatched receipt fails closed.
    const badReceipt = await srv.handle({
      method: "tools/call",
      params: {
        name: "enroll_controller",
        arguments: {
          mode: "execute",
          runId: enrollVal.structuredContent.runId,
          receiptDigest: "0".repeat(64),
          approvalRef: "owner-test-approval",
        },
      },
    }) as { isError: boolean };
    assert.equal(badReceipt.isError, true);

    // Fresh validate + matching execute succeeds.
    const enrollVal2 = await srv.handle({
      method: "tools/call",
      params: {
        name: "enroll_controller",
        arguments: {
          mode: "validate",
          deviceId: "7735hs-test",
          controllerId: "gad-ctl-2",
          keyFingerprintSha256: FP_SHA,
          expiresHours: 24,
          allowEnrollController: true,
          approvalRef: "owner-test-approval",
        },
      },
    }) as { structuredContent: { runId: string; receipt: string } };
    const enrollExec = await srv.handle({
      method: "tools/call",
      params: {
        name: "enroll_controller",
        arguments: {
          mode: "execute",
          runId: enrollVal2.structuredContent.runId,
          receiptDigest: enrollVal2.structuredContent.receipt,
          approvalRef: "owner-test-approval",
        },
      },
    }) as { isError?: boolean; structuredContent: { state: string } };
    assert.equal(enrollExec.isError, undefined);
    assert.equal(enrollExec.structuredContent.state, "done");

    const listRes = await srv.handle({
      method: "tools/call",
      params: { name: "enrolled_controllers", arguments: { deviceId: "7735hs-test" } },
    }) as { structuredContent: { controllers: Array<{ controllerId: string; state: string }> } };
    assert.equal(listRes.structuredContent.controllers.length, 1);
    assert.equal(listRes.structuredContent.controllers[0].state, "active");

    // Procedure two-phase tool (grant_agent_access_overlay).
    const procVal = await srv.handle({
      method: "tools/call",
      params: { name: "grant_agent_access_overlay", arguments: { mode: "validate", serial: "192.0.2.10:37000", deviceId: "7735hs-test" } },
    }) as { isError?: boolean; structuredContent: { runId: string; receipt: string } };
    assert.equal(procVal.isError, undefined);
    const procExec = await srv.handle({
      method: "tools/call",
      params: { name: "grant_agent_access_overlay", arguments: { mode: "execute", runId: procVal.structuredContent.runId, receiptDigest: procVal.structuredContent.receipt, approvalRef: "agent-test" } },
    }) as { isError?: boolean; structuredContent: { state: string } };
    assert.equal(procExec.isError, undefined);
    assert.equal(procExec.structuredContent.state, "done");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP server runs over stdio JSON-RPC 2.0", async () => {
  const p = spawn(process.execPath, [path.join(HERE, "server.mts")], { stdio: ["pipe", "pipe", "pipe"] });
  const waiters = new Map<number, (m: unknown) => void>();
  createInterface({ input: p.stdout! }).on("line", (line) => {
    const msg = JSON.parse(line) as { id: number };
    waiters.get(msg.id)?.(msg);
  });
  let seq = 0;
  const rpc = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++seq;
      waiters.set(id, (m) => resolve(m as Record<string, unknown>));
      p.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    const init = await rpc("initialize", { protocolVersion: "2025-11-25" });
    assert.equal((init.result as { protocolVersion: string }).protocolVersion, "2025-11-25");
    const tools = await rpc("tools/list");
    assert.equal(((tools.result as { tools: unknown[] }).tools).length, TOOL_DEFINITIONS.length);
  } finally {
    p.kill();
  }
});
