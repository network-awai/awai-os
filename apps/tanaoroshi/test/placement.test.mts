// Placement zones, createWorktree and finishWorktree (codex:folder-worktree-ontology, Bot item 1334).
import assert from "node:assert/strict";
import { test } from "node:test";
import { homedir } from "node:os";
import { classify, zoneOf } from "../supervisor/consumers.mts";
import { canonicalWorktreePath, classifyPlacement, evidencePath, executeCreateWorktree, FOLDER_ZONES, isSecretPath, LIMITS, placementReport, placementRows, planCreateWorktree, type CreateFacts, type CreateInput } from "../supervisor/placement.mts";
import { classify as classifyWorktree, finishVerdict, removable, type Worktree } from "../supervisor/supervisor.mts";

const H = "/Users/a";
const at = (host: string, path: string, kind?: any) => { const p = classifyPlacement(host, path, kind); return [p.zoneId, p.verdict]; };

test("zones: Mac task worktrees, checkouts, evidence, workspaces, the Orca legacy zone and external disks", () => {
  assert.deepEqual(at("mac", `${H}/github/wt/claude/awai-4393-x`, "worktree"), ["mac/task-worktree", "ok"]);
  assert.deepEqual(at("mac", `${H}/github/wt/claude/awai-4393-x/.agent-output/run.log`), ["mac/task-worktree", "ok"]);
  assert.deepEqual(at("mac", `${H}/github/wt/claude`), ["mac/task-worktree", "container"]);
  assert.deepEqual(at("mac", `${H}/github/network-awai/awai-os`, "checkout"), ["mac/canonical-checkout", "ok"]);
  assert.deepEqual(at("mac", `${H}/github/workspaces/worktree-evidence/awai-os/x`), ["mac/evidence", "ok"]);
  assert.deepEqual(at("mac", `${H}/github/workspaces/claude/vm-run`, "vm"), ["mac/workspace", "ok"]);
  // a linked worktree in workspaces, in Orca's folder, or nested in a checkout belongs in ~/github/wt
  assert.deepEqual(at("mac", `${H}/github/workspaces/codex/fix`, "worktree"), ["mac/workspace", "migrate"]);
  assert.deepEqual(at("mac", `${H}/orca/workspaces/awai-os/folder-worktree-ontology`, "worktree"), ["mac/orca-legacy", "migrate"]);
  assert.deepEqual(at("mac", `${H}/github/network-awai/awai-os/.claude/worktrees/x`, "worktree"), ["mac/canonical-checkout", "migrate"]);
  assert.deepEqual(at("mac", "/Volumes/Extreme SSD/github/wt/x", "worktree"), ["mac/external", "migrate"]);
  assert.deepEqual(at("mac", `${H}/scratch-task`, "worktree"), ["mac/misplaced", "migrate"]);
  // Lab LAN Mac minis: the same rules under their own host id
  assert.deepEqual(at("mini-03", "/Users/node/github/wt/codex/t", "worktree"), ["mac/task-worktree", "ok"]);
});

test("zones: gad task workspaces by agent, its protected source tree, the legacy root, and VM output at the host root", () => {
  assert.deepEqual(at("gad", "/home/gad/github/workspaces/claude/awai-4332-ota", "workspace"), ["gad/task-workspace", "ok"]);
  assert.deepEqual(at("gad", "/home/gad/github/workspaces/codex/cf-run/disk.img", "vm"), ["gad/task-workspace", "ok"]);
  assert.deepEqual(at("gad", "/home/gad/github/workspaces/kanji"), ["gad/task-workspace", "container"]);
  assert.deepEqual(at("gad", "/home/gad/awai-desktop-e0b6e768"), ["gad/source-tree", "protected"]);
  assert.deepEqual(at("gad", "/home/gad/awai-desktop-e0b6e768/src/out"), ["gad/source-tree", "protected"]);
  assert.deepEqual(at("gad", "/home/gad/workspaces/awai-os"), ["gad/legacy-workspaces", "migrate"]);
  assert.deepEqual(at("gad", "/home/gad/github/network-awai/awai-os", "checkout"), ["gad/canonical-checkout", "ok"]);
  assert.deepEqual(at("gad", "/home/gad/cuttlefish-big.img", "vm"), ["gad/misplaced", "migrate"]);
  assert.deepEqual(at("gad", "/home/gad/github/wt/claude/x", "worktree"), ["gad/misplaced", "migrate"]);
});

