import { test } from "node:test";
import assert from "node:assert/strict";
import { admit, classify, GIB, ownerAndKind, parseMeasure, toObjects } from "./disk-control.mts";

const wt = { path: "/home/gad/github/wt/claude/x", bytes: 5 * GIB, kind: "git-worktree", owner: "claude", head: "aaa", dirty: false, untrackedNonJunk: false };

test("worktree rules: dirty, untracked, open PR, merged head, ancestor, unmerged commits", () => {
  assert.equal(classify({ ...wt, dirty: true }).reason, "tracked changes");
  assert.equal(classify({ ...wt, untrackedNonJunk: true }).verdict, "held");
  assert.equal(classify({ ...wt, pr: { number: 7, state: "OPEN", headRefOid: "aaa" } }).reason, "open PR #7");
  assert.equal(classify({ ...wt, pr: { number: 7, state: "MERGED", headRefOid: "aaa" } }).verdict, "collectable");
  assert.equal(classify({ ...wt, pr: { number: 7, state: "MERGED", headRefOid: "bbb" } }).verdict, "held");
  assert.equal(classify({ ...wt, pr: { number: 7, state: "CLOSED", headRefOid: "aaa" }, headIsAncestorOfDefault: false }).verdict, "held");
  assert.equal(classify({ ...wt, headIsAncestorOfDefault: true }).verdict, "collectable");
  assert.equal(classify({ ...wt }).verdict, "unknown");
  assert.equal(classify({ ...wt, dirty: undefined }).verdict, "unknown");
});

test("in use and unknown owner are held before anything else", () => {
  assert.equal(classify({ ...wt, inUse: true, inUseBy: "mount /x", headIsAncestorOfDefault: true }).verdict, "held");
  assert.equal(classify({ ...wt, owner: "unknown", headIsAncestorOfDefault: true }).reason, "owner unknown");
});

test("workspaces are collectable only when released by their owner", () => {
  const ws = { path: "/home/gad/github/workspaces/codex/t", bytes: GIB, kind: "workspace", owner: "codex" };
  assert.equal(classify({ ...ws, released: true }).verdict, "collectable");
  assert.equal(classify({ ...ws, released: false }).verdict, "held");
  assert.equal(classify(ws).verdict, "unknown");
  assert.equal(classify({ path: "/home/gad/awai-desktop-e0b6e768", bytes: GIB, kind: "aosp-tree", owner: "gad" }).verdict, "held");
});

test("owner and kind come from the path layout only", () => {
  assert.deepEqual(ownerAndKind("/home/gad/github/workspaces/codex/awai-3064"), { owner: "codex", kind: "workspace" });
  assert.deepEqual(ownerAndKind("/home/gad/github/wt/claude/t"), { owner: "claude", kind: "git-worktree" });
  assert.deepEqual(ownerAndKind("/home/gad/awai-desktop-e0b6e768"), { owner: "unknown", kind: "aosp-tree" });
  assert.deepEqual(ownerAndKind("/home/gad/cpt-clj"), { owner: "unknown", kind: "other" });
});

test("admission: free minus projected must stay at or above the floor", () => {
  const volume = { volumeId: "gad:/", host: "gad", mountPoint: "/", sizeBytes: 914 * GIB, freeBytes: 56 * GIB, floorBytes: 40 * GIB, measuredAt: "", source: "" };
  const ok = admit(volume, { job: "small", issue: "AWAI-1", projectedBytes: 16 * GIB }, []);
  assert.equal(ok.decision, "admitted");
  assert.equal(ok.shortfallBytes, 0);
  const consumers = [classify({ ...wt, headIsAncestorOfDefault: true })];
  const no = admit(volume, { job: "framework", issue: "AWAI-4341", projectedBytes: 60 * GIB }, consumers);
  assert.equal(no.decision, "refused");
  assert.equal(no.shortfallBytes, 44 * GIB);
  assert.equal(no.collectableBytes, 5 * GIB);
  assert.throws(() => admit(volume, { job: "x", issue: "y", projectedBytes: Number.NaN }, []));
});

test("parseMeasure marks mounts and live cwds as in use", () => {
  const text = [
    "VOLUME\t981000000000\t60000000000\t/",
    "DIR\t100\t/home/gad/github/workspaces/codex/a",
    "DIR\t200\t/home/gad/github/workspaces/claude/b",
    "DIR\t300\t/home/gad/github/workspaces/claude/c",
    "MOUNT\t/",
    "MOUNT\t/home/gad/github/workspaces/codex/a/disk",
    "CWD\t42\t/home/gad/github/workspaces/claude/b/sub",
  ].join("\n");
  const { volume, consumers } = parseMeasure(text, "gad");
  assert.equal(volume.freeBytes, 60000000000);
  assert.equal(consumers[0].reason, "in use: mount /home/gad/github/workspaces/codex/a/disk");
  assert.equal(consumers[1].reason, "in use: pid 42 cwd");
  assert.equal(consumers[2].verdict, "unknown");
  const objects = toObjects(volume, consumers);
  assert.equal(objects.DiskConsumer.length, 3);
  assert.equal(objects.DiskConsumer[0].volumeId, "gad:/");
});
