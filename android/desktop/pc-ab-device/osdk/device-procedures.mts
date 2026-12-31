// device-procedures.mts: the named device procedures of the awai-device-ops ontology (codex:osdk-device-ops, item 1336).
//
// Owner directive 2026-12-19 (codex:device-ops-ontology): every device debug step, command and operation runs only
// through Ontology SDK Actions and Functions. device-ops.mts holds the Actions on a registered Device (PXE, reboot,
// readback, Comet Q, adb input). This module holds the remaining device steps of the runbooks and READMEs, each as
// one fixed procedure:
//
//   Function (read-only probe)   node device-procedures.mts function NAME --serial S [--device ID] [params]
//   Action   (state-changing)    node device-procedures.mts validate --procedure NAME [--serial S] [--device ID] [params] [--issue KEY]
//                                node device-procedures.mts execute  --run RUN_ID --receipt DIGEST --approval REF
//   Catalog                      node device-procedures.mts list
//
// Gate scripts (verify-vm.py, the device-ontology check.sh / check-fixture.py) run through gates.mts (decisions-gates).
//
// Rules (device-operations-policy.mts, same version as device-ops.mts):
//   - a procedure is a fixed list of argument vectors (no shell strings); its parameters are checked against fixed
//     patterns and allowlists before anything runs;
//   - an Action runs VALIDATE_ONLY first. The receipt binds the procedure, run, target, parameters, the exact argument
//     vectors and the SHA-256 of every repository script the procedure runs. VALIDATE_AND_EXECUTE recomputes it and
//     refuses on any difference (a changed script, parameter or device fact needs a new VALIDATE_ONLY run);
//   - every Action run is a DeviceActionRun row (actionName "procedure:NAME") in the device-ops journal, with its
//     decision, receipt, state and the SHA-256 of its output as evidence;
//   - a target is explicit. emulator-NNNN and a loopback endpoint (Cuttlefish / QEMU forwarded adb) are disposable
//     VMs; any other serial is a registered Device (--device) whose wifi-adb or wired-adb path a Function confirmed
//     within 30 minutes at exactly that endpoint. A state-changing procedure on a Device also needs a fresh readback
//     and update_engine idle, so it never runs while an OTA is being applied;
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEVICE_OPS_POLICY, MAX_FACT_AGE_MS, controlPathsAvailable, factsOf } from "./device-ops.mts";
import { FleetError, Journal, act, osdkMirror, type Writer } from "./fleet-ops.mts";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const sha256 = (v: unknown) => createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");

/** Where a procedure may run. host: this machine only, no device. */
export const TARGET_CLASSES = ["host", "emulator", "local-vm", "device"] as const;
export type TargetClass = (typeof TARGET_CLASSES)[number];

const RE = {
  id: /^[a-z0-9][a-z0-9._-]{0,79}$/,
  sha256: /^[0-9a-f]{64}$/,
  serial: /^[A-Za-z0-9._:-]{1,64}$/,
  emulator: /^emulator-\d{4,5}$/,
  localVm: /^(127\.0\.0\.1|localhost):\d{1,5}$/,
  text: /^[^\n\r]{1,500}$/,
  absPath: /^\/(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9_./+@-]{1,400}$/,
  hostPort: /^(\d{1,3}\.){3}\d{1,3}:\d{1,5}$/,
  fleetFile: /^android\/desktop\/pc-ab-device\/devices\/fleets\/[a-z0-9][a-z0-9-]{0,62}\.json$/,
  deviceFile: /^android\/desktop\/pc-ab-device\/devices\/[a-z0-9][a-z0-9-]{0,62}\.json$/,
  /** Repository-relative or absolute path without `..` segments or shell metacharacters. */
  path: /^(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9_./+@-]{1,400}$/,
  apk: /^(?!.*(^|\/)\.\.(\/|$))\.agent-output\/[A-Za-z0-9][A-Za-z0-9._/-]{0,180}\.apk$/,
};

/** The target class of an explicit adb serial. */
export function classOf(serial: string): TargetClass {
  if (RE.emulator.test(serial)) return "emulator";
  if (RE.localVm.test(serial)) return "local-vm";
  return "device";
}

/** Classifies `home-role` output to determine whether android.app.role.HOME needs migration. */
export function assessHomeRoleMigration(homeRoleOutput: string): "ok-awai-home" | "needs-migration-launcher3" | "awai-home-missing" | "unknown" {
  const hasAwaiHome = /network\.awai\.home|AwaiHome\.apk/i.test(homeRoleOutput);
  const roleLine = /^\s*(?:com\.android\.launcher3|network\.awai\.home)\s*$/m.exec(homeRoleOutput)?.[0]?.trim();
  if (!hasAwaiHome && /pm path|package:/i.test(homeRoleOutput)) return "awai-home-missing";
  if (roleLine === "network.awai.home") return "ok-awai-home";
  if (roleLine === "com.android.launcher3") return "needs-migration-launcher3";
  return "unknown";
}

/** Parses `cmd overlay list` output for AWAI-3595 wagara mon icon overlays. */
export function parseWagaraOverlays(text: string): {
  total: number;
  enabled: number;
  overlays: Array<{ packageName: string; state: "enabled" | "disabled" | "other" }>;
} {
  const overlays: Array<{ packageName: string; state: "enabled" | "disabled" | "other" }> = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*\[([ x-])\]\s+(network\.awai\.overlay\.wagara\.[a-z0-9._-]+)\s*$/i.exec(line);
    if (!m) continue;
    const state = m[1] === "x" ? "enabled" : m[1] === " " ? "disabled" : "other";
    overlays.push({ packageName: m[2], state });
  }
  return { total: overlays.length, enabled: overlays.filter((o) => o.state === "enabled").length, overlays };
}

/** detachedLog: start the process detached (a server), its output to this new file; the step returns its pid. */
export type Step = { cmd: string; args: string[]; env?: Record<string, string>; timeoutMs?: number; expect?: RegExp; detachedLog?: string; stdoutTo?: string };
/** A step only a person at the unit can do (device-operations-policy HumanStep): exact instruction, precondition, completion signal. */
export type HumanStep = { stepId: string; instruction: string; commands: string[]; precondition: string; doNotUntilSignal: string; completionSignal: { kind: "file-appears"; match: string } };
type Param = { re: RegExp; required?: boolean; allowed?: readonly string[] };
export type Target = { class: TargetClass; serial?: string; deviceId?: string };
export type Procedure = {
  effect: "read-only" | "state-changing";
  targets: readonly TargetClass[];
  purpose: string;
  /** Repository scripts the procedure runs; their SHA-256 is bound into the receipt. */
  scripts?: readonly string[];
  params?: Record<string, Param>;
  /** Local input files whose actual SHA-256 and optional Android package are bound into the receipt. */
  artifacts?: (p: Record<string, string>) => Array<{ path: string; sha256: string; package?: string }>;
  /** Extra checks of parameters against the target. */
  check?: (p: Record<string, string>, t: Target) => string[];
  steps: (p: Record<string, string>, t: Target, run?: { runId: string; receipt: string; history: string }) => Step[];
};

const adbS = (t: Target, ...args: string[]): Step => ({ cmd: "adb", args: ["-s", String(t.serial), ...args], timeoutMs: 120_000 });
const instrumentOk = /INSTRUMENTATION_CODE: -1/;
const pathParam = (required = true): Param => ({ re: RE.path, required });

const SCRIPTS = {
  ontologyProbeBuild: "android/spikes/device-ontology/build-android-probe.py",
  qaDevice: "android/test/run-qa-device.mjs",
  fleetServer: "android/desktop/pc-ab-device/lab/fleet-server.py",
  deviceJson: "android/desktop/pc-ab-device/gen-device-json.py",
  probeUnit: "android/desktop/pc-ab-device/probe-unit.sh",
  installerAgent: "android/desktop/pc-ab-device/installer/agent.py",
  installerCore: "android/desktop/pc-ab-device/installer/core.py",
  installerDiagnostics: "android/desktop/pc-ab-device/installer/diagnostics.py",
  measureModel: "android/desktop/pc-ab-device/osdk/measure-model.mts",
} as const;

