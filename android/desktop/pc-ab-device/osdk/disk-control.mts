// Build-host disk control (AWAI-4348). See disk-ontology.mts.
//
//   node disk-control.mts measure [--host gad] [--out FILE]      read-only: statvfs, du per task dir, mounts, open cwds
//   node disk-control.mts admit --in FILE --job NAME --issue KEY --projected-gb N [--floor-gb 40]
//   node disk-control.mts objects --in FILE                        OSDK objects for disk-ontology.mts
//
// It never removes anything. A collectable verdict means the AGENTS.md rules would allow removal by the
// owning session; it is not an instruction to remove.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { attachOsdkBundle, withOsdk } from "./polyglot/host-bundle.mts";
import { resolveGadSshTarget } from "./zero-root-host-ops.mts";

export const GIB = 1024 ** 3;
/** The floor gad's build scripts already enforce (prepare.sh stops below 37.5 GB; RC scripts check 41 GiB). */
export const DEFAULT_FLOOR_BYTES = 40 * GIB;

export type Verdict = "collectable" | "held" | "unknown";
export interface ConsumerFacts {
  path: string;
  bytes: number;
  kind: string;
  /** From the path layout (github/workspaces/<owner>/..., github/wt/<owner>/...); "unknown" otherwise. */
  owner: string;
  /** A mount point lies inside, or a live process has its cwd inside. */
  inUse?: boolean;
  inUseBy?: string;
  // git-worktree facts
  head?: string;
  dirty?: boolean;
  untrackedNonJunk?: boolean;
  pr?: { number: number; state: "OPEN" | "MERGED" | "CLOSED"; headRefOid: string };
  headIsAncestorOfDefault?: boolean;
  // workspace / build-output facts: released through forest-storage by the owning session
  released?: boolean;
  // hardlink-deduped & non-root EACCES facts
  exclusiveBytes?: number;
  sharedBytes?: number;
  unreadable?: boolean;
  unreadableCount?: number;
}
export interface Classified extends ConsumerFacts { verdict: Verdict; reason: string }

/** The AGENTS.md "Worktree garbage collection" rules, plus the forest-storage release rule for workspaces. */
export function classify(c: ConsumerFacts): Classified {
  const out = (verdict: Verdict, reason: string): Classified => ({ ...c, verdict, reason });
  if (c.inUse) return out("held", `in use: ${c.inUseBy ?? "mount or process inside"}`);
  if (c.unreadable) return out("unknown", `unreadable (${c.unreadableCount ?? 1} EACCES entries as non-root)`);
  if (!c.owner || c.owner === "unknown") return out("held", "owner unknown");
  if (c.kind === "git-worktree") {
    if (c.dirty === undefined || c.head === undefined) return out("unknown", "git state not measured");
    if (c.dirty) return out("held", "tracked changes");
    if (c.untrackedNonJunk) return out("held", "untracked files that are not regenerable junk");
    if (c.pr?.state === "OPEN") return out("held", `open PR #${c.pr.number}`);
    if (c.pr?.state === "MERGED" && c.pr.headRefOid === c.head) return out("collectable", `HEAD equals merged PR #${c.pr.number} head`);
    if (c.headIsAncestorOfDefault) return out("collectable", "HEAD is an ancestor of the default branch");
    if (c.pr?.state === "MERGED") return out("held", `HEAD differs from merged PR #${c.pr.number} head: local commits not merged`);
    if (c.headIsAncestorOfDefault === undefined) return out("unknown", "ancestry against the default branch not measured");
    return out("held", "commits ahead of the default branch that are not in a merged PR");
  }
  if (c.kind === "workspace" || c.kind === "build-output") {
    if (c.released === true) return out("collectable", "released by its owner session (forest-storage release)");
    if (c.released === false) return out("held", "not released by its owner session");
    return out("unknown", "release state not known; the owner session decides");
  }
  return out("held", `${c.kind}: owner decision`);
}

export interface Volume { volumeId: string; host: string; mountPoint: string; sizeBytes: number; freeBytes: number; floorBytes: number; measuredAt: string; source: string }
export interface Admission {
  admissionId: string; volumeId: string; job: string; issue: string; projectedBytes: number; freeBytes: number;
  floorBytes: number; decision: "admitted" | "refused"; shortfallBytes: number; collectableBytes: number; decidedAt: string;
}

