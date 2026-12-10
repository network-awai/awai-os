// Build-host disk control (AWAI-4348). See disk-ontology.mts.
//
//   node disk-control.mts measure [--host gad] [--out FILE]      read-only: df, du per task dir, mounts, open cwds
//   node disk-control.mts admit --in FILE --job NAME --issue KEY --projected-gb N [--floor-gb 40]
//   node disk-control.mts objects --in FILE                        OSDK objects for disk-ontology.mts
//
// It never removes anything. A collectable verdict means the AGENTS.md rules would allow removal by the
// owning session; it is not an instruction to remove.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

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
}
export interface Classified extends ConsumerFacts { verdict: Verdict; reason: string }

/** The AGENTS.md "Worktree garbage collection" rules, plus the forest-storage release rule for workspaces. */
export function classify(c: ConsumerFacts): Classified {
  const out = (verdict: Verdict, reason: string): Classified => ({ ...c, verdict, reason });
  if (c.inUse) return out("held", `in use: ${c.inUseBy ?? "mount or process inside"}`);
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
  if (/^\/(var\/log|root|usr|opt|srv|tmp)(\/|$)/.test(path)) return { owner: "system", kind: "system" };
  return { owner: "unknown", kind: "other" };
}

// Read-only measurement program. du runs at idle I/O priority. Each top-level directory is measured on its own
// line so hard links shared between task directories are counted in each (du -l); the sum is an upper bound.
export const MEASURE_PROGRAM = String.raw`
set -eu
df -B1 --output=size,avail,target / | tail -1 | awk '{print "VOLUME\t"$1"\t"$2"\t"$3}'
for d in /home/gad/github/workspaces/*/* /home/gad/github/wt/*/* /home/gad/awai-desktop-* /var/lib/docker /var/log /root; do
  [ -d "$d" ] || continue
  b=$(nice -n 19 ionice -c3 du -xslB1 "$d" 2>/dev/null | cut -f1)
  printf 'DIR\t%s\t%s\n' "$b" "$d"
done
findmnt -rn -o TARGET | sed 's/^/MOUNT\t/'
for p in /proc/[0-9]*; do c=$(readlink "$p/cwd" 2>/dev/null) || continue; printf 'CWD\t%s\t%s\n' "$(basename "$p")" "$c"; done
`;

export function parseMeasure(text: string, host: string, now = new Date()): { volume: Volume; consumers: Classified[] } {
  let volume: Volume | undefined; const dirs: [number, string][] = []; const mounts: string[] = []; const cwds: [string, string][] = [];
  for (const line of text.split("\n")) {
    const f = line.split("\t");
    if (f[0] === "VOLUME") volume = { volumeId: `${host}:${f[3]}`, host, mountPoint: f[3], sizeBytes: Number(f[1]), freeBytes: Number(f[2]), floorBytes: DEFAULT_FLOOR_BYTES, measuredAt: now.toISOString(), source: "df -B1; du -xslB1 per directory" };
    else if (f[0] === "DIR") dirs.push([Number(f[1]), f[2]]);
    else if (f[0] === "MOUNT") mounts.push(f[1]);
    else if (f[0] === "CWD") cwds.push([f[1], f[2]]);
  }
  if (!volume) throw new Error("no VOLUME line in the measurement");
  const inside = (p: string, d: string) => p === d || p.startsWith(d + "/");
  const consumers = dirs.map(([bytes, path]) => {
    const { owner, kind } = ownerAndKind(path);
    const mount = mounts.find(m => inside(m, path) && m !== "/");
    const proc = cwds.find(([, c]) => inside(c, path));
    const inUse = Boolean(mount || proc);
    return classify({ path, bytes, owner, kind, inUse, inUseBy: mount ? `mount ${mount}` : proc ? `pid ${proc[0]} cwd` : undefined });
  });
  return { volume, consumers };
}

export function toObjects(volume: Volume, consumers: Classified[], admissions: Admission[] = []) {
  return {
    HostVolume: [volume],
    DiskConsumer: consumers.map(c => ({
      consumerId: `${volume.volumeId}:${c.path}`, volumeId: volume.volumeId, path: c.path, bytes: c.bytes, owner: c.owner,
      kind: c.kind, verdict: c.verdict, reason: c.reason,
      facts: JSON.stringify({ inUse: c.inUse, inUseBy: c.inUseBy, head: c.head, dirty: c.dirty, pr: c.pr, released: c.released }),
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
    const text = execFileSync("ssh", [host, "sh", "-s"], { input: MEASURE_PROGRAM, encoding: "utf8", maxBuffer: 64 << 20, timeout: 3_600_000 });
    const m = parseMeasure(text, host);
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
