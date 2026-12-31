// fleet-ops.mts: the executor of the awai-7735hs-fleet ontology (ontology.mts).
//
//   node fleet-ops.mts <command> [--option value ...]
//
// Every change goes through one of the ontology's Actions. It is checked here first, appended to the local
// journal (--history DIR or AWAI_FLEET_HISTORY; the journal is authoritative, as in the bot-execution gate),
// and then applied to the Yataverse loopback OSDK server through the official @osdk/client when
// YATAVERSE_OSDK_URL is set (osdk-client.mts: loopback only, token from the env or the Keychain). A rejection
// by the server raises the exit code; it never rewrites the journal.
//
// Commands
//   register-unit   --unit ID --mac MAC [--fleet ID] [--smbios-uuid U] [--disk-eui E] [--disk-model M]
//                   [--lan CIDR] [--pxe-address IP] [--keys K] [--pxe-state S] [--boot-order O] [--notes T]
//   update-unit     --unit ID [the same fields]
//   record-artifact --artifact ID --name N --kind K --unsigned-sha256 H [--unsigned-bytes B] [--source R]
//                   [--build-run ID] [--issue KEY] [--notes T]
//   record-signing  --artifact ID --signed-sha256 H --signer-key db-v2|db-v1|pk|kek|vm-only --approval REF
//   record-image    --image ID --release R --raw-sha256 H --raw-bytes B [--zst-sha256 H --zst-bytes B]
//                   --gbl ARTIFACT [--source R] [--issue KEY]
//   plan            --kind KIND [--unit ID] [--artifact ID] [--image ID] [--param key=value ...] [--issue KEY]
//                   [--by WHO]                                 prints the new operationId
//   run             --operation ID --approval REF [--gate PATH/gate.mts] [--dry-run] [--device-action-run ID]
//                   arm-pxe-install, arm-pxe-relocate and disarm-pxe change a device's next boot: they run only for a
//                   DeviceActionRun that device-ops.mts admitted (owner directive 2026-12-19, codex:device-ops-ontology);
//                   use `node device-ops.mts validate|execute` instead of planning them by hand
//   record-boot     --subject unit|vm (--unit ID | --vm-run R) --boot-index N --boot-path P --serial FILE
//                   [--gbl ARTIFACT] [--image ID] [--issue KEY]
//   show            [FleetUnit|EfiArtifact|FactoryImage|FleetOperation|...]   the journal's current objects
//
// Operation kinds and what `run` does on the factory host (ssh alias AWAI_FLEET_HOST, default "gad"), with
// fixed scripts and validated arguments only:
//   arm-pxe-install    the unit's existing PXE hosts line -> "<mac>,set:installrc,<address>", dnsmasq re-reads it
//   arm-pxe-relocate   the same line -> "<mac>,set:relocate,<address>": the next PXE start runs the userdata relocate
//                      installer (installer-relocate-userdata.efi, AWAI-4332), which keeps /data and writes no image
//   disarm-pxe         the same line -> "<mac>,ignore" (the unit then boots from its disk)
//   approve-wipe       param diskGuid (and decision): adds the approval only when the fleet server's own probe of
//                      the unit read exactly that disk GUID
//   sync-install-steps copies the unit's fleet-server events as FleetInstallStep rows
//   vm-boot-test       params raw, [cert], sequence (disk|pxe|swap|android), [label], [secs], [swapArtifact],
//                      [targetFiles, targetSha256, vbmeta, vbmetaSha256]; optional --artifact (vm-only signed): copies raw,
//                      writes the build onto both slots when targetFiles is given, puts the artifact on the copy's ESP,
//                      boots it under OVMF + swtpm once per word ("swap" puts swapArtifact there instead), removes the
//                      copy; one BootObservation per boot. An "android" boot fails without sys.boot_completed=1.
//                      Instead of raw, sequence "install android android" with zst, zstSha256, rawSha256, uki, ukiSha256
//                      and initrdTree: this checkout's fleet installer writes a blank 256 GB disk first, and /data must
//                      fill it and keep its content over the restart (AWAI-4332)
//                      network=record gives android boots a recorded network that reaches nothing outside, tries ADB from it and
//                      lists what the guest sent; "flag" puts /metadata/.enable_insecure_debugging on the disk; sequence
//                      "control flag control" with raw + rawSha256 boots a development disk that must fail those checks
//   gbl-build          --artifact NEW, params efiRev (awai-os commit), [profile, profileSha256, arch, testAvbKey]: builds the
//                      loader of efiRev as user gad (README, "gbl-build") and records it as an EfiArtifact
//   vm-sign            --artifact SOURCE, param as=NEW: signs SOURCE with the VM-only db key into NEW (signerKey vm-only)
//   vm-uefi-keys-test  param scenario=enroll (uki, [signed]) or append (dbUki, dbxUki, v2, v1): OVMF boots of UEFI key
//                      enrollment/append UKIs from a USB stick, each with an expected verdict (runs, refused, starts)
// Host programs are Python run as transient systemd units; none of them runs a shell (owner instruction 2026-12-09).
// Product signing is not an operation. sign-efi.py signs under the owner's 1Password approval; record-signing records it.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyActionChecked, describeRoute, osdkRoute, summarizeOutcome } from "./osdk-client.mts";
import { attachOsdkBundle, withOsdk } from "./polyglot/host-bundle.mts";
import { renderFleetAutorun } from "./fleet-factory-rc.mts";
import { gateFailure } from "./gate-error.mts"; import { VM_NETWORK } from "./vm-network-step.mts"; import { assertNonRootHostedCall, resolveGadSshTarget } from "./zero-root-host-ops.mts";
import {
  AB_PACKAGING_CHECK_STEP, APPLY_SOURCE_PATCHES_STEP, BUILD_DERIVED_IMAGES_STEP, BUILD_MISC_RECOVERY_STEP,
  BUILD_UEFI_KEYS_UKI_STEP, BUILDER_HOST_PROGRAMS, BUILDER_OPERATION_KINDS, COLLECT_OTA_READBACK_STEP,
  COMPOSE_RC_DEFAULTS, COMPOSE_RC_FACTORY_STEP, CREATE_PERSISTENCE_IMAGES_STEP, MAKE_TF_DISK_STEP,
  OTA_REFERENCE_BUILD_STEP, RELOCATE_USERDATA_STEP, SOURCE_PATCH_PROFILES, STAGE_BRAVE_APK_STEP, STAGE_SETUPWIZARD_STEP,
  UEFI_KEYS_UKI_BASE_DEFAULT, executeBuilder,
  type BuilderKind,
} from "./fleet-builders.mts";
export {
  AB_PACKAGING_CHECK_STEP, APPLY_SOURCE_PATCHES_STEP, BUILD_DERIVED_IMAGES_STEP, BUILD_MISC_RECOVERY_STEP,
  BUILD_UEFI_KEYS_UKI_STEP, BUILDER_HOST_PROGRAMS, BUILDER_OPERATION_KINDS, COLLECT_OTA_READBACK_STEP,
  COMPOSE_RC_DEFAULTS, COMPOSE_RC_FACTORY_STEP, CREATE_PERSISTENCE_IMAGES_STEP, MAKE_TF_DISK_STEP,
  OTA_REFERENCE_BUILD_STEP, RELOCATE_USERDATA_STEP, SOURCE_PATCH_PROFILES, STAGE_BRAVE_APK_STEP, STAGE_SETUPWIZARD_STEP,
  UEFI_KEYS_UKI_BASE_DEFAULT,
};

export const ONTOLOGY = "awai-7735hs-fleet";

// The same values as ontology.mts, which only @osdk/maker can load; fleet-ops.test.mts checks that they agree.
export const FLEET_OPERATION_KINDS = [
  "arm-pxe-install", "arm-pxe-relocate", "disarm-pxe", "approve-wipe", "sync-install-steps", "vm-boot-test", "network-check",
  "gbl-build", "vm-sign", "vm-uefi-keys-test", "vm-live-iso-check", "vm-misc-recovery-test", "vm-installer-test",
  ...BUILDER_OPERATION_KINDS,
] as const;
/** Kinds that do not act on one fleet unit. */
const UNITLESS_KINDS = new Set([
  "vm-boot-test", "gbl-build", "vm-sign", "vm-uefi-keys-test", "vm-live-iso-check", "vm-misc-recovery-test", "vm-installer-test",
  ...BUILDER_OPERATION_KINDS,
]);
export const FLEET_OPERATION_EDGES: Record<string, string[]> = {
  planned: ["admitted", "refused"],
  admitted: ["running", "refused"],
  running: ["done", "failed"],
  failed: ["planned"],
  done: [],
  refused: [],
};
export const FLEET_GATED_STATES = ["admitted"];
const HERE = path.dirname(fileURLToPath(import.meta.url));

// ------------------------------------------------------------------------------------------------ validation

const RE = {
  id: /^[a-z0-9][a-z0-9._-]{0,79}$/,
  mac: /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/,
  sha256: /^[0-9a-f]{64}$/,
  guid: /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/,
  ipv4: /^(\d{1,3}\.){3}\d{1,3}$/,
  hostPath: /^\/home\/gad\/github\/workspaces\/[A-Za-z0-9._/-]+$/,
  sequence: /^(install|disk|pxe|swap|android|upgrade|control)( (disk|pxe|swap|android|upgrade|flag|control)){0,7}$/,
  rev: /^[0-9a-f]{40}$/,
  label: /^[a-z0-9-]{1,32}$/,
  text: /^[^\n\r]{0,500}$/,
};

export class FleetError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

function need(value: string | undefined, re: RegExp, name: string): string {
  if (value === undefined || !re.test(value)) throw new FleetError("INVALID_ARGUMENT", `${name} is missing or malformed`);
  return value;
}

function opt(value: string | undefined, re: RegExp, name: string): string | undefined {
  return value === undefined ? undefined : need(value, re, name);
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

// ---------------------------------------------------------------------------------------------- local journal

export type JournalLine = { seq: number; at: string; action: string; params: Record<string, unknown>; mirror: string };

const PRIMARY: Record<string, [string, string]> = {
  "register-fleet-unit": ["FleetUnit", "unitId"],
  "update-fleet-unit": ["FleetUnit", "unitId"],
  "record-efi-artifact": ["EfiArtifact", "artifactId"],
  "record-efi-signing": ["EfiArtifact", "artifactId"],
  "record-factory-image": ["FactoryImage", "imageId"],
  "plan-fleet-operation": ["FleetOperation", "operationId"],
  "apply-fleet-operation-transition": ["FleetOperationTransition", "transitionId"],
  "record-fleet-install-step": ["FleetInstallStep", "stepId"],
  "record-boot-observation": ["BootObservation", "observationId"],
  // awai-device-ops (device-ops-ontology.mts, codex:device-ops-ontology): mirrored to that ontology.
  "register-device": ["Device", "deviceId"],
  "update-device": ["Device", "deviceId"],
  "record-control-path": ["ControlPath", "pathId"],
  "update-control-path": ["ControlPath", "pathId"],
  "record-human-step": ["HumanStep", "stepId"],
  "advance-human-step": ["HumanStep", "stepId"],
  "record-device-action-run": ["DeviceActionRun", "runId"],
  "complete-device-action-run": ["DeviceActionRun", "runId"],
  "record-test-credential": ["TestCredential", "credentialRef"],
  "register-enrolled-controller": ["EnrolledController", "controllerId"],
  "revoke-enrolled-controller": ["EnrolledController", "controllerId"],
};
const CREATES = new Set(["register-fleet-unit", "record-efi-artifact", "record-factory-image", "plan-fleet-operation",
  "apply-fleet-operation-transition", "record-fleet-install-step", "record-boot-observation",
  "register-device", "record-control-path", "record-human-step", "record-device-action-run", "record-test-credential",
  "register-enrolled-controller"]);
/** The ontology whose Actions these are (device-ops-ontology.mts). */
export const DEVICE_OPS_ONTOLOGY = "awai-device-ops";
const DEVICE_OPS_ACTIONS = new Set(["register-device", "update-device", "record-control-path", "update-control-path",
  "record-human-step", "advance-human-step", "record-device-action-run", "complete-device-action-run", "record-test-credential",
  "register-enrolled-controller", "revoke-enrolled-controller"]);
/**
 * Fleet operation kinds that change a device's next boot. Owner directive 2026-12-19: they run only for a
 * DeviceActionRun admitted by device-ops.mts (VALIDATE_AND_EXECUTE with its control-path and human-step checks).
 */
export const DEVICE_GUARDED_KINDS = ["arm-pxe-install", "arm-pxe-relocate", "disarm-pxe"] as const;

export class Journal {
  readonly file: string;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "actions.jsonl");
  }
  lines(): JournalLine[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as JournalLine);
  }
  /** Fold the journal into the current objects, type -> primary key -> properties. */
  objects(): Map<string, Map<string, Record<string, unknown>>> {
    const out = new Map<string, Map<string, Record<string, unknown>>>();
    for (const line of this.lines()) apply(out, line.action, line.params);
    return out;
  }
  append(action: string, params: Record<string, unknown>, mirror: string): JournalLine {
    const line = { seq: this.lines().length + 1, at: new Date().toISOString(), action, params, mirror };
    appendFileSync(this.file, `${JSON.stringify(line)}\n`);
    return line;
  }
}

function apply(store: Map<string, Map<string, Record<string, unknown>>>, action: string, params: Record<string, unknown>) {
  // A row written by a newer executor (an action this build does not know) is kept in the journal and left out of
  // the fold, so an older reader never fails on a journal shared with a newer writer.
  const primary = PRIMARY[action];
  if (!primary) return;
  const [type, key] = primary;
  const table = store.get(type) ?? new Map();
  store.set(type, table);
  const id = String(params[key === "transitionId" ? "transitionId" : key]);
  const { operation: _ignored, ...props } = params;
  table.set(id, { ...(table.get(id) ?? {}), ...props });
  if (action === "apply-fleet-operation-transition") {
    const ops = store.get("FleetOperation") ?? new Map();
    store.set("FleetOperation", ops);
    const op = ops.get(String(params.operationId)) ?? {};
    ops.set(String(params.operationId), {
      ...op, state: params.toState, updatedAt: params.at, lastTransitionSeq: params.seq,
      ...(params.resultSummary !== undefined ? { resultSummary: params.resultSummary } : {}),
      ...(params.evidenceSha256 !== undefined ? { evidenceSha256: params.evidenceSha256 } : {}),
    });
  }
}

// --------------------------------------------------------------------------------------------- action writer

export type Writer = { journal: Journal; mirror: (action: string, params: Record<string, unknown>) => Promise<string> };

/** Modify actions take the object's primary key as objectToModifyParameter. */
const MODIFY_KEY: Record<string, string> = {
  "update-fleet-unit": "unitId", "record-efi-signing": "artifactId",
  "update-device": "deviceId", "update-control-path": "pathId", "advance-human-step": "stepId", "complete-device-action-run": "runId",
};

/** The journal's parameters as the ontology's action expects them. */
export function osdkParams(action: string, params: Record<string, unknown>): Record<string, unknown> {
  const key = MODIFY_KEY[action];
  if (!key) return params;
  const { [key]: id, ...rest } = params;
  return { objectToModifyParameter: id, ...rest };
}

export async function osdkMirror(action: string, params: Record<string, unknown>): Promise<string> {
  const route = await osdkRoute(DEVICE_OPS_ACTIONS.has(action) ? DEVICE_OPS_ONTOLOGY : ONTOLOGY);
  if (route.route !== "osdk") return `local:${route.reason}`;
  const outcome = await applyActionChecked(route.client, { type: "action", apiName: action }, osdkParams(action, params));
  console.error(summarizeOutcome(outcome));
  return outcome.status === "applied" ? "osdk:applied" : `osdk:${outcome.status}`;
}

/** Check locally, journal, mirror. Throws on a local refusal; returns the mirror status. */
export async function act(writer: Writer, action: string, params: Record<string, unknown>): Promise<string> {
  const [type, key] = PRIMARY[action] ?? [];
  if (!type) throw new FleetError("UNKNOWN_ACTION", action);
  const id = String(params[key] ?? "");
  const objects = writer.journal.objects();
  const exists = objects.get(type)?.has(id);
  if (CREATES.has(action) && exists) throw new FleetError("ALREADY_EXISTS", `${type} ${id}`);
  if (!CREATES.has(action) && !exists) throw new FleetError("NOT_FOUND", `${type} ${id}`);
  if (action === "apply-fleet-operation-transition") checkTransition(objects, params);
  if (action === "plan-fleet-operation") {
    if (!(FLEET_OPERATION_KINDS as readonly string[]).includes(String(params.kind))) throw new FleetError("UNKNOWN_KIND", String(params.kind));
  }
  const clean = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
  const mirror = await writer.mirror(action, clean);
  writer.journal.append(action, clean, mirror);
  return mirror;
}

function checkTransition(objects: Map<string, Map<string, Record<string, unknown>>>, p: Record<string, unknown>) {
  const op = objects.get("FleetOperation")?.get(String(p.operationId));
  if (!op) throw new FleetError("NOT_FOUND", `FleetOperation ${p.operationId}`);
  if (op.state !== p.fromState) throw new FleetError("STALE_FROM_STATE", `${p.operationId} is ${op.state}, not ${p.fromState}`);
  if (!(FLEET_OPERATION_EDGES[String(p.fromState)] ?? []).includes(String(p.toState)))
    throw new FleetError("ILLEGAL_TRANSITION", `${p.fromState} -> ${p.toState}`);
  if (!(Number(p.seq) > Number(op.lastTransitionSeq ?? 0))) throw new FleetError("STALE_SEQ", String(p.seq));
  if (FLEET_GATED_STATES.includes(String(p.toState)) && (!p.gateAdmissionId || !p.approvalRef))
    throw new FleetError("GATE_OR_APPROVAL_MISSING", `${p.toState} needs a gate admission and an approval reference`);
}

export async function transition(writer: Writer, operationId: string, toState: string,
  extra: { approvalRef?: string; gateAdmissionId?: string; gateReceiptId?: string; resultSummary?: string; evidenceSha256?: string; actor?: string } = {}) {
  const op = writer.journal.objects().get("FleetOperation")?.get(operationId);
  if (!op) throw new FleetError("NOT_FOUND", `FleetOperation ${operationId}`);
  const seq = Number(op.lastTransitionSeq ?? 0) + 1;
  return act(writer, "apply-fleet-operation-transition", {
    transitionId: `${operationId}.${seq}`, operation: operationId, operationId, seq,
    fromState: op.state, toState, at: new Date().toISOString(), actor: extra.actor ?? "fleet-ops",
    approvalRef: extra.approvalRef, gateAdmissionId: extra.gateAdmissionId, gateReceiptId: extra.gateReceiptId,
    resultSummary: extra.resultSummary, evidenceSha256: extra.evidenceSha256,
  });
}

// ------------------------------------------------------------------------------------------- factory host

/** Runs a fixed Python program on the factory host with JSON input on stdin; returns its JSON output. */
export type HostRunner = (program: string, input: Record<string, unknown>, timeoutMs: number) => Record<string, unknown>;

