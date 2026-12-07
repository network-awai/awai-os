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
//   run             --operation ID --approval REF [--gate PATH/gate.mts] [--dry-run]
//   record-boot     --subject unit|vm (--unit ID | --vm-run R) --boot-index N --boot-path P --serial FILE
//                   [--gbl ARTIFACT] [--image ID] [--issue KEY]
//   show            [FleetUnit|EfiArtifact|FactoryImage|FleetOperation|...]   the journal's current objects
//
// Operation kinds and what `run` does on the factory host (ssh alias AWAI_FLEET_HOST, default "gad"), with
// fixed scripts and validated arguments only:
//   arm-pxe-install    the unit's existing PXE hosts line -> "<mac>,set:installrc,<address>", dnsmasq re-reads it
//   disarm-pxe         the same line -> "<mac>,ignore" (the unit then boots from its disk)
//   approve-wipe       param diskGuid (and decision): adds the approval only when the fleet server's own probe of
//                      the unit read exactly that disk GUID
//   sync-install-steps copies the unit's fleet-server events as FleetInstallStep rows
//   vm-boot-test       params raw, cert, sequence, label: vm-gbl-bootorder.sh on the host, one BootObservation per boot
// Signing is not an operation. sign-efi.py signs under the owner's 1Password approval; record-signing records it.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyActionChecked, describeRoute, osdkRoute, summarizeOutcome } from "./osdk-client.mts";

export const ONTOLOGY = "awai-7735hs-fleet";

// The same values as ontology.mts, which only @osdk/maker can load; fleet-ops.test.mts checks that they agree.
export const FLEET_OPERATION_KINDS = ["arm-pxe-install", "disarm-pxe", "approve-wipe", "sync-install-steps", "vm-boot-test", "network-check"] as const;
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
  sequence: /^(disk|pxe)( (disk|pxe)){0,7}$/,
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
};
const CREATES = new Set(["register-fleet-unit", "record-efi-artifact", "record-factory-image", "plan-fleet-operation",
  "apply-fleet-operation-transition", "record-fleet-install-step", "record-boot-observation"]);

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
  const [type, key] = PRIMARY[action];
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
const MODIFY_KEY: Record<string, string> = { "update-fleet-unit": "unitId", "record-efi-signing": "artifactId" };

/** The journal's parameters as the ontology's action expects them. */
export function osdkParams(action: string, params: Record<string, unknown>): Record<string, unknown> {
  const key = MODIFY_KEY[action];
  if (!key) return params;
  const { [key]: id, ...rest } = params;
  return { objectToModifyParameter: id, ...rest };
}

