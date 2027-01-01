#!/usr/bin/env node
/**
 * Merges that went in without their official checks (AWAI-5054): finds them, starts the checks of the default branch, and
 * says how they ended.
 *
 *   node awai-unchecked-merges.mts look [--only org/repo]    # what is there now; starts, writes and sends nothing
 *   node awai-unchecked-merges.mts pass [--only org/repo] [--tell <address> --as <address>]
 *   node awai-unchecked-merges.mts daily [--issue KEY]       # the last 24 hours in some lines; with --issue as a comment there
 *                                                            # also says when the check in front of agents' commands is broken
 *   node awai-unchecked-merges.mts status                    # what was found, and whether it is on
 *   node awai-unchecked-merges.mts off | on
 *
 * It asks GitHub for the merges of each repository since its last complete look (mostly one request) and compares the results each merged commit had at the time of its
 * merge with the checks that commit names. When one is missing, it starts the checks on the newest commit of the default
 * branch, which holds every merge before it. One such check runs at a time. `--tell` sends a message through Orca when a
 * default branch ends red, with the merges that can be the cause, or gets no result; everything else goes to the record only.
 *
 * It finds merges of pull requests. A commit pushed straight to the default branch has none and is not found.
 * It only reads from GitHub: it blocks no merge and takes none back. The check program it starts sets the usual `awai-vm/`
 * results on the commit of the default branch. Like awai-pr-check-agent.mts it is started by the
 * precheck of an Orca automation, and a pass ends with exit 1: "nothing to do for an agent".
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { tierJobIds, validateRepoCiSpec } from "./awai-repo-ci.mts";
import { validateWatchList } from "./awai-repo-ci-watch.mts";
import { MAX_STARTS, MIN_FREE_GIB, NEVER, commandOf, locked, resultOf, thisMac, type World } from "./awai-pr-check-agent.mts";

const NAME = "awai-unchecked-merges";
/** These come first, in this order; the others of awai-repo-ci-watch.json follow. */
export const FIRST: readonly string[] = ["cloud-itonami/itonami", "network-awai/network-awai-apex", "network-awai/awai-os", "network-awai/app-itonami-yataverse"];
/** The first pass looks this far back. */
export const FIRST_LOOK_MS = 24 * 3600_000;
/** Merges older than this are forgotten, together with what was found about them. */
const KEEP_MS = 14 * 24 * 3600_000;
/** Without a complete look for this long, a repository is told once: silence must not mean both "all good" and "no answer". */
export const STALE_MS = 3 * 3600_000;
export const MAX_PAGES = 10;
/** A page is read again this far back, for changes that GitHub lists a little late. */
const MARGIN_MS = 10 * 60_000;
const WAIT_MIN = 180, PREFIX = "awai-vm/", SHA = /^[0-9a-f]{40}$/;

export interface Status { context: string; state: string; createdAt: string; description?: string }
export interface Merge { number: number; mergedAt: string; head: string; merge: string; title: string; branch: string; /** null when GitHub names them for another commit only */ statuses: Status[] | null }
export interface Answer { head: string; headStatuses: Status[]; spec: string | null; required: string[]; merges: Merge[]; /** when the last pull request of the page was changed */ oldest: string | null; next: string | null }

/** One page of pull requests, those changed last first; GitHub counts it as one point. */
const QUERY = `query($o:String!,$n:String!,$after:String){repository(owner:$o,name:$n){defaultBranchRef{name branchProtectionRule{requiredStatusCheckContexts} target{oid ...on Commit{status{contexts{context state createdAt}} file(path:".awai/ci.json"){object{...on Blob{text}}}}}} pullRequests(states:MERGED,first:50,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{number updatedAt title headRefName mergedAt baseRefName headRefOid mergeCommit{oid} commits(last:1){nodes{commit{oid status{contexts{context state createdAt}}}}}}}}}`;

const json = <T,>(text: string): T | null => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