/**
 * The USB installer's own inspection tool, run on the unit at its maintenance console. The live installer is not
 * Android (no adb), runs no network service, and the Comet Q KVM is fixed to another unit, so no agent control path
 * reaches it: the procedure gives the exact console commands as a HumanStep and continues when its completion
 * signal (the exported diagnostics.json on the support volume, mounted on this host) appears.
 */
export const INSTALLER_CONSOLE = {
  agent: "/run/archiso/bootmnt/awai/installer/agent.py",
  supportDir: "/mnt/approved-support",
  commands: (device: string) => [
    "installer=/run/archiso/bootmnt/awai/installer/agent.py",
    'python3 "$installer" targets',
    `python3 "$installer" review ${device}`,
    "umask 077",
    'python3 "$installer" export > /mnt/approved-support/diagnostics.json',
  ],
} as const;

/** Checks an exported diagnostics.json with agent.py's own event filter: every event must survive it unchanged. */
export const INSTALLER_DIAGNOSTICS_CHECK_PY = String.raw`
import json, os, sys, tempfile
path, installer = sys.argv[1], sys.argv[2]
sys.path.insert(0, installer)
import agent
with open(path, encoding="utf-8") as f:
    doc = json.load(f)
problems = []
if not isinstance(doc, dict) or doc.get("schema") != "awai.installer.diagnostics.v1":
    problems.append("schema")
    doc = doc if isinstance(doc, dict) else {}
for key, kind in (("status", dict), ("events", list), ("dropped", bool), ("available", bool)):
    if not isinstance(doc.get(key), kind):
        problems.append("field:" + key)
rows = doc.get("events") if isinstance(doc.get("events"), list) else []
fd, tmp = tempfile.mkstemp()
try:
    with os.fdopen(fd, "w", encoding="utf-8") as out:
        for row in rows:
            out.write(json.dumps(row) + chr(10))
    kept = agent.events(tmp)["events"]
finally:
    os.unlink(tmp)
if kept != rows[-agent.MAX_LINES:]:
    problems.append("events-outside-agent-schema")
status = doc.get("status") or {}
print(json.dumps({"ok": not problems, "problems": problems, "events": len(rows), "lastStage": rows[-1]["stage"] if rows else None,
                  "source": status.get("source"), "state": (status.get("state") or {}).get("state")}))
sys.exit(1 if problems else 0)
`;

/**
 * The PXE installer autorun scripts. The fleet server renders them (gen-installer-autorun.py) and serves them to a
 * unit only for an admitted arm-pxe-* run (device-ops.mts); nothing runs them by hand. installer-autorun reads one.
 */
export const INSTALLER_AUTORUNS: Record<string, string> = {
  "7735hs-fleet-1": "android/desktop/pc-ab-device/devices/fleets/golden/7735hs-fleet-1.autorun.sh",
  "lab-6600h-1.factory-v4-lab": "android/desktop/pc-ab-device/devices/golden/lab-6600h-1.factory-v4-lab.autorun.sh",
};

/** The Kotoba DeviceAppClient pin of the device-ontology spike (KOTOBA-1000). */
export const DEVICE_ONTOLOGY_SDK = {
  base: "https://raw.githubusercontent.com/kotoba-lang/kotoba/5bde88fac1b1127baffc46d318828e8b8e8c9373/examples/device-app-ontology/sdk",
  files: [
    { from: "generated/java/org/kotoba/deviceapp/v01/DeviceAppClient.java", to: ".agent-output/sdk/DeviceAppClient.java", sha256: "f245f2435b8de93f9142675245abc0a22b6dd635eedc30e6f110809fedf297ff" },
    { from: "test/WrongType.java", to: ".agent-output/sdk/WrongType.java" },
  ],
} as const;

export const NEARBY_PROBE_OPS = ["state", "perms", "nsd-adv", "nsd-browse", "ble-adv", "ble-scan", "p2p", "stop"] as const;
const NEARBY_PACKAGE = "network.awai.nearbyprobe";
const ANY_ADB: readonly TargetClass[] = ["emulator", "local-vm", "device"];
const VMS: readonly TargetClass[] = ["emulator", "local-vm"];
const LOCAL_VM: readonly TargetClass[] = ["local-vm"];

/**
 * The 13 standard Awai apps (scripts/check-standard13-react.py) and their Android packages. This inventory is the
 * allowlist for the generic app procedures: an app name selects exactly one package, and nothing outside this table
 * can be installed, launched, read back or captured.
 */
export const STANDARD_APP_PACKAGES = {
  shashin: "network.awai.shashin",
  renrakusaki: "network.awai.renrakusaki",
  burauza: "network.awai.burauza",
  memo: "network.awai.memo",
  ongaku: "network.awai.ongaku",
  yotei: "network.awai.yotei",
  chosei: "network.awai.chosei",
  bunsho: "network.awai.bunsho",
  otegami: "network.awai.otegami",
  hozon: "network.awai.hozon",
  yoro: "network.awai.yoro",
  fairu: "network.awai.fairu",
  kensaku: "network.awai.kensaku",
} as const;
const STANDARD_APP_IDS = Object.keys(STANDARD_APP_PACKAGES) as Array<keyof typeof STANDARD_APP_PACKAGES>;
const STANDARD_APP_PARAM: Param = { re: /^[a-z0-9-]{1,40}$/, required: true, allowed: STANDARD_APP_IDS };
const appPackage = (app: string): string => STANDARD_APP_PACKAGES[app as keyof typeof STANDARD_APP_PACKAGES];
const apkParam: Param = { re: RE.apk, required: true };
const captureParam = (ext: "png" | "mp4"): Param => ({
  re: ext === "png" ? /^(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9][A-Za-z0-9._/-]{0,159}\.png$/ : /^(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9][A-Za-z0-9._/-]{0,159}\.mp4$/,
  required: true,
});
const capturePath = (file: string): string => `.agent-output/${file}`;

