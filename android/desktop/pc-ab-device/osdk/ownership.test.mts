import { test } from "node:test";
import assert from "node:assert/strict";
import { inferOwner, issueKeyOf, judge, matchPrs, parseRefs, sessionFromTranscript, type Consumer, type Session } from "./ownership.mts";

const now = new Date("2026-12-08T12:00:00Z");
const old = "2026-11-01T00:00:00Z";
const s = (id: string, family: Session["family"], startedAt = old, lastActiveAt = old): Session =>
  ({ sessionId: id, agentId: family, family, project: "p", startedAt, lastActiveAt, transcript: "/t" });
const ws: Consumer = { path: "/home/gad/github/workspaces/claude/awai-4299-ota-121", bytes: 1, kind: "workspace", owner: "claude", verdict: "unknown", reason: "" };
const done = { issueKey: "AWAI-4299", state: "Done", stateType: "completed" };

test("transcript path gives agent and session", () => {
  assert.deepEqual(sessionFromTranscript("/u/.codex/sessions/2026/12/07/rollout-2026-12-07T01-02-03-01a21297-ff31-70f2-bd06-73d198e13b8e.jsonl"),
    { sessionId: "codex:01a21297-ff31-70f2-bd06-73d198e13b8e", agentId: "codex", family: "codex", project: "07" });
  assert.equal(sessionFromTranscript("/u/.claude/projects/-Users-j--orca-bots-hermes/abc.jsonl").agentId, "orca-bot:hermes");
  assert.equal(sessionFromTranscript("/u/.claude/projects/-Users-j-orca-workspaces-w1-x/abc.jsonl").agentId, "orca-worker:w1");
  assert.equal(sessionFromTranscript("/u/.claude/projects/-Users-j-github-wt-codex-task/abc.jsonl").agentId, "wt:codex");
  assert.equal(sessionFromTranscript("/u/.claude/projects/-Users-j-github/abc.jsonl").sessionId, "claude:abc");
});

test("issue key comes from the last path segment", () => {
  assert.equal(issueKeyOf("/home/gad/github/workspaces/claude/awai-4316-rc-factory"), "AWAI-4316");
  assert.equal(issueKeyOf("/home/gad/github/workspaces/codex/awai-vm-arm64"), "");
  assert.equal(issueKeyOf("/home/gad/awai-desktop-e0b6e768"), "");
});

test("owner is the earliest session of the family the path names", () => {
  const a = s("claude:a", "claude-code", "2026-11-02T00:00:00Z"), b = s("claude:b", "claude-code", "2026-11-01T00:00:00Z"), c = s("codex:c", "codex", "2026-10-01T00:00:00Z");
  assert.equal(inferOwner(ws, [a, b, c]).session?.sessionId, "claude:b");
  assert.equal(inferOwner(ws, [c]).session?.sessionId, "codex:c");
  assert.match(inferOwner(ws, [c]).basis, /another agent/);
  assert.equal(inferOwner(ws, []).session, undefined);
});

test("verdicts, in order", () => {
  const owner = [s("claude:o", "claude-code")];
  const pr = (state: string) => [{ prId: "r#1", issueKey: "AWAI-4299", repository: "r", number: 1, state, url: "" }];
  assert.match(judge({ ...ws, inUse: true, inUseBy: "pid 1 cwd" }, owner, done, [], now).reason, /^in use/);
  assert.match(judge(ws, owner, done, pr("OPEN"), now).reason, /^open PR r#1/);
  assert.match(judge(ws, owner, undefined, [], now).reason, /state not measured/);
  assert.equal(judge(ws, owner, { ...done, state: "Todo", stateType: "unstarted" }, [], now).verdict, "held");
  assert.match(judge(ws, [s("claude:o", "claude-code", old, "2026-12-08T00:00:00Z")], done, [], now).reason, /was active/);
  assert.equal(judge({ ...ws, path: "/home/gad/awai-desktop-e0b6e768", kind: "aosp-tree" }, owner, undefined, [], now).verdict, "held");
  const busy = [s("claude:o", "claude-code", old, "2026-12-08T00:00:00Z")];
  assert.equal(judge(ws, [...owner, ...busy.map(b => ({ ...b, sessionId: "claude:m" }))], done, [], now, "claude:m").verdict, "release-candidate");
  const rc = judge(ws, owner, done, pr("MERGED"), now);
  assert.equal(rc.verdict, "release-candidate");
  assert.equal(rc.ownerSessionId, "claude:o");
  assert.equal(judge({ ...ws, path: "/home/gad/github/workspaces/codex/awai-vm-arm64", owner: "codex" }, owner, undefined, [], now).verdict, "held");
  assert.equal(judge({ ...ws, path: "/home/gad/github/workspaces/claude/scratch" }, [], undefined, [], now).verdict, "unknown");
});

test("refs and PR matching", () => {
  const refs = parseRefs("/t/a.jsonl:/home/gad/x\n/t/b.jsonl:/home/gad/x\nnoise\n");
  assert.equal(refs.get("/home/gad/x")?.size, 2);
  const rows = [{ repository: "o/r", number: 5, state: "OPEN", title: "AWAI-4299: ota", headRefName: "b", url: "" },
                { repository: "o/r", number: 6, state: "MERGED", title: "x", headRefName: "jun784/awai-4316-y", url: "" }];
  assert.deepEqual(matchPrs(rows, ["AWAI-4299", "AWAI-4316", "AWAI-1"]).map(p => `${p.issueKey} ${p.prId}`), ["AWAI-4299 o/r#5", "AWAI-4316 o/r#6"]);
});