test("consumers use the same zones: one source for task folders and zoneOf", () => {
  assert.equal(classify(`${H}/github/wt/codex/task`).kind, "worktree");
  assert.equal(classify("/home/gad/github/workspaces/claude/run").kind, "worktree");
  assert.equal(classify(`${H}/github/wt/codex`).kind, "other");
  const z = (kind: any, path: string, host?: string) => zoneOf({ kind, path, host });
  assert.equal(z("worktree", `${H}/github/wt/codex/task`), "task-worktree");
  assert.equal(z("worktree", "/home/gad/github/workspaces/claude/run", "gad"), "workspace");
  assert.equal(z("branch", `${H}/github/network-awai/awai-os#branch:x`), "canonical-checkout");
  assert.equal(z("other", "/home/gad/workspaces/awai-os", "gad"), "workspace");
  assert.equal(z("vm", "/home/gad/x.img", "gad"), "vm-build-image");
  assert.equal(z("other", `${H}/loose`), "misplaced");
});

const input: CreateInput = { host: "mac", org: "network-awai", repo: "awai-os", branch: "codex/folder-zones", agent: "codex", task: "folder-zones" };
const facts = (o: Partial<CreateFacts> = {}): CreateFacts => ({ home: H, worktrees: 10, freeGiB: 120, exists: false, at: "2026-12-19T00:00:00Z", ...o });

test("createWorktree validates only by default and plans the canonical path", () => {
  const p = planCreateWorktree(input, facts());
  assert.equal(p.mode, "VALIDATE_ONLY");
  assert.deepEqual([p.valid, p.failures], [true, []]);
  assert.equal(p.path, `${H}/github/wt/codex/folder-zones`);
  assert.deepEqual(p.command, ["git", "-C", `${H}/github/network-awai/awai-os`, "worktree", "add", "-b", "codex/folder-zones", p.path, "origin/HEAD"]);
  assert.equal(p.placement.zoneId, "mac/task-worktree");
  assert.equal(p.creation.outcome, "planned");
  assert.ok(p.warnings.some((w) => w.startsWith("under-ideal")));
  assert.equal(planCreateWorktree({ ...input, host: "gad" }, facts()).path, "/home/gad/github/workspaces/codex/folder-zones");
  assert.equal(canonicalWorktreePath("gad", H, "a", "b"), "/home/gad/github/workspaces/a/b");
});

test("createWorktree refuses over the worktree limit, under the disk floor, and when either is unknown", () => {
  const fail = (f: Partial<CreateFacts>) => planCreateWorktree(input, facts(f)).failures;
  assert.deepEqual(fail({ worktrees: LIMITS.worktrees.max }), [`worktree-limit: 30 + 1 > 30`]);
  assert.deepEqual(fail({ worktrees: LIMITS.worktrees.max - 1 }), []);
  assert.ok(planCreateWorktree(input, facts({ worktrees: 25 })).warnings.some((w) => w.startsWith("over-mean")));
  assert.deepEqual(fail({ worktrees: null }), ["worktree-count-unknown"]);
  assert.deepEqual(fail({ freeGiB: 30 }), ["disk-floor: 30 GiB <= 30"]);
  assert.deepEqual(fail({ freeGiB: 30.1 }), []);
  assert.deepEqual(fail({ freeGiB: null }), ["free-space-unknown"]);
  assert.deepEqual(fail({ exists: true }), [`path-exists: ${H}/github/wt/codex/folder-zones`]);
});

test("createWorktree refuses secret paths, foreign orgs, non-canonical paths and unsafe names", () => {
  const fail = (o: Partial<CreateInput>) => planCreateWorktree({ ...input, ...o }, facts()).failures;
  assert.ok(fail({ task: ".ssh" }).includes("secret-path"));
  assert.ok(fail({ task: "release.keystore" }).includes("secret-path"));
  assert.ok(fail({ branch: "codex/.env-fix" }).includes("secret-path"));
  assert.ok(isSecretPath(`${H}/Library/Keychains/x`) && !isSecretPath(`${H}/github/wt/a/b`));
  assert.ok(fail({ org: "gftd-corp" }).some((f) => f.startsWith("org-not-owned")));
  assert.ok(fail({ path: `${H}/orca/workspaces/awai-os/x` }).some((f) => f.startsWith("non-canonical-path")));
  assert.ok(fail({ agent: "../x" }).some((f) => f.startsWith("bad-agent")));
  assert.ok(fail({ branch: "-f" }).some((f) => f.startsWith("bad-branch")));
  assert.ok(fail({ branch: "a..b" }).some((f) => f.startsWith("bad-branch")));
});