export const PROCEDURES: Record<string, Procedure> = {
  // ---------------------------------------------------------------------------------------- Functions (read-only)
  "nvme-handoff-readback": {
    effect: "read-only", targets: ANY_ADB, purpose: "7735HS NVMe handoff identity: build, A/B, slot, verified boot, adb tcp port, eth0, partitions, /data and /metadata mounts",
    steps: (_p, t) => [
      { cmd: "adb", args: ["devices", "-l"], timeoutMs: 30_000 },
      ...["ro.build.fingerprint", "ro.build.ab_update", "ro.boot.slot_suffix", "ro.boot.verifiedbootstate", "service.adb.tcp.port"].map((p) => adbS(t, "shell", "getprop", p)),
      adbS(t, "shell", "ip", "addr", "show", "dev", "eth0"),
      adbS(t, "shell", "cat", "/proc/partitions"),
      adbS(t, "shell", "cat", "/proc/mounts"),
    ],
  },
  "home-role": {
    effect: "read-only", targets: ANY_ADB, purpose: "Which activity resolves HOME, all HOME candidates, network.awai.home package path, and who holds android.app.role.HOME (fresh /data gets network.awai.home; upgraded units may retain com.android.launcher3 while MAIN/HOME resolves network.awai.home)",
    steps: (_p, t) => [
      adbS(t, "shell", "cmd", "package", "resolve-activity", "--brief", "-c", "android.intent.category.HOME", "-a", "android.intent.action.MAIN"),
      adbS(t, "shell", "cmd", "role", "get-role-holders", "--user", "0", "android.app.role.HOME"),
      adbS(t, "shell", "cmd", "package", "query-activities", "--brief", "-c", "android.intent.category.HOME", "-a", "android.intent.action.MAIN"),
      adbS(t, "shell", "pm", "path", "network.awai.home"),
    ],
  },
  "overlay-list": {
    effect: "read-only", targets: ANY_ADB,
    purpose: "List installed Runtime Resource Overlays (cmd overlay list) for AWAI-3595 wagara icon overlay verification",
    steps: (_p, t) => [adbS(t, "shell", "cmd", "overlay", "list")],
  },
  "package-inventory": {
    effect: "read-only", targets: ANY_ADB,
    purpose: "List installed third-party, AudioFX, network.awai.*, and network.itonami.* packages with APK paths",
    steps: (_p, t) => [
      adbS(t, "shell", "pm", "list", "packages", "-f", "-3"),
      adbS(t, "shell", "pm", "list", "packages", "-f", "audiofx"),
      adbS(t, "shell", "pm", "list", "packages", "-f", "network.awai"),
      adbS(t, "shell", "pm", "list", "packages", "-f", "network.itonami"),
    ],
  },
  "package-details": {
    effect: "read-only", targets: ANY_ADB,
    purpose: "Read dumpsys package details for one allowlisted Awai, Itonami, AudioFX, or DocumentsUI package",
    params: {
      package: {
        re: /^(?:(?:network|app|com|jp|io|ai)\.(?:awai|itonami)\.[a-z0-9._-]+|org\.lineageos\.audiofx|com\.android\.documentsui)$/,
        required: true,
      },
    },
    steps: (p, t) => [adbS(t, "shell", "dumpsys", "package", p.package)],
  },
  "agent-access-lease-overlay": {
    effect: "read-only", targets: ANY_ADB, purpose: "Agent access LeaseOverlayService state (no keys, codes or addresses)",
    steps: (_p, t) => [adbS(t, "shell", "dumpsys", "activity", "service", "network.awai.agentaccess/.LeaseOverlayService")],
  },
  "accessibility-state": {
    effect: "read-only", targets: ANY_ADB, purpose: "Enabled accessibility services and the accessibility master switch (readback for enable-accessibility-service)",
    steps: (_p, t) => [
      adbS(t, "shell", "settings", "get", "secure", "enabled_accessibility_services"),
      adbS(t, "shell", "settings", "get", "secure", "accessibility_enabled"),
      adbS(t, "shell", "dumpsys", "accessibility"),
    ],
  },
  "record-audio-state": {
    effect: "read-only", targets: ANY_ADB, purpose: "RECORD_AUDIO runtime permission and app-op state of network.itonami.app (readback for grant-record-audio)",
    steps: (_p, t) => [
      adbS(t, "shell", "dumpsys", "package", "network.itonami.app"),
      adbS(t, "shell", "cmd", "appops", "get", "network.itonami.app", "RECORD_AUDIO"),
    ],
  },
  "updater-diagnostics": {
    effect: "read-only", targets: ANY_ADB,
    purpose: "Read-only diagnostics of org.lineageos.updater (package state, boot_count, process/exit-info/services, and full-buffer filtered Updater/DirectBoot/update_engine/crash logcat)",
    steps: (_p, t) => [
      adbS(t, "shell", "pm", "path", "org.lineageos.updater"),
      adbS(t, "shell", "settings", "get", "global", "boot_count"),
      adbS(t, "shell", "dumpsys", "activity", "exit-info", "org.lineageos.updater"),
      adbS(t, "shell", "dumpsys", "activity", "processes", "org.lineageos.updater"),
      adbS(t, "shell", "dumpsys", "activity", "services", "org.lineageos.updater"),
      adbS(t, "logcat", "-d", "-s", "AndroidRuntime:E", "AwaiDirectBoot:*", "AwaiBootReport:*", "UpdaterReceiver:*", "UpdatesCheckWorker:*", "WM-DiagnosticsWrkr:*", "WM-WorkerWrapper:*", "WM-SystemJobService:*", "ABUpdateInstaller:*", "UpdaterController:*", "UpdaterService:*", "UpdatesActivity:*", "UpdatesFeed:*", "PcMaintenance:*", "update_engine:*"),
    ],
  },
  "audio-input-state": {
    effect: "read-only", targets: ANY_ADB,
    purpose: "Read-only audio hardware/input device state via audio_flinger and audio_policy (AWAI-4477 microphone presence check)",
    steps: (_p, t) => [
      adbS(t, "shell", "dumpsys", "media.audio_flinger"),
      adbS(t, "shell", "dumpsys", "media.audio_policy"),
    ],
  },
  "nearby-probe-log": {
    effect: "read-only", targets: ANY_ADB, purpose: "The nearby probe's AwaiProbe log lines (logcat dump, not a stream)",
    steps: (_p, t) => [adbS(t, "logcat", "-d", "-s", "AwaiProbe:I")],
  },
  "standard-app-status": {
    effect: "read-only", targets: LOCAL_VM, purpose: "Read installed state of one standard app on a local-vm target: package path, version, launcher activity and foreground activity",
    params: { app: STANDARD_APP_PARAM },
    steps: (p, t) => {
      const pkg = appPackage(p.app);
      return [
        adbS(t, "shell", "pm", "path", pkg),
        adbS(t, "shell", "dumpsys", "package", pkg),
        adbS(t, "shell", "cmd", "package", "resolve-activity", "--brief", "-c", "android.intent.category.LAUNCHER", pkg),
        adbS(t, "shell", "dumpsys", "activity", "activities"),
      ];
    },
  },
  "installer-autorun": {
    effect: "read-only", targets: ["host"], purpose: "One fleet installer autorun script (path, SHA-256, generated header); the PXE Actions serve it",
    params: { unit: { re: RE.id, required: true, allowed: Object.keys(INSTALLER_AUTORUNS) } },
    steps: (p) => [{ cmd: "read-file", args: [INSTALLER_AUTORUNS[p.unit]] }],
  },

  // ------------------------------------------------------------------------------------- Actions (state-changing)
  "store-scheduler-instrumentation": {
    effect: "state-changing", targets: VMS, purpose: "Store scheduler instrumentation on a disposable guest (approval schedules job 3668, revocation removes it)",
    params: { api: { re: /^\d{2}$/, required: true } },
    steps: (p, t) => [{ ...adbS(t, "shell", "am", "instrument", "-w", "-e", "disposable", "true", "-e", "api", p.api, "network.awai.tests/.StoreSchedulerInstrumentation"), timeoutMs: 600_000, expect: instrumentOk }],
  },
  "store-install-permission": {
    effect: "state-changing", targets: ANY_ADB, purpose: "Allow REQUEST_INSTALL_PACKAGES for network.awai.store (runbook §7 step 1)",
    steps: (_p, t) => [adbS(t, "shell", "appops", "set", "network.awai.store", "REQUEST_INSTALL_PACKAGES", "allow")],
  },
  "grant-agent-access-overlay": {
    effect: "state-changing", targets: ANY_ADB, purpose: "Allow SYSTEM_ALERT_WINDOW app-op for network.awai.agentaccess and verify readback (AWAI-4477 / AWAI-4581 Layer B stop bar)",
    steps: (_p, t) => [
      { ...adbS(t, "shell", "pm", "path", "network.awai.agentaccess"), expect: /^package:\/(?:system\/)?system_ext\/priv-app\/AwaiAgentAccess\//m },
      adbS(t, "shell", "cmd", "appops", "set", "network.awai.agentaccess", "SYSTEM_ALERT_WINDOW", "allow"),
      { ...adbS(t, "shell", "cmd", "appops", "get", "network.awai.agentaccess", "SYSTEM_ALERT_WINDOW"), expect: /\ballow\b/i },
    ],
  },
  "migrate-home-role": {
    effect: "state-changing", targets: ANY_ADB, purpose: "Migrate android.app.role.HOME to network.awai.home on upgraded devices while keeping com.android.launcher3 installed as fallback (AWAI-4581)",
    steps: (_p, t) => [
      { ...adbS(t, "shell", "pm", "path", "network.awai.home"), expect: /^package:\S+/m },
      adbS(t, "shell", "cmd", "role", "add-role-holder", "--user", "0", "android.app.role.HOME", "network.awai.home"),
      { ...adbS(t, "shell", "cmd", "role", "get-role-holders", "--user", "0", "android.app.role.HOME"), expect: /\bnetwork\.awai\.home\b/ },
    ],
  },
  "enable-accessibility-service": {
    effect: "state-changing", targets: ANY_ADB, purpose: "Enable exactly this accessibility service (AWAI-4477: network.itonami.app/.ScreenNavigationService on the 7735HS)",
    params: { service: { re: /^[a-z0-9.]+\/[A-Za-z0-9_.$]+$/, required: true, allowed: ["network.itonami.app/.ScreenNavigationService"] } },
    steps: (p, t) => [
      adbS(t, "shell", "settings", "put", "secure", "enabled_accessibility_services", p.service),
      adbS(t, "shell", "settings", "put", "secure", "accessibility_enabled", "1"),
    ],
  },
  "grant-record-audio": {
    effect: "state-changing", targets: ANY_ADB, purpose: "Grant RECORD_AUDIO to network.itonami.app and set its RECORD_AUDIO app-op to allow (AWAI-4477 real-microphone acceptance)",
    steps: (_p, t) => [
      adbS(t, "shell", "pm", "grant", "network.itonami.app", "android.permission.RECORD_AUDIO"),
      adbS(t, "shell", "cmd", "appops", "set", "network.itonami.app", "RECORD_AUDIO", "allow"),
    ],
  },
  "device-ontology-sdk-fetch": {
    effect: "state-changing", targets: ["host"], purpose: "Fetch the pinned Kotoba DeviceAppClient and WrongType sources into .agent-output/sdk and check the client's SHA-256",
    steps: () => DEVICE_ONTOLOGY_SDK.files.flatMap((f) => [
      { cmd: "curl", args: ["-fsS", "--proto", "=https", "--create-dirs", `${DEVICE_ONTOLOGY_SDK.base}/${f.from}`, "-o", f.to], timeoutMs: 120_000 },
      ...("sha256" in f ? [{ cmd: "sha256-check", args: [f.to, f.sha256] }] : []),
    ]),
  },
  "device-ontology-probe-build": {
    effect: "state-changing", targets: ["host"], purpose: "Build the Home and Yotei fixture probe APKs into .agent-output/ontology-probe", scripts: [SCRIPTS.ontologyProbeBuild],
    steps: () => [{ cmd: "python3", args: ["-I", SCRIPTS.ontologyProbeBuild], timeoutMs: 1_800_000 }],
  },
  "device-ontology-probe-run": {
    effect: "state-changing", targets: ["emulator"], purpose: "Isolated AVD host entry test: networks off, Home probe ABSENT, Yotei fixture, probe FOUND",
    steps: (_p, t) => [
      adbS(t, "shell", "svc", "wifi", "disable"),
      adbS(t, "shell", "svc", "data", "disable"),
      adbS(t, "install", "--no-incremental", ".agent-output/ontology-probe/home.apk"),
      { ...adbS(t, "shell", "am", "instrument", "-w", "-e", "expectedPackageResult", "ABSENT", "network.awai.home/network.awai.platform.AndroidReadProbe"), expect: instrumentOk },
      adbS(t, "install", "--no-incremental", ".agent-output/ontology-probe/yotei-fixture.apk"),
      { ...adbS(t, "shell", "am", "instrument", "-w", "-e", "expectedPackageResult", "FOUND", "network.awai.home/network.awai.platform.AndroidReadProbe"), expect: instrumentOk },
    ],
  },
  "nearby-probe-install": {
    effect: "state-changing", targets: ANY_ADB, purpose: "Install the nearby probe APK (test-only package)",
    steps: (_p, t) => [adbS(t, "install", "-t", "-r", "--no-incremental", ".agent-output/nearby-probe/nearby-probe.apk")],
  },
  "nearby-probe-op": {
    effect: "state-changing", targets: ANY_ADB, purpose: "Start one nearby probe operation",
    params: { op: { re: /^[a-z0-9-]{1,20}$/, required: true, allowed: NEARBY_PROBE_OPS } },
    steps: (p, t) => [adbS(t, "shell", "am", "start", "-n", `${NEARBY_PACKAGE}/.ProbeActivity`, "--es", "op", p.op)],
  },
  "nearby-probe-uninstall": {
    effect: "state-changing", targets: ANY_ADB, purpose: "Remove the nearby probe package",
    steps: (_p, t) => [adbS(t, "uninstall", NEARBY_PACKAGE)],
  },
  "standard-app-install": {
    effect: "state-changing", targets: LOCAL_VM,
    purpose: "Install one standard app APK under .agent-output after the allowlisted app name and declared SHA-256 match the bytes on disk",
    params: { app: STANDARD_APP_PARAM, apk: apkParam, sha256: { re: RE.sha256, required: true } },
    artifacts: (p) => [{ path: p.apk, sha256: p.sha256, package: appPackage(p.app) }],
    steps: (p, t) => [
      adbS(t, "install", "-r", p.apk),
      { ...adbS(t, "shell", "pm", "path", appPackage(p.app)), expect: new RegExp(`^package:\\S*${appPackage(p.app).replace(/\./g, "\\.")}`, "m") },
    ],
  },
  "standard-app-launch": {
    effect: "state-changing", targets: LOCAL_VM, purpose: "Launch one installed standard app on a local-vm target using its package's launcher activity",
    params: { app: STANDARD_APP_PARAM },
    steps: (p, t) => [
      { ...adbS(t, "shell", "pm", "path", appPackage(p.app)), expect: /^package:\S+/m },
      adbS(t, "shell", "monkey", "-p", appPackage(p.app), "-c", "android.intent.category.LAUNCHER", "1"),
    ],
  },
  "standard-app-screenshot": {
    effect: "state-changing", targets: LOCAL_VM, purpose: "Capture the local-vm screen to .agent-output/<file>.png with screencap -p and record its SHA-256",
    params: { app: STANDARD_APP_PARAM, file: captureParam("png") },
    steps: (p, t) => [
      { ...adbS(t, "shell", "dumpsys", "activity", "activities"), expect: new RegExp(`(?:topResumedActivity|mResumedActivity)[^\\n]*${appPackage(p.app).replace(/\./g, "\\.")}`) },
      { cmd: "mkdir", args: [path.posix.dirname(capturePath(p.file))] },
      { cmd: "adb", args: ["-s", String(t.serial), "exec-out", "screencap", "-p"], timeoutMs: 60_000, stdoutTo: capturePath(p.file) },
      { cmd: "sha256-file", args: [capturePath(p.file)] },
    ],
  },
  "standard-app-screen-record": {
    effect: "state-changing", targets: LOCAL_VM, purpose: "Record the local-vm screen for 1-30 seconds with screenrecord, pull it to .agent-output/<file>.mp4, remove the device copy and record its SHA-256",
    params: { app: STANDARD_APP_PARAM, file: captureParam("mp4"), seconds: { re: /^\d{1,2}$/, required: true } },
    check: (p) => {
      const seconds = Number(p.seconds);
      return seconds >= 1 && seconds <= 30 ? [] : ["seconds-1-to-30"];
    },
    steps: (p, t) => [
      { ...adbS(t, "shell", "dumpsys", "activity", "activities"), expect: new RegExp(`(?:topResumedActivity|mResumedActivity)[^\\n]*${appPackage(p.app).replace(/\./g, "\\.")}`) },
      { cmd: "mkdir", args: [path.posix.dirname(capturePath(p.file))] },
      { cmd: "adb", args: ["-s", String(t.serial), "shell", "screenrecord", "--time-limit", p.seconds, "/sdcard/awai-capture.mp4"], timeoutMs: 120_000 },
      { cmd: "adb", args: ["-s", String(t.serial), "pull", "/sdcard/awai-capture.mp4", capturePath(p.file)], timeoutMs: 120_000 },
      { cmd: "adb", args: ["-s", String(t.serial), "shell", "rm", "-f", "/sdcard/awai-capture.mp4"] },
      { cmd: "sha256-file", args: [capturePath(p.file)] },
    ],
  },
  "qa-device-run": {
    effect: "state-changing", targets: ["emulator", "device"], purpose: "Isolated QA run (run-qa-device.mjs) on a new owned emulator or the handed-off physical 6600H", scripts: [SCRIPTS.qaDevice],
    params: {
      mode: { re: /^[a-z0-9-]{1,40}$/, required: true, allowed: ["owned-emulator", "physical-6600h"] },
      manifest: pathParam(), model: pathParam(), "boot-route": pathParam(false), "boot-manifest": pathParam(false),
    },
    check: (p, t) => {
      const out: string[] = [];
      if (p.mode === "owned-emulator" && t.class !== "emulator") out.push("mode-target-mismatch:owned-emulator");
      if (p.mode === "physical-6600h" && (t.class !== "device" || !p["boot-route"] || !p["boot-manifest"])) out.push("physical-6600h-needs-device-boot-route-and-manifest");
      return out;
    },
    steps: (p, t) => [{
      cmd: "node", timeoutMs: 3_600_000,
      args: [SCRIPTS.qaDevice, `--serial=${t.serial}`, `--mode=${p.mode}`, `--manifest=${p.manifest}`, `--model=${p.model}`,
        ...(p["boot-route"] ? [`--boot-route=${p["boot-route"]}`] : []), ...(p["boot-manifest"] ? [`--boot-manifest=${p["boot-manifest"]}`] : [])],
    }],
  },
  // It installs nothing: one folder of the shell, which it takes away again, in less than 30 minutes (AWAI-4962). The plan names
  // every file by its SHA-256, and the script refuses to start for a run that is not the one executing here.
  "measure-model": {
    effect: "state-changing", targets: ["local-vm", "device"], purpose: "Measure how fast one AI model runs on the machine with one to three programs (measure-model.mts); leaves nothing on it", scripts: [SCRIPTS.measureModel],
    params: {
      plan: { re: /^(?!.*(^|\/)\.\.(\/|$))\.agent-output\/[A-Za-z0-9][A-Za-z0-9._/-]{0,180}\.json$/, required: true }, "plan-sha256": { re: RE.sha256, required: true },
      out: { re: /^(?!.*(^|\/)\.\.(\/|$))\.agent-output\/[A-Za-z0-9][A-Za-z0-9._/-]{0,180}\.json$/, required: true },
    },
    check: (p) => (p.plan === p.out ? ["out-would-replace-the-plan"] : []),
    artifacts: (p) => [{ path: p.plan, sha256: p["plan-sha256"] }],
    steps: (p, t, run) => [{ cmd: "node", timeoutMs: 40 * 60_000, args: [SCRIPTS.measureModel, "run", "--plan", p.plan, "--out", p.out, "--serial", String(t.serial), "--run", run?.runId ?? "", "--history", run?.history ?? ""] }],
  },
  "installer-diagnostics-verify": {
    effect: "read-only", targets: ["host"], purpose: "Check an exported installer diagnostics.json (support volume mounted on this host) with agent.py's own event filter",
    scripts: [SCRIPTS.installerAgent, SCRIPTS.installerCore, SCRIPTS.installerDiagnostics],
    params: { file: { re: RE.absPath, required: true } },
    steps: (p) => [{ cmd: "python3", args: ["-I", "-c", INSTALLER_DIAGNOSTICS_CHECK_PY, p.file, "android/desktop/pc-ab-device/installer"], timeoutMs: 60_000 }],
  },
  "fleet-server-status": {
    effect: "read-only", targets: ["host"], purpose: "Every fleet unit with its last step, from the fleet server's /status (read only)",
    params: { listen: { re: RE.hostPort, required: true } },
    steps: (p) => [{ cmd: "curl", args: ["-fsS", "--max-time", "10", `http://${p.listen}/status`], timeoutMs: 20_000 }],
  },
  "unit-device-json": {
    effect: "read-only", targets: ["host"], purpose: "Render a new unit's device file from its probe (gen-device-json.py, printed for review; writes nothing)", scripts: [SCRIPTS.deviceJson],
    params: { probe: pathParam(), id: { re: RE.id, required: true }, reference: { re: RE.deviceFile, required: true }, "installer-from": { re: /^android\/desktop\/pc-ab-device\/devices\/[a-z0-9-]{1,63}\.json:[a-z0-9-]{1,63}$/ }, lan: { re: /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/ } },
    check: (p) => (!!p["installer-from"] !== !!p.lan ? ["installer-from-and-lan-go-together"] : []),
    steps: (p) => [{ cmd: "python3", args: ["-I", SCRIPTS.deviceJson, p.probe, "--id", p.id, "--reference", p.reference, ...(p["installer-from"] ? ["--installer-from", p["installer-from"], "--lan", p.lan] : [])], timeoutMs: 60_000 }],
  },
  "probe-unit-tree": {
    effect: "read-only", targets: ["host"], purpose: "probe-unit.sh against a captured sysfs/proc tree (PROBE_ROOT); on a unit it runs from the installer autorun", scripts: [SCRIPTS.probeUnit],
    params: { "probe-root": { re: RE.absPath, required: true }, disk: { re: /^(nvme\d+n\d+|sd[a-z])$/ } },
    steps: (p) => [{ cmd: "sh", args: [SCRIPTS.probeUnit], env: { PROBE_ROOT: p["probe-root"], ...(p.disk ? { PROBE_DISK: p.disk } : {}) }, timeoutMs: 60_000 }],
  },
  "installer-console-diagnostics": {
    effect: "state-changing", targets: ["host"],
    purpose: "Installer targets, review and diagnostics export on the unit's live USB installer console (HumanStep), then the exported file checked on this host",
    scripts: [SCRIPTS.installerAgent, SCRIPTS.installerCore, SCRIPTS.installerDiagnostics],
    params: {
      "target-disk": { re: /^nvme\d+n\d+$/, required: true },
      "support-mount": { re: RE.absPath, required: true },
      "wait-minutes": { re: /^\d{1,3}$/ },
    },
    check: (p) => (p["wait-minutes"] && (Number(p["wait-minutes"]) < 1 || Number(p["wait-minutes"]) > 240) ? ["wait-minutes-1-to-240"] : []),
    steps: (p) => {
      const file = `${p["support-mount"].replace(/\/$/, "")}/diagnostics.json`;
      const human: HumanStep = {
        stepId: "installer-console-diagnostics",
        instruction: `At the unit's live USB installer maintenance console, run these commands exactly, then unmount the support volume and mount it on this host at ${p["support-mount"]}.`,
        commands: [...INSTALLER_CONSOLE.commands(p["target-disk"])],
        precondition: `The unit is booted from the Awai USB installer, the approved empty support volume is mounted at ${INSTALLER_CONSOLE.supportDir}, and nothing is confirmed on the installer.`,
        doNotUntilSignal: "Do not confirm the install on the installer until this run has checked the exported diagnostics.",
        completionSignal: { kind: "file-appears", match: file },
      };
      return [
        { cmd: "human-step", args: [JSON.stringify(human)] },
        { cmd: "await-file", args: [file, String(Number(p["wait-minutes"] ?? "120") * 60_000)] },
        { cmd: "python3", args: ["-I", "-c", INSTALLER_DIAGNOSTICS_CHECK_PY, file, "android/desktop/pc-ab-device/installer"], timeoutMs: 60_000 },
      ];
    },
  },
  "fleet-server-start": {
    effect: "state-changing", targets: ["host"], purpose: "Start the factory LAN fleet server (lab/fleet-server.py) detached on this host; it writes only its --state directory",
    scripts: [SCRIPTS.fleetServer, SCRIPTS.deviceJson],
    params: {
      fleet: { re: RE.fleetFile, required: true }, state: { re: RE.absPath, required: true }, images: { re: RE.absPath, required: true },
      listen: { re: RE.hostPort, required: true }, "pxe-hosts": { re: RE.absPath }, "pxe-pid": { re: RE.absPath }, log: { re: RE.absPath, required: true },
    },
    check: (p) => (p["pxe-pid"] && !p["pxe-hosts"] ? ["pxe-pid-needs-pxe-hosts"] : []),
    steps: (p) => [{
      cmd: "python3", detachedLog: p.log,
      args: ["-I", SCRIPTS.fleetServer, p.fleet, "--state", p.state, "--images", p.images, "--listen", p.listen,
        ...(p["pxe-hosts"] ? ["--pxe-hosts", p["pxe-hosts"]] : []), ...(p["pxe-pid"] ? ["--pxe-pid", p["pxe-pid"]] : [])],
    }],
  },
};
export const DEVICE_PROCEDURE_NAMES = Object.keys(PROCEDURES);
export const procedureActionName = (name: string) => `procedure:${name}`;

// ------------------------------------------------------------------------------------------------------ port

export type StepResult = { ok: boolean; status: number; stdout: string; stderr: string };
/** The only way a procedure reaches a process or a file. Tests pass a fake. */
export type ProcedurePort = {
  run(step: Step): StepResult;
  /** Creates a repository-relative output directory for a capture step. */
  mkdir?(repoPath: string): { ok: boolean; detail: string };
  /** The Android package declared by an APK manifest, read without installing or running it. */
  apkPackage?(repoPath: string): string | undefined;
  /** SHA-256 of a repository file, or undefined when it is missing. */
  sha256File(repoPath: string): string | undefined;
  readFile(repoPath: string): string | undefined;
  /** Starts a detached process (a server) with its output in a new log file; returns its pid. */
  spawnDetached(step: Step): { ok: boolean; pid?: number; detail: string };
  /** Shows a HumanStep to the operator (stderr). */
  announce?(human: HumanStep): void;
  /** Waits until a regular file exists at an absolute path; false on timeout. */
  waitForFile?(file: string, timeoutMs: number): boolean;
};

const sleepMs = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const defaultWaitForFile = (file: string, timeoutMs: number) => {
  for (const end = Date.now() + timeoutMs; Date.now() <= end; sleepMs(5_000)) {
    try { if (statSync(file).isFile()) return true; } catch { /* not yet */ }
  }
  return false;
};

export const realPort = (root = REPO_ROOT): ProcedurePort => ({
  run(step) {
    const cmd = step.cmd === "adb" && process.env.AWAI_ADB ? process.env.AWAI_ADB : step.cmd;
    try {
      if (step.stdoutTo) {
        mkdirSync(path.dirname(path.resolve(root, step.stdoutTo)), { recursive: true });
        const bytes = execFileSync(cmd, step.args, {
          cwd: root, timeout: step.timeoutMs ?? 120_000, maxBuffer: 512 * 1024 * 1024,
          env: { ...process.env, ...(step.env ?? {}) }, stdio: ["ignore", "pipe", "pipe"],
        });
        writeFileSync(path.resolve(root, step.stdoutTo), bytes);
        return { ok: true, status: 0, stdout: JSON.stringify({ path: step.stdoutTo, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length }), stderr: "" };
      }
      const stdout = execFileSync(cmd, step.args, {
        cwd: root, encoding: "utf8", timeout: step.timeoutMs ?? 120_000, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, ...(step.env ?? {}) }, stdio: ["ignore", "pipe", "pipe"],
      });
      return { ok: true, status: 0, stdout, stderr: "" };
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string; message: string };
      return { ok: false, status: err.status ?? -1, stdout: String(err.stdout ?? ""), stderr: String(err.stderr ?? err.message).slice(0, 4000) };
    }
  },
  mkdir(p) { try { mkdirSync(path.resolve(root, p), { recursive: true }); return { ok: true, detail: p }; } catch (e) { return { ok: false, detail: (e as Error).message }; } },
  apkPackage(p) {
    try {
      const out = execFileSync(aapt2Binary(), ["dump", "badging", path.resolve(root, p)], {
        encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
      });
      return /^package: name='([^']+)'/m.exec(out)?.[1];
    } catch { return undefined; }
  },
  sha256File(p) { try { return createHash("sha256").update(readFileSync(path.join(root, p))).digest("hex"); } catch { return undefined; } },
  readFile(p) { try { return readFileSync(path.join(root, p), "utf8"); } catch { return undefined; } },
  spawnDetached(step) {
    let fd: number;
    try { fd = openSync(String(step.detachedLog), "wx", 0o600); } catch (e) { return { ok: false, detail: `log: ${(e as Error).message}` }; }
    try {
      const child = spawn(step.cmd, step.args, { cwd: root, detached: true, stdio: ["ignore", fd, fd], env: { ...process.env, ...(step.env ?? {}) } });
      child.unref();
      return child.pid ? { ok: true, pid: child.pid, detail: `started pid ${child.pid}, log ${step.detachedLog}` } : { ok: false, detail: "no pid" };
    } finally { closeSync(fd); }
  },
});

