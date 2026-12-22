// Worktree ship lifecycle (codex:mac-worktree-ship-ontology, Bot item 1339): the read-only functions and the audited
// executors behind push-worktree-branch and open-worktree-pr. Unknown facts fail closed. No path commits, force-pushes,
// pushes a default branch, or merges a PR. Every execute run re-inspects fresh facts and appends before/after rows.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as placement from "./placement.mts";
import * as supervisor from "./supervisor.mts";

const HOME = homedir(), FOREST = join(HOME, "github");
const state = () => join(process.env.TANAOROSHI_HOME ?? join(HOME, "Library/Application Support/network.itonami.tanaoroshi"), "supervisor");
const ledger = () => join(state(), "worktree-ships.jsonl");
const run: supervisor.RunFn = supervisor.runCommand;
const now = () => new Date().toISOString();

export type ShipAction = "push" | "open-pr" | "merge";
export type ShipDecision = "push" | "open-pr" | "merge" | "finish" | "held";
export const SHIP_ACTION_NAMES = ["push-worktree-branch", "open-worktree-pr", "merge-worktree-pr"];
export const actionName = (a: ShipAction) => a === "push" ? "push-worktree-branch" : a === "open-pr" ? "open-worktree-pr" : "merge-worktree-pr";
export type ShipCheck = { name: string; bucket: string };
export type ShipFacts = {
  path: string; repoPath: string; host: string; repository: string; org: string; repo: string; branch: string; head: string; zoneId: string;
  dirty: number | null; dirtyFiles: string[]; secretFiles: string[]; detached: boolean; defaultBranch: boolean; defaultBranchName: string;
  remoteKnown: boolean; remoteExists: boolean; remoteHead: string | null; remoteAncestor: boolean | null; prState: string; prNumber: number | null;
  prUrl: string; prHead: string; mergedAt: string; running: boolean; idleHours: number | null;
  finishRefusals: string[]; finishEvidenceOnly: boolean; failures: string[]; warnings: string[];
  trackedDirty?: number | null; untrackedFiles?: string[]; locked?: boolean;
  callerExempt?: boolean; runningByOthers?: boolean | null;
  repoArchived?: boolean | null; repoDisabled?: boolean | null; repoKnown?: boolean;
  prMergeable?: string | null; prChecks?: ShipCheck[] | null; prReviewDecision?: string | null; prUnresolvedThreads?: number | null; prIsDraft?: boolean;
  mergeCommit?: string;
};
export type ShipPlan = {
  mode: placement.Mode; action: ShipAction; decision: ShipDecision; valid: boolean; failures: string[]; warnings: string[];
  path: string; repository: string; branch: string; head: string; remoteBranch: string; remoteHead: string | null;
  prNumber: number | null; prUrl: string; prState: string; mergedAt: string; command: string[];
  facts: ShipFacts; ship: Record<string, unknown>;
};