/** A job may start only if free minus its projected bytes stays at or above the floor. */
export function admit(volume: Volume, job: { job: string; issue: string; projectedBytes: number }, consumers: Classified[], now = new Date()): Admission {
  if (!(job.projectedBytes >= 0)) throw new Error("projectedBytes must be a measured or estimated non-negative number");
  const shortfall = Math.max(0, volume.floorBytes + job.projectedBytes - volume.freeBytes);
  const collectableBytes = consumers.filter(c => c.verdict === "collectable").reduce((s, c) => s + c.bytes, 0);
  const decidedAt = now.toISOString();
  return {
    admissionId: `${volume.volumeId}:${job.job}:${decidedAt}`, volumeId: volume.volumeId, job: job.job, issue: job.issue,
    projectedBytes: job.projectedBytes, freeBytes: volume.freeBytes, floorBytes: volume.floorBytes,
    decision: shortfall === 0 ? "admitted" : "refused", shortfallBytes: shortfall, collectableBytes, decidedAt,
  };
}

/** Owner and kind from gad's path layout. Nothing is guessed: anything else is unknown/other. */
export function ownerAndKind(path: string): { owner: string; kind: string } {
  const m = path.match(/\/github\/(workspaces|wt)\/([^/]+)\/[^/]+\/?$/);
  if (m) return { owner: m[2], kind: m[1] === "wt" ? "git-worktree" : "workspace" };
  if (/\/awai-desktop-[0-9a-f]{8}\/?$/.test(path)) return { owner: "unknown", kind: "aosp-tree" };
  if (path.startsWith("/var/lib/docker")) return { owner: "system", kind: "container-store" };
  if (/^\/(var\/(?:log|tmp)|root|usr|opt|srv|tmp|swap[^/]*)(\/|$)/.test(path)) return { owner: "system", kind: "system" };
  return { owner: "unknown", kind: "other" };
}

// Read-only measurement program, run as `python3 -I -c` with JSON on stdin and the generated awai_osdk package
// shipped next to it (polyglot/host-bundle.mts). Uses os.scandir+os.lstat bounded to one st_dev (hardlink-deduped
// exclusive/shared accounting and explicit EACCES unreadable reporting) instead of raw du/find/grep.
export const MEASURE_PROGRAM = withOsdk(String.raw`
import errno, glob, json, os, stat, subprocess, sys
import awai_osdk.disk as osdk
a = json.load(sys.stdin)
st = os.statvfs("/")
volume = osdk.HostVolume(volume_id=a["host"] + ":/", host=a["host"], mount_point="/", size_bytes=st.f_blocks * st.f_frsize,
                         free_bytes=st.f_bavail * st.f_frsize, floor_bytes=a["floorBytes"], measured_at=a["measuredAt"], source=a["source"])
check = osdk.FoundryClient(osdk.ValidateOnlyBackend()).ontology.actions.record_host_volume(
    action_config=osdk.ActionConfig(mode=osdk.ActionMode.VALIDATE_ONLY), **{p.python_name: getattr(volume, p.python_name) for p in osdk.HostVolume.__ontology_object_type__.properties}).validation
if check.result is not osdk.ValidationResult.VALID:
    print(json.dumps({"ok": False, "error": "AWAI_OSDK_INVALID", "problems": list(check.submission_criteria) + sorted(k for k, r in check.parameters.items() if r.result is not osdk.ValidationResult.VALID)})); sys.exit(0)
def measure_path(target):
    rst = os.lstat(target)
    if not stat.S_ISDIR(rst.st_mode):
        b = rst.st_blocks * 512
        return (b, 0, b, 0) if rst.st_nlink > 1 else (b, b, 0, 0)
    rdev, uniq, hl, unr, stack = rst.st_dev, rst.st_blocks * 512, {}, 0, [target]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it: ents = list(it)
        except OSError as e:
            if isinstance(e, PermissionError) or e.errno in (errno.EACCES, errno.EPERM): unr += 1
            continue
        for ent in ents:
            try: est = ent.stat(follow_symlinks=False)
            except OSError as e:
                if isinstance(e, PermissionError) or e.errno in (errno.EACCES, errno.EPERM): unr += 1
                continue
            if est.st_dev != rdev: continue
            if stat.S_ISDIR(est.st_mode): stack.append(ent.path)
            else:
                fb = est.st_blocks * 512
                if est.st_nlink > 1:
                    k = (est.st_dev, est.st_ino)
                    if k in hl: hl[k][2] += 1
                    else: hl[k] = [fb, est.st_nlink, 1]
                else: uniq += fb
    excl = uniq + sum(v[0] for v in hl.values() if v[2] >= v[1])
    shared = sum(v[0] for v in hl.values() if v[2] < v[1])
    return excl + shared, excl, shared, unr
patterns = tuple(a.get("patterns") or ("/home/gad/github/workspaces/*/*", "/home/gad/github/wt/*/*", "/home/gad/awai-desktop-*", "/home/gad/aw4600/*", "/home/gad/work/*", "/home/gad/workspaces/*", "/home/gad/awai-4966-*", "/home/gad/awai-gbl-source", "/var/lib/docker", "/var/log", "/var/tmp", "/swap*", "/root"))
dirs, seen = [], set()
for pattern in patterns:
    for d in sorted(glob.glob(pattern)):
        if d in seen or os.path.islink(d): continue
        try:
            if not (os.path.isdir(d) or os.path.isfile(d)): continue
            seen.add(d)
            tot, excl, sh, unr = measure_path(d)
            dirs.append([tot, d, excl, sh, unr])
        except OSError as e:
            dirs.append([0, d, 0, 0, 1 if isinstance(e, PermissionError) or e.errno in (errno.EACCES, errno.EPERM) else 0])
if os.path.exists("/proc/self/mountinfo"):
    mounts = [l.partition(" - ")[0].split()[4].replace("\\040", " ") for l in open("/proc/self/mountinfo", errors="replace") if len(l.partition(" - ")[0].split()) >= 5]
else:
    mounts = subprocess.run(["findmnt", "-rn", "-o", "TARGET"], capture_output=True, text=True, check=True).stdout.splitlines()
cwds = []
for p in sorted(x for x in (os.listdir("/proc") if os.path.isdir("/proc") else []) if x.isdigit()):
    try: cwds.append([p, os.readlink("/proc/" + p + "/cwd")])
    except OSError: continue
print(json.dumps({"ok": True, "volume": volume.to_dict(), "dirs": dirs, "mounts": mounts, "cwds": cwds}))
`, ["disk"], "stdin");