/** GitHub's answer in the few words this program needs, or null when it is not an answer. */
export function readGitHub(text: string): Answer | null {
  const repo = json<any>(text)?.data?.repository, branch = repo?.defaultBranchRef, target = branch?.target;
  if (!SHA.test(target?.oid ?? "") || !Array.isArray(repo.pullRequests?.nodes)) return null;
  const list = (s: any): Status[] => (s?.contexts ?? []).map((c: any) => ({ context: String(c.context), state: String(c.state).toLowerCase(), createdAt: String(c.createdAt) }));
  const merges = repo.pullRequests.nodes.filter((p: any) => p.baseRefName === branch.name && p.mergedAt && SHA.test(p.headRefOid)).map((p: any): Merge => {
    const last = p.commits?.nodes?.[0]?.commit;
    return { number: p.number, mergedAt: p.mergedAt, head: p.headRefOid, merge: p.mergeCommit?.oid ?? "", title: String(p.title ?? ""), branch: String(p.headRefName ?? ""), statuses: last?.oid === p.headRefOid ? list(last.status) : null };
  });
  return { head: target.oid, headStatuses: list(target.status), spec: target.file?.object?.text ?? null, required: branch.branchProtectionRule?.requiredStatusCheckContexts ?? [], merges, oldest: repo.pullRequests.nodes.at(-1)?.updatedAt ?? null, next: repo.pullRequests.pageInfo?.hasNextPage ? repo.pullRequests.pageInfo.endCursor : null };
}

/** Everything merged since `from`. A pull request is never changed before its merge, so an older change ends the reading. */
export function readSince(w: World, repo: string, from: number): (Answer & { complete: boolean }) | null {
  const [o, n] = repo.split("/");
  let first: Answer | null = null, after: string | null = null;
  const merges = new Map<number, Merge>();
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = w.gh(["graphql", "-f", `query=${QUERY}`, "-f", `o=${o}`, "-f", `n=${n}`, ...(after ? ["-f", `after=${after}`] : [])]);
    const a = r.ok ? readGitHub(r.text) : null;
    if (!a) break;
    first ??= a;
    for (const m of a.merges) if (!merges.has(m.number)) merges.set(m.number, m);
    if (!a.next || (a.oldest && Date.parse(a.oldest) < from)) return { ...first, merges: [...merges.values()], complete: true };
    after = a.next;
  }
  return first && { ...first, merges: [...merges.values()], complete: false };
}

/** The names of the checks a commit names itself, or null when it names none that can be read. */
export function namesOf(spec: string | null, target: "pr" | "default-branch"): string[] | null {
  const valid = validateRepoCiSpec(json(spec ?? ""));
  return valid.ok ? tierJobIds(valid.spec.jobs, target) : null;
}

