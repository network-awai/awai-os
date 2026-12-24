// Brings the source of a commit from 21mbp to gad by git, so that only what gad does not have yet is sent (AWAI-4687).
//
// The link between both runs at 0.4 to 1.5 MB/s, and a full archive of itonami is 44 MB, of awai-os 249 MB: with five jobs at
// once the upload was the slowest part of a job. 21mbp fetches the one commit from GitHub into a cache repository and pushes it
// to a bare repository on gad over ssh. A public commit is fetched by gad itself, into the same place. gad gets no GitHub credential, and git checks every object against its hash.

import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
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
  return `d=${q(dir)}; ${prepareCommand(dir, sha)} | grep -qx have || flock -w 900 "$d.fetch" timeout -k 10 900 env GIT_TERMINAL_PROMPT=0 git -C "$d" -c credential.helper= fetch -q --depth=1 --no-tags ${q(origin)} ${sha}:refs/ci/${sha} >&2; `
    + `git -C "$d" cat-file -e ${sha}^{commit} && { ${trimCommand(dir)}; echo have; }`;
}

export async function fetchOnGad(sha: string, p: Pick<SourcePlaces, "origin" | "remoteDir" | "there">): Promise<"had"> {
  if (!SHA.test(sha)) throw new Error("sha must be a 40-char commit SHA");
  if ((await p.there(fetchCommand(p.remoteDir, sha, p.origin))).trim() !== "have") throw new Error("gad does not have the commit after the fetch");
  return "had";
}

/** Unpacks the commit into the work folder; a failure on either side of the pipe is a failure. */
export function unpackCommand(dir: string, sha: string, workDir: string): string {
  return `bash -c ${q(`set -o pipefail; git -C ${q(dir)} archive ${sha} | tar -x -C ${q(workDir)}`)}`;
}

function command(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=8" } });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.once("error", fail);
    p.once("close", (code) => (code === 0 ? ok(out) : fail(new Error(`${cmd} ${args.find((a) => /^(fetch|push|init)$/.test(a)) ?? ""} failed (${code}): ${err.trim().slice(-300)}`))));
  });
}

/** One process at a time per repository: the jobs of a commit then send it once. The lock of a process that ended is taken over. */
export async function alone<T>(lock: string, f: () => Promise<T>, waitMs = 20 * 60_000): Promise<T> {
  mkdirSync(dirname(lock), { recursive: true });
  for (const end = Date.now() + waitMs; ; await new Promise((ok) => setTimeout(ok, 500))) {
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
  there: (script: string) => Promise<string>;
  remoteDir: string;
}

export function placesOf(slug: string): SourcePlaces {
  if (!SLUG.test(slug)) throw new Error(`repository slug ${slug}`);
  return {
    origin: `https://github.com/${slug}`,
    cache: join(LOCAL_SOURCES, `${slug}.git`),
    remote: `ssh://${GAD_HOST.ssh}${gadSource(slug)}`,
    there: (script) => command("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ...sharedConnection(), GAD_HOST.ssh, script], 20 * 60_000),
    remoteDir: gadSource(slug),
  };
}

/** After this the repository on gad has the commit. Sends nothing when it already does. */
export async function sendCommit(sha: string, p: SourcePlaces): Promise<"had" | "sent"> {
  if (!SHA.test(sha)) throw new Error("sha must be a 40-char commit SHA");
  return alone(`${p.cache}.lock`, async () => {
    if ((await p.there(prepareCommand(p.remoteDir, sha))).trim() === "have") return "had";
    if (!existsSync(p.cache)) await command("git", ["init", "-q", "--bare", p.cache], 30_000);
    const git = (...a: string[]) => command("git", ["-C", p.cache, ...a], 40 * 60_000);
    const ref = `refs/ci/${sha}`;
    // gh gives the credential to this one fetch; it is not stored in the cache
    await git("-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "fetch", "-q", "--depth=1", "--no-tags", p.origin, `${sha}:${ref}`);
    await git("push", "-q", p.remote, `${ref}:${ref}`);
    if ((await p.there(`${prepareCommand(p.remoteDir, sha)}; ${trimCommand(p.remoteDir)}`)).trim() !== "have") throw new Error("gad does not have the commit after the push");
    await command("bash", ["-c", trimCommand(p.cache)], 60_000);
    return "sent";
  });
}
