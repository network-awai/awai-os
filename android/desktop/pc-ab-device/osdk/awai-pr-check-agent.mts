#!/usr/bin/env node
/**
 * The pull request check agent (AWAI-4952): open pull requests get the official check by themselves, and a model of our own
 * explains the red ones in one comment.
 *
 *   node awai-pr-check-agent.mts look [--only org/repo]   # what a pass would do; starts and writes nothing
 *   node awai-pr-check-agent.mts pass [--only org/repo]   # one pass
 *   node awai-pr-check-agent.mts status                    # what it did last, and whether it is on
 *   node awai-pr-check-agent.mts off | on                  # stop it, or let it work again
 *
 * One pass, some seconds to some minutes long, then the program ends. It is started by the precheck of an Orca automation,
 * so there is no resident job. A pass (1) reads the results of the checks it started before, and (2) starts at most one new
 * check, as a process of its own that ends with the check. The pass always ends with exit 1, "nothing to do for an agent":
 * the model is asked here, without tools, and no agent with a shell is started.
 *
 * The check decides and publishes its result itself (awai-repo-ci.mts). Nothing here sets a commit status, approves or merges.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_CI_LEDGER, REPO_CI_RETRY_POLICY, pendingRepoCiJobs, readSpec, tierJobIds, validateRepoCiSpec, type RepoCiRetryPolicy } from "./awai-repo-ci.mts";
import { gad, q } from "./awai-pr-ci.mts";
import { validateWatchList } from "./awai-repo-ci-watch.mts";
import { MARKER, changedLines, comment, question, readAnswer, type RedCheck } from "./awai-pr-check-text.mts";

export const MODEL = "qwen4-35b-a3b";
/** Our own accounts. A pull request of anybody else, a bot included, is left to a person. */
export const AUTHORS: ReadonlySet<string> = new Set(["com-junkawasaki"]);
/** Never checked and never written on, with the reason. */
export const NEVER: ReadonlyMap<string, string> = new Map([["cloud-itonami/itonami#581", "owner's order"]]);
/** Below this much free disk on the check machine no new check is started; one that runs goes on. */
export const MIN_FREE_GIB = 35;
/** A long Android build writes this file when it is ready and waits for room: {"by": "<issue>", "until": "<ISO time>"}. */
export const GOES_FIRST = join(dirname(REPO_CI_LEDGER), "android-build-waits.json");
/** It asks for three hours at most, so a time further away is a mistake and does not count. */
const MAX_FIRST_MS = 3 * 3600_000 + 5 * 60_000;
/** New checks of others go first, but not for ever: after this time without a turn the next one queues behind them. */
export const TURN_MS = 30 * 60_000;
/** Checks that gave no result at all (no room, no answer) are started again this often; a red result stands. */
export const MAX_STARTS = 3;
const RETRY: RepoCiRetryPolicy = { ...REPO_CI_RETRY_POLICY, failure: { ...REPO_CI_RETRY_POLICY.failure, maxRetries: 0 } };
const MAX_READS = 3, KEEP_MS = 14 * 24 * 3600_000, WAIT_MIN = 120;
const SHA = /^[0-9a-f]{40}$/;

export interface Pull {
  number: number;
  title: string;
  draft?: boolean;
  updated_at: string;
  user: { login: string } | null;
  head: { sha: string; repo: { full_name: string } | null };
}

export interface Run {
  repo: string;
  pr: number;
  title: string;
  sha: string;
  /** null: all checks of the commit. */
  job: string | null;
  starts: number;
  startedAt: string;
  pid: number;
  out: string;
  /** Missing while it runs or waits to be read. */
  end?: string;
  reads?: number;
}

export interface Ticket { repo: string; runId: string; state: string; alive: boolean }
/** What the check machine says. `freeGiB` is null when it did not say it; `first` is who asked to go before new checks. */
export interface Queue { tickets: Ticket[]; freeGiB: number | null; first?: string | null }

