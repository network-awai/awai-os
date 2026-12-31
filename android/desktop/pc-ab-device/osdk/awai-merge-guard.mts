#!/usr/bin/env node
/**
 * No merge without the official checks (AWAI-5054), for the pull requests of one repository.
 *
 *   node awai-merge-guard.mts check --pr <org/repo#N>                     # by hand: exit 0 when it may be merged, else 1
 *   node awai-merge-guard.mts except --pr <org/repo#N> --reason "<why>"    # one merge while the check machine does not answer
 *   node awai-merge-guard-hook.mts                                         # before a shell command of an agent, its JSON on stdin
 *   node awai-merge-guard.mts line                                         # the line for the settings of an agent program
 *
 * The hook looks only at `gh pr merge` and the merge calls of `gh api`, and only for the repositories in GUARDED. Every other
 * command goes on without a request to GitHub. A merge is refused with one line that names the checks without a green result and
 * how they are started. When GitHub does not answer, only this merge is refused. It never merges, approves or sets a result.
 *
 * It is a net against forgetting, not a lock: a merge on the website, in a script or through another program is not seen here.
 * awai-unchecked-merges.mts finds those afterwards.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { merges, type Ask, type Found } from "./awai-merge-guard-words.mts";
import { queueOf } from "./awai-pr-check-agent.mts";
import { namesOf, stateAt, type Status } from "./awai-unchecked-merges.mts";

export const GUARDED: ReadonlySet<string> = new Set(["cloud-itonami/itonami"]);
/** An exception is for one commit and ends by itself. */
export const EXCEPTION_MS = 2 * 3600_000;
const SHA = /^[0-9a-f]{40}$/, CALL_MS = 8_000, ALL_MS = 60_000, MIN_REASON = 15;

export interface Exception { repo: string; pr: number; sha: string; reason: string; at: string }
export interface World {
  now(): number;
  gh(args: string[]): { ok: boolean; text: string };
  /** The address of `origin` of a folder, empty when there is none. */
  origin(cwd: string): string;
  exceptions(): string;
  note(e: Exception): void;
  /** Whether the check machine answers. */
  machine(): boolean;
  program(name: string): string;
}

const json = <T,>(text: string): T | null => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

interface Pull { number: number; state: string; head: { sha: string }; base: { ref: string; repo: { full_name: string; default_branch: string } } }

const NO_ANSWER = "GitHub did not answer, so nobody knows whether the checks are green; try again in a minute";
type Seen = { sha: string; lacks: string[]; runs: boolean } | { why: string } | "free";

/** The checks a pull request still lacks. "free": it does not go to the default branch. */
export function look(w: World, repo: string, pr: number): Seen {
  const answer = w.gh([`repos/${repo}/pulls/${pr}`]), p = answer.ok ? json<Pull>(answer.text) : null;
  if (!p || !SHA.test(p.head?.sha ?? "") || !p.base?.repo) return { why: NO_ANSWER };
  if (p.base.ref !== p.base.repo.default_branch) return "free";
  const list = (ref: string) => w.gh([`repos/${repo}/contents/.awai/ci.json?ref=${encodeURIComponent(ref)}`, "-H", "Accept: application/vnd.github.raw"]);
  const main = list(p.base.ref);
  if (!main.ok) return { why: "the list of checks of the default branch (.awai/ci.json) cannot be read" };
  const wanted = namesOf(main.text, "pr"), head = list(p.head.sha), own = head.ok ? namesOf(head.text, "pr") : null;
  if (!wanted?.length) return { why: "the list of checks of the default branch (.awai/ci.json) cannot be read" };
  const got = w.gh([`repos/${repo}/commits/${p.head.sha}/statuses?per_page=100`, "--paginate", "--slurp"]);
  const pages = got.ok ? json<Array<Array<{ context: string; state: string; created_at: string }>>>(got.text) : null;
  if (!Array.isArray(pages)) return { why: NO_ANSWER };
  const statuses: Status[] = pages.flat().map((s) => ({ context: s.context, state: s.state, createdAt: s.created_at }));
  // the list of the default branch counts, and what the pull request adds to it
  const far = "9999-12-31T00:00:00Z", states = [...new Set([...wanted, ...(own ?? [])])].map((id) => [id, stateAt(statuses, id, far)] as const).filter(([, s]) => s !== "success");
  return { sha: p.head.sha, lacks: states.map(([id, s]) => `${id} (${s})`), runs: states.length > 0 && states.every(([, s]) => s === "running") };
}

export function excepted(w: World, repo: string, pr: number, sha: string): boolean {
  return w.exceptions().split("\n").some((l) => {
    const e = json<Exception>(l), age = e ? w.now() - Date.parse(e.at) : NaN;
    return Boolean(e) && e!.repo === repo && e!.pr === pr && e!.sha === sha && age >= 0 && age < EXCEPTION_MS;
  });
}

