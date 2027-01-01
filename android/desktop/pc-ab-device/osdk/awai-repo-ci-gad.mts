#!/usr/bin/env node
// The gad side of the repository CI (AWAI-4687): awai-repo-ci.mts sends this file to gad and runs it there with Node 22.
// It imports Node modules only, because it runs alone.
//
//   node awai-repo-ci-gad.mts sweep     remove what dead runs left in /dev/shm/awai-pr-ci, one receipt line per removal
//   node awai-repo-ci-gad.mts hold <request JSON>   take a ticket, wait for a slot, keep it until stdin closes, clean up
//   node awai-repo-ci-gad.mts queue     print the tickets and the gates a new job would meet now
//
// `hold` lives as long as the client: the client keeps the ssh session open, and when it ends or is killed, stdin closes
// here. Then the ticket goes, and so do the containers and folders of the run. The first ticket in the order (waitingInOrder)
// may take a slot, and while it does not fit one short job may go past it (passer); both do so under one lock file, so two
// clients never take the same one.
//
// A run's folder is `<root>/rci-<12 hex>-<job>-<base36 time>` and its pnpm store is the same name plus `.store`. The client
// removes both when it ends. When the client is killed they stay, in shared memory: on 2026-12-24 six of them held 12.4 GB
// and no run was admitted any more.

import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, closeSync, fstatSync, lstatSync, mkdirSync, opendirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
// Types only: this file goes to gad alone.
import type { CiRequest, Reserve, Ticket } from "./awai-repo-ci-ticket.mts";
export type { CiRequest, Reserve, Ticket };

export const CI_ROOT = "/dev/shm/awai-pr-ci";
export const SWEEP_LEDGER = "/home/gad/.local/state/itonami-vm/awai-repo-ci-sweep.jsonl";
export const SWEEP_SCHEMA = "awai-repo-ci-sweep.v1";
/** A folder is dead only when nothing in it was written for this long. */
export const QUIET_MS = 60 * 60 * 1000;
/** No step may run longer than 3600 s (validateRepoCiSpec), so an older container has no client that still waits for it. */
export const MAX_CONTAINER_MS = 2 * 60 * 60 * 1000;

const RUN_NAME = /^rci-[0-9a-f]{12}-[a-z0-9][a-z0-9._-]*$/;
const DEAD_PREFIX = ".dead-";

export interface CiContainer {
  name: string;
  createdAtMs: number;
}

export interface SweepDeps {
  root: string;
  nowMs: number;
  /** Every container whose name starts with `rci-`, stopped ones too. Throws when Docker cannot say. */
  containers: () => CiContainer[];
  /** The working directory and the open files of every process on the host. Throws when some cannot be read. */
  processPaths: () => string[];
  removeContainer: (name: string) => void;
  receipt: (line: Record<string, unknown>) => void;
}

/** The run a folder name belongs to, or null when the name is not one of this CI. */
export function runOf(entry: string): string | null {
  const run = entry.endsWith(".store") ? entry.slice(0, -".store".length) : entry;
  return RUN_NAME.test(run) ? run : null;
}

/** Whether a container belongs to a run: `<run>-<phase>`, cut at 63 characters. */
export function containerOfRun(container: string, run: string): boolean {
  return container.startsWith(`${run}-`) || (container.length === 63 && run.startsWith(container));
}

/**
 * Whether anything under `path` was written after `sinceMs`. An unpacked archive keeps the old file times of the commit, so
 * the change time counts too. An entry that cannot be read counts as new.
 */
export function writtenSince(path: string, sinceMs: number): boolean {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return true;
  }
  if (Math.max(st.mtimeMs, st.ctimeMs) > sinceMs) return true;
  if (!st.isDirectory()) return false;
  let dir;
  try {
    dir = opendirSync(path);
  } catch {
    return true;
  }
  try {
    for (let e = dir.readSync(); e; e = dir.readSync()) if (writtenSince(join(path, e.name), sinceMs)) return true;
  } catch {
    return true;
  } finally {
    dir.closeSync();
  }
  return false;
}

function treeBytes(path: string): number {
  const st = lstatSync(path);
  if (!st.isDirectory()) return st.blocks * 512 / Math.max(1, st.nlink);
  return readdirSync(path).reduce((n, e) => n + treeBytes(join(path, e)), 0);
}

const inside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

/**
 * Removes the folders of dead runs. A run is dead when no container of it exists, no process has a file or its working
 * directory in its folders, and nothing in them was written for QUIET_MS. A folder is renamed first, so of two sweeps only
 * one removes it and writes the receipt. Anything that cannot be checked stays.
 */