/** The world around a pass, so that a test can stand in for it. */
export interface World {
  dir: string;
  words: string[];
  now(): number;
  gh(args: string[], input?: string): { ok: boolean; text: string };
  spec(repo: string, sha: string): Promise<{ text: string } | { none: true } | { refused: string }>;
  queue(): Queue | null;
  start(args: string[], out: string): number;
  alive(pid: number): boolean;
  ask(messages: unknown): Promise<string | null>;
}

/** Why a pull request is left alone, or null. */
export function leftAlone(repo: string, p: Pull): string | null {
  const never = NEVER.get(`${repo}#${p.number}`);
  if (never) return never;
  if (p.head?.repo?.full_name !== repo) return "it comes from another repository";
  if (!p.user || !AUTHORS.has(p.user.login)) return "it is not by one of our own accounts";
  if (!SHA.test(p.head.sha) || !Number.isInteger(p.number)) return "its commit is not readable";
  return p.draft ? "it is a draft" : null;
}

const json = <T,>(text: string): T | null => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

function runs(w: World): Array<{ file: string; run: Run }> {
  const dir = join(w.dir, "runs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).flatMap((f) => {
    const run = json<Run>(readFileSync(join(dir, f), "utf8"));
    return run ? [{ file: join(dir, f), run }] : [];
  });
}