/** ssh joins its arguments into one remote shell command, so each one is single-quoted for that shell. */
export const shellQuote = (arg: string) => `'${arg.replace(/'/g, `'\\''`)}'`;

/** The program's input as sent: with the generated awai_osdk package when the program (or its hosted step) pins it. */
export const hostInput = (program: string, input: Record<string, unknown>) => JSON.stringify(attachOsdkBundle(program, input));

export const sshRunner = (host = process.env.AWAI_FLEET_HOST || "gad"): HostRunner => {
  const target = resolveGadSshTarget(host);
  return (program, input, timeoutMs) => { assertNonRootHostedCall(program, input, PXE_PROGRAM, HOSTED_PROGRAM);
    const stdout = execFileSync("ssh", ["-o", "BatchMode=yes", target, ["python3", "-I", "-c", program].map(shellQuote).join(" ")], { input: hostInput(program, input), encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(stdout.trim().split("\n").pop() ?? "") as Record<string, unknown>; }; };

/**
 * The generated fleet client (polyglot/python/awai_osdk, shipped by polyglot/host-bundle.mts) in a host program. The
 * program only validates: the journal here owns the objects, so existence is judged by act(). validated() returns
 * the failed constraints of one action's parameters (empty when VALID).
 */
const FLEET_OSDK = String.raw`
import awai_osdk.fleet as osdk
fleet = osdk.FoundryClient(osdk.ValidateOnlyBackend())
def validated(action, **params):
    v = getattr(fleet.ontology.actions, action)(action_config=osdk.ActionConfig(mode=osdk.ActionMode.VALIDATE_ONLY), **params).validation
    return list(v.submission_criteria) + [k + ": " + ", ".join(r.evaluated_constraints) for k, r in sorted(v.parameters.items()) if r.result is not osdk.ValidationResult.VALID]
`;
const fleetProgram = (body: string, mode: "stdin" | "file") => withOsdk(FLEET_OSDK + body, ["fleet"], mode);

/** The fleet's live state on the factory host (AWAI-4316). */
export const LIVE = "/home/gad/github/workspaces/claude/awai-4316-fleet/live";
export const PXE_HOSTS = "/srv/awai-fleet-pxe/pxe.hosts";

/** Rewrite one existing PXE hosts line and make the fleet dnsmasq re-read it. Refuses anything else. */
export const PXE_PROGRAM = fleetProgram(String.raw`
import json, os, re, shutil, signal, sys, time
a = json.load(sys.stdin)
hosts, mac, line = a["hosts"], a["mac"], a["line"]
assert re.fullmatch(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}", mac)
tagged = re.fullmatch(re.escape(mac) + r"(?:,set:(installrc|relocate),(?:\d{1,3}\.){3}\d{1,3}|,ignore)", line)
assert tagged
unit = osdk.FleetUnit(unit_id=a["unitId"], pxe_state=tagged.group(1) or "ignore")
problems = validated("update_fleet_unit", object_to_modify_parameter=unit.unit_id, pxe_state=unit.pxe_state)
if problems:
    print(json.dumps({"ok": False, "error": "AWAI_OSDK_INVALID", "problems": problems})); sys.exit(0)
rows = open(hosts).read().splitlines()
hits = [i for i, r in enumerate(rows) if r.startswith(mac + ",")]
if len(hits) != 1:
    print(json.dumps({"ok": False, "error": "unit-not-listed-once", "count": len(hits)})); sys.exit(0)
before = rows[hits[0]]
if before != line:
    shutil.copy2(hosts, hosts + ".bak-" + time.strftime("%Y%m%dT%H%M%S"))
    rows[hits[0]] = line
    tmp = hosts + ".tmp"
    open(tmp, "w").write("\n".join(rows) + "\n"); os.replace(tmp, hosts)
pids = []
for p in os.listdir("/proc"):
    if p.isdigit():
        try: cmd = open("/proc/%s/cmdline" % p, "rb").read().split(b"\0")
        except OSError: continue
        if cmd[:3] == [b"dnsmasq", b"-C", b"live/pxe/dnsmasq.conf"]: pids.append(int(p))
if len(pids) != 1:
    print(json.dumps({"ok": False, "error": "fleet-dnsmasq-not-unique", "count": len(pids), "before": before, "after": line})); sys.exit(0)
os.kill(pids[0], signal.SIGHUP)
print(json.dumps({"ok": True, "before": before, "after": line, "dnsmasqPid": pids[0], "fleetUnit": unit.to_dict()}))
`, "stdin");

/** Add a wipe approval only when the fleet server's own probe of the unit read that disk GUID. */
export const WIPE_PROGRAM = String.raw`
import json, os, re, shutil, sys, time
a = json.load(sys.stdin)
live, unit, guid, decision = a["live"], a["unit"], a["diskGuid"], a["decision"]
assert re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,79}", unit)
assert re.fullmatch(r"[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}", guid)
probe = os.path.join(live, "state", "units", unit, "probe.json")
if not os.path.exists(probe):
    print(json.dumps({"ok": False, "error": "unit-not-probed"})); sys.exit(0)
if guid not in re.findall(r"[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}", open(probe).read().upper()):
    print(json.dumps({"ok": False, "error": "guid-not-in-probe"})); sys.exit(0)
path = os.path.join(live, "state", "wipe-approvals.json")
rows = json.load(open(path)) if os.path.exists(path) else []
if any(r.get("unit") == unit and r.get("diskGuid") == guid for r in rows):
    print(json.dumps({"ok": True, "added": False})); sys.exit(0)
if os.path.exists(path): shutil.copy2(path, path + ".bak-" + time.strftime("%Y%m%dT%H%M%S"))
rows.append({"unit": unit, "diskGuid": guid, "decision": decision})
tmp = path + ".tmp"; json.dump(rows, open(tmp, "w"), indent=2); os.replace(tmp, path)
print(json.dumps({"ok": True, "added": True}))
`;

/** The fleet server's events for one unit. Read only. */
/**
 * The fleet server's events for one unit, and the FleetInstallStep each one becomes (stepId
 * "<unit>.<sha256(time|step|sender)[:16]>", at in UTC with milliseconds). Read only.
 */
export const EVENTS_PROGRAM = fleetProgram(String.raw`
import datetime, hashlib, json, os, re, sys
a = json.load(sys.stdin)
js = lambda v: v if isinstance(v, str) else json.dumps(v)
def utc(text):
    when = datetime.datetime.fromisoformat(re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", text))
    if when.tzinfo is None: raise ValueError("no zone")
    when = when.astimezone(datetime.timezone.utc)
    return when.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (when.microsecond // 1000)
out, steps, problems = [], [], []
for line in open(os.path.join(a["live"], "state", "events.jsonl")):
    try: e = json.loads(line)
    except ValueError: continue
    if e.get("unit") == a["unit"]: out.append({"step": e.get("step"), "sender": e.get("sender"), "time": e.get("time")})
for e in out:
    try: at = utc(js(e["time"]))
    except ValueError:
        problems.append("time " + js(e["time"]) + ": not an ISO-8601 time with a zone"); continue
    s = osdk.FleetInstallStep(step_id=a["unit"] + "." + hashlib.sha256((js(e["time"]) + "|" + js(e["step"]) + "|" + js(e["sender"])).encode()).hexdigest()[:16],
                              unit_id=a["unit"], step=js(e["step"])[:200], sender=e["sender"] if isinstance(e["sender"], str) else None, at=at, operation_id=a["operationId"])
    problems += validated("record_fleet_install_step", step_id=s.step_id, unit_id=s.unit_id, step=s.step, sender=s.sender, at=s.at, operation_id=s.operation_id)
    steps.append(s.to_dict())
if problems:
    print(json.dumps({"ok": False, "error": "AWAI_OSDK_INVALID", "problems": problems, "events": out})); sys.exit(0)
print(json.dumps({"ok": True, "events": out, "installSteps": steps}))
`, "stdin");

/** The runs on the factory host, in a folder that gad makes itself (AWAI-5046), and the EFI files (named by SHA-256) in the older one. */
export const OPS_ROOT = "/home/gad/.local/state/awai-fleet-ops";
export const EFI_STORE = "/home/gad/github/workspaces/claude/awai-fleet-ops/efi";
/** The VM-only Secure Boot db certificate (OVMF only; never enrolled on a unit). */
export const VM_DB_CERT = "/home/gad/github/workspaces/claude/awai-4327-gbl/vmfix/vmdb.pem";

/**
 * Runs a step program as a transient systemd unit on the factory host, so a long build or VM run survives the ssh
 * session: writes the program and its input into the operation's workdir, runs `python3 -I step.py input.json
 * result.json` (as root, or as gad with HOME and PATH set) and prints result.json. No shell is involved.
 */
export const HOSTED_PROGRAM = String.raw`
import json, os, pwd, re, subprocess, sys
a = json.load(sys.stdin)
w = a["workdir"]
assert re.fullmatch(r"/home/gad/\.local/state/awai-fleet-ops/op-[0-9-]+-[0-9a-f]{8}", w)
assert re.fullmatch(r"awai-fleet-op-[0-9a-f]{12}", a["unit"]) and a["user"] in ("root", "gad", "gad-cvd")
store = "${EFI_STORE}"
os.makedirs(w, exist_ok=True); os.makedirs(store, exist_ok=True)
step, given, result = os.path.join(w, "step.py"), os.path.join(w, "input.json"), os.path.join(w, "result.json")
open(step, "w").write(a["program"])
json.dump(dict(a["input"], workdir=w, store=store), open(given, "w"))
if os.path.exists(result): os.remove(result)
is_root = os.geteuid() == 0
if not is_root and a["user"] == "root": print(json.dumps({"ok": False, "error": "ROOT_PRIVILEGE_REQUIRES_OWNER", "requiresOwner": True, "rule": 38, "unitRc": 1})); sys.exit(0)
cmd = ["systemd-run", *([] if is_root else ["--user"]), "--unit=" + a["unit"], "--collect", "--wait", "--quiet", "--property=WorkingDirectory=" + w, *("--property=%s=%s" % kv for kv in sorted(a["input"].get("unitLimits", {}).items()))]
env = None if is_root else {**os.environ, "XDG_RUNTIME_DIR": "/run/user/%d" % os.geteuid(), "HOME": pwd.getpwuid(os.geteuid()).pw_dir, "PATH": pwd.getpwuid(os.geteuid()).pw_dir + "/.cargo/bin:/usr/local/bin:/usr/bin:/bin"}
if is_root and a["user"] in ("gad", "gad-cvd"):
    user = pwd.getpwnam("gad")
    for top in (w, store): os.chown(top, user.pw_uid, user.pw_gid)
    for root, dirs, files in os.walk(w):
        for name in dirs + files: os.lchown(os.path.join(root, name), user.pw_uid, user.pw_gid)
    cmd += ["--uid=gad", "--gid=gad", "--setenv=HOME=/home/gad", "--setenv=PATH=/home/gad/.cargo/bin:/usr/local/bin:/usr/bin:/bin"]
    if a["user"] == "gad-cvd":
        cvdtmp = os.path.join(w, "cvdtmp"); os.makedirs(cvdtmp, exist_ok=True); os.chown(cvdtmp, user.pw_uid, user.pw_gid)
        cmd += ["--property=SupplementaryGroups=kvm render cvdnetwork video", "--property=PrivateTmp=yes", "--property=LimitNOFILE=524288", "--property=BindPaths=" + cvdtmp + ":/var/tmp/cvd"]
elif a["user"] == "gad-cvd":
    cvdtmp = os.path.join(w, "cvdtmp"); os.makedirs(cvdtmp, exist_ok=True)
    cmd += ["--property=PrivateTmp=yes", "--property=LimitNOFILE=524288", "--property=BindPaths=" + cvdtmp + ":/var/tmp/cvd"]
done = subprocess.run(cmd + ["/usr/bin/python3", "-I", step, given, result], capture_output=True, text=True, env=env)
out = json.load(open(result)) if os.path.exists(result) else {"ok": False, "error": "the step wrote no result", "stderr": done.stderr[-2000:]}
out["unitRc"] = done.returncode
print(json.dumps(out))
`;

/** gbl-build step (as gad): unpack the efi tree, clone and stage the pinned GBL, host checks, bazel product build. */
export const GBL_BUILD_STEP = fleetProgram(String.raw`
import base64, hashlib, io, json, os, shutil, subprocess, sys, tarfile
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w, store = a["workdir"], a["store"]
PIN = "f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5"
AGENT = "/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output"
LAB = AGENT + "/awai-3612-gbl-commission.MLJHfpBE/pinned-gbl"
NATIVE = AGENT + "/awai-3612-gbl-native.weqSMvcy/source"
SRC = "/home/gad/awai-gbl-source"
OUTPUT_BASE = SRC + ".bazel"
# The toolchain, at the revisions of the source's manifest-resolved.xml (e8d7c2cd...). NATIVE lost its copy on 2026-12-20.
# Only the folders this build reads, about 8 GB; a folder with its revision in .awai-revision is complete.
AOSP = "https://android.googlesource.com/"
PREBUILTS = [
    ("platform/prebuilts/clang/host/linux-x86", "73e0cbdc73d200e2bd0ccb3cab71ba6db7675a91", "clang/host/linux-x86", ["clang-r596125", "kleaf"]),
    ("platform/prebuilts/rust-toolchain/linux-musl-x86", "f03315a3e9d549d5473df39c3df11548d00931df", "rust-toolchain/linux-musl-x86", ["1.98.1.p1"]),
    ("kernel/prebuilts/build-tools", "65847ca9e3668584f4079698b93bb3ff2a60ed8c", "kernel-build-tools", []),
    ("platform/prebuilts/build-tools", "ff5048d4ead9d00fc6b09ca5d0136c3465435f29", "build-tools", ["linux_musl-x86", "linux-x86", "common", "path"]),
    ("platform/prebuilts/clang-tools", "6cf10f22dc76e430b5f5afd1eed77b09752ff4af", "clang-tools", ["linux-x86"]),
    ("platform/prebuilts/gcc/linux-x86/host/x86_64-linux-glibc2.17-4.8", "d89e395a950596540faa0d440bdfa3b36f77a77d", "gcc/linux-x86/host/x86_64-linux-glibc2.17-4.8", []),
]
RUSTC = "/home/gad/.cargo/bin/rustc"
steps = []
def finish(out):
    out["steps"] = steps; json.dump(out, open(result, "w")); sys.exit(0)
def run(name, argv, cwd=None, timeout=3600):
    p = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    steps.append({"step": name, "rc": p.returncode, "tail": (p.stdout + p.stderr)[-2000:]})
    if p.returncode: finish({"ok": False, "error": name + " failed"})
    return p.stdout
def toolchain():
    """Fill SRC: the retained source without its build output, and every pinned prebuilt that is missing."""
    os.makedirs(SRC, exist_ok=True)
    for name in ("bootable", "external", "tools", ".bazelrc", "MODULE.bazel"):
        if not os.path.lexists(os.path.join(SRC, name)): run("copy " + name, ["cp", "-a", os.path.join(NATIVE, name), SRC + "/"])
    for project, revision, folder, only in PREBUILTS:
        path = os.path.join(SRC, "prebuilts", folder); mark = os.path.join(path, ".awai-revision")
        if os.path.exists(mark) and open(mark).read() == revision: continue
        if shutil.disk_usage("/home/gad").free < 40 << 30: finish({"ok": False, "error": "less than 40 GiB free; the loader toolchain needs 8"})
        shutil.rmtree(path, ignore_errors=True); os.makedirs(path)
        git = ["git", "-C", path]
        run("init", git + ["init", "-q"]); run("remote", git + ["remote", "add", "origin", AOSP + project])
        for key, value in (("promisor", "true"), ("partialclonefilter", "blob:none")): run("filter", git + ["config", "remote.origin." + key, value])
        if only: run("folders", git + ["sparse-checkout", "set", *only])
        run("fetch " + folder, git + ["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", revision])
        run("checkout " + folder, git + ["-c", "advice.detachedHead=false", "checkout", "-q", "--detach", revision])
        if run("revision", git + ["rev-parse", "HEAD"]).strip() != revision: finish({"ok": False, "error": folder + " is not at its pinned revision"})
        shutil.rmtree(os.path.join(path, ".git")); open(mark, "w").write(revision)
tree = base64.b64decode(a["tree"])
if hashlib.sha256(tree).hexdigest() != a["treeSha256"]: finish({"ok": False, "error": "tree digest mismatch"})
src = os.path.join(w, "src"); shutil.rmtree(src, ignore_errors=True)
with tarfile.open(fileobj=io.BytesIO(tree)) as archive: archive.extractall(src, filter="data")
efi = os.path.join(src, "android", "desktop", "mainline-generic", "efi")
if not os.path.exists(os.path.join(efi, "stage_pinned_gbl.py")): finish({"ok": False, "error": "efiRev predates stage_pinned_gbl.py (AWAI-4373)"})
gbl = os.path.join(w, "gbl"); shutil.rmtree(gbl, ignore_errors=True)
run("clone", ["git", "clone", "-q", "--shared", "--no-checkout", LAB, gbl])
run("checkout", ["git", "-C", gbl, "-c", "advice.detachedHead=false", "checkout", "-q", "--detach", PIN])
cpu = {"x86_64": "x86_64", "arm64": "aarch64"}[a.get("arch") or "x86_64"]
profile = ([a["profile"], a["profileSha256"]] if a.get("profile") else []) + (["--arch", "arm64"] if cpu == "aarch64" else []) + (["--test-avb-key", a["testAvbKey"]] if a.get("testAvbKey") else [])
backend = json.loads(run("stage", [sys.executable, "-I", os.path.join(efi, "stage_pinned_gbl.py"), gbl, *profile, "--json"]).strip().splitlines()[-1])
run("host-check", [sys.executable, "-I", os.path.join(efi, "check_host.py"), gbl, RUSTC, os.path.join(w, "host-out"), "--json"])
# tools/bazel in the GBL source is a wrapper that runs bazel.py with the bundled interpreter; call them directly.
toolchain()
def bazel(verb, link, target):
    run("bazel " + verb, [SRC + "/prebuilts/build-tools/linux_musl-x86/bin/py3-cmd", SRC + "/bootable/libbootloader/gbl/bazel.py",
                  "--output_base=" + OUTPUT_BASE, verb, "--jobs=8", "--lockfile_mode=off", "--symlink_prefix=" + os.path.join(w, link),
                  "--override_module=gbl=" + gbl + "/gbl", target], cwd=SRC, timeout=4 * 3600)
bazel("test", "test-", "@gbl//libgbl:libgbl_test")
bazel("build", "bazel-", "@gbl//efi:" + cpu + "_prod")
data = open(os.path.join(w, "bazel-bin", "external", "gbl+", "efi", "gbl_" + cpu + "_prod.efi"), "rb").read()
digest = hashlib.sha256(data).hexdigest()
target = os.path.join(store, digest + ".efi")
open(target + ".tmp", "wb").write(data); os.replace(target + ".tmp", target)
artifact = osdk.EfiArtifact(artifact_id=a["artifactId"], kind="gbl", unsigned_sha256=digest, unsigned_bytes=len(data), signer_key="none", build_run_id=a["operationId"])
problems = validated("record_efi_artifact", artifact_id=artifact.artifact_id, kind=artifact.kind, unsigned_sha256=artifact.unsigned_sha256,
                     unsigned_bytes=artifact.unsigned_bytes, signer_key=artifact.signer_key, build_run_id=artifact.build_run_id)
if problems: finish({"ok": False, "error": "AWAI_OSDK_INVALID", "problems": problems})
finish({"ok": True, "unsignedSha256": digest, "unsignedBytes": len(data), "backendMode": backend["mode"], "backendSha256": backend["backendSha256"], "arch": cpu, "avbKey": backend.get("avbKey", "release"), "path": target,
        "efiArtifact": artifact.to_dict()})
`, "file");

/** vm-sign step (as root): sign a stored EFI with the VM-only db key, verify it and store the result. */
export const VM_SIGN_STEP = fleetProgram(String.raw`
import hashlib, json, os, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
KEY, CERT = "/home/gad/github/workspaces/claude/awai-4327-gbl/vmfix/vmdb.key", "/home/gad/github/workspaces/claude/awai-4327-gbl/vmfix/vmdb.crt"
def finish(out): json.dump(out, open(result, "w")); sys.exit(0)
source = os.path.join(a["store"], a["unsignedSha256"] + ".efi")
if not os.path.exists(source) or hashlib.sha256(open(source, "rb").read()).hexdigest() != a["unsignedSha256"]:
    finish({"ok": False, "error": "the unsigned EFI is not in the store"})
signed = os.path.join(a["workdir"], "signed.efi")
for argv in (["sbsign", "--key", KEY, "--cert", CERT, "--output", signed, source], ["sbverify", "--cert", CERT, signed]):
    p = subprocess.run(argv, capture_output=True, text=True)
    if p.returncode: finish({"ok": False, "error": argv[0] + " failed", "tail": (p.stdout + p.stderr)[-2000:]})
data = open(signed, "rb").read(); digest = hashlib.sha256(data).hexdigest()
target = os.path.join(a["store"], digest + ".efi")
open(target + ".tmp", "wb").write(data); os.replace(target + ".tmp", target)
signing = osdk.EfiArtifact(artifact_id=a["artifactId"], signed_sha256=digest, signer_key="vm-only")
problems = validated("record_efi_signing", object_to_modify_parameter=signing.artifact_id, signed_sha256=signing.signed_sha256, signer_key=signing.signer_key)
if problems: finish({"ok": False, "error": "AWAI_OSDK_INVALID", "problems": problems})
finish({"ok": True, "signedSha256": digest, "signedBytes": len(data), "efiSigning": signing.to_dict()})
`, "file");

/**
 * vm-boot-test step (as root): OVMF with Secure Boot enforced (VM-only PK/KEK and the given db certificate), a fresh
 * swtpm, and a sparse copy of the raw image, booted once per word of the sequence (AWAI-4327):
 *   disk  the NVMe is the only boot option
 *   pxe   a virtio-net PXE option comes first on a restricted network with no boot file, as the 7735HS's shipped order
 *   swap  no boot: the swap EFI replaces EFI/BOOT/BOOTX64.EFI and AWAI-NVME-V4.EFI on the copy's ESP
 *   android  the NVMe only, with virtio-vga-gl at the 7735HS iGPU PCI path so the vendor graphics HALs start as on the
 *         unit; guest memory is scanned every 60 s and the boot passes only when init processed sys.boot_completed=1
 *         (BOOT_COMPLETED, BOOT_SECONDS and any system_server BOOT_FAILURE lines; AWAI-4332)
 *   install  first word only, instead of a raw image: a blank sparse disk of the unit's size, written by the fleet
 *         installer of the calling commit (its autorun in the given initrd tree and base UKI, signed with a VM-only
 *         key) from a local fleet server that is the VM's only network peer (AWAI-4332)
 * With "compose", a target-files ZIP and its signed product vbmeta (both pinned by SHA-256) are written to both
 * slots of the copy first (super from build_super_image, boot, vendor_boot, vbmeta; each write read back).
 * Prints "== N-kind", the GBL/AVB/kernel lines and GBL_STARTS per boot; the copy is always removed.
 */
export const VM_STEP = String.raw`
import gzip, hashlib, json, os, re, shutil, socket, struct, subprocess, sys, time, zipfile
a = json.load(open(sys.argv[1])); result = sys.argv[2]
AGENT = "/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output"
TOOLS = AGENT + "/awai-3612-gbl-normal-backend.owgjkj2A/swtpm-deps/tools"
ENROLL = AGENT + "/awai-3612-boot-console.fcHG9kae/same-profile-vm/tooling/tool"
env = dict(os.environ, PATH=TOOLS + "/usr/bin:" + os.environ.get("PATH", "/usr/bin:/bin"),
           LD_LIBRARY_PATH=TOOLS + "/usr/lib/x86_64-linux-gnu:" + TOOLS + "/usr/lib/x86_64-linux-gnu/swtpm",
           PYTHONPATH=ENROLL + "/usr/lib/python3/dist-packages")
MARKERS = re.compile(r"AWAI_EFI_|AVB verification|Booting kernel|Fatal|REFUSED|panicked|Resetting|Access Denied|PXE|BdsDxe: failed")
os.chdir(a["workdir"])
lines = []
def run(argv):
    return subprocess.run(argv, env=env, check=True, capture_output=True, text=True).stdout
OTA_TOOLS = AGENT + "/dev-ota-native-1796280975.Kq895owe/tools"
# The vendor policy labels sysfs_gpu only at the 7735HS iGPU path 0000:00:08.1/0000:05:00.0. Anywhere else
# hardware_detect cannot read the card, picks composer.empty and SurfaceFlinger dies, so no build ever reaches
# boot_completed. Four root ports before 00:08.1 give its bus number 05 (AWAI-4332).
ANDROID_GPU = ["-device", "pcie-root-port,id=rp1,bus=pcie.0,addr=0x2.0x0,multifunction=on,chassis=1",
               "-device", "pcie-root-port,id=rp2,bus=pcie.0,addr=0x2.0x1,chassis=2",
               "-device", "pcie-root-port,id=rp3,bus=pcie.0,addr=0x2.0x2,chassis=3",
               "-device", "pcie-root-port,id=rp4,bus=pcie.0,addr=0x8.0x0,multifunction=on,chassis=4",
               "-device", "pcie-root-port,id=rp5,bus=pcie.0,addr=0x8.0x1,chassis=5",
               "-device", "virtio-vga-gl,bus=rp5,addr=0x0", "-display", "egl-headless,rendernode=/dev/dri/renderD128"]
BOOTED = re.compile(rb"processing action \(sys\.boot_completed=1")
FAILURES = re.compile(rb"privileged permissions not in privileged permission allowlist: \{[^}\x00\n]{1,300}\}|"
                      rb"\*\*\* FATAL EXCEPTION IN SYSTEM PROCESS: [^\x00\n]{1,80}")
UPDATER_CRASH = re.compile(
    rb"(?:Process: org\.lineageos\.updater,\s*PID:\s*\d+|"
    rb"Process org\.lineageos\.updater\b[^\x00\n]{0,100}has died[^\x00\n]{0,80}|"
    rb"Unable to get provider androidx\.startup\.InitializationProvider[^\x00\n]{0,160}|"
    rb"StartupException:\s*java\.lang\.[^\x00\n]{0,200}|"
    rb"IllegalStateException:\s*Cannot initialize WorkManager in direct boot mode[^\x00\n]{0,120}|"
    rb"IllegalStateException:\s*WorkManager is not initialized properly[^\x00\n]{0,160}|"
    rb"IllegalStateException:[^\x00\n]{0,160}credential encrypted storage[^\x00\n]{0,160}|"
    rb"FATAL EXCEPTION:[^\x00\n]{0,80}[\x00-\xff]{0,320}Process: org\.lineageos\.updater[^\x00\n]{0,80})"
)
UPDATER_HEALTH = re.compile(
    rb"(?:Scheduled periodic check \(policy=(?:KEEP|UPDATE|CANCEL_AND_REENQUEUE|REPLACE)[^\x00\n]{0,80}|"
    rb"boot report: HTTP -?\d+|"
    rb"Start proc \d+:org\.lineageos\.updater/[^\x00\n]{1,100})"
)
DIRECT_BOOT_CLUES = re.compile(
    rb"(?:AwaiBootReport|AwaiDirectBoot|"
    rb"org\.lineageos\.updater[^\x00\n]{0,160}(?:LOCKED_BOOT_COMPLETED|BootReport|DirectBoot|UpdatesCheckWorker|PcMaintenance)|"
    rb"INSTALL_FAILED_UPDATE_INCOMPATIBLE|Signatures do not match|"
    rb"com\.android\.documentsui[^\x00\n]{0,120}|v26_migrated|"
    rb"KagitabaCredentialProviderService|network\.awai\.burauza)"
)
DATA_GROW = re.compile(rb"awai_userdata_grow: [a-z][ -~]{1,120}|EXT4-fs \(dm-\d+\): resized filesystem to \d+")
HANDLED_BOOT = re.compile(rb'handled_boot_count"\s+value="\d+"')
APP_CRASH = re.compile(rb"FATAL EXCEPTION: [^\x00\n]{1,60}[\x00\n ]+Process: [^\x00\n]{1,100}")
run_scratch = a["workdir"]
if a.get("scratch"):
    assert re.fullmatch(r"(/home/gad/github/workspaces|/mnt/awai-[a-z0-9-]+)/[A-Za-z0-9._/-]+", a["scratch"]), "invalid scratch path"
    assert ".." not in a["scratch"].split("/"), "invalid scratch path"
    run_scratch = os.path.join(a["scratch"], os.path.basename(a["workdir"]))
    os.makedirs(run_scratch, exist_ok=True)
disk_path = os.path.join(run_scratch, "disk.raw")
super_path = os.path.join(run_scratch, "super.img")
boot_path = os.path.join(run_scratch, "boot.img")
vboot_path = os.path.join(run_scratch, "vendor_boot.img")
esp_path = os.path.join(run_scratch, "esp")
def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 24), b""): h.update(chunk)
    return h.hexdigest()
