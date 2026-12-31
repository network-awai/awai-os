import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { World } from "./awai-pr-check-agent.mts";
import { chatOf, daily, endOf, lackOf, pass, readGitHub, readState, say, stateAt, tell, type State } from "./awai-unchecked-merges.mts";

const REPO = "cloud-itonami/itonami", NOW = Date.parse("2027-01-01T00:00:00Z"), MERGED = "2026-12-31T23:30:00Z";
const sha = (c: string) => c.repeat(40);
const spec = (...jobs: Array<string | { id: string; tier: string }>) => JSON.stringify({ schema: "awai-repo-ci.v1", image: "awai-ci-node24:20261224", jobs: jobs.map((j) => ({ ...(typeof j === "string" ? { id: j } : j), steps: [{ id: "unit", run: "true" }] })) });
const SPEC = spec("web", "rust", { id: "slow", tier: "main" });
const st = (id: string, state = "success", createdAt = "2026-12-31T23:00:00Z") => ({ context: `awai-vm/${id}`, state, createdAt });
type S = ReturnType<typeof st>;
type Pr = { number: number; head: string; mergedAt?: string; base?: string; statuses?: S[]; last?: string };

function world(t: TestContext, prs: Pr[], more: Partial<World> & { main?: string; mainStatuses?: S[]; required?: string[]; mainSpec?: string; specs?: Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "unchecked-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = { started: [] as string[][], live: new Set<number>(), asked: [] as string[], history: {} as Record<string, S[]>, main: more.main ?? sha("9"), mainStatuses: more.mainStatuses ?? [], silent: false };
  for (const p of prs) log.history[p.head] = p.statuses ?? [];
  const up = (s: S[]) => ({ contexts: s.map((x) => ({ ...x, state: x.state.toUpperCase() })) });
  const w: World = {
    dir, words: [], now: () => NOW,
    gh: (args) => {
      log.asked.push(args[0]!);
      if (log.silent) return { ok: false, text: "" };
      const commit = /commits\/([0-9a-f]{40})\/statuses/.exec(args[0]!)?.[1];
      if (commit) return { ok: true, text: JSON.stringify([(log.history[commit] ?? []).map((s) => ({ context: s.context, state: s.state, created_at: s.createdAt }))]) };
      return { ok: true, text: JSON.stringify({ data: { repository: {
        defaultBranchRef: { name: "main", branchProtectionRule: more.required ? { requiredStatusCheckContexts: more.required } : null, target: { oid: log.main, status: log.mainStatuses.length ? up(log.mainStatuses) : null, file: { object: { text: more.mainSpec ?? SPEC } } } },
        pullRequests: { nodes: prs.map((p) => ({ number: p.number, title: `Change ${p.number}`, headRefName: `feat/part-${p.number}`, mergedAt: p.mergedAt ?? MERGED, baseRefName: p.base ?? "main", headRefOid: p.head, mergeCommit: { oid: sha("8") }, commits: { nodes: [{ commit: { oid: p.last ?? p.head, status: p.statuses?.length ? up(p.statuses) : null } }] } })) },
      } } }) };
    },
    spec: async (_repo, commit) => ({ text: more.specs?.[commit] ?? SPEC }),
    queue: () => ({ tickets: [], freeGiB: 50 }),
    start: (args) => { log.started.push(args); log.live.add(7000 + log.started.length); return 7000 + log.started.length; },
    alive: (pid) => log.live.has(pid),
    ask: async () => assert.fail("no model is asked"),
    ...more,
  };
  return { w, log, state: readState(null, NOW) };
}
const GREEN = [st("web"), st("rust")];

test("a merge with all checks green is no finding, and nothing is started", async (t) => {
  const { w, log, state } = world(t, [{ number: 1, head: sha("a"), statuses: GREEN }]);
  const r = await pass(w, state, [REPO], true);
  assert.deepEqual([r.found, r.started, r.notes, log.started], [[], [], [], []]);
  assert.deepEqual(log.asked, ["graphql"]); // one request is enough
});

test("empty, running, red and late checks are each found and named", async (t) => {
  const { w, state } = world(t, [
    { number: 1, head: sha("a") },
    { number: 2, head: sha("b"), statuses: [st("web"), st("rust", "pending")] },
    { number: 3, head: sha("c"), statuses: [st("web", "failure"), st("rust", "error")] },
    { number: 4, head: sha("d"), statuses: [st("web"), st("rust", "success", "2026-12-31T23:40:00Z")] },
    { number: 5, head: sha("e"), statuses: [st("web")] },
  ]);
  const r = await pass(w, state, [REPO], true);
  assert.deepEqual(r.found.map((f) => [f.pr, f.missing, f.running, f.red]), [[1, ["web", "rust"], [], []], [2, [], ["rust"], []], [3, [], [], ["web", "rust"]], [4, ["rust"], [], []], [5, ["rust"], [], []]]);
  assert.equal(say(r.found[1]!), `${REPO}#2 went in at ${MERGED} without all checks (still running: rust)`);
});

test("a check that was green, and was run again after the merge, was green at the merge", async (t) => {
  const again = [st("rust", "failure", "2026-12-31T23:50:00Z"), st("rust"), st("web")];
  assert.equal(stateAt(again, "rust", MERGED), "success");
  const { w, log, state } = world(t, [{ number: 1, head: sha("a"), statuses: [again[0]!, again[2]!] }]);
  log.history[sha("a")] = again; // the short answer of GitHub names only the newest
  assert.deepEqual((await pass(w, state, [REPO], true)).found, []);
  await pass(w, state, [REPO], true);
  assert.equal(log.asked.filter((a) => a.includes("statuses")).length, 1); // and it is not asked again
});

test("the commit's own list counts, and what GitHub requires for the branch", async (t) => {
  const older = world(t, [{ number: 1, head: sha("a"), statuses: [st("web")] }], { specs: { [sha("a")]: spec("web") } });
  assert.deepEqual((await pass(older.w, older.state, [REPO], true)).found, []);
  const required = world(t, [{ number: 1, head: sha("a"), statuses: GREEN }], { required: ["awai-vm/slow", "other/check"] });
  assert.deepEqual((await pass(required.w, required.state, [REPO], true)).found.map((f) => f.missing), [["slow"]]);
  const broken = world(t, [{ number: 1, head: sha("a"), statuses: [st("other")] }], { specs: { [sha("a")]: "{}" } });
  assert.deepEqual((await pass(broken.w, broken.state, [REPO], true)).found.map((f) => f.missing), [["web", "rust"]]);
});

test("other branches, older merges and the pull request the owner took out are left alone", async (t) => {
  const { w, state } = world(t, [{ number: 1, head: sha("a"), base: "next" }, { number: 2, head: sha("b"), mergedAt: "2026-12-30T23:00:00Z" }, { number: 581, head: sha("c") }]);
  assert.deepEqual((await pass(w, state, [REPO], true)).found, []);
});

test("results of another commit than the merged one do not count", () => {
  const a = readGitHub(JSON.stringify({ data: { repository: { defaultBranchRef: { name: "main", target: { oid: sha("9") } }, pullRequests: { nodes: [{ number: 1, mergedAt: MERGED, baseRefName: "main", headRefOid: sha("a"), commits: { nodes: [{ commit: { oid: sha("b"), status: { contexts: [st("web")] } } }] } }] } } } }));
  assert.deepEqual(a!.merges[0]!.statuses, []);
});

test("the newest commit of the default branch gets all its checks, once for all merges before it", async (t) => {
  const { w, log, state } = world(t, [{ number: 1, head: sha("a") }, { number: 2, head: sha("b") }]);
  await pass(w, state, [REPO], true);
  assert.deepEqual(log.asked, ["graphql"]); // a commit without any result needs no further request
  assert.deepEqual(log.started, [["run", "--repo", REPO, "--sha", sha("9"), "--execute", "--publish", "--wait-min", "180"]]);
  assert.deepEqual(state.found.map((f) => f.main), [sha("9"), sha("9")]);
  await pass(w, state, [REPO], true); // it runs
  log.live.clear();
  log.history[sha("9")] = [st("web"), st("rust", "failure"), st("slow")];
  const r = await pass(w, state, [REPO], true);
  assert.deepEqual(r.ended.map((c) => c.end), ["red (rust)"]);
  await pass(w, state, [REPO], true); // a red result stands
  assert.equal(log.started.length, 1);
});

test("a merge that comes while the check runs gets the next one", async (t) => {
  const prs: Pr[] = [{ number: 1, head: sha("a") }];
  const { w, log, state } = world(t, prs);
  await pass(w, state, [REPO], true);
  prs.push({ number: 2, head: sha("b") });
  log.main = sha("7");
  await pass(w, state, [REPO], true);
  assert.equal(log.started.length, 1);
  log.live.clear();
  log.history[sha("9")] = [...GREEN, st("slow")];
  await pass(w, state, [REPO], true);
  assert.deepEqual(log.started.map((a) => a[4]), [sha("9"), sha("7")]);
});

test("checks without a result are started again, only those, and not for ever", async (t) => {
  const { w, log, state } = world(t, [{ number: 1, head: sha("a") }]);
  await pass(w, state, [REPO], true);
  log.history[sha("9")] = [st("web"), st("rust", "error"), st("slow")];
  for (let n = 0; n < 4; n++) { log.live.clear(); await pass(w, state, [REPO], true); }
  assert.deepEqual(log.started.slice(1).map((a) => a[6]), ["rust", "rust"]);
  assert.equal(state.checks[0]!.end, "no result after 3 starts (rust)");
});

test("a result or a running check of somebody else on that commit is used", async (t) => {
  const done = world(t, [{ number: 1, head: sha("a") }], { mainStatuses: [...GREEN, st("slow")] });
  assert.deepEqual((await pass(done.w, done.state, [REPO], true)).ended.map((c) => c.end), ["green"]);
  const tickets = [{ repo: REPO, runId: `rci-${sha("9").slice(0, 12)}-web-x`, state: "running", alive: true }];
  const runs = world(t, [{ number: 1, head: sha("a") }], { queue: () => ({ tickets, freeGiB: 50 }) });
  await pass(runs.w, runs.state, [REPO], true);
  assert.deepEqual([done.log.started, runs.log.started, runs.state.checks.length], [[], [], 1]);
});

test("one repository after the other, and none without room or an answer of the machine", async (t) => {
  const two = world(t, [{ number: 1, head: sha("a") }]);
  await pass(two.w, two.state, [REPO, "network-awai/awai-os"], true);
  assert.equal(two.log.started.length, 1);
  assert.equal((await pass(two.w, two.state, [REPO, "network-awai/awai-os"], true)).notes[0], "not started yet for network-awai/awai-os: another check of a default branch runs");
  for (const queue of [null, { tickets: [], freeGiB: 34 }, { tickets: [], freeGiB: null }, { tickets: [], freeGiB: 50, first: "AWAI-1" }]) {
    const { w, log, state } = world(t, [{ number: 1, head: sha("a") }], { queue: () => queue });
    const r = await pass(w, state, [REPO], true);
    assert.deepEqual([r.found.length, log.started.length, state.found[0]!.main], [1, 0, undefined]); // found at once, started later
  }
});

test("when GitHub does not answer, nothing is concluded and nothing is started", async (t) => {
  const { w, log, state } = world(t, [{ number: 1, head: sha("a") }]);
  log.silent = true;
  assert.deepEqual((await pass(w, state, [REPO], true)).notes, [`GitHub did not answer for ${REPO}`]);
  const refused = world(t, [{ number: 1, head: sha("a"), statuses: [st("web")] }], { spec: async () => ({ refused: "403" }) });
  await pass(refused.w, refused.state, [REPO], true);
  assert.deepEqual([state.found, refused.state.found, refused.state.fine, log.started, refused.log.started], [[], [], [], [], []]);
  assert.equal(readGitHub("<html>"), null);
  assert.equal(readGitHub('{"data":{"repository":null}}'), null);
});

test("look starts nothing", async (t) => {
  const { w, log, state } = world(t, [{ number: 1, head: sha("a") }]);
  assert.match((await pass(w, state, [REPO], false)).notes[0]!, /^would start/);
  assert.equal(log.started.length, 0);
});

test("only a red default branch is told: what is red, since when, which merges, and from which chat", async (t) => {
  const prs: Pr[] = [{ number: 1, head: sha("a"), mergedAt: "2026-12-31T22:00:00Z" }];
  const { w, log, state } = world(t, prs);
  const sent: Array<[string, string]> = [], send = (s: string, b: string) => (sent.push([s, b]), true);
  let hour = 0;
  const round = async (main: string, results: S[]) => {
    log.main = main; log.history[main] = results; log.live.clear();
    w.now = () => NOW + ++hour * 3600_000;
    await pass(w, state, [REPO], true); // starts
    log.live.clear();
    await pass(w, state, [REPO], true); // reads
  };
  await round(sha("9"), [...GREEN, st("slow")]);
  assert.equal(tell(state, send), null); // green goes to the record only
  prs.push({ number: 2, head: sha("b"), mergedAt: "2027-01-01T01:10:00Z" }, { number: 3, head: sha("c"), mergedAt: "2027-01-01T01:20:00Z", statuses: GREEN });
  await round(sha("7"), [st("web", "failure"), st("rust"), st("slow")]);
  assert.equal(tell(state, () => false), false); // it did not go out, so it is tried again
  assert.equal(tell(state, send, (b) => (b === "feat/part-2" ? "Part two" : null)), true);
  assert.equal(tell(state, send), null);
  assert.deepEqual(sent, [[`Default branch red: ${REPO} (web)`, [
    `${REPO} at ${sha("7")}`, "Red: web", `Last green commit: ${sha("9")}. Merged after it:`,
    '#2 Change 2 | branch feat/part-2 | without all checks | probably from the chat "Part two"',
    "#3 Change 3 | branch feat/part-3 | with all checks | chat not known",
  ].join("\n")]]);
  // still red with the same check: no second message; a new red one is told
  prs.push({ number: 4, head: sha("d"), mergedAt: "2027-01-01T02:10:00Z" });
  await round(sha("6"), [st("web", "failure"), st("rust"), st("slow")]);
  assert.equal(tell(state, send), null);
  prs.push({ number: 5, head: sha("e"), mergedAt: "2027-01-01T03:10:00Z" });
  await round(sha("5"), [st("web", "failure"), st("rust", "failure"), st("slow")]);
  assert.equal(tell(state, send), true);
  assert.equal(sent.length, 2);
  assert.match(sent[1]![1], /Red: web, rust\nLast green commit: 9{40}/);
});

test("a chat is named only when its folder is the branch's, or when it is the only one", () => {
  const hits = (...h: unknown[]) => JSON.stringify({ result: { hits: h } });
  assert.equal(chatOf(hits({ title: "Talks about it", cwd: "/w/other" }, { title: "Works\non it", cwd: "/w/part-2" }), "feat/part-2"), "Works on it");
  assert.equal(chatOf(hits({ title: "A", cwd: "/w/x" }, { title: "B", cwd: "/w/y" }), "feat/part-2"), null);
  assert.equal(chatOf(hits({ title: "A", cwd: "/w/x" }), "feat/part-2"), "A");
  assert.equal(chatOf("", "feat/part-2"), null);
});

test("the daily lines never call a branch green that had an unchecked merge after its check", () => {
  const f = (repo: string, pr: number, mergedAt: string) => ({ repo, pr, mergedAt, merge: "", missing: ["web"], running: [], red: [] });
  const c = (repo: string, at: string, end?: string) => ({ repo, sha: sha("9"), at, starts: 1, pids: [], end });
  const state: State = { since: "2026-12-30T00:00:00Z", fine: [],
    found: [f("a/green", 1, "2026-12-31T20:00:00Z"), f("a/later", 1, "2026-12-30T20:00:00Z"), f("a/later", 2, "2026-12-31T22:00:00Z"), f("a/never", 1, "2026-12-31T22:00:00Z")],
    checks: [c("a/green", "2026-12-31T21:00:00Z", "green"), c("a/later", "2026-12-31T21:00:00Z", "green"), c("a/later", "2026-12-31T23:00:00Z")] };
  assert.deepEqual(daily(state, ["a/green", "a/later", "a/never", "a/quiet"], NOW).split("\n").slice(2), [
    "- a/green: 1 merged without all checks. Default branch: green at 9999999999; every merge after it had its checks.",
    "- a/later: 1 merged without all checks. Default branch: not known: green at 9999999999, then 1 merged without all checks, its checks run or wait.",
    "- a/never: 1 merged without all checks. Default branch: not known: 1 merged without all checks.",
    "- a/quiet: 0 merged without all checks. Default branch: not checked: no merge without checks was seen.",
  ]);
});

test("a broken memory stops the program instead of starting everything again", () => {
  assert.throws(() => readState("{", NOW), /cannot be read/);
  const s: State = { since: "2026-01-01T00:00:00Z", fine: [], checks: [], found: [{ repo: REPO, pr: 1, mergedAt: "2026-01-02T00:00:00Z", merge: "", missing: ["web"], running: [], red: [] }] };
  assert.deepEqual(readState(JSON.stringify(s), NOW), { since: "2026-12-18T00:00:00.000Z", fine: [], checks: [], found: [] });
  assert.equal(lackOf(["web"], [st("web")], MERGED), null);
  assert.deepEqual(endOf(["web"], []), { open: ["web"] });
});
