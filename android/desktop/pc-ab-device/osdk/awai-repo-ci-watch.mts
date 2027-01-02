#!/usr/bin/env node
// Awai repo CI watch agent (AWAI-4466 / codex:awai-ci-execution-plane).
//
// STATUS (AWAI-5085): The resident LaunchAgent `network.awai.repo-ci-watch` is retired / superseded
// by `awai-pr-check-agent.mts` (AWAI-4952, precheck-driven, no resident LaunchAgent) and
// `awai-unchecked-merges.mts` (AWAI-5054). Both read the shared `awai-repo-ci-watch.json` validated
// here (`validateWatchList`). Do NOT install or load `network.awai.repo-ci-watch` alongside
// `awai-pr-check-agent` on 21mbp. This module also hosts the `gad@gad` benchmark contention guard
// (`checkBenchmarkContention`) used by `awai-repo-ci.mts watch`.
//
// `awai-repo-ci.mts watch` is the legacy event source for repositories without hosted CI:
// every 5 minutes it runs one `watch --once --execute` pass over the repositories in
// awai-repo-ci-watch.json. Jobs execute on gad (`--network none`) and their result is the commit
// status `awai-vm/<job>` on the PR head. The list is repository-agnostic: any owned repository
// with `.awai/ci.json` joins by one line.
//
//   node awai-repo-ci-watch.mts plan     [--commit <rev>]   # what install would do (read-only)
//   node awai-repo-ci-watch.mts install  [--commit <rev>]   # release from a merged awai-os commit
//   node awai-repo-ci-watch.mts verify                       # installed release == its commit (sha256)
//   node awai-repo-ci-watch.mts rollback                     # previous release back, reload
//   node awai-repo-ci-watch.mts uninstall                    # stop the agent, keep releases
//
// The release is `git archive <commit> android/desktop/pc-ab-device/osdk` from the local awai-os
// repository (default ~/github/network-awai/awai-os, commit default origin/main), so only merged,
// committed files run. No secrets are read or written (ADR-0093); gh and ssh use their own stores.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WATCH_SCHEMA = "awai-repo-ci-watch.v1" as const;
export const LABEL = "network.awai.repo-ci-watch" as const;
export const OSDK_PATH = "android/desktop/pc-ab-device/osdk" as const;
export const START_INTERVAL_SEC = 300;
export const OWNED_ORGS: ReadonlySet<string> = new Set(["cloud-itonami", "network-awai", "kotoba-lang", "com-junkawasaki"]);
/** Always `gad@gad`, never bare `gad` (Rule 38). */
export const GAD_BENCHMARK_HOST = "gad@gad" as const;
/** Benchmark list units that contend with CI runs; idle `k1124-disk`/`k1124-proxy` must never match. */
export const BENCHMARK_LIST_UNITS = ["k1124-list.service", "k1139-list.service"] as const;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface BenchmarkContentionResult {
  defer: boolean;
  activeUnits: string[];
  host: typeof GAD_BENCHMARK_HOST;
  probeError?: string;
}

export type CommandRunner = (
  cmd: string,
  args: string[],
) => { status: number | null; stdout: string | Buffer; stderr?: string | Buffer; error?: Error };

/**
 * Parses `systemctl --user is-active k1124-list.service k1139-list.service` stdout.
 * Fail-safe: only defers when a queried `*-list` unit reports exact state `active`.
 * Ignores `inactive`, `failed`, `unknown`/absent, empty output, and any extra units
 * (such as idle `k1124-disk.service` or `k1124-proxy.service`).
 */
export function parseActiveBenchmarkUnits(
  stdout: string,
  units: readonly string[] = BENCHMARK_LIST_UNITS,
): string[] {
  const lines = stdout.split(/\r?\n/);
  const active: string[] = [];
  for (let i = 0; i < units.length; i++) {
    if (lines[i]?.trim() === "active") active.push(units[i]!);
  }
  return active;
}

function defaultSshRunner(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
}

/**
 * Checks whether benchmark list runs are active on `gad@gad` (Rule 38: never bare `gad`).
 * Fail-safe: only defers when `k1124-list.service` or `k1139-list.service` reports `active`.
 * SSH errors, timeouts, `inactive`, `failed`, and absent units proceed without deferral.
 */
export function checkBenchmarkContention(runner: CommandRunner = defaultSshRunner): BenchmarkContentionResult {
  const r = runner("ssh", [
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=8",
    GAD_BENCHMARK_HOST,
    "systemctl", "--user", "is-active",
    ...BENCHMARK_LIST_UNITS,
  ]);
  if (r.error || r.status === 255) {
    const msg = r.error?.message ?? (r.stderr ? String(r.stderr).trim().slice(0, 200) : `ssh exit ${r.status}`);
    return { defer: false, activeUnits: [], host: GAD_BENCHMARK_HOST, probeError: msg };
  }
  const activeUnits = parseActiveBenchmarkUnits(String(r.stdout ?? ""), BENCHMARK_LIST_UNITS);
  return { defer: activeUnits.length > 0, activeUnits, host: GAD_BENCHMARK_HOST };
}