def gpt(path):
    """name -> (first LBA, sectors) from the primary GPT of a 512-byte-sector disk image."""
    with open(path, "rb") as d:
        d.seek(512); header = d.read(92)
        assert header[:8] == b"EFI PART", "disk has no GPT"
        start, count, size = struct.unpack_from("<QII", header, 72)
        d.seek(start * 512); table = d.read(count * size)
    parts = {}
    for i in range(count):
        e = table[i * size:(i + 1) * size]
        if e[:16] == bytes(16): continue
        first, last = struct.unpack_from("<QQ", e, 32)
        parts[e[56:128].decode("utf-16-le").split(chr(0))[0]] = (first, last - first + 1)
    return parts
def compose(c):
    """Write a build (target-files ZIP and signed product vbmeta, both pinned by SHA-256) onto both slots of the copy."""
    assert sha256_file(c["targetFiles"]) == c["targetSha256"], "target-files digest"
    assert sha256_file(c["vbmeta"]) == c["vbmetaSha256"], "vbmeta digest"
    with zipfile.ZipFile(c["targetFiles"]) as z:
        for name, dst_path in (("boot", boot_path), ("vendor_boot", vboot_path)):
            with z.open("IMAGES/%s.img" % name) as src, open(dst_path, "wb") as dst:
                for chunk in iter(lambda: src.read(1 << 24), b""): dst.write(chunk)
    tools = dict(env, PATH=OTA_TOOLS + "/bin:" + env["PATH"], LD_LIBRARY_PATH=OTA_TOOLS + "/lib64", TMPDIR=run_scratch)
    subprocess.run(["build_super_image", c["targetFiles"], super_path], env=tools, check=True, capture_output=True)
    parts = gpt(disk_path)
    writes = [("super", super_path)] + [(p + s, img) for p, img in (("vendor_boot", vboot_path), ("boot", boot_path)) for s in ("_a", "_b")] + \
             [("vbmeta" + s, c["vbmeta"]) for s in ("_a", "_b")]
    with open(disk_path, "r+b") as d:
        for part, image in writes:
            assert part in parts, "the disk has no partition " + part
            first, sectors = parts[part]; size = os.path.getsize(image)
            assert size <= sectors * 512, image + " is larger than " + part
            d.seek(first * 512)
            with open(image, "rb") as src:
                for chunk in iter(lambda: src.read(1 << 24), b""): d.write(chunk)
            d.flush(); os.fsync(d.fileno()); d.seek(first * 512); h = hashlib.sha256(); left = size
            while left:
                chunk = d.read(min(1 << 24, left)); h.update(chunk); left -= len(chunk)
            assert h.hexdigest() == sha256_file(image), "readback of " + part
    for f in (super_path, boot_path, vboot_path): os.remove(f)
    lines.append("COMPOSED target-files %s vbmeta %s" % (c["targetSha256"], c["vbmetaSha256"]))
class Qmp:
    def __init__(self, path):
        for _ in range(100):
            try:
                self.s = socket.socket(socket.AF_UNIX); self.s.connect(path); break
            except OSError: time.sleep(0.2)
        self.f = self.s.makefile("rw"); self.f.readline(); self.cmd("qmp_capabilities")
    def cmd(self, name, **args):
        self.f.write(json.dumps({"execute": name, "arguments": args} if args else {"execute": name}) + chr(10)); self.f.flush()
        while True:
            reply = json.loads(self.f.readline())
            if "return" in reply or "error" in reply: return reply
UNIT_UUID = "E17C4588-8669-66FC-1CAF-0C47A9609CBF"
# Written zeros become holes, so the 256 GB disk of an install takes only the space of its data.
DISK = ["-drive", "if=none,id=disk,format=raw,discard=unmap,detect-zeroes=unmap,file=" + disk_path]
NAMESPACE = "nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d619cbf"
def see_props(window): pass
def clean_match(raw):
    return " ".join(re.sub(r"[\x00-\x1f\x7f-\x9f]+", " ", raw[:300].decode("latin-1")).split())
def scan(qmp, name):
    """Search guest memory for init's boot_completed action, system_server/Updater crashes, health logs, and Direct Boot clues; the dump is deleted."""
    dump = os.path.join(run_scratch, "mem-" + name + ".elf")
    qmp.cmd("dump-guest-memory", paging=False, protocol="file:" + dump)
    booted, failures, crashes, health, clues, handled_boot, app_crashes, tail = False, set(), set(), set(), set(), set(), set(), b""
    try:
        with open(dump, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 26), b""):
                window = tail + chunk
                booted = booted or bool(BOOTED.search(window))
                failures.update(clean_match(m.group(0)) for m in FAILURES.finditer(window))
                crashes.update(clean_match(m.group(0)) for m in UPDATER_CRASH.finditer(window))
                if len(health) < 20:
                    for m in UPDATER_HEALTH.finditer(window):
                        health.add(clean_match(m.group(0)))
                        if len(health) >= 20:
                            break
                if len(clues) < 20:
                    for m in DIRECT_BOOT_CLUES.finditer(window):
                        clues.add(clean_match(m.group(0))[:240])
                        if len(clues) >= 20:
                            break
                if len(handled_boot) < 10:
                    for m in HANDLED_BOOT.finditer(window):
                        handled_boot.add(clean_match(m.group(0)))
                        if len(handled_boot) >= 10:
                            break
                see_props(window)
                if len(DATA_SEEN) < 20: DATA_SEEN.update(clean_match(m.group(0)) for m in DATA_GROW.finditer(window))
                if len(app_crashes) < 20:
                    for m in APP_CRASH.finditer(window):
                        app_crashes.add(clean_match(m.group(0))[:240])
                        if len(app_crashes) >= 20:
                            break
                tail = window[-4096:]
    finally:
        if os.path.exists(dump):
            os.remove(dump)
    return booted, sorted(failures), sorted(crashes), sorted(health), sorted(clues), sorted(handled_boot), sorted(app_crashes)
DATA_SEEN = set()
def data_size():
    """The userdata partition of the disk, and the size of the ext4 /data the boot reported growing to."""
    first, sectors = gpt(disk_path)["userdata"]
    return ["USERDATA=%d..%d" % (first, first + sectors - 1)] + ["DATA_GROW=" + g for g in sorted(DATA_SEEN)[:10]]
def install(n):
    """Write the blank disk with the fleet installer, the way the factory does."""
    i = a["install"]
    for f in ("zst", "uki"): assert sha256_file(i[f]) == i[f + "Sha256"], f + " digest"
    pc = os.path.join(a["workdir"], "pc"); images = os.path.join(a["workdir"], "images")
    os.makedirs(images, exist_ok=True); link = os.path.join(images, os.path.basename(i["zst"]))
    if not os.path.exists(link): os.symlink(i["zst"], link)
    tree = os.path.join(run_scratch, "initrd"); shutil.copytree(i["tree"], tree, symlinks=True)
    for name, rel in i["initrdFiles"].items():
        shutil.copyfile(os.path.join(pc, rel), os.path.join(tree, name)); os.chmod(os.path.join(tree, name), 0o755)
    names = subprocess.run(["find", ".", "-print0"], cwd=tree, check=True, capture_output=True).stdout
    cpio = subprocess.run(["cpio", "--null", "-o", "-H", "newc", "--quiet"], cwd=tree, input=names, check=True, capture_output=True).stdout
    open("initrd.gz", "wb").write(gzip.compress(cpio, 6)); shutil.rmtree(tree)
    run([sys.executable, "-I", os.path.join(pc, "rebuild-uki.py"), i["uki"], "initrd.gz", "installer.efi"])
    usb = os.path.join(a["workdir"], "usb"); os.makedirs(usb + "/EFI/BOOT", exist_ok=True)
    run(["sbsign", "--key", "k.key", "--cert", "k.crt", "--output", usb + "/EFI/BOOT/BOOTX64.EFI", "installer.efi"])
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    serial = "serial-%d-install.log" % n; state = os.path.join(a["workdir"], "state"); start = time.time()
    server = subprocess.Popen([sys.executable, "-I", os.path.join(pc, "lab/fleet-server.py"), os.path.join(pc, "devices/fleets/fleet.json"), "--state", state,
                               "--images", images, "--listen", "127.0.0.1:%d" % port], stdout=subprocess.DEVNULL, stderr=open("server.log", "w"))
    try:
        qemu = ["qemu-system-x86_64", "-nodefaults", "-machine", "q35,accel=kvm,smm=on", "-cpu", "host,model-id=" + i["cpu"], "-smp", "4", "-m", "6144",
                "-global", "driver=cfi.pflash01,property=secure,value=on",
                "-drive", "if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd",
                "-drive", "if=pflash,format=raw,unit=1,file=vars.fd", "-smbios", "type=1,uuid=" + UNIT_UUID,
                "-drive", "if=none,id=usb,format=raw,readonly=on,file=fat:" + usb, "-device", "qemu-xhci", "-device", "usb-storage,drive=usb,bootindex=1",
                *DISK, "-device", "nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=2", "-device", NAMESPACE,
                "-netdev", "user,id=lan,net=10.10.10.0/24,host=10.10.10.2,restrict=on,guestfwd=tcp:10.10.10.22:8777-cmd:nc 127.0.0.1 %d" % port,
                "-device", "virtio-net-pci,netdev=lan,mac=0c:47:a9:61:00:0b,bootindex=9", "-display", "none", "-no-reboot", "-serial", "file:" + serial]
        with open("qemu-%d-install.log" % n, "w") as log:
            try: subprocess.run(qemu, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=int(a["secs"]))
            except subprocess.TimeoutExpired: lines.append("INSTALL_TIMEOUT")
    finally:
        server.terminate(); server.wait(timeout=30)
    events = os.path.join(state, "events.jsonl")
    steps = [json.loads(line)["step"] for line in open(events)] if os.path.exists(events) else []
    lines.extend(["== %d-install" % n] + ["INSTALL_STEP=" + step for step in steps] + ["INSTALL_SECONDS=%d" % int(time.time() - start)])
    subprocess.run(["sgdisk", "-v", disk_path], check=True, capture_output=True)
    assert "rebooting" in steps, "the installer did not finish"
    lines.extend(data_size())

` + VM_NETWORK + String.raw`
def flag():
    """The file that switches ADB authentication off on a debuggable build (V2)."""
    first, sectors = gpt(disk_path)[a["metadataPartition"]]; os.makedirs(esp_path, exist_ok=True)
    run(["mount", "-o", "loop,offset=%d,sizelimit=%d" % (first * 512, sectors * 512), disk_path, esp_path])
    try:
        open(esp_path + "/.enable_insecure_debugging", "w").close(); os.sync()
        lines.append("FLAG=" + ",".join(sorted(f for f in os.listdir(esp_path) if f.startswith(".enable"))))
    finally: run(["umount", esp_path])
