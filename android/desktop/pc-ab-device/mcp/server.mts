// awai-device-ops MCP Server (AWAI-4581 / AWAI-4143, item:1423)
//
// Zero-dependency Node 24 TypeScript stdio MCP server (protocol 2025-11-25) wrapping
// network-awai/awai-os `device-ops.mts` and `device-procedures.mts` OSDK Actions and Functions
// in-process. Never shells out to ad-hoc adb / ssh / kvm commands (codex:device-ops-ontology).
//
// Safety invariants:
//   - Every state-changing tool strictly enforces two-phase execution:
//       mode: "validate" -> VALIDATE_ONLY (returns runId + receiptDigest + requiresOwner + humanSteps)
//       mode: "execute"  -> VALIDATE_AND_EXECUTE (requires runId, matching receiptDigest, approvalRef)
//   - Owner-gated tools (`verify_agent_access_lease_window`, `enroll_controller`) fail closed
//     without explicit owner flag (`allowLeaseWindow: true` / `allowEnrollController: true`) and `approvalRef`.
//   - ADR-0093 recursive redaction strips any literal 6-digit pairing code field, standalone
//     6-digit code string, `op://` URI, PEM private key marker, or IPv4:port pairing endpoint
//     in sensitive keys before writing any JSON-RPC response.
//   - TCP 5555 is never opened or referenced as a valid transport.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import {
  cli as deviceOpsCli,
  type DeviceOpsContext,
} from "../osdk/device-ops.mts";
import {
  cli as deviceProceduresCli,
  type ProcedureContext,
} from "../osdk/device-procedures.mts";
import { designDecisionSummaries } from "../osdk/shipping-agent-ops-decisions.mts";

export const MCP_PROTOCOL_VERSION = "2025-11-25" as const;
export const SERVER_NAME = "awai-device-ops" as const;
export const SERVER_VERSION = "0.1.0" as const;

const HERE = import.meta.dirname;

const SENSITIVE_KEY_RE = /^(?:rawCode|pairingCode|pairing_code|pin|password|secret|privateKey|private_key|token|authToken|credentialValue|credential_value|serviceAccount)$/i;
const PRIVATE_KEY_RE = /-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----/i;
const OP_URI_RE = /op:\/\/\S+/i;
const STANDALONE_6DIGIT_RE = /^\d{6}$/;
const PAIR_CMD_RE = /\badb\s+pair\s+\S+\s+\d{6}\b/gi;
const EMBEDDED_6DIGIT_CODE_RE = /((?:pairing\s*code|pair\s*code|code|ペア設定コード)\s*[:=：]\s*)\d{6}\b/gi;

/**
 * ADR-0093 recursive output redaction guard.
 * Never returns literal 6-digit pairing codes, `op://` references, private keys, or raw secret keys.
 */
export function redactAndVerifyMcpValue(value: unknown, keyName = ""): unknown {
  if (SENSITIVE_KEY_RE.test(keyName)) {
    return "[REDACTED_ADR0093]";
  }
  if (typeof value === "string") {
    if (PRIVATE_KEY_RE.test(value) || OP_URI_RE.test(value)) {
      return "[REDACTED_ADR0093]";
    }
    if (STANDALONE_6DIGIT_RE.test(value.trim())) {
      return "[REDACTED_6DIGIT]";
    }
    return value
      .replace(PAIR_CMD_RE, "adb pair [REDACTED_ADDR] [REDACTED_6DIGIT]")
      .replace(EMBEDDED_6DIGIT_CODE_RE, "$1[REDACTED_6DIGIT]");
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAndVerifyMcpValue(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactAndVerifyMcpValue(v, k);
    }
    return out;
  }
  return value;
}

export type ToolDefinition = {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  openWorld: boolean;
  ownerGated: boolean;
  backingModule: "device-ops" | "device-procedures";
  backingName: string;
  inputSchema: Record<string, unknown>;
};

