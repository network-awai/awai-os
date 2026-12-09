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
//   vm-boot-test       params raw, [cert], sequence (disk|pxe|swap), [label], [secs], [swapArtifact]; optional --artifact
//                      (vm-only signed): copies raw, puts the artifact on the copy's ESP, boots it under OVMF + swtpm
//                      once per word ("swap" puts swapArtifact there instead), removes the copy; one BootObservation per boot
//   gbl-build          --artifact NEW, params efiRev (awai-os commit), [profile, profileSha256]: sends the efi tree of
//                      efiRev, stages it into the pinned GBL (stage_pinned_gbl.py), runs check_host.py and the bazel
//                      product build as user gad, stores the EFI by SHA-256 and records the EfiArtifact
//   vm-sign            --artifact SOURCE, param as=NEW: signs SOURCE with the VM-only db key into NEW (signerKey vm-only)
//   vm-uefi-keys-test  param scenario=enroll (uki, [signed]) or append (dbUki, dbxUki, v2, v1): OVMF boots of UEFI key
//                      enrollment/append UKIs from a USB stick, each with an expected verdict (runs, refused, starts)
// Host programs are Python run as transient systemd units; none of them runs a shell (owner instruction 2026-12-09).
// Product signing is not an operation. sign-efi.py signs under the owner's 1Password approval; record-signing records it.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyActionChecked, describeRoute, osdkRoute, summarizeOutcome } from "./osdk-client.mts";

export const ONTOLOGY = "awai-7735hs-fleet";

// The same values as ontology.mts, which only @osdk/maker can load; fleet-ops.test.mts checks that they agree.
export const FLEET_OPERATION_KINDS = ["arm-pxe-install", "disarm-pxe", "approve-wipe", "sync-install-steps", "vm-boot-test", "network-check", "gbl-build", "vm-sign", "vm-uefi-keys-test"] as const;
/** Kinds that do not act on one fleet unit. */
const UNITLESS_KINDS = new Set(["vm-boot-test", "gbl-build", "vm-sign", "vm-uefi-keys-test"]);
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
  sequence: /^(disk|pxe|swap)( (disk|pxe|swap)){0,7}$/,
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

/** Where the GBL pipeline keeps its runs and its EFI files (named by SHA-256) on the factory host. */
export const OPS_ROOT = "/home/gad/github/workspaces/claude/awai-fleet-ops";
export const EFI_STORE = `${OPS_ROOT}/efi`;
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
assert re.fullmatch(r"/home/gad/github/workspaces/claude/awai-fleet-ops/op-[0-9-]+-[0-9a-f]{8}", w)
assert re.fullmatch(r"awai-fleet-op-[0-9a-f]{12}", a["unit"]) and a["user"] in ("root", "gad")
store = "/home/gad/github/workspaces/claude/awai-fleet-ops/efi"
os.makedirs(w, exist_ok=True); os.makedirs(store, exist_ok=True)
step, given, result = os.path.join(w, "step.py"), os.path.join(w, "input.json"), os.path.join(w, "result.json")
open(step, "w").write(a["program"])
json.dump(dict(a["input"], workdir=w, store=store), open(given, "w"))
if os.path.exists(result): os.remove(result)
cmd = ["systemd-run", "--unit=" + a["unit"], "--collect", "--wait", "--quiet", "--property=WorkingDirectory=" + w]
if a["user"] == "gad":
    user = pwd.getpwnam("gad")
    for top in (w, store):
        os.chown(top, user.pw_uid, user.pw_gid)
    for root, dirs, files in os.walk(w):
        for name in dirs + files: os.lchown(os.path.join(root, name), user.pw_uid, user.pw_gid)
    cmd += ["--uid=gad", "--gid=gad", "--setenv=HOME=/home/gad", "--setenv=PATH=/home/gad/.cargo/bin:/usr/local/bin:/usr/bin:/bin"]