/** Why a merge is refused, in one line, or null when it may go on. `push`: the same command changes a branch; `head`: the commit it insists on. */
export function refusal(w: World, repo: string, pr: number, push = false, head = ""): string | null {
  const seen = look(w, repo, pr), name = `${repo}#${pr}`;
  if (seen === "free") return null;
  if ("why" in seen) return `Not merged: ${name}. ${seen.why}.`;
  // the checks seen now are those of the commit before the push
  if (push && head !== seen.sha) return `Not merged: ${name}. The same command pushes, and the new commit has no checks yet. Push first, wait for the checks, then merge.`;
  if (!seen.lacks.length) return null;
  // also when it became red after the exception was written
  if (!seen.lacks.some((l) => l.endsWith("(red)")) && excepted(w, repo, pr, seen.sha)) return null;
  const node = "node --no-warnings", start = `${node} ${w.program("awai-repo-ci.mts")} run --pr ${name} --execute --publish --wait-min 60`;
  return `Not merged: ${name} at ${seen.sha.slice(0, 10)} has no green result for ${seen.lacks.join(", ")}. `
    + (seen.runs ? "They run already: wait for them, then merge." : `Start them: ${start} . Merge when all are green.`)
    + ` Only when the check machine does not answer: ${node} ${w.program("awai-merge-guard.mts")} except --pr ${name} --reason "<why>"`;
}

/** Which guarded pull request a merge is about; null when it is about none, a text when that cannot be told. */
export function targetOf(w: World, a: Ask): { repo: string; pr: number } | string | null {
  let { repo, pr } = a;
  if (a.id) {
    const r = w.gh(["graphql", "-f", "query=query($id:ID!){node(id:$id){...on PullRequest{number repository{nameWithOwner}}}}", "-f", `id=${a.id}`]);
    const n = json<{ data?: { node?: { number?: number; repository?: { nameWithOwner: string } } } }>(r.text)?.data?.node;
    // an id that GitHub does not know cannot be merged either
    if (!n?.repository) return null;
    repo = n.repository.nameWithOwner.toLowerCase();
    pr = n.number ?? null;
  }
  if (repo === "") repo = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(w.origin(a.cwd).trim())?.[1]?.toLowerCase() ?? null;
  if (repo === null || !GUARDED.has(repo)) return null;
  if (pr === null && a.name !== undefined) {
    // a branch, or the branch of the folder
    const r = w.gh(["--view", a.name, repo, a.cwd]);
    pr = r.ok ? json<{ number: number }>(r.text)?.number ?? null : null;
  }
  return pr === null ? `Not merged: the command does not say which pull request of ${repo} it means. Write its number: gh pr merge <number> -R ${repo}` : { repo, pr };
}

/** The first reason to refuse a command, or null. It ends before the agent program stops waiting (120 s), which would let the command go on. */
export function judge(w: World, command: string, cwd: string): string | null {
  if (!/merge/i.test(command) || !/\bgh\b/.test(command)) return null;
  const done = new Set<string>(), began = w.now(), found: Found = { push: false };
  for (const a of merges(command, cwd, found)) {
    if (w.now() - began > ALL_MS) return "Not merged: looking at so many merges in one command takes too long. Merge them one at a time.";
    const t = targetOf(w, a);
    if (t === null) continue;
    if (typeof t === "string") return t;
    const key = `${t.repo}#${t.pr}${found.push ? ` ${a.head ?? ""}` : ""}`;
    if (done.has(key)) continue;
    done.add(key);
    const why = refusal(w, t.repo, t.pr, found.push, a.head);
    if (why) return why;
  }
  return null;
}

/**
 * What an agent program sends before a tool call, and the answer that refuses it; empty when the call goes on.
 * Claude Code and Codex: `tool_input.command`. Antigravity: `toolCall.args.CommandLine`, with an answer of another form.
 */