/** aapt2 from AWAI_AAPT2, ANDROID_HOME / ANDROID_SDK_ROOT, or the host Android SDK; fixed argv only. */
function aapt2Binary(): string {
  if (process.env.AWAI_AAPT2) return process.env.AWAI_AAPT2;
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(homedir(), "Library/Android/sdk"), "/opt/android-sdk"].filter(Boolean) as string[];
  for (const root of roots) {
    const buildTools = path.join(root, "build-tools");
    try {
      for (const version of readdirSync(buildTools).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
        const candidate = path.join(buildTools, version, "aapt2");
        if (existsSync(candidate)) return candidate;
      }
    } catch { /* try the next SDK root */ }
  }
  return "aapt2";
}

/** In-process steps: file reads and hash checks need no process. */
function runStep(port: ProcedurePort, step: Step): StepResult {
  if (step.cmd === "read-file") {
    const text = port.readFile(step.args[0]);
    if (text === undefined) return { ok: false, status: 1, stdout: "", stderr: `missing ${step.args[0]}` };
    return { ok: true, status: 0, stdout: JSON.stringify({ path: step.args[0], sha256: sha256(text), bytes: Buffer.byteLength(text), generated: /Do not edit; change the (fleet|device) file and regenerate/.test(text) }), stderr: "" };
  }
  if (step.cmd === "mkdir") {
    if (!port.mkdir) return { ok: false, status: 1, stdout: "", stderr: "procedure port has no mkdir" };
    const r = port.mkdir(step.args[0]);
    return { ok: r.ok, status: r.ok ? 0 : 1, stdout: r.ok ? step.args[0] : "", stderr: r.ok ? "" : r.detail };
  }
  if (step.cmd === "sha256-file") {
    const digest = port.sha256File(step.args[0]);
    return digest ? { ok: true, status: 0, stdout: `${digest}  ${step.args[0]}`, stderr: "" } : { ok: false, status: 1, stdout: "", stderr: `missing ${step.args[0]}` };
  }
  if (step.cmd === "human-step") {
    const human = JSON.parse(step.args[0]) as HumanStep;
    (port.announce ?? ((h: HumanStep) => console.error(`HumanStep ${h.stepId}: ${h.instruction}\n  precondition: ${h.precondition}\n  ${h.commands.join("\n  ")}\n  ${h.doNotUntilSignal}\n  signal: ${h.completionSignal.kind} ${h.completionSignal.match}`)))(human);
    return { ok: true, status: 0, stdout: step.args[0], stderr: "" };
  }
  if (step.cmd === "await-file") {
    const ok = (port.waitForFile ?? defaultWaitForFile)(step.args[0], Number(step.args[1]));
    return ok ? { ok: true, status: 0, stdout: `signal: ${step.args[0]}`, stderr: "" } : { ok: false, status: 1, stdout: "", stderr: `no ${step.args[0]} within ${Math.round(Number(step.args[1]) / 60_000)} minutes` };
  }
  if (step.cmd === "sha256-check") {
    const got = port.sha256File(step.args[0]);
    return got === step.args[1] ? { ok: true, status: 0, stdout: `${got}  ${step.args[0]}`, stderr: "" } : { ok: false, status: 1, stdout: "", stderr: `sha256 mismatch ${step.args[0]}: ${got ?? "missing"}` };
  }
  if (step.detachedLog) {
    const d = port.spawnDetached(step);
    return { ok: d.ok, status: d.ok ? 0 : 1, stdout: d.ok ? JSON.stringify({ pid: d.pid, log: step.detachedLog }) : "", stderr: d.ok ? "" : d.detail };
  }
  const r = port.run(step);
  if (r.ok && step.expect && !step.expect.test(r.stdout)) return { ...r, ok: false, stderr: `expected ${step.expect} in the output` };
  return r;
}

