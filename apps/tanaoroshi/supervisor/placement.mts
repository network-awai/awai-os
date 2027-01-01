// Folder and worktree placement (codex:folder-worktree-ontology, Bot item 1334, AWAI-4393). Where task worktrees, workspaces,
// evidence and checkouts belong on each host, as data (FOLDER_ZONES), and the functions every caller goes through:
//
//   classifyPlacement   the zone and verdict for a path                         (function, reads nothing)
//   planCreateWorktree  checks a new worktree against zones and limits          (VALIDATE_ONLY: records an intent, runs nothing)
//   executeCreateWorktree  validates again with fresh facts, then runs git      (VALIDATE_AND_EXECUTE: explicit, audited)
//   placementReport     counts per host and zone, and the migrate candidates   (function over a listing)
//
// finishWorktree is in supervisor.mts (it needs the Git inspection there). The zone ids are the canonical Zone vocabulary of
// consumers.mts; `status` says whether a zone is the canonical place, a legacy one to migrate from, or protected.
//
//   node supervisor/placement.mts zones                         the zone table (FolderZone rows)
//   node supervisor/placement.mts classify <host> <path>        one path
//   node supervisor/placement.mts report [--hosts mac,gad,...] [--record]   list, count, write placement.json (moves nothing)
//   node supervisor/placement.mts create --org O --repo R --branch B --agent A --task T [--host mac] [--execute]
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Zone } from "./consumers.mts";
import { SECRET_NAME } from "./offload.mts";
import * as control from "../src/control.js";

/** Owned organisations: the only ones a worktree may be created for. */
export const ORGS = ["network-awai", "kotoba-lang", "cloud-itonami", "com-junkawasaki"];
/** Folders directly under ~/github that are not organisations. */
export const NON_ORG_DIRS = ["wt", "workspaces"];
/** The owner's limits (control.cljc): worktrees on all hosts together, and free space on each internal disk. */
export const LIMITS = { worktrees: control.limits.worktrees as { mean: number; max: number }, freeGiB: control.limits.freeGiB as { ideal: number; mean: number; min: number; release: number } };

/** mac covers this Mac (21mbp) and the Lab LAN Mac minis: same rules, scoped by host id. */
export type HostClass = "mac" | "gad";
/** canonical: the place for new work. legacy: existing folders stay, nothing new goes there, report as migrate candidates.
 *  protected: leave as it is (source trees). misplaced: no zone allows it. */
export type ZoneStatus = "canonical" | "legacy" | "protected" | "misplaced";
export type PlacementKind = "worktree" | "checkout" | "workspace" | "evidence" | "vm" | "build" | "scratch";
export type FolderZone = {
  zoneId: string; hostClass: HostClass; zone: Zone; status: ZoneStatus;
  /** Path pattern: ~ is the user's home, <x> one path segment. The regex is made from it, so there is one source. */
  pattern: string; allowedKinds: PlacementKind[];
  /** Whether createWorktree may put a new worktree here. */
  createWorktree: boolean;
  /** Folder count and byte limits for the zone; null when the host-wide limit is the only one. */
  maxCount: number | null; maxBytes: number | null; description: string;
};

