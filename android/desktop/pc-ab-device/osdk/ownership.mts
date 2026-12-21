// Ownership graph collector (AWAI-4350). See ownership-ontology.mts.
//
//   node ownership.mts keys --disk gad-disk.json                       issue keys to look up in Linear
//   node ownership.mts collect --disk gad-disk.json --issues issues.json --out ownership.json [--refs refs.tsv] [--measuring-session claude:<id>]
//   node ownership.mts report --in ownership.json
//
// Read-only. From transcripts it reads only which file mentions which gad path (rg -o over the path pattern),
// plus file times; message text is never read into the result. It removes nothing.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import { pathToFileURL } from "node:url";

export const ACTIVE_WINDOW_MS = 48 * 3600_000;
export const CLOSED_STATE_TYPES = ["completed", "canceled"];
const GIB = 1024 ** 3;

export interface Session { sessionId: string; agentId: string; family: "claude-code" | "codex"; project: string; startedAt: string; lastActiveAt: string; transcript: string }
export interface Issue { issueKey: string; title?: string; state: string; stateType: string; updatedAt?: string }
export interface Pr { prId: string; issueKey: string; repository: string; number: number; state: string; headRefName?: string; url: string }
export interface Consumer { path: string; bytes: number; kind: string; owner: string; inUse?: boolean; inUseBy?: string; verdict: string; reason: string }
export interface Ownership {
  consumerId: string; path: string; bytes: number; ownerAgentId: string; ownerSessionId: string; ownerBasis: string;
  issueKey: string; touchedBySessions: number; lastActiveAt: string; openPrs: number; verdict: "held" | "release-candidate" | "unknown"; reason: string;
}

/** Agent and session from a transcript path. Claude Code: ~/.claude/projects/<project>/<uuid>.jsonl; Codex: rollout-<time>-<uuid>.jsonl. */
export function sessionFromTranscript(path: string): Pick<Session, "sessionId" | "agentId" | "family" | "project"> {
  const file = basename(path, ".jsonl");
  if (path.includes("/.codex/")) {
    const id = file.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/)?.[1] ?? file;
    return { sessionId: `codex:${id}`, agentId: "codex", family: "codex", project: basename(dirname(path)) };
  }
  const project = basename(dirname(path));
  const bot = project.match(/--orca-bots-(.+)$/)?.[1];
  const wt = project.match(/-github-wt-([a-z0-9]+)-/)?.[1];
  const orcaWs = project.match(/-orca-workspaces-([a-z0-9]+)-/)?.[1];
  const agentId = bot ? `orca-bot:${bot}` : orcaWs ? `orca-worker:${orcaWs}` : wt && wt !== "claude" ? `wt:${wt}` : "claude-code";
  return { sessionId: `claude:${file}`, agentId, family: "claude-code", project };
}

export function issueKeyOf(path: string): string {
  const m = basename(path).match(/(?:^|[^a-z])(awai|kotoba|jun|mithril)-(\d{2,5})(?:[^0-9]|$)/i);
  return m ? `${m[1].toUpperCase()}-${m[2]}` : "";
}

/** The owner is the earliest session of the family the path names (workspaces/codex → codex, workspaces/claude → claude-code). */
export function inferOwner(consumer: Pick<Consumer, "path" | "owner">, sessions: Session[]): { session?: Session; basis: string } {
  const want = consumer.owner === "codex" ? "codex" : consumer.owner === "claude" ? "claude-code" : undefined;
  const pool = want ? sessions.filter(s => s.family === want) : sessions;
  const sorted = [...pool].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  if (sorted[0]) return { session: sorted[0], basis: `earliest ${want ?? "any"} session mentioning the path` };
  if (want && sessions.length) {
    const any = [...sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt))[0];
    return { session: any, basis: `no ${want} session mentions it; earliest session of another agent` };
  }
  return { basis: "no session transcript mentions the path" };
}