// ------------------------------------------------------------------------------------------------ validation

export type ProcedureValidation = {
  decision: "allow-validate-only" | "allow-execute" | "fail-closed-block";
  reasons: string[]; receipt: string; steps: Array<{ cmd: string; args: string[] }>; scripts: Record<string, string>;
  artifacts: Record<string, string>;
  requiresOwner: false; policyVersion: string;
};

const fresh = (at: string, now: string) => {
  const a = Date.parse(at), n = Date.parse(now);
  return Number.isFinite(a) && Number.isFinite(n) && a <= n && n - a <= MAX_FACT_AGE_MS;
};

/** Target checks: the class is allowed, and a Device target is reachable at exactly the given serial. */
export function targetProblems(proc: Procedure, t: Target, writer: Writer | undefined, now: string): string[] {
  const out: string[] = [];
  if (!proc.targets.includes(t.class)) out.push(`target-class-not-allowed:${t.class}`);
  if (t.class === "host") { if (t.serial || t.deviceId) out.push("host-procedure-takes-no-target"); return out; }
  if (!t.serial || !RE.serial.test(t.serial)) { out.push("serial"); return out; }
  if (t.class !== "device") { if (t.deviceId) out.push("device-id-on-vm-target"); return out; }
  if (!t.deviceId || !RE.id.test(t.deviceId)) { out.push("device-target-needs-registered-device"); return out; }
  if (!writer) { out.push("device-target-needs-history"); return out; }
  let f;
  try { f = factsOf(writer, t.deviceId); } catch { out.push(`unknown-device:${t.deviceId}`); return out; }
  const paths = controlPathsAvailable(f.controlPaths, now);
  const match = f.controlPaths.find((p) => (p.kind === "wifi-adb" || p.kind === "wired-adb") && p.endpoint === t.serial && paths.available.includes(p.kind));
  if (!match) out.push(`no-confirmed-adb-path-at:${t.serial}`);
  if (proc.effect === "state-changing") {
    if (!fresh(f.readbackAt, now)) out.push("stale-or-missing-readback");
    if (f.updateEngineStatus !== "UPDATE_STATUS_IDLE") out.push(`update-engine-not-idle:${f.updateEngineStatus}`);
  }
  return out;
}

