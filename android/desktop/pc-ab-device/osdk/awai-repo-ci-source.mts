// Brings the source of a commit from 21mbp to gad by git, so that only what gad does not have yet is sent (AWAI-4687).
//
// The link between both runs at 0.4 to 1.5 MB/s, and a full archive of itonami is 44 MB, of awai-os 249 MB: with five jobs at
// once the upload was the slowest part of a job. 21mbp fetches the one commit from GitHub into a cache repository and pushes it
// to a bare repository on gad over ssh. A public commit is fetched by gad itself, into the same place. gad gets no GitHub credential, and git checks every object against its hash.
// All of this happens before the run asks for a slot (sourceThenSlot, AWAI-5172): a slow link takes no slot.

import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { GAD_HOST, q, sharedConnection } from "./awai-pr-ci.mts";

export const GAD_SOURCES = "/home/gad/.local/state/itonami-vm/awai-repo-ci-src";
const LOCAL_SOURCES = join(homedir(), "Library/Caches/awai-repo-ci");
/** Commits kept per repository on both sides; git removes the objects of older ones by itself. */
const KEPT_COMMITS = 200;

const SLUG = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const SHA = /^[0-9a-f]{40}$/;

export const gadSource = (slug: string) => `${GAD_SOURCES}/${slug}.git`;

/** Makes the bare repository when it is missing and prints whether it has the commit: `have` or `need`. */
export function prepareCommand(dir: string, sha: string): string {
  return `d=${q(dir)}; if ! test -d "$d"; then mkdir -p "$(dirname "$d")" && git init -q --bare "$d.$$" && git -C "$d.$$" config receive.shallowUpdate true && { mv -T "$d.$$" "$d" 2>/dev/null || rm -rf "$d.$$"; }; fi; `
    + `test -d "$d" && { git -C "$d" cat-file -e ${sha}^{commit} 2>/dev/null && echo have || echo need; }`;
}

const trimCommand = (dir: string) => `git -C ${q(dir)} for-each-ref --sort=-creatordate --format='delete %(refname)' refs/ci | tail -n +${KEPT_COMMITS + 1} | git -C ${q(dir)} update-ref --stdin`;

/** A public repository: gad fetches the commit itself, without a credential, into the same bare repository. Prints `have` when it is there. */
export function fetchCommand(dir: string, sha: string, origin: string): string {
  return `d=${q(dir)}; ${prepareCommand(dir, sha)} | grep -qx have || flock -w 900 "$d.fetch" timeout -k 10 900 env GIT_TERMINAL_PROMPT=0 git -C "$d" -c credential.helper= fetch --progress --depth=1 --no-tags ${q(origin)} ${sha}:refs/ci/${sha} >&2; `
    + `git -C "$d" cat-file -e ${sha}^{commit} && { ${trimCommand(dir)}; echo have; }`;
}

/** How a transfer is ended, and how it says how many MiB have gone over. */
export interface Transfer {
  signal?: AbortSignal;
  onMiB?: (mib: number) => void;
  /** Ends the command when it says nothing on stderr for this long; its time limit is then only the last stop. */
  idleMs?: number;
}

export async function fetchOnGad(sha: string, p: Pick<SourcePlaces, "origin" | "remoteDir" | "there">, t: Transfer = {}): Promise<"had"> {
  if (!SHA.test(sha)) throw new Error("sha must be a 40-char commit SHA");
  if ((await p.there(fetchCommand(p.remoteDir, sha, p.origin), t)).trim() !== "have") throw new Error("gad does not have the commit after the fetch");
  return "had";
}

/** Unpacks the commit into the work folder; a failure on either side of the pipe is a failure. */
export function unpackCommand(dir: string, sha: string, workDir: string): string {
  return `bash -c ${q(`set -o pipefail; git -C ${q(dir)} archive ${sha} | tar -x -C ${q(workDir)}`)}`;
}

/** The last size that git's progress named, in MiB. */
export function progressMiB(text: string): number | null {
  const m = [...text.matchAll(/([\d.]+) (KiB|MiB|GiB) \|/g)].at(-1);
  return m ? Number(m[1]) * (m[2] === "GiB" ? 1024 : m[2] === "MiB" ? 1 : 1 / 1024) : null;
}