/** Emits a structured deferral line when benchmark contention pauses a watch pass. */
export function formatWatchDeferred(contention: BenchmarkContentionResult): string {
  return JSON.stringify({
    watchDeferred: true,
    reason: "benchmark-contention",
    host: contention.host,
    activeUnits: contention.activeUnits,
    at: new Date().toISOString(),
  });
}

export interface WatchList {
  schema: typeof WATCH_SCHEMA;
  note?: string;
  repos: string[];
}

/** Fail-closed validation of the watch list: owned orgs only, no gftd/mithril, no duplicates. */
export function validateWatchList(raw: unknown): { ok: true; list: WatchList } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const w = raw as Partial<WatchList> | null;
  if (!w || typeof w !== "object") return { ok: false, errors: ["watch list must be an object"] };
  if (w.schema !== WATCH_SCHEMA) errors.push(`schema must be ${WATCH_SCHEMA}`);
  if (!Array.isArray(w.repos) || w.repos.length === 0) errors.push("repos must be a non-empty array");
  const seen = new Set<string>();
  for (const r of w.repos ?? []) {
    if (typeof r !== "string" || !REPO_RE.test(r)) {
      errors.push(`invalid repo '${String(r)}'`);
      continue;
    }
    if (!OWNED_ORGS.has(r.split("/")[0]!) || /gftd|mithril/i.test(r)) errors.push(`repo '${r}' is outside the owned CI scope`);
    if (seen.has(r)) errors.push(`duplicate repo '${r}'`);
    seen.add(r);
  }
  return errors.length ? { ok: false, errors } : { ok: true, list: w as WatchList };
}

export interface AgentPaths {
  root: string;
  releases: string;
  plist: string;
  log: string;
  state: string;
}