const READ_ONLY_TOOLS: ToolDefinition[] = [
  {
    name: "device_state",
    title: "Device state",
    description: "Read registered Device, ControlPath, DeviceActionRun, and HumanStep rows from the OSDK journal.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "device-state",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "control_paths",
    title: "Control paths available",
    description: "List confirmed, stale, and unavailable agent control paths for a registered device.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "control-paths-available",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "adb_mdns",
    title: "ADB mDNS discovery",
    description: "Check whether adb mDNS advertises a TLS connect endpoint matching the device serialSha256.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "adb-mdns",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "agent_access_state",
    title: "Agent access state (redacted)",
    description: "Read AwaiAgentAccess package, permission, LeaseOverlayService, enrolledControllerCount, audit receipt hash, and mDNS presence (ADR-0093 redacted).",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "agent-access-state",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "screen_nav_state",
    title: "ScreenNavigationService state",
    description: "Read accessibility binding/capabilities (129/137), redacted hierarchy counts/packages, and permission/app-op audit for Itonami and AwaiAgentAccess.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "screen-nav-state",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "platform_state",
    title: "Platform state",
    description: "Read the GPU renderer, encryption state, ADB settings, Vulkan features and the last WebGPU probe result of a registered device. Changes nothing.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "platform-state",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "updater_jobs",
    title: "Updater WorkManager jobs",
    description: "Read scheduled Updater check jobs and next earliest run times (shortened job ids).",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "updater-jobs",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "updater_diagnostics",
    title: "Updater diagnostics",
    description: "Run read-only org.lineageos.updater package, boot_count, exit-info, process, service, and filtered logcat diagnostics.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-procedures", backingName: "updater-diagnostics",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" }, serial: { type: "string" } }, required: ["serial"], additionalProperties: false },
  },
  {
    name: "updater_ui",
    title: "Updater UI summary (redacted)",
    description: "Read redacted summary of the Updater screen nodes, rows, and next UI decision (fails closed on Agent access / pairing screens).",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "updater-ui",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "boot_reports",
    title: "Boot reports",
    description: "List newest unit boot reports from the feed Worker BOOT_REPORTS KV.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "boot-reports",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["deviceId"], additionalProperties: false },
  },
  {
    name: "audio_input_state",
    title: "Audio input state",
    description: "Run read-only media.audio_flinger and media.audio_policy microphone presence check.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-procedures", backingName: "audio-input-state",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" }, serial: { type: "string" } }, required: ["serial"], additionalProperties: false },
  },
  {
    name: "ship_os_assess",
    title: "Ship OS assessment",
    description: "Rank a ship profile JSON file via ship-os.mts.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "ship-os-assess",
    inputSchema: { type: "object", properties: { inPath: { type: "string" } }, required: ["inPath"], additionalProperties: false },
  },
  {
    name: "home_role",
    title: "HOME role inspection",
    description: "Inspect resolved MAIN/HOME activity, android.app.role.HOME holder, HOME candidates, and network.awai.home package path.",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-procedures", backingName: "home-role",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" }, serial: { type: "string" } }, required: ["serial"], additionalProperties: false },
  },
  {
    name: "enrolled_controllers",
    title: "Enrolled controllers",
    description: "List owner-enrolled fleet controller metadata pins (dango/caveat-wire-v1 digests; zero private keys).",
    readOnly: true, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "enrolled-controllers",
    inputSchema: { type: "object", properties: { deviceId: { type: "string" } }, required: ["deviceId"], additionalProperties: false },
  },
];

function twoPhaseSchema(extraProps: Record<string, unknown>, validateRequired: string[] = []) {
  return {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["validate", "execute"], description: "Mandatory two-phase OSDK execution: validate (VALIDATE_ONLY) first, then execute (VALIDATE_AND_EXECUTE) with receiptDigest." },
      deviceId: { type: "string" },
      serial: { type: "string" },
      issueKey: { type: "string" },
      runId: { type: "string", description: "Required for mode=execute; optional override for mode=validate." },
      receiptDigest: { type: "string", description: "64-hex SHA-256 validate receipt digest (required for mode=execute)." },
      approvalRef: { type: "string", description: "Approval reference (required for mode=execute, and on mode=validate for owner-gated tools)." },
      ...extraProps,
    },
    required: ["mode", ...validateRequired],
    additionalProperties: false,
  };
}