export function paramProblems(proc: Procedure, p: Record<string, string>, t: Target): string[] {
  const out: string[] = [];
  const spec = proc.params ?? {};
  for (const k of Object.keys(p)) if (!spec[k]) out.push(`unknown-param:${k}`);
  for (const [k, s] of Object.entries(spec)) {
    const v = p[k];
    if (v === undefined) { if (s.required) out.push(`missing-param:${k}`); continue; }
    if (!s.re.test(v)) out.push(`param:${k}`);
    else if (s.allowed && !s.allowed.includes(v)) out.push(`param-not-allowed:${k}=${v}`);
  }
  if (!out.length && proc.check) out.push(...proc.check(p, t));
  return out;
}

/** The facts of a Device target that the receipt binds (so a changed readback needs a new VALIDATE_ONLY run). */
function boundFacts(t: Target, writer: Writer | undefined) {
  if (t.class !== "device" || !writer || !t.deviceId) return undefined;
  try { const f = factsOf(writer, t.deviceId); return { readbackAt: f.readbackAt, updateEngineStatus: f.updateEngineStatus, controlPaths: f.controlPaths }; } catch { return undefined; }
}

export function validateProcedure(
  name: string, runId: string, t: Target, params: Record<string, string>, port: ProcedurePort, writer: Writer | undefined, now: string,
  mode: "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE", receipt?: string,
): ProcedureValidation {
  const base = { requiresOwner: false as const, policyVersion: DEVICE_OPS_POLICY.version };
  const proc = PROCEDURES[name];
  if (!proc) return { ...base, decision: "fail-closed-block", reasons: [`unknown-procedure:${name}`], receipt: "", steps: [], scripts: {}, artifacts: {} };
  const reasons: string[] = [];
  if (!RE.id.test(runId)) reasons.push("run-id");
  if (proc.effect !== "state-changing") reasons.push("read-only-procedure-is-a-function");
  reasons.push(...targetProblems(proc, t, writer, now), ...paramProblems(proc, params, t));
  const scripts: Record<string, string> = {};
  for (const s of proc.scripts ?? []) {
    const h = port.sha256File(s);
    if (!h) reasons.push(`missing-script:${s}`); else scripts[s] = h;
  }
  const artifacts: Record<string, string> = {};
  for (const a of reasons.length ? [] : proc.artifacts?.(params) ?? []) {
    const h = port.sha256File(a.path);
    if (!h) reasons.push(`missing-artifact:${a.path}`);
    else {
      artifacts[a.path] = h;
      if (h !== a.sha256) reasons.push(`artifact-sha256-mismatch:${a.path}`);
      else if (a.package) {
        const declared = port.apkPackage?.(a.path);
        if (!declared) reasons.push(`apk-package-unreadable:${a.path}`);
        else if (declared !== a.package) reasons.push(`apk-package-mismatch:${a.path}:${declared}`);
      }
    }
  }
  const steps = reasons.length ? [] : proc.steps(params, t).map((s) => ({ cmd: s.cmd, args: s.args }));
  const digest = sha256({ policy: DEVICE_OPS_POLICY, procedure: name, runId, target: t, params, steps, scripts, artifacts, facts: boundFacts(t, writer) });
  if (mode === "VALIDATE_AND_EXECUTE" && receipt !== digest) reasons.push("validate-receipt-missing-or-stale");
  const decision = reasons.length ? "fail-closed-block" : mode === "VALIDATE_ONLY" ? "allow-validate-only" : "allow-execute";
  return { ...base, decision, reasons, receipt: digest, steps, scripts, artifacts };
}

