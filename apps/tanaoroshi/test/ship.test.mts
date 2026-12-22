import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cleanupPlan, executeShip, planMerge, planShip, shipPlan, shipState, type ShipFacts } from "../supervisor/ship.mts";
import { finishVerdict, junkPaths, type Worktree } from "../supervisor/supervisor.mts";

const H = "/Users/a", HEAD = "a".repeat(40), OTHER = "b".repeat(40);
const facts = (o: Partial<ShipFacts> = {}): ShipFacts => ({ path: `${H}/github/wt/codex/task`, repoPath: `${H}/github/network-awai/awai-os`, host: "mac", repository: "network-awai/awai-os", org: "network-awai", repo: "awai-os", branch: "codex/task", head: HEAD,
  zoneId: "mac/task-worktree", dirty: 0, dirtyFiles: [], secretFiles: [], detached: false, defaultBranch: false, defaultBranchName: "main", remoteKnown: true, remoteExists: false, remoteHead: null, remoteAncestor: null,
  prState: "none", prNumber: null, prUrl: "", prHead: "", mergedAt: "", running: false, idleHours: 72, finishRefusals: [], finishEvidenceOnly: false, failures: [], warnings: [], ...o });

test("shipPlan is VALIDATE_ONLY by default and accepts a clean owned branch", () => {
  const p = shipPlan(facts());
  assert.deepEqual([p.mode, p.valid, p.decision, p.failures], ["VALIDATE_ONLY", true, "push", []]);
  assert.deepEqual(p.command.slice(0, 5), ["git", "-C", `${H}/github/wt/codex/task`, "push", "origin"]);
  assert.ok(!p.command.includes("--force"));
});

test("push refuses dirty, detached, default branch, secret-named files and foreign org", () => {
  assert.ok(shipPlan(facts({ dirty: 1 })).failures.includes("dirty"));
  assert.ok(shipPlan(facts({ detached: true, branch: "" })).failures.includes("detached-head"));
  assert.ok(shipPlan(facts({ branch: "main", defaultBranch: true })).failures.some((x) => x.startsWith("default-branch")));
  assert.ok(shipPlan(facts({ secretFiles: [".env.local"] })).failures.some((x) => x.startsWith("secret-in-commit")));
  assert.ok(shipPlan(facts({ org: "gftd-corp" })).failures.some((x) => x.startsWith("foreign-org")));
  assert.ok(shipPlan(facts({ zoneId: "mac/external" })).failures.some((x) => x.startsWith("non-canonical-zone")));
  assert.equal(shipPlan(facts({ zoneId: "mac/orca-legacy" })).valid, true, "existing Orca worktrees may ship; finish remains held");
  assert.ok(shipPlan(facts({ defaultBranchName: "" })).failures.includes("default-branch-unknown"));
  assert.ok(shipPlan(facts({ running: true })).failures.includes("running-process"));
});

test("shipPlan refuses remote head drift and open-pr refuses a branch not on origin at the recorded head", () => {
  assert.ok(shipPlan(facts({ remoteExists: true, remoteHead: OTHER })).failures.some((x) => x.startsWith("head-drift")));
  assert.equal(shipPlan(facts({ remoteExists: true, remoteHead: OTHER, remoteAncestor: true })).valid, true, "a normal fast-forward push may update an existing branch");
  assert.ok(shipPlan(facts(), "open-pr").failures.some((x) => x.startsWith("branch-not-on-origin")));
  assert.ok(shipPlan(facts({ remoteExists: true, remoteHead: HEAD, prState: "open", prHead: OTHER }), "open-pr").failures.some((x) => x.startsWith("pr-head-drift")));
  assert.ok(shipPlan(facts({ prState: "unknown" }), "open-pr").failures.includes("pr-state-unknown"));
});

test("shipState reports the exact-head PR and returns unknown on a failed probe", async () => {
  const runner = async (cmd: string, args: string[]) => {
    if (cmd === "git" && args.includes("ls-remote")) return { ok: true, out: `${HEAD}\trefs/heads/codex/task` };
    if (cmd === "git" && args.includes("get-url")) return { ok: true, out: "git@github.com:network-awai/awai-os.git" };
    if (cmd === "gh") return { ok: true, out: JSON.stringify([{ number: 17, state: "OPEN", isDraft: true, headRefOid: HEAD, mergeable: "MERGEABLE", url: "https://github.com/network-awai/awai-os/pull/17" }]) };
    return { ok: false, out: "" };
  };
  const s = await shipState(`${H}/github/network-awai/awai-os`, "codex/task", HEAD, runner);
  assert.deepEqual([s.remoteExists, s.remoteHead, s.prState, s.prNumber, s.prUrl], [true, HEAD, "draft", 17, "https://github.com/network-awai/awai-os/pull/17"]);
  const u = await shipState(`${H}/github/network-awai/awai-os`, "codex/task", HEAD, async () => ({ ok: false, out: "" }));
  assert.deepEqual([u.remoteKnown, u.prState], [false, "unknown"]);
});