/** What each check had said when the merge happened. A result that came later did not count for the merge. */
export function stateAt(statuses: Status[], id: string, at: string): "success" | "missing" | "running" | "red" {
  const then = statuses.filter((s) => s.context === PREFIX + id && Date.parse(s.createdAt) <= Date.parse(at)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  if (!then) return "missing";
  return then.state === "success" ? "success" : then.state === "pending" ? "running" : "red";
}

export interface Lack { missing: string[]; running: string[]; red: string[] }
export function lackOf(ids: string[], statuses: Status[], at: string): Lack | null {
  const lack: Lack = { missing: [], running: [], red: [] };
  for (const id of new Set(ids)) {
    const s = stateAt(statuses, id, at);
    if (s !== "success") lack[s].push(id);
  }
  return lack.missing.length + lack.running.length + lack.red.length ? lack : null;
}

export interface Found extends Lack { /** neither the commit nor the default branch named checks that can be read */ unreadable?: boolean; repo: string; pr: number; mergedAt: string; merge: string; /** the commit of the default branch whose checks answer for it */ main?: string; told?: boolean }
export interface Cause { pr: number; title: string; branch: string; mergedAt: string }
/** `at` is when its commit was the newest one: every merge up to then is in it. */
export interface MainCheck { repo: string; sha: string; at: string; starts: number; pids: number[]; /** what the last start wrote */ outs?: string[]; end?: string; /** the checks without a result, each with how its last start ended */ open?: string[]; red?: string[]; causes?: Cause[]; green?: string | null; told?: boolean }
/** `at`: the last complete look, or when the first one was tried. `unreadable`: the default branch names no checks that can be read. */
export interface Look { at: string; never?: boolean; unreadable?: boolean; toldStale?: boolean; toldUnreadable?: boolean }
export interface State { since: string; found: Found[]; fine: string[]; checks: MainCheck[]; merges: Array<Cause & { repo: string }>; looks: Record<string, Look>; daily?: string }

export function say(f: Found): string {
  const parts = [f.unreadable ? "it names no checks that can be read" : "", f.missing.length ? `no result yet: ${f.missing.join(", ")}` : "", f.running.length ? `still running: ${f.running.join(", ")}` : "", f.red.length ? `red: ${f.red.join(", ")}` : ""].filter(Boolean);
  return `${f.repo}#${f.pr} went in at ${f.mergedAt} without all checks (${parts.join("; ")})`;
}
const sayMain = (c: MainCheck): string => `${c.repo} default branch at ${c.sha.slice(0, 10)}: ${c.end}`;

/** The end of the checks on a commit of the default branch, or the names that still have no result. */
export function endOf(ids: string[], statuses: Status[]): { end: string; red: string[] } | { open: string[]; red: string[] } {
  const now = (id: string) => statuses.filter((s) => s.context === PREFIX + id).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]?.state;
  const open = ids.filter((id) => !["success", "failure"].includes(now(id) ?? ""));
  const red = ids.filter((id) => now(id) === "failure");
  if (open.length) return { open, red };
  return { end: red.length ? `red (${red.join(", ")})` : "green", red };
}

const lastEnd = (state: State, repo: string, but?: MainCheck, end?: string): MainCheck | undefined => state.checks.filter((c) => c !== but && c.repo === repo && c.end && (!end || c.end === end)).at(-1);

/** Writes down how a check ended, and for a red one which merges came after the last green commit. */
function close(state: State, check: MainCheck, end: string, red: string[]): void {
  Object.assign(check, { end, red });
  if (!red.length) return;
  const green = lastEnd(state, check.repo, check, "green"), from = Date.parse(green?.at ?? state.since);
  check.green = green?.sha ?? null;
  check.causes = state.merges.filter((m) => m.repo === check.repo && Date.parse(m.mergedAt) > from && Date.parse(m.mergedAt) <= Date.parse(check.at)).map(({ repo: _, ...m }) => m);
}

/** How the last start of a check without a result ended: what its status says, or what the check program wrote. */
function lastWords(check: MainCheck, ids: string[], statuses: Status[]): string[] {
  const outs = (check.outs ?? []).map((f) => resultOf(existsSync(f) ? readFileSync(f, "utf8") : "", check.sha)).flatMap((r) => ("end" in r ? [r.end] : []));
  return ids.map((id) => {
    const last = statuses.filter((s) => s.context === PREFIX + id).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    return `${id}: ${last ? `${last.state}${last.description ? `, "${last.description.replace(/\s+/g, " ").slice(0, 140)}"` : ""}` : `no status; the last start ended with: ${[...new Set(outs)].join(", ") || "nothing written"}`}`;
  });
}

/** Every status of a commit. Null when GitHub does not answer, so that nothing is concluded from half of a list. */
function history(w: World, repo: string, sha: string): Status[] | null {
  const r = w.gh([`repos/${repo}/commits/${sha}/statuses?per_page=100`, "--paginate", "--slurp"]);
  const pages = r.ok ? json<Array<Array<{ context: string; state: string; created_at: string; description?: string | null }>>>(r.text) : null;
  return Array.isArray(pages) ? pages.flat().map((s) => ({ context: s.context, state: s.state, createdAt: s.created_at, ...(s.description ? { description: s.description } : {}) })) : null;
}

export interface Report { found: Found[]; ended: MainCheck[]; started: string[]; notes: string[] }