const GiB = 1024 ** 3;
const MAC_HOME = "/Users/[^/]+", GAD_HOME = "/home/gad";
/** First match wins, so more specific patterns come first. */
export const FOLDER_ZONES: FolderZone[] = [
  { zoneId: "mac/evidence", hostClass: "mac", zone: "evidence", status: "canonical", pattern: "~/github/workspaces/worktree-evidence/<repo>/<task>", allowedKinds: ["evidence"], createWorktree: false, maxCount: null, maxBytes: null,
    description: "Evidence left in a finished worktree, moved by finishWorktree with SHA-256 sums." },
  { zoneId: "mac/task-worktree", hostClass: "mac", zone: "task-worktree", status: "canonical", pattern: "~/github/wt/<agent>/<task>", allowedKinds: ["worktree", "scratch", "build", "evidence"], createWorktree: true, maxCount: LIMITS.worktrees.max, maxBytes: null,
    description: "The only place for new task worktrees on a Mac. Scratch goes in the worktree's .agent-output." },
  { zoneId: "mac/workspace", hostClass: "mac", zone: "workspace", status: "canonical", pattern: "~/github/workspaces/<agent>/<task>", allowedKinds: ["workspace", "vm", "build", "evidence", "scratch"], createWorktree: false, maxCount: null, maxBytes: null,
    description: "Task folders that are not a repository worktree. A linked worktree here is a migrate candidate." },
  { zoneId: "mac/canonical-checkout", hostClass: "mac", zone: "canonical-checkout", status: "canonical", pattern: "~/github/<org>/<repo>", allowedKinds: ["checkout"], createWorktree: false, maxCount: null, maxBytes: null,
    description: "One canonical checkout per repository, on its default branch." },
  { zoneId: "mac/orca-legacy", hostClass: "mac", zone: "workspace", status: "legacy", pattern: "~/orca/workspaces/<repo>/<task>", allowedKinds: ["worktree", "scratch", "evidence"], createWorktree: false, maxCount: null, maxBytes: null,
    description: "Orca-managed workspaces. Legacy: classified and reported as migrate candidates; new ones only through the placement action." },
  { zoneId: "mac/external", hostClass: "mac", zone: "workspace", status: "legacy", pattern: "/Volumes/<volume>", allowedKinds: ["worktree", "workspace", "vm", "evidence"], createWorktree: false, maxCount: null, maxBytes: null,
    description: "External disks (Decision #511 updated 2026-12-20): completed and pushed worktrees eligible for cleanup; unpushed, dirty, key-holding or active stay." },
  { zoneId: "gad/task-workspace", hostClass: "gad", zone: "workspace", status: "canonical", pattern: "/home/gad/github/workspaces/<agent>/<task>", allowedKinds: ["worktree", "checkout", "workspace", "vm", "build", "evidence", "scratch"], createWorktree: true, maxCount: null, maxBytes: null,
    description: "The only place for task workspaces on gad. VM images, build output and the source clones a build needs stay inside the owning task workspace." },
  { zoneId: "gad/canonical-checkout", hostClass: "gad", zone: "canonical-checkout", status: "canonical", pattern: "/home/gad/github/<org>/<repo>", allowedKinds: ["checkout"], createWorktree: false, maxCount: null, maxBytes: null,
    description: "Canonical checkouts on gad." },
  { zoneId: "gad/source-tree", hostClass: "gad", zone: "canonical-checkout", status: "protected", pattern: "/home/gad/awai-desktop-<id>", allowedKinds: ["checkout", "build"], createWorktree: false, maxCount: null, maxBytes: null,
    description: "Protected AOSP source trees (for example /home/gad/awai-desktop-e0b6e768). They stay where they are." },
  { zoneId: "gad/legacy-workspaces", hostClass: "gad", zone: "workspace", status: "legacy", pattern: "/home/gad/workspaces/<repo>", allowedKinds: ["worktree", "workspace", "vm", "build"], createWorktree: false, maxCount: null, maxBytes: null,
    description: "Legacy workspace root on gad. Reported as migrate candidates; not a target for new work." },
];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The regex of a zone pattern: matches the zone folder itself and anything inside it; the named segments are captured. */
export function zoneRegex(z: Pick<FolderZone, "pattern" | "hostClass">): { re: RegExp; names: string[] } {
  const names: string[] = [];
  const body = z.pattern.split("/").map((seg, i) => {
    if (i === 0 && seg === "~") return z.hostClass === "gad" ? GAD_HOME : MAC_HOME;
    return seg.replace(/<([a-z]+)>|[^<]+/g, (m, name) => (name ? (names.push(name), "([^/]+)") : esc(m)));
  }).join("/");
  return { re: new RegExp(`^${body}(/.*)?$`), names };
}
const COMPILED = FOLDER_ZONES.map((z) => ({ z, ...zoneRegex(z) }));

/** True for the task-folder level of a canonical worktree or workspace zone (~/github/wt/<agent>/<task>, ...): consumers.mts
 *  calls such a folder a worktree consumer. One source of the path rule. */
export function isTaskFolder(path: string): boolean {
  return COMPILED.some(({ z, re, names }) => z.status === "canonical" && (z.zone === "task-worktree" || z.zone === "workspace") && re.exec(path)?.[names.length + 1] === undefined && re.test(path));
}
/** The zone whose folders a path holds: ~/github/wt holds mac/task-worktree entries. */
function containerOf(hostClass: HostClass, p: string): FolderZone | undefined {
  for (const { z } of COMPILED) {
    if (z.hostClass !== hostClass) continue;
    for (let pat = z.pattern; /\/<[a-z]+>$/.test(pat);) {
      pat = pat.replace(/\/<[a-z]+>$/, "");
      const { re, names } = zoneRegex({ ...z, pattern: pat }), m = re.exec(p);
      if (m && m[names.length + 1] === undefined) return z;
    }
  }
}