const STATE_CHANGING_TOOLS: ToolDefinition[] = [
  {
    name: "adb_connect",
    title: "Connect ADB TLS",
    description: "Connect to a device's advertised TLS wireless debugging endpoint (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "adb-connect",
    inputSchema: twoPhaseSchema({}, ["deviceId"]),
  },
  {
    name: "readback_device",
    title: "Device readback",
    description: "Refresh device build, slot, verified boot, user state, /data size, and dynamic OTA window (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "readback-device",
    inputSchema: twoPhaseSchema({}, ["deviceId"]),
  },
  {
    name: "unlock_device",
    title: "Unlock device",
    description: "Unlock user 0 using TestCredential reference only (never literal PIN; VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "unlock-device",
    inputSchema: twoPhaseSchema({ via: { type: "string", enum: ["adb", "comet"] } }, ["deviceId"]),
  },
  {
    name: "install_updater_apk",
    title: "Install Updater APK",
    description: "Install a pinned, signature-verified higher-versionCode org.lineageos.updater APK (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: true, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "install-updater-apk",
    inputSchema: twoPhaseSchema({
      apk: { type: "string" },
      apkSha256: { type: "string" },
      expectedCertSha256: { type: "string" },
      ledgerPath: { type: "string" },
    }, ["deviceId"]),
  },
  {
    name: "uninstall_updater_update",
    title: "Uninstall Updater /data overlay",
    description: "Remove a /data/app overlay for org.lineageos.updater with post-state verification (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: true, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "uninstall-updater-update",
    inputSchema: twoPhaseSchema({}, ["deviceId"]),
  },
  {
    name: "updater_install",
    title: "Install OTA update via Updater UI",
    description: "Start a size-verified feed OTA install through the Updater screen (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: true, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "updater-install",
    inputSchema: twoPhaseSchema({ expectBytes: { type: "integer", minimum: 1 } }, ["deviceId"]),
  },
  {
    name: "updater_reboot",
    title: "Reboot pending OTA",
    description: "Tap Reboot in Updater only when pending-reboot screen is verified (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: true, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "updater-reboot",
    inputSchema: twoPhaseSchema({}, ["deviceId"]),
  },
  {
    name: "verify_agent_access_pairing",
    title: "Verify Agent access pairing UI (redacted)",
    description: "Open AgentAccessActivity twice and verify redacted UI/mDNS state without tapping Turn on/off (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "verify-agent-access-pairing",
    inputSchema: twoPhaseSchema({}, ["deviceId"]),
  },
  {
    name: "verify_agent_access_lease_window",
    title: "Verify Agent access lease window (owner-gated)",
    description: "Owner-gated single Turn-on -> redacted pairing/overlay check -> Stop/revoke window (requires allowLeaseWindow=true and approvalRef).",
    readOnly: false, destructive: true, openWorld: false, ownerGated: true,
    backingModule: "device-ops", backingName: "verify-agent-access-lease-window",
    inputSchema: twoPhaseSchema({
      allowLeaseWindow: { type: "boolean" },
      stopAfterVerify: { type: "boolean" },
    }, ["deviceId"]),
  },
  {
    name: "comet_wake",
    title: "Comet Q wake",
    description: "Send allowlisted wake key via Comet Q KVM under a named procedure (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "comet-wake",
    inputSchema: twoPhaseSchema({ procedure: { type: "string" } }, ["deviceId"]),
  },
  {
    name: "comet_key",
    title: "Comet Q key",
    description: "Send allowlisted key(s) via Comet Q KVM after live frame check (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "comet-key",
    inputSchema: twoPhaseSchema({ procedure: { type: "string" }, keys: { type: "string" } }, ["deviceId"]),
  },
  {
    name: "enroll_controller",
    title: "Enroll fleet controller (owner-gated)",
    description: "Pin an owner-approved controller key fingerprint with dango/caveat-wire-v1 metadata (requires allowEnrollController=true and approvalRef; zero private keys).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: true,
    backingModule: "device-ops", backingName: "enroll-controller",
    inputSchema: twoPhaseSchema({
      allowEnrollController: { type: "boolean" },
      controllerId: { type: "string" },
      keyFingerprintSha256: { type: "string" },
      expiresHours: { type: "integer", minimum: 1, maximum: 720 },
    }, ["deviceId"]),
  },
  {
    name: "forget_enrolled_controller",
    title: "Forget enrolled controller",
    description: "Revoke one enrolled controller in the fleet records (narrowing action; VALIDATE_ONLY -> VALIDATE_AND_EXECUTE). Its ADB key is removed on the device itself, with Forget enrolled controllers.",
    readOnly: false, destructive: true, openWorld: false, ownerGated: false,
    backingModule: "device-ops", backingName: "forget-enrolled-controller",
    inputSchema: twoPhaseSchema({ controllerId: { type: "string" } }, ["deviceId"]),
  },
  {
    name: "grant_agent_access_overlay",
    title: "Grant AwaiAgentAccess overlay app-op",
    description: "Set SYSTEM_ALERT_WINDOW app-op to allow for network.awai.agentaccess and read back (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-procedures", backingName: "grant-agent-access-overlay",
    inputSchema: twoPhaseSchema({}, ["serial"]),
  },
  {
    name: "migrate_home_role",
    title: "Migrate HOME role to Awai Home",
    description: "Set android.app.role.HOME holder to network.awai.home while keeping com.android.launcher3 as fallback (VALIDATE_ONLY -> VALIDATE_AND_EXECUTE).",
    readOnly: false, destructive: false, openWorld: false, ownerGated: false,
    backingModule: "device-procedures", backingName: "migrate-home-role",
    inputSchema: twoPhaseSchema({}, ["serial"]),
  },
];