test("executeShip runs nothing in VALIDATE_ONLY, reuses an existing open PR at the same head, and audits every attempt", async () => {
  const calls: string[][] = [], audit: any[] = [];
  const runner = async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    if (cmd === "git" && args.includes("ls-remote")) return { ok: true, out: `${HEAD}\trefs/heads/codex/task` };
    if (cmd === "git" && args.includes("get-url")) return { ok: true, out: "git@github.com:network-awai/awai-os.git" };
    if (cmd === "gh") return { ok: true, out: JSON.stringify([{ number: 17, state: "OPEN", isDraft: false, headRefOid: HEAD, mergeable: "MERGEABLE", url: "https://github.com/network-awai/awai-os/pull/17" }]) };
    return { ok: true, out: "" };
  };
  const open = facts({ remoteExists: true, remoteHead: HEAD, prState: "open", prNumber: 17, prUrl: "https://github.com/network-awai/awai-os/pull/17", prHead: HEAD });
  const planOnly = await executeShip("open-pr", facts().path, "VALIDATE_ONLY", runner, (r) => audit.push(r), async () => open);
  assert.deepEqual([planOnly.executed, planOnly.outcome, calls.length, audit.at(-1).outcome], [false, "validate-only", 0, "planned"]);
  const reused = await executeShip("open-pr", open.path, "VALIDATE_AND_EXECUTE", runner, (r) => audit.push(r), async () => open);
  assert.deepEqual([reused.executed, reused.outcome, calls.length, audit.at(-1).outcome, audit.at(-1).prNumber], [true, "reused", 0, "reused", 17]);
});

test("executeShip refuses head drift before any push or PR command and still writes an audit row", async () => {
  const calls: string[][] = [], audit: any[] = [];
  let n = 0;
  const runner = async (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return { ok: true, out: "" }; };
  const inspect = async () => (++n === 1 ? facts({ remoteExists: true, remoteHead: HEAD }) : facts({ remoteExists: true, remoteHead: OTHER }));
  const r = await executeShip("push", facts().path, "VALIDATE_AND_EXECUTE", runner, (row) => audit.push(row), inspect);
  assert.equal(r.outcome, "refused");
  assert.equal(calls.length, 0);
  assert.ok(audit.at(-1).failures.includes("head-drift"));
});

test("executeShip pushes exactly one branch, reads the remote back and writes before/after rows", async () => {
  const calls: string[][] = [], audit: any[] = [];
  let remoteReads = 0;
  const runner = async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    if (cmd === "git" && args.includes("ls-remote")) return { ok: true, out: `${HEAD}\trefs/heads/codex/task` };
    return { ok: true, out: "" };
  };
  let seen = 0;
  const r = await executeShip("push", facts().path, "VALIDATE_AND_EXECUTE", runner, (row) => audit.push(row), async () => facts({ remoteKnown: true, remoteExists: false }));
  assert.deepEqual([r.executed, r.outcome, audit.at(-1).outcome], [true, "pushed", "pushed"]);
  const push = calls.find((c) => c.includes("push"));
  assert.ok(push && push.includes("origin") && push.includes("codex/task:refs/heads/codex/task") && !push.includes("--force"));
  assert.deepEqual(audit.map((a) => a.outcome).slice(-2), ["executing", "pushed"]);
});

test("cleanupPlan and finish still refuse unshipped, dirty and running worktrees", () => {
  const wt = (o: Partial<Worktree> = {}): Worktree => ({ repo: `${H}/github/network-awai/awai-os`, path: `${H}/github/wt/codex/task`, head: HEAD, branch: "codex/task", locked: false, broken: false,
    dirty: 0, left: [], ignored: [], ancestor: false, unpushed: 1, idleHours: 72, busy: false, prs: [], ...o });
  assert.ok(finishVerdict(wt()).refusals.includes("unpushed"));
  assert.ok(finishVerdict(wt({ dirty: 1 })).refusals.includes("dirty"));
  assert.ok(finishVerdict(wt({ busy: true })).refusals.includes("running-process"));
  const plan = cleanupPlan([wt({ unpushed: 0 }), wt({ path: `${H}/github/wt/codex/other`, unpushed: 1 })]);
  assert.deepEqual([plan.finishable.length, plan.refused.length, plan.refused[0].refusals], [1, 1, ["unpushed"]]);
});

test("collect treats only known regenerable junk as removable and never a path outside the worktree", () => {
  assert.deepEqual(junkPaths("?? node_modules\0?? out/cache.pyc\0?? src/new.ts\0!! .pytest_cache\0?? ../outside\0"), ["node_modules", "out/cache.pyc", ".pytest_cache"]);
});