export async function osdkMirror(action: string, params: Record<string, unknown>): Promise<string> {
  const route = await osdkRoute(ONTOLOGY);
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

export const sshRunner = (host = process.env.AWAI_FLEET_HOST || "gad"): HostRunner => (program, input, timeoutMs) => {
  const stdout = execFileSync("ssh", ["-o", "BatchMode=yes", host, ["python3", "-I", "-c", program].map(shellQuote).join(" ")],
    { input: JSON.stringify(input), encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const last = stdout.trim().split("\n").pop() ?? "";
  return JSON.parse(last) as Record<string, unknown>;
};

/** The fleet's live state on the factory host (AWAI-4316). */
export const LIVE = "/home/gad/github/workspaces/claude/awai-4316-fleet/live";
export const PXE_HOSTS = "/srv/awai-fleet-pxe/pxe.hosts";

/** Rewrite one existing PXE hosts line and make the fleet dnsmasq re-read it. Refuses anything else. */
export const PXE_PROGRAM = String.raw`
import json, os, re, shutil, signal, sys, time
a = json.load(sys.stdin)
hosts, mac, line = a["hosts"], a["mac"], a["line"]
assert re.fullmatch(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}", mac)
assert re.fullmatch(re.escape(mac) + r"(,set:installrc,(\d{1,3}\.){3}\d{1,3}|,ignore)", line)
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
print(json.dumps({"ok": True, "before": before, "after": line, "dnsmasqPid": pids[0]}))
`;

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
export const EVENTS_PROGRAM = String.raw`
import json, os, sys
a = json.load(sys.stdin)
out = []
for line in open(os.path.join(a["live"], "state", "events.jsonl")):
    try: e = json.loads(line)
    except ValueError: continue
    if e.get("unit") == a["unit"]: out.append({"step": e.get("step"), "sender": e.get("sender"), "time": e.get("time")})
print(json.dumps({"ok": True, "events": out}))
`;

/** Run vm-gbl-bootorder.sh (sent on stdin) in a transient unit and return its output. */
export const VM_PROGRAM = String.raw`
import json, os, re, subprocess, sys
a = json.load(sys.stdin)
for k in ("raw", "cert", "workdir"):
    assert re.fullmatch(r"/home/gad/github/workspaces/[A-Za-z0-9._/-]+", a[k]) and ".." not in a[k]
assert re.fullmatch(r"(disk|pxe)( (disk|pxe)){0,7}", a["sequence"]) and re.fullmatch(r"[a-z0-9-]{1,32}", a["label"])
assert re.fullmatch(r"[a-z0-9-]{1,64}", a["unit"])
os.makedirs(a["workdir"], exist_ok=True)
script = os.path.join(a["workdir"], "vm-gbl-bootorder.sh")
open(script, "w").write(a["script"])
log = os.path.join(a["workdir"], a["label"] + ".log")
cmd = ["systemd-run", "--unit=" + a["unit"], "--collect", "--wait", "--quiet", "--property=WorkingDirectory=" + a["workdir"],
       "--setenv=SECS=" + str(int(a["secs"])), "bash", "-c", 'bash "$0" "$1" "$2" "$3" "$4" > "$5" 2>&1',
       script, a["raw"], a["cert"], a["label"], a["sequence"], log]
rc = subprocess.run(cmd).returncode
print(json.dumps({"ok": rc == 0, "rc": rc, "log": log, "output": open(log).read() if os.path.exists(log) else ""}))
`;

/** Find a unit on the factory LAN by its wired MAC and list what answers: ping sweep, ARP, all TCP ports, adb mDNS. Read-only. */
export const NET_PROGRAM = String.raw`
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
print(json.dumps({"ok": True, "address": address, "openPorts": ports, "adbServices": [" ".join(x) for x in adb], "adbEndpoint": endpoint, "state": state}))
`;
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

/** Split vm-gbl-bootorder.sh output ("== N-kind" headers) into boots. */
export function splitVmBoots(output: string): ParsedBoot[] {
  const boots: ParsedBoot[] = [];
  for (const line of output.split("\n")) {
    const header = /^== (\d+)-(disk|pxe)$/.exec(line.trim());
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
  const summary = refusal ? `refused ${refusal}` : kernelHandoff ? `kernel handoff, AVB ${avbColor || "unknown"}` : "no GBL outcome";
  return {
    summary: tpmCommissioned ? `commissioned; ${summary}` : summary,
    refusal, avbColor, kernelHandoff, tpmCommissioned, providersRegistered,
    pcr4Sha256: pick(/AWAI_EFI_TPM2_PCR4_SHA256=([0-9a-f]{64})/),
    pcr7Sha256: pick(/AWAI_EFI_TPM2_PCR7_SHA256=([0-9a-f]{64})/),
    pcr13Sha256: pick(/AWAI_EFI_TPM2_PCR13_SHA256=([0-9a-f]{64})/),
  };
}

// --------------------------------------------------------------------------------------------- operations

export type RunContext = { writer: Writer; runner: HostRunner; gate?: Gate; dryRun?: boolean; vmScript?: string };
export type Gate = { admit: (target: string, verify: string, onFailure: string, authority: string) => { admissionId: string; leaseId?: string };
  receipt: (admissionId: string, outcome: "verified" | "failed", readback: string, leaseId?: string) => string | undefined };

export function gateCli(gatePath: string): Gate {
  const node = (args: string[]) => execFileSync(process.execPath, [gatePath, ...args], { encoding: "utf8", cwd: path.dirname(gatePath), timeout: 120_000 });
  return {
    admit(target, verify, onFailure, authority) {
      let out: string;
      try {
        // A worker has no standing grant: the run's approval reference is its authority basis.
        out = node(["admit", "--actor", "fleet-ops", "--actor-type", "worker", "--authority", authority, "--op", "process-spawn", "--target", target,
          "--verify", verify, "--on-failure", onFailure, "--record", "--lease"]);
      } catch (error) {
        throw new FleetError("GATE_REFUSED", String((error as { stdout?: string }).stdout ?? (error as Error).message).split("\n")[0]);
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

/** Execute one admitted kind. Returns a one-line summary and the evidence text that is hashed. */
async function execute(ctx: RunContext, op: Record<string, unknown>): Promise<{ summary: string; evidence: string; ok: boolean }> {
  const params = JSON.parse(String(op.parametersJson ?? "{}")) as Record<string, string>;
  const unitId = op.unitId ? need(String(op.unitId), RE.id, "unitId") : undefined;
  switch (op.kind) {
    case "arm-pxe-install":
    case "disarm-pxe": {
      const unit = unitOf(ctx.writer, unitId!);
      const mac = need(String(unit.wiredMac ?? ""), RE.mac, "the unit's wiredMac");
      const line = op.kind === "disarm-pxe" ? `${mac},ignore` : `${mac},set:installrc,${need(String(unit.pxeAddress ?? ""), RE.ipv4, "the unit's pxeAddress")}`;
      const result = ctx.runner(PXE_PROGRAM, { hosts: PXE_HOSTS, mac, line }, 60_000);
      if (result.ok) await act(ctx.writer, "update-fleet-unit", { unitId, pxeState: op.kind === "disarm-pxe" ? "ignore" : "installrc", updatedAt: new Date().toISOString() });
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
      const result = ctx.runner(EVENTS_PROGRAM, { live: LIVE, unit: unitId }, 60_000);
      const events = (result.events ?? []) as Array<{ step: string; sender: string; time: string }>;
      const known = ctx.writer.journal.objects().get("FleetInstallStep") ?? new Map();
      let added = 0;
      for (const event of events) {
        const stepId = `${unitId}.${sha256(`${event.time}|${event.step}|${event.sender}`).slice(0, 16)}`;
        if (known.has(stepId)) continue;
        await act(ctx.writer, "record-fleet-install-step", { stepId, unitId, step: String(event.step).slice(0, 200), sender: event.sender,
          at: new Date(String(event.time).replace(/([+-]\d\d)(\d\d)$/, "$1:$2")).toISOString(), operationId: op.operationId });
        added += 1;
      }
      return { ok: true, summary: `${events.length} events, ${added} new`, evidence: JSON.stringify(events) };
    }
    case "vm-boot-test": {
      const raw = need(params.raw, RE.hostPath, "param raw"), cert = need(params.cert, RE.hostPath, "param cert");
      const sequence = need(params.sequence ?? "pxe disk", RE.sequence, "param sequence"), label = need(params.label ?? "fleetops", RE.label, "param label");
      const script = ctx.vmScript ?? readFileSync(path.join(HERE, "..", "vm-gbl-bootorder.sh"), "utf8");
      const runId = `${String(op.operationId)}`;
      const result = ctx.runner(VM_PROGRAM, { raw, cert, sequence, label, script, secs: Number(params.secs ?? 420),
        workdir: `/home/gad/github/workspaces/claude/awai-fleet-ops/${runId}`, unit: `awai-fleet-op-${sha256(runId).slice(0, 12)}` }, 4 * 3600_000);
      const output = String(result.output ?? "");
      const boots = splitVmBoots(output);
      const kinds = sequence.split(" ");
      for (const boot of boots) {
        const parsed = parseBoot(boot.lines);
        await act(ctx.writer, "record-boot-observation", {
          observationId: `${runId}.boot${boot.bootIndex}`, subject: "vm", vmRun: runId, bootIndex: boot.bootIndex,
          bootPath: boot.bootKind === "pxe" ? "pxe-ipv4,pxe-ipv6,disk" : "disk", gblArtifactId: op.artifactId, imageId: op.imageId,
          source: "vm-serial", evidenceRef: String(result.log ?? ""), evidenceSha256: sha256(boot.lines.join("\n")),
          observedAt: new Date().toISOString(), operationId: op.operationId, issueKey: op.issueKey, ...parsed,
        });
      }
      const complete = boots.length === kinds.length;
      return { ok: Boolean(result.ok) && complete, summary: boots.map((b) => `${b.bootIndex}-${b.bootKind}: ${parseBoot(b.lines).summary}`).join("; ") || "no boots", evidence: output };
    }
    case "network-check": {
      const unit = unitOf(ctx.writer, unitId!);
      const mac = need(String(unit.wiredMac ?? ""), RE.mac, "the unit's wiredMac");
      const result = ctx.runner(NET_PROGRAM, { mac, subnets: FLEET_SUBNETS }, 10 * 60_000);
      const state = String(result.state ?? "unreachable");
      await act(ctx.writer, "update-fleet-unit", { unitId, networkState: state, networkCheckedAt: new Date().toISOString(),
        ...(result.address ? { lanAddress: String(result.address) } : {}), adbEndpoint: result.adbEndpoint ? String(result.adbEndpoint) : "", updatedAt: new Date().toISOString() });
      return { ok: Boolean(result.ok), summary: `${state}${result.address ? ` at ${result.address}` : ""}; open tcp ${JSON.stringify(result.openPorts ?? [])}`, evidence: JSON.stringify(result) };
    }
    default:
      throw new FleetError("UNKNOWN_KIND", String(op.kind));
  }
}

/** admitted -> running -> done|failed, under a gate admission. A refusal before admission moves it to refused. */
export async function runOperation(ctx: RunContext, operationId: string, approvalRef: string) {
  need(approvalRef, RE.text, "--approval");
  const op = ctx.writer.journal.objects().get("FleetOperation")?.get(operationId);
  if (!op) throw new FleetError("NOT_FOUND", `FleetOperation ${operationId}`);
  if (op.state !== "planned") throw new FleetError("NOT_PLANNED", `${operationId} is ${op.state}`);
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
    result = await execute(ctx, { ...op, operationId });
  } catch (error) {
    result = { ok: false, summary: (error as Error).message.slice(0, 300), evidence: (error as Error).message };
  }
  const evidenceSha256 = sha256(result.evidence);
  const receipt = ctx.gate.receipt(admission.admissionId, result.ok ? "verified" : "failed", `sha256:${evidenceSha256}`, admission.leaseId);
  await transition(ctx.writer, operationId, result.ok ? "done" : "failed", { resultSummary: result.summary.slice(0, 1000), evidenceSha256, gateReceiptId: receipt });
  return { operationId, state: result.ok ? "done" : "failed", summary: result.summary };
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
  ["keys", "secureBootKeys", /^(setup-mode|product-v1|product-v1\+db-v2|other)$/], ["pxe-state", "pxeState", /^(none|enroll|dbappend|installrc|ignore)$/],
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
      if (kind !== "vm-boot-test") need(flags.unit, RE.id, "--unit");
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
      return runOperation({ writer, runner: deps.runner ?? sshRunner(), gate: deps.gate ?? (gatePath ? gateCli(gatePath) : undefined), dryRun: Boolean(flags["dry-run"]) },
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
