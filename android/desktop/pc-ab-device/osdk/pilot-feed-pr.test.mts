// Tests of feed-pr and merge-feed-pr (AWAI-5007). GitHub is an in-memory stand-in that has no required checks on
// purpose (so the tests show that merge-feed-pr itself refuses a pull request whose checks are not green) and so
// merges whenever it is asked to; origin is a temporary git repository.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PR_CHECKS } from "./pilot-feed-pr.mts";
import { Audit, PILOT, execute, realSys, validate, type Sys } from "./sign-publish.mts";

const KEY = "Generic_x86_64/100", BUILD = "200", INDEX = PILOT.files[0], [OSDK_CI, APK_CI] = PR_CHECKS;
const GREEN = { [OSDK_CI]: "success", [APK_CI]: "success" };

function setup() {
  const root = mkdtempSync(join(tmpdir(), "pilot-feed-pr-")), repo = join(root, "work"), origin = join(root, "origin.git");
  const git = (...a: string[]) => { const r = realSys.run("git", a, { cwd: repo }); assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
  mkdirSync(repo);
  assert.equal(realSys.run("git", ["init", "-q", "--bare", "-b", "main", origin]).status, 0);
  git("init", "-q", "-b", "main"); git("config", "user.name", "test"); git("config", "user.email", "test@example.com"); git("config", "commit.gpgsign", "false");
  git("remote", "add", "origin", origin);
  const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  const index = (v: unknown) => { put(INDEX, `${JSON.stringify(v)}\n`); put(PILOT.files[1], `export default ${JSON.stringify(v)};\n`); };
  index({ [KEY]: [{ id: "a" }] }); git("add", "-A"); git("commit", "-q", "-m", "base"); git("push", "-q", "origin", "HEAD:main");

  const gh = { pr: undefined as undefined | { state: string; isDraft: boolean; head: string }, checks: {} as Record<string, string>, statusFails: false, merges: [] as string[][], beforeMerge: () => {} };
  const publishHead = () => { gh.pr!.head = git("rev-parse", "HEAD"); git("push", "-q", "-f", "origin", "HEAD:refs/pull/7/head"); };
  const ok = (v: unknown) => ({ status: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" }), no = (stderr: string) => ({ status: 1, stdout: "", stderr });
  const github = (a: string[]) => {
    if (a[0] === "pr" && a[1] === "create") { gh.pr = { state: "OPEN", isDraft: false, head: "" }; publishHead(); return ok(`https://github.com/${PILOT.repo}/pull/7\n`); }
    if (a[0] === "pr" && a[1] === "view") {
      const files = git("diff", "--name-only", "origin/main", gh.pr!.head).split("\n").map((path) => ({ path }));
      return ok({ ...gh.pr, headRefOid: gh.pr!.head, isCrossRepository: false, baseRefName: "main", mergeable: "MERGEABLE", url: `https://github.com/${PILOT.repo}/pull/7`, files, mergeCommit: gh.pr!.state === "MERGED" ? { oid: "f".repeat(40) } : null });
    }
    if (a[0] === "pr" && a[1] === "merge") {
      gh.beforeMerge(); gh.merges.push(a);
      const at = a.indexOf("--match-head-commit");
      if (at >= 0 && a[at + 1] !== gh.pr!.head) return no("Head branch was modified. Review and try the merge again.");
      gh.pr!.state = "MERGED"; return ok("");
    }
    const m = /\/commits\/([0-9a-f]{40})\/status/.exec(a[1] ?? "");
    if (a[0] === "api" && m) return gh.statusFails ? no("HTTP 502") : ok({ sha: m[1], statuses: m[1] === gh.pr!.head ? Object.entries(gh.checks).map(([context, state]) => ({ context, state })) : [] });
    return no(`unexpected gh ${a.join(" ")}`);
  };
  const sys: Sys = { ...realSys, run: (cmd, args, o) => (cmd === "gh" ? github(args) : cmd === "git" ? realSys.run(cmd, args, o) : { status: 127, stdout: "", stderr: `unexpected ${cmd}` }), now: () => new Date().toISOString() };
  const ctx = { sys, audit: new Audit(join(root, "audit")), repo };
  const open = async () => {
    index({ [KEY]: [] });
    const v = await validate(ctx, "feed-pr", { build: BUILD, incr: "100", branch: "pilot-feed-test", title: "withdraw", issue: "AWAI-5007" });
    assert.deepEqual(v.reasons, []);
    return execute(ctx, v.runId, v.receipt);
  };
  const check = () => validate(ctx, "merge-feed-pr", { build: BUILD, pr: "7" });
  return { ctx, gh, git, put, index, publishHead, open, check };
}

test("feed-pr opens the pull request and never asks GitHub to merge it", async () => {
  const w = setup(), r = await w.open();
  assert.equal(r.state, "done");
  assert.equal(w.gh.pr?.state, "OPEN");
  assert.deepEqual(w.gh.merges, []);
});

test("merge-feed-pr refuses while a check is missing, running, red or unreadable, and merges nothing", async () => {
  const w = setup(); await w.open();
  const cases: [Record<string, string>, string[]][] = [
    [{}, [`check-missing:${OSDK_CI}`, `check-missing:${APK_CI}`]],
    [{ [OSDK_CI]: "success" }, [`check-missing:${APK_CI}`]],
    [{ [APK_CI]: "success" }, [`check-missing:${OSDK_CI}`]],
    [{ ...GREEN, [OSDK_CI]: "pending" }, [`check-pending:${OSDK_CI}`]],
    [{ ...GREEN, [APK_CI]: "pending" }, [`check-pending:${APK_CI}`]],
    [{ ...GREEN, [OSDK_CI]: "failure" }, [`check-failure:${OSDK_CI}`]],
    [{ ...GREEN, [APK_CI]: "error" }, [`check-error:${APK_CI}`]],
    [{ "awai-vm/other": "success" }, [`check-missing:${OSDK_CI}`, `check-missing:${APK_CI}`]],
  ];
  for (const [checks, reasons] of cases) {
    w.gh.checks = checks;
    const v = await w.check();
    assert.deepEqual([v.decision, v.reasons], ["fail-closed-block", reasons], JSON.stringify(checks));
    await assert.rejects(execute(w.ctx, v.runId, v.receipt));
  }
  w.gh.checks = GREEN; w.gh.statusFails = true;
  assert.deepEqual((await w.check()).reasons, ["checks-unreadable"]);
  assert.deepEqual(w.gh.merges, []);
  assert.equal(w.gh.pr?.state, "OPEN");
});

test("merge-feed-pr merges the checked commit when both checks are green", async () => {
  const w = setup(); await w.open(); w.gh.checks = GREEN;
  const v = await w.check();
  assert.deepEqual(v.reasons, []);
  const r = await execute(w.ctx, v.runId, v.receipt);
  assert.equal(r.state, "done", r.summary);
  assert.equal(w.gh.pr?.state, "MERGED");
  assert.deepEqual(w.gh.merges, [["pr", "merge", "7", "--repo", PILOT.repo, "--squash", "--delete-branch", "--match-head-commit", w.git("rev-parse", "HEAD")]]);
});

test("merge-feed-pr does not merge when a check turns red or the branch moves after the validation", async () => {
  const red = setup(); await red.open(); red.gh.checks = GREEN;
  const a = await red.check(); red.gh.checks = { ...GREEN, [OSDK_CI]: "failure" };
  await assert.rejects(execute(red.ctx, a.runId, a.receipt), /check-failure/);
  assert.deepEqual(red.gh.merges, []);

  const moved = setup(); await moved.open(); moved.gh.checks = GREEN;
  const push = () => { moved.index({ [KEY]: [{ id: "b" }] }); moved.git("commit", "-qam", "later"); moved.publishHead(); };
  const b = await moved.check(); push();
  await assert.rejects(execute(moved.ctx, b.runId, b.receipt), /validate-receipt-missing-or-stale/);
  assert.deepEqual(moved.gh.merges, []);

  // Even a push in the moment between the last look and the merge is refused by GitHub.
  const c = await moved.check(); moved.gh.beforeMerge = () => { moved.index({ [KEY]: [{ id: "c" }] }); moved.git("commit", "-qam", "last"); moved.publishHead(); };
  const r = await execute(moved.ctx, c.runId, c.receipt);
  assert.equal(r.state, "failed");
  assert.equal(moved.gh.pr?.state, "OPEN");
});

test("merge-feed-pr takes only an open pull request that changes nothing but pilot index entries", async () => {
  const w = setup(); await w.open(); w.gh.checks = GREEN;
  w.put("README.md", "x\n"); w.git("add", "-A"); w.git("commit", "-q", "-m", "more"); w.publishHead();
  assert.deepEqual((await w.check()).reasons, ["changes-outside-pilot-index:README.md"]);
  w.gh.pr!.isDraft = true; w.gh.pr!.state = "CLOSED";
  assert.deepEqual((await w.check()).reasons, ["pr-closed", "pr-draft", "changes-outside-pilot-index:README.md"]);
  assert.deepEqual((await validate(w.ctx, "merge-feed-pr", { build: BUILD, pr: "7 --admin" })).reasons, ["pr"]);
  assert.ok(readFileSync(join(w.ctx.repo, INDEX), "utf8").includes(KEY));
});