done = subprocess.run(cmd + ["/usr/bin/python3", "-I", step, given, result], capture_output=True, text=True)
out = json.load(open(result)) if os.path.exists(result) else {"ok": False, "error": "the step wrote no result", "stderr": done.stderr[-2000:]}
out["unitRc"] = done.returncode
print(json.dumps(out))
`;

/** gbl-build step (as gad): unpack the efi tree, clone and stage the pinned GBL, host checks, bazel product build. */
export const GBL_BUILD_STEP = String.raw`
import base64, hashlib, io, json, os, shutil, subprocess, sys, tarfile
a = json.load(open(sys.argv[1])); result = sys.argv[2]
w, store = a["workdir"], a["store"]
PIN = "f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5"
AGENT = "/home/gad/github/workspaces/codex/awai-3064-mainline-real-build/.agent-output"
LAB = AGENT + "/awai-3612-gbl-commission.MLJHfpBE/pinned-gbl"
SRC = AGENT + "/awai-3612-gbl-native.weqSMvcy/source"
OUTPUT_BASE = "/home/gad/github/workspaces/claude/awai-4327-gbl/bazel-out-base"
RUSTC = "/home/gad/.cargo/bin/rustc"
steps = []
def finish(out):
    out["steps"] = steps; json.dump(out, open(result, "w")); sys.exit(0)
def run(name, argv, cwd=None, timeout=3600):
    p = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    steps.append({"step": name, "rc": p.returncode, "tail": (p.stdout + p.stderr)[-2000:]})
    if p.returncode: finish({"ok": False, "error": name + " failed"})
    return p.stdout
tree = base64.b64decode(a["tree"])
if hashlib.sha256(tree).hexdigest() != a["treeSha256"]: finish({"ok": False, "error": "tree digest mismatch"})
src = os.path.join(w, "src"); shutil.rmtree(src, ignore_errors=True)
with tarfile.open(fileobj=io.BytesIO(tree)) as archive: archive.extractall(src, filter="data")
efi = os.path.join(src, "android", "desktop", "mainline-generic", "efi")
if not os.path.exists(os.path.join(efi, "stage_pinned_gbl.py")): finish({"ok": False, "error": "efiRev predates stage_pinned_gbl.py (AWAI-4373)"})
gbl = os.path.join(w, "gbl"); shutil.rmtree(gbl, ignore_errors=True)
run("clone", ["git", "clone", "-q", "--shared", "--no-checkout", LAB, gbl])
run("checkout", ["git", "-C", gbl, "-c", "advice.detachedHead=false", "checkout", "-q", "--detach", PIN])
profile = [a["profile"], a["profileSha256"]] if a.get("profile") else []
backend = json.loads(run("stage", [sys.executable, "-I", os.path.join(efi, "stage_pinned_gbl.py"), gbl, *profile, "--json"]).strip().splitlines()[-1])
run("host-check", [sys.executable, "-I", os.path.join(efi, "check_host.py"), gbl, RUSTC, os.path.join(w, "host-out"), "--json"])
# tools/bazel in the GBL source is a wrapper that runs bazel.py with the bundled interpreter; call them directly.
run("bazel", [SRC + "/prebuilts/build-tools/linux_musl-x86/bin/py3-cmd", SRC + "/bootable/libbootloader/gbl/bazel.py",
              "--output_base=" + OUTPUT_BASE, "build", "--jobs=8", "--lockfile_mode=off", "--symlink_prefix=" + w + "/bazel-",
              "--override_module=gbl=" + gbl + "/gbl", "@gbl//efi:x86_64_prod"], cwd=SRC, timeout=4 * 3600)