export function sweep(d: SweepDeps): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const note = (line: Record<string, unknown>) => {
    const r = { schema: SWEEP_SCHEMA, ...line, at: new Date(d.nowMs).toISOString() };
    d.receipt(r);
    out.push(r);
  };
  let live: CiContainer[];
  try {
    live = d.containers();
  } catch {
    return out;
  }
  live = live.filter((c) => {
    if (!c.name.startsWith("rci-") || !(d.nowMs - c.createdAtMs > MAX_CONTAINER_MS)) return true;
    try {
      d.removeContainer(c.name);
    } catch {
      return true;
    }
    note({ removed: "container", name: c.name, ageMin: Math.round((d.nowMs - c.createdAtMs) / 60_000) });
    return false;
  });

  let entries: string[];
  try {
    entries = readdirSync(d.root);
  } catch {
    return out;
  }
  const runs = new Map<string, string[]>();
  for (const e of entries) {
    const run = runOf(e.startsWith(DEAD_PREFIX) ? e.slice(DEAD_PREFIX.length) : e);
    if (run) runs.set(run, [...(runs.get(run) ?? []), e]);
  }
  const quiet = [...runs].filter(([run, dirs]) =>
    !live.some((c) => containerOfRun(c.name, run)) && !dirs.some((e) => writtenSince(join(d.root, e), d.nowMs - QUIET_MS)));
  if (quiet.length === 0) return out;
  let open: string[];
  try {
    open = d.processPaths();
  } catch {
    return out;
  }
  for (const [run, dirs] of quiet) {
    if (dirs.some((e) => open.some((p) => inside(p, join(d.root, e))))) continue;
    for (const e of dirs) {
      const dead = e.startsWith(DEAD_PREFIX) ? e : `${DEAD_PREFIX}${e}`;
      try {
        if (dead !== e) renameSync(join(d.root, e), join(d.root, dead));
        const bytes = Math.round(treeBytes(join(d.root, dead)));
        rmSync(join(d.root, dead), { recursive: true, force: true });
        note({ removed: "folder", name: e, run, bytes });
      } catch {
        // another sweep has it, or it cannot be removed; the next sweep looks again
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tickets and slots
// ---------------------------------------------------------------------------

export const QUEUE_DIR = "/home/gad/.local/state/itonami-vm/awai-repo-ci-queue-v1";
export const TICKET_SCHEMA = "awai-repo-ci-ticket.v1";
/**
 * Jobs at once, by DesignDecision awai-4687.ci-slots (README "Tickets and slots"). A number in `<QUEUE_DIR>/max` lowers it
 * for every client at once (0 = admit nobody, let the running jobs end); it can not raise it.
 */
export const MAX_SLOTS = 7;
/** Clients from before the queue admit themselves while fewer than this many `awai.pr-ci=1` containers run. */
export const OLD_CLIENT_MAX = 2;
/** What one job may take: the `--memory` of its container (a job may declare less in .awai/ci.json), and its folder and store in shared memory (itonami: 2.5 GiB). */
export const JOB_MEMORY_MIB = 6144;
export const MIN_JOB_MEMORY_MIB = 1024;
export const JOB_FOLDER_MIB = 3072;
/** What the gates keep for a job is the most its last runs took and a quarter more, and at least this much memory. */
export const MIN_RESERVE_MIB = 1536;
const RESERVE_MARGIN = 1.25;
/** Android builds fill any memory they get (page cache), so more than two of them would leave nothing for the short jobs. */
export const MAX_APK_JOBS = 2;
const apkFull = (tickets: Ticket[]) => tickets.filter((t) => t.state === "running" && isApkJob(t.job)).length >= MAX_APK_JOBS;
export const isApkJob = (job: string): boolean => /(^|[-_.])apk([-_.]|$)/.test(job);
/** The reserves of SANDBOX_LIMITS (awai-pr-ci.mts), unchanged. A test keeps both the same. */
export const RESERVE = { murakumoMiB: 8192, floorMiB: 1024, shmFreeMiB: 8192, rootFreeMiB: 30720 } as const;
/** A client that lost its connection gets its place back when it asks again within this time. */
export const PLACE_KEPT_MS = 10 * 60 * 1000;
const POLL_MS = 5_000, BEAT_MS = 30_000, SWEEP_EVERY_MS = 5 * 60 * 1000;
/** A holder writes every BEAT_MS. One that is gone and silent for this long was killed. */
export const SILENT_MS = 4 * BEAT_MS;
/** A request that waited this long goes before all shorter ones, so a long job always gets its turn. */
export const LATE_MS = 25 * 60 * 1000;
/**
 * While the first request does not fit, one job at a time may go past it that is this short and keeps no more than this,
 * memory and folder together. On 2026-12-25 a job of 9 GiB waited for 4 GiB more, and 73 others waited behind it, most of
 * them shorter than a minute. After BLOCKED_MS nobody passes any more, so the first one gets what the running jobs free.
 */
export const PASS_MS = 4 * 60 * 1000, PASS_MIB = 4096, BLOCKED_MS = 10 * 60 * 1000;
/** The receipts of the runs (REPO_CI_LEDGER in awai-repo-ci.mts; a test keeps both the same). */
export const RUN_LEDGER = "/home/gad/.local/state/itonami-vm/awai-repo-ci-ledger.jsonl";
/** What a job is expected to take when no run of it succeeded yet. */
export const UNKNOWN_JOB_MS = 5 * 60 * 1000;
const LAST_RUNS = 9, LEDGER_TAIL_BYTES = 8 * 1024 * 1024;

const togetherOf = (r: Reserve): number => r.togetherMiB ?? r.memoryMiB + r.folderMiB;

export interface QueueGate {
  id: string;
  passed: boolean;
  detail: string;
}

export interface QueueView {
  tickets: Ticket[];
  alive: (t: Ticket) => boolean;
  /** What a job takes as a rule. Missing: everything it may take. */
  reserve?: (t: Pick<CiRequest, "repo" | "job" | "memoryMiB">) => Reserve;
  /** Memory in use by the container of a run, by run id. */
  usedMiB: ReadonlyMap<string, number>;
  /** The part of it that is no file in memory, so nothing of the folder. Missing: counted as none. */
  ownMiB?: ReadonlyMap<string, number>;
  /** Runs of clients from before the queue (and of awai-pr-ci.mts): they hold no ticket. */
  foreign: Array<{ name: string; memoryMiB: number }>;
  host: { memAvailableMiB: number; shmFreeMiB: number; rootFreeMiB: number };
  max: number;
  nowMs: number;
}

const GiB = (mib: number) => `${(mib / 1024).toFixed(1)}GiB`;

/**
 * Who goes first: the oldest of those that waited LATE_MS, then the shortest job, then clients from before this order.
 * Those know only "the oldest first". Were they sorted in by length, a new client could wait for an old one that in turn
 * waits for the new one. Here an old client is waited for only when it is late and the oldest of all, and then it goes too.
 *
 * While MAX_APK_JOBS Android builds run, the waiting ones step back behind everybody, late or not. A client that does not
 * know this rule waits for a late Android build all the same, so it steps back too and holds up nobody.
 */
export function waitingInOrder(v: Pick<QueueView, "tickets" | "alive" | "nowMs">): Ticket[] {
  const full = apkFull(v.tickets);
  const group = (t: Ticket) => (full && isApkJob(t.job) ? 4 : full && !t.apkLimit ? 3 : v.nowMs - t.requestedAtMs > LATE_MS ? 0 : t.expectedMs !== undefined ? 1 : 2);
  return v.tickets.filter((t) => t.state === "waiting" && v.alive(t)).sort((a, b) =>
    group(a) - group(b) || (group(a) === 1 ? a.expectedMs! - b.expectedMs! : 0) || a.requestedAtMs - b.requestedAtMs || (a.runId < b.runId ? -1 : 1));
}

/** The waiting request that may go past the first one, if that does not fit; the gates for memory and storage still apply. */
export function passer(v: Pick<QueueView, "tickets" | "alive" | "nowMs" | "reserve">, order = waitingInOrder(v)): Ticket | null {
  const first = order[0];
  if (!first || (first.blockedAtMs !== undefined && v.nowMs - first.blockedAtMs > BLOCKED_MS)) return null;
  if (v.tickets.some((t) => t.state === "running" && t.passed)) return null;
  return order.slice(1).find((t) => {
    const k = v.reserve?.(t);
    return t.mayPass && !isApkJob(t.job) && t.expectedMs !== undefined && t.expectedMs <= PASS_MS && k !== undefined && k.memoryMiB + k.folderMiB <= PASS_MIB;
  }) ?? null;
}

interface LedgerRun { repo: string; context: string; state: string; durationMs: number; peak?: Reserve; steps?: Array<{ use?: { memoryPeakMiB: number } }> }
/** The runs of a job from the lines of the ledger, the last one first. */
function* runsOf(ledger: string, repo: string, job: string): Generator<LedgerRun> {
  for (const l of ledger.split("\n").reverse()) {
    if (!l.includes(`"awai-vm/${job}"`) || !l.includes(`"${repo}"`)) continue;
    let r: LedgerRun;
    try {
      r = JSON.parse(l) as LedgerRun;
    } catch {
      continue; // the first line of the tail is cut
    }
    if (r.repo === repo && r.context === `awai-vm/${job}`) yield r;
  }
}

/** The median length of the last successful runs of a job; a failed run may have ended early. */
export function expectedMsOf(ledger: string, repo: string, job: string): number {
  const last: number[] = [];
  for (const r of runsOf(ledger, repo, job)) if (r.state === "success" && r.durationMs > 0 && last.push(r.durationMs) === LAST_RUNS) break;
  return last.length ? last.sort((a, b) => a - b)[Math.floor(last.length / 2)]! : UNKNOWN_JOB_MS;
}

/** Whether the number is there and can be right. */
const known = (r: Reserve): boolean => r.togetherMiB !== undefined && r.togetherMiB >= r.memoryMiB;

/**
 * What to keep for a job: the most that its last runs took and a quarter more; of memory never more than it may take. Runs
 * from before the receipt had `peak` count until three with it are there, with their three largest steps together, because
 * three may have run at once. They say nothing about the folder, which has no limit of its own: JOB_FOLDER_MIB until one run
 * has measured it. Without a successful run the job keeps everything it may take. `togetherMiB` is there when three
 * successful runs have measured it (one that failed early knows only its first steps, but may raise it), and is never more
 * than the sum of the two others and never less than one of them.
 */
export function reserveOf(ledger: string, repo: string, job: string, memoryMiB: number): Reserve {
  const measured: Reserve[] = [], older: Reserve[] = [];
  let ended = 0, whole = 0;
  for (const r of runsOf(ledger, repo, job)) {
    const steps = (r.steps ?? []).flatMap((s) => (s.use && s.use.memoryPeakMiB > 0 ? [s.use.memoryPeakMiB] : [])).sort((a, b) => b - a);
    if (r.peak && r.peak.memoryMiB > 0 && r.peak.folderMiB > 0) measured.push(r.peak);
    else if (steps.length) older.push({ memoryMiB: steps.slice(0, 3).reduce((n, x) => n + x, 0), folderMiB: 0 });
    else continue;
    if (r.state === "success" && r.peak && known(r.peak)) whole++;
    if (r.state === "success" && ++ended === LAST_RUNS) break;
  }
  const most = (runs: Reserve[], of: (r: Reserve) => number) => Math.ceil(Math.max(...runs.map(of)) * RESERVE_MARGIN);
  if (ended === 0) return { memoryMiB, folderMiB: JOB_FOLDER_MIB };
  const keep: Reserve = { memoryMiB: Math.min(memoryMiB, Math.max(MIN_RESERVE_MIB, most(measured.length >= 3 ? measured : [...measured, ...older], (r) => r.memoryMiB))), folderMiB: measured.length ? most(measured, (r) => r.folderMiB) : JOB_FOLDER_MIB };
  return whole < 3 ? keep : { ...keep, togetherMiB: Math.min(togetherOf(keep), Math.max(keep.memoryMiB, keep.folderMiB, most(measured.filter(known), togetherOf))) };
}

/** A later request for another commit of the same pull request: this one is probably outdated. The client asks GitHub. */
export function newerRequest(tickets: Ticket[], mine: Ticket): string | null {
  if (mine.pr === undefined) return null;
  const later = tickets.filter((t) => t.repo === mine.repo && t.pr === mine.pr && t.sha !== mine.sha && t.requestedAtMs > mine.requestedAtMs);
  return later.sort((a, b) => b.requestedAtMs - a.requestedAtMs)[0]?.sha ?? null;
}

/**
 * The gates for one waiting run; `runId` null asks for a job that would come now. A job counts with everything it is still
 * expected to take: the memory gate wants the reserves and the new job's share free after every admitted job took the rest
 * of its own.
 */
export function queueGates(v: QueueView, runId: string | null): { gates: QueueGate[]; slot: number | null; oldLabel: boolean; passes: boolean } {
  const order = waitingInOrder(v);
  const at = runId === null ? order.length : order.findIndex((t) => t.runId === runId);
  const running = v.tickets.filter((t) => t.state === "running");
  const active = running.length + v.foreign.length;
  const keep = (t: Pick<CiRequest, "repo" | "job" | "memoryMiB">): Reserve => v.reserve?.(t) ?? { memoryMiB: t.memoryMiB, folderMiB: JOB_FOLDER_MIB };
  const mine = order[at] ? keep(order[at]) : { memoryMiB: JOB_MEMORY_MIB, folderMiB: JOB_FOLDER_MIB };
  const folderOwed = running.reduce((n, t) => n + Math.max(0, keep(t).folderMiB - t.folderMiB), 0) + v.foreign.length * JOB_FOLDER_MIB;
  // With `togetherMiB` a running job has taken its folder and its own memory; without it, both are counted by themselves.
  const owed = running.reduce((n, t) => {
    const k = keep(t);
    if (k.togetherMiB !== undefined) return n + Math.max(0, k.togetherMiB - t.folderMiB - (v.ownMiB?.get(t.runId) ?? 0));
    return n + Math.max(0, k.memoryMiB - (v.usedMiB.get(t.runId) ?? 0)) + Math.max(0, k.folderMiB - t.folderMiB);
  }, 0) + v.foreign.reduce((n, f) => n + Math.max(0, JOB_MEMORY_MIB - f.memoryMiB) + JOB_FOLDER_MIB, 0);
  const memoryLeft = v.host.memAvailableMiB - owed;
  const memoryNeed = togetherOf(mine) + RESERVE.floorMiB + RESERVE.murakumoMiB;
  const shmLeft = v.host.shmFreeMiB - folderOwed;
  const shmNeed = mine.folderMiB + RESERVE.shmFreeMiB;
  const used = new Set(running.map((t) => t.slot));
  let slot = 1;
  while (used.has(slot)) slot++;
  const passes = at > 0 && passer(v, order)?.runId === runId && queueGates(v, order[0]!.runId).slot === null;
  const gates: QueueGate[] = [
    { id: "g0-first-come", passed: at === 0 || passes, detail: at < 0 ? "no ticket" : `position=${at + 1} waiting=${order.length}${passes ? "; the first does not fit, and this short job goes past it" : ""}` },
    {
      id: "g3-memory-murakumo-headroom",
      passed: memoryLeft >= memoryNeed,
      detail: `available=${GiB(v.host.memAvailableMiB)} admitted-jobs-may-take=${GiB(owed)} left=${GiB(memoryLeft)} need>=${GiB(memoryNeed)} (job+folder+floor+Murakumo reserve)`,
    },
    {
      id: "g4-storage",
      passed: shmLeft >= shmNeed && v.host.rootFreeMiB >= RESERVE.rootFreeMiB,
      detail: `shm=${GiB(v.host.shmFreeMiB)} admitted-jobs-may-take=${GiB(folderOwed)} need>=${GiB(shmNeed)}; root=${GiB(v.host.rootFreeMiB)} need>=${GiB(RESERVE.rootFreeMiB)}`,
    },
    { id: "g5-concurrency", passed: active < v.max && slot <= v.max, detail: `active=${active} (${v.foreign.length} without ticket) max=${v.max}` },
  ];
  // the last of the queue is also its first when nobody else waits, so the order alone does not hold an Android build back
  if (order[at] && isApkJob(order[at].job) && apkFull(v.tickets)) gates.push({ id: "g6-apk-jobs", passed: false, detail: `${MAX_APK_JOBS} Android builds run` });
  const go = gates.every((g) => g.passed);
  // The top slots carry the label that old clients count, so they stop admitting themselves before the total passes max.
  return { gates, slot: go ? slot : null, oldLabel: slot > v.max - OLD_CLIENT_MAX, passes };
}

/** Whether a dead ticket still counts, and what to do with it. */
export function deadTicket(t: Ticket, alive: boolean, nowMs: number): "keep" | "drop" | "clean-run" {
  if (alive && t.state !== "left") return "keep";
  if (t.state === "running") return nowMs - t.beatAtMs > SILENT_MS ? "clean-run" : "keep";
  return nowMs - t.beatAtMs > PLACE_KEPT_MS ? "drop" : "keep";
}

export interface QueueDeps {
  dir: string;
  root: string;
  now: () => number;
  /** This process, as Ticket.holder. */
  self: string;
  alive: (holder: string) => boolean;
  /** The CI containers of the host with the memory each has in use. Throws when Docker cannot say. */
  containers: () => Array<{ name: string; memoryMiB: number; ownMiB?: number }>;
  host: () => QueueView["host"];
  removeContainer: (name: string) => void;
  receipt: (line: Record<string, unknown>) => void;
  expectedMs: (repo: string, job: string) => number;
  reserve: (t: Pick<CiRequest, "repo" | "job" | "memoryMiB">) => Reserve;
  /** Who takes most of what a gate is short of, in a few words; "" when that cannot be seen. */
  largest: (short: "memory" | "shm" | "root") => string;
  /** Runs `f` while no other process on the host does. */
  locked: <T>(f: () => T) => Promise<T>;
}

const ticketFile = (d: Pick<QueueDeps, "dir">, runId: string) => join(d.dir, "tickets", `${runId}.json`);

export function readTickets(d: Pick<QueueDeps, "dir">): Ticket[] {
  let names: string[];
  try {
    names = readdirSync(join(d.dir, "tickets"));
  } catch {
    return [];
  }
  return names.filter((n) => n.endsWith(".json")).flatMap((n) => {
    try {
      const t = JSON.parse(readFileSync(join(d.dir, "tickets", n), "utf8")) as Ticket;
      return t.schema === TICKET_SCHEMA && `${t.runId}.json` === n ? [t] : [];
    } catch {
      return [];
    }
  });
}

/** Written beside and renamed, so a reader never sees half a ticket. */
export function writeTicket(d: Pick<QueueDeps, "dir">, t: Ticket): void {
  mkdirSync(join(d.dir, "tickets"), { recursive: true });
  const f = ticketFile(d, t.runId);
  writeFileSync(`${f}.part`, JSON.stringify(t));
  renameSync(`${f}.part`, f);
}

const dropTicket = (d: Pick<QueueDeps, "dir">, runId: string) => rmSync(ticketFile(d, runId), { force: true });

export function readMax(d: Pick<QueueDeps, "dir">): number {
  try {
    const n = Number(readFileSync(join(d.dir, "max"), "utf8").trim() || NaN);
    if (Number.isInteger(n) && n >= 0 && n <= MAX_SLOTS) return n;
  } catch {
    // no file: the default
  }
  return MAX_SLOTS;
}

export function queueView(d: QueueDeps): QueueView {
  const tickets = readTickets(d);
  const containers = d.containers();
  const held = tickets.filter((t) => t.state === "running").map((t) => t.runId);
  const sumOf = (of: (c: ReturnType<QueueDeps["containers"]>[number]) => number) => new Map(held.map((r) => [r, containers.filter((c) => containerOfRun(c.name, r)).reduce((n, c) => n + of(c), 0)]));
  const usedMiB = sumOf((c) => c.memoryMiB), ownMiB = sumOf((c) => c.ownMiB ?? 0);
  // An old client's run is a container, or between two phases only a folder that was written a moment ago.
  const foreign = new Map<string, number>();
  let folders: string[] = [];
  try {
    folders = readdirSync(d.root).filter((e) => runOf(e) === e && !held.includes(e));
  } catch {
    // no run yet
  }
  for (const c of containers) {
    if (held.some((r) => containerOfRun(c.name, r))) continue;
    const name = folders.find((f) => containerOfRun(c.name, f)) ?? c.name;
    foreign.set(name, (foreign.get(name) ?? 0) + c.memoryMiB);
  }
  for (const f of folders) {
    const busy = [f, `${f}/.awai-ci`, `${f}.store`].some((p) => {
      try {
        return lstatSync(join(d.root, p)).ctimeMs > d.now() - SILENT_MS;
      } catch {
        return false;
      }
    });
    if (busy && !foreign.has(f)) foreign.set(f, 0);
  }
  return { tickets, alive: (t) => d.alive(t.holder), reserve: d.reserve, usedMiB, ownMiB, foreign: [...foreign].map(([name, m]) => ({ name, memoryMiB: m })), host: d.host(), max: readMax(d), nowMs: d.now() };
}

/** Removes the containers and folders of a run whose client is gone. A client that ended by itself left none. */
export function cleanRun(d: QueueDeps, runId: string, why: string): void {
  const removed: string[] = [];
  try {
    for (const c of d.containers()) {
      if (!containerOfRun(c.name, runId)) continue;
      d.removeContainer(c.name);
      removed.push(c.name);
    }
  } catch {
    // the sweep removes a container that stays behind
  }
  for (const e of [runId, `${runId}.store`]) {
    if (runOf(e) !== runId) continue;
    try {
      lstatSync(join(d.root, e));
      // An upload of the dead client may still be unpacking into it; without its folder it can write nothing more.
      rmSync(join(d.root, e), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      removed.push(e);
    } catch {
      // not there
    }
  }
  if (removed.length) d.receipt({ schema: SWEEP_SCHEMA, removed: "run", name: runId, why, parts: removed, at: new Date(d.now()).toISOString() });
}

/** Puts a request in the queue. The same job of the same commit keeps the place of a client that went away. */
export function takeTicket(d: QueueDeps, r: CiRequest): Ticket {
  const now = d.now();
  const { waitedMs = 0, ...job } = r;
  let requestedAtMs = now - waitedMs;
  for (const t of readTickets(d)) {
    const gone = t.state === "left" || (t.state === "waiting" && !d.alive(t.holder));
    if (!gone || t.repo !== r.repo || t.sha !== r.sha || t.job !== r.job) continue;
    if (deadTicket(t, false, now) === "keep") requestedAtMs = Math.min(requestedAtMs, t.requestedAtMs);
    dropTicket(d, t.runId);
  }
  const ticket: Ticket = { schema: TICKET_SCHEMA, ...job, requestedAtMs, state: "waiting", holder: d.self, beatAtMs: now, slot: null, startedAtMs: null, folderMiB: 0, expectedMs: d.expectedMs(r.repo, r.job), apkLimit: true, mayPass: true };
  writeTicket(d, ticket);
  return ticket;
}

/** Adds to a refusal for memory or storage who takes the most, so nobody has to search for it. */
export function nameLargest(gates: QueueGate[], host: QueueView["host"], largest: QueueDeps["largest"]): QueueGate[] {
  return gates.map((g) => {
    if (g.passed) return g;
    const short = g.id === "g3-memory-murakumo-headroom" ? "memory" : g.id !== "g4-storage" ? null : host.rootFreeMiB < RESERVE.rootFreeMiB ? "root" : "shm";
    const who = short && largest(short);
    return who ? { ...g, detail: `${g.detail}; largest: ${who}` } : g;
  });
}

/** One try to take a slot; call it under the lock. */
export function tryTakeSlot(d: QueueDeps, mine: Ticket): { ticket: Ticket; gates: QueueGate[]; oldLabel: boolean } {
  const now = d.now();
  for (const t of readTickets(d)) {
    const todo = t.runId === mine.runId ? "keep" : deadTicket(t, d.alive(t.holder), now);
    if (todo === "keep") continue;
    if (todo === "clean-run") cleanRun(d, t.runId, "holder-killed");
    dropTicket(d, t.runId);
  }
  const view = queueView(d);
  const { gates, slot, oldLabel, passes } = queueGates(view, mine.runId);
  if (slot === null) return { ticket: mine, gates: nameLargest(gates, view.host, d.largest), oldLabel };
  const ticket: Ticket = { ...mine, state: "running", slot, startedAtMs: now, beatAtMs: now, ...(passes ? { passed: true as const } : {}) };
  writeTicket(d, ticket);
  return { ticket, gates, oldLabel };
}

export function parseRequest(raw: string): CiRequest {
  const r = JSON.parse(raw) as CiRequest;
  if (runOf(r?.runId ?? "") !== r.runId || r.runId.endsWith(".store") || r.runId.length > 63) throw new Error("runId");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r.repo) || !/^[0-9a-f]{40}$/.test(r.sha) || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(r.job)) throw new Error("request");
  if (!Number.isInteger(r.memoryMiB) || r.memoryMiB < MIN_JOB_MEMORY_MIB || r.memoryMiB > JOB_MEMORY_MIB) throw new Error("memoryMiB");
  if (r.pr !== undefined && (!Number.isInteger(r.pr) || r.pr < 1)) throw new Error("pr");
  if (r.waitedMs !== undefined && (!Number.isInteger(r.waitedMs) || r.waitedMs < 0 || r.waitedMs > 24 * 3600_000)) throw new Error("waitedMs");
  return { runId: r.runId, repo: r.repo, sha: r.sha, job: r.job, memoryMiB: r.memoryMiB, ...(r.pr === undefined ? {} : { pr: r.pr }), ...(r.waitedMs === undefined ? {} : { waitedMs: r.waitedMs }) };
}

/**
 * Waits for a slot and keeps it until `gone` settles. Writes one JSON line when the gate it waits for changes, one when it
 * may start, and one per BEAT_MS: writing to a connection that is dead ends it, and then `gone` settles too.
 */
export async function hold(d: QueueDeps, r: CiRequest, gone: Promise<void>, say: (line: Record<string, unknown>) => void, doSweep: () => void, pollMs = POLL_MS): Promise<void> {
  let left = false;
  void gone.then(() => (left = true));
  const pause = (ms: number) => {
    let timer: NodeJS.Timeout;
    return Promise.race([gone, new Promise<void>((ok) => (timer = setTimeout(ok, ms)))]).finally(() => clearTimeout(timer));
  };
  let ticket = await d.locked(() => takeTicket(d, r));
  try {
    let last = "", saidAt = 0, sweptAt = -Infinity, newer: string | null = null;
    while (!left && ticket.state === "waiting") {
      const tickets = readTickets(d), later = newerRequest(tickets, ticket);
      if (later && later !== newer) say({ newer: (newer = later) });
      const now = { tickets, alive: (t: Ticket) => d.alive(t.holder), nowMs: d.now(), reserve: d.reserve }, order = waitingInOrder(now);
      const ahead = order.findIndex((t) => t.runId === r.runId);
      let gates: QueueGate[] = [{ id: "g0-first-come", passed: false, detail: `position=${ahead + 1}` }];
      if (ahead === 0 || (ahead > 0 && passer(now, order)?.runId === r.runId)) {
        if (d.now() - sweptAt > SWEEP_EVERY_MS) {
          sweptAt = d.now();
          doSweep();
        }
        try {
          const t = await d.locked(() => tryTakeSlot(d, ticket));
          ticket = t.ticket;
          gates = t.gates;
          if (ticket.state === "running") {
            say({ go: true, slot: ticket.slot, oldLabel: t.oldLabel, gates, requestedAtMs: ticket.requestedAtMs, startedAtMs: ticket.startedAtMs });
            break;
          }
          if (ahead === 0 && ticket.blockedAtMs === undefined) writeTicket(d, (ticket = { ...ticket, blockedAtMs: d.now() }));
        } catch (e) {
          gates = [{ id: "g2-host-allowlist", passed: false, detail: `gad cannot be measured: ${e instanceof Error ? e.message.split("\n")[0] : e}` }];
        }
      }
      const waitsFor = gates.filter((g) => !g.passed);
      const key = `${ahead} ${waitsFor.map((g) => g.id)}`;
      if (key !== last || d.now() - saidAt > BEAT_MS) {
        last = key;
        saidAt = d.now();
        ticket = { ...ticket, beatAtMs: saidAt };
        writeTicket(d, ticket);
        say({ wait: true, position: ahead + 1, gates, sinceMs: saidAt - ticket.requestedAtMs });
      }
      await pause(pollMs);
    }
    while (!left) {
      await pause(BEAT_MS);
      if (left) break;
      let folderMiB = ticket.folderMiB;
      try {
        folderMiB = Math.round([r.runId, `${r.runId}.store`].reduce((n, e) => n + treeBytes(join(d.root, e)), 0) / 1048576);
      } catch {
        // written to at this moment, or not there yet: keep the last size
      }
      ticket = { ...ticket, beatAtMs: d.now(), folderMiB, folderPeakMiB: Math.max(folderMiB, ticket.folderPeakMiB ?? 0) };
      writeTicket(d, ticket);
      say({ beat: true, folderMiB });
    }
  } finally {
    if (ticket.state === "running") {
      cleanRun(d, r.runId, "client-gone");
      dropTicket(d, r.runId);
    } else {
      writeTicket(d, { ...ticket, state: "left", beatAtMs: d.now() });
    }
  }
}

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: "utf8", timeout: 60_000, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });

function hostContainers(): CiContainer[] {
  const names = run("docker", ["ps", "-a", "--filter", "name=rci-", "--format", "{{.Names}}"]).split("\n").filter(Boolean);
  if (names.length === 0) return [];
  // a container that ends between the two calls makes inspect fail; then this sweep does nothing
  return run("docker", ["inspect", "--format", "{{.Name}} {{.Created}}", ...names]).split("\n").filter(Boolean).map((l) => {
    const [name, created] = l.split(" ");
    return { name: name!.replace(/^\//, ""), createdAtMs: Date.parse(created!) };
  });
}

/** Read /proc/<pid>/cwd and /proc/<pid>/fd/* directly as non-root uid=1000 (ignores exited/unreadable processes). */
function hostProcessPaths(): string[] {
  const out: string[] = [];
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try { const cwd = readlinkSync(`/proc/${pid}/cwd`); if (cwd.startsWith("/")) out.push(cwd); } catch { /* exited */ }
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`))
        try { const t = readlinkSync(`/proc/${pid}/fd/${fd}`); if (t.startsWith("/")) out.push(t); } catch { /* closed */ }
    } catch { /* exited or unreadable */ }
  }
  if (out.length === 0) throw new Error("the processes of the host cannot be read");
  return out;
}

export function hostDeps(): SweepDeps {
  return {
    root: CI_ROOT,
    nowMs: Date.now(),
    containers: hostContainers,
    processPaths: hostProcessPaths,
    removeContainer: (name) => void run("docker", ["rm", "-f", name]),
    receipt: (line) => {
      mkdirSync(dirname(SWEEP_LEDGER), { recursive: true });
      appendFileSync(SWEEP_LEDGER, `${JSON.stringify(line)}\n`);
    },
  };
}

const bootId = () => readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

/** `<boot id> <pid> <start time>`; null when there is no such process. */
function processId(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return `${bootId()} ${pid} ${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}`;
  } catch {
    return null;
  }
}

function hostMemory(): Array<{ name: string; memoryMiB: number; ownMiB: number }> {
  const ids = run("docker", ["ps", "--no-trunc", "--filter", "name=rci-", "--format", "{{.ID}} {{.Names}}"]); // finds prci- too
  const seen = new Map<string, { memoryMiB: number; ownMiB: number }>();
  for (const l of ids.split("\n").filter(Boolean)) {
    const [id, name] = l.split(" ") as [string, string];
    if (!/^p?rci-/.test(name)) continue;
    let used = 0, own = 0;
    try {
      // the page cache is left out: it counts as available already
      const stat = readFileSync(`/sys/fs/cgroup/system.slice/docker-${id}.scope/memory.stat`, "utf8");
      used = [...stat.matchAll(/^(?:anon|shmem) (\d+)$/gm)].reduce((n, m) => n + Number(m[1]), 0) / 1048576;
      own = Number(/^anon (\d+)$/m.exec(stat)?.[1] ?? 0) / 1048576;
    } catch {
      // ends or starts right now: counted with its full share
    }
    seen.set(name, { memoryMiB: used, ownMiB: own });
  }
  return [...seen].map(([name, m]) => ({ name, ...m }));
}

/** The largest entries from 1 GiB on. Names only: a command line may hold a secret. */
export function topOf(rows: Array<{ mib: number; name: string }>, n = 3): string {
  return rows.filter((r) => r.mib >= 1024).sort((a, b) => b.mib - a.mib).slice(0, n).map((r) => `${r.name} ${GiB(r.mib)}`).join(", ");
}

/** Lines `/proc/<pid>/<file>:<key>: <number>` of `grep -H`. */
export function perProcess(text: string, unit: number): Array<{ mib: number; pid: number }> {
  return text.split("\n").flatMap((l) => {
    const m = /^\/proc\/(\d+)\/\w+:\w+:\s*(\d+)/.exec(l);
    return m ? [{ pid: Number(m[1]), mib: (Number(m[2]) * unit) / 1048576 }] : [];
  });
}

/** Bounded non-root recursive size for a top-level /dev/shm entry (zero sudo, zero du). */
function boundedEntryMiB(rootPath: string, maxEntries = 50_000): number {
  let bytes = 0, seen = 0; const stack = [rootPath];
  while (stack.length > 0 && seen < maxEntries) {
    const cur = stack.pop()!; seen++;
    try {
      const st = lstatSync(cur); if (st.isSymbolicLink()) continue;
      bytes += st.blocks ? st.blocks * 512 : st.size;
      if (st.isDirectory()) for (const name of readdirSync(cur)) if (seen < maxEntries) stack.push(join(cur, name));
    } catch { /* gone or unreadable */ }
  }
  return bytes / 1048576;
}
function hostLargest(short: "memory" | "shm" | "root"): string {
  const processes = (rows: Array<{ mib: number; pid: number }>) => topOf(rows.sort((a, b) => b.mib - a.mib).slice(0, 3).map((r) => {
    let name = "ended", cwd = "?";
    try { name = readFileSync(`/proc/${r.pid}/comm`, "utf8").trim() || "ended"; } catch { /* gone */ }
    try { cwd = readlinkSync(`/proc/${r.pid}/cwd`) || "?"; } catch { /* unreadable */ }
    return { mib: r.mib, name: `${name} (pid ${r.pid} in ${cwd})` };
  }));
  try {
    if (short === "shm") return topOf(readdirSync("/dev/shm").map((n) => join("/dev/shm", n)).map((p) => ({ mib: boundedEntryMiB(p), name: p })));
    const cutoff = Date.now() - 86_400_000, rows: Array<{ mib: number; pid: number }> = [];
    for (const pid of readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const re = short === "memory" ? /^VmRSS:\s+(\d+)/m : /^write_bytes:\s+(\d+)/m;
        if (short === "root" && lstatSync(`/proc/${pid}`).mtimeMs <= cutoff) continue;
        const m = re.exec(readFileSync(`/proc/${pid}/${short === "memory" ? "status" : "io"}`, "utf8"));
        if (m) rows.push({ pid: Number(pid), mib: Number(m[1]) / (short === "memory" ? 1024 : 1048576) });
      } catch { /* gone or unreadable */ }
    }
    return short === "memory" ? processes(rows) : ((w) => w && `written by processes of the last 24 h: ${w}`)(processes(rows));
  } catch { return ""; }
}

/** Asks again only after five minutes: the answer costs a second or two. */
export function remembered<K, V>(f: (k: K) => V, now: () => number, keepMs = 5 * 60 * 1000): (k: K) => V {
  const had = new Map<K, { at: number; v: V }>();
  return (k) => {
    const h = had.get(k);
    if (h && now() - h.at < keepMs) return h.v;
    const v = f(k);
    had.set(k, { at: now(), v });
    return v;
  };
}

/** `flock` holds the lock as long as its `cat` reads; when this process dies, the pipe closes and the lock is free. */
export function flockOn(file: string) {
  return async <T>(f: () => T): Promise<T> => {
    mkdirSync(dirname(file), { recursive: true });
    const p = spawn("flock", ["-x", "-w", "120", file, "sh", "-c", "echo locked; exec cat"], { stdio: ["pipe", "pipe", "ignore"] });
    const closed = new Promise<void>((ok) => p.once("close", () => ok()));
    try {
      await new Promise<void>((ok, fail) => {
        p.stdout.once("data", () => ok());
        p.once("error", fail);
        p.once("exit", () => fail(new Error("the queue lock was not free for 120 s")));
      });
      return f();
    } finally {
      p.stdin.end();
      await closed;
    }
  };
}

/** The last bytes of a file as text. */
function tailOf(file: string, bytes: number): string {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size, buffer = Buffer.alloc(Math.min(size, bytes));
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, size - buffer.length));
  } finally {
    closeSync(fd);
  }
}

export function hostQueueDeps(): QueueDeps {
  const free = (path: string) => {
    const s = statfsSync(path);
    return (s.bavail * s.bsize) / 1048576;
  };
  const reserveFor = remembered((key: string) => {
    const [repo, job, memoryMiB] = key.split(" ") as [string, string, string];
    try {
      return reserveOf(tailOf(RUN_LEDGER, LEDGER_TAIL_BYTES), repo, job, Number(memoryMiB));
    } catch {
      return { memoryMiB: Number(memoryMiB), folderMiB: JOB_FOLDER_MIB };
    }
  }, Date.now);
  return {
    dir: QUEUE_DIR,
    root: CI_ROOT,
    now: Date.now,
    self: processId(process.pid)!,
    alive: (h) => processId(Number(h.split(" ")[1])) === h,
    containers: hostMemory,
    host: () => ({
      memAvailableMiB: Number(/^MemAvailable:\s+(\d+)/m.exec(readFileSync("/proc/meminfo", "utf8"))![1]) / 1024,
      shmFreeMiB: free("/dev/shm"),
      rootFreeMiB: free("/"),
    }),
    removeContainer: (name) => void run("docker", ["rm", "-f", name]),
    receipt: hostDeps().receipt,
    expectedMs: (repo, job) => {
      try {
        return expectedMsOf(tailOf(RUN_LEDGER, LEDGER_TAIL_BYTES), repo, job);
      } catch {
        return UNKNOWN_JOB_MS;
      }
    },
    reserve: (t) => reserveFor(`${t.repo} ${t.job} ${t.memoryMiB}`),
    largest: remembered(hostLargest, Date.now),
    locked: flockOn(join(QUEUE_DIR, "lock")),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , cmd, arg] = process.argv;
  if (cmd === "sweep") {
    console.log(JSON.stringify({ removed: sweep(hostDeps()) }));
  } else if (cmd === "queue") {
    const d = hostQueueDeps(), v = queueView(d);
    const order = waitingInOrder(v), place = (t: Ticket) => order.indexOf(t) + 1 || null;
    const view = [...v.tickets.filter((t) => !order.includes(t)), ...order].map((t) => ({ runId: t.runId, repo: t.repo, pr: t.pr ?? null, position: place(t), expectedMin: t.expectedMs === undefined ? null : Math.round(t.expectedMs / 6_000) / 10, state: t.state, slot: t.slot, alive: v.alive(t), requestedAt: new Date(t.requestedAtMs).toISOString(), folderMiB: t.folderMiB, memoryMiB: t.memoryMiB, kept: d.reserve(t), usedMiB: Math.round(v.usedMiB.get(t.runId) ?? 0) }));
    console.log(JSON.stringify({ gates: nameLargest(queueGates(v, null).gates, v.host, d.largest), tickets: view, withoutTicket: v.foreign.map((f) => f.name) }));
  } else if (cmd === "hold" && arg) {
    const gone = new Promise<void>((ok) => {
      process.stdin.on("end", ok).on("close", ok).on("error", () => ok()).resume();
      process.stdout.on("error", () => ok());
      for (const s of ["SIGHUP", "SIGTERM", "SIGINT"] as const) process.on(s, () => ok());
    });
    await hold(hostQueueDeps(), parseRequest(arg), gone, (l) => void process.stdout.write(`${JSON.stringify(l)}\n`), () => void sweep(hostDeps()));
    process.exit(0);
  } else {
    console.error("usage: awai-repo-ci-gad.mts sweep | queue | hold <request JSON>");
    process.exit(2);
  }
}