/** Every process as [pid, parent]: from /proc where there is one (a container may have no `ps`), else from `ps`. */
function processes(): number[][] {
  if (!existsSync("/proc/self/stat")) return execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  return readdirSync("/proc").filter((n) => /^\d+$/.test(n)).flatMap((n) => {
    try {
      // "pid (name) state ppid …", and the name may hold spaces and brackets
      const stat = readFileSync(`/proc/${n}/stat`, "utf8");
      return [[Number(n), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1])]];
    } catch {
      return []; // ended meanwhile
    }
  });
}

/** Ends a process this one started, with what it started in turn: git leaves ssh and pack-objects running otherwise. */
function endTree(root: number): void {
  const rows = processes(), tree = [root];
  for (let i = 0; i < tree.length; i++) for (const [pid, parent] of rows) if (parent === tree[i]) tree.push(pid!);
  for (const pid of tree) {
    try {
      process.kill(pid);
    } catch {
      // ended meanwhile
    }
  }
}

/** A fetch or a push on a slow link takes as long as it needs, while something moves. */
const IDLE_MS = 10 * 60_000, LAST_STOP_MS = 6 * 3600_000;

const span = (ms: number) => (ms >= 3600_000 ? `${ms / 3600_000} hours` : ms >= 60_000 ? `${ms / 60_000} minutes` : `${ms / 1000} seconds`);

export function command(cmd: string, args: string[], timeoutMs: number, t: Transfer = {}): Promise<string> {
  return new Promise((ok, fail) => {
    if (t.signal?.aborted) return fail(new Error("ended"));
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], timeout: t.idleMs ? undefined : timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=8" } });
    const end = () => endTree(p.pid!);
    t.signal?.addEventListener("abort", end, { once: true });
    let out = "", err = "", sent: number | null = null, ended = "";
    let quiet: NodeJS.Timeout | undefined;
    const stop = (why: string) => {
      ended = why;
      endTree(p.pid!);
    };
    const moved = () => {
      clearTimeout(quiet);
      if (t.idleMs) quiet = setTimeout(() => stop(`nothing moved for ${span(t.idleMs!)}`), t.idleMs);
    };
    const last = t.idleMs ? setTimeout(() => stop(`longer than ${span(timeoutMs)}`), timeoutMs) : undefined;
    moved();
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => {
      moved();
      err = (err + d).slice(-4000);
      const mib = progressMiB(err);
      if (mib !== null) {
        sent = mib;
        t.onMiB?.(mib);
      }
    });
    p.once("error", fail);
    p.once("close", (code) => {
      t.signal?.removeEventListener("abort", end);
      clearTimeout(quiet);
      clearTimeout(last);
      // progress lines end with a carriage return and say nothing about a failure
      const said = err.split("\n").map((l) => l.split("\r").filter(Boolean).at(-1) ?? "").join("\n").trim().slice(-300);
      const what = [cmd, args.find((a) => /^(fetch|push|init)$/.test(a))].filter(Boolean).join(" ");
      if (code === 0) ok(out);
      else fail(new Error(ended ? `${what} ended: ${ended}; ${sent === null ? "no size reported" : `${sent.toFixed(0)} MiB sent`}` : `${what} failed (${code}): ${said}`));
    });
  });
}

/**
 * One process at a time per repository: the jobs of a commit then send it once. The lock of a process that ended is taken over.
 * The wait is longer than the holder's own time limits together (20 minutes, two last stops, 20 minutes), so a slow send does
 * not fail the next.
 */