data = open(os.path.join(w, "bazel-bin", "external", "gbl+", "efi", "gbl_x86_64_prod.efi"), "rb").read()
digest = hashlib.sha256(data).hexdigest()
target = os.path.join(store, digest + ".efi")
open(target + ".tmp", "wb").write(data); os.replace(target + ".tmp", target)
finish({"ok": True, "unsignedSha256": digest, "unsignedBytes": len(data), "backendMode": backend["mode"], "backendSha256": backend["backendSha256"], "path": target})
`;

/** vm-sign step (as root): sign a stored EFI with the VM-only db key, verify it and store the result. */
export const VM_SIGN_STEP = String.raw`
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
finish({"ok": True, "signedSha256": digest, "signedBytes": len(data)})
`;

/**
 * vm-boot-test step (as root): OVMF with Secure Boot enforced (VM-only PK/KEK and the given db certificate), a fresh
 * swtpm, and a sparse copy of the raw image, booted once per word of the sequence (AWAI-4327):
 *   disk  the NVMe is the only boot option
 *   pxe   a virtio-net PXE option comes first on a restricted network with no boot file, as the 7735HS's shipped order
 *   swap  no boot: the swap EFI replaces EFI/BOOT/BOOTX64.EFI and AWAI-NVME-V4.EFI on the copy's ESP
 * Prints "== N-kind", the GBL/AVB/kernel lines and GBL_STARTS per boot; the copy is always removed.
 */
export const VM_STEP = String.raw`
import hashlib, json, os, re, subprocess, sys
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
def place(digest):
    data = open(os.path.join(a["store"], digest + ".efi"), "rb").read()
    assert hashlib.sha256(data).hexdigest() == digest, "store file digest"
    loop = run(["losetup", "-P", "--show", "-f", "disk.raw"]).strip()
    os.makedirs("esp", exist_ok=True)
    try:
        run(["mount", loop + "p1", "esp"])
        try:
            for name in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI"):
                target = os.path.join("esp", "EFI", "BOOT", name)
                assert os.path.exists(target), "the image has no " + name
                open(target, "wb").write(data)
            os.sync()
            placed = [hashlib.sha256(open(os.path.join("esp", "EFI", "BOOT", n), "rb").read()).hexdigest() for n in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI")]
        finally:
            run(["umount", "esp"])
    finally:
        run(["losetup", "-d", loop])
    assert placed == [digest, digest], "ESP readback"
    lines.append("ESP_EFI_SHA256=" + digest)
ok, error = True, None
try:
    run(["openssl", "req", "-new", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "2", "-subj", "/CN=vm-only-pk/", "-keyout", "k.key", "-out", "k.crt"])
    owner = "1cb716c7-5bd2-4c57-893e-90c1432038ec"
    run([ENROLL + "/usr/bin/virt-fw-vars", "--input", "/usr/share/OVMF/OVMF_VARS_4M.fd", "--output", "vars.fd",
         "--set-pk", owner, "k.crt", "--add-kek", owner, "k.crt", "--add-db", owner, a["cert"], "--secure-boot"])
    run(["cp", "--sparse=always", a["raw"], "disk.raw"])
    if a.get("efi"): place(a["efi"])
    os.makedirs("tpm", exist_ok=True)
    for n, kind in enumerate(a["sequence"].split(), 1):
        name = "%d-%s" % (n, kind)
        if kind == "swap":
            lines.append("== " + name); place(a["swapEfi"]); continue
        net = [] if kind == "disk" else ["-netdev", "user,id=n0,restrict=on", "-device", "virtio-net-pci,netdev=n0,bootindex=0"]
        run(["swtpm", "socket", "--tpm2", "--tpmstate", "dir=tpm", "--ctrl", "type=unixio,path=tpm.sock", "--pid", "file=tpm.pid", "--daemon"])
        serial = "serial-" + name + ".log"
        qemu = ["qemu-system-x86_64", "-nodefaults", "-machine", "q35,accel=kvm,smm=on", "-cpu", "host", "-smp", "4", "-m", "6144",
                "-global", "driver=cfi.pflash01,property=secure,value=on",
                "-drive", "if=pflash,format=raw,unit=0,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd",
                "-drive", "if=pflash,format=raw,unit=1,file=vars.fd",
                "-smbios", "type=1,uuid=E17C4588-8669-66FC-1CAF-0C47A9609CBF",
                "-drive", "if=none,id=disk,format=raw,file=disk.raw",
                "-device", "nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=1",
                "-device", "nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d619cbf", *net,
                "-object", "rng-random,id=rnd,filename=/dev/urandom", "-device", "virtio-rng-pci,rng=rnd", "-device", "virtio-vga",
                "-chardev", "socket,id=ctpm,path=tpm.sock", "-tpmdev", "emulator,id=tpm0,chardev=ctpm", "-device", "tpm-tis,tpmdev=tpm0",
                "-display", "none", "-no-reboot", "-serial", "file:" + serial]
        with open("qemu-" + name + ".log", "w") as log:
            try: subprocess.run(qemu, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=int(a["secs"]))
            except subprocess.TimeoutExpired: pass
        subprocess.run(["swtpm_ioctl", "--unix", "tpm.sock", "-s"], env=env, capture_output=True)
        text = open(serial, "rb").read().decode("utf-8", "replace").replace("\r", "") if os.path.exists(serial) else ""
        lines.append("== " + name)
        lines.extend(line[:150] for line in text.split("\n") if MARKERS.search(line))
        lines.append("GBL_STARTS=%d" % text.count("Generic Bootloader (GBL)"))
except (subprocess.CalledProcessError, AssertionError, OSError) as failure:
    ok, error = False, (str(failure) + " " + str(getattr(failure, "stderr", "") or ""))[-2000:]
finally:
    if os.path.exists("disk.raw"): os.remove("disk.raw")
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

/** Program, input, user and unit name for one hosted step of an operation. */
export function hostedInput(operationId: string, program: string, user: "root" | "gad", input: Record<string, unknown>) {
  return { program, user, input, workdir: `${OPS_ROOT}/${operationId}`, unit: `awai-fleet-op-${sha256(operationId).slice(0, 12)}` };
}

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

/** Split the VM step's output ("== N-kind" headers) into boots; a swap step is a header without a boot. */
export function splitVmBoots(output: string): ParsedBoot[] {
  const boots: ParsedBoot[] = [];
  for (const line of output.split("\n")) {
    const header = /^== (\d+)-(disk|pxe|swap)$/.exec(line.trim());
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
  const summary = refusal ? `refused ${refusal}` : kernelHandoff ? `kernel handoff, AVB ${avbColor || "unknown"}` : "no GBL outcome";
  return {
    summary: tpmCommissioned ? `commissioned; ${summary}` : summary,
    refusal, avbColor, kernelHandoff, tpmCommissioned, providersRegistered, returnedToFirmware,
    ...(starts !== undefined ? { gblStarts: Number(starts) } : {}),
    pcr4Sha256: pick(/AWAI_EFI_TPM2_PCR4_SHA256=([0-9a-f]{64})/),
    pcr7Sha256: pick(/AWAI_EFI_TPM2_PCR7_SHA256=([0-9a-f]{64})/),
    pcr13Sha256: pick(/AWAI_EFI_TPM2_PCR13_SHA256=([0-9a-f]{64})/),
  };
}

// --------------------------------------------------------------------------------------------- operations

export type RunContext = { writer: Writer; runner: HostRunner; gate?: Gate; dryRun?: boolean; efiTree?: (rev: string) => Buffer };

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

/** The signed SHA-256 of a VM-only signed artifact; anything else may not boot in the VM test. */
function vmSigned(writer: Writer, artifactId: string): string {
  const artifact = artifactOf(writer, need(artifactId, RE.id, "artifact"));
  if (artifact.signerKey !== "vm-only") throw new FleetError("NOT_VM_SIGNED", `${artifactId} is signed with ${artifact.signerKey}, not vm-only`);
  return need(String(artifact.signedSha256 ?? ""), RE.sha256, `${artifactId} signedSha256`);
}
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
      const raw = need(params.raw, RE.hostPath, "param raw"), cert = need(params.cert ?? VM_DB_CERT, RE.hostPath, "param cert");
      const sequence = need(params.sequence ?? "pxe disk", RE.sequence, "param sequence"), label = need(params.label ?? "fleetops", RE.label, "param label");
      const efi = op.artifactId ? vmSigned(ctx.writer, String(op.artifactId)) : undefined;
      const swapEfi = sequence.split(" ").includes("swap") ? vmSigned(ctx.writer, need(params.swapArtifact, RE.id, "param swapArtifact")) : undefined;
      if (swapEfi && !efi) throw new FleetError("INVALID_ARGUMENT", "a swap needs --artifact for the first boots");
      const runId = String(op.operationId);
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(runId, VM_STEP, "root",
        { raw, cert, sequence, label, efi, swapEfi, secs: Number(need(params.secs ?? "420", /^\d{2,4}$/, "param secs")) }), 6 * 3600_000);
      const output = String(result.output ?? "");
      const boots = splitVmBoots(output);
      const kinds = sequence.split(" ");
      for (const boot of boots.filter((b) => b.bootKind !== "swap")) {
        const parsed = parseBoot(boot.lines);
        const swapped = boots.some((b) => b.bootKind === "swap" && b.bootIndex < boot.bootIndex);
        await act(ctx.writer, "record-boot-observation", {
          observationId: `${runId}.boot${boot.bootIndex}`, subject: "vm", vmRun: runId, bootIndex: boot.bootIndex,
          bootPath: boot.bootKind === "pxe" ? "pxe-ipv4,pxe-ipv6,disk" : "disk", gblArtifactId: swapped ? params.swapArtifact : op.artifactId,
          imageId: op.imageId, source: "vm-serial", evidenceRef: String(result.log ?? ""), evidenceSha256: sha256(boot.lines.join("\n")),
          observedAt: new Date().toISOString(), operationId: op.operationId, issueKey: op.issueKey, ...parsed,
        });
      }
      const complete = boots.length === kinds.length;
      const summary = boots.filter((b) => b.bootKind !== "swap").map((b) => `${b.bootIndex}-${b.bootKind}: ${parseBoot(b.lines).summary}`).join("; ");
      return { ok: Boolean(result.ok) && complete, summary: (result.error ? `${result.error}; ` : "") + (summary || "no boots"), evidence: output };
    }
    case "gbl-build": {
      const artifactId = need(String(op.artifactId ?? ""), RE.id, "--artifact (the new EfiArtifact)");
      if (ctx.writer.journal.objects().get("EfiArtifact")?.has(artifactId)) throw new FleetError("ALREADY_EXISTS", `EfiArtifact ${artifactId}`);
      const efiRev = need(params.efiRev, RE.rev, "param efiRev");
      const profile = opt(params.profile, RE.hostPath, "param profile");
      const profileSha256 = profile ? need(params.profileSha256, RE.sha256, "param profileSha256") : undefined;
      const tree = (ctx.efiTree ?? gitEfiTree)(efiRev);
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(String(op.operationId), GBL_BUILD_STEP, "gad",
        { tree: tree.toString("base64"), treeSha256: sha256(tree), profile, profileSha256 }), 6 * 3600_000);
      if (!result.ok) return { ok: false, summary: `build failed: ${result.error}`, evidence: JSON.stringify(result) };
      const unsignedSha256 = need(String(result.unsignedSha256), RE.sha256, "the build's SHA-256");
      await act(ctx.writer, "record-efi-artifact", {
        artifactId, displayName: `GBL ${profile ? "product" : "reference"} build of awai-os ${efiRev.slice(0, 12)}`, kind: "gbl",
        unsignedSha256, unsignedBytes: Number(result.unsignedBytes), signerKey: "none", buildRunId: String(op.operationId),
        sourceRef: `network-awai/awai-os@${efiRev}:android/desktop/mainline-generic/efi; gbl f0b55183; backend ${result.backendMode} ${result.backendSha256}`,
        issueKey: op.issueKey,
      });
      return { ok: true, summary: `${artifactId}: unsigned ${unsignedSha256}, backend ${result.backendMode} ${String(result.backendSha256).slice(0, 12)}`, evidence: JSON.stringify(result) };
    }
    case "vm-sign": {
      const source = artifactOf(ctx.writer, need(String(op.artifactId ?? ""), RE.id, "--artifact (the unsigned EfiArtifact)"));
      const target = need(params.as, RE.id, "param as (the new vm-only EfiArtifact)");
      if (ctx.writer.journal.objects().get("EfiArtifact")?.has(target)) throw new FleetError("ALREADY_EXISTS", `EfiArtifact ${target}`);
      const unsignedSha256 = need(String(source.unsignedSha256 ?? ""), RE.sha256, "the source's unsignedSha256");
      const result = ctx.runner(HOSTED_PROGRAM, hostedInput(String(op.operationId), VM_SIGN_STEP, "root", { unsignedSha256 }), 600_000);
      if (!result.ok) return { ok: false, summary: `vm signing failed: ${result.error}`, evidence: JSON.stringify(result) };
      const signedSha256 = need(String(result.signedSha256), RE.sha256, "the signed SHA-256");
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
    result = await execute(ctx, { ...op, operationId, approvalRef });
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