export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  ...READ_ONLY_TOOLS,
  ...STATE_CHANGING_TOOLS,
];

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((t) => [t.name, t]));

export type McpServerDeps = {
  deviceOps?: Partial<DeviceOpsContext>;
  deviceProcedures?: Partial<ProcedureContext>;
  historyDir?: string;
};

function makeResourceList() {
  return [
    {
      uri: "awai-device-ops://catalog/tools",
      name: "tool-catalog",
      title: "Awai device ops tool registry",
      mimeType: "application/json",
    },
    {
      uri: "awai-device-ops://policy/decisions",
      name: "design-decisions",
      title: "AWAI-4581 canonical DesignDecision records",
      mimeType: "application/json",
    },
    ...READ_ONLY_TOOLS.map((t) => ({
      uri: `awai-device-ops://tools/${t.name}`,
      name: t.name,
      title: t.title,
      mimeType: "application/json",
    })),
  ];
}

function mcpOk(structured: unknown) {
  const safe = redactAndVerifyMcpValue(structured);
  return {
    content: [{ type: "text", text: JSON.stringify(safe, null, 2) }],
    structuredContent: safe,
  };
}

function mcpErr(code: string, message: string, extra?: Record<string, unknown>) {
  const safeMsg = String(redactAndVerifyMcpValue(message));
  return {
    isError: true,
    content: [{ type: "text", text: safeMsg }],
    structuredContent: redactAndVerifyMcpValue({ code, message: safeMsg, ...(extra ?? {}) }),
  };
}

function appendFlag(argv: string[], flag: string, value: unknown) {
  if (value === undefined || value === null || value === "") return;
  argv.push(flag, String(value));
}