export async function alone<T>(lock: string, f: () => Promise<T>, waitMs = 2 * LAST_STOP_MS + 60 * 60_000, signal?: AbortSignal): Promise<T> {
  mkdirSync(dirname(lock), { recursive: true });
  for (const end = Date.now() + waitMs; ; await new Promise((ok) => setTimeout(ok, 500))) {
    if (signal?.aborted) throw new Error("ended");
    try {
      const fd = openSync(lock, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (Date.now() > end) throw new Error(`${lock} is held`);
    try {
      const pid = Number(readFileSync(lock, "utf8"));
      if (pid > 0) process.kill(pid, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ESRCH") rmSync(lock, { force: true });
    }
  }
  try {
    return await f();
  } finally {
    rmSync(lock, { force: true });
  }
}

export interface SourcePlaces {
  origin: string;
  cache: string;
  remote: string;
  /** Runs a command where `remote` is and gives its output. */
  there: (script: string, t?: Transfer, timeoutMs?: number) => Promise<string>;
  remoteDir: string;
}

export function placesOf(slug: string): SourcePlaces {
  if (!SLUG.test(slug)) throw new Error(`repository slug ${slug}`);
  return {
    origin: `https://github.com/${slug}`,
    cache: join(LOCAL_SOURCES, `${slug}.git`),
    remote: `ssh://${GAD_HOST.ssh}${gadSource(slug)}`,
    there: (script, t, timeoutMs = 20 * 60_000) => command("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ...sharedConnection(), GAD_HOST.ssh, script], timeoutMs, t),
    remoteDir: gadSource(slug),
  };
}

/** After this the repository on gad has the commit. Sends nothing when it already does. */
export async function sendCommit(sha: string, p: SourcePlaces, t: Transfer = {}): Promise<"had" | "sent"> {
  if (!SHA.test(sha)) throw new Error("sha must be a 40-char commit SHA");
  return alone(`${p.cache}.lock`, async () => {
    if ((await p.there(prepareCommand(p.remoteDir, sha), t)).trim() === "have") return "had";
    if (!existsSync(p.cache)) await command("git", ["init", "-q", "--bare", p.cache], 30_000);
    const git = (a: string[], how: Transfer) => command("git", ["-C", p.cache, ...a], LAST_STOP_MS, { ...how, idleMs: IDLE_MS });
    const ref = `refs/ci/${sha}`;
    // gh gives the credential to this one fetch; it is not stored in the cache
    await git(["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "fetch", "--progress", "--depth=1", "--no-tags", p.origin, `${sha}:${ref}`], { signal: t.signal });
    // only this one is on its way to gad, so only it counts the MiB
    await git(["push", "--progress", p.remote, `${ref}:${ref}`], t);
    if ((await p.there(`${prepareCommand(p.remoteDir, sha)}; ${trimCommand(p.remoteDir)}`, { signal: t.signal })).trim() !== "have") throw new Error("gad does not have the commit after the push");
    await command("bash", ["-c", trimCommand(p.cache)], 60_000);
    return "sent";
  }, undefined, t.signal);
}

/** Many runs send at once and share one hourly limit of GitHub calls. */
const OUTDATED_EVERY = 5;

export interface Waiting {
  /** The newer head of the pull request, or null. It asks GitHub, so only every OUTDATED_EVERY-th minute. */
  outdatedBy: () => string | null;
  /** Called once a minute while the commit is on its way. */
  say: (minutes: number, mib: number | null) => void;
  everyMs?: number;
}

/**
 * Brings the commit to gad and only then asks for the slot. A commit that cannot be brought asks for none. While it is on its
 * way, the run says so once a minute, and every fifth minute asks for a newer head of the pull request, which ends it.
 */
export async function sourceThenSlot<S, G>(bring: (t: Transfer) => Promise<S>, ask: () => Promise<G>, w: Waiting): Promise<{ source: S; got: G } | { outdated: string } | { failed: string }> {
  const end = new AbortController();
  let mib: number | null = null, minutes = 0, newer: string | null = null;
  let stop!: () => void;
  const stopped = new Promise<null>((ok) => (stop = () => ok(null)));
  const timer = setInterval(() => {
    if (++minutes % OUTDATED_EVERY === 0) newer = w.outdatedBy();
    if (newer) {
      end.abort();
      stop();
    } else w.say(minutes, mib);
  }, w.everyMs ?? 60_000);
  let brought: { source: S } | null;
  try {
    brought = await Promise.race([bring({ signal: end.signal, onMiB: (n) => (mib = n) }).then((source) => ({ source })), stopped]);
  } catch (e) {
    return newer ? { outdated: newer } : { failed: e instanceof Error ? e.message : String(e) };
  } finally {
    clearInterval(timer);
  }
  return brought ? { source: brought.source, got: await ask() } : { outdated: newer! };
}
