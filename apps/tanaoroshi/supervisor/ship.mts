// Worktree ship lifecycle (codex:mac-worktree-ship-ontology, Bot item 1339): the read-only functions and the audited
// executors behind push-worktree-branch and open-worktree-pr. Unknown facts fail closed. No path commits, force-pushes,
// pushes a default branch, or merges a PR. Every execute run re-inspects fresh facts and appends before/after rows.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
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

export type ShipAction = "push" | "open-pr";
export type ShipDecision = "push" | "open-pr" | "finish" | "held";
export type ShipFacts = {
  path: string; repoPath: string; host: string; repository: string; org: string; repo: string; branch: string; head: string; zoneId: string;
  dirty: number | null; dirtyFiles: string[]; secretFiles: string[]; detached: boolean; defaultBranch: boolean; defaultBranchName: string;
  remoteKnown: boolean; remoteExists: boolean; remoteHead: string | null; remoteAncestor: boolean | null; prState: string; prNumber: number | null;
  prUrl: string; prHead: string; mergedAt: string; running: boolean; idleHours: number | null;
  finishRefusals: string[]; finishEvidenceOnly: boolean; failures: string[]; warnings: string[];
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
    prNumber: plan.prNumber, prUrl: plan.prUrl || null, mergedAt: plan.mergedAt || null, outcome: plan.valid ? "planned" : "refused", auditedAt: ts };
  return row;
}

/** Pure verdict for one worktree: push / open-pr / finish / held with every refusal reason. */
export function shipPlan(f: ShipFacts, action: ShipAction = "push", mode: placement.Mode = "VALIDATE_ONLY", readingId = "", placementId = ""): ShipPlan {
  const failures = [...f.failures], warnings = [...f.warnings];
  const fail = (code: string) => { if (!failures.includes(code)) failures.push(code); };
  if (!f.repository || !f.org) fail("repository-unknown");
  if (!placement.ORGS.includes(f.org)) fail(`foreign-org: ${f.org || "unknown"}`);
  if (f.detached || !f.branch) fail("detached-head");
  if (f.branch && (!safeBranch(f.branch) || f.defaultBranch || isDefaultName(f.branch, f.defaultBranchName))) fail(`default-branch: ${f.branch}`);
  if (!f.defaultBranchName) fail("default-branch-unknown");
  if (f.dirty === null) fail("dirty-state-unknown"); else if (f.dirty > 0) fail("dirty");
  if (f.secretFiles.length) fail(`secret-in-commit: ${f.secretFiles[0]}`);
  if (!f.remoteKnown) fail("remote-state-unknown");
  if (f.running) fail("running-process");
  const zone = placement.FOLDER_ZONES.find((z) => z.zoneId === f.zoneId);
  const shippable = !!zone && zone.allowedKinds.includes("worktree") && (zone.status === "canonical" || zone.zoneId === "mac/orca-legacy");
  if (!shippable) fail(`non-canonical-zone: ${f.zoneId || "unknown"}`);
  if (!f.head || !/^[0-9a-f]{40}$/.test(f.head)) fail("head-unknown");
  if (action === "push") {
    if (f.prState === "unknown") fail("pr-state-unknown");
    if (f.remoteKnown && f.remoteExists && f.remoteHead !== f.head && f.remoteAncestor !== true) fail(`head-drift: remote ${f.remoteHead ?? "unknown"} != local ${f.head}`);
  } else {
    if (!f.remoteKnown || !f.remoteExists || f.remoteHead !== f.head) fail(`branch-not-on-origin: ${f.remoteHead ?? "absent"} != ${f.head}`);
    if (f.prState === "unknown") fail("pr-state-unknown");
    else if (f.prState === "closed" || f.prState === "merged") fail(`pr-not-open: ${f.prState}`);
    else if ((f.prState === "open" || f.prState === "draft") && f.prHead !== f.head) fail(`pr-head-drift: ${f.prHead || "unknown"} != ${f.head}`);
  }
  const valid = failures.length === 0;
  const pushed = f.remoteKnown && f.remoteExists && f.remoteHead === f.head;
  const decision: ShipDecision = !valid ? "held"
    : pushed && f.finishRefusals.length === 0 && (f.prState === "merged" || f.prState === "open" || f.prState === "draft") ? "finish"
    : pushed ? "open-pr" : "push";
  const command = action === "push" ? ["git", "-C", f.path, "push", "origin", `${f.branch}:refs/heads/${f.branch}`]
    : ["gh", "pr", "create", "-R", f.repository, "--base", f.defaultBranchName || "main", "--head", f.branch, "--title", `Ship ${f.branch}`, "--body", `Worktree: ${f.path}`];
  const base = { mode, action, decision, valid, failures, warnings, path: f.path, repository: f.repository, branch: f.branch, head: f.head,
    remoteBranch: f.branch ? `refs/heads/${f.branch}` : "", remoteHead: f.remoteHead, prNumber: f.prNumber, prUrl: f.prUrl, prState: f.prState || "unknown",
    mergedAt: f.mergedAt || "", command, facts: { ...f, failures, warnings } };
  return { ...base, ship: shipRow(base, readingId, placementId) };
}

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
export function cleanupPlan(items: supervisor.Worktree[]): { finishable: Array<{ path: string; branch: string; head: string }>; refused: Array<{ path: string; refusals: string[] }> } {
  const finishable: Array<{ path: string; branch: string; head: string }> = [], refused: Array<{ path: string; refusals: string[] }> = [];
  for (const w of items) {
    const v = supervisor.finishVerdict(w);
    if (v.ok) finishable.push({ path: w.path, branch: w.branch, head: w.head });
    else refused.push({ path: w.path, refusals: v.refusals });
  }
  return { finishable, refused };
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
  const status = await runner("git", ["--no-optional-locks", "-C", w.path, "status", "--porcelain", "--no-renames", "-untracked-files=all"]);
  const dirtyFiles = status.ok ? status.out.split("\n").filter(Boolean).map((l) => l.slice(3).trim()).filter(Boolean) : [];
  const remote = w.branch ? await supervisor.remoteBranchState(w.repo, w.branch, runner) : { known: true, exists: false, head: null };
  const remoteAncestor = remote.exists && remote.head && remote.head !== w.head
    ? (await runner("git", ["--no-optional-locks", "-C", w.path, "merge-base", "--is-ancestor", remote.head, w.head])).ok
    : null;
  const slug = await supervisor.repoSlugOf(w.repo, runner);
  const prs = slug && w.branch ? await supervisor.listPrs(slug, w.branch, runner) : null;
  const exact = prs?.find((p) => p.headRefOid === w.head) ?? null;
  const open = prs?.find((p) => p.state === "OPEN") ?? null;
  const chosen = exact ?? open;
  const prState = prs === null ? "unknown" : chosen ? (chosen.isDraft ? "draft" : chosen.state === "OPEN" ? "open" : chosen.state === "MERGED" ? "merged" : chosen.state === "CLOSED" ? "closed" : "unknown") : "none";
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
    zoneId: placement.classifyPlacement("mac", w.path, "worktree").zoneId, dirty: w.dirty, dirtyFiles, secretFiles: [...new Set(secretFiles)],
    detached: !w.branch, defaultBranch: isDefaultName(w.branch, defaultBranch), defaultBranchName: defaultBranch, remoteKnown: remote.known, remoteExists: remote.exists, remoteHead: remote.head, remoteAncestor,
    prState, prNumber: chosen?.number ?? null, prUrl: chosen?.url ?? "", prHead: chosen?.headRefOid ?? "", mergedAt: chosen?.mergedAt ?? "",
    running: w.busy, idleHours: w.idleHours, finishRefusals: finish.refusals, finishEvidenceOnly: false, failures, warnings };
}