export function createDeviceOpsMcpServer(deps: McpServerDeps = {}) {
  const defaultHistory = deps.historyDir ?? process.env.AWAI_FLEET_HISTORY;

  async function callReadOnlyTool(tool: ToolDefinition, args: Record<string, unknown>) {
    if (tool.backingModule === "device-ops") {
      const argv: string[] = ["function", tool.backingName];
      if (tool.name === "ship_os_assess") {
        if (typeof args.inPath !== "string" || !args.inPath.trim()) {
          return mcpErr("invalid-argument", "inPath is required for ship_os_assess");
        }
        appendFlag(argv, "--in", args.inPath);
      } else {
        if (typeof args.deviceId !== "string" || !args.deviceId.trim()) {
          return mcpErr("invalid-argument", `deviceId is required for ${tool.name}`);
        }
        appendFlag(argv, "--device", args.deviceId);
        if (tool.name === "boot_reports" && args.limit !== undefined) {
          appendFlag(argv, "--limit", args.limit);
        }
      }
      if (defaultHistory) appendFlag(argv, "--history", defaultHistory);
      const res = await deviceOpsCli(argv, deps.deviceOps);
      return mcpOk(res);
    }

    if (typeof args.serial !== "string" || !args.serial.trim()) {
      return mcpErr("invalid-argument", `serial is required for ${tool.name}`);
    }
    const argv: string[] = ["function", tool.backingName, "--serial", args.serial];
    appendFlag(argv, "--device", args.deviceId);
    if (defaultHistory) appendFlag(argv, "--history", defaultHistory);
    const res = await deviceProceduresCli(argv, deps.deviceProcedures);
    return mcpOk(res);
  }

  async function callStateChangingTool(tool: ToolDefinition, args: Record<string, unknown>) {
    const mode = args.mode;
    if (mode !== "validate" && mode !== "execute") {
      return mcpErr(
        "two-phase-required",
        `${tool.name} requires explicit mode="validate" (VALIDATE_ONLY) followed by mode="execute" (VALIDATE_AND_EXECUTE) with receiptDigest`,
      );
    }

    if (mode === "execute") {
      if (typeof args.runId !== "string" || !args.runId.trim()) {
        return mcpErr("validate-receipt-required", `${tool.name} mode=execute requires runId from a prior mode=validate call`);
      }
      if (typeof args.receiptDigest !== "string" || !/^[0-9a-f]{64}$/.test(args.receiptDigest)) {
        return mcpErr("validate-receipt-required", `${tool.name} mode=execute requires a 64-hex receiptDigest from mode=validate`);
      }
      if (typeof args.approvalRef !== "string" || !args.approvalRef.trim()) {
        return mcpErr("approval-ref-required", `${tool.name} mode=execute requires approvalRef`);
      }
      const argv: string[] = [
        "execute",
        "--run", args.runId,
        "--receipt", args.receiptDigest,
        "--approval", args.approvalRef,
      ];
      if (defaultHistory) appendFlag(argv, "--history", defaultHistory);
      const res = tool.backingModule === "device-ops"
        ? await deviceOpsCli(argv, deps.deviceOps)
        : await deviceProceduresCli(argv, deps.deviceProcedures);
      return mcpOk(res);
    }

    // mode === "validate"
    if (tool.ownerGated) {
      if (tool.name === "verify_agent_access_lease_window" && args.allowLeaseWindow !== true) {
        return mcpErr("owner-gate-required", "verify_agent_access_lease_window requires explicit allowLeaseWindow=true and approvalRef");
      }
      if (tool.name === "enroll_controller" && args.allowEnrollController !== true) {
        return mcpErr("owner-gate-required", "enroll_controller requires explicit allowEnrollController=true and approvalRef");
      }
      if (typeof args.approvalRef !== "string" || !args.approvalRef.trim()) {
        return mcpErr("owner-gate-required", `${tool.name} is owner-gated and requires approvalRef on validate`);
      }
    }

    if (tool.backingModule === "device-ops") {
      if (typeof args.deviceId !== "string" || !args.deviceId.trim()) {
        return mcpErr("invalid-argument", `deviceId is required for ${tool.name}`);
      }
      const argv: string[] = ["validate", "--action", tool.backingName, "--device", args.deviceId];
      appendFlag(argv, "--issue", args.issueKey);
      appendFlag(argv, "--run", args.runId);
      appendFlag(argv, "--via", args.via);
      appendFlag(argv, "--expect-bytes", args.expectBytes);
      appendFlag(argv, "--apk", args.apk);
      appendFlag(argv, "--apk-sha256", args.apkSha256);
      appendFlag(argv, "--expected-cert-sha256", args.expectedCertSha256);
      appendFlag(argv, "--ledger", args.ledgerPath);
      appendFlag(argv, "--procedure", args.procedure);
      appendFlag(argv, "--keys", args.keys);
      if (args.allowLeaseWindow !== undefined) appendFlag(argv, "--allow-lease-window", args.allowLeaseWindow);
      if (args.stopAfterVerify !== undefined) appendFlag(argv, "--stop-after-verify", args.stopAfterVerify);
      if (args.allowEnrollController !== undefined) appendFlag(argv, "--allow-enroll-controller", args.allowEnrollController);
      appendFlag(argv, "--controller-id", args.controllerId);
      appendFlag(argv, "--key-fingerprint-sha256", args.keyFingerprintSha256);
      appendFlag(argv, "--expires-hours", args.expiresHours);
      if (tool.ownerGated) appendFlag(argv, "--approval", args.approvalRef);
      if (defaultHistory) appendFlag(argv, "--history", defaultHistory);
      const res = await deviceOpsCli(argv, deps.deviceOps);
      if ((res as { decision?: string })?.decision === "fail-closed-block") {
        return mcpErr("fail-closed-block", `validation blocked for ${tool.name}`, res as Record<string, unknown>);
      }
      return mcpOk(res);
    }

    // device-procedures validate
    if (typeof args.serial !== "string" || !args.serial.trim()) {
      return mcpErr("invalid-argument", `serial is required for ${tool.name}`);
    }
    const argv: string[] = ["validate", "--procedure", tool.backingName, "--serial", args.serial];
    appendFlag(argv, "--device", args.deviceId);
    appendFlag(argv, "--issue", args.issueKey);
    appendFlag(argv, "--run", args.runId);
    if (defaultHistory) appendFlag(argv, "--history", defaultHistory);
    const res = await deviceProceduresCli(argv, deps.deviceProcedures);
    if ((res as { decision?: string })?.decision === "fail-closed-block") {
      return mcpErr("fail-closed-block", `validation blocked for ${tool.name}`, res as Record<string, unknown>);
    }
    return mcpOk(res);
  }

  async function handle(m: { method?: string; params?: Record<string, unknown> }): Promise<unknown> {
    switch (m.method) {
      case "initialize":
        return {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: SERVER_NAME, title: "Awai Device Ops", version: SERVER_VERSION },
          instructions:
            "Awai OS shipping-image device operations MCP server (AWAI-4581 / AWAI-4143). " +
            "Backed strictly by OSDK device-ops.mts and device-procedures.mts. " +
            "All state-changing tools enforce VALIDATE_ONLY -> VALIDATE_AND_EXECUTE. " +
            "ADR-0093 redaction strips secrets and 6-digit pairing codes. TCP 5555 stays closed on user builds.",
        };
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: TOOL_DEFINITIONS.map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: {
              readOnlyHint: t.readOnly,
              destructiveHint: t.destructive,
              openWorldHint: t.openWorld,
            },
            _meta: {
              awai: {
                backingModule: t.backingModule,
                backingName: t.backingName,
                ownerGated: t.ownerGated,
                twoPhaseRequired: !t.readOnly,
                redaction: "ADR-0093",
              },
            },
          })),
        };
      case "tools/call": {
        const name = String(m.params?.name ?? "");
        const tool = TOOL_MAP.get(name);
        if (!tool) {
          throw Object.assign(new Error(`unknown tool ${name}`), { code: -32602 });
        }
        const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
        try {
          if (tool.readOnly) return await callReadOnlyTool(tool, args);
          return await callStateChangingTool(tool, args);
        } catch (e) {
          const err = e as { code?: string; message?: string };
          return mcpErr(err.code ?? "tool-error", err.message ?? String(e));
        }
      }
      case "resources/list":
        return { resources: makeResourceList() };
      case "resources/read": {
        const uri = String(m.params?.uri ?? "");
        if (uri === "awai-device-ops://catalog/tools") {
          const reg = JSON.parse(readFileSync(resolve(HERE, "tools-registry.json"), "utf8"));
          return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(redactAndVerifyMcpValue(reg), null, 2) }] };
        }
        if (uri === "awai-device-ops://policy/decisions") {
          return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(designDecisionSummaries(), null, 2) }] };
        }
        const match = /^awai-device-ops:\/\/tools\/([a-z0-9_]+)$/.exec(uri);
        if (match && TOOL_MAP.get(match[1])?.readOnly) {
          const tool = TOOL_MAP.get(match[1])!;
          return {
            contents: [{
              uri,
              mimeType: "application/json",
              text: JSON.stringify({
                name: tool.name,
                title: tool.title,
                description: tool.description,
                readOnly: true,
                backingModule: tool.backingModule,
                backingName: tool.backingName,
                inputSchema: tool.inputSchema,
                redaction: "ADR-0093",
              }, null, 2),
            }],
          };
        }
        throw Object.assign(new Error(`unknown resource: ${uri}`), { code: -32002 });
      }
      default:
        throw Object.assign(new Error(`method not found: ${String(m.method)}`), { code: -32601 });
    }
  }

  return { handle };
}

function startStdio() {
  const server = createDeviceOpsMcpServer();
  const send = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`);
  createInterface({ input: process.stdin }).on("line", async (line) => {
    if (!line.trim()) return;
    let m: { id?: unknown; method?: string; params?: Record<string, unknown> };
    try {
      m = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      return;
    }
    if (m.id === undefined) return;
    try {
      send({ jsonrpc: "2.0", id: m.id, result: await server.handle(m) });
    } catch (e) {
      const err = e as { code?: number; message?: string };
      send({ jsonrpc: "2.0", id: m.id, error: { code: err.code ?? -32603, message: String(redactAndVerifyMcpValue(err.message ?? String(e))) } });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  startStdio();
}