function save(file: string, value: unknown): void {
  writeFileSync(`${file}.new`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

type Owed = { jobs: string[]; all: boolean } | { why: string; settled?: boolean };

/** The checks a commit is still owed, from its own statuses. */
async function owed(w: World, repo: string, sha: string): Promise<Owed> {
  const spec = await w.spec(repo, sha);
  if ("none" in spec) return { why: "this commit names no checks", settled: true };
  if ("refused" in spec) return { why: "GitHub did not answer" };
  const valid = validateRepoCiSpec(json(spec.text));
  if (!valid.ok) return { why: "the list of checks of this commit is not valid", settled: true };
  const statuses = w.gh([`repos/${repo}/commits/${sha}/statuses?per_page=100`]);
  const list = statuses.ok ? json<Array<{ context: string; state: string; updated_at?: string }>>(statuses.text) : null;
  if (!Array.isArray(list)) return { why: "GitHub did not answer" };
  const all = tierJobIds(valid.spec.jobs, "pr");
  const jobs = pendingRepoCiJobs(all, list, w.now(), RETRY);
  if (jobs.length) return { jobs, all: jobs.length === all.length };
  const newest = (id: string) => list.find((s) => s.context === `awai-vm/${id}`)?.state;
  const red = all.filter((id) => newest(id) === "failure");
  return { why: red.length ? `it has a result: red (${red.join(", ")})` : all.every((id) => newest(id) === "success") ? "it has a result: green" : "its checks are running or have ended without a result", settled: all.every((id) => ["success", "failure"].includes(newest(id) ?? "")) };
}

export interface Line { repo: string; pr: number; sha: string; title: string; what: string; start?: string[] | null }

/** Every open pull request of a repository with what would be done, those changed last first. */
export async function survey(w: World, repo: string, tickets: Ticket[], known: Set<string>): Promise<Line[] | null> {
  const answer = w.gh([`repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=100`]);
  const pulls = answer.ok ? json<Pull[]>(answer.text) : null;
  if (!Array.isArray(pulls)) return null;
  const mine = runs(w).map((r) => r.run);
  const lines: Line[] = [];
  for (const p of pulls) {
    const line = (what: string, start?: string[] | null): void => void lines.push({ repo, pr: p.number, sha: p.head?.sha ?? "", title: p.title, what, ...(start === undefined ? {} : { start }) });
    const why = leftAlone(repo, p);
    if (why) { line(`left alone: ${why}`); continue; }
    const sha = p.head.sha;
    if (known.has(sha)) { line("nothing: its result is known"); continue; }
    if (tickets.some((t) => t.alive && t.repo === repo && t.runId.startsWith(`rci-${sha.slice(0, 12)}-`))) { line("nothing: somebody's check of this commit runs or waits"); continue; }
    const before = mine.filter((r) => r.repo === repo && r.sha === sha);
    if (before.some((r) => !r.end)) { line("nothing: its check runs, or is read next"); continue; }
    const o = await owed(w, repo, sha);
    if ("why" in o) {
      if (o.settled) known.add(sha);
      line(`nothing: ${o.why}`);
    } else if (before.length && Math.max(...before.map((r) => r.starts)) >= MAX_STARTS) line(`left alone: its check gave no result ${MAX_STARTS} times`);
    else line(o.all ? "start its check" : `start the missing checks: ${o.jobs.join(", ")}`, o.all ? null : o.jobs);
  }
  return lines;
}

/** Red checks of a finished run, or why there is nothing to say. */
export function resultOf(text: string, sha: string): { red: RedCheck[] } | { end: string } {
  const r = json<{ sha?: string; results?: Array<Record<string, any>>; code?: string; notNeeded?: unknown[] }>(text);
  if (!r) return { end: "no result" };
  if (r.sha && r.sha !== sha) return { end: "the pull request had a newer commit" };
  const results = r.results ?? [];
  if (!results.length) return { end: r.notNeeded?.length ? "green" : `no result${r.code ? ` (${r.code})` : ""}` };
  const red = results.filter((x) => x.state === "failure").map((x): RedCheck => ({ job: String(x.job), step: x.failedStep ? String(x.failedStep) : null, tail: String(x.failedTail ?? "") }));
  if (red.length) return { red };
  if (results.every((x) => x.state === "success")) return { end: "green" };
  return { end: results.some((x) => x.state === "outdated") ? "the pull request had a newer commit" : "no result" };
}

/** Reads the red checks of one commit and writes the comment. Gives back how it ended, or null to try again in a later pass. */
async function explain(w: World, repo: string, pr: number, sha: string, title: string, red: RedCheck[]): Promise<string | null> {
  const current = (): boolean | null => {
    const r = w.gh([`repos/${repo}/pulls/${pr}`]);
    const p = r.ok ? json<{ state: string; head: { sha: string } }>(r.text) : null;
    return p ? p.state === "open" && p.head.sha === sha : null;
  };
  const before = current();
  if (before === null) return null;
  if (!before) return "red; no comment, the pull request is closed or has a newer commit";
  const diff = w.gh([`repos/${repo}/pulls/${pr}`, "-H", "Accept: application/vnd.github.v3.diff"]);
  const files = changedLines(diff.ok ? diff.text : "");
  const answer = await w.ask(question(title, red, files, w.words));
  const reading = answer === null ? null : readAnswer(answer, red, files, w.words);
  if (!reading) return null;
  const list = w.gh([`repos/${repo}/issues/${pr}/comments?per_page=100`, "--paginate", "--slurp"]);
  const comments = list.ok ? json<Array<Array<{ id: number; body: string; user: { login: string } | null }>>>(list.text) : null;
  if (!comments || !current()) return null;
  const old = comments.flat().find((c) => c.body?.startsWith(MARKER) && AUTHORS.has(c.user?.login ?? ""));
  const body = JSON.stringify({ body: comment(sha, reading, MODEL, w.words) });
  const sent = old ? w.gh(["-X", "PATCH", `repos/${repo}/issues/comments/${old.id}`, "--input", "-"], body) : w.gh(["-X", "POST", `repos/${repo}/issues/${pr}/comments`, "--input", "-"], body);
  return sent.ok ? `red; ${old ? "comment changed" : "comment written"}` : null;
}

/** Since when others wait and nothing was started. A time that cannot be is now. */
function heldSince(file: string, now: number): number {
  const at = Date.parse(String((existsSync(file) ? json<{ since?: unknown }>(readFileSync(file, "utf8")) : null)?.since));
  return at <= now ? at : now;
}

export interface PassReport { at: string; read: string[]; started: string[]; lines: Line[]; notes: string[] }

export async function pass(w: World, repos: string[], execute: boolean): Promise<PassReport> {
  const report: PassReport = { at: new Date(w.now()).toISOString(), read: [], started: [], lines: [], notes: [] };
  if (existsSync(join(w.dir, "off"))) {
    report.notes.push("it is switched off");
    if (execute) return report;
  }
  const all = runs(w);
  const open = all.filter((r) => !r.run.end);
  const running = open.filter((r) => w.alive(r.run.pid));
  // 1. what has ended is read, all checks of a commit together
  const groups = Map.groupBy(open, (r) => `${r.run.repo}#${r.run.pr} ${r.run.sha}`);
  for (const [name, group] of groups) {
    if (group.some((r) => running.includes(r))) continue;
    const { repo, pr, sha, title } = group[0]!.run;
    const results = group.map((r) => resultOf(existsSync(r.run.out) ? readFileSync(r.run.out, "utf8") : "", sha));
    const red = results.flatMap((r) => ("red" in r ? r.red : []));
    if (!execute) { report.read.push(`${name}: ${red.length ? "red, would be read by the model" : "ended"}`); continue; }
    let end: string | null = null;
    if (red.length) {
      const reads = (group[0]!.run.reads ?? 0) + 1;
      end = await explain(w, repo, pr, sha, title, red) ?? (reads >= MAX_READS ? "red; no comment, the model or GitHub did not answer" : null);
      if (end === null) for (const r of group) save(r.file, { ...r.run, reads });
    }
    group.forEach((r, i) => {
      const own = results[i]!;
      const said = red.length ? end : (own as { end: string }).end;
      if (said) save(r.file, { ...r.run, end: said });
    });
    report.read.push(`${name}: ${red.length ? (end ?? "red, read again in the next pass") : results.map((r) => (r as { end: string }).end).join(", ")}`);
  }
  // 2. at most one pull request gets its check, when no other of ours runs and nobody waits
  const queue = w.queue(), tickets = queue?.tickets ?? [];
  if (!queue) report.notes.push("the check machine does not answer: nothing is started");
  const full = queue !== null && !(queue.freeGiB !== null && queue.freeGiB >= MIN_FREE_GIB);
  if (full) report.notes.push(`the check machine has ${queue.freeGiB ?? "an unknown number of"} GiB free, less than ${MIN_FREE_GIB}: nothing is started`);
  if (queue?.first) report.notes.push(`${queue.first} goes first: nothing is started`);
  const waiting = tickets.filter((t) => t.alive && t.state === "waiting").length;
  const turnFile = join(w.dir, "turn.json");
  const held = waiting ? heldSince(turnFile, w.now()) : null;
  const turn = held !== null && w.now() - held >= TURN_MS;
  if (waiting) report.notes.push(turn ? `${waiting} other checks wait, and this agent started nothing for ${Math.floor((w.now() - held) / 60_000)} minutes: the next one queues behind them` : `${waiting} other checks wait: nothing is started before them`);
  // Without an answer nobody knows who waits, so the time goes on.
  if (execute && queue) {
    if (held === null) rmSync(turnFile, { force: true });
    else save(turnFile, { since: new Date(held).toISOString() });
  }
  if (running.length) report.notes.push("a check of this agent runs: the next one is started after it");
  if (execute && (!queue || full || queue.first || (waiting && !turn) || running.length)) return report;
  const knownFile = join(w.dir, "known.json");
  const known = new Set(existsSync(knownFile) ? json<string[]>(readFileSync(knownFile, "utf8")) ?? [] : []);
  for (const repo of repos) {
    const lines = await survey(w, repo, tickets, known);
    if (!lines) { report.notes.push(`GitHub did not answer for ${repo}`); continue; }
    report.lines.push(...lines);
    const next = lines.find((l) => l.start !== undefined);
    if (!execute || !next) continue;
    const starts = 1 + Math.max(0, ...all.filter((r) => r.run.repo === repo && r.run.sha === next.sha).map((r) => r.run.starts));
    mkdirSync(join(w.dir, "runs"), { recursive: true, mode: 0o700 });
    for (const job of next.start ?? [null]) {
      const base = join(w.dir, "runs", `${repo.replace("/", "__")}-${next.pr}-${next.sha.slice(0, 12)}-${job ?? "all"}-${w.now().toString(36)}`);
      const target = job ? ["--repo", repo, "--sha", next.sha, "--for-pr", String(next.pr), "--job", job] : ["--pr", `${repo}#${next.pr}`];
      const pid = w.start(["run", ...target, "--execute", "--publish", "--wait-min", String(WAIT_MIN)], `${base}.out`);
      save(`${base}.json`, { repo, pr: next.pr, title: next.title, sha: next.sha, job, starts, startedAt: report.at, pid, out: `${base}.out` } satisfies Run);
    }
    rmSync(turnFile, { force: true });
    report.started.push(`${repo}#${next.pr} ${next.sha.slice(0, 10)}${next.start ? ` (${next.start.join(", ")})` : ""}`);
    break;
  }
  if (execute) {
    const seen = new Set(report.lines.map((l) => l.sha));
    save(knownFile, [...known].slice(-2_000).filter((s) => seen.has(s) || report.started.length));
    for (const r of all) if (r.run.end && w.now() - Date.parse(r.run.startedAt) > KEEP_MS) for (const f of [r.file, r.run.out]) rmSync(f, { force: true });
  }
  return report;
}

/** The command line of a process, empty when there is none. A number alone can belong to another program by now. */
export const commandOf = (pid: number): string => (Number.isInteger(pid) && pid > 1 ? spawnSync("/bin/ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 10_000 }).stdout ?? "" : "");

const GATEWAY = "http://127.0.0.1:18236/v1/chat/completions";

/** The answer of `awai-repo-ci.mts queue`; the free disk stands in the detail of its storage gate. */
export function queueOf(text: string): Queue | null {
  const q = json<{ tickets?: Ticket[]; gates?: Array<{ id: string; detail: string }> }>(text);
  if (!q || !Array.isArray(q.tickets)) return null;
  const free = /\broot=(\d+(?:\.\d+)?)GiB/.exec(q.gates?.find((g) => g.id === "g4-storage")?.detail ?? "");
  return { tickets: q.tickets, freeGiB: free ? Number(free[1]) : null };
}

/** Who goes first now, from the text of GOES_FIRST. A forgotten or unreadable file holds nothing up. */
export function firstOf(text: string, now: number): string | null {
  const f = json<{ by?: unknown; until?: unknown }>(text);
  const until = typeof f?.until === "string" ? Date.parse(f.until) : NaN;
  return until > now && until - now <= MAX_FIRST_MS ? (typeof f?.by === "string" && /^[A-Z]+-\d+$/.test(f.by) ? f.by : "an Android build") : null;
}

export function thisMac(name = "awai-pr-check-agent"): World {
  const here = fileURLToPath(new URL("./awai-repo-ci.mts", import.meta.url));
  const call = (cmd: string, args: string[], input?: string, timeout = 60_000) => spawnSync(cmd, args, { input, timeout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    dir: join(homedir(), ".local/state", name),
    words: [hostname(), hostname().split(".")[0]!, userInfo().username],
    now: () => Date.now(),
    gh: (args, input) => {
      const r = call("gh", ["api", ...args], input);
      return { ok: r.status === 0, text: r.stdout ?? "" };
    },
    spec: (repo, sha) => readSpec(repo, sha),
    queue: () => {
      const queue = queueOf(call(process.execPath, ["--no-warnings", here, "queue"]).stdout ?? "");
      const first = queue && gad(`cat ${q(GOES_FIRST)} 2>/dev/null || true`, undefined, 30_000);
      return first && first.status === 0 ? { ...queue, first: firstOf(first.stdout.toString("utf8"), Date.now()) } : null;
    },
    start: (args, out) => {
      const fd = openSync(out, "wx", 0o600), err = openSync(`${out}.err`, "w", 0o600);
      const child = spawn(process.execPath, ["--no-warnings", here, ...args], { detached: true, stdio: ["ignore", fd, err] });
      child.unref();
      return child.pid ?? 0;
    },
    alive: (pid) => commandOf(pid).includes("awai-repo-ci.mts"),
    ask: async (messages) => {
      try {
        const r = await fetch(GATEWAY, {
          method: "POST",
          headers: { "content-type": "application/json", "x-yamata-route-prefer": "local" },
          // no tools: the answer is text and nothing else
          body: JSON.stringify({ model: MODEL, messages, max_tokens: 2_400, temperature: 0, reasoning_effort: "none", stream: false }),
          signal: AbortSignal.timeout(240_000),
        });
        const text = r.ok ? ((await r.json()) as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content : null;
        return typeof text === "string" && text ? text : null;
      } catch {
        return null;
      }
    },
  };
}

/** One pass at a time. A lock counts only while its number belongs to a process of this program. */
export function locked<T>(dir: string, alive: (pid: number) => boolean, work: () => Promise<T>): Promise<T> | null {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "pass.pid");
  const take = (): boolean => {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx", mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  };
  if (!take()) {
    if (alive(Number(readFileSync(file, "utf8")))) return null;
    rmSync(file, { force: true });
    if (!take()) return null;
  }
  return work().finally(() => rmSync(file, { force: true }));
}

async function main(): Promise<number> {
  // Orca may start this with a bare environment, and the check program looks for gh and ssh in the PATH as well.
  process.env.PATH = `/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH ?? ""}`;
  const [cmd, ...args] = process.argv.slice(2);
  const w = thisMac();
  const last = join(w.dir, "last.json"), off = join(w.dir, "off");
  if (cmd === "off" || cmd === "on") {
    mkdirSync(w.dir, { recursive: true, mode: 0o700 });
    if (cmd === "off") writeFileSync(off, new Date().toISOString());
    else rmSync(off, { force: true });
    console.log(cmd === "off" ? "Off: no check is started and no comment is written. A check that runs already ends by itself." : "On: the next pass works again.");
    return 0;
  }
  if (cmd === "status") {
    console.log(JSON.stringify({ on: !existsSync(off), last: existsSync(last) ? json(readFileSync(last, "utf8")) : null, runs: runs(w).map(({ run: r }) => ({ repo: r.repo, pr: r.pr, sha: r.sha.slice(0, 10), job: r.job, startedAt: r.startedAt, end: r.end ?? "runs, or is read next" })) }, null, 2));
    return 0;
  }
  if (cmd !== "look" && cmd !== "pass") {
    console.error("usage: awai-pr-check-agent.mts look|pass [--only org/repo] | status | off | on");
    return 2;
  }
  const list = validateWatchList(JSON.parse(readFileSync(new URL("./awai-repo-ci-watch.json", import.meta.url), "utf8")));
  if (!list.ok) throw new Error(list.errors.join("; "));
  const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined;
  const repos = list.list.repos.filter((r) => only === undefined || r === only);
  if (!repos.length) throw new Error("--only names no repository of awai-repo-ci-watch.json");
  if (cmd === "look") {
    const r = await pass(w, repos, false);
    for (const l of r.lines) console.log(`${l.repo}#${l.pr}  ${l.sha.slice(0, 10)}  ${l.what}  | ${l.title.slice(0, 70)}`);
    for (const n of [...r.read, ...r.notes]) console.log(n);
    return 0;
  }
  const work = locked(w.dir, (pid) => commandOf(pid).includes("awai-pr-check-agent.mts"), () => pass(w, repos, true));
  if (!work) return console.log("another pass is still at work"), 1;
  const r = await work;
  save(last, { ...r, lines: r.lines.map((l) => `${l.repo}#${l.pr} ${l.what}`) });
  console.log([...r.read.map((x) => `read ${x}`), ...r.started.map((x) => `started ${x}`), ...r.notes].join("\n") || "nothing new");
  return 1; // for Orca: no agent has to be started
}

/** Also when it is started through a link. Else it would do nothing and end with 0, which means "there is work" to Orca. */
const isDirect = (): boolean => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return basename(process.argv[1] ?? "") === "awai-pr-check-agent.mts";
  }
};

if (isDirect()) {
  main().then((code) => process.exit(code), (e: Error) => {
    console.error(`[awai-pr-check-agent] ${e.message}`);
    process.exit(2);
  });
}