def control(qemu):
    """Boot a development disk (GRUB, unsigned) by its own kernel, initrd and command line: the control of the lockdown checks."""
    first, sectors = gpt(disk_path)["awai_generic"]; os.makedirs(esp_path, exist_ok=True)
    run(["mount", "-o", "ro,noload,loop,offset=%d,sizelimit=%d" % (first * 512, sectors * 512), disk_path, esp_path])
    try:
        entry = open(esp_path + "/boot/grub/grub.cfg").read()
        kernel, append = re.search(r"^\s*linux (\S+) (.+)$", entry, re.M).groups(); initrd = re.search(r"^\s*initrd (\S+)$", entry, re.M).group(1)
        shutil.copyfile(esp_path + kernel, "control-kernel"); shutil.copyfile(esp_path + initrd, "control-initrd")
    finally: run(["umount", esp_path])
    if not os.path.exists("control-vars.fd"): shutil.copyfile("/usr/share/OVMF/OVMF_VARS_4M.fd", "control-vars.fd")
    swap = {"if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd": "if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd",
            "if=pflash,format=raw,unit=1,file=vars.fd": "if=pflash,format=raw,unit=1,file=control-vars.fd"}
    return [swap.get(x, x) for x in qemu] + ["-kernel", "control-kernel", "-initrd", "control-initrd", "-append", append]
def android_boot(qemu, name):
    """Boot until init processes sys.boot_completed=1 (memory scanned every poll s, default 60 s), settle in <=30 s steps up to settle s, accumulating all hits."""
    qmp_path = os.path.join(a["workdir"], "qmp-" + name + ".sock")
    qemu = qemu + ["-qmp", "unix:" + qmp_path + ",server=on,wait=off"]
    start = time.time(); booted = False; DATA_SEEN.clear()
    poll_s = int(a.get("poll", 60))
    all_failures, all_crashes, all_health, all_clues, all_handled_boot, all_app_crashes = set(), set(), set(), set(), set(), set()
    with open("qemu-" + name + ".log", "w") as log:
        proc = subprocess.Popen((["ip", "netns", "exec", NS] if NET else []) + qemu, env=env, stdout=log, stderr=subprocess.STDOUT)
        time.sleep(3)
        qmp = Qmp(qmp_path)
        try:
            while proc.poll() is None and time.time() - start < int(a["secs"]) and not booted:
                time.sleep(poll_s)
                if proc.poll() is None:
                    b, fl, cr, hl, cl, hb, ac = scan(qmp, name)
                    booted = booted or b
                    all_failures.update(fl); all_crashes.update(cr); all_health.update(hl); all_clues.update(cl)
                    all_handled_boot.update(hb); all_app_crashes.update(ac)
            if booted and proc.poll() is None and time.time() - start < int(a["secs"]):
                settle_limit = min(int(a.get("settle", 30)), max(1, int(int(a["secs"]) - (time.time() - start))))
                settled = 0
                while settled < settle_limit and proc.poll() is None and (NET or not any("Scheduled periodic check (policy=" in h for h in all_health)):
                    step = min(30, settle_limit - settled)
                    time.sleep(step)
                    settled += step
                    if proc.poll() is None:
                        tag = name + "-settle" if settle_limit <= 30 else name + "-settle" + str(settled)
                        b, fl, cr, hl, cl, hb, ac = scan(qmp, tag)
                        booted = booted or b
                        all_failures.update(fl); all_crashes.update(cr); all_health.update(hl); all_clues.update(cl)
                        all_handled_boot.update(hb); all_app_crashes.update(ac)
            probed = network_probe() if NET and proc.poll() is None else []
        finally:
            if proc.poll() is None: qmp.cmd("quit")
            proc.wait(timeout=60)
    periodic = any("Scheduled periodic check (policy=" in h for h in all_health)
    out = ["BOOT_COMPLETED=" + ("yes" if booted else "no"), "BOOT_SECONDS=%d" % int(time.time() - start), "QEMU_RC=" + str(proc.returncode),
           "UPDATER_PERIODIC_SCHEDULED=" + ("yes" if periodic else "no")]
    out += ["BOOT_FAILURE=" + f for f in sorted(all_failures)]
    out += ["UPDATER_CRASH=" + c for c in sorted(all_crashes)]
    out += ["UPDATER_HEALTH=" + h for h in sorted(all_health)[:20]]
    out += ["UPDATER_HANDLED_BOOT=" + h for h in sorted(all_handled_boot)[:10]]
    if a.get("install"): out += data_size()
    out += probed
    out += ["APP_CRASH=" + c for c in sorted(all_app_crashes)[:20]]
    out += ["DIRECT_BOOT_CLUE=" + c for c in sorted(all_clues)[:20]]
    return out