/** `measuringSession` is the session that ran the disk measurement: it lists every path, so its activity says nothing about the path. */
export function judge(c: Consumer, sessions: Session[], issue: Issue | undefined, prs: Pr[], now: Date, measuringSession = ""): Ownership {
  const { session, basis } = inferOwner(c, sessions);
  const lastActive = sessions.filter(s => s.sessionId !== measuringSession).map(s => s.lastActiveAt).sort().at(-1) ?? "";
  const open = prs.filter(p => p.state.toLowerCase() === "open");
  const key = issueKeyOf(c.path);
  const base = {
    consumerId: `gad:/:${c.path}`, path: c.path, bytes: c.bytes, ownerAgentId: session?.agentId ?? "", ownerSessionId: session?.sessionId ?? "",
    ownerBasis: basis, issueKey: key, touchedBySessions: sessions.length, lastActiveAt: lastActive, openPrs: open.length,
  };
  const out = (verdict: Ownership["verdict"], reason: string): Ownership => ({ ...base, verdict, reason });
  const owner = session ? `${session.agentId} ${session.sessionId}` : "no owner session";
  if (c.inUse) return out("held", `in use (${c.inUseBy}); owner ${owner}`);
  if (open.length) return out("held", `open PR ${open.map(p => p.prId).join(", ")}; owner ${owner}`);
  if (key && !issue) return out("held", `issue ${key} state not measured; owner ${owner}`);
  if (issue && !CLOSED_STATE_TYPES.includes(issue.stateType)) return out("held", `issue ${key} is ${issue.state}; owner ${owner}`);
  if (lastActive && now.getTime() - Date.parse(lastActive) < ACTIVE_WINDOW_MS) return out("held", `a session was active ${lastActive}; owner ${owner}`);
  if (c.kind === "aosp-tree" || c.kind === "container-store" || c.kind === "system") return out("held", `${c.kind}: owner decision; created by ${owner}`);
  if (issue && session) return out("release-candidate", `issue ${key} ${issue.state}, no open PR, idle since ${lastActive}: ${owner} (or the owner) must release it`);
  if (!key && session) return out("held", `no issue in the name; owner ${owner} must say whether it is finished`);
  return out("unknown", `no session mentions it and no issue is named (${basis})`);
}

// --- collection (read-only) ---------------------------------------------------------------------

const PATH_PATTERNS = [
  "/home/gad/github/workspaces/(claude|codex|shared)/[A-Za-z0-9._-]+",
  "/home/gad/github/wt/[a-z]+/[A-Za-z0-9._-]+",
  "/home/gad/awai-desktop-[0-9a-f]{8}",
];

export function parseRefs(text: string): Map<string, Set<string>> {
  const refs = new Map<string, Set<string>>();
  for (const line of text.split("\n")) {
    const i = line.indexOf(":/home/gad/");
    if (i < 0) continue;
    const transcript = line.slice(0, i), path = line.slice(i + 1);
    if (!refs.has(path)) refs.set(path, new Set());
    refs.get(path)!.add(transcript);
  }
  return refs;
}

function scanTranscripts(): string {
  const roots = [`${homedir()}/.claude/projects`, `${homedir()}/.codex/sessions`, `${homedir()}/.codex/archived_sessions`];
  const args = ["-o", "--no-line-number", "--with-filename", ...PATH_PATTERNS.flatMap(p => ["-e", p]), ...roots];
  try { return execFileSync("rg", args, { encoding: "utf8", maxBuffer: 1 << 30 }); }
  catch (e: any) { if (e.status === 1) return ""; if (e.stdout) return e.stdout; throw e; }
}

function sessionOf(transcript: string): Session {
  const st = statSync(transcript);
  const born = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs;
  return { ...sessionFromTranscript(transcript), startedAt: new Date(born).toISOString(), lastActiveAt: st.mtime.toISOString(), transcript };
}

export const PR_REPOS = ["network-awai/awai-os", "network-awai/app-itonami-yataverse", "kotoba-lang/kotoba"];

/** All PRs of the listed repos (one `gh pr list` each, no search API), matched to issue keys by title or branch. */
export function matchPrs(rows: { repository: string; number: number; state: string; title: string; headRefName: string; url: string }[], keys: string[]): Pr[] {
  const out: Pr[] = [];
  for (const p of rows) for (const key of keys) {
    const k = key.toLowerCase();
    if (p.title.toLowerCase().includes(k) || p.headRefName.toLowerCase().includes(k))
      out.push({ prId: `${p.repository}#${p.number}`, issueKey: key, repository: p.repository, number: p.number, state: p.state, headRefName: p.headRefName, url: p.url });
  }
  return out;
}

function listPrs(repo: string) {
  const out = execFileSync("gh", ["pr", "list", "-R", repo, "--state", "all", "--limit", "2000", "--json", "number,state,title,headRefName,url"], { encoding: "utf8", maxBuffer: 64 << 20 });
  return (JSON.parse(out) as any[]).map(p => ({ ...p, repository: repo }));
}

function orcaWorktrees(): any[] {
  try { return JSON.parse(execFileSync("orca", ["worktree", "list", "--json"], { encoding: "utf8", maxBuffer: 64 << 20 })).result?.worktrees ?? []; }
  catch { return []; }
}