test("createWorktree runs git only in VALIDATE_AND_EXECUTE, validates again first, and audits every attempt", async () => {
  const calls: string[][] = [], audit: any[] = [];
  const runner = async (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return { ok: true, out: "" }; };
  const only = await executeCreateWorktree(planCreateWorktree(input, facts()), input, facts(), runner, (r) => audit.push(r));
  assert.deepEqual([only.executed, only.outcome, calls.length, audit.length], [false, "validate-only", 0, 0]);
  const plan = planCreateWorktree(input, facts(), "VALIDATE_AND_EXECUTE");
  const stale = await executeCreateWorktree(plan, input, facts({ worktrees: 30 }), runner, (r) => audit.push(r));
  assert.deepEqual([stale.executed, stale.outcome, calls.length, audit.at(-1).outcome], [false, "refused", 0, "refused"]);
  const ok = await executeCreateWorktree(plan, input, facts(), runner, (r) => audit.push(r));
  assert.deepEqual([ok.executed, ok.outcome], [true, "created"]);
  assert.deepEqual(calls.map((c) => c.slice(0, 5)), [["git", "-C", `${H}/github/network-awai/awai-os`, "fetch", "-q"], ["git", "-C", `${H}/github/network-awai/awai-os`, "worktree", "add"]]);
  assert.deepEqual(audit.slice(-2).map((a) => a.outcome), ["executing", "created"]);
  const remote: string[][] = [];
  await executeCreateWorktree(planCreateWorktree({ ...input, host: "gad" }, facts(), "VALIDATE_AND_EXECUTE"), { ...input, host: "gad" }, facts(), async (c, a) => { remote.push([c, ...a]); return { ok: true, out: "" }; }, () => {}, "gad@gad");
  assert.ok(remote.every((c) => c[0] === "ssh" && c.includes("gad@gad")) && remote[1].at(-1)!.includes("'/home/gad/github/workspaces/codex/folder-zones'"));
  await assert.rejects(() => executeCreateWorktree(planCreateWorktree({ ...input, host: "gad" }, facts(), "VALIDATE_AND_EXECUTE"), { ...input, host: "gad" }, facts(), async () => ({ ok: true, out: "" }), () => {}, "root@gad"), /ROOT_SSH_FORBIDDEN/);
});

// holdReason reads the organisation from the real ~/github
const wt = (o: Partial<Worktree> = {}): Worktree => ({ repo: `${homedir()}/github/network-awai/awai-os`, path: `${H}/github/wt/codex/t`, head: "abc", branch: "codex/t", locked: false, broken: false,
  dirty: 0, left: [], ignored: [], ancestor: false, unpushed: 0, idleHours: 72, busy: false, prs: [], ...o });
const verdict = (o: Partial<Worktree>) => finishVerdict(classifyWorktree(wt(o), [])).refusals;

test("finishWorktree refuses dirty, unpushed, running and key-holding worktrees, each with its own code", () => {
  assert.deepEqual(verdict({}), []);
  assert.equal(removable(classifyWorktree(wt(), [])), true);
  assert.deepEqual(verdict({ dirty: 2 }), ["dirty"]);
  assert.deepEqual(verdict({ dirty: null }), ["state-unknown"]);
  assert.deepEqual(verdict({ unpushed: 3 }), ["unpushed"]);
  assert.deepEqual(verdict({ unpushed: null }), ["push-state-unknown"]);
  assert.deepEqual(verdict({ busy: true }), ["running-process"]);
  assert.deepEqual(verdict({ dirty: 1, left: ["release.keystore"] }), ["secret-left", "dirty"]);
  assert.deepEqual(verdict({ ignored: ["out/x"] }), ["ignored-files"]);
  assert.deepEqual(verdict({ idleHours: 1 }), ["held: 6 時間以内に使われた"]);
  assert.deepEqual(verdict({ path: `${H}/orca/workspaces/awai-os/t` }), ["held: Orca が管理している"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t" }), []);
  assert.equal(removable(classifyWorktree(wt({ path: "/Volumes/Extreme SSD/wt/t" }), [])), true);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", dirty: 1 }), ["dirty", "held: 外付けディスク（完了・push 済み以外は保持）"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", unpushed: 1 }), ["unpushed", "held: 外付けディスク（完了・push 済み以外は保持）"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", ignored: ["out/x"] }), ["ignored-files", "held: 外付けディスク（完了・push 済み以外は保持）"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", dirty: 1, left: ["release.p12"] }), ["secret-left", "dirty", "held: 外付けディスク（完了・push 済み以外は保持）"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", busy: true }), ["running-process"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", idleHours: 1 }), ["held: 6 時間以内に使われた"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", locked: true }), ["held: ロック中"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", broken: true }), ["held: Git の情報が壊れている"]);
  assert.deepEqual(finishVerdict(classifyWorktree(wt({ path: "/Volumes/Extreme SSD/wt/t" }), ["/Volumes/Extreme SSD/wt"])).refusals, ["held: 残す一覧に入っている"]);
  assert.deepEqual(verdict({ path: "/Volumes/Extreme SSD/wt/t", repo: `${homedir()}/github/external/other` }), ["held: 所有していない組織のリポジトリ"]);
  for (const o of [{ dirty: 2 }, { unpushed: 1 }, { busy: true }, { left: ["id_ed25519"], dirty: 1 }]) assert.equal(removable(classifyWorktree(wt(o), [])), false);
});