test("audit rows contain the ontology's WorktreeShip properties", async () => {
  const o = JSON.parse(readFileSync(new URL("../supervisor/ontology.json", import.meta.url), "utf8")).ontology.objectTypes.WorktreeShip.objectType.propertyTypes;
  const audit: any[] = [];
  await executeShip("push", facts().path, "VALIDATE_ONLY", async () => ({ ok: true, out: "" }), (r) => audit.push(r), async () => facts());
  assert.deepEqual(Object.keys(audit.at(-1)).sort(), Object.keys(o).sort());
});

test("caller self-ship exemption is bounded to the exact caller worktree and tracked state", () => {
  const self = facts({ running: true });
  assert.equal(planShip(self, "push", "VALIDATE_ONLY", { callerPath: self.path }).valid, true);
  assert.ok(planShip(self, "push", "VALIDATE_ONLY", { callerPath: `${H}/github/wt/codex/other` }).failures.includes("running-process"));
  assert.ok(planShip(facts({ running: true, trackedDirty: 1, dirty: 1 }), "push", "VALIDATE_ONLY", { callerPath: self.path }).failures.includes("dirty"));
  assert.ok(planShip(facts({ runningByOthers: true }), "push", "VALIDATE_ONLY", { callerPath: self.path }).failures.includes("running-process"));
});

test("untracked .agent-output and logs do not count as dirty for push, tracked changes still do", () => {
  assert.equal(planShip(facts({ trackedDirty: 0, dirty: 2, untrackedFiles: [".agent-output/out.json", "run.log"] }), "push").valid, true);
  assert.ok(planShip(facts({ trackedDirty: 1, dirty: 1, untrackedFiles: [".agent-output/out.json"] }), "push").failures.includes("dirty"));
  assert.ok(planShip(facts({ trackedDirty: 0, dirty: 1, untrackedFiles: ["src/new.ts"] }), "push").failures.includes("dirty"));
});

test("archived or disabled repos fail VALIDATE_ONLY with repo-archived, unknown stays closed", () => {
  assert.ok(planShip(facts({ repoArchived: true, repoKnown: true }), "push").failures.includes("repo-archived"));
  assert.ok(planShip(facts({ repoDisabled: true, repoKnown: true }), "push").failures.includes("repo-disabled"));
  assert.ok(planShip(facts({ repoKnown: false }), "push").failures.includes("repo-state-unknown"));
  assert.equal(planShip(facts({ repoArchived: false, repoDisabled: false, repoKnown: true }), "push").valid, true);
});

test("merge-worktree-pr enforces autonomous-pr-policy-v1 and runs squash delete-branch by hand", async () => {
  const base = facts({ prState: "open", prNumber: 17, prUrl: "https://example/17", prHead: HEAD, remoteExists: true, remoteHead: HEAD, prMergeable: "MERGEABLE", prChecks: [{ name: "ci", bucket: "pass" }], prIsDraft: false, prUnresolvedThreads: 0, prReviewDecision: "APPROVED" });
  const ok = planMerge(base);
  assert.deepEqual([ok.valid, ok.command[0], ok.command.includes("--squash"), ok.command.includes("--delete-branch"), ok.command.includes("--admin")], [true, "gh", true, true, false]);
  assert.ok(planMerge({ ...base, prChecks: [{ name: "ci", bucket: "fail" }] }).failures.some((x) => x.startsWith("checks-failing")));
  assert.ok(planMerge({ ...base, prMergeable: "CONFLICTING" }).failures.some((x) => x.startsWith("mergeable")));
  assert.ok(planMerge({ ...base, prUnresolvedThreads: 2 }).failures.some((x) => x.startsWith("unresolved-threads")));
  assert.ok(planMerge({ ...base, org: "gftd-corp", repository: "gftd-corp/x" }).failures.some((x) => x.startsWith("foreign-org")));
  const calls: string[][] = [], audit: any[] = [];
  const runner = async (cmd: string, args: string[]) => { calls.push([cmd, ...args]); if (cmd === "gh" && args.includes("list")) return { ok: true, out: JSON.stringify([{ number: 17, state: "MERGED", isDraft: false, headRefOid: HEAD, mergeable: "MERGEABLE", url: "https://example/17", mergedAt: "2026-12-22T00:00:00Z" }]) }; if (cmd === "git" && args.includes("ls-remote")) return { ok: true, out: HEAD + "\trefs/heads/codex/task" }; if (cmd === "git" && args.includes("get-url")) return { ok: true, out: "git@github.com:network-awai/awai-os.git" }; return { ok: true, out: "" }; };
  const r = await executeShip("merge", base.path, "VALIDATE_AND_EXECUTE", runner, (row) => audit.push(row), async () => base, HEAD);
  assert.deepEqual([r.outcome, calls.some((c) => c.includes("merge") && c.includes("--squash"))], ["merged", true]);
});