function arg(argv: string[], name: string) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; }

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, ...argv] = process.argv.slice(2);
  if (cmd === "keys") {
    const disk = JSON.parse(readFileSync(arg(argv, "--disk")!, "utf8"));
    console.log([...new Set(disk.consumers.map((c: Consumer) => issueKeyOf(c.path)).filter(Boolean))].sort().join("\n"));
  } else if (cmd === "collect") {
    const now = new Date();
    const disk = JSON.parse(readFileSync(arg(argv, "--disk")!, "utf8"));
    const issues: Record<string, Issue> = JSON.parse(readFileSync(arg(argv, "--issues")!, "utf8"));
    const measuring = arg(argv, "--measuring-session") ?? "";
    const refsFile = arg(argv, "--refs");
    const refs = parseRefs(refsFile ? readFileSync(refsFile, "utf8") : scanTranscripts());
    const sessionCache = new Map<string, Session>();
    const sessionsFor = (path: string) => [...(refs.get(path) ?? [])].map(t => {
      if (!sessionCache.has(t)) sessionCache.set(t, sessionOf(t));
      return sessionCache.get(t)!;
    });
    const keys = [...new Set(disk.consumers.map((c: Consumer) => issueKeyOf(c.path)).filter(Boolean) as string[])];
    const rows: any[] = [];
    const unlisted: string[] = [];
    for (const repo of PR_REPOS) { try { rows.push(...listPrs(repo)); } catch { unlisted.push(repo); } }
    if (unlisted.length) console.error(`PRs not listed for ${unlisted.join(", ")}: open PRs there are not counted`);
    const prs = matchPrs(rows, keys);
    const ownerships = disk.consumers.map((c: Consumer) => judge(c, sessionsFor(c.path), issues[issueKeyOf(c.path)], prs.filter(p => p.issueKey === issueKeyOf(c.path)), now, measuring));
    const sessions = [...sessionCache.values()].map(({ transcript, ...s }) => s);
    const agents = Object.values(sessions.reduce((m: Record<string, any>, s) => {
      m[s.agentId] ??= { agentId: s.agentId, family: s.family, sessions: 0 }; m[s.agentId].sessions++; return m;
    }, {}));
    const orca = orcaWorktrees().map(w => ({
      worktreeId: w.id, path: w.path, hostId: w.hostId, branch: w.branch, head: w.head,
      linkedLinearIssue: w.linkedLinearIssue?.identifier ?? w.linkedLinearIssue ?? "", linkedPr: w.linkedPR?.url ?? w.linkedPR ?? "",
      workspaceStatus: w.workspaceStatus, lastActivityAt: w.lastActivityAt ? new Date(w.lastActivityAt).toISOString() : "", archived: String(w.isArchived),
    }));
    const result = { measuredAt: now.toISOString(), volume: disk.volume, Agent: agents, AgentSession: sessions, OrcaWorktree: orca,
      LinearIssue: Object.values(issues), PullRequest: prs, GitBranch: prs.filter(p => p.headRefName).map(p => ({ branchId: `${p.repository}:${p.headRefName}`, repository: p.repository, name: p.headRefName, prId: p.prId })),
      WorkspaceOwnership: ownerships.map((o: Ownership) => ({ ...o, measuredAt: now.toISOString() })) };
    writeFileSync(arg(argv, "--out")!, JSON.stringify(result, null, 2) + "\n");
    console.error(`sessions ${sessions.length}, agents ${agents.length}, orca worktrees ${orca.length}, PRs ${prs.length}, consumers ${ownerships.length}`);
  } else if (cmd === "report") {
    const r = JSON.parse(readFileSync(arg(argv, "--in")!, "utf8"));
    const sum = (rows: Ownership[]) => (rows.reduce((s, o) => s + o.bytes, 0) / GIB).toFixed(1);
    const by = (f: (o: Ownership) => string) => Object.entries((r.WorkspaceOwnership as Ownership[]).reduce((m: Record<string, Ownership[]>, o) => ((m[f(o)] ??= []).push(o), m), {}))
      .sort((a, b) => sum(b[1]) as any - (sum(a[1]) as any));
    console.log("## by verdict"); for (const [k, v] of by(o => o.verdict)) console.log(`${sum(v).padStart(7)} GiB  ${k} (${v.length})`);
    console.log("## by owner agent"); for (const [k, v] of by(o => o.ownerAgentId || "(none)")) console.log(`${sum(v).padStart(7)} GiB  ${k} (${v.length})`);
    console.log("## each"); for (const o of [...r.WorkspaceOwnership].sort((a: Ownership, b: Ownership) => b.bytes - a.bytes))
      console.log(`${(o.bytes / GIB).toFixed(1).padStart(6)} ${o.verdict.padEnd(17)} ${o.path.replace("/home/gad/", "")} | ${o.reason}`);
  } else {
    console.error("usage: ownership.mts keys|collect|report (see the header)");
    process.exitCode = 2;
  }
}