export function hook(w: World, input: string): string {
  const i = json<{ tool_input?: Record<string, unknown>; toolCall?: { args?: Record<string, unknown> }; cwd?: unknown }>(input);
  const antigravity = i?.toolCall !== undefined, t = antigravity ? i!.toolCall!.args : i?.tool_input;
  const command = antigravity ? t?.CommandLine : t?.command;
  if (typeof command !== "string") return "";
  const cwd = [t?.Cwd, t?.workdir, i?.cwd].find((x): x is string => typeof x === "string" && x !== "") ?? process.cwd();
  const why = judge(w, command, cwd);
  if (!why) return "";
  return JSON.stringify(antigravity ? { decision: "deny", reason: why } : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
}

/** Writes one exception down. It is given only while the check machine does not answer. */
export function except(w: World, repo: string, pr: number, reason: string): { ok: boolean; text: string } {
  const why = reason.replace(/\s+/g, " ").trim();
  if (!GUARDED.has(repo)) return { ok: false, text: `${repo} is not guarded; no exception is needed.` };
  if (why.length < MIN_REASON) return { ok: false, text: "No exception: write the reason in a few words." };
  if (w.machine()) return { ok: false, text: "No exception: the check machine answers. Start the checks and wait for them." };
  const seen = look(w, repo, pr);
  if (seen === "free") return { ok: false, text: "No exception is needed: it does not go to the default branch." };
  if ("why" in seen) return { ok: false, text: `No exception: ${seen.why}.` };
  if (seen.lacks.some((l) => l.endsWith("(red)"))) return { ok: false, text: `No exception: a check is red: ${seen.lacks.join(", ")}.` };
  w.note({ repo, pr, sha: seen.sha, reason: why, at: new Date(w.now()).toISOString() });
  return { ok: true, text: `Written down: ${repo}#${pr} at ${seen.sha.slice(0, 10)} may be merged within two hours without ${seen.lacks.join(", ") || "a missing check"}. Its checks are made up afterwards on the default branch.` };
}

function thisMac(): World {
  const dir = join(homedir(), ".local/state/awai-merge-guard"), file = join(dir, "exceptions.jsonl");
  const program = (name: string): string => fileURLToPath(new URL(`./${name}`, import.meta.url));
  const call = (cmd: string, args: string[], timeout = CALL_MS, cwd?: string) => spawnSync(cmd, args, { encoding: "utf8", timeout, cwd, maxBuffer: 32 * 1024 * 1024 });
  return {
    now: () => Date.now(),
    gh: (args) => {
      const [first, name, repo, cwd] = args;
      const r = first === "--view" ? call("gh", ["pr", "view", ...(name ? [name, "-R", repo!] : []), "--json", "number"], CALL_MS, existsSync(cwd!) ? cwd : undefined) : call("gh", ["api", ...args]);
      return { ok: r.status === 0, text: r.stdout ?? "" };
    },
    origin: (cwd) => call("git", ["-C", cwd, "remote", "get-url", "origin"]).stdout ?? "",
    exceptions: () => (existsSync(file) ? readFileSync(file, "utf8") : ""),
    note: (e) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      appendFileSync(file, `${JSON.stringify(e)}\n`, { mode: 0o600 });
    },
    machine: () => queueOf(call(process.execPath, ["--no-warnings", program("awai-repo-ci.mts"), "queue"], 60_000).stdout ?? "") !== null,
    program,
  };
}

const withPath = (): void => void (process.env.PATH = `/opt/homebrew/bin:/usr/bin:/bin:${process.env.PATH ?? ""}`);

/** For awai-merge-guard-hook.mts. */
export function answer(input: string): string {
  withPath();
  return hook(thisMac(), input);
}

/**
 * The line for the settings of an agent program. It starts node only for a command with the words of a merge, and ends with 0
 * whatever happens: without node, with a wrong path or after the folder was removed, every command goes on.
 */
export const settingsLine = (folder: string, node = "/opt/homebrew/bin/node"): string =>
  `i=$(cat); case "$i" in *gh*erge*|*erge*gh*) printf %s "$i" | "${node}" --no-warnings "${folder}/awai-merge-guard-hook.mts";; esac; exit 0`;

/** Never 2: an agent program would read that as "refuse". */
const USAGE = 64;

function main(): number {
  withPath();
  const [cmd, ...args] = process.argv.slice(2), flag = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  if (cmd === "line") {
    console.log(settingsLine(realpathSync(fileURLToPath(new URL(".", import.meta.url)))));
    return 0;
  }
  const m = /^([\w.-]+\/[\w.-]+)#([1-9]\d*)$/.exec(flag("--pr") ?? "");
  if (!m || (cmd !== "check" && cmd !== "except")) {
    console.error('usage: awai-merge-guard.mts check --pr org/repo#N | except --pr org/repo#N --reason "why" | line');
    return USAGE;
  }
  const repo = m[1]!.toLowerCase(), pr = Number(m[2]);
  if (cmd === "except") {
    const r = except(thisMac(), repo, pr, flag("--reason") ?? "");
    console.log(r.text);
    return r.ok ? 0 : 1;
  }
  const why = GUARDED.has(repo) ? refusal(thisMac(), repo, pr) : null;
  console.log(why ?? `${repo}#${pr} may be merged.`);
  return why ? 1 : 0;
}

/** Also when it is started through a link. */
const isDirect = (): boolean => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return basename(process.argv[1] ?? "") === "awai-merge-guard.mts";
  }
};

if (isDirect()) process.exit(main());
