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

test("MEASURE_PROGRAM runs with its awai_osdk bundle and returns a typed HostVolume", async () => {
  const { execFileSync } = await import("node:child_process");
  const { chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = (await import("node:path")).default;
  const { attachOsdkBundle } = await import("./polyglot/host-bundle.mts");
  const { MEASURE_PROGRAM, MEASURE_SOURCE, measureInput, parseMeasured } = await import("./disk-control.mts");
  const { readdirSync, statSync } = await import("node:fs");
  // Exercise os.scandir+os.lstat measurements directly (regular files, cross-dir hardlinks, and EACCES unreadable).
  const bin = mkdtempSync(path.join(tmpdir(), "disk-bin-"));
  const work = mkdtempSync(path.join(tmpdir(), "disk-scan-"));
  const unr = path.join(work, "ws-unr", "locked");
  try {
    writeFileSync(path.join(bin, "findmnt"), "#!/bin/sh\nprintf '/\\n/mnt/other\\n'\n"); chmodSync(path.join(bin, "findmnt"), 0o755);
    const wsA = path.join(work, "ws-a"), wsB = path.join(work, "ws-b");
    mkdirSync(wsA, { recursive: true }); mkdirSync(wsB, { recursive: true }); mkdirSync(unr, { recursive: true });
    writeFileSync(path.join(wsA, "own.bin"), Buffer.alloc(65536));
    writeFileSync(path.join(wsA, "shared.bin"), Buffer.alloc(65536));
    linkSync(path.join(wsA, "shared.bin"), path.join(wsB, "shared.bin"));
    writeFileSync(path.join(unr, "secret.bin"), Buffer.alloc(8192));
    chmodSync(unr, 0o000);
    const input = measureInput("gad", new Date("2026-12-16T00:00:00Z"), [`${work}/*`]);
    const run = (given: Record<string, unknown>) => JSON.parse(execFileSync("python3", ["-I", "-c", MEASURE_PROGRAM],
      { input: JSON.stringify(given), encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }).trim().split("\n").pop()!);
    const out = run(attachOsdkBundle(MEASURE_PROGRAM, input));
    const { volume, consumers } = parseMeasured(out, input);
    assert.equal(volume.volumeId, "gad:/");
    assert.equal(volume.source, MEASURE_SOURCE);
    assert.equal(volume.measuredAt, "2026-12-16T00:00:00.000Z");
    assert.ok(volume.sizeBytes > 0 && volume.freeBytes > 0);
    const a = consumers.find((c) => c.path === wsA)!, u = consumers.find((c) => c.path === path.join(work, "ws-unr"))!;
    assert.ok(a.bytes >= 131072 && (a.exclusiveBytes ?? 0) >= 65536 && (a.sharedBytes ?? 0) >= 65536, `expected split hardlink bytes: ${JSON.stringify(a)}`);
    assert.equal(a.unreadable, false);
    assert.equal(u.unreadable, true);
    assert.ok((u.unreadableCount ?? 0) >= 1);
    assert.equal(u.verdict, "unknown");
    assert.match(u.reason, /unreadable.*EACCES/);
    assert.doesNotMatch(MEASURE_PROGRAM, /\b(?:du|find|grep|tune2fs)\b/);
    assert.ok(MEASURE_PROGRAM.includes("aw4600") && MEASURE_PROGRAM.includes("/swap*") && MEASURE_PROGRAM.includes("/var/tmp"));
    assert.deepEqual(run(input), { ok: false, error: "AWAI_OSDK_BUNDLE_REFUSED" });
    assert.throws(() => parseMeasured({ ...out, volume: { ...out.volume, floorBytes: 1 } }, input), /AWAI_OSDK_INVALID/);
    void readdirSync; void statSync;
  } finally {
    try { chmodSync(unr, 0o755); } catch {}
    rmSync(bin, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