def place(digest):
    data = open(os.path.join(a["store"], digest + ".efi"), "rb").read()
    assert hashlib.sha256(data).hexdigest() == digest, "store file digest"
    loop = run(["losetup", "-P", "--show", "-f", disk_path]).strip()
    os.makedirs(esp_path, exist_ok=True)
    try:
        run(["mount", loop + "p1", esp_path])
        try:
            for name in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI"):
                target = os.path.join(esp_path, "EFI", "BOOT", name)
                assert os.path.exists(target), "the image has no " + name
                open(target, "wb").write(data)
            os.sync()
            placed = [hashlib.sha256(open(os.path.join(esp_path, "EFI", "BOOT", n), "rb").read()).hexdigest() for n in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI")]
        finally:
            run(["umount", esp_path])
    finally:
        run(["losetup", "-d", loop])
    assert placed == [digest, digest], "ESP readback"
    lines.append("ESP_EFI_SHA256=" + digest)
ok, error = True, None
try:
    for rel, text in (a.get("install") or {}).get("files", {}).items():
        path = os.path.normpath(os.path.join(a["workdir"], "pc", rel)); assert path.startswith(a["workdir"] + "/pc/"), "file path"
        os.makedirs(os.path.dirname(path), exist_ok=True); open(path, "w").write(text)
    run(["openssl", "req", "-new", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "2", "-subj", "/CN=vm-only-pk/", "-keyout", "k.key", "-out", "k.crt"])
    owner = "1cb716c7-5bd2-4c57-893e-90c1432038ec"
    run([ENROLL + "/usr/bin/virt-fw-vars", "--input", "/usr/share/OVMF/OVMF_VARS_4M.fd", "--output", "vars.fd",
         "--set-pk", owner, "k.crt", "--add-kek", owner, "k.crt", "--add-db", owner, a["cert"],
         *(["--add-db", owner, "k.crt"] if a.get("install") else []), "--secure-boot"])
    if a.get("install"):
        with open(disk_path, "wb") as d: d.truncate(a["install"]["diskBytes"])
    else:
        assert not a.get("rawSha256") or sha256_file(a["raw"]) == a["rawSha256"], "raw digest"
        run(["cp", "--sparse=always", a["raw"], disk_path])
    if a.get("compose"): compose(a["compose"])
    if a.get("efi"): place(a["efi"])
    os.makedirs("tpm", exist_ok=True)
    for n, kind in enumerate(a["sequence"].split(), 1):
        name = "%d-%s" % (n, kind)
        if kind == "install": install(n); continue
        if kind == "flag":
            lines.append("== " + name); flag(); continue
        if kind == "swap":
            lines.append("== " + name); place(a["swapEfi"]); continue
        if kind == "upgrade":
            lines.append("== " + name); compose(a["upgrade"]); continue
        net = ["-netdev", "user,id=n0,restrict=on", "-device", "virtio-net-pci,netdev=n0,bootindex=0"] if kind == "pxe" else []
        gpu = ANDROID_GPU if kind in ("android", "control") else ["-device", "virtio-vga", "-display", "none"]
        run(["swtpm", "socket", "--tpm2", "--tpmstate", "dir=tpm", "--ctrl", "type=unixio,path=tpm.sock", "--pid", "file=tpm.pid", "--daemon"])
        serial = "serial-" + name + ".log"
        qemu = ["qemu-system-x86_64", "-nodefaults", "-machine", "q35,accel=kvm,smm=on", "-cpu", "host", "-smp", "4", "-m", "6144",
                "-global", "driver=cfi.pflash01,property=secure,value=on",
                "-drive", "if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd",
                "-drive", "if=pflash,format=raw,unit=1,file=vars.fd",
                "-smbios", "type=1,uuid=" + UNIT_UUID, *DISK,
                "-device", "nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=1", "-device", NAMESPACE, *net,
                "-object", "rng-random,id=rnd,filename=/dev/urandom", "-device", "virtio-rng-pci,rng=rnd", *gpu,
                "-chardev", "socket,id=ctpm,path=tpm.sock", "-tpmdev", "emulator,id=tpm0,chardev=ctpm", "-device", "tpm-tis,tpmdev=tpm0",
                "-no-reboot", "-serial", "file:" + serial]
        if kind == "control": qemu = control(qemu)
        android = []
        if kind in ("android", "control"):
            if a.get("network"): qemu += network_open(name)
            try: android = android_boot(qemu, name)
            finally: closed = network_close()
            android += closed
        else:
            with open("qemu-" + name + ".log", "w") as log:
                try: subprocess.run(qemu, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=int(a["secs"]))
                except subprocess.TimeoutExpired: pass
        subprocess.run(["swtpm_ioctl", "--unix", "tpm.sock", "-s"], env=env, capture_output=True)
        text = open(serial, "rb").read().decode("utf-8", "replace").replace("\r", "") if os.path.exists(serial) else ""
        lines.append("== " + name)
        lines.extend(line[:150] for line in text.split("\n") if MARKERS.search(line))
        lines.append("GBL_STARTS=%d" % text.count("Generic Bootloader (GBL)"))
        lines.extend(android)
except (subprocess.CalledProcessError, AssertionError, OSError, KeyError, zipfile.BadZipFile) as failure:
    ok, error = False, (str(failure) + " " + str(getattr(failure, "stderr", "") or ""))[-2000:]
finally:
    for leftover in (disk_path, super_path, boot_path, vboot_path):
        if os.path.exists(leftover): os.remove(leftover)
    if run_scratch != a["workdir"]:
        shutil.rmtree(run_scratch, ignore_errors=True)
log = os.path.join(a["workdir"], a["label"] + ".log")
open(log, "w").write("\n".join(lines) + "\n")
json.dump({"ok": ok, "error": error, "output": "\n".join(lines), "log": log}, open(result, "w"))
`;

/**
 * vm-uefi-keys-test step (as root): OVMF with Secure Boot, a USB stick (vvfat) holding one EFI per boot, no disk.
 * The variable store is either empty (Setup Mode) or the product PK/KEK/db v1 certificates plus a VM-only db key
 * (User Mode), which also signs the EFIs listed in "sign". Each boot ends with a verdict:
 *   runs     the EFI started and printed "AWAI_UEFI done"
 *   refused  the firmware refused it (Access Denied / Security Violation)
 *   starts   the firmware started it
 *   none     nothing of the above
 * Replaces uefi-keys/vm-enroll.sh and vm-append.sh (AWAI-4375).
 */
export const VM_UEFI_STEP = String.raw`
import hashlib, json, os, re, shutil, subprocess, sys
a = json.load(open(sys.argv[1])); result = sys.argv[2]
AGENT = "/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output"
ENROLL = AGENT + "/awai-3612-boot-console.fcHG9kae/same-profile-vm/tooling/tool"
env = dict(os.environ, PYTHONPATH=ENROLL + "/usr/lib/python3/dist-packages")
MARKERS = re.compile(r"AWAI_UEFI|EFIVAR|AWAI_TPM_INVENTORY|Access Denied|Security Violation|Generic Bootloader|BdsDxe: (failed|starting)|STOPPED|panicked")
os.chdir(a["workdir"])
lines, boots = [], []
def run(argv):
    return subprocess.run(argv, env=env, check=True, capture_output=True, text=True).stdout
def digest(p): return hashlib.sha256(open(p, "rb").read()).hexdigest()
def verdict(text):
    if "AWAI_UEFI done" in text: return "runs"
    if "Access Denied" in text or "Security Violation" in text: return "refused"
    if "BdsDxe: starting" in text: return "starts"
    return "none"
ok, error = True, None
try:
    efis = {}
    for name, path in a["efis"].items():
        efis[name] = path
        lines.append("INPUT %s %s %s" % (name, digest(path), path))
    if a["vars"] == "empty":
        shutil.copyfile("/usr/share/OVMF/OVMF_VARS_4M.fd", "vars.fd")
    else:
        run(["openssl", "req", "-new", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "2", "-subj", "/CN=vm-only-uefi-keys/", "-keyout", "k.key", "-out", "k.crt"])
        for name, pem in a["certs"].items(): open(name + ".pem", "w").write(pem)
        o = "be14fb36-7fbf-4c56-8b75-98bc1e7a0001"
        run([ENROLL + "/usr/bin/virt-fw-vars", "--input", "/usr/share/OVMF/OVMF_VARS_4M.fd", "--output", "vars.fd",
             "--set-pk", o, "PK.pem", "--add-kek", o, "KEK.pem", "--add-db", o, "db.pem", "--add-db", o, "k.crt", "--secure-boot"])
        for name in a.get("sign", []):
            out = os.path.join(a["workdir"], name + "-vm.efi")
            run(["sbsign", "--key", "k.key", "--cert", "k.crt", "--output", out, efis[name]])
            efis[name] = out
    for boot in a["boots"]:
        shutil.rmtree("esp", ignore_errors=True); os.makedirs("esp/EFI/BOOT")
        shutil.copyfile(efis[boot["efi"]], "esp/EFI/BOOT/BOOTX64.EFI")
        serial = "serial-%s.log" % boot["name"]
        qemu = ["qemu-system-x86_64", "-nodefaults", "-machine", "q35,smm=on,accel=kvm", "-cpu", "host", "-smp", "2", "-m", "2048",
                "-global", "driver=cfi.pflash01,property=secure,value=on",
                "-drive", "if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd",
                "-drive", "if=pflash,format=raw,unit=1,file=vars.fd",
                "-drive", "if=none,id=usb,format=raw,file=fat:rw:esp", "-device", "qemu-xhci", "-device", "usb-storage,drive=usb,bootindex=1",
                "-netdev", "user,id=lan,restrict=on", "-device", "virtio-net-pci,netdev=lan",
                "-display", "none", "-no-reboot", "-serial", "file:" + serial]
        with open("qemu-%s.log" % boot["name"], "w") as log:
            try: rc = subprocess.run(qemu, stdout=log, stderr=subprocess.STDOUT, timeout=int(boot["secs"])).returncode
            except subprocess.TimeoutExpired: rc = "timeout"
        text = open(serial, "rb").read().decode("utf-8", "replace").replace("\r", "") if os.path.exists(serial) else ""
        got = verdict(text)
        boots.append({"name": boot["name"], "efi": boot["efi"], "expect": boot["expect"], "verdict": got, "qemu": rc})
        lines.append("== %s: %s (expect %s, qemu %s)" % (boot["name"], got, boot["expect"], rc))
        lines.extend(line[:160] for line in text.split("\n") if MARKERS.search(line))
    if a["vars"] != "empty":
        lines.extend(l for l in run([ENROLL + "/usr/bin/virt-fw-vars", "--input", "vars.fd", "--print"]).split("\n") if re.search(r"^ *(db|dbx)\b|CN=", l, re.I))
except (subprocess.CalledProcessError, OSError, KeyError) as failure:
    ok, error = False, (str(failure) + " " + str(getattr(failure, "stderr", "") or ""))[-2000:]
log = os.path.join(a["workdir"], "uefi-keys.log")
open(log, "w").write("\n".join(lines) + "\n")
json.dump({"ok": ok, "error": error, "boots": boots, "output": "\n".join(lines), "log": log}, open(result, "w"))
`;

/** The boots of each vm-uefi-keys-test scenario, with the verdict each one must give. */
export const UEFI_SCENARIOS = {
  enroll: {
    vars: "empty", efis: ["uki"], optional: ["signed"], sign: [],
    boots: [
      { name: "1-enroll", efi: "uki", secs: 120, expect: "runs" },
      { name: "2-unsigned-after", efi: "uki", secs: 40, expect: "refused" },
      { name: "3-signed-after", efi: "signed", secs: 40, expect: "starts" },
    ],
  },
  append: {
    vars: "product-v1", efis: ["dbUki", "dbxUki", "v2", "v1"], optional: [], sign: ["dbUki", "dbxUki"],
    boots: [
      { name: "1-v2-before", efi: "v2", secs: 25, expect: "refused" },
      { name: "2-db-append", efi: "dbUki", secs: 120, expect: "runs" },
      { name: "3-v2-after-db", efi: "v2", secs: 25, expect: "starts" },
      { name: "4-v1-after-db", efi: "v1", secs: 25, expect: "starts" },
      { name: "5-dbx-append", efi: "dbxUki", secs: 120, expect: "runs" },
      { name: "6-v1-after-dbx", efi: "v1", secs: 25, expect: "refused" },
      { name: "7-v2-after-dbx", efi: "v2", secs: 25, expect: "starts" },
    ],
  },
} as const;

/** The product PK/KEK/db v1 certificates (public) the append scenario enrolls, read from uefi-keys/certs. */
export function productV1Certs(): Record<string, string> {
  const dir = path.join(HERE, "..", "uefi-keys", "certs");
  return { PK: readFileSync(path.join(dir, "7735hs-PK-v1.pem"), "utf8"), KEK: readFileSync(path.join(dir, "7735hs-KEK-v1.pem"), "utf8"), db: readFileSync(path.join(dir, "7735hs-db-v1.pem"), "utf8") };
}

/** Processes a step started itself: stop each by its pid file, only if that pid still runs the expected binary. */
const STOP_OWN = String.raw`
def stop_own(pidfile, binary):
    try: pid = int(open(pidfile).read().split()[0])
    except (OSError, ValueError, IndexError): return "no pid file"
    try: cmdline = open("/proc/%d/cmdline" % pid, "rb").read().split(b"\0")[0].decode()
    except OSError: return "gone"
    if os.path.basename(cmdline) != binary: return "pid %d is %s, not ours" % (pid, cmdline)
    os.kill(pid, signal.SIGTERM)
    for _ in range(50):
        if not os.path.exists("/proc/%d" % pid): return "stopped"
        time.sleep(0.2)
    os.kill(pid, signal.SIGKILL); return "killed"
`;

/**
 * vm-live-iso-check step (as root, AWAI-3540): boot the Live ISO the way the Desktop netboots it (kernel + netboot initrd + the ISO
 * over read-only NBD awai2992 at 10.77.0.1:10829) under KVM, lift trade-in mode over the serial console (VM only), check over adb and
 * take a screenshot. Refuses to start while a port it needs is in use; stops only the qemu and qemu-nbd it started (pid files).
 */
export const VM_LIVE_ISO_STEP = String.raw`
import json, os, re, signal, socket, struct, subprocess, sys, time, zlib
a = json.load(open(sys.argv[1])); result = sys.argv[2]
os.chdir(a["workdir"]); w = a["workdir"]
env = dict(os.environ, HOME="/root")
NBD, ADB_PORT, VNC = 10829, 5557, 5902
ADB = "127.0.0.1:%d" % ADB_PORT
steps = []
def log(text): steps.append("%s %s" % (time.strftime("%H:%M:%S", time.gmtime()), text))
` + STOP_OWN + String.raw`
def busy(port):
    s = socket.socket(); s.settimeout(1)
    try: return s.connect_ex(("127.0.0.1", port)) == 0
    finally: s.close()
def con(cmd, to=30):
    s = socket.socket(socket.AF_UNIX); s.connect(os.path.join(w, "serial.sock")); s.settimeout(1)
    def rd(t):
        o, e = b"", time.time() + t
        while time.time() < e:
            try:
                d = s.recv(65536)
                if not d: break
                o += d
            except socket.timeout: pass
        return o
    rd(1); m = "__AWAI_%d__" % int(time.time() * 1000)
    s.sendall(("stty -echo; " + cmd + "; echo " + m + "\n").encode())
    o, e = b"", time.time() + to
    while time.time() < e and o.decode("utf8", "replace").count(m) < 2: o += rd(1)
    s.close()
    t = re.sub(r"\x1b\[[0-9;=?]*[A-Za-z]", "", o.decode("utf8", "replace")).replace("\r", "")
    return t.split("echo " + m)[-1].split(m)[0].strip()
def adb(*args, timeout=30):
    try: return subprocess.run(["adb", "-s", ADB] + list(args), env=env, capture_output=True, timeout=timeout).stdout
    except subprocess.TimeoutExpired: return b""
def has_content(png):
    try:
        b = open(png, "rb").read(); idat, i = b"", 8
        while i < len(b):
            n = struct.unpack(">I", b[i:i + 4])[0]
            if b[i + 4:i + 8] == b"IDAT": idat += b[i + 8:i + 8 + n]
            i += 12 + n
        return sum(1 for x in zlib.decompress(idat)[::97] if x not in (0, 255)) > 50
    except Exception: return None
d, gpu = a["dir"], a["gpu"]
out = {"schema": "awai.bm-boot-check.v1", "gpu": gpu, "dir": d}
ok, error = False, None
try:
    for name in ("kernel", "initrd", "live.iso", "cmdline.txt"):
        if not os.path.isfile(os.path.join(d, name)): raise RuntimeError("missing %s in %s" % (name, d))
    used = [p for p in (NBD, ADB_PORT, VNC) if busy(p)]
    if used: raise RuntimeError("port(s) %s already in use; not touching another run" % used)
    start = time.time()
    subprocess.run(["qemu-nbd", "--read-only", "--persistent", "--shared=8", "--export-name", "awai2992", "--format=raw", "--bind=127.0.0.1",
                    "--port=%d" % NBD, "--fork", "--pid-file=" + os.path.join(w, "nbd.pid"), os.path.join(d, "live.iso")], check=True, capture_output=True)
    disp = ["-device", "virtio-vga-gl", "-display", "egl-headless,rendernode=/dev/dri/renderD128"] if gpu == "virgl" else ["-device", "virtio-vga", "-display", "none"]
    subprocess.run(["qemu-system-x86_64", "-machine", "q35,accel=kvm", "-cpu", "host", "-smp", "8", "-m", "8192",
        "-kernel", os.path.join(d, "kernel"), "-initrd", os.path.join(d, "initrd"), "-append", open(os.path.join(d, "cmdline.txt")).read().strip(),
        "-netdev", "user,id=n0,net=10.77.0.0/24,host=10.77.0.1,dhcpstart=10.77.0.2,hostfwd=tcp:127.0.0.1:%d-10.77.0.2:5555" % ADB_PORT,
        "-device", "e1000,netdev=n0"] + disp + ["-vnc", "127.0.0.1:%d" % (VNC - 5900),
        "-chardev", "socket,id=s0,path=%s/serial.sock,server=on,wait=off,logfile=%s/serial.log" % (w, w), "-serial", "chardev:s0",
        "-qmp", "unix:%s/qmp.sock,server,nowait" % w, "-daemonize", "-pidfile", os.path.join(w, "qemu.pid")], check=True, capture_output=True)
    log("qemu started (%s)" % gpu)
    while time.time() - start < int(a["secs"]):
        if os.path.exists("serial.log") and b"sys.boot_completed=1" in open("serial.log", "rb").read(): break
        time.sleep(5)
    out["bootSecondsUpperBound"] = int(time.time() - start)
    log("boot_completed seen after %ds (or the time limit)" % out["bootSecondsUpperBound"])
    time.sleep(10)
    key = "/root/.android/adbkey.pub"
    if not os.path.exists(key): subprocess.run(["adb", "start-server"], env=env, capture_output=True, timeout=60)
    pub = open(key).read().strip()
    # VM only: finish setup and authorise this host's adb key (a device shows the setup wizard and a confirmation dialog instead).
    ns = "nsenter -t $(pidof system_server) -m -- cmd settings put "
    log(con(ns + "global device_provisioned 1; " + ns + "secure user_setup_complete 1; mkdir -p /data/misc/adb; echo '" + pub +
            "' > /data/misc/adb/adb_keys; chown system:shell /data/misc/adb/adb_keys; chmod 640 /data/misc/adb/adb_keys; restorecon /data/misc/adb/adb_keys; setprop ctl.restart adbd", 40))
    time.sleep(8)
    subprocess.run(["adb", "disconnect", ADB], env=env, capture_output=True, timeout=15)
    subprocess.run(["adb", "connect", ADB], env=env, capture_output=True, timeout=15)
    out["adbShell"] = adb("shell", "id").decode("utf8", "replace").strip()
    props = {k: adb("shell", "getprop", p).decode("utf8", "replace").strip() for k, p in (("boot_completed", "sys.boot_completed"),
             ("fingerprint", "ro.build.fingerprint"), ("surfaceflinger", "init.svc.surfaceflinger"), ("egl", "ro.hardware.egl"), ("gralloc", "ro.hardware.gralloc"))}
    props["kernel"] = adb("shell", "uname", "-r").decode("utf8", "replace").strip()
    props["selinux"] = adb("shell", "getenforce").decode("utf8", "replace").strip()
    out["props"] = props
    png = adb("exec-out", "screencap", "-p", timeout=60)
    open("screen.png", "wb").write(png)
    out["screenPngBytes"] = len(png); out["screenHasContent"] = has_content("screen.png")
    ok = props["boot_completed"] == "1" and "uid=2000" in out["adbShell"]
    if not ok: error = "boot_completed=%r adb=%r" % (props["boot_completed"], out["adbShell"][:80])
except (subprocess.CalledProcessError, OSError, RuntimeError, KeyError) as failure:
    error = (str(failure) + " " + str(getattr(failure, "stderr", "") or ""))[-2000:]
finally:
    subprocess.run(["adb", "disconnect", ADB], env=env, capture_output=True, timeout=15)
    out["stopped"] = {"qemu": stop_own(os.path.join(w, "qemu.pid"), "qemu-system-x86_64"), "qemu-nbd": stop_own(os.path.join(w, "nbd.pid"), "qemu-nbd")}
out.update(ok=ok, error=error, steps=steps, log=os.path.join(w, "serial.log"))
json.dump(out, open(os.path.join(w, "bm-boot-check.json"), "w"), indent=2)
out["output"] = "\n".join(steps)
json.dump(out, open(result, "w"))
`;

/**
 * vm-misc-recovery-test step (as root, AWAI-4308): build a product VM disk (the factory set as Recovery v12 writes it, grown to the
 * device size), then a normal boot, BCB "boot-recovery" (GBL must refuse), the misc-only Recovery from a USB stick (firmware without
 * Secure Boot, as on the device) and a normal boot again. Every disk write goes to disk.raw in the workdir, removed at the end.
 */
export const VM_MISC_RECOVERY_STEP = String.raw`
import hashlib, json, os, re, shutil, signal, subprocess, sys, time
a = json.load(open(sys.argv[1])); result = sys.argv[2]
os.chdir(a["workdir"]); w = a["workdir"]
AGENT = "/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output"
TOOLS = AGENT + "/awai-3612-gbl-normal-backend.owgjkj2A/swtpm-deps/tools"
env = dict(os.environ, PATH=TOOLS + "/usr/bin:" + os.environ.get("PATH", "/usr/bin:/bin"),
           LD_LIBRARY_PATH=TOOLS + "/usr/lib/x86_64-linux-gnu:" + TOOLS + "/usr/lib/x86_64-linux-gnu/swtpm")
` + STOP_OWN + String.raw`
SECTOR, MISC, METADATA, USERDATA, BOOTSTATE = 512, 25430016, 25563136, 26877952, 60432384
VENDOR_BOOT, BOOT, VBMETA, SUPER = (25825280, 26087424), (26349568, 26611712), (26873856, 26875904), 264192
DEVICE_BYTES = 256060514304
MARKERS = re.compile(r"Boot mode from BCB|AVB verification|Booting kernel|Fatal error|unwrap|Resetting|MISC RECOVERY|Misc recovery|BCB before|MISC_CLEARED|RECOVERY DONE|MISMATCH|FAILED|STOPPED|Restarting system")
lines = []
def put(src, sector, stream=None):
    f = open("disk.raw", "r+b"); f.seek(sector * SECTOR)
    s = stream if stream is not None else open(src, "rb")
    while True:
        chunk = s.read(1 << 20)
        if not chunk: break
        if chunk.count(0) == len(chunk): f.seek(len(chunk), 1)
        else: f.write(chunk)
    f.close()
def unzst(src, sector):
    p = subprocess.Popen(["zstd", "-dc", src], stdout=subprocess.PIPE)
    put(None, sector, p.stdout); p.wait()
    if p.returncode: raise RuntimeError("zstd failed on " + src)
def bcb():
    f = open("disk.raw", "rb"); f.seek(MISC * SECTOR); return f.read(16).replace(b"\0", b"").decode("latin-1")
def userdata():
    h = hashlib.sha256(); f = open("disk.raw", "rb"); f.seek(USERDATA * SECTOR); left = 16 << 30
    while left:
        chunk = f.read(min(8 << 20, left))
        if not chunk: break
        h.update(chunk); left -= len(chunk)
    return h.hexdigest()[:16]
def serial_of(name):
    p = "serial-%s.log" % name
    return open(p, "rb").read().decode("utf-8", "replace").replace("\r", "") if os.path.exists(p) else ""
def boot(name, secs):
    subprocess.run(["swtpm", "socket", "--tpm2", "--tpmstate", "dir=tpm", "--ctrl", "type=unixio,path=tpm.sock", "--pid", "file=tpm.pid", "--daemon"], env=env, check=True)
    qemu = ["qemu-system-x86_64", "-nodefaults", "-machine", "q35,accel=kvm,smm=on", "-cpu", "host", "-smp", "4", "-m", "6144",
            "-global", "driver=cfi.pflash01,property=secure,value=on",
            "-drive", "if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd", "-drive", "if=pflash,format=raw,unit=1,file=vars.fd",
            "-drive", "if=none,id=disk,format=raw,file=disk.raw", "-device", "nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=1",
            "-device", "nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d611d54",
            "-object", "rng-random,id=rnd,filename=/dev/urandom", "-device", "virtio-rng-pci,rng=rnd",
            "-device", "virtio-vga", "-chardev", "socket,id=ctpm,path=tpm.sock", "-tpmdev", "emulator,id=tpm0,chardev=ctpm", "-device", "tpm-tis,tpmdev=tpm0",
            "-display", "none", "-no-reboot", "-serial", "file:serial-%s.log" % name]
    rc = qrun(qemu, name, secs)
    subprocess.run(["swtpm_ioctl", "--unix", "tpm.sock", "-s"], env=env, capture_output=True); time.sleep(1)
    stop_own("tpm.pid", "swtpm")
    return verdict(name, rc)
def qrun(qemu, name, secs):
    with open("qemu-%s.log" % name, "w") as log:
        try: return subprocess.run(qemu, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=secs).returncode
        except subprocess.TimeoutExpired: return "timeout"
def verdict(name, rc):
    t = serial_of(name)
    mode = re.search(r"Boot mode from BCB: (\w+)", t)
    v = {"name": name, "qemu": rc, "bcbMode": mode.group(1) if mode else None, "avbGreen": "Color: green" in t,
         "kernel": "Booting kernel" in t, "securityViolation": "SecurityViolation" in t,
         "miscCleared": "MISC_CLEARED_VERIFIED" in t, "recoveryDone": "AWAI MISC RECOVERY DONE" in t, "restarted": "reboot: Restarting system" in t, "stopped": "STOPPED" in t or "MISMATCH" in t}
    lines.append("== %s: qemu %s" % (name, rc)); lines.extend(l[:160] for l in t.split("\n") if MARKERS.search(l))
    return v
def recovery():
    shutil.rmtree("esp", ignore_errors=True); os.makedirs("esp/EFI/BOOT")
    shutil.copyfile(a["miscRecoveryEfi"], "esp/EFI/BOOT/BOOTX64.EFI"); shutil.copyfile("/usr/share/OVMF/OVMF_VARS_4M.fd", "rvars.fd")
    qemu = ["qemu-system-x86_64", "-nodefaults", "-machine", "q35,accel=kvm", "-cpu", "host", "-smp", "4", "-m", "4096",
            "-uuid", "e17c4588-8669-66fc-1caf-0c47a9609d20",
            "-drive", "if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd", "-drive", "if=pflash,format=raw,unit=1,file=rvars.fd",
            "-drive", "if=none,id=disk,format=raw,file=disk.raw", "-device", "nvme,id=awai,serial=LAB-PRODUCT,addr=0x6",
            "-device", "nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d611d54",
            "-drive", "if=none,id=media,format=raw,file=fat:rw:esp", "-device", "usb-ehci", "-device", "usb-storage,drive=media,bootindex=1",
            "-display", "none", "-no-reboot", "-serial", "file:serial-misc-recovery.log"]
    return verdict("misc-recovery", qrun(qemu, "misc-recovery", 120))
ok, error, checks = False, None, {}
try:
    st = os.statvfs(w); free = st.f_bavail * st.f_frsize
    if free < int(a["minFreeGb"]) << 30: raise RuntimeError("only %d GiB free in %s, need %s" % (free >> 30, w, a["minFreeGb"]))
    m = a["migrate"]
    for p in [m + "/disk.qcow2", m + "/vars.fd", m + "/tpm/tpm2-00.permall"] + [a[k] for k in ("superRaw", "vendorBoot", "bootImg", "vbmeta", "metadataZst", "userdataZst", "bootstateSeed", "miscRecoveryEfi")]:
        if not os.path.isfile(p): raise RuntimeError("missing " + p)
        lines.append("INPUT %s" % p)
    os.makedirs("tpm", exist_ok=True); shutil.copyfile(m + "/tpm/tpm2-00.permall", "tpm/tpm2-00.permall"); shutil.copyfile(m + "/vars.fd", "vars.fd")
    subprocess.run(["qemu-img", "convert", "-O", "raw", m + "/disk.qcow2", "disk.raw"], check=True, capture_output=True)
    put(a["superRaw"], SUPER)
    for s in VENDOR_BOOT: put(a["vendorBoot"], s)
    for s in BOOT: put(a["bootImg"], s)
    for s in VBMETA: put(a["vbmeta"], s)
    f = open("disk.raw", "r+b"); f.seek(MISC * SECTOR); f.write(bytes(1 << 20)); f.close()
    unzst(a["metadataZst"], METADATA); unzst(a["userdataZst"], USERDATA)
    put(a["bootstateSeed"], BOOTSTATE)
    os.truncate("disk.raw", DEVICE_BYTES)
    subprocess.run(["sgdisk", "-e", "disk.raw"], check=True, capture_output=True)
    first = boot("1-normal", 90)
    f = open("disk.raw", "r+b"); f.seek(MISC * SECTOR); f.write(b"boot-recovery"); f.seek(MISC * SECTOR + 64); f.write(b"recovery\n--wipe_data\n"); f.close()
    bcb_written = bcb()
    second = boot("2-recovery", 45)
    before = userdata()
    misc = recovery()
    bcb_after, after = bcb(), userdata()
    third = boot("3-after-misc-recovery", 90)
    normal = lambda v: v["bcbMode"] == "Normal" and v["avbGreen"] and v["kernel"]
    checks = {"1-normal": normal(first), "bcbWritten": bcb_written == "boot-recovery",
              "2-recovery-refused": second["bcbMode"] == "Recovery" and second["securityViolation"] and not second["kernel"],
              # The Recovery prints its own lines to the screen; the serial port has the kernel, so a clean restart (qemu exits 0 under
              # -no-reboot) is the sign it finished; a stopped Recovery never restarts and hits the time limit.
              "misc-recovery": misc["qemu"] == 0 and misc["restarted"] and not misc["stopped"],
              "bcbEmptyAfter": bcb_after == "", "userdataKept": before == after, "3-normal": normal(third)}
    lines.append("CHECKS " + json.dumps(checks)); lines.append("userdata %s -> %s; BCB after [%s]" % (before, after, bcb_after))
    ok = all(checks.values())
    if not ok: error = "failed: " + ", ".join(k for k, v in checks.items() if not v)
except (subprocess.CalledProcessError, OSError, RuntimeError, KeyError) as failure:
    error = (str(failure) + " " + str(getattr(failure, "stderr", "") or ""))[-2000:]
finally:
    stop_own("tpm.pid", "swtpm")
    if os.path.exists("disk.raw"): os.remove("disk.raw")
log = os.path.join(w, "misc-recovery.log")
open(log, "w").write("\n".join(lines) + "\n")
json.dump({"ok": ok, "error": error, "checks": checks, "output": "\n".join(lines), "log": log}, open(result, "w"))
`;

/**
 * vm-installer-test step (as root): the USB installer in a UEFI VM under KVM with one blank 128 GiB NVMe (the install target) and a
 * non-empty 8 GiB NVMe that must be refused and stay unchanged; no real disk is attached. With overlay, the installer ISO is first
 * rebuilt with the overlay from the given installer tree (xorriso). The actions are qmp.py tokens from that tree; cmp.py then checks
 * the written data partitions against the image in the ISO.
 */
export const VM_INSTALLER_STEP = String.raw`
import base64, hashlib, importlib.util, io, json, os, shutil, signal, subprocess, sys, tarfile, time, types
a = json.load(open(sys.argv[1])); result = sys.argv[2]
os.chdir(a["workdir"]); w = a["workdir"]
` + STOP_OWN + String.raw`
def digest(p):
    h = hashlib.sha256(); f = open(p, "rb")
    while True:
        c = f.read(8 << 20)
        if not c: return h.hexdigest()
        h.update(c)
def run(argv, **kw): return subprocess.run(argv, check=True, capture_output=True, text=True, **kw).stdout
lines, out = [], {}
ok, error, qemu = False, None, None
try:
    tree = base64.b64decode(a["tree"])
    if hashlib.sha256(tree).hexdigest() != a["treeSha256"]: raise RuntimeError("installer tree digest mismatch")
    shutil.rmtree("tree", ignore_errors=True)
    tarfile.open(fileobj=io.BytesIO(tree)).extractall("tree", filter="data")
    inst = os.path.join(w, "tree/android/desktop/pc-ab-device/installer"); harness = os.path.join(inst, "tests/vm")
    iso = a["iso"]; original_sha = digest(iso); lines.append("INPUT iso %s %s" % (original_sha, iso))
    if a["overlay"]:
        if not shutil.which("xorriso"): raise RuntimeError("overlay needs xorriso on the host")
        pin = lambda name: run(["bsdtar", "-xOf", iso, "awai/" + name])[:64]
        spec = importlib.util.spec_from_file_location("bo", os.path.join(inst, "build-overlay.py")); bo = importlib.util.module_from_spec(spec)
        sys.path.insert(0, inst); spec.loader.exec_module(bo)
        shutil.rmtree("ov", ignore_errors=True); os.makedirs("ov")
        bo.build_overlay(types.SimpleNamespace(archive_sha256=pin("archive.sha256"), image_sha256=pin("install-image.sha256")), "ov")
        cmd = ["xorriso", "-indev", iso, "-outdev", "new.iso", "-boot_image", "any", "replay", "-overwrite", "on",
               "-rm", "/awai/install", "/awai/awai-pc-install.py", "/awai/archive.sha256", "/awai/install-image.sha256", "/sysrescue.d/700-awai-installer.yaml", "--",
               "-map", "ov/awai", "/awai", "-map", "ov/sysrescue.d/700-awai-installer.yaml", "/sysrescue.d/700-awai-installer.yaml"]
        for target, _ in bo.BOOT_FILES: cmd += ["-map", "ov/" + target, "/" + target]
        run(cmd + ["-commit"])
        iso = os.path.join(w, "new.iso"); lines.append("OVERLAY %s" % digest(iso))
    for name in ("blank.qcow2", "used.raw", "vars.fd", "qmp.sock", "serial.log"):
        if os.path.exists(name): os.remove(name)
    run(["qemu-img", "create", "-q", "-f", "qcow2", "blank.qcow2", "128G"])
    run(["qemu-img", "create", "-q", "-f", "raw", "used.raw", "8G"])
    run(["sgdisk", "-n", "1:2048:+1G", "-t", "1:8300", "-c", "1:keepme", "used.raw"])
    used_before = digest("used.raw"); shutil.copyfile("/usr/share/OVMF/OVMF_VARS_4M.fd", "vars.fd")
    W, H = int(a["width"]), int(a["height"])
    qemu = subprocess.Popen(["qemu-system-x86_64", "-machine", "q35,accel=kvm", "-cpu", "host", "-smp", "4", "-m", str(a["ramMiB"]),
        "-drive", "if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd", "-drive", "if=pflash,format=raw,file=vars.fd",
        "-device", "qemu-xhci", "-drive", "id=usb0,if=none,format=raw,readonly=on,file=" + iso, "-device", "usb-storage,drive=usb0,bootindex=0,removable=on",
        "-drive", "id=n0,if=none,format=qcow2,file=blank.qcow2,detect-zeroes=unmap,discard=unmap", "-device", "nvme,drive=n0,serial=AWAIBLANK01",
        "-drive", "id=n1,if=none,format=raw,file=used.raw", "-device", "nvme,drive=n1,serial=AWAIUSED01",
        "-vga", "none", "-device", "%s,edid=on,xres=%d,yres=%d" % (a["vga"], W, H), "-display", "none", "-nic", "none",
        "-device", "usb-kbd", "-device", "usb-tablet", "-rtc", "base=utc",
        "-qmp", "unix:qmp.sock,server=on,wait=off", "-serial", "file:serial.log"], stdout=open("qemu.log", "w"), stderr=subprocess.STDOUT)
    for _ in range(100):
        if os.path.exists("qmp.sock"): break
        time.sleep(0.2)
    drive = subprocess.run([sys.executable, "-I", os.path.join(harness, "qmp.py")] + a["actions"] + ["quit"], cwd=w, capture_output=True, text=True,
                           env=dict(os.environ, VM_W=str(W), VM_H=str(H)), timeout=int(a["secs"]))
    lines.append("QMP rc %d" % drive.returncode); lines.extend(drive.stdout.strip().split("\n")[-40:])
    try: qemu.wait(timeout=60)
    except subprocess.TimeoutExpired: qemu.terminate(); qemu.wait(timeout=30)
    shots = sorted(t[5:] for t in a["actions"] if t.startswith("shot:"))
    out["screenshots"] = {s: digest(s) if os.path.exists(s) else None for s in shots}
    out["usedUnchanged"] = digest("used.raw") == used_before
    checks = {"qmp": drive.returncode == 0, "usedUnchanged": out["usedUnchanged"], "screenshots": all(out["screenshots"].values())}
    if a["compare"]:
        run(["qemu-img", "convert", "-O", "raw", "blank.qcow2", "blank.raw"])
        cmp = subprocess.run([sys.executable, "-I", os.path.join(harness, "cmp.py"), "blank.raw", iso], capture_output=True, text=True)
        os.remove("blank.raw")
        lines.extend(cmp.stdout.strip().split("\n")); last = (cmp.stdout.strip().split("\n") or [""])[-1].split()
        checks["compare"] = cmp.returncode == 0 and len(last) == 4 and last[0] == "OK" and last[1] == last[3] and last[1] != "0"
    checks["unchangedIso"] = digest(a["iso"]) == original_sha
    out["checks"] = checks; lines.append("CHECKS " + json.dumps(checks))
    ok = all(checks.values())
    if not ok: error = "failed: " + ", ".join(k for k, v in checks.items() if not v)
except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError, RuntimeError, KeyError, tarfile.TarError) as failure:
    error = (str(failure) + " " + str(getattr(failure, "stderr", "") or ""))[-2000:]