/** One pass. `state` is changed in place and given to `keep` after each repository; with `execute` false nothing is started. */
export async function pass(w: World, state: State, repos: string[], execute: boolean, keep: (state: State) => void = () => {}): Promise<Report> {
  const report: Report = { found: [], ended: [], started: [], notes: [] };
  const wanted: Array<{ check: MainCheck; jobs: string[] | null; fresh: boolean }> = [];
  let queue: ReturnType<World["queue"]> | undefined;
  const machine = () => (queue === undefined ? (queue = w.queue()) : queue);
  const waits = (repo: string, sha: string): boolean => machine()?.tickets.some((t) => t.alive && t.repo === repo && t.runId.startsWith(`rci-${sha.slice(0, 12)}-`)) ?? false;

  for (const repo of repos) {
    keep(state); // a pass that is cut off goes on from here the next time
    const at = new Date(w.now()).toISOString(), look = (state.looks[repo] ??= { at, never: true });
    const a = readSince(w, repo, look.never ? Date.parse(state.since) : Date.parse(look.at) - MARGIN_MS);
    if (!a) { report.notes.push(`GitHub did not answer for ${repo}`); continue; }
    let complete = a.complete;
    if (!complete) report.notes.push(`the list of merges of ${repo} did not come completely; the next pass reads it again`);
    const required = a.required.filter((c) => c.startsWith(PREFIX)).map((c) => c.slice(PREFIX.length));
    const mainNames = namesOf(a.spec, "pr");
    look.unreadable = mainNames === null;
    if (look.unreadable) report.notes.push(`the default branch of ${repo} names no checks that can be read`);
    else delete look.toldUnreadable;

    // 1. merges that lacked a check
    for (const m of a.merges) {
      if (Date.parse(m.mergedAt) <= Date.parse(state.since)) continue;
      if (!state.merges.some((x) => x.repo === repo && x.pr === m.number)) state.merges.push({ repo, pr: m.number, title: m.title, branch: m.branch, mergedAt: m.mergedAt });
      if (NEVER.has(`${repo}#${m.number}`) || state.fine.includes(m.head) || state.found.some((f) => f.repo === repo && f.pr === m.number)) continue;
      let ids = [...(mainNames ?? []), ...required], all = m.statuses, unreadable = false;
      if (mainNames?.length && all && !lackOf(ids, all, m.mergedAt)) continue;
      // Results that do not fit today's list, or none that are known: the commit's own list and the whole history decide.
      // Only a commit that surely has no result at all needs no further request.
      if (!mainNames?.length || !all || all.length) {
        const spec = await w.spec(repo, m.head), own = "text" in spec ? namesOf(spec.text, "pr") : null;
        ids = [...(own ?? mainNames ?? []), ...required];
        unreadable = (own === null && mainNames === null) || !ids.length;
        const enough = own !== null && ids.length > 0 && all !== null && !lackOf(ids, all, m.mergedAt);
        if (!enough) all = "refused" in spec ? null : history(w, repo, m.head);
      }
      if (!all) { complete = false; report.notes.push(`GitHub did not answer for ${repo}#${m.number}`); continue; }
      const lack = lackOf(ids, all, m.mergedAt);
      if (!lack && !unreadable) { state.fine.push(m.head); keep(state); continue; } // each of these cost a request
      const f: Found = { repo, pr: m.number, mergedAt: m.mergedAt, merge: m.merge, ...(lack ?? { missing: [], running: [], red: [] }), ...(unreadable ? { unreadable } : {}) };
      state.found.push(f);
      report.found.push(f);
    }
    if (complete) state.looks[repo] = { at, unreadable: look.unreadable, ...(look.toldUnreadable ? { toldUnreadable: true } : {}) };

    // 2. the check of the default branch that was started before
    const ids = namesOf(a.spec, "default-branch");
    let check = state.checks.find((c) => c.repo === repo && !c.end);
    if (check) {
      if (check.pids.some((p) => w.alive(p)) || waits(repo, check.sha)) continue;
      const spec = await w.spec(repo, check.sha), all = history(w, repo, check.sha);
      const names = "text" in spec ? namesOf(spec.text, "default-branch") : null;
      if (!names || !all) { report.notes.push(`GitHub did not answer for the default branch of ${repo}`); continue; }
      const e = endOf(names, all);
      if ("end" in e) close(state, check, e.end, e.red);
      else if (check.starts >= MAX_STARTS) {
        check.open = lastWords(check, e.open, all);
        close(state, check, `${e.red.length ? `red (${e.red.join(", ")}); ` : ""}no result after ${MAX_STARTS} starts (${e.open.join(", ")})`, e.red);
      }
      else { wanted.push({ check, jobs: e.open.length === names.length ? null : e.open, fresh: false }); continue; }
      report.ended.push(check);
    }

    // 3. merges no check of the default branch answers for yet
    const open = state.found.filter((f) => f.repo === repo && !f.main);
    if (!open.length) continue;
    if (!ids) continue; // said above
    // GitHub can give a head from before the merge; a result there would not answer for it
    const newest = open.filter((f) => SHA.test(f.merge)).sort((x, y) => Date.parse(y.mergedAt) - Date.parse(x.mergedAt))[0];
    if (newest && newest.merge !== a.head) {
      const c = w.gh([`repos/${repo}/compare/${newest.merge}...${a.head}?per_page=1`, "-q", ".status"]);
      if (!c.ok || !["ahead", "identical"].includes(c.text.trim())) { report.notes.push(`the newest commit of ${repo} is not known to hold #${newest.pr}; the next pass asks again`); continue; }
    }
    check = { repo, sha: a.head, at, starts: 0, pids: [] };
    const e = endOf(ids, a.headStatuses);
    if ("end" in e || waits(repo, a.head)) {
      // somebody has checked this commit, or does it now
      if ("end" in e) { close(state, check, e.end, e.red); report.ended.push(check); }
      state.checks.push(check);
      for (const f of open) f.main = a.head;
    } else wanted.push({ check, jobs: e.open.length === ids.length ? null : e.open, fresh: true });
  }

  // 4. at most one is started, and only when none of ours runs
  if (!wanted.length) return report;
  const names = wanted.map((x) => x.check.repo).join(", "), q = machine();
  const why = !q ? "the check machine does not answer"
    : q.freeGiB === null || q.freeGiB < MIN_FREE_GIB ? `the check machine has ${q.freeGiB ?? "an unknown number of"} GiB free, less than ${MIN_FREE_GIB}`
    : q.first ? `${q.first} goes first`
    : state.checks.some((c) => !c.end && c.pids.some((p) => w.alive(p))) ? "another check of a default branch runs" : null;
  if (why) return report.notes.push(`not started yet for ${names}: ${why}`), report;
  const { check, jobs, fresh } = wanted[0]!;
  const what = `${check.repo} default branch at ${check.sha.slice(0, 10)}${jobs ? ` (${jobs.join(", ")})` : ""}`;
  if (!execute) return report.notes.push(`would start: ${what}`), report;
  mkdirSync(join(w.dir, "runs"), { recursive: true, mode: 0o700 });
  // written down first, so that a start that fails is counted as well
  check.starts += 1;
  check.pids = [];
  check.outs = (jobs ?? ["all"]).map((job) => join(w.dir, "runs", `${check.repo.replace("/", "__")}-${check.sha.slice(0, 12)}-${job}-${w.now().toString(36)}.out`));
  if (fresh) {
    state.checks.push(check);
    for (const f of state.found) if (f.repo === check.repo && !f.main) f.main = check.sha;
  }
  keep(state); // a pass that is cut off here must know of the start
  (jobs ?? [null]).forEach((job, n) => check.pids.push(w.start(
    ["run", "--repo", check.repo, "--sha", check.sha, ...(job ? ["--job", job] : []), "--execute", "--publish", "--wait-min", String(WAIT_MIN)], check.outs![n]!,
  )));
  report.started.push(what);
  return report;
}

