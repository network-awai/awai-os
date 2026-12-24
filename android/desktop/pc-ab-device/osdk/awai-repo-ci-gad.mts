#!/usr/bin/env node
// The gad side of the repository CI (AWAI-4687): awai-repo-ci.mts sends this file to gad and runs it there with Node 22.
// It imports Node modules only, because it runs alone.
//
//   node awai-repo-ci-gad.mts sweep     remove what dead runs left in /dev/shm/awai-pr-ci, one receipt line per removal
//
// A run's folder is `<root>/rci-<12 hex>-<job>-<base36 time>` and its pnpm store is the same name plus `.store`. The client
// removes both when it ends. When the client is killed they stay, in shared memory: on 2026-12-24 six of them held 12.4 GB
// and no run was admitted any more.

import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, mkdirSync, opendirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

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

/** Read as root: a process of another user could otherwise hide a file it has open. */
function hostProcessPaths(): string[] {
  // a process that ends while it is listed makes ls exit with 1 or 2; no output at all means that sudo refused
  const text = run("sudo", ["-n", "bash", "-c", "ls -l /proc/[0-9]*/cwd /proc/[0-9]*/fd 2>/dev/null; true"]);
  if (!text.includes(" -> ")) throw new Error("the processes of the host cannot be read");
  return text.split("\n").map((l) => l.split(" -> ")[1] ?? "").filter((p) => p.startsWith("/"));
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "sweep") {
    console.error("usage: awai-repo-ci-gad.mts sweep");
    process.exit(2);
  }
  console.log(JSON.stringify({ removed: sweep(hostDeps()) }));
}