finally:
    if qemu is not None and qemu.poll() is None: qemu.kill(); qemu.wait()
log = os.path.join(w, "installer-vm.log")
open(log, "w").write("\n".join(lines) + "\n")
out.update(ok=ok, error=error, output="\n".join(lines), log=log)
json.dump(out, open(result, "w"))
`;

/** The 2026-12-06 AWAI-4308 inputs on gad, as vm-repro.sh named them (bootImg: the build's own; tf-1796450123 is gone). */
export const MISC_RECOVERY_DEFAULTS: Record<string, string> = {
  migrate: "/home/gad/github/workspaces/claude/awai-3612-v2-transition.1F6zGgHW/vm/run.FeuKhMyi/migrate",
  superRaw: "/home/gad/github/workspaces/claude/awai-3612-rc-seinfo.ExafMG/factory/super.raw",
  vendorBoot: "/home/gad/github/workspaces/claude/awai-3612-rc-seinfo.ExafMG/factory/work/IMAGES/vendor_boot.img",
  bootImg: "/home/gad/github/workspaces/claude/awai-3612-rc-seinfo.ExafMG/factory/work/IMAGES/boot.img",
  vbmeta: "/home/gad/github/workspaces/claude/awai-3612-rc-seinfo.ExafMG/product-vbmeta-1796450117.img",
  metadataZst: "/home/gad/github/workspaces/claude/awai-3612-v2-transition.1F6zGgHW/recovery/assets-1796450117/metadata-factory.raw.zst",
  userdataZst: "/home/gad/github/workspaces/claude/awai-3612-v2-transition.1F6zGgHW/recovery/assets-1796450117/userdata-factory.raw.zst",
  bootstateSeed: "/home/gad/github/workspaces/claude/awai-3612-v2-transition.1F6zGgHW/recovery/ram-v12/bootstate.seed",
  miscRecoveryEfi: "/home/gad/github/workspaces/claude/awai-4308-recovery-bcb/misc-recovery/VM-ONLY-misc-recovery-v1-unsigned.efi",
};

/** One qmp.py token: shot:NAME.png, key:a+b, type:TEXT, move:X,Y, click:X,Y, wait:SECONDS or status. */
export const QMP_TOKEN = /^(shot:[a-z0-9_-]{1,40}\.png|key:[a-z0-9_]+(\+[a-z0-9_]+)*|type:[ -~]{1,200}|(move|click):\d{1,4},\d{1,4}|wait:\d{1,4}(\.\d+)?|status)$/;

/** The installer directory of an awai-os commit, as a tar (git archive, no shell). */
export function gitInstallerTree(rev: string): Buffer {
  const top = execFileSync("git", ["-C", HERE, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  return execFileSync("git", ["-C", top, "archive", "--format=tar", need(rev, RE.rev, "installerRev"), "--", "android/desktop/pc-ab-device/installer"],
    { maxBuffer: 256 * 1024 * 1024 });
}

/** Program, input, user and unit name for one hosted step of an operation. */
export function hostedInput(operationId: string, program: string, user: "root" | "gad" | "gad-cvd", input: Record<string, unknown>) {
  return { program, user, input, workdir: `${OPS_ROOT}/${operationId}`, unit: `awai-fleet-op-${sha256(operationId).slice(0, 12)}` };
}

/** Find a unit on the factory LAN by its wired MAC and list what answers: ping sweep, ARP, all TCP ports, adb mDNS. Read-only. */
export const NET_PROGRAM = fleetProgram(String.raw`
import json, re, subprocess, sys
a = json.load(sys.stdin)
mac = a["mac"]; assert re.fullmatch(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}", mac)
nets = a["subnets"]; assert all(re.fullmatch(r"(\d{1,3}\.){3}0/24", n) for n in nets)
run = lambda cmd, t=120: subprocess.run(cmd, capture_output=True, text=True, timeout=t).stdout
for n in nets: run(["nmap", "-sn", "-n", n])
address = None
for line in run(["ip", "-4", "neigh"]).splitlines():
    f = line.split()
    if "lladdr" in f and f[f.index("lladdr") + 1].lower() == mac and "FAILED" not in f: address = f[0]
ports, adb = [], []
if address:
    ports = [int(m.group(1)) for m in re.finditer(r"^(\d+)/tcp\s+open", run(["nmap", "-Pn", "-n", "-p-", "--min-rate", "3000", "-T4", address], 300), re.M)]
    try: adb = [l.split() for l in run(["adb", "mdns", "services"], 30).splitlines() if address + ":" in l]
    except FileNotFoundError: adb = []
endpoint = next((x[-1] for x in adb if "_adb-tls-connect" in " ".join(x)), None) or (address + ":5555" if 5555 in ports else None)
state = "unreachable" if not address else ("adb-ready" if endpoint else "lan-no-adb")
unit = osdk.FleetUnit(unit_id=a["unitId"], network_state=state, lan_address=address, adb_endpoint=endpoint or "")
problems = validated("update_fleet_unit", object_to_modify_parameter=unit.unit_id, network_state=unit.network_state, lan_address=unit.lan_address, adb_endpoint=unit.adb_endpoint)
if problems:
    print(json.dumps({"ok": False, "error": "AWAI_OSDK_INVALID", "problems": problems})); sys.exit(0)
print(json.dumps({"ok": True, "address": address, "openPorts": ports, "adbServices": [" ".join(x) for x in adb], "adbEndpoint": endpoint, "state": state,
                  "fleetUnit": unit.to_dict()}))