const safeBranch = (branch: string) => /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\.lock$)(?!.*\/$)(?!.*\.$)[^\x00-\x20~^:?*[\\]{1,200}$/.test(branch);
const isDefaultName = (branch: string, defaultBranch: string) => defaultBranch ? branch === defaultBranch : /^(main|master|trunk|default)$/i.test(branch);

function latestLinkIds(path: string): { readingId: string; placementId: string } {
  const file = join(state(), "latest.json");
  if (!existsSync(file)) return { readingId: "", placementId: "" };
  try {
    const r = JSON.parse(readFileSync(file, "utf8"));
    return { readingId: String(r.at ?? ""), placementId: `${r.perHost ? "mac" : "mac"}:${path}@${String(r.at ?? "")}` };
  } catch { return { readingId: "", placementId: "" }; }
}

/** The OSDK WorktreeShip row. Legacy Orca worktrees record the migrate zone; absent PR fields stay absent. */
function shipRow(plan: Omit<ShipPlan, "ship">, readingId = "", placementId = ""): Record<string, unknown> {
  const ts = now();
  const row: Record<string, unknown> = { shipId: `${plan.path}@${ts}`, readingId, placementId, at: ts, host: plan.facts.host, repository: plan.repository, branch: plan.branch,
    head: plan.head, path: plan.path, zoneId: plan.facts.zoneId === "mac/orca-legacy" ? "migrate" : plan.facts.zoneId, mode: plan.mode, valid: plan.valid,
    failures: JSON.stringify(plan.failures), warnings: JSON.stringify(plan.warnings), remoteBranch: plan.remoteBranch, prState: plan.prState,
    prNumber: plan.prNumber, prUrl: plan.prUrl || null, mergedAt: plan.mergedAt || null, outcome: plan.valid ? "planned" : "refused", auditedAt: ts, action: actionName(plan.action), command: JSON.stringify(plan.command), mergeCommit: plan.mergeCommit ?? "" };
  return row;
}

const safeResolve = (p: string) => { try { return realpathSync(resolve(p)); } catch { return resolve(p); } };
export type ShipOpts = { callerPath?: string; expectedHead?: string };
/** Pure verdict for one worktree: push / open-pr / merge / finish / held with every refusal reason. */
export function planShip(fIn: ShipFacts, action: ShipAction = "push", mode: placement.Mode = "VALIDATE_ONLY", opts: ShipOpts = {}, readingId = "", placementId = ""): ShipPlan & { mergeCommit: string } {
  const f = { ...fIn };
  const callerPath = opts.callerPath ? safeResolve(opts.callerPath) : "";
  const isCaller = !!callerPath && safeResolve(f.path) === callerPath;
  if (isCaller && action === "push") f.callerExempt = true;
  const tracked = f.trackedDirty ?? f.dirty;
  const untracked = f.untrackedFiles ?? [];
  const harmlessUntracked = untracked.every((p) => p.startsWith(".agent-output/") || /\.log$/.test(p));
  if (action === "push" && harmlessUntracked && tracked === 0) f.dirty = 0;
  const harmfulUntracked = action === "push" && tracked === 0 && !harmlessUntracked;
  const failures = [...f.failures], warnings = [...f.warnings];
  const fail = (code: string) => { if (!failures.includes(code)) failures.push(code); };
  if (!f.repository || !f.org) fail("repository-unknown");
  if (!placement.ORGS.includes(f.org)) fail(`foreign-org: ${f.org || "unknown"}`);
  if (f.repository === "kotoba-lang/hikari-baito-ludo") fail("repo-excluded: kotoba-lang/hikari-baito-ludo");
  if (f.repoArchived === true) fail("repo-archived");
  else if (f.repoDisabled === true) fail("repo-disabled");
  else if (f.repoKnown === false) fail("repo-state-unknown");
  if (f.detached || !f.branch) fail("detached-head");
  if (f.branch && (!safeBranch(f.branch) || f.defaultBranch || isDefaultName(f.branch, f.defaultBranchName))) fail(`default-branch: ${f.branch}`);
  if (!f.defaultBranchName) fail("default-branch-unknown");
  if (tracked === null || tracked === undefined) fail("dirty-state-unknown"); else if (tracked > 0 || harmfulUntracked) fail("dirty");
  if (f.secretFiles.length) fail(`secret-in-commit: ${f.secretFiles[0]}`);
  if (!f.remoteKnown) fail("remote-state-unknown");
  const busyOthers = f.runningByOthers ?? (f.callerExempt ? false : f.running);
  if (busyOthers === null) fail("process-state-unknown"); else if (busyOthers) fail("running-process");
  if (f.locked) fail("locked");
  const zone = placement.FOLDER_ZONES.find((z) => z.zoneId === f.zoneId);
  const shippable = !!zone && zone.allowedKinds.includes("worktree") && (zone.status === "canonical" || zone.zoneId === "mac/orca-legacy");
  if (!shippable) fail(`non-canonical-zone: ${f.zoneId || "unknown"}`);
  if (!f.head || !/^[0-9a-f]{40}$/.test(f.head)) fail("head-unknown");
  if (mode === "VALIDATE_AND_EXECUTE") {
    if (!opts.expectedHead) fail("no-validate-receipt");
    else if (opts.expectedHead !== f.head) fail(`head-drift: ${opts.expectedHead} != ${f.head}`);
  }
  if (action === "push") {
    if (f.prState === "unknown") fail("pr-state-unknown");
    if (f.remoteKnown && f.remoteExists && f.remoteHead !== f.head && f.remoteAncestor !== true) fail(`head-drift: remote ${f.remoteHead ?? "unknown"} != local ${f.head}`);
  } else if (action === "open-pr") {
    if (!f.remoteKnown || !f.remoteExists || f.remoteHead !== f.head) fail(`branch-not-on-origin: ${f.remoteHead ?? "absent"} != ${f.head}`);
    if (f.prState === "unknown") fail("pr-state-unknown");
    else if (f.prState === "closed" || f.prState === "merged") fail(`pr-not-open: ${f.prState}`);
    else if ((f.prState === "open" || f.prState === "draft") && f.prHead !== f.head) fail(`pr-head-drift: ${f.prHead || "unknown"} != ${f.head}`);
  } else { // merge
    if (f.prState === "unknown") fail("pr-state-unknown");
    else if (f.prState !== "open") fail(`pr-not-open: ${f.prState}`);
    if (f.prIsDraft) fail("draft-pr");
    if (f.prHead && f.prHead !== f.head) fail(`pr-head-drift: ${f.prHead} != ${f.head}`);
    if (!f.remoteKnown || !f.remoteExists || f.remoteHead !== f.head) fail("branch-not-on-origin");
    if (f.prMergeable !== "MERGEABLE") fail(`mergeable: ${f.prMergeable ?? "unknown"}`);
    if (f.prUnresolvedThreads && f.prUnresolvedThreads > 0) fail(`unresolved-threads: ${f.prUnresolvedThreads}`);
    if (f.prReviewDecision && f.prReviewDecision !== "APPROVED" && f.prReviewDecision !== "") fail(`review: ${f.prReviewDecision}`);
    if (f.prChecks === null || f.prChecks === undefined) fail("checks-unknown");
    else { const bad = f.prChecks.filter((c) => c.bucket === "fail" || c.bucket === "cancel"); if (bad.length) fail(`checks-failing: ${bad.map((c) => c.name).join(",")}`); const pend = f.prChecks.filter((c) => c.bucket === "pending"); if (pend.length) fail(`checks-pending: ${pend.length}`); if (!f.prChecks.length) warnings.push("no-checks-reported"); }
  }
  const valid = failures.length === 0;
  const pushed = f.remoteKnown && f.remoteExists && f.remoteHead === f.head;
  const decision: ShipDecision = !valid ? "held"
    : pushed && f.finishRefusals.length === 0 && (f.prState === "merged" || f.prState === "open" || f.prState === "draft") ? "finish"
    : pushed ? "open-pr" : "push";
  const command = action === "push" ? ["git", "-C", f.path, "push", "origin", `${f.branch}:refs/heads/${f.branch}`]
    : action === "open-pr" ? ["gh", "pr", "create", "-R", f.repository, "--base", f.defaultBranchName || "main", "--head", f.branch, "--title", `Ship ${f.branch}`, "--body", `Worktree: ${f.path}`]
    : ["gh", "pr", "merge", String(f.prNumber ?? ""), "-R", f.repository, "--squash", "--delete-branch", "--match-head-commit", f.head];
  const base = { mode, action, decision, valid, failures, warnings, path: f.path, repository: f.repository, branch: f.branch, head: f.head,
    remoteBranch: f.branch ? `refs/heads/${f.branch}` : "", remoteHead: f.remoteHead, prNumber: f.prNumber, prUrl: f.prUrl, prState: f.prState || "unknown",
    mergedAt: f.mergedAt || "", command, facts: { ...f, failures, warnings } };
  const withShip = { ...base, mergeCommit: f.mergeCommit ?? "" };
  return { ...withShip, ship: shipRow(withShip as ShipPlan, readingId, placementId) };
}
export function shipPlan(f: ShipFacts, action: ShipAction = "push", mode: placement.Mode = "VALIDATE_ONLY", readingId = "", placementId = ""): ShipPlan & { mergeCommit: string } { return planShip(f, action, mode, {}, readingId, placementId); }
export const planPush = (f: ShipFacts, mode: placement.Mode = "VALIDATE_ONLY", expectedHead?: string) => planShip(f, "push", mode, { expectedHead });
export const planOpenPr = (f: ShipFacts, mode: placement.Mode = "VALIDATE_ONLY", expectedHead?: string) => planShip(f, "open-pr", mode, { expectedHead });
export const planMerge = (f: ShipFacts, mode: placement.Mode = "VALIDATE_ONLY", expectedHead?: string) => planShip(f, "merge", mode, { expectedHead });

/** Read-only shipState: remote branch existence and PR state for the exact branch/head. */
export async function shipState(repo: string, branch: string, head: string, runner: supervisor.RunFn = run) {
  const remote = await supervisor.remoteBranchState(repo, branch, runner);
  const slug = await supervisor.repoSlugOf(repo, runner);
  const prs = slug ? await supervisor.listPrs(slug, branch, runner) : null;
  const exact = prs?.find((p) => p.headRefOid === head) ?? null;
  const prState = prs === null ? "unknown" : exact ? (exact.isDraft ? "draft" : exact.state === "OPEN" ? "open" : exact.state === "MERGED" ? "merged" : exact.state === "CLOSED" ? "closed" : "unknown") : "none";
  return { repository: slug ?? "", branch, head, remoteKnown: remote.known, remoteExists: remote.exists, remoteHead: remote.head,
    prState, prNumber: exact?.number ?? null, prUrl: exact?.url ?? "", prHead: exact?.headRefOid ?? "", mergedAt: exact?.mergedAt ?? "",
    openPrs: prs?.filter((p) => p.state === "OPEN").map((p) => ({ number: p.number, url: p.url ?? "", headRefOid: p.headRefOid, isDraft: p.isDraft })) ?? [] };
}

/** Read-only cleanupPlan: which finished worktrees may go through finish-worktree. */
export function cleanupPlan(items: supervisor.Worktree[] | { path: string; branch: string; ok: boolean; refusals: string[]; evidenceOnly?: boolean }[]): { finishable: Array<{ path: string; branch: string; head?: string }>; refused: Array<{ path: string; refusals: string[] }>; may: Array<{ path: string; branch: string }>; stay: Array<{ path: string; branch: string; refusals: string[] }>; reasons: Record<string, number> } {
  const rows = (items as any[]).map((it) => it && typeof it === "object" && "ok" in it && "refusals" in it ? { path: it.path, branch: it.branch, head: it.head, ok: it.ok || !!it.evidenceOnly, refusals: it.evidenceOnly ? [] : it.refusals } : (() => { const v = supervisor.finishVerdict(it as supervisor.Worktree); return { path: (it as any).path, branch: (it as any).branch, head: (it as any).head, ok: v.ok, refusals: v.refusals }; })());
  const finishable = rows.filter((r) => r.ok).map((r) => ({ path: r.path, branch: r.branch, head: r.head }));
  const refused = rows.filter((r) => !r.ok).map((r) => ({ path: r.path, refusals: r.refusals }));
  const reasons: Record<string, number> = {}; for (const r of refused) for (const x of r.refusals) { const k = x.split(":")[0]; reasons[k] = (reasons[k] ?? 0) + 1; }
  return { finishable, refused, may: finishable.map((x) => ({ path: x.path, branch: x.branch })), stay: refused.map((x) => ({ path: x.path, branch: rows.find((r) => r.path === x.path)?.branch ?? "", refusals: x.refusals })), reasons };
}

/** Gather fresh facts for one worktree. This is also exported so executors and tests share one closed rule. */
export async function inspectShipFacts(path: string, runner: supervisor.RunFn = run): Promise<ShipFacts> {
  const failures: string[] = [], warnings: string[] = [];
  const w = await supervisor.inspectWorktree(path);
  if (!w) return { path, repoPath: "", host: "mac", repository: "", org: "", repo: "", branch: "", head: "", zoneId: placement.classifyPlacement("mac", path, "worktree").zoneId,
    dirty: null, dirtyFiles: [], secretFiles: [], detached: true, defaultBranch: false, defaultBranchName: "", remoteKnown: false, remoteExists: false, remoteHead: null, remoteAncestor: null,
    prState: "unknown", prNumber: null, prUrl: "", prHead: "", mergedAt: "", running: false, idleHours: null, finishRefusals: ["not-a-linked-worktree"],
    finishEvidenceOnly: false, failures: ["not-a-linked-worktree"], warnings };
  const repo = w.repo.replace(FOREST + "/", ""), [org, ...rest] = repo.split("/"), name = rest.join("/");
  const status = await runner("git", ["--no-optional-locks", "-C", w.path, "status", "--porcelain", "--no-renames", "--untracked-files=all"]);
  const statusLines = status.ok ? status.out.split("\n").filter(Boolean) : [];
  const dirtyFiles = statusLines.map((l) => l.slice(3).trim()).filter(Boolean);
  const trackedDirty = status.ok ? statusLines.filter((l) => !l.startsWith("??")).length : null;
  const untrackedFiles = statusLines.filter((l) => l.startsWith("??")).map((l) => l.slice(3).trim()).filter(Boolean);
  const remote = w.branch ? await supervisor.remoteBranchState(w.repo, w.branch, runner) : { known: true, exists: false, head: null };
  const remoteAncestor = remote.exists && remote.head && remote.head !== w.head
    ? (await runner("git", ["--no-optional-locks", "-C", w.path, "merge-base", "--is-ancestor", remote.head, w.head])).ok
    : null;
  const slug = await supervisor.repoSlugOf(w.repo, runner);
  const repoSt = slug ? await supervisor.repoState(slug, runner) : { known: false, archived: false, disabled: false };
  const prs = slug && w.branch ? await supervisor.listPrs(slug, w.branch, runner) : null;
  const exact = prs?.find((p) => p.headRefOid === w.head) ?? null;
  const open = prs?.find((p) => p.state === "OPEN") ?? null;
  const chosen = exact ?? open;
  const prState = prs === null ? "unknown" : chosen ? (chosen.isDraft ? "draft" : chosen.state === "OPEN" ? "open" : chosen.state === "MERGED" ? "merged" : chosen.state === "CLOSED" ? "closed" : "unknown") : "none";
  let prChecks: ShipCheck[] | null = null;
  if (chosen && chosen.state === "OPEN" && slug) {
    const c = await runner("gh", ["pr", "checks", String(chosen.number), "-R", slug, "--json", "name,bucket"]);
    try { const t = c.out.trim(); prChecks = t && t.startsWith("[") ? JSON.parse(t) : []; } catch { prChecks = null; }
  }
  const secretFiles = [...new Set([...dirtyFiles, ...w.left])].filter((p) => placement.isSecretPath(p));
  const def = await runner("git", ["--no-optional-locks", "-C", w.repo, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
  const defaultBranch = def.ok && def.out.trim() ? def.out.trim().replace(/^origin\//, "") : "";
  if (w.branch) {
    const base = defaultBranch ? `origin/${defaultBranch}` : "origin/main";
    const diff = await runner("git", ["--no-optional-locks", "-C", w.path, "diff", "--name-only", `${base}...HEAD`]);
    if (diff.ok) { for (const p of diff.out.split("\n").filter(Boolean)) if (placement.isSecretPath(p)) secretFiles.push(p); }
    else failures.push("commit-range-unknown");
  }
  const finish = supervisor.finishVerdict(w);
  return { path: w.path, repoPath: w.repo, host: "mac", repository: slug ?? repo, org: org ?? "", repo: name, branch: w.branch, head: w.head,
    zoneId: placement.classifyPlacement("mac", w.path, "worktree").zoneId, dirty: trackedDirty, dirtyFiles, secretFiles: [...new Set(secretFiles)], trackedDirty, untrackedFiles, locked: w.locked, repoKnown: repoSt.known, repoArchived: repoSt.archived, repoDisabled: repoSt.disabled,
    detached: !w.branch, defaultBranch: isDefaultName(w.branch, defaultBranch), defaultBranchName: defaultBranch, remoteKnown: remote.known, remoteExists: remote.exists, remoteHead: remote.head, remoteAncestor,
    prState, prNumber: chosen?.number ?? null, prUrl: chosen?.url ?? "", prHead: chosen?.headRefOid ?? "", mergedAt: chosen?.mergedAt ?? "",
    prMergeable: chosen?.mergeable ?? null, prIsDraft: !!chosen?.isDraft, prReviewDecision: chosen?.reviewDecision ?? null, prUnresolvedThreads: chosen?.unresolvedThreads ?? null, prChecks,
    running: w.busy, idleHours: w.idleHours, finishRefusals: finish.refusals, finishEvidenceOnly: false, failures, warnings };
}

export const LEDGER = "worktree-ships.jsonl";
export const stateDir = () => state();
/** Read-only shipPlan for one worktree. */
export async function shipPlanForPath(path: string, action: ShipAction = "push", mode: placement.Mode = "VALIDATE_ONLY", runner: supervisor.RunFn = run): Promise<ShipPlan> {
  const ids = latestLinkIds(resolve(path));
  return planShip(await inspectShipFacts(resolve(path), runner), action, mode, { callerPath: process.cwd() }, ids.readingId, ids.placementId);
}

/** Execute exactly one push, PR creation or merge. VALIDATE_ONLY never runs a command. VALIDATE_AND_EXECUTE re-reads every fact,
 *  refuses on drift, appends the executing row, runs git/gh once, reads back, and appends the terminal row. */
export async function executeShip(action: ShipAction, path: string, mode: placement.Mode = "VALIDATE_ONLY", runner: supervisor.RunFn = run,
  audit = (row: object) => { mkdirSync(state(), { recursive: true }); appendFileSync(ledger(), JSON.stringify(row) + "\n", { mode: 0o600 }); }, inspect = inspectShipFacts, expectedHead?: string, callerPathArg?: string) {
  const ids = latestLinkIds(resolve(path));
  const callerPath = callerPathArg ?? process.cwd();
  const initial = planShip(await inspect(path, runner), action, mode, { callerPath, expectedHead }, ids.readingId, ids.placementId);
  if (mode !== "VALIDATE_AND_EXECUTE") {
    audit({ ...initial.ship, outcome: initial.valid ? "planned" : "refused", auditedAt: now() });
    return { executed: false, outcome: "validate-only", plan: initial };
  }
  const fresh = planShip(await inspect(path, runner), action, "VALIDATE_AND_EXECUTE", { callerPath, expectedHead: initial.head }, ids.readingId, ids.placementId);
  if (!fresh.valid || fresh.head !== initial.head || fresh.path !== initial.path) {
    const refused = { ...fresh.ship, outcome: "refused", auditedAt: now() };
    audit(refused);
    return { executed: false, outcome: "refused", plan: fresh, row: refused };
  }
  const executing = { ...fresh.ship, outcome: "executing", auditedAt: now() };
  audit(executing);
  let r: { ok: boolean; out: string };
  if (action === "push") {
    if (fresh.remoteExists && fresh.remoteHead === fresh.head) {
      const row = { ...fresh.ship, outcome: "pushed", auditedAt: now(), remoteBranch: fresh.remoteBranch, remoteHead: fresh.head };
      audit(row);
      return { executed: true, outcome: "pushed", plan: fresh, row };
    }
    r = await runner("git", ["--no-optional-locks", "-C", fresh.path, "push", "origin", `${fresh.branch}:refs/heads/${fresh.branch}`], 300000);
    const after = await supervisor.remoteBranchState(fresh.facts.repoPath, fresh.branch, runner);
    const ok = r.ok && after.known && after.exists && after.head === fresh.head;
    const row = { ...fresh.ship, outcome: ok ? "pushed" : "failed", auditedAt: now(), remoteBranch: fresh.remoteBranch, remoteHead: after.head ?? "", output: r.out.split("\n").slice(-3).join("\n") };
    audit(row);
    return { executed: ok, outcome: String(row.outcome), plan: fresh, row };
  }
  if (action === "merge") {
    if (fresh.command.includes("--admin")) throw new Error("--admin is never used");
    r = await runner("gh", ["pr", "merge", String(fresh.prNumber), "-R", fresh.repository, "--squash", "--delete-branch", "--match-head-commit", fresh.head], 180000);
    const after = await shipState(fresh.facts.repoPath, fresh.branch, fresh.head, runner);
    const ok = r.ok && after.prState === "merged";
    const row = { ...fresh.ship, outcome: ok ? "merged" : "failed", auditedAt: now(), prNumber: fresh.prNumber ?? 0, prUrl: fresh.prUrl, prState: after.prState, prHead: fresh.facts.prHead, mergeCommit: after.mergedAt ?? "", output: r.out.split("\n").slice(-3).join("\n") };
    audit(row);
    return { executed: ok, outcome: String(row.outcome), plan: fresh, row };
  }
  if (fresh.prState === "open" || fresh.prState === "draft") {
    const reused = { ...fresh.ship, outcome: "reused", auditedAt: now(), prNumber: fresh.prNumber ?? 0, prUrl: fresh.prUrl, prState: fresh.prState, prHead: fresh.facts.prHead };
    audit(reused);
    return { executed: true, outcome: "reused", plan: fresh, row: reused };
  }
  const body = `Worktree: ${fresh.path}\nHead: ${fresh.head}\nRepository: ${fresh.repository}\nBranch: ${fresh.branch}`;
  r = await runner("gh", ["pr", "create", "-R", fresh.repository, "--base", fresh.facts.defaultBranchName, "--head", fresh.branch, "--title", `Ship ${fresh.branch}`, "--body", body], 120000);
  const after = await shipState(fresh.facts.repoPath, fresh.branch, fresh.head, runner);
  const ok = r.ok && after.prState !== "unknown" && after.prHead === fresh.head && (after.prState === "open" || after.prState === "draft");
  const row = { ...fresh.ship, outcome: ok ? "opened" : "failed", auditedAt: now(), prNumber: after.prNumber ?? 0, prUrl: after.prUrl, prState: after.prState, prHead: after.prHead, output: r.out.split("\n").slice(-3).join("\n") };
  audit(row);
  return { executed: ok, outcome: String(row.outcome), plan: fresh, row };
}

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const cmd = process.argv[2], path = resolve(arg("path") ?? process.argv[3] ?? ""), action: ShipAction = (arg("action") as ShipAction) ?? (cmd === "open-pr" ? "open-pr" : cmd === "merge" ? "merge" : "push");
  if (cmd === "plan") console.log(JSON.stringify(await shipPlanForPath(path, action), null, 1));
  else if (cmd === "state") {
    const w = await supervisor.inspectWorktree(path);
    console.log(JSON.stringify(w ? await shipState(w.repo, w.branch, w.head) : { prState: "unknown" }, null, 1));
  } else if (cmd === "cleanup") {
    const out = { at: now(), ...cleanupPlan(await supervisor.cleanupRows()) };
    mkdirSync(state(), { recursive: true });
    appendFileSync(join(state(), "cleanup-plan.json"), JSON.stringify(out) + "\n", { mode: 0o600 });
    console.log(JSON.stringify(out, null, 1));
  } else if (cmd === "push" || cmd === "open-pr" || cmd === "merge") {
    const mode: placement.Mode = process.argv.includes("--execute") ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY";
    const r = await executeShip(action, path, mode, run, undefined, undefined, arg("head"), process.cwd());
    const row = "row" in r ? r.row as Record<string, unknown> : undefined;
    console.log(JSON.stringify({ mode, action, valid: r.plan.valid, decision: r.plan.decision, failures: r.plan.failures, outcome: r.outcome,
      prNumber: row?.prNumber ?? r.plan.prNumber, prUrl: row?.prUrl ?? r.plan.prUrl }, null, 1));
    if (!r.plan.valid) process.exitCode = 1;
  } else { console.error("usage: ship.mts plan <path> [--action push|open-pr|merge] | state <path> | cleanup | push|open-pr|merge <path> [--execute --head SHA]"); process.exit(2); }
}