export function agentPaths(home: string = homedir()): AgentPaths {
  const root = join(home, ".local/share/awai-repo-ci-watch");
  return {
    root,
    releases: join(root, "releases"),
    plist: join(home, "Library/LaunchAgents", `${LABEL}.plist`),
    log: join(home, "Library/Logs/awai-repo-ci-watch.log"),
    state: join(root, "state.json"),
  };
}

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** LaunchAgent for one release: one `watch --once --execute` pass per interval (launchd never overlaps runs). */
export function renderPlist(input: { node: string; releaseOsdk: string; log: string; path: string }): string {
  const args = [
    input.node,
    join(input.releaseOsdk, "awai-repo-ci.mts"),
    "watch",
    "--repos-file",
    join(input.releaseOsdk, "awai-repo-ci-watch.json"),
    "--execute",
    "--once",
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>WorkingDirectory</key><string>${xml(input.releaseOsdk)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(input.path)}</string>
  </dict>
  <key>StartInterval</key><integer>${START_INTERVAL_SEC}</integer>
  <key>RunAtLoad</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>${xml(input.log)}</string>
  <key>StandardErrorPath</key><string>${xml(input.log)}</string>
</dict>
</plist>
`;
}

export function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

interface State {
  schema: "awai-repo-ci-watch-state.v1";
  current: string | null;
  previous: string | null;
  installedAt: string;
}

function readState(p: AgentPaths): State | null {
  return existsSync(p.state) ? (JSON.parse(readFileSync(p.state, "utf8")) as State) : null;
}

function run(cmd: string, args: string[], input?: Buffer) {
  const r = spawnSync(cmd, args, { input, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 1, stdout: r.stdout ?? Buffer.alloc(0), stderr: (r.stderr ?? Buffer.alloc(0)).toString("utf8") };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function repoDir(): string {
  return process.env.AWAI_OS_REPO ?? join(homedir(), "github/network-awai/awai-os");
}

function resolveCommit(rev: string): string {
  const r = run("git", ["-C", repoDir(), "rev-parse", "--verify", `${rev}^{commit}`]);
  if (r.status !== 0) throw new Error(`cannot resolve ${rev} in ${repoDir()}: ${r.stderr.trim()}`);
  return r.stdout.toString("utf8").trim();
}

/** Every committed file of the osdk dir at `commit`, with its git blob content sha256. */
function committedFiles(commit: string): Map<string, string> {
  const ls = run("git", ["-C", repoDir(), "ls-tree", "-r", "--name-only", commit, `${OSDK_PATH}/`]);
  if (ls.status !== 0) throw new Error(`ls-tree failed: ${ls.stderr}`);
  const out = new Map<string, string>();
  for (const path of ls.stdout.toString("utf8").split("\n").filter(Boolean)) {
    const blob = run("git", ["-C", repoDir(), "show", `${commit}:${path}`]);
    if (blob.status !== 0) throw new Error(`git show ${path} failed`);
    out.set(path.slice(OSDK_PATH.length + 1), sha256(blob.stdout));
  }
  return out;
}

function releaseOsdk(p: AgentPaths, commit: string): string {
  return join(p.releases, commit.slice(0, 12), OSDK_PATH);
}

function verifyRelease(p: AgentPaths, commit: string): string[] {
  const dir = releaseOsdk(p, commit);
  const bad: string[] = [];
  for (const [rel, want] of committedFiles(commit)) {
    const f = join(dir, rel);
    const got = existsSync(f) ? sha256(readFileSync(f)) : "missing";
    if (got !== want) bad.push(`${rel}: ${got} (commit ${want})`);
  }
  return bad;
}

function launchctl(args: string[]) {
  return run("launchctl", args);
}

function domain(): string {
  return `gui/${process.getuid?.() ?? 501}`;
}

function load(p: AgentPaths, commit: string): void {
  const plist = renderPlist({
    node: process.execPath,
    releaseOsdk: releaseOsdk(p, commit),
    log: p.log,
    path: "/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  });
  launchctl(["bootout", `${domain()}/${LABEL}`]);
  mkdirSync(resolve(p.plist, ".."), { recursive: true });
  writeFileSync(p.plist, plist);
  const r = launchctl(["bootstrap", domain(), p.plist]);
  if (r.status !== 0) throw new Error(`launchctl bootstrap failed: ${r.stderr.trim()}`);
}

function install(p: AgentPaths, rev: string, dryRun: boolean): Record<string, unknown> {
  const commit = resolveCommit(rev);
  const mb = run("git", ["-C", repoDir(), "merge-base", "--is-ancestor", commit, "origin/main"]);
  if (mb.status !== 0) throw new Error(`${commit} is not on origin/main (only merged commits are installed)`);
  const listRaw = run("git", ["-C", repoDir(), "show", `${commit}:${OSDK_PATH}/awai-repo-ci-watch.json`]);
  if (listRaw.status !== 0) throw new Error("awai-repo-ci-watch.json is missing at that commit");
  const v = validateWatchList(JSON.parse(listRaw.stdout.toString("utf8")));
  if (!v.ok) throw new Error(`watch list invalid: ${v.errors.join("; ")}`);
  const state = readState(p);
  const plan = { commit, repos: v.list.repos, release: releaseOsdk(p, commit), previous: state?.current ?? null, plist: p.plist, log: p.log };
  if (dryRun) return { phase: "VALIDATE_ONLY", ...plan };

  const dest = join(p.releases, commit.slice(0, 12));
  if (!existsSync(dest)) {
    const tmp = `${dest}.partial`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const tar = run("git", ["-C", repoDir(), "archive", "--format=tar", commit, `${OSDK_PATH}/`]);
    if (tar.status !== 0) throw new Error(`git archive failed: ${tar.stderr}`);
    const x = run("tar", ["-x", "-C", tmp], tar.stdout);
    if (x.status !== 0) throw new Error(`tar -x failed: ${x.stderr}`);
    renameSync(tmp, dest);
  }
  const bad = verifyRelease(p, commit);
  if (bad.length) throw new Error(`release does not match ${commit}: ${bad.slice(0, 5).join("; ")}`);
  load(p, commit);
  const next: State = {
    schema: "awai-repo-ci-watch-state.v1",
    current: commit,
    previous: state?.current && state.current !== commit ? state.current : (state?.previous ?? null),
    installedAt: new Date().toISOString(),
  };
  writeFileSync(p.state, `${JSON.stringify(next, null, 2)}\n`);
  return { phase: "VALIDATE_AND_EXECUTE", ...plan, previous: next.previous, filesVerified: committedFiles(commit).size };
}

function main(): void {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "plan";
  const p = agentPaths();
  const rev = flag(args, "--commit") ?? "origin/main";
  let out: Record<string, unknown>;
  if (cmd === "plan" || cmd === "install") {
    out = install(p, rev, cmd === "plan");
  } else if (cmd === "verify") {
    const s = readState(p);
    if (!s?.current) throw new Error("not installed");
    const bad = verifyRelease(p, s.current);
    const listed = launchctl(["print", `${domain()}/${LABEL}`]).status === 0;
    out = { commit: s.current, previous: s.previous, filesMatch: bad.length === 0, mismatches: bad, loaded: listed };
    console.log(JSON.stringify(out, null, 2));
    process.exit(bad.length === 0 && listed ? 0 : 1);
  } else if (cmd === "rollback") {
    const s = readState(p);
    if (!s?.previous) throw new Error("no previous release to roll back to");
    if (verifyRelease(p, s.previous).length) throw new Error("previous release no longer matches its commit");
    load(p, s.previous);
    writeFileSync(p.state, `${JSON.stringify({ ...s, current: s.previous, previous: s.current, installedAt: new Date().toISOString() }, null, 2)}\n`);
    out = { rolledBackTo: s.previous };
  } else if (cmd === "uninstall") {
    launchctl(["bootout", `${domain()}/${LABEL}`]);
    if (existsSync(p.plist)) renameSync(p.plist, `${p.plist}.uninstalled-${Date.now()}`);
    out = { uninstalled: LABEL, releasesKept: existsSync(p.releases) ? readdirSync(p.releases) : [] };
  } else {
    console.error("usage: awai-repo-ci-watch.mts plan|install [--commit rev] | verify | rollback | uninstall");
    process.exit(2);
  }
  console.log(JSON.stringify(out, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`[awai-repo-ci-watch] ${(e as Error).message}`);
    process.exit(1);
  }
}