test("evidence moves to worktree-evidence/<repo>/<task>", () => {
  assert.equal(evidencePath(H, `${H}/github/wt/codex/t`, `${H}/github/network-awai/awai-os`), `${H}/github/workspaces/worktree-evidence/awai-os/t`);
  assert.equal(classifyPlacement("mac", evidencePath(H, `${H}/github/wt/codex/t`, "network-awai/awai-os")).zoneId, "mac/evidence");
});

test("the placement report counts per host and zone, applies the limit to the Mac and gad, and lists migrate candidates", () => {
  const items = [
    { host: "mac", path: `${H}/github/wt/codex/a`, kind: "worktree" as const, repo: "network-awai/awai-os", branch: "a" },
    { host: "mac", path: `${H}/orca/workspaces/awai-os/b`, kind: "worktree" as const, repo: "network-awai/awai-os", branch: "b" },
    { host: "mac", path: `${H}/github/workspaces/claude/notes`, kind: "folder" as const },
    { host: "mac", path: `${H}/github/wt/claude/multi/awai-os`, kind: "clone" as const },
    { host: "gad", path: "/home/gad/github/workspaces/claude/vm", kind: "folder" as const },
    { host: "gad", path: "/home/gad/workspaces/awai-os", kind: "worktree" as const },
    { host: "mini-01", path: "/Users/node/github/wt/codex/c", kind: "worktree" as const },
  ];
  const r = placementReport(items, "2026-12-19T00:00:00Z");
  assert.deepEqual(r.worktrees, { counted: 3, level: "ok", excess: 0, perHost: { mac: 2, gad: 1, "mini-01": 1 } });
  assert.deepEqual(r.counts.mac, { "mac/task-worktree": { worktrees: 1, clones: 1, folders: 0 }, "mac/orca-legacy": { worktrees: 1, clones: 0, folders: 0 }, "mac/workspace": { worktrees: 0, clones: 0, folders: 1 } });
  // a full clone inside a task folder is reported for a move to a canonical checkout or a linked worktree
  assert.deepEqual(r.migrate.map((m) => m.zoneId), ["mac/orca-legacy", "mac/task-worktree", "gad/legacy-workspaces"]);
  assert.equal(placementReport(items, "t", ["gad"]).worktrees.level, "unknown");
  const rows = placementRows(r, items, "reading-1");
  assert.equal(rows.filter((x) => x.action === "record-folder-zone").length, FOLDER_ZONES.length);
  assert.equal(rows.filter((x) => x.action === "record-worktree-placement").length, items.length);
});

test("every zone, placement and creation row carries only properties the ontology declares", async () => {
  const { readFileSync } = await import("node:fs");
  const o = JSON.parse(readFileSync(new URL("../supervisor/ontology.json", import.meta.url), "utf8")).ontology.objectTypes;
  const props = (t: string) => Object.keys(o[t].objectType.propertyTypes).sort();
  const r = placementReport([{ host: "mac", path: `${H}/github/wt/codex/a`, kind: "worktree" }], "t");
  const rows = placementRows(r, [{ host: "mac", path: `${H}/github/wt/codex/a`, kind: "worktree" }], "x");
  assert.deepEqual(Object.keys(rows[0].params).sort(), props("FolderZone"));
  assert.deepEqual(Object.keys(rows.at(-1)!.params).sort(), props("WorktreePlacement"));
  const p = planCreateWorktree(input, facts());
  assert.deepEqual(Object.keys(p.placement).sort(), props("WorktreePlacement"));
  assert.deepEqual(Object.keys(p.creation).sort(), props("WorktreeCreation"));
});