export function hostClassOf(host: string | undefined, path: string): HostClass {
  if (host === "gad" || (!host && path.startsWith("/home/gad"))) return "gad";
  return "mac";
}

export type Verdict = "ok" | "container" | "migrate" | "misplaced" | "protected";
export type Placement = { host: string; hostClass: HostClass; path: string; zoneId: string; zone: Zone; status: ZoneStatus; verdict: Verdict; reason: string;
  agent: string | null; task: string | null; org: string | null; repo: string | null };

/** The zone and verdict for one path on one host. kind is what lives there; a worktree outside a zone that allows worktrees is
 *  a migrate candidate, VM or build output at a host root is misplaced. Reads nothing from disk. */
export function classifyPlacement(host: string, path: string, kind?: PlacementKind): Placement {
  const hostClass = hostClassOf(host, path), p = path.replace(/(.)\/+$/, "$1");
  const base = { host, hostClass, path: p, agent: null, task: null, org: null, repo: null };
  for (const { z, re, names } of COMPILED) {
    if (z.hostClass !== hostClass) continue;
    const m = re.exec(p);
    if (!m) continue;
    const named = Object.fromEntries(names.map((n, i) => [n, m[i + 1]]));
    if (z.zoneId.endsWith("canonical-checkout") && (NON_ORG_DIRS.includes(named.org) || named.org.startsWith("."))) continue;
    const out = { ...base, zoneId: z.zoneId, zone: z.zone, status: z.status, agent: named.agent ?? null, task: named.task ?? null, org: named.org ?? null, repo: named.repo ?? null };
    const inside = m[names.length + 1];
    if (z.status === "protected") return { ...out, verdict: "protected", reason: z.description };
    if (z.status === "legacy") return { ...out, verdict: "migrate", reason: `legacy zone ${z.zoneId}: move to ${canonicalFor(hostClass, kind)}` };
    if (kind === "worktree" && inside && z.zone === "canonical-checkout") return { ...out, verdict: "migrate", reason: `worktree nested inside ${z.zoneId}; move to ${canonicalFor(hostClass, kind)}` };
    // a full clone is judged wherever it lies in a zone; other kinds at the zone's own level
    if (kind && (!inside || kind === "checkout") && !z.allowedKinds.includes(kind)) return { ...out, verdict: "migrate", reason: `${kind} does not belong in ${z.zoneId}; move to ${canonicalFor(hostClass, kind)}` };
    if (z.zoneId.endsWith("canonical-checkout") && named.org && !ORGS.includes(named.org)) return { ...out, verdict: "ok", reason: "checkout of an organisation this fleet does not own: read only" };
    return { ...out, verdict: "ok", reason: z.description };
  }
  const container = containerOf(hostClass, p);
  if (container) return { ...base, zoneId: container.zoneId, zone: container.zone, status: container.status, verdict: "container", reason: `folder that holds ${container.zoneId} entries` };
  return { ...base, zoneId: `${hostClass}/misplaced`, zone: "misplaced", status: "misplaced", verdict: kind === "worktree" || kind === "vm" || kind === "build" || kind === "workspace" ? "migrate" : "misplaced",
    reason: `no zone allows ${kind ?? "this path"} here; canonical place: ${canonicalFor(hostClass, kind)}` };
}

/** Where a kind of folder belongs on a host class. */
export function canonicalFor(hostClass: HostClass, kind?: PlacementKind): string {
  if (kind === "evidence") return hostClass === "mac" ? "~/github/workspaces/worktree-evidence/<repo>/<task>" : "/home/gad/github/workspaces/<agent>/<task>/.agent-output";
  if (kind === "checkout") return hostClass === "mac" ? "~/github/<org>/<repo>" : "/home/gad/github/<org>/<repo>";
  if (hostClass === "gad") return "/home/gad/github/workspaces/<agent>/<task>";
  return kind === "worktree" || !kind ? "~/github/wt/<agent>/<task>" : "~/github/workspaces/<agent>/<task>";
}