/**
 * One message for each default branch that ended red, or that got no result after all starts. A branch that stays red with the
 * same checks is not said again; a missing result is said once for each commit.
 * `who` gives the chat that worked on a branch, when it can be told. Marked as said only when it was sent.
 */
export function tell(state: State, send: (subject: string, body: string) => boolean, who: (branch: string) => string | null = () => null, now: number = Date.now()): boolean | null {
  let all: boolean | null = null;
  // these two are said once, until they are repaired
  const stale = Object.entries(state.looks).filter(([, l]) => now - Date.parse(l.at) > STALE_MS && !l.toldStale), blind = Object.entries(state.looks).filter(([, l]) => l.unreadable && !l.toldUnreadable);
  if (stale.length || blind.length) {
    all = send("The search for merges without checks cannot see everything", [...stale.map(([repo, l]) => `${repo}: no complete look since ${l.at}`), ...blind.map(([repo]) => `${repo}: the default branch names no checks that can be read`)].join("\n"));
    if (all) { for (const [, l] of stale) l.toldStale = true; for (const [, l] of blind) l.toldUnreadable = true; }
  }
  state.checks.forEach((c, n) => {
    if (!c.end || c.told) return;
    const before = state.checks.slice(0, n).filter((x) => x.repo === c.repo && x.end).at(-1);
    const news = (c.red ?? []).filter((id) => !before?.red?.includes(id));
    const missing = c.open ?? [], red = c.red ?? [];
    if (!news.length && !missing.length) return void (c.told = true);
    const causes = c.causes ?? [], shown = causes.slice(0, 12);
    const lines = [
      `${c.repo} at ${c.sha}`, ...(red.length ? [`Red: ${red.join(", ")}`] : []),
      ...(missing.length ? [`No result after ${c.starts} starts:`, ...missing] : []),
      ...(!red.length ? [] : [c.green ? `Last green commit: ${c.green}. Merged after it:` : `No green commit is known since ${state.since}. Merged since then:`]),
      ...shown.map((m) => {
        const bad = state.found.find((f) => f.repo === c.repo && f.pr === m.pr), chat = who(m.branch);
        return `#${m.pr} ${m.title} | branch ${m.branch} | ${bad ? "without all checks" : "with all checks"} | ${chat ? `probably from the chat "${chat}"` : "chat not known"}`;
      }),
      ...(causes.length > shown.length ? [`and ${causes.length - shown.length} more`] : causes.length || !red.length ? [] : ["none is listed by GitHub"]),
    ];
    const sent = send(red.length ? `Default branch red: ${c.repo} (${red.join(", ")})` : `Default branch without a result: ${c.repo} (${missing.map((x) => x.split(":")[0]).join(", ")})`, lines.join("\n"));
    if (sent) c.told = true;
    all = sent && all !== false;
  });
  return all;
}