// ------------------------------------------------------------------------------------------ Function, Actions

export type ProcedureContext = { writer?: Writer; port: ProcedurePort; history?: string; now?: () => string };
const nowOf = (ctx: ProcedureContext) => (ctx.now ?? (() => new Date().toISOString()))();
const targetOf = (serial?: string, deviceId?: string): Target => (serial ? { class: classOf(serial), serial, deviceId } : { class: "host", deviceId });
const trim = (r: StepResult) => ({ ok: r.ok, status: r.status, stdout: r.stdout.slice(0, 20_000), stderr: r.stderr.slice(0, 2000) });

/** Function NAME: a read-only procedure, run directly after the same target and parameter checks. Nothing is journaled. */
export function runFunction(ctx: ProcedureContext, name: string, serial: string | undefined, deviceId: string | undefined, params: Record<string, string>) {
  const proc = PROCEDURES[name];
  if (!proc) throw new FleetError("UNKNOWN_FUNCTION", name);
  if (proc.effect !== "read-only") throw new FleetError("NOT_A_FUNCTION", `${name} changes state: validate, then execute`);
  const t = targetOf(serial, deviceId);
  const problems = [...targetProblems(proc, t, ctx.writer, nowOf(ctx)), ...paramProblems(proc, params, t)];
  for (const s of proc.scripts ?? []) if (!ctx.port.sha256File(s)) problems.push(`missing-script:${s}`);
  if (problems.length) throw new FleetError("FUNCTION_REFUSED", problems.join(", "));
  const results = [];
  for (const step of proc.steps(params, t)) {
    const r = runStep(ctx.port, step);
    results.push({ cmd: step.cmd, args: step.args, ...trim(r) });
    if (!r.ok) break;
  }
  return { function: name, target: t, ok: results.every((r) => r.ok), results };
}