/** Read-only shipPlan for one worktree. */
export async function shipPlanForPath(path: string, action: ShipAction = "push", mode: placement.Mode = "VALIDATE_ONLY", runner: supervisor.RunFn = run): Promise<ShipPlan> {
  const ids = latestLinkIds(resolve(path));
  return shipPlan(await inspectShipFacts(resolve(path), runner), action, mode, ids.readingId, ids.placementId);
}

/** Execute exactly one push or PR creation. VALIDATE_ONLY never runs a command. VALIDATE_AND_EXECUTE re-reads every fact,
 *  refuses on drift, appends the executing row, runs git/gh once, reads back, and appends the terminal row. */
export async function executeShip(action: ShipAction, path: string, mode: placement.Mode = "VALIDATE_ONLY", runner: supervisor.RunFn = run,
  audit = (row: object) => { mkdirSync(state(), { recursive: true }); appendFileSync(ledger(), JSON.stringify(row) + "\n", { mode: 0o600 }); }, inspect = inspectShipFacts) {
  const ids = latestLinkIds(resolve(path));
  const initial = shipPlan(await inspect(path, runner), action, mode, ids.readingId, ids.placementId);
  if (mode !== "VALIDATE_AND_EXECUTE") {
    audit({ ...initial.ship, outcome: initial.valid ? "planned" : "refused", auditedAt: now() });
    return { executed: false, outcome: "validate-only", plan: initial };
  }
  const fresh = shipPlan(await inspect(path, runner), action, "VALIDATE_AND_EXECUTE", ids.readingId, ids.placementId);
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
  const cmd = process.argv[2], path = resolve(arg("path") ?? process.argv[3] ?? ""), action: ShipAction = (arg("action") as ShipAction) ?? (cmd === "open-pr" ? "open-pr" : "push");
  if (cmd === "plan") console.log(JSON.stringify(await shipPlanForPath(path, action), null, 1));
  else if (cmd === "state") {
    const w = await supervisor.inspectWorktree(path);
    console.log(JSON.stringify(w ? await shipState(w.repo, w.branch, w.head) : { prState: "unknown" }, null, 1));
  } else if (cmd === "push" || cmd === "open-pr") {
    const mode: placement.Mode = process.argv.includes("--execute") ? "VALIDATE_AND_EXECUTE" : "VALIDATE_ONLY";
    const r = await executeShip(action, path, mode);
    const row = "row" in r ? r.row as Record<string, unknown> : undefined;
    console.log(JSON.stringify({ mode, action, valid: r.plan.valid, decision: r.plan.decision, failures: r.plan.failures, outcome: r.outcome,
      prNumber: row?.prNumber ?? r.plan.prNumber, prUrl: row?.prUrl ?? r.plan.prUrl }, null, 1));
    if (!r.plan.valid) process.exitCode = 1;
  } else { console.error("usage: ship.mts plan <path> [--action push|open-pr] | state <path> | push <path> [--execute] | open-pr <path> [--execute]"); process.exit(2); }
}