/** The title of the chat for a branch, from the answer of `orca search`. A chat that worked in the branch's own folder goes first. */
export function chatOf(text: string, branch: string): string | null {
  const hits = json<{ result?: { hits?: Array<{ title?: string; cwd?: string }> } }>(text)?.result?.hits ?? [], leaf = branch.split("/").at(-1)!;
  const hit = hits.find((h) => h.cwd?.split("/").includes(leaf)) ?? (hits.length === 1 ? hits[0] : undefined);
  return hit?.title ? hit.title.replace(/\s+/g, " ").slice(0, 100) : null;
}

/** The last 24 hours: merges without checks per repository, and whether the default branch is green now. */
export function daily(state: State, repos: string[], now: number): string {
  const lines = repos.map((repo) => {
    const mine = state.found.filter((f) => f.repo === repo), count = mine.filter((f) => Date.parse(f.mergedAt) > now - 24 * 3600_000).length;
    const last = lastEnd(state, repo), after = mine.filter((f) => !last || Date.parse(f.mergedAt) > Date.parse(last.at)).length;
    const look = state.looks[repo], seen = look && !look.never;
    const runs = (state.checks.some((c) => c.repo === repo && !c.end) ? ", its checks run or wait" : "") + (look?.unreadable ? "; it names no checks that can be read" : "") + (!look || look.never ? "; no complete look yet" : now - Date.parse(look.at) > STALE_MS ? `; no complete look since ${look.at}` : "");
    const is = last && !after ? `${last.end} at ${last.sha.slice(0, 10)}${last.end === "green" && seen ? `; every merge after it had its checks, as of the complete look at ${look.at}` : ""}`
      : last ? `not known: ${last.end} at ${last.sha.slice(0, 10)}, then ${after} merged without all checks`
      : after ? `not known: ${after} merged without all checks` : "not checked: no merge without checks was seen";
    return `- ${repo}: ${count} merged without all checks. Default branch: ${is}${runs}.`;
  });
  return [`Merges without all official checks in the 24 hours before ${new Date(now).toISOString()}:`, "", ...lines].join("\n");
}