const needWriter = (ctx: ProcedureContext): Writer => {
  if (!ctx.writer) throw new FleetError("INVALID_ARGUMENT", "--history or AWAI_FLEET_HISTORY (absolute path)");
  return ctx.writer;
};

/** VALIDATE_ONLY: records a DeviceActionRun (validated or refused) and returns its receipt. */
export async function validate(ctx: ProcedureContext, name: string, serial: string | undefined, deviceId: string | undefined, params: Record<string, string>, opts: { runId?: string; issueKey?: string } = {}) {
  const writer = needWriter(ctx);
  const now = nowOf(ctx);
  const runId = opts.runId ?? `${name}.${now.replace(/[^0-9]/g, "").slice(0, 14)}${Math.floor(Math.random() * 1e6).toString().padStart(6, "0")}`;
  const t = targetOf(serial, deviceId);
  const v = validateProcedure(name, runId, t, params, ctx.port, writer, now, "VALIDATE_ONLY");
  await act(writer, "record-device-action-run", {
    runId, deviceId: t.deviceId ?? (t.serial ? `${t.class}:${t.serial}` : "host"), actionName: procedureActionName(name), mode: "VALIDATE_ONLY",
    decision: v.decision, reasons: JSON.stringify(v.reasons), validateReceiptDigest: v.receipt, remainingControlPaths: "[]",
    parametersJson: JSON.stringify({ target: t, params }), state: v.decision === "fail-closed-block" ? "refused" : "validated",
    policyVersion: v.policyVersion, issueKey: opts.issueKey, requiresOwner: false, at: now, updatedAt: now,
  });
  return { runId, ...v };
}

/** VALIDATE_AND_EXECUTE: re-validates with the receipt, runs the steps in order (stops at the first failure), completes the run. */
export async function execute(ctx: ProcedureContext, runId: string, receipt: string, approvalRef: string) {
  const writer = needWriter(ctx);
  const now = nowOf(ctx);
  const run = writer.journal.objects().get("DeviceActionRun")?.get(runId);
  if (!run || !String(run.actionName ?? "").startsWith("procedure:")) throw new FleetError("NOT_FOUND", `procedure run ${runId}`);
  if (run.state !== "validated" || run.mode !== "VALIDATE_ONLY") throw new FleetError("NOT_VALIDATED", `${runId} is ${run.state}`);
  if (!RE.sha256.test(receipt)) throw new FleetError("INVALID_ARGUMENT", "--receipt");
  if (!RE.text.test(approvalRef)) throw new FleetError("INVALID_ARGUMENT", "--approval");
  const name = String(run.actionName).slice("procedure:".length);
  const { target, params } = JSON.parse(String(run.parametersJson)) as { target: Target; params: Record<string, string> };
  const v = validateProcedure(name, runId, target, params, ctx.port, writer, now, "VALIDATE_AND_EXECUTE", receipt);
  const complete = (fields: Record<string, unknown>) => act(writer, "complete-device-action-run", { runId, updatedAt: nowOf(ctx), ...fields });
  if (v.decision !== "allow-execute") {
    await complete({ mode: "VALIDATE_AND_EXECUTE", decision: v.decision, reasons: JSON.stringify(v.reasons), state: "refused" });
    throw new FleetError("DEVICE_ACTION_REFUSED", v.reasons.join(", "));
  }
  await complete({ mode: "VALIDATE_AND_EXECUTE", decision: "allow-execute", state: "executing" });
  const results = [];
  for (const step of PROCEDURES[name].steps(params, target, { runId, receipt, history: ctx.history ?? "" })) {
    const r = runStep(ctx.port, step);
    results.push({ cmd: step.cmd, args: step.args, ...trim(r) });
    if (!r.ok) break;
  }
  const ok = results.length > 0 && results.every((r) => r.ok);
  const last = results[results.length - 1];
  const summary = `${name}: ${results.filter((r) => r.ok).length}/${results.length} steps ok${ok ? "" : `; failed ${last?.cmd} ${last?.args.slice(0, 4).join(" ")}: ${last?.stderr.slice(0, 200)}`} (approval ${approvalRef})`;
  await complete({ state: ok ? "done" : "failed", resultSummary: summary.slice(0, 1000), evidenceSha256: sha256(results) });
  return { runId, state: ok ? "done" : "failed", summary, results };
}


// ------------------------------------------------------------------------------------------------------- CLI

const CONTROL_FLAGS = new Set(["procedure", "serial", "device", "issue", "run", "receipt", "approval", "history"]);

export async function cli(argv: string[], deps: Partial<ProcedureContext> = {}) {
  const [command, ...rest] = argv;
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i += 1) rest[i].startsWith("--") ? (flags[rest[i].slice(2)] = rest[++i] ?? "") : positional.push(rest[i]);
  const history = flags.history ?? process.env.AWAI_FLEET_HISTORY ?? deps.history;
  const writer = deps.writer ?? (history && /^\/.+/.test(history) ? { journal: new Journal(history), mirror: osdkMirror } : undefined);
  const ctx: ProcedureContext = { writer, port: deps.port ?? realPort(), history, now: deps.now };
  const params = Object.fromEntries(Object.entries(flags).filter(([k]) => !CONTROL_FLAGS.has(k)));
  switch (command) {
    case "list":
      return Object.entries(PROCEDURES).map(([name, p]) => ({ name, kind: p.effect === "read-only" ? "function" : "action", targets: p.targets, purpose: p.purpose, params: Object.keys(p.params ?? {}), scripts: p.scripts ?? [] }));
    case "function": return runFunction(ctx, String(positional[0] ?? ""), flags.serial, flags.device, params);
    case "validate": return validate(ctx, String(flags.procedure ?? ""), flags.serial, flags.device, params, { issueKey: flags.issue, runId: flags.run });
    case "execute": return execute(ctx, String(flags.run ?? ""), String(flags.receipt ?? ""), String(flags.approval ?? ""));
    default: throw new FleetError("UNKNOWN_COMMAND", `${command}: list | function | validate | execute`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  cli(process.argv.slice(2)).then((r) => console.log(JSON.stringify(r, null, 2)), (e) => { console.error(String((e as Error).message)); process.exit(1); });
}