/** The one canonical path of a new task worktree. */
export function canonicalWorktreePath(hostClass: HostClass, home: string, agent: string, task: string): string {
  return hostClass === "gad" ? `/home/gad/github/workspaces/${agent}/${task}` : `${home}/github/wt/${agent}/${task}`;
}
/** Where finishWorktree moves the evidence of a Mac worktree: ~/github/workspaces/worktree-evidence/<repo>/<task>. An
 *  existing folder there is never merged into; the move then fails closed. */
export function evidencePath(home: string, worktreePath: string, repo: string): string {
  const pl = classifyPlacement("mac", worktreePath);
  return join(home, "github/workspaces/worktree-evidence", repo.split("/").pop()!, pl.task ?? worktreePath.split("/").filter(Boolean).pop()!);
}

/** Paths a worktree may never be created in or under: key material and credential stores. */
const SECRET_DIRS = /(^|\/)(\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.password-store|Keychains|1Password|\.config\/(gh|op))(\/|$)/;
export const isSecretPath = (p: string) => SECRET_DIRS.test(p) || p.split("/").some((s) => SECRET_NAME.test(s));
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
/** git check-ref-format, the subset that matters: no leading dash, no "..", no control characters, spaces or ~^:?*[\ . */
const REF = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\.lock$)(?!.*\/$)(?!.*\.$)[^\x00-\x20~^:?*[\\]{1,200}$/;

export type Mode = "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";
export type CreateInput = { host: string; org: string; repo: string; branch: string; agent: string; task: string; path?: string; base?: string };
/** Measured facts the plan is checked against. null is unknown, and unknown fails closed. */
export type CreateFacts = { home: string; worktrees: number | null; freeGiB: number | null; exists: boolean; at: string };
export type WorktreePlacementRow = { placementId: string; readingId: string; host: string; repository: string; branch: string; path: string; zoneId: string; zone: string;
  status: string; verdict: string; stage: string; shipState: string; agent: string; task: string; idleHours: number; holdReason: string };
export type CreatePlan = { mode: Mode; valid: boolean; failures: string[]; warnings: string[]; path: string; checkout: string; command: string[]; facts: CreateFacts;
  placement: WorktreePlacementRow; creation: Record<string, unknown> };

/** createWorktree, validation half. Owned org, canonical path, worktree limit, disk floor, no secret path, safe names. It never
 *  runs anything; the result is the intent that executeCreateWorktree may carry out after validating again. */
export function planCreateWorktree(input: CreateInput, facts: CreateFacts, mode: Mode = "VALIDATE_ONLY"): CreatePlan {
  const failures: string[] = [], warnings: string[] = [];
  const hostClass = hostClassOf(input.host, input.path ?? "");
  if (!ORGS.includes(input.org)) failures.push(`org-not-owned: ${input.org}`);
  for (const [k, v] of [["repo", input.repo], ["agent", input.agent], ["task", input.task]] as const) if (!SLUG.test(v ?? "")) failures.push(`bad-${k}: ${v}`);
  if (!REF.test(input.branch ?? "")) failures.push(`bad-branch: ${input.branch}`);
  const path = canonicalWorktreePath(hostClass, facts.home, input.agent, input.task);
  if (input.path && input.path.replace(/\/+$/, "") !== path) failures.push(`non-canonical-path: ${input.path} (canonical ${path})`);
  const pl = classifyPlacement(input.host, path, "worktree"), zone = FOLDER_ZONES.find((z) => z.zoneId === pl.zoneId);
  if (!zone?.createWorktree || pl.verdict !== "ok") failures.push(`zone-refuses: ${pl.zoneId}`);
  if (isSecretPath(path) || isSecretPath(input.branch ?? "")) failures.push("secret-path");
  if (facts.exists) failures.push(`path-exists: ${path}`);
  if (facts.worktrees === null || !Number.isFinite(facts.worktrees)) failures.push("worktree-count-unknown");
  else if (facts.worktrees + 1 > LIMITS.worktrees.max) failures.push(`worktree-limit: ${facts.worktrees} + 1 > ${LIMITS.worktrees.max}`);
  else if (facts.worktrees + 1 > LIMITS.worktrees.mean) warnings.push(`over-mean: ${facts.worktrees + 1} > ${LIMITS.worktrees.mean}; finish a worktree first (worktree-finish)`);
  if (facts.freeGiB === null || !Number.isFinite(facts.freeGiB)) failures.push("free-space-unknown");
  else if (facts.freeGiB <= LIMITS.freeGiB.min) failures.push(`disk-floor: ${facts.freeGiB} GiB <= ${LIMITS.freeGiB.min}`);
  else if (facts.freeGiB < LIMITS.freeGiB.ideal) warnings.push(`under-ideal: ${facts.freeGiB} GiB < ${LIMITS.freeGiB.ideal}`);
  const checkout = hostClass === "gad" ? `/home/gad/github/${input.org}/${input.repo}` : `${facts.home}/github/${input.org}/${input.repo}`;
  const command = ["git", "-C", checkout, "worktree", "add", "-b", input.branch, path, input.base ?? "origin/HEAD"];
  const id = `${input.host}:${path}`;
  const valid = failures.length === 0;
  return { mode, valid, failures, warnings, path, checkout, command, facts,
    placement: { placementId: `${id}@${facts.at}`, readingId: "", host: input.host, repository: `${input.org}/${input.repo}`, branch: input.branch, path, zoneId: pl.zoneId, zone: pl.zone,
      status: pl.status, verdict: pl.verdict, stage: "planned", shipState: "unknown", agent: input.agent, task: input.task, idleHours: 0, holdReason: valid ? "" : failures.join("; ") },
    creation: { creationId: `${id}@${facts.at}`, requestedAt: facts.at, host: input.host, repository: `${input.org}/${input.repo}`, branch: input.branch, path, agent: input.agent, task: input.task,
      mode, valid, failures: JSON.stringify(failures), warnings: JSON.stringify(warnings), command: JSON.stringify(command), outcome: valid ? "planned" : "refused" } };
}

type Run = { ok: boolean; out: string };
export type Runner = (cmd: string, args: string[]) => Promise<Run>;
/** createWorktree, execution half: only in VALIDATE_AND_EXECUTE, only for a plan that is still valid against fresh facts, and
 *  every attempt is appended to the audit log before and after it runs. */
export async function executeCreateWorktree(plan: CreatePlan, input: CreateInput, fresh: CreateFacts, runner: Runner, audit: (row: object) => void, ssh: string | null = null) {
  if (plan.mode !== "VALIDATE_AND_EXECUTE") return { executed: false, outcome: "validate-only", plan };
  const again = planCreateWorktree(input, fresh, "VALIDATE_AND_EXECUTE");
  if (!plan.valid || !again.valid || again.path !== plan.path) {
    audit({ ...again.creation, outcome: "refused", at: new Date().toISOString() });
    return { executed: false, outcome: "refused", plan: again };
  }
  audit({ ...again.creation, outcome: "executing", at: new Date().toISOString() });
  const q = (a: string) => `'${a.replace(/'/g, "'\\''")}'`;
  if (ssh && /(?:^|\s)(?:root@|-l\s*root\b)/i.test(ssh)) throw new Error(`ROOT_SSH_FORBIDDEN: refusing root SSH target '${ssh}' (AWAI-4831 Rule 38; use gad@gad)`);
  const exec = (argv: string[]) => (ssh ? runner("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ssh, argv.map(q).join(" ")]) : runner(argv[0], argv.slice(1)));
  const fetched = await exec(["git", "-C", again.checkout, "fetch", "-q", "origin"]);
  const r = fetched.ok ? await exec(again.command) : fetched;
  const outcome = r.ok ? "created" : "failed";
  audit({ ...again.creation, outcome, executedAt: new Date().toISOString(), output: r.out.split("\n").slice(-3).join("\n") });
  return { executed: r.ok, outcome, plan: again };
}

/** worktree: a linked Git worktree; clone: a full clone (its own .git folder) in a task folder; folder: neither. */
export type Listed = { host: string; path: string; kind: "worktree" | "clone" | "folder"; repo?: string; branch?: string };
const kindOf = (k: Listed["kind"]): PlacementKind | undefined => (k === "worktree" ? "worktree" : k === "clone" ? "checkout" : undefined);
/** Counts per host and zone, the worktree total against the limits, and every folder whose verdict is not ok. */
export function placementReport(items: Listed[], at: string, unreachable: string[] = []) {
  const rows = items.map((i) => ({ ...i, placement: classifyPlacement(i.host, i.path, kindOf(i.kind)) }));
  const counts: Record<string, Record<string, { worktrees: number; clones: number; folders: number }>> = {};
  for (const r of rows) {
    const c = ((counts[r.host] ??= {})[r.placement.zoneId] ??= { worktrees: 0, clones: 0, folders: 0 });
    if (r.kind === "worktree") c.worktrees++; else if (r.kind === "clone") c.clones++; else c.folders++;
  }
  // The owner's limit counts linked worktrees on the Mac and gad (Lab LAN minis are reported, not counted).
  const counted = rows.filter((r) => r.kind === "worktree" && (r.host === "mac" || r.host === "gad")).length;
  const level = unreachable.some((h) => h === "mac" || h === "gad") ? "unknown" : counted > LIMITS.worktrees.max ? "over" : counted >= LIMITS.worktrees.mean ? "busy" : "ok";
  const migrate = rows.filter((r) => r.placement.verdict === "migrate" || r.placement.verdict === "misplaced")
    .map((r) => ({ host: r.host, path: r.path, kind: r.kind, repo: r.repo ?? null, branch: r.branch ?? null, zoneId: r.placement.zoneId, verdict: r.placement.verdict, reason: r.placement.reason }));
  return { at, limits: LIMITS, unreachable, worktrees: { counted, level, excess: Math.max(0, counted - LIMITS.worktrees.mean), perHost: Object.fromEntries(Object.entries(counts).map(([h, z]) => [h, Object.values(z).reduce((a, x) => a + x.worktrees, 0)])) },
    counts, migrate, zones: FOLDER_ZONES.map(zoneRow) };
}

/** A FolderZone object row (record-folder-zone). */
export const zoneRow = (z: FolderZone) => ({ zoneId: z.zoneId, host: z.hostClass, zone: z.zone, status: z.status, rootPattern: z.pattern, allowedKinds: JSON.stringify(z.allowedKinds),
  createWorktree: z.createWorktree, maxCount: z.maxCount ?? -1, maxBytes: z.maxBytes ?? -1, description: z.description });
/** Rows for the OSDK record actions: every zone, and one WorktreePlacement per listed worktree or folder. */
export function placementRows(report: ReturnType<typeof placementReport>, items: Listed[], readingId: string) {
  return [...report.zones.map((z) => ({ action: "record-folder-zone", params: z })),
    ...items.map((i) => { const pl = classifyPlacement(i.host, i.path, kindOf(i.kind));
      return { action: "record-worktree-placement", params: { placementId: `${i.host}:${i.path}@${report.at}`, readingId, host: i.host, repository: i.repo ?? "", branch: i.branch ?? "", path: i.path,
        zoneId: pl.zoneId, zone: pl.zone, status: pl.status, verdict: pl.verdict, stage: i.kind === "folder" ? "folder" : i.kind, shipState: "unknown", agent: pl.agent ?? "", task: pl.task ?? "", idleHours: 0, holdReason: "" } }; })];
}

// ---- the CLI: reads, lists and records; creation runs only with --execute ----
const HOME = homedir();
const state = () => join(process.env.TANAOROSHI_HOME ?? join(HOME, "Library/Application Support/network.itonami.tanaoroshi"), "supervisor");
const run: Runner = (cmd, args) => new Promise((done) => execFile(cmd, args, { timeout: 600000, maxBuffer: 64 << 20, encoding: "utf8" }, (e, out) => done({ ok: !e, out: String(out ?? "").trimEnd() })));
/** Folders in p. A broken link or an unreadable entry is skipped on its own, not with the whole listing. */
const dirs = (p: string) => { try { return readdirSync(p).filter((n) => !n.startsWith(".")).map((n) => join(p, n)).filter((x) => { try { return statSync(x).isDirectory(); } catch { return false; } }); } catch { return []; } };

/** Linked worktrees of every canonical checkout on this Mac, and the task folders of each zone (git or not). */
async function listMac(host = "mac"): Promise<Listed[]> {
  const forest = join(HOME, "github"), out: Listed[] = [];
  const repos = dirs(forest).filter((o) => !NON_ORG_DIRS.includes(o.split("/").pop()!)).flatMap(dirs).filter((r) => { try { return statSync(join(r, ".git")).isDirectory(); } catch { return false; } });
  for (const repo of repos) {
    const l = await run("git", ["--no-optional-locks", "-C", repo, "worktree", "list", "--porcelain"]);
    for (const block of l.out.split("\n\n").slice(1)) {
      const f = Object.fromEntries(block.split("\n").map((x) => [x.split(" ")[0], x.slice(x.indexOf(" ") + 1)]));
      if (f.worktree) out.push({ host, path: f.worktree, kind: "worktree", repo: repo.slice(forest.length + 1), branch: (f.branch ?? "").replace("refs/heads/", "") });
    }
  }
  // Task folders: a .git file is a linked worktree (its main repository may lie anywhere), a .git folder a full clone; both
  // at the task level or one below it. What holds neither is a plain folder.
  // Agent folders may be links to one another: each real folder counts once, under the first name met.
  const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
  const seen = new Set(out.map((o) => real(o.path)));
  const gitAt = (d: string): "worktree" | "clone" | null => { try { const st = statSync(join(d, ".git")); return st.isFile() ? "worktree" : st.isDirectory() ? "clone" : null; } catch { return null; } };
  const repoOf = (d: string) => { try { return /^gitdir: (.*)\/\.git\/worktrees\//m.exec(readFileSync(join(d, ".git"), "utf8"))?.[1].replace(forest + "/", "") ?? undefined; } catch { return undefined; } };
  for (const root of [join(forest, "wt"), join(forest, "workspaces"), join(HOME, "orca/workspaces")])
    for (const a of dirs(root)) for (const t of dirs(a)) {
      let found = false;
      for (const d of [t, ...(gitAt(t) ? [] : dirs(t))]) {
        const k = gitAt(d);
        if (!k) continue;
        found = true;
        if (!seen.has(real(d))) { seen.add(real(d)); out.push({ host, path: d, kind: k, repo: k === "worktree" ? repoOf(d) : undefined }); }
      }
      if (!found && !seen.has(real(t))) { seen.add(real(t)); out.push({ host, path: t, kind: "folder" }); }
    }
  return out;
}
/** gad: linked worktrees (a .git file naming /worktrees/), and the folders of its task and legacy workspace roots. Read only. */
const GAD_LIST = String.raw`exec python3 -I - <<'PY'
import glob, os, stat
home = "/home/gad"
for t in sorted(set(glob.glob(home + "/github/workspaces/*/*") + glob.glob(home + "/workspaces/*"))):
  if not os.path.isdir(t) or os.path.islink(t): continue
  print(f"F\t{t}")
  for d in [t] + sorted(glob.glob(t + "/*")):
    if os.path.isdir(d + "/.git"): print(f"C\t{d}")
try: rdev = os.lstat(home).st_dev
except OSError: rdev = -1
st = [(home, 0)] if rdev >= 0 else []
while st:
  c, depth = st.pop()
  try: ents = list(os.scandir(c))
  except OSError: continue
  for e in ents:
    if e.name in (".gitlibs", "node_modules"): continue
    try: s = e.stat(follow_symlinks=False)
    except OSError: continue
    if s.st_dev != rdev: continue
    if e.name == ".git" and not stat.S_ISDIR(s.st_mode):
      try:
        if "/worktrees/" in open(e.path, errors="ignore").read(4096): print(f"W\t{c}")
      except OSError: pass
    elif depth < 5 and stat.S_ISDIR(s.st_mode): st.append((e.path, depth + 1))
PY`;
async function listSsh(host: string, ssh: string): Promise<Listed[] | null> {
  // POSIX sh, whatever the login shell: zsh stops at a glob that matches nothing.
  const script = host === "gad" ? GAD_LIST : String.raw`for t in ~/github/wt/*/* ~/github/workspaces/*/* ~/orca/workspaces/*/*; do [ -d "$t" ] || continue; printf 'F\t%s\n' "$t"; for d in "$t" "$t"/*; do [ -f "$d/.git" ] && printf 'W\t%s\n' "$d"; [ -d "$d/.git" ] && printf 'C\t%s\n' "$d"; done; done; true`;
  const r = await run("ssh", ["-n", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ssh, `sh -c '${script.replace(/'/g, "'\\''")}'`]);
  if (!r.ok) return null;
  const lines = r.out.split("\n").map((l) => l.split("\t")).filter(([k, p]) => k && p), out: Listed[] = [];
  const git = new Map(lines.filter(([k]) => k === "W" || k === "C").map(([k, p]) => [p, k === "W" ? "worktree" as const : "clone" as const]));
  for (const [p, kind] of git) out.push({ host, path: p, kind });
  // a task folder that holds a worktree or clone (itself or one level down) is counted through it
  for (const [k, p] of lines) if (k === "F" && ![...git.keys()].some((g) => g === p || g.startsWith(p + "/"))) out.push({ host, path: p, kind: "folder" });
  return out;
}
function fleet(): { id: string; ssh: string }[] {
  const file = join(HOME, ".config/yataverse/fleet-nodes.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).nodes ?? []).filter((n: any) => n.enabled !== false && n.sshHost).map((n: any) => ({ id: n.id, ssh: n.sshHost })) : [];
}
export async function collectReport(hosts: string[]) {
  const items: Listed[] = [], unreachable: string[] = [];
  await Promise.all(hosts.map(async (h) => {
    const got = h === "mac" ? await listMac() : await listSsh(h, h === "gad" ? "gad@gad" : fleet().find((n) => n.id === h)?.ssh ?? h);
    if (got) items.push(...got); else unreachable.push(h);
  }));
  items.sort((a, b) => a.host.localeCompare(b.host) || a.path.localeCompare(b.path));
  return { report: placementReport(items, new Date().toISOString(), unreachable.sort()), items };
}

/** Facts for a new worktree from the last supervisor reading and this host's disk. */
async function factsFor(host: string, path: string): Promise<CreateFacts> {
  const latest = join(state(), "latest.json"), r = existsSync(latest) ? JSON.parse(readFileSync(latest, "utf8")) : null;
  const fresh = r && Date.now() - Date.parse(r.at) < 30 * 60000;
  const disk = fresh ? r.disks?.find((d: any) => d.id === (host === "gad" ? "gad" : "mac"))?.freeGiB ?? null : null;
  return { home: HOME, worktrees: fresh ? r.levels?.worktrees?.count ?? null : null, freeGiB: disk, exists: host === "gad" ? false : existsSync(path), at: new Date().toISOString() };
}
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const cmd = process.argv[2];
  if (cmd === "zones") console.log(JSON.stringify(FOLDER_ZONES.map(zoneRow), null, 1));
  else if (cmd === "classify") console.log(JSON.stringify(classifyPlacement(process.argv[3], process.argv[4], process.argv[5] as PlacementKind | undefined), null, 1));
  else if (cmd === "report") {
    const hosts = arg("hosts")?.split(",") ?? ["mac", "gad", ...fleet().map((n) => n.id)];
    const { report, items } = await collectReport(hosts);
    mkdirSync(state(), { recursive: true });
    const file = join(state(), "placement.json");
    writeFileSync(file + ".tmp", JSON.stringify({ ...report, items }, null, 1), { mode: 0o600 }); renameSync(file + ".tmp", file);
    console.log(JSON.stringify({ at: report.at, unreachable: report.unreachable, worktrees: report.worktrees, counts: report.counts, migrate: report.migrate.length }, null, 1));
  } else if (cmd === "create") {
    const input: CreateInput = { host: arg("host") ?? "mac", org: arg("org") ?? "", repo: arg("repo") ?? "", branch: arg("branch") ?? "", agent: arg("agent") ?? "", task: arg("task") ?? "", path: arg("path"), base: arg("base") };
    const mode: Mode = process.argv.includes("--execute") ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY";
    const path = canonicalWorktreePath(hostClassOf(input.host, ""), HOME, input.agent, input.task);
    const plan = planCreateWorktree(input, await factsFor(input.host, path), mode);
    mkdirSync(state(), { recursive: true });
    const audit = (row: object) => appendFileSync(join(state(), "worktree-creations.jsonl"), JSON.stringify(row) + "\n", { mode: 0o600 });
    audit({ ...plan.creation, at: new Date().toISOString() });
    const r = await executeCreateWorktree(plan, input, await factsFor(input.host, path), run, audit, input.host === "mac" ? null : input.host === "gad" ? "gad@gad" : fleet().find((n) => n.id === input.host)?.ssh ?? null);
    console.log(JSON.stringify({ mode, valid: r.plan.valid, outcome: r.outcome, failures: r.plan.failures, warnings: r.plan.warnings, path: r.plan.path, command: r.plan.command }, null, 1));
    if (!r.plan.valid) process.exitCode = 1;
  } else { console.error("usage: placement.mts zones | classify <host> <path> [kind] | report [--hosts a,b] | create --org O --repo R --branch B --agent A --task T [--host H] [--execute]"); process.exit(2); }
}