export const MEASURE_SOURCE = "statvfs; os.scandir+os.lstat per directory";

/** The program's input: the volume's floor and measuredAt are decided here, so a measurement is comparable. */
export const measureInput = (host: string, now = new Date(), patterns?: string[]) => ({ host, floorBytes: DEFAULT_FLOOR_BYTES, measuredAt: now.toISOString(), source: MEASURE_SOURCE, ...(patterns ? { patterns } : {}) });

type RawDir = [number, string] | [number, string, number, number, number];
function consumersOf(dirs: RawDir[], mounts: string[], cwds: [string, string][]): Classified[] {
  const inside = (p: string, d: string) => p === d || p.startsWith(d + "/");
  return dirs.map((row) => {
    const [bytes, path, excl, sh, unr] = row;
    const { owner, kind } = ownerAndKind(path);
    const mount = mounts.find(m => inside(m, path) && m !== "/");
    const proc = cwds.find(([, c]) => inside(c, path));
    const inUse = Boolean(mount || proc);
    return classify({ path, bytes, owner, kind, inUse, inUseBy: mount ? `mount ${mount}` : proc ? `pid ${proc[0]} cwd` : undefined,
      ...(excl !== undefined ? { exclusiveBytes: excl, sharedBytes: sh, unreadable: (unr ?? 0) > 0, unreadableCount: unr ?? 0 } : {}) });
  });
}

/** MEASURE_PROGRAM's JSON: the typed HostVolume must be the one asked for (host, floor, measuredAt). */
export function parseMeasured(result: Record<string, unknown>, input: ReturnType<typeof measureInput>): { volume: Volume; consumers: Classified[] } {
  if (!result.ok) throw new Error(`measurement refused on the host: ${result.error} ${JSON.stringify(result.problems ?? [])}`);
  const v = result.volume as Record<string, unknown> | undefined;
  const expect = { volumeId: `${input.host}:/`, host: input.host, mountPoint: "/", floorBytes: input.floorBytes, measuredAt: input.measuredAt, source: input.source };
  if (!v || Object.entries(expect).some(([k, x]) => v[k] !== x) || !Number.isSafeInteger(v.sizeBytes) || !Number.isSafeInteger(v.freeBytes))
    throw new Error(`AWAI_OSDK_INVALID: the host returned no HostVolume for ${expect.volumeId}`);
  const volume: Volume = { volumeId: expect.volumeId, host: input.host, mountPoint: "/", sizeBytes: Number(v.sizeBytes), freeBytes: Number(v.freeBytes),
    floorBytes: input.floorBytes, measuredAt: input.measuredAt, source: input.source };
  return { volume, consumers: consumersOf(result.dirs as RawDir[], result.mounts as string[], result.cwds as [string, string][]) };
}