/** The sentence the check writes when it tried every rule and found no fault. Any other answer is no yes. */
const COMMANDS_CHECKED = "Every rule is installed and refuses what it has to, and every settings file calls the check and no missing program.";
/** What the check in front of agents' commands says about itself. `got` is null when it is not installed. */
export function commandCheck(got: { status: number | null; text: string } | null): string {
  if (!got) return "The check in front of agents' commands is NOT installed: no command is checked.";
  const text = got.text.trim(), faults = text.split("\n").filter((l) => /^\d+ [a-z ]+$/.test(l));
  if (got.status === 0 && text === COMMANDS_CHECKED) return "The check in front of agents' commands works: every rule was tried, and the settings call it.";
  return ["The check in front of agents' commands does NOT work everywhere. `agent-command-guard-cli.mts status` on that computer says where.", "", ...(faults.length ? faults : ["It gave no answer that can be read."]).map((l) => `- ${l}`)].join("\n");
}

function askCommandCheck(): string {
  const program = join(homedir(), ".local/share/agent-command-guard/current/agent-command-guard-cli.mts");
  const r = existsSync(program) ? spawnSync(process.execPath, ["--no-warnings", program, "status", "--short"], { encoding: "utf8", timeout: 60_000 }) : null;
  return commandCheck(r && { status: r.status, text: r.stdout ?? "" });
}

export function readState(text: string | null, now: number): State {
  if (text === null) return { since: new Date(now - FIRST_LOOK_MS).toISOString(), found: [], fine: [], checks: [], merges: [], looks: {} };
  const s = json<State>(text);
  if (!s || !Array.isArray(s.found) || !Array.isArray(s.checks) || !Array.isArray(s.fine) || !Array.isArray(s.merges) || typeof s.looks !== "object" || !s.looks || Number.isNaN(Date.parse(s.since))) throw new Error("state.json cannot be read; nothing is started");
  const old = now - KEEP_MS;
  if (Date.parse(s.since) < old) s.since = new Date(old).toISOString();
  s.found = s.found.filter((f) => Date.parse(f.mergedAt) > old);
  s.checks = s.checks.filter((c) => !c.end || Date.parse(c.at) > old);
  s.merges = s.merges.filter((m) => Date.parse(m.mergedAt) > old);
  s.fine = s.fine.slice(-1_000);
  return s;
}