`, "stdin");
/** Subnets the factory host can reach directly (gad eno1). */
export const FLEET_SUBNETS = ["10.10.10.0/24"];
/** How long a network-check stays fresh for an escalation to the owner. */
export const NETWORK_CHECK_TTL_MS = 30 * 60_000;

/**
 * The owner is asked about a unit only after the agent did the checks itself (owner instruction 2026-12-07, AWAI-4336):
 * a network-check of that unit in the last 30 minutes that did not find adb, and a note of what was tried over
 * Comet Q or adb (for example a Wi-Fi join, an Ethernet check, enabling wireless debugging). Returns why it refuses.
 */
export function escalationRefusal(unit: Record<string, unknown>, tried: string, now = Date.now()): string | undefined {
  const checked = Date.parse(String(unit.networkCheckedAt ?? ""));
  if (!Number.isFinite(checked)) return "no network-check of this unit yet: plan and run --kind network-check first";
  if (now - checked > NETWORK_CHECK_TTL_MS) return "the last network-check is older than 30 minutes: run it again";
  if (unit.networkState === "adb-ready") return `the unit answers on adb at ${unit.adbEndpoint}: use it instead of asking`;
  if (!/\b(comet|adb)\b/i.test(tried) || tried.trim().length < 20) return "--tried must say what was done over Comet Q or adb (at least 20 characters)";
  return undefined;
}

// --------------------------------------------------------------------------------------------- boot parsing

export type ParsedBoot = { bootIndex: number; bootKind: string; lines: string[] };

/** Split the VM step's output ("== N-kind" headers) into boots; a swap step is a header without a boot. */
export function splitVmBoots(output: string): ParsedBoot[] {
  const boots: ParsedBoot[] = [];
  for (const line of output.split("\n")) {
    const header = /^== (\d+)-(install|disk|pxe|swap|android|upgrade|flag|control)$/.exec(line.trim());
    if (header) boots.push({ bootIndex: Number(header[1]), bootKind: header[2], lines: [] });
    else if (boots.length) boots[boots.length - 1].lines.push(line);
  }
  return boots;
}

/** GBL, AVB and kernel markers of one boot's console or serial text. */
export function parseBoot(lines: string[]) {
  const text = lines.join("\n");
  const pick = (re: RegExp) => re.exec(text)?.[1];
  const refusal = pick(/AWAI_EFI_REFUSED=([A-Z_]+)/) ?? (/Access Denied/.test(text) ? "FIRMWARE_ACCESS_DENIED" : "");
  const avbColor = pick(/AVB verification passed\..*Color: (\w+)/) ?? "";
  const kernelHandoff = /Booting kernel @/.test(text);
  const tpmCommissioned = /AWAI_EFI_TPM2_NV=COMMISSIONED/.test(text);
  const providersRegistered = /AWAI_EFI_BOOT_PROVIDERS=REGISTERED/.test(text);
  const returnedToFirmware = /AWAI_EFI_RETURN_TO_FIRMWARE/.test(text);
  const starts = pick(/GBL_STARTS=(\d+)/);
  // An "android" boot (AWAI-4332): did init process sys.boot_completed=1, after how long, and what stopped it.
  const completed = pick(/^BOOT_COMPLETED=(yes|no)$/m);
  const seconds = pick(/^BOOT_SECONDS=(\d+)$/m);
  const failure = pick(/^BOOT_FAILURE=(.+)$/m);
  const updaterCrashes = [...new Set([...text.matchAll(/^UPDATER_CRASH=(.+)$/gm)].map((m) => m[1]))].slice(0, 4);
  const bootFailure = [failure, ...updaterCrashes].filter(Boolean).join("; ");
  const base = refusal ? `refused ${refusal}` : kernelHandoff ? `kernel handoff, AVB ${avbColor || "unknown"}` : "no GBL outcome";
  const summary = completed === undefined ? base
    : `${base}; ${completed === "yes" && !bootFailure ? `boot_completed in ≤${seconds}s` : completed === "yes" ? `boot_completed in ≤${seconds}s with failure: ${bootFailure.slice(0, 160)}` : `NO boot_completed in ${seconds}s${bootFailure ? `: ${bootFailure.slice(0, 160)}` : ""}`}`;
  return {
    summary: tpmCommissioned ? `commissioned; ${summary}` : summary,
    ...(completed !== undefined ? { bootCompleted: completed === "yes", bootSeconds: Number(seconds ?? 0), bootFailure } : {}),
    refusal, avbColor, kernelHandoff, tpmCommissioned, providersRegistered, returnedToFirmware,
    ...(starts !== undefined ? { gblStarts: Number(starts) } : {}),
    pcr4Sha256: pick(/AWAI_EFI_TPM2_PCR4_SHA256=([0-9a-f]{64})/),
    pcr7Sha256: pick(/AWAI_EFI_TPM2_PCR7_SHA256=([0-9a-f]{64})/),
    pcr13Sha256: pick(/AWAI_EFI_TPM2_PCR13_SHA256=([0-9a-f]{64})/),
  };
}

/**
 * Did a factory install give /data the whole disk (AWAI-4332)? The partition must reach the last 1 MiB boundary before
 * the backup GPT, a boot must have grown the filesystem to exactly that partition, and the last start must count on from
 * the ones before it: the Updater keeps the number of the start it handled on /data, and a new /data begins at 1.
 */
export function fullDiskData(boots: ParsedBoot[], diskBytes: number): { ok: boolean; summary: string } {
  const end = Math.floor((diskBytes / 512 - 33) / 2048) * 2048 - 1;
  const text = (b: ParsedBoot) => b.lines.join("\n");
  const parts = boots.map((b) => /^USERDATA=(\d+)\.\.(\d+)$/m.exec(text(b))).filter((m) => m !== null);
  const first = Number(parts[0]?.[1] ?? 0), blocks = (end - first + 1) / 8;
  const whole = parts.length === boots.length && parts.every((m) => Number(m[1]) === first && Number(m[2]) === end);
  // A kernel log record in memory has no terminator, so digits of an older record can follow the block count.
  const sizes = [...boots.map(text).join("\n").matchAll(/^DATA_GROW=EXT4-fs \(dm-\d+\): resized filesystem to (\d+)$/gm)].map((m) => m[1]);
  const filled = whole && sizes.some((n) => n.startsWith(String(blocks)));
  const starts = boots.filter((b) => b.bootKind === "android");
  const count = Math.max(0, ...[...text(starts.at(-1) ?? { bootIndex: 0, bootKind: "", lines: [] }).matchAll(/^UPDATER_HANDLED_BOOT=.*value="(\d+)"/gm)].map((m) => Number(m[1])));
  const kept = starts.length >= 2 && count >= starts.length;
  const size = `${((blocks * 4096) / 1e9).toFixed(1)} GB`;
  return { ok: whole && filled && kept,
    summary: `userdata ${whole ? "reaches the end of the disk" : "does NOT reach the end of the disk"}, /data ${filled ? `grew to ${size}` : `did NOT grow to ${size}`}, start ${count} of ${starts.length} counted (${kept ? "data kept" : "data NOT kept"})` };
}

/** Steps of a vm-boot-test sequence that prepare the disk and are not boots. */
const SETUP_WORDS = ["swap", "upgrade", "install", "flag"];

/**
 * What a recorded boot shows to the network. A product image must refuse ADB before setup (AWAI-3684 V1, V7), also with the
 * insecure-debugging file on /metadata (V2), and must not name the upstream statistics host (AWAI-4093). The control, a
 * userdebug build of before those changes, must do the opposite, or the check itself proves nothing.
 */
export function networkExposure(boots: ParsedBoot[], control: boolean): { ok: boolean; summary: string } {
  const recorded = boots.filter((b) => b.bootKind === "android" || b.bootKind === "control").map((b) => {
    const text = b.lines.join("\n"), prop = (name: string) => {
      // Memory also holds plain lists of property names: a name in the place of a value is not a value.
      const seen = (new RegExp(`^PROP=${name.replaceAll(".", "\\.")}=(.*)$`, "m").exec(text)?.[1] ?? "").split("|").filter((v) => v && !/^(ro|persist|sys|service)\./.test(v));
      return seen.join("|") || "not read";
    };
    return {
      flagged: boots.some((f) => f.bootKind === "flag" && f.bootIndex < b.bootIndex && /^FLAG=.*\.enable_insecure_debugging/m.test(f.lines.join("\n"))),
      port: /^ADB_PORT=(.+)$/m.exec(text)?.[1] ?? "no answer", shell: /^ADB_SHELL=.*uid=\d+/m.test(text), tradein: /^ADB_TRADEIN=(.*)$/m.exec(text)?.[1] ?? "",
      debuggable: prop("ro.debuggable"), type: prop("ro.build.type"), reset: prop("restriction.no_factory_reset"), validated: /^NET_TLS=.* carried$/m.test(text), statistics: /^NET_(DNS|TLS|HTTP)=stats\.lineageos\.org /m.test(text),
    };
  });
  const closed = (r: (typeof recorded)[number]) => /^RST/.test(r.port) && !/SYN-ACK/.test(r.port) && !r.shell && r.debuggable === "0" && r.type === "user";
  const ok = recorded.length > 0 && recorded.every((r) => r.validated) && (control
    ? recorded.every((r) => /SYN-ACK/.test(r.port)) && recorded.some((r) => r.flagged && r.shell && r.debuggable.includes("1")) && recorded.some((r) => r.statistics)
    : recorded.every((r) => closed(r) && !r.statistics));
  return { ok, summary: recorded.map((r) => `${r.flagged ? "with the insecure flag" : "plain"}: port 5555 ${r.port}, shell ${r.shell ? "OPEN" : "closed"}, ro.debuggable ${r.debuggable}, ${r.type}, network ${r.validated ? "validated" : "NOT validated"}, upstream statistics ${r.statistics ? "SENT" : "not sent"}, factory reset ${r.reset === "true" ? "refused by a stored restriction" : `restriction ${r.reset}`}`).join(" | ") };
}

// --------------------------------------------------------------------------------------------- operations

export type RunContext = {
  writer: Writer; runner: HostRunner; gate?: Gate; dryRun?: boolean;
  /** The admitted DeviceActionRun a DEVICE_GUARDED_KINDS operation runs for (device-ops.mts). */
  deviceActionRunId?: string;
  renderAutorun?: typeof renderFleetAutorun;
  efiTree?: (rev: string) => Buffer; installerTree?: (rev: string) => Buffer;
  loadFiles?: (relPaths: readonly string[], rev?: string) => { files: Record<string, string>; filesSha256: Record<string, string> };
};

/** The efi tree of an awai-os commit, as a tar of android/desktop/mainline-generic/efi (git archive, no shell). */
export function gitEfiTree(rev: string): Buffer {
  const top = execFileSync("git", ["-C", HERE, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  return execFileSync("git", ["-C", top, "archive", "--format=tar", need(rev, RE.rev, "efiRev"), "--", "android/desktop/mainline-generic/efi"],
    { maxBuffer: 256 * 1024 * 1024 });
}

function artifactOf(writer: Writer, artifactId: string) {
  const artifact = writer.journal.objects().get("EfiArtifact")?.get(artifactId);
  if (!artifact) throw new FleetError("NOT_FOUND", `EfiArtifact ${artifactId} is not recorded`);
  return artifact;
}

/** The files and pins of an "install" step: the installer is rendered from this checkout, the image and the initrd tree are on the host. */
export function fleetInstall(ctx: Pick<RunContext, "renderAutorun">, params: Record<string, string>) {
  const pc = (rel: string) => readFileSync(path.join(HERE, "..", rel), "utf8");
  const zst = need(params.zst, RE.hostPath, "param zst (the factory image)");
  const fleet = JSON.parse(pc("devices/fleets/7735hs-fleet-rc147.json"));
  fleet.image = { ...fleet.image, url: `${fleet.server}/${path.basename(zst)}`, zstSha256: need(params.zstSha256, RE.sha256, "param zstSha256"), rawSha256: need(params.rawSha256, RE.sha256, "param rawSha256") };
  const reference = JSON.parse(pc(`devices/${fleet.reference}.json`));
  const python = "osdk/polyglot/python/awai_osdk";
  return {
    zst, zstSha256: fleet.image.zstSha256 as string, uki: need(params.uki, RE.hostPath, "param uki (the unsigned base installer UKI)"), ukiSha256: need(params.ukiSha256, RE.sha256, "param ukiSha256"),
    tree: need(params.initrdTree, RE.hostPath, "param initrdTree"), cpu: "AMD Ryzen 7 7735HS with Radeon Graphics", diskBytes: Number(reference.identity.diskBytes),
    initrdFiles: { "autorun.sh": "autorun.sh", "bin/probe-unit.sh": "probe-unit.sh" },
    files: {
      "autorun.sh": (ctx.renderAutorun ?? renderFleetAutorun)(fleet), "probe-unit.sh": pc("probe-unit.sh"), "rebuild-uki.py": pc("lab/misc-recovery/rebuild-uki.py"),
      "gen-device-json.py": pc("gen-device-json.py"), "lab/fleet-server.py": pc("lab/fleet-server.py"),
      "db.pem": pc("uefi-keys/certs/7735hs-db-v2.pem"), // the image's own bootloader is signed with the product key
      ...Object.fromEntries(readdirSync(path.join(HERE, "..", python)).filter((f) => f.endsWith(".py")).map((f) => [`${python}/${f}`, pc(`${python}/${f}`)])),
      "devices/fleets/fleet.json": JSON.stringify(fleet), [`devices/${fleet.reference}.json`]: JSON.stringify(reference),
    } as Record<string, string>,
  };
}

/** The signed SHA-256 of a VM-only signed artifact; anything else may not boot in the VM test. */
function vmSigned(writer: Writer, artifactId: string): string {
  const artifact = artifactOf(writer, need(artifactId, RE.id, "artifact"));
  if (artifact.signerKey !== "vm-only") throw new FleetError("NOT_VM_SIGNED", `${artifactId} is signed with ${artifact.signerKey}, not vm-only`);
  return need(String(artifact.signedSha256 ?? ""), RE.sha256, `${artifactId} signedSha256`);
}
export type Gate = { admit: (target: string, verify: string, onFailure: string, authority: string) => { admissionId: string; leaseId?: string };
  receipt: (admissionId: string, outcome: "verified" | "failed", readback: string, leaseId?: string) => string | undefined };

export function gateCli(gatePath: string): Gate {
  const node = (args: string[]) => execFileSync(process.execPath, [gatePath, ...args], { encoding: "utf8", cwd: path.dirname(gatePath), timeout: 600_000 });
  return {
    admit(target, verify, onFailure, authority) {
      let out: string;
      try {
        // A worker has no standing grant: the run's approval reference is its authority basis.
        out = node(["admit", "--actor", "fleet-ops", "--actor-type", "worker", "--authority", authority, "--op", "process-spawn", "--target", target,
          "--verify", verify, "--on-failure", onFailure, "--record", "--lease"]);
      } catch (error) {
        throw new FleetError(...gateFailure(error));
      }
      const admissionId = /admissionId=(\S+)/.exec(out)?.[1];
      if (!admissionId || !/^\[ALLOW\]/m.test(out)) throw new FleetError("GATE_REFUSED", out.split("\n")[0]);
      return { admissionId, leaseId: /lease: (\S+)/.exec(out)?.[1] };
    },
    receipt(admissionId, outcome, readback, leaseId) {
      const out = node(["receipt", "--admission", admissionId, "--outcome", outcome, "--readback", readback, ...(leaseId ? ["--lease", leaseId] : [])]);
      return /receipt (rcpt-\S+)/.exec(out)?.[1];
    },
  };
}

function unitOf(writer: Writer, unitId: string) {
  const unit = writer.journal.objects().get("FleetUnit")?.get(unitId);
  if (!unit) throw new FleetError("NOT_FOUND", `FleetUnit ${unitId} is not registered`);
  return unit;
}

/**
 * The typed object a host program emitted under `key` (ontology property names, made by the generated awai_osdk
 * client and validated there). Fails closed when it is missing or does not carry the values this side asked for.
 */
export function typedRow(result: Record<string, unknown>, key: string, expect: Record<string, unknown>): Record<string, unknown> {
  const row = result[key];
  if (!row || typeof row !== "object" || Array.isArray(row)) throw new FleetError("AWAI_OSDK_INVALID", `the host returned no ${key}`);
  for (const [k, v] of Object.entries(expect)) {
    if ((row as Record<string, unknown>)[k] !== v) throw new FleetError("AWAI_OSDK_INVALID", `${key}.${k} is ${JSON.stringify((row as Record<string, unknown>)[k])}, not ${JSON.stringify(v)}`);
  }
  return row as Record<string, unknown>;
}

/** Execute one admitted kind. Returns a one-line summary and the evidence text that is hashed. */
async function execute(ctx: RunContext, op: Record<string, unknown>): Promise<{ summary: string; evidence: string; ok: boolean }> {
  const params = JSON.parse(String(op.parametersJson ?? "{}")) as Record<string, string>;
  const unitId = op.unitId ? need(String(op.unitId), RE.id, "unitId") : undefined;
  switch (op.kind) {
    case "arm-pxe-install":
    case "arm-pxe-relocate":
    case "disarm-pxe": {
      const unit = unitOf(ctx.writer, unitId!);
      const mac = need(String(unit.wiredMac ?? ""), RE.mac, "the unit's wiredMac");
      const tag = op.kind === "arm-pxe-relocate" ? "relocate" : "installrc";
      const line = op.kind === "disarm-pxe" ? `${mac},ignore` : `${mac},set:${tag},${need(String(unit.pxeAddress ?? ""), RE.ipv4, "the unit's pxeAddress")}`;
      const result = ctx.runner(PXE_PROGRAM, { hosts: PXE_HOSTS, mac, line, unitId }, 60_000);
      if (result.ok) {
        const typed = typedRow(result, "fleetUnit", { unitId });
        await act(ctx.writer, "update-fleet-unit", { unitId, pxeState: String(typed.pxeState), updatedAt: new Date().toISOString() });
      }
      return { ok: Boolean(result.ok), summary: result.ok ? `pxe line now ${line}` : `refused on host: ${result.error}`, evidence: JSON.stringify(result) };
    }
    case "approve-wipe": {
      const diskGuid = need(params.diskGuid, RE.guid, "param diskGuid");
      const decision = need(params.decision ?? `standing approval for fleet units (owner 2026-12-07), operation ${op.operationId}`, RE.text, "param decision");
      const result = ctx.runner(WIPE_PROGRAM, { live: LIVE, unit: unitId, diskGuid, decision }, 60_000);
      return { ok: Boolean(result.ok), summary: result.ok ? (result.added ? "wipe approval added" : "wipe approval already present") : `refused on host: ${result.error}`, evidence: JSON.stringify(result) };
    }
    case "sync-install-steps": {
      unitOf(ctx.writer, unitId!);
      const result = ctx.runner(EVENTS_PROGRAM, { live: LIVE, unit: unitId, operationId: op.operationId }, 60_000);
      const events = (result.events ?? []) as Array<{ step: string; sender: string; time: string }>;
      if (!result.ok) return { ok: false, summary: `refused on host: ${result.error} ${JSON.stringify(result.problems ?? [])}`, evidence: JSON.stringify(result) };
      const steps = result.installSteps;
      if (!Array.isArray(steps) || steps.length !== events.length) throw new FleetError("AWAI_OSDK_INVALID", "the host returned no FleetInstallStep per event");
      const known = ctx.writer.journal.objects().get("FleetInstallStep") ?? new Map();
      let added = 0;
      for (const row of steps) {
        const step = typedRow({ step: row }, "step", { unitId, operationId: op.operationId });
        if (!String(step.stepId).startsWith(`${unitId}.`)) throw new FleetError("AWAI_OSDK_INVALID", `stepId ${step.stepId}`);
        if (known.has(String(step.stepId))) continue;
        await act(ctx.writer, "record-fleet-install-step", step);
        added += 1;
      }
      return { ok: true, summary: `${events.length} events, ${added} new`, evidence: JSON.stringify(events) };
    }
    case "vm-boot-test": {
      const install = params.sequence?.split(" ")[0] === "install" ? fleetInstall(ctx, params) : undefined;
      const raw = install ? undefined : need(params.raw, RE.hostPath, "param raw"), cert = install && !params.cert ? "pc/db.pem" : need(params.cert ?? VM_DB_CERT, RE.hostPath, "param cert");
      const scratch = opt(params.scratch, RE.hostPath, "param scratch");
      const sequence = need(params.sequence ?? "pxe disk", RE.sequence, "param sequence"), label = need(params.label ?? "fleetops", RE.label, "param label");
      const efi = op.artifactId ? vmSigned(ctx.writer, String(op.artifactId)) : undefined;
      const swapEfi = sequence.split(" ").includes("swap") ? vmSigned(ctx.writer, need(params.swapArtifact, RE.id, "param swapArtifact")) : undefined;
      if (swapEfi && !efi) throw new FleetError("INVALID_ARGUMENT", "a swap needs --artifact for the first boots");
      const runId = String(op.operationId);
      // A build to boot (AWAI-4332): its target-files ZIP and signed product vbmeta go onto both slots of the copy.
      const compose = params.targetFiles === undefined ? undefined : {
        targetFiles: need(params.targetFiles, RE.hostPath, "param targetFiles"), targetSha256: need(params.targetSha256, RE.sha256, "param targetSha256"),
        vbmeta: need(params.vbmeta, RE.hostPath, "param vbmeta"), vbmetaSha256: need(params.vbmetaSha256, RE.sha256, "param vbmetaSha256"),
      };
      const upgrade = params.upgradeTargetFiles === undefined ? undefined : {
        targetFiles: need(params.upgradeTargetFiles, RE.hostPath, "param upgradeTargetFiles"), targetSha256: need(params.upgradeTargetSha256, RE.sha256, "param upgradeTargetSha256"),
        vbmeta: need(params.upgradeVbmeta, RE.hostPath, "param upgradeVbmeta"), vbmetaSha256: need(params.upgradeVbmetaSha256, RE.sha256, "param upgradeVbmetaSha256"),
      };
      const kinds = sequence.split(" ");
      if (install && kinds.some((k) => !["install", "android", "disk", "flag"].includes(k))) throw new FleetError("INVALID_ARGUMENT", "after an install only disk and android boots, and flag");
      const control = kinds.includes("control"), network = params.network === undefined ? undefined : need(params.network, /^record$/, "param network");
      if (control && (kinds.some((k) => k !== "control" && k !== "flag") || kinds[0] !== "control")) throw new FleetError("INVALID_ARGUMENT", "a control disk is booted alone: only control and flag");
      if (kinds.includes("flag") && !network) throw new FleetError("INVALID_ARGUMENT", "a flag step needs param network=record, which tries ADB after it");
      if (raw && params.rawSha256 === undefined && control) throw new FleetError("INVALID_ARGUMENT", "a control needs param rawSha256");
      if (kinds.includes("android") && !compose && !install) throw new FleetError("INVALID_ARGUMENT", "an android boot needs targetFiles, targetSha256, vbmeta and vbmetaSha256");
      if (kinds.includes("upgrade") && !upgrade) throw new FleetError("INVALID_ARGUMENT", "an upgrade step needs upgradeTargetFiles, upgradeTargetSha256, upgradeVbmeta and upgradeVbmetaSha256");
      const settle = params.settle === undefined ? 30 : Number(need(params.settle, /^\d{1,3}$/, "param settle"));
      if (settle < 1 || settle > 300) throw new FleetError("INVALID_ARGUMENT", "param settle (1..300)");
      const poll = params.poll === undefined ? 60 : Number(need(params.poll, /^\d{2,3}$/, "param poll"));
      if (poll < 10 || poll > 120) throw new FleetError("INVALID_ARGUMENT", "param poll (10..120)");
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(runId, VM_STEP, "root",
        { raw, rawSha256: control ? need(params.rawSha256, RE.sha256, "param rawSha256") : undefined, network, metadataPartition: control ? "metadata" : "awai_ab_metadata", cert, scratch, sequence, label, efi, swapEfi, compose, upgrade, install, secs: Number(need(params.secs ?? "420", /^\d{2,4}$/, "param secs")), settle, poll }), 6 * 3600_000);
      const output = String(result.output ?? "");
      const boots = splitVmBoots(output);
      for (const boot of boots.filter((b) => !SETUP_WORDS.includes(b.bootKind))) {
        const parsed = parseBoot(boot.lines);
        const swapped = boots.some((b) => b.bootKind === "swap" && b.bootIndex < boot.bootIndex);
        const upgraded = boots.some((b) => b.bootKind === "upgrade" && b.bootIndex < boot.bootIndex);
        await act(ctx.writer, "record-boot-observation", {
          observationId: `${runId}.boot${boot.bootIndex}`, subject: "vm", vmRun: runId, bootIndex: boot.bootIndex,
          bootPath: boot.bootKind === "pxe" ? "pxe-ipv4,pxe-ipv6,disk" : "disk", gblArtifactId: swapped ? params.swapArtifact : op.artifactId,
          imageId: op.imageId, source: "vm-serial", evidenceRef: String(result.log ?? ""), evidenceSha256: sha256(boot.lines.join("\n")),
          observedAt: new Date().toISOString(), operationId: op.operationId, issueKey: op.issueKey, ...parsed,
          ...(upgraded && upgrade ? { targetFilesSha256: upgrade.targetSha256 } : compose ? { targetFilesSha256: compose.targetSha256 } : {}),
        });
      }
      // Every android boot must reach sys.boot_completed with zero system_server/Updater crash lines (AWAI-4332/4296).
      const complete = boots.length === kinds.length && boots.filter((b) => b.bootKind === "android" || b.bootKind === "control").every((b) => {
        const parsed = parseBoot(b.lines);
        return parsed.bootCompleted === true && !parsed.bootFailure;
      });
      const data = install ? fullDiskData(boots, install.diskBytes) : undefined;
      const exposure = network ? networkExposure(boots, control) : undefined;
      const summary = [...boots.filter((b) => !SETUP_WORDS.includes(b.bootKind)).map((b) => `${b.bootIndex}-${b.bootKind}: ${parseBoot(b.lines).summary}`),
        ...(data ? [data.summary] : []), ...(exposure ? [exposure.summary] : [])].join("; ");
      return { ok: Boolean(result.ok) && complete && (data?.ok ?? true) && (exposure?.ok ?? true), summary: (result.error ? `${result.error}; ` : "") + (summary || "no boots"), evidence: output };
    }
    case "gbl-build": {
      const artifactId = need(String(op.artifactId ?? ""), RE.id, "--artifact (the new EfiArtifact)");
      if (ctx.writer.journal.objects().get("EfiArtifact")?.has(artifactId)) throw new FleetError("ALREADY_EXISTS", `EfiArtifact ${artifactId}`);
      const efiRev = need(params.efiRev, RE.rev, "param efiRev");
      const profile = opt(params.profile, RE.hostPath, "param profile");
      const profileSha256 = profile ? need(params.profileSha256, RE.sha256, "param profileSha256") : undefined;
      const arch = opt(params.arch, /^(x86_64|arm64)$/, "param arch"), testAvbKey = opt(params.testAvbKey, RE.hostPath, "param testAvbKey"); // sign-efi.py refuses a loader with a test key
      const tree = (ctx.efiTree ?? gitEfiTree)(efiRev);
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(String(op.operationId), GBL_BUILD_STEP, "gad",
        { tree: tree.toString("base64"), treeSha256: sha256(tree), profile, profileSha256, arch, testAvbKey, artifactId, operationId: String(op.operationId) }), 6 * 3600_000);
      if (!result.ok) return { ok: false, summary: `build failed: ${result.error}`, evidence: JSON.stringify(result) };
      const typed = typedRow(result, "efiArtifact", { artifactId, kind: "gbl", signerKey: "none", buildRunId: String(op.operationId) });
      const unsignedSha256 = need(String(typed.unsignedSha256), RE.sha256, "the build's SHA-256");
      await act(ctx.writer, "record-efi-artifact", {
        artifactId, displayName: `GBL ${profile ? "product" : "reference"} build of awai-os ${efiRev.slice(0, 12)}`, kind: "gbl",
        unsignedSha256, unsignedBytes: Number(typed.unsignedBytes), signerKey: "none", buildRunId: String(op.operationId),
        sourceRef: `network-awai/awai-os@${efiRev}:android/desktop/mainline-generic/efi; gbl f0b55183; backend ${result.backendMode} ${result.backendSha256}${arch === "arm64" ? "; aarch64" : ""}${arch === "arm64" || testAvbKey ? `, AVB key ${result.avbKey}` : ""}`,
        issueKey: op.issueKey,
      });
      return { ok: true, summary: `${artifactId}: unsigned ${unsignedSha256}, backend ${result.backendMode} ${String(result.backendSha256).slice(0, 12)}`, evidence: JSON.stringify(result) };
    }
    case "vm-sign": {
      const source = artifactOf(ctx.writer, need(String(op.artifactId ?? ""), RE.id, "--artifact (the unsigned EfiArtifact)"));
      const target = need(params.as, RE.id, "param as (the new vm-only EfiArtifact)");
      if (ctx.writer.journal.objects().get("EfiArtifact")?.has(target)) throw new FleetError("ALREADY_EXISTS", `EfiArtifact ${target}`);
      const unsignedSha256 = need(String(source.unsignedSha256 ?? ""), RE.sha256, "the source's unsignedSha256");
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(String(op.operationId), VM_SIGN_STEP, "root", { unsignedSha256, artifactId: target }), 600_000);
      if (!result.ok) return { ok: false, summary: `vm signing failed: ${result.error}`, evidence: JSON.stringify(result) };
      const signing = typedRow(result, "efiSigning", { artifactId: target, signerKey: "vm-only" });
      const signedSha256 = need(String(signing.signedSha256), RE.sha256, "the signed SHA-256");
      await act(ctx.writer, "record-efi-artifact", {
        artifactId: target, displayName: `${source.displayName} (VM-only signed)`, kind: String(source.kind ?? "gbl"), unsignedSha256,
        unsignedBytes: source.unsignedBytes, signerKey: "none", sourceRef: `${op.artifactId} signed with the VM-only db key`,
        buildRunId: String(op.operationId), issueKey: op.issueKey,
      });
      await act(ctx.writer, "record-efi-signing", { artifactId: target, signedSha256, signerKey: "vm-only", approvalRef: String(op.approvalRef ?? ""), signedAt: new Date().toISOString() });
      return { ok: true, summary: `${target}: vm-only signed ${signedSha256}`, evidence: JSON.stringify(result) };
    }
    case "vm-uefi-keys-test": {
      const name = need(params.scenario, /^(enroll|append)$/, "param scenario (enroll or append)") as keyof typeof UEFI_SCENARIOS;
      const scenario = UEFI_SCENARIOS[name];
      const efis: Record<string, string> = {};
      for (const key of scenario.efis) efis[key] = need(params[key], RE.hostPath, `param ${key}`);
      for (const key of scenario.optional) if (params[key] !== undefined) efis[key] = need(params[key], RE.hostPath, `param ${key}`);
      const boots = scenario.boots.filter((b) => b.efi in efis);
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(String(op.operationId), VM_UEFI_STEP, "root", {
        vars: scenario.vars, efis, sign: scenario.sign, boots, ...(scenario.vars === "empty" ? {} : { certs: productV1Certs() }),
      }), 3600_000);
      const seen = (result.boots ?? []) as { name: string; expect: string; verdict: string }[];
      const wrong = seen.filter((b) => b.verdict !== b.expect);
      const summary = seen.map((b) => `${b.name}: ${b.verdict}${b.verdict === b.expect ? "" : ` (expected ${b.expect})`}`).join("; ");
      return {
        ok: Boolean(result.ok) && seen.length === boots.length && wrong.length === 0,
        summary: `${name}: ${result.error ? `${result.error}; ` : ""}${summary || "no boots"}`, evidence: String(result.output ?? JSON.stringify(result)),
      };
    }
    case "vm-live-iso-check": {
      const dir = need(params.dir, RE.hostPath, "param dir (holds kernel, initrd, live.iso, cmdline.txt)");
      const gpu = need(params.gpu ?? "std", /^(std|virgl)$/, "param gpu (std or virgl)");
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(String(op.operationId), VM_LIVE_ISO_STEP, "root",
        { dir, gpu, secs: Number(need(params.secs ?? "900", /^\d{2,4}$/, "param secs")) }), 2 * 3600_000);
      const props = (result.props ?? {}) as Record<string, string>;
      return { ok: Boolean(result.ok), summary: result.ok ? `${gpu}: boot_completed in ≤${result.bootSecondsUpperBound}s, ${props.fingerprint ?? "?"}, screen ${result.screenHasContent ? "drawn" : "blank"}`
        : `${gpu}: ${result.error}`, evidence: JSON.stringify(result) };
    }
    case "vm-misc-recovery-test": {
      const input: Record<string, unknown> = {};
      for (const [key, fallback] of Object.entries(MISC_RECOVERY_DEFAULTS)) input[key] = need(params[key] ?? fallback, RE.hostPath, `param ${key}`);
      input.minFreeGb = Number(need(params.minFreeGb ?? "20", /^\d{1,3}$/, "param minFreeGb"));
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(String(op.operationId), VM_MISC_RECOVERY_STEP, "root", input), 3600_000);
      const checks = (result.checks ?? {}) as Record<string, boolean>;
      const summary = Object.entries(checks).map(([k, v]) => `${k} ${v ? "ok" : "FAILED"}`).join(", ");
      return { ok: Boolean(result.ok), summary: (result.error ? `${result.error}; ` : "") + (summary || "no checks"), evidence: String(result.output ?? JSON.stringify(result)) };
    }
    case "vm-installer-test": {
      const iso = need(params.iso, RE.hostPath, "param iso (the installer ISO on the host)");
      const installerRev = need(params.installerRev, RE.rev, "param installerRev (awai-os commit of the installer and its VM harness)");
      const [width, height] = need(params.size ?? "1280x720", /^\d{3,4}x\d{3,4}$/, "param size (WIDTHxHEIGHT)").split("x").map(Number);
      const vga = need(params.vga ?? (width % 8 ? "virtio-vga" : "VGA"), /^(VGA|virtio-vga)$/, "param vga");
      const actions = need(params.actions ?? "wait:60 shot:boot.png", /^[^\n\r]{1,4000}$/, "param actions").split(" ");
      for (const token of actions) if (!QMP_TOKEN.test(token)) throw new FleetError("INVALID_ARGUMENT", `param actions: ${token} is not a qmp.py token`);
      const tree = (ctx.installerTree ?? gitInstallerTree)(installerRev);
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(String(op.operationId), VM_INSTALLER_STEP, "root", {
        ramMiB: Number(need(params.ramMiB ?? "8192", /^(8192|24576)$/, "param ramMiB")),
        tree: tree.toString("base64"), treeSha256: sha256(tree), iso, width, height, vga, actions,
        overlay: need(params.overlay ?? "no", /^(yes|no)$/, "param overlay") === "yes", compare: need(params.compare ?? "no", /^(yes|no)$/, "param compare") === "yes",
        secs: Number(need(params.secs ?? "1800", /^\d{2,5}$/, "param secs")),
      }), 4 * 3600_000);
      const checks = (result.checks ?? {}) as Record<string, boolean>;
      const summary = `${width}x${height}: ` + Object.entries(checks).map(([k, v]) => `${k} ${v ? "ok" : "FAILED"}`).join(", ");
      return { ok: Boolean(result.ok), summary: (result.error ? `${result.error}; ` : "") + summary, evidence: String(result.output ?? JSON.stringify(result)) };
    }
    case "network-check": {
      const unit = unitOf(ctx.writer, unitId!);
      const mac = need(String(unit.wiredMac ?? ""), RE.mac, "the unit's wiredMac");
      const result = ctx.runner(NET_PROGRAM, { mac, subnets: FLEET_SUBNETS, unitId }, 10 * 60_000);
      if (!result.ok) return { ok: false, summary: `refused on host: ${result.error} ${JSON.stringify(result.problems ?? [])}`, evidence: JSON.stringify(result) };
      const typed = typedRow(result, "fleetUnit", { unitId });
      const state = String(typed.networkState);
      await act(ctx.writer, "update-fleet-unit", { unitId, networkState: state, networkCheckedAt: new Date().toISOString(),
        ...(typed.lanAddress ? { lanAddress: String(typed.lanAddress) } : {}), adbEndpoint: String(typed.adbEndpoint ?? ""), updatedAt: new Date().toISOString() });
      return { ok: Boolean(result.ok), summary: `${state}${result.address ? ` at ${result.address}` : ""}; open tcp ${JSON.stringify(result.openPorts ?? [])}`, evidence: JSON.stringify(result) };
    }
    default:
      if ((BUILDER_OPERATION_KINDS as readonly string[]).includes(String(op.kind))) {
        return executeBuilder(op.kind as BuilderKind, String(op.operationId), params, {
          need, opt,
          fail: (code, msg) => { throw new FleetError(code, msg); },
          runHosted: (id, program, user, input, timeoutMs) => ctx.runner(HOSTED_PROGRAM, hostedInput(id, program, user, input), timeoutMs),
          loadFiles: ctx.loadFiles,
        });
      }
      throw new FleetError("UNKNOWN_KIND", String(op.kind));
  }
}

/**
 * A PXE operation that changes a device's next boot runs only for a DeviceActionRun of device-ops.mts that was
 * admitted for VALIDATE_AND_EXECUTE (decision allow-execute, state executing) and planned exactly this operation.
 */
function deviceActionRefusal(ctx: RunContext, operationId: string): void {
  if (!ctx.deviceActionRunId) {
    throw new FleetError("DEVICE_ACTION_REQUIRED", "this operation changes a device's next boot: run it through device-ops.mts (validate, then execute)");
  }
  const run = ctx.writer.journal.objects().get("DeviceActionRun")?.get(ctx.deviceActionRunId);
  if (!run) throw new FleetError("DEVICE_ACTION_REQUIRED", `DeviceActionRun ${ctx.deviceActionRunId} is not recorded`);
  if (run.decision !== "allow-execute" || run.mode !== "VALIDATE_AND_EXECUTE" || run.state !== "executing" || run.fleetOperationId !== operationId) {
    throw new FleetError("DEVICE_ACTION_REQUIRED", `DeviceActionRun ${ctx.deviceActionRunId} does not admit ${operationId}`);
  }
}

/** admitted -> running -> done|failed, under a gate admission. A refusal before admission moves it to refused. */
export async function runOperation(ctx: RunContext, operationId: string, approvalRef: string) {
  need(approvalRef, RE.text, "--approval");
  const op = ctx.writer.journal.objects().get("FleetOperation")?.get(operationId);
  if (!op) throw new FleetError("NOT_FOUND", `FleetOperation ${operationId}`);
  if (op.state !== "planned") throw new FleetError("NOT_PLANNED", `${operationId} is ${op.state}`);
  if ((DEVICE_GUARDED_KINDS as readonly string[]).includes(String(op.kind))) deviceActionRefusal(ctx, operationId);
  if (ctx.dryRun) return { operationId, state: "planned", summary: `dry run: would admit and run ${op.kind}` };
  if (!ctx.gate) throw new FleetError("GATE_REQUIRED", "run needs --gate (bot-execution gate.mts)");
  let admission: { admissionId: string; leaseId?: string };
  try {
    // The gate judges local folders: the target is the journal the run writes; the host side is named in verify.
    admission = ctx.gate.admit(ctx.writer.journal.file, `fleet-ops show FleetOperation ${operationId} (${op.kind} on ${process.env.AWAI_FLEET_HOST || "gad"}:${LIVE})`,
      "restore the .bak-* copy the operation left on the host", approvalRef);
  } catch (error) {
    await transition(ctx.writer, operationId, "refused", { resultSummary: (error as Error).message.slice(0, 300) });
    throw error;
  }
  await transition(ctx.writer, operationId, "admitted", { approvalRef, gateAdmissionId: admission.admissionId });
  await transition(ctx.writer, operationId, "running");
  let result: { summary: string; evidence: string; ok: boolean };
  try {
    result = await execute(ctx, { ...op, operationId, approvalRef });
  } catch (error) {
    result = { ok: false, summary: (error as Error).message.slice(0, 300), evidence: (error as Error).message };
  }
  const evidenceSha256 = sha256(result.evidence);
  const receipt = ctx.gate.receipt(admission.admissionId, result.ok ? "verified" : "failed", `sha256:${evidenceSha256}`, admission.leaseId);
  await transition(ctx.writer, operationId, result.ok ? "done" : "failed", { resultSummary: result.summary.slice(0, 1000), evidenceSha256, gateReceiptId: receipt });
  return { operationId, state: result.ok ? "done" : "failed", summary: result.summary,
    ...(op.kind === "vm-installer-test" ? { installerLog: result.evidence, evidenceSha256 } : {}) };
}

// ----------------------------------------------------------------------------------------------------- CLI

function parseArgs(argv: string[]) {
  const flags: Record<string, string> = {};
  const params: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") flags["dry-run"] = "1";
    else if (arg === "--param") {
      const [k, ...v] = (argv[++i] ?? "").split("=");
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(k) || !v.length) throw new FleetError("INVALID_ARGUMENT", "--param key=value");
      params[k] = v.join("=");
    } else if (arg.startsWith("--")) flags[arg.slice(2)] = argv[++i] ?? "";
    else positional.push(arg);
  }
  return { flags, params, positional };
}

const UNIT_FIELDS: Array<[string, string, RegExp]> = [
  ["fleet", "fleetId", RE.id], ["smbios-uuid", "smbiosUuid", /^[0-9A-Fa-f-]{36}$/], ["disk-eui", "diskEui", /^[A-Za-z0-9.:_-]{1,80}$/],
  ["disk-model", "diskModel", RE.text], ["lan", "lanAddress", /^[0-9./]{7,18}$/], ["pxe-address", "pxeAddress", RE.ipv4],
  ["keys", "secureBootKeys", /^(setup-mode|product-v1|product-v1\+db-v2|other)$/], ["pxe-state", "pxeState", /^(none|enroll|dbappend|installrc|relocate|ignore)$/],
  ["boot-order", "bootOrder", RE.text], ["notes", "notes", RE.text], ["image", "installedImageId", RE.id],
];

export async function main(argv: string[], deps: { writer?: Writer; runner?: HostRunner; gate?: Gate } = {}) {
  const [command, ...rest] = argv;
  const { flags, params, positional } = parseArgs(rest);
  const historyDir = flags.history ?? process.env.AWAI_FLEET_HISTORY;
  const writer = deps.writer ?? { journal: new Journal(need(historyDir, /^\/.+/, "--history or AWAI_FLEET_HISTORY (absolute path)")), mirror: osdkMirror };
  if (!deps.writer && process.env.YATAVERSE_OSDK_URL) console.error(`[fleet-ops] ${describeRoute(await osdkRoute(ONTOLOGY))}`);
  const now = new Date().toISOString();
  const unitFields = () => Object.fromEntries(UNIT_FIELDS.filter(([flag]) => flags[flag] !== undefined).map(([flag, prop, re]) => [prop, need(flags[flag], re, `--${flag}`)]));
  switch (command) {
    case "register-unit":
      return act(writer, "register-fleet-unit", { unitId: need(flags.unit, RE.id, "--unit"), wiredMac: need(flags.mac, RE.mac, "--mac"), ...unitFields(), updatedAt: now });
    case "update-unit":
      return act(writer, "update-fleet-unit", { unitId: need(flags.unit, RE.id, "--unit"), ...(flags.mac ? { wiredMac: need(flags.mac, RE.mac, "--mac") } : {}), ...unitFields(), updatedAt: now });
    case "record-artifact":
      return act(writer, "record-efi-artifact", {
        artifactId: need(flags.artifact, RE.id, "--artifact"), displayName: need(flags.name, RE.text, "--name"),
        kind: need(flags.kind, /^(gbl|installer|key-enroll|db-append|esp-recovery|other)$/, "--kind"),
        unsignedSha256: need(flags["unsigned-sha256"], RE.sha256, "--unsigned-sha256"),
        unsignedBytes: flags["unsigned-bytes"] ? Number(need(flags["unsigned-bytes"], /^\d+$/, "--unsigned-bytes")) : undefined,
        signerKey: "none", sourceRef: opt(flags.source, RE.text, "--source"), buildRunId: opt(flags["build-run"], RE.text, "--build-run"),
        issueKey: opt(flags.issue, /^[A-Z]+-\d+$/, "--issue"), notes: opt(flags.notes, RE.text, "--notes"),
      });
    case "record-signing":
      return act(writer, "record-efi-signing", {
        artifactId: need(flags.artifact, RE.id, "--artifact"), signedSha256: need(flags["signed-sha256"], RE.sha256, "--signed-sha256"),
        signerKey: need(flags["signer-key"], /^(db-v1|db-v2|pk|kek|vm-only)$/, "--signer-key"),
        approvalRef: need(flags.approval, /^(?!op:\/\/)[^\n\r]{1,500}$/, "--approval (a reference, never a vault path)"), signedAt: flags["signed-at"] ?? now,
      });
    case "record-image":
      return act(writer, "record-factory-image", {
        imageId: need(flags.image, RE.id, "--image"), release: need(flags.release, RE.text, "--release"),
        rawSha256: need(flags["raw-sha256"], RE.sha256, "--raw-sha256"), rawBytes: Number(need(flags["raw-bytes"], /^\d+$/, "--raw-bytes")),
        zstSha256: opt(flags["zst-sha256"], RE.sha256, "--zst-sha256"), zstBytes: flags["zst-bytes"] ? Number(need(flags["zst-bytes"], /^\d+$/, "--zst-bytes")) : undefined,
        gblArtifactId: need(flags.gbl, RE.id, "--gbl"), composedAt: flags["composed-at"] ?? now, sourceRef: opt(flags.source, RE.text, "--source"),
        issueKey: opt(flags.issue, /^[A-Z]+-\d+$/, "--issue"),
      });
    case "plan": {
      const kind = need(flags.kind, new RegExp(`^(${FLEET_OPERATION_KINDS.join("|")})$`), "--kind");
      if (!UNITLESS_KINDS.has(kind)) need(flags.unit, RE.id, "--unit");
      const operationId = `op-${now.slice(0, 10)}-${randomUUID().slice(0, 8)}`;
      await act(writer, "plan-fleet-operation", {
        operationId, kind, unitId: opt(flags.unit, RE.id, "--unit"), artifactId: opt(flags.artifact, RE.id, "--artifact"),
        imageId: opt(flags.image, RE.id, "--image"), parametersJson: JSON.stringify(params), state: "planned", lastTransitionSeq: 0,
        requestedBy: opt(flags.by, RE.text, "--by") ?? "fleet-ops", createdAt: now, updatedAt: now, issueKey: opt(flags.issue, /^[A-Z]+-\d+$/, "--issue"),
      });
      return operationId;
    }
    case "run": {
      const gatePath = flags.gate ?? process.env.AWAI_FLEET_GATE;
      return runOperation({ writer, runner: deps.runner ?? sshRunner(), gate: deps.gate ?? (gatePath ? gateCli(gatePath) : undefined), dryRun: Boolean(flags["dry-run"]),
        deviceActionRunId: opt(flags["device-action-run"], RE.id, "--device-action-run") },
        need(flags.operation, /^op-[0-9-]+-[0-9a-f]{8}$/, "--operation"), need(flags.approval, RE.text, "--approval"));
    }
    case "record-boot": {
      const subject = need(flags.subject, /^(unit|vm)$/, "--subject");
      const lines = readFileSync(need(flags.serial, /^.+$/, "--serial"), "utf8").replace(/\r/g, "").split("\n");
      const bootIndex = Number(need(flags["boot-index"], /^\d{1,3}$/, "--boot-index"));
      const owner = subject === "unit" ? need(flags.unit, RE.id, "--unit") : need(flags["vm-run"], RE.text, "--vm-run");
      if (subject === "unit") unitOf(writer, owner);
      return act(writer, "record-boot-observation", {
        observationId: `${owner}.${now}.boot${bootIndex}`, subject, unitId: subject === "unit" ? owner : undefined, vmRun: subject === "vm" ? owner : undefined,
        bootIndex, bootPath: need(flags["boot-path"], /^[a-z0-9,-]{1,80}$/, "--boot-path"), gblArtifactId: opt(flags.gbl, RE.id, "--gbl"),
        imageId: opt(flags.image, RE.id, "--image"), source: subject === "unit" ? "unit-console" : "vm-serial", evidenceRef: path.basename(flags.serial),
        evidenceSha256: sha256(lines.join("\n")), observedAt: now, issueKey: opt(flags.issue, /^[A-Z]+-\d+$/, "--issue"), ...parseBoot(lines),
      });
    }
    case "escalate": {
      const unitId = need(flags.unit, RE.id, "--unit");
      const unit = unitOf(writer, unitId);
      const tried = need(flags.tried, RE.text, "--tried"), question = need(flags.question, RE.text, "--question");
      const refusal = escalationRefusal(unit, tried);
      if (refusal) throw new FleetError("ESCALATION_REFUSED", refusal);
      await act(writer, "update-fleet-unit", { unitId, escalation: `${question} | tried: ${tried}`.slice(0, 500), escalatedAt: now, updatedAt: now });
      return `ask the owner: ${question}`;
    }
    case "show": {
      const objects = writer.journal.objects();
      const types = positional.length ? positional : [...objects.keys()];
      return Object.fromEntries(types.map((type) => [type, [...(objects.get(type)?.values() ?? [])]]));
    }
    default:
      throw new FleetError("USAGE", "see the header of fleet-ops.mts");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (out) => {
      console.log(typeof out === "string" ? out : JSON.stringify(out, null, 2));
      if (typeof out === "string" && out.startsWith("osdk:") && out !== "osdk:applied") process.exitCode = 4;
    },
    (error) => {
      console.error(error instanceof FleetError ? error.message : error);
      process.exitCode = error instanceof FleetError && error.code === "USAGE" ? 64 : 2;
    },
  );
}