/** The earlier tab-separated measurement (VOLUME/DIR/MOUNT/CWD lines), kept for saved measurements. */
export function parseMeasure(text: string, host: string, now = new Date()): { volume: Volume; consumers: Classified[] } {
  let volume: Volume | undefined; const dirs: [number, string][] = []; const mounts: string[] = []; const cwds: [string, string][] = [];
  for (const line of text.split("\n")) {
    const f = line.split("\t");
    if (f[0] === "VOLUME") volume = { volumeId: `${host}:${f[3]}`, host, mountPoint: f[3], sizeBytes: Number(f[1]), freeBytes: Number(f[2]), floorBytes: DEFAULT_FLOOR_BYTES, measuredAt: now.toISOString(), source: MEASURE_SOURCE };
    else if (f[0] === "DIR") dirs.push([Number(f[1]), f[2]]);
    else if (f[0] === "MOUNT") mounts.push(f[1]);
    else if (f[0] === "CWD") cwds.push([f[1], f[2]]);
  }
  if (!volume) throw new Error("no VOLUME line in the measurement");
  return { volume, consumers: consumersOf(dirs, mounts, cwds) };
}

export function toObjects(volume: Volume, consumers: Classified[], admissions: Admission[] = []) {
  return {
    HostVolume: [volume],
    DiskConsumer: consumers.map(c => ({
      consumerId: `${volume.volumeId}:${c.path}`, volumeId: volume.volumeId, path: c.path, bytes: c.bytes, owner: c.owner,
      kind: c.kind, verdict: c.verdict, reason: c.reason,
      facts: JSON.stringify({ inUse: c.inUse, inUseBy: c.inUseBy, head: c.head, dirty: c.dirty, pr: c.pr, released: c.released, exclusiveBytes: c.exclusiveBytes, sharedBytes: c.sharedBytes, unreadable: c.unreadable, unreadableCount: c.unreadableCount }),
      measuredAt: volume.measuredAt,
    })),
    DiskAdmission: admissions,
  };
}

function arg(argv: string[], name: string, fallback?: string) {
  const i = argv.indexOf(name);
  if (i >= 0 && argv[i + 1] !== undefined) return argv[i + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`missing ${name}`);
}
const gb = (b: number) => (b / GIB).toFixed(1);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...argv] = process.argv.slice(2);
  if (cmd === "measure") {
    const host = arg(argv, "--host", "gad");
    const input = measureInput(host);
    const quoted = ["python3", "-I", "-c", MEASURE_PROGRAM].map((x) => `'${x.replace(/'/g, `'\\''`)}'`).join(" ");
    const text = execFileSync("ssh", ["-o", "BatchMode=yes", resolveGadSshTarget(host), quoted], { input: JSON.stringify(attachOsdkBundle(MEASURE_PROGRAM, input)), encoding: "utf8", maxBuffer: 64 << 20, timeout: 3_600_000 });
    const m = parseMeasured(JSON.parse(text.trim().split("\n").pop() ?? "{}"), input);
    const json = JSON.stringify(m, null, 2);
    if (argv.includes("--out")) writeFileSync(arg(argv, "--out"), json + "\n"); else console.log(json);
  } else if (cmd === "admit") {
    const m = JSON.parse(readFileSync(arg(argv, "--in"), "utf8"));
    if (argv.includes("--floor-gb")) m.volume.floorBytes = Number(arg(argv, "--floor-gb")) * GIB;
    const a = admit(m.volume, { job: arg(argv, "--job"), issue: arg(argv, "--issue"), projectedBytes: Number(arg(argv, "--projected-gb")) * GIB }, m.consumers);
    console.log(JSON.stringify(a, null, 2));
    console.error(`${a.decision}: free ${gb(a.freeBytes)} GiB, projected ${gb(a.projectedBytes)} GiB, floor ${gb(a.floorBytes)} GiB, shortfall ${gb(a.shortfallBytes)} GiB, collectable ${gb(a.collectableBytes)} GiB`);
    process.exitCode = a.decision === "admitted" ? 0 : 3;
  } else if (cmd === "objects") {
    const m = JSON.parse(readFileSync(arg(argv, "--in"), "utf8"));
    console.log(JSON.stringify(toObjects(m.volume, m.consumers, m.admissions ?? []), null, 2));
  } else {
    console.error("usage: disk-control.mts measure|admit|objects (see the header)");
    process.exitCode = 2;
  }
}