async function main(): Promise<number> {
  process.env.PATH = `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH ?? ""}`;
  const [cmd, ...args] = process.argv.slice(2);
  const flag = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const w = thisMac(NAME), off = join(w.dir, "off"), file = join(w.dir, "state.json");
  const read = () => readState(existsSync(file) ? readFileSync(file, "utf8") : null, Date.now());
  if (cmd === "off" || cmd === "on") {
    mkdirSync(w.dir, { recursive: true, mode: 0o700 });
    if (cmd === "off") writeFileSync(off, new Date().toISOString());
    else rmSync(off, { force: true });
    console.log(cmd === "off" ? "Off: nothing is looked at or started. A check that runs already ends by itself." : "On: the next pass works again.");
    return 0;
  }
  const list = validateWatchList(JSON.parse(readFileSync(new URL("./awai-repo-ci-watch.json", import.meta.url), "utf8")));
  if (!list.ok) throw new Error(list.errors.join("; "));
  const only = flag("--only"), repos = [...new Set([...FIRST, ...list.list.repos])].filter((r) => only === undefined || r === only);
  if (!repos.length) throw new Error("--only names no repository with official checks");
  if (cmd === "status") {
    const s = read();
    console.log([existsSync(off) ? "It is off." : "It is on.", ...repos.map((r) => `${r}: ${!s.looks[r] || s.looks[r].never ? "no complete look yet" : `last complete look ${s.looks[r].at}`}${s.looks[r]?.unreadable ? "; the default branch names no checks that can be read" : ""}`), ...s.checks.map((c) => sayMain({ ...c, end: c.end ?? "runs, or is read next" })), ...s.found.map(say)].join("\n"));
    return 0;
  }
  const alive = (pid: number) => commandOf(pid).includes(`${NAME}.mts`);
  const keep = (state: State) => {
    writeFileSync(`${file}.new`, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${file}.new`, file);
  };
  if (cmd === "daily") {
    const issue = flag("--issue"), text = `${daily(read(), repos, Date.now())}\n\n${askCommandCheck()}`;
    if (!issue) return console.log(text), 0;
    if (!/^[A-Z]+-\d+$/.test(issue)) throw new Error("--issue must be a key like ABC-1");
    if (existsSync(off)) return console.log("it is switched off"), 1;
    const day = new Date().toISOString().slice(0, 10);
    const post = locked(w.dir, alive, async () => {
      const state = read();
      if (state.daily === day) return "the comment of today is written already";
      const r = spawnSync("orca", ["linear", "comment", "add", issue, "--body-file", "-"], { input: text, encoding: "utf8", timeout: 60_000 });
      if (r.status !== 0) return "the comment was not written";
      keep({ ...state, daily: day });
      return "the comment is written";
    });
    if (!post) return console.log("a pass is at work; ask again in some minutes"), 1;
    console.log(await post);
    return 1; // for Orca: no agent has to be started
  }
  const to = flag("--tell"), as = flag("--as");
  if ((cmd !== "look" && cmd !== "pass") || Boolean(to) !== Boolean(as)) {
    console.error(`usage: ${NAME}.mts look|pass [--only org/repo] [--tell <address> --as <address>] | daily [--issue KEY] | status | off | on`);
    return 2;
  }
  const print = (r: Report) => console.log([...r.found.map(say), ...r.ended.map(sayMain), ...r.started.map((s) => `started: ${s}`), ...r.notes].join("\n") || "nothing new");
  if (cmd === "look") return print(await pass(w, read(), repos, false)), 0;
  if (existsSync(off)) return console.log("it is switched off"), 1;
  const work = locked(w.dir, alive, async () => {
    const state = read();
    let r: Report;
    try {
      r = await pass(w, state, repos, true, keep);
    } finally {
      keep(state); // also when a start failed, and before the message: a start must never be forgotten
    }
    const send = (subject: string, body: string) => spawnSync("orca", ["orchestration", "send", "--from", as!, "--to", to!, "--type", "handoff", "--subject", subject, "--body", body], { timeout: 60_000 }).status === 0;
    const who = (branch: string) => branch.split("/").at(-1)!.startsWith("-") ? null : chatOf(spawnSync("orca", ["search", branch.split("/").at(-1)!, "--limit", "20", "--json"], { encoding: "utf8", timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }).stdout ?? "", branch);
    if (to && tell(state, send, who) === false) r.notes.push("the message was not sent; the next pass tries again");
    keep(state);
    return r;
  });
  if (!work) return console.log("another pass is still at work"), 1;
  print(await work);
  return 1; // for Orca: no agent has to be started
}

/** Also when it is started through a link. */
const isDirect = (): boolean => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return basename(process.argv[1] ?? "") === `${NAME}.mts`;
  }
};

if (isDirect()) {
  main().then((code) => process.exit(code), (e: Error) => {
    console.error(`[${NAME}] ${e.message}`);
    process.exit(2);
  });
}
