import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify, consumersOf, decide, decideImage, inventoryDecision, zoneOf, decideReserve, lineage, diff, GAD_DISK_SCRIPT, gitKnown, leaves, mergeSnapshots, parseProbe, PROBE_SCRIPT, PROBES, refConsumers, REMOVE_PY, safe, score, volumes, type Consumer, type Snapshot } from "../supervisor/consumers.mts";

const G = 1024 ** 3;
const base = { bytes: 10 * G, ageHours: 100, shipped: null, liveAgent: false, uniqueWip: null, regenerable: false, protectedBy: null } as const;

test("the path rules: protected kinds come before caches, evidence before everything", () => {
  assert.equal(classify("/Users/a/github/wt/codex/x/.agent-output/local-signing").kind, "evidence");
  assert.equal(classify("/Users/a/.gitlibs/libs").kind, "cache");
  assert.equal(classify("/Users/a/Library/Caches/Google").regenerable, true);
  assert.equal(classify("/home/gad/.cache/huggingface").kind, "model");
  assert.equal(classify("/Users/node/Library/Application Support/yataverse-lan").kind, "cas");
  assert.equal(classify("/Users/a/.lima").kind, "vm");
  assert.equal(classify("/Users/a/.codex").protectedBy !== null, true);
  assert.equal(classify("/home/gad/awai-desktop-e0b6e768/src/out").kind, "build");
  assert.equal(classify("/Users/a/github/wt/codex/task").kind, "worktree");
  assert.equal(classify("/Users/a/somewhere").kind, "other");
  assert.equal(classify("/Volumes/Extreme SSD").kind, "other");
  assert.equal(zoneOf({ kind: "worktree", path: "/Volumes/Extreme SSD/261201-development/worktrees/t", host: "mac" }), "workspace");
});

test("score: protected, live or unique work is 0; unknown work needs a look (30 at most); shipped and regenerable count", () => {
test('hard-protected consumers: ~/.Trash and the four live claude ledgers score 0 and decide keep', () => {
  for (const p of ['/Users/a/.Trash/claude/x', '/Users/a/github/workspaces/claude/awai-sign-publish-audit', '/Users/a/github/workspaces/claude/awai-signing-ledger/deep/x.rlib', '/Users/a/github/workspaces/claude/awai-fleet-ops/actions.jsonl', '/Users/a/github/workspaces/claude/awai-comet-kvm-pilot/comet.mts']) {
    const c = classify(p);
    assert.equal(c.regenerable, false, p);
    assert.ok(c.protectedBy && c.protectedBy.includes('hard-protected'), p + ' -> ' + String(c.protectedBy));
    assert.equal(score({ bytes: 50 * G, ageHours: 9999, shipped: true, liveAgent: false, uniqueWip: false, regenerable: true, protectedBy: c.protectedBy }), 0, p);
  }
  assert.equal(classify('/Users/a/github/workspaces/claude/awai-fleet-ops-backup/x').protectedBy?.includes('hard-protected') ?? false, false);
});
  assert.equal(score({ ...base, protectedBy: "x" }), 0);
  assert.equal(score({ ...base, liveAgent: true, regenerable: true }), 0);
  assert.equal(score({ ...base, uniqueWip: true, shipped: true }), 0);
  assert.equal(score({ ...base, bytes: 100 * G, ageHours: 1000 }), 30);
  assert.equal(score({ ...base, regenerable: true }), 10 + 8 + 10);
  assert.equal(score({ ...base, bytes: 100 * G, ageHours: 1000, shipped: true, uniqueWip: false, regenerable: true }), 100);
});

test("safe: caches and build output when regenerable; worktrees, stashes and branches only shipped, without unique work, 48 hours idle", () => {
  const c = (o: Partial<Consumer>) => ({ host: "mac", volume: "mac", path: "/p", kind: "cache", basis: "", ...base, ...o }) as Omit<Consumer, "id" | "score" | "safe">;
  assert.equal(safe(c({ regenerable: true })), true);
  assert.equal(safe(c({ regenerable: true, liveAgent: true })), false);
  assert.equal(safe(c({ kind: "worktree", shipped: true, uniqueWip: false })), true);
  assert.equal(safe(c({ kind: "worktree", shipped: true, uniqueWip: false, ageHours: 47 })), false);
  assert.equal(safe(c({ kind: "worktree", shipped: true, uniqueWip: null })), false);
  assert.equal(safe(c({ kind: "worktree", shipped: false, uniqueWip: false })), false);
  assert.equal(safe(c({ kind: "vm", regenerable: false, protectedBy: "owner" })), false);
  assert.equal(safe(c({ kind: "other", uniqueWip: false })), false);
});

test("what a directory holds outside its listed children becomes its own (files) consumer", () => {
  const out = ["#vol\t943000000\t60000000\t/", `${3 * 1048576}\t0\t/v`, `${1048576}\t0\t/v/a`].join("\n");
  const cs = consumersOf("gad", parseProbe("gad", out), Date.now());
  assert.deepEqual(cs.map((c) => [c.path, c.bytes / G]), [["/v/a", 1], ["/v/(files)", 2]]);
});

test("leaves keep the deepest entries so bytes are counted once", () => {
  const xs = [{ host: "a", path: "/x" }, { host: "a", path: "/x/y" }, { host: "a", path: "/xz" }, { host: "b", path: "/x" }];
  assert.deepEqual(leaves(xs).map((x) => `${x.host}${x.path}`), ["a/x/y", "a/xz", "b/x"]);
});

test("volumes: macOS Data stands for /, the external SSD is extreme, bind mounts and overlays go", () => {
  const v = (mount: string, sizeGiB = 900, freeGiB = 50) => ({ id: mount, host: "h", mount, sizeGiB, freeGiB });
  const mac = volumes("mac", [v("/"), v("/System/Volumes/Data"), v("/Volumes/Extreme SSD", 1900, 60)]);
  assert.deepEqual(mac.map((x) => [x.id, x.mount]), [["mac", "/"], ["extreme", "/Volumes/Extreme SSD"]]);
  const gad = volumes("gad", [v("/"), v("/home/gad/w/source"), v("/home/gad/w/nbd", 508, 373), v("/var/lib/docker/rootfs/overlayfs/1", 10, 1)]);
  assert.deepEqual(gad.map((x) => x.id), ["gad", "gad:/home/gad/w/nbd"]);
});

test("a probe becomes consumers, with a running process inside marking it live", () => {
  const out = ["#vol\t943000000\t60000000\t/", "1048576\t1700000000\t/home/gad/.cache", "2097152\t1700000000\t/home/gad/w/task", "#cwd\t/home/gad/w/task/src"].join("\n");
  const p = parseProbe("gad", out), cs = consumersOf("gad", p, 1700000000000 + 72 * 3.6e6);
  assert.equal(p.volumes[0].id, "gad");
  const cache = cs.find((c) => c.path.endsWith(".cache"))!, task = cs.find((c) => c.path.endsWith("task"))!;
  assert.deepEqual([cache.bytes, cache.ageHours, cache.safe, cache.volume], [G, 72, true, "gad"]);
  assert.deepEqual([task.liveAgent, task.score, task.safe], [true, 0, false]);
});

test("Git state on the Mac makes a worktree safe only when shipped, clean and idle", () => {
  const out = ["#vol\t943000000\t60000000\t/System/Volumes/Data", "3145728\t0\t/Users/a/github/wt/codex/t"].join("\n");
  const git = new Map([["/Users/a/github/wt/codex/t/repo", { shipped: true, uniqueWip: false, busy: false, idleHours: 60 }]]);
  const [w] = consumersOf("mac", parseProbe("mac", out), Date.now(), git);
  assert.deepEqual([w.kind, w.shipped, w.uniqueWip, w.ageHours, w.safe, w.volume], ["worktree", true, false, 60, true, "mac"]);
  const [u] = consumersOf("mac", parseProbe("mac", out), Date.now(), new Map([["/Users/a/github/wt/codex/t/repo", { shipped: true, uniqueWip: true, busy: false, idleHours: 60 }]]));
  assert.deepEqual([u.safe, u.score], [false, 0]);
});

test("stashes are kept unless their tree is in a pushed commit; branches are safe once merged or pushed", () => {
  const now = Date.now(), old = Math.floor(now / 1000) - 5 * 86400;
  const cs = refConsumers("mac", "mac", now, [{ repo: "o/r", sha: "s1", at: old, subject: "WIP", inPushed: false }, { repo: "o/r", sha: "s2", at: old, subject: "x", inPushed: true }],
    [{ repo: "o/r", name: "done", at: old, merged: true, unpushed: false }, { repo: "o/r", name: "wip", at: old, merged: false, unpushed: true },
      { repo: "o/r", name: "pushed", at: old, merged: false, unpushed: false }]);
  assert.deepEqual(cs.map((c) => [c.kind, c.safe]), [["stash", false], ["stash", true], ["branch", true], ["branch", false], ["branch", true]]);
  assert.equal(cs[4].basis, "branch pushed to origin, not merged");
});

test("diff: growth per consumer, new writers, and free space per volume", () => {
  const c = (path: string, bytes: number) => ({ id: `mac:${path}`, host: "mac", volume: "mac", path, kind: "other", bytes } as Consumer);
  const a: Snapshot = { at: "2026-12-16T00:00:00Z", hosts: [], volumes: [{ id: "mac", host: "mac", mount: "/", sizeGiB: 900, freeGiB: 30 }], consumers: [c("/a", G), c("/b", 5 * G), c("/gone", G)] };
  const b: Snapshot = { at: "2026-12-16T02:00:00Z", hosts: [], volumes: [{ id: "mac", host: "mac", mount: "/", sizeGiB: 900, freeGiB: 20 }], consumers: [c("/a", 4 * G), c("/b", 5 * G), c("/new", 2 * G)] };
  const d = diff(a, b);
  assert.equal(d.hours, 2);
  assert.deepEqual(d.writers.map((g) => [g.path, g.isNew]), [["/a", false], ["/new", true]]);
  assert.deepEqual(d.growth.map((g) => g.path), ["/a", "/new"]);
  assert.deepEqual(d.volumes, [{ id: "mac", freeGiB: 20, deltaFreeGiB: -10 }]);
  assert.deepEqual(d.gone, [{ id: "mac:/gone", bytes: G }]);
  assert.deepEqual(diff(null, b).writers, []);
});

test("the probe script walks each root once, keeps spaces in names, and skips what a deeper probe lists", () => {
  const t = mkdtempSync(join(tmpdir(), "consumers-")), root = join(t, "Extreme SSD");
  try {
    for (const d of ["a/x", "b", "c d/e"]) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, "a/x/f"), Buffer.alloc(64 * 1024)); writeFileSync(join(t, "top"), "x");
    const out = execFileSync("sh", ["-s", "--", `2|${root}`, `0|${t}/*`], { input: PROBE_SCRIPT, encoding: "utf8" });
    const p = parseProbe("mac", out), paths = p.entries.map((e) => e.path.slice(t.length)).sort();
    assert.deepEqual(paths, ["/Extreme SSD", "/Extreme SSD/a", "/Extreme SSD/a/x", "/Extreme SSD/b", "/Extreme SSD/c d", "/Extreme SSD/c d/e", "/top"]);
    const cs = consumersOf("mac", p, Date.now()).map((c) => c.path.slice(t.length)).sort();
    assert.deepEqual(cs, ["/Extreme SSD/a/x", "/Extreme SSD/b", "/Extreme SSD/c d/e", "/top"]);
    assert.ok(p.entries.find((e) => e.path.endsWith("a/x"))!.bytes >= 64 * 1024);
    assert.ok(p.volumes.length > 0 && p.cwds.length > 0);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test("decide: closed on missing data, protected and live stay, costly output goes only when old and the volume is under target", () => {
  const c = (o: Partial<Consumer>) => ({ host: "gad", volume: "gad", path: "/home/gad/aosp/src/out", kind: "build", basis: "", score: 0, safe: true, ...base, regenerable: true, bytes: 40 * G, ageHours: 20 * 24, ...o }) as Consumer;
  assert.deepEqual([decide(c({}), 56).action, decide(c({}), 56).rule, decide(c({}), 56).via], ["remove", "regenerable-high", "rm"]);
  assert.equal(decide(c({}), 300).rule, "target-met", "the owner's ideal is 300 GiB free");
  assert.equal(decide(c({}), 120).rule, "regenerable-high", "120 GiB free is under the 300 GiB ideal");
  assert.equal(decide(c({}), null).rule, "missing-data");
  assert.equal(decide(c({ ageHours: 13 * 24 }), 56).rule, "recent");
  assert.equal(decide(c({ ageHours: NaN }), 56).rule, "missing-data");
  assert.equal(decide(c({ liveAgent: true }), 56).rule, "live");
  assert.equal(decide(c({ protectedBy: "evidence" }), 56).rule, "protected");
  assert.equal(decide(c({ path: "/home/gad/aosp/src/prebuilts" }), 56).rule, "no-rule");
  assert.equal(decide(c({ path: "/home/gad/x/(files)" }), 56).rule, "no-rule");
  assert.equal(decide(c({ bytes: 2 * G, ageHours: 80 }), 200).rule, "regenerable-medium");
  assert.equal(decide(c({ kind: "cache", path: "/root/.cache", bytes: 3 * G }), 10).rule, "no-rule");
  assert.equal(decide(c({ kind: "cache", path: "/Users/a/Library/Caches/Google", bytes: 3 * G, ageHours: 30 }), 200).rule, "regenerable-low");
  assert.deepEqual([decide(c({ kind: "worktree", regenerable: false, shipped: null, uniqueWip: null, safe: false }), 10).rule], ["missing-data"]);
  assert.deepEqual([decide(c({ kind: "worktree", regenerable: false, shipped: true, uniqueWip: false, safe: true }), 10).via], ["collect"]);
  assert.equal(decide(c({ kind: "worktree", regenerable: false, shipped: true, uniqueWip: true, safe: false }), 10).rule, "unique-wip");
});

test("the Git probe: a pushed, clean repository alone is shipped without unique work; extra files, local commits or a detached HEAD keep it", () => {
  const t = mkdtempSync(join(tmpdir(), "consumers-git-"));
  const sh = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  try {
    execFileSync("git", ["init", "-q", "--bare", join(t, "remote.git")]);
    for (const w of ["ws/clean", "ws/extra", "ws/local", "ws/untracked", "ws/detached"]) {
      const r = join(t, w, "repo"); mkdirSync(r, { recursive: true });
      sh(r, "init", "-q"); writeFileSync(join(r, "f"), "x"); sh(r, "add", "f"); sh(r, "commit", "-q", "-m", "c");
      if (w !== "ws/local") { sh(r, "remote", "add", "origin", join(t, "remote.git")); sh(r, "push", "-q", "origin", `HEAD:refs/heads/${w.replace("/", "-")}`); sh(r, "fetch", "-q", "origin"); }
    }
    writeFileSync(join(t, "ws/extra/key.pem"), "secret");
    writeFileSync(join(t, "ws/untracked/repo/new.ts"), "export {};\n");
    sh(join(t, "ws/detached/repo"), "checkout", "-q", "--detach");
    const out = execFileSync("sh", ["-s", "--", `g|${t}/ws/*`], { input: PROBE_SCRIPT, encoding: "utf8" });
    const k = gitKnown(parseProbe("gad", out).git!), at = (w: string) => k.get(join(t, w))!;
    assert.deepEqual([at("ws/clean").shipped, at("ws/clean").uniqueWip], [true, false]);
    assert.deepEqual([at("ws/extra").shipped, at("ws/extra").uniqueWip], [true, true]);
    assert.deepEqual([at("ws/local").shipped, at("ws/local").uniqueWip], [false, true]);
    assert.deepEqual([at("ws/untracked").shipped, at("ws/untracked").uniqueWip], [true, true], "an untracked file is not pushed code");
    assert.deepEqual([at("ws/detached").shipped, at("ws/detached").uniqueWip], [false, true], "a detached HEAD outside the default branch is not shipped");
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test("the root reserve: lowered to 2 percent under the target, with its rollback; closed on missing data", () => {
  const v = { id: "gad", host: "gad", mount: "/", sizeGiB: 913, freeGiB: 56 }, r = { mount: "/", device: "/dev/mapper/ubuntu--vg-ubuntu--lv", blocks: 243347456, reserved: 12167372, blockSize: 4096 };
  const d = decideReserve("gad", v, r);
  assert.deepEqual([d.action, d.fromPercent, d.toPercent, d.command, d.rollback], ["set-reserve", 5, 2, "tune2fs -m 2 /dev/mapper/ubuntu--vg-ubuntu--lv", "tune2fs -r 12167372 /dev/mapper/ubuntu--vg-ubuntu--lv"]);
  assert.ok(d.freesGiB > 27 && d.freesGiB < 28);
  assert.equal(decideReserve("gad", { ...v, freeGiB: 300 }, r).rule, "target-met");
  assert.equal(decideReserve("gad", { ...v, freeGiB: 150 }, r).action, "set-reserve", "150 GiB is under the 300 GiB ideal");
  assert.equal(decideReserve("gad", v, { ...r, reserved: r.blocks / 50 }).rule, "already-low");
  assert.equal(decideReserve("gad", v, undefined).rule, "missing-data");
  assert.equal(decideReserve("gad", v, { ...r, device: "/dev/x; rm -rf /" }).rule, "missing-data");
});

test("DiskImage: scratch and superseded images go when idle and unattached; signed, receipts, attached, recent and unknown stay", () => {
  const now = Date.parse("2026-12-16T12:00:00Z"), day = 86400, old = now / 1000 - 14 * day;
  const img = (path: string, o: Partial<{ mtime: number; siblings: string[] }> = {}) => ({ path, bytes: 100 * G, apparent: 128 * G, mtime: old, siblings: [], ...o });
  const d = (i: ReturnType<typeof img>, uses: string[] = [], all: ReturnType<typeof img>[] = [i]) => decideImage("gad", "gad:/mnt/x", i, now, uses, all.map((x) => ({ host: "gad", img: x })));
  assert.equal(d(img("/mnt/x/awai-build-headroom-128g.ext4")).rule, "scratch-idle");
  assert.equal(d(img("/mnt/x/awai-desktop-1796108160-upper-work-128g.ext4")).rule, "scratch-idle");
  assert.equal(d(img("/mnt/x/gaka-947-stage-80g.ext4")).rule, "scratch-idle");
  assert.equal(d(img("/mnt/x/awai-build-headroom-128g.ext4", { mtime: now / 1000 - 3 * day })).rule, "recent");
  assert.equal(d(img("/mnt/x/awai-build-headroom-128g.ext4"), ["/dev/nbd3 /mnt/x/awai-build-headroom-128g.ext4"].map((u) => u.split(" ")[1])).rule, "attached");
  assert.equal(d(img("/mnt/x/awai-desktop-target-files-76g.ext4.zst", { siblings: ["/mnt/x/awai-desktop-target-files-76g.ext4.zst.receipt"] })).rule, "signed-or-release");
  assert.equal(d(img("/mnt/x/awai-3600-user-26e6581e.ext4", { siblings: ["/mnt/x/awai-3600-user-26e6581e.ext4.sha256"] })).rule, "has-receipt");
  assert.equal(d(img("/mnt/x/awai-4240-aosp.ext4")).rule, "missing-data");
  assert.equal(d(img("/home/w/.agent-output/scratch-work.img")).rule, "protected");
  const a = img("/mnt/x/awai-evaluation-e0b6e768.ext4"), b = img("/home/gad/awai-evaluation-f00dbeef1.ext4", { mtime: old + day });
  assert.deepEqual([d(a, [], [a, b]).rule, d(b, [], [a, b]).rule], ["superseded", "missing-data"]);
  assert.equal(d({ ...img("/mnt/x/a-work.img"), mtime: 0 }).rule, "missing-data");
  assert.equal(lineage("/x/awai-evaluation-e0b6e768.ext4"), "awai-evaluation");
  const r1 = img("/w/run5.x/disk.raw"), r2 = img("/w/run6.y/disk.raw", { mtime: old + day });
  assert.equal(d(r1, [], [r1, r2]).rule, "protected");
  const v = img("/w/vm-chain.Ih/build-a.raw"); assert.equal(d(v).rule, "protected");
});

test("shipped = done: pushed or merged and clean goes by collect, work not on GitHub is shipped first, unknown stays", () => {
  const c = (o: Partial<Consumer>) => ({ host: "mac", volume: "mac", path: "/Users/a/github/wt/codex/t", kind: "worktree", basis: "", score: 0, ...base, bytes: G, ageHours: 100, ...o }) as Consumer;
  assert.deepEqual([decide(c({ shipped: true, uniqueWip: false, safe: true }), 10).action, decide(c({ shipped: true, uniqueWip: false, safe: true }), 10).rule], ["remove", "shipped"]);
  assert.deepEqual([decide(c({ shipped: false, uniqueWip: true, safe: false }), 10).action], ["ship"]);
  assert.deepEqual([decide(c({ shipped: null, uniqueWip: null, safe: false }), 10).rule], ["missing-data"]);
  assert.deepEqual([decide(c({ shipped: true, uniqueWip: true, safe: false }), 10).rule], ["unique-wip"]);
});

test("the image probe lists images of 1 GiB or more with their siblings", () => {
  const t = mkdtempSync(join(tmpdir(), "consumers-img-"));
  try {
    execFileSync("dd", ["if=/dev/zero", `of=${join(t, "a-work.img")}`, "bs=1048576", "count=1025"], { stdio: "ignore" });
    writeFileSync(join(t, "a-work.img.receipt"), "r"); writeFileSync(join(t, "small.img"), "x");
    const p = parseProbe("gad", execFileSync("sh", ["-s", "--", `i|${t}/*`], { input: PROBE_SCRIPT, encoding: "utf8" }));
    assert.deepEqual(p.images!.map((i) => [i.path.slice(t.length), i.siblings.map((x) => x.slice(t.length))]), [["/a-work.img", ["/a-work.img.receipt"]]]);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test("zones follow apex#458: kind first, then the folder layout; anything else is misplaced", () => {
  const z = (kind: any, path: string) => zoneOf({ kind, path });
  assert.deepEqual([z("worktree", "/Users/a/github/wt/codex/t"), z("worktree", "/Users/a/github/workspaces/claude/x"), z("branch", "/Users/a/github/network-awai/awai-os#branch:b"),
    z("evidence", "/x/.agent-output"), z("build", "/x/out"), z("vm", "/x/.lima"), z("session", "/x/.codex"), z("other", "/Users/a/stray")],
    ["task-worktree", "workspace", "canonical-checkout", "evidence", "build-output", "vm-build-image", "agent-state", "misplaced"]);
  assert.deepEqual(["remove", "ship", "keep"].map((a) => inventoryDecision(a as any)), ["release", "ship", "keep"]);
});

test("build output inside a task folder is found by its tool's marker, whatever its name, and judged by the same idle limits", () => {
  const t = mkdtempSync(join(tmpdir(), "builds-")), old = new Date(Date.now() - 20 * 86400e3);
  try {
    const mk = (d: string, f: string) => { mkdirSync(join(t, d), { recursive: true }); writeFileSync(join(t, d, f), "x"); };
    mk("task/out_vm/soong", "x"); mk("task/out_vm", ".module_paths"); mk("task/ct", ".rustc_info.json"); mk("task/sd/build-android", "CMakeCache.txt"); mk("task/app/node_modules", ".modules.yaml");
    mk("task/insrc", "CMakeCache.txt"); mk("task/insrc", "CMakeLists.txt"); mk("task/repo", ".rustc_info.json"); mkdirSync(join(t, "task/repo/.git")); mk("task/.agent-output/run", ".rustc_info.json"); mk("task/soongless", ".module_paths");
    const epoch = new Date("2020-01-01T00:00:00Z");
    const ageTree = (p: string) => {
      if (lstatSync(p).isDirectory()) for (const n of readdirSync(p)) ageTree(join(p, n));
      utimesSync(p, epoch, epoch);
    };
    ageTree(t);
    mk("task/ct", "fresh");
    const p = parseProbe("gad", execFileSync("sh", ["-s", "--", `b|${t}/*`], { input: PROBE_SCRIPT, encoding: "utf8" }));
    assert.deepEqual(p.builds!.map((b) => [b.path.slice(t.length), b.marker]).sort(), [["/task/app/node_modules", "node-modules"], ["/task/ct", "cargo"], ["/task/out_vm", "soong"], ["/task/sd/build-android", "cmake"]]);
    const age = (n: string) => (Date.now() / 1000 - p.builds!.find((b) => b.path.endsWith(n))!.mtime) / 3600;
    assert.ok(age("ct") < 1 && age("out_vm") > 1000, "the newest entry sets the age");
  } finally { rmSync(t, { recursive: true, force: true }); }
  const now = old.getTime() + 20 * 86400e3, sec = (h: number) => Math.round(now / 1000 - h * 3600), task = "/home/gad/github/workspaces/claude/done";
  const see = (cwds: string[], hours: number, extra: string[] = []) => consumersOf("gad", parseProbe("gad", ["#vol\t957000000\t37000000\t/", `${60 << 20}\t${sec(500)}\t${task}`, `#build\t${40 << 20}\t${sec(hours)}\tsoong\t${task}/out_vm`, ...extra, ...cwds.map((c) => `#cwd\t${c}`)].join("\n")), now);
  const out = (cs: Consumer[]) => cs.find((c) => c.path.endsWith("out_vm"))!;
  assert.deepEqual([decide(out(see([], 480)), 36).rule, decide(out(see([], 480)), 36).action], ["regenerable-high", "remove"]);
  assert.equal(decide(out(see([], 13 * 24)), 36).rule, "recent", "14 days for costly output, as before");
  assert.equal(decide(out(see([`${task}/kit`], 480)), 36).rule, "live", "a process anywhere in the task folder keeps it");
  assert.equal(see([], 480).find((c) => c.path === task)!.bytes, 20 * G, "the task folder counts without it");
  assert.equal(decide({ ...out(see([], 480)), marker: undefined }, 36).rule, "no-rule", "without a marker the name decides, as before");
  assert.equal(decide(consumersOf("gad", parseProbe("gad", `#vol\t957000000\t37000000\t/\n#build\t100\t${sec(480)}\tcargo\t/home/gad/models/x`), now)[0], 36).rule, "protected");
});

test("mergeSnapshots purges stale consumers when a refreshed volume becomes empty and preserves offline or other volumes", () => {
  const gadVol = { id: "gad", host: "gad", mount: "/", sizeGiB: 900, freeGiB: 60 };
  const btrfsVol = { id: "gad:/btrfs", host: "gad", mount: "/btrfs", sizeGiB: 100, freeGiB: 100 };
  const extVol = { id: "extreme", host: "mac", mount: "/Volumes/Extreme SSD", sizeGiB: 1900, freeGiB: 500 };
  const c = (host: string, volume: string, path: string, bytes: number) => ({ id: `${host}:${path}`, host, volume, path, kind: "build" as const, bytes, ageHours: 200, shipped: null, liveAgent: false, uniqueWip: null, regenerable: true, protectedBy: null, basis: "test", score: 50, safe: true });
  const prev: Snapshot = {
    at: "2027-01-01T00:00:00Z",
    hosts: [{ host: "gad", reachable: true }, { host: "extreme", reachable: true }],
    volumes: [gadVol, btrfsVol, extVol],
    consumers: [c("gad", "gad:/btrfs", "/btrfs/out_awai_vm", 105 * G), c("gad", "gad", "/tmp/old", 2 * G), c("mac", "extreme", "/Volumes/Extreme SSD/wt", 10 * G)],
  };
  const next: Snapshot = {
    at: "2027-01-01T01:00:00Z",
    hosts: [{ host: "gad", reachable: true }],
    volumes: [gadVol, btrfsVol],
    consumers: [c("gad", "gad", "/tmp/old", 2 * G)],
  };
  const { merged, diff: d } = mergeSnapshots(prev, next, [
    { id: "gad", host: "gad", probes: ["0|/tmp"] },
    { id: "extreme", host: "mac", probes: ["2|/Volumes/Extreme SSD"] },
  ], ["gad"]);
  assert.deepEqual(merged.consumers.map((x) => x.id), ["mac:/Volumes/Extreme SSD/wt", "gad:/tmp/old"]);
  assert.deepEqual(d.gone, [{ id: "gad:/btrfs/out_awai_vm", bytes: 105 * G }]);
  // If gad was unreachable on partial run, stale consumers stay preserved.
  const offline = mergeSnapshots(prev, { at: "2027-01-01T01:00:00Z", hosts: [{ host: "gad", reachable: false }], volumes: [], consumers: [] },
    [{ id: "gad", host: "gad", probes: ["0|/tmp"] }], ["gad"]);
  assert.equal(offline.merged.consumers.length, 3);
});

test("Rule 38 & AWAI-4545: EACCES subtrees become unreadable (never 0), tune2fs gated on euid=0, no raw find/du/grep, loop mount contents excluded, and hardlink exclusiveBytes split", () => {
  for (const s of [PROBE_SCRIPT, REMOVE_PY, GAD_DISK_SCRIPT]) {
    assert.doesNotMatch(s, /\b(?:du|find|e?grep|fgrep)\b/);
  }
  assert.match(PROBE_SCRIPT, /os\.geteuid\(\)\s*==\s*0/);
  for (const need of ["aw4600", "/work", "/workspaces", "awai-4966-*", "awai-gbl-source", "/root", "/var/tmp", "/swap*"]) {
    assert.ok(PROBES.gad.some((p) => p.includes(need)), `PROBES.gad missing ${need}`);
  }
  assert.ok(!PROBES.gad.some((p) => p.endsWith("/btrfs")), "PROBES.gad must not walk virtual btrfs mount");

  const t = mkdtempSync(join(tmpdir(), "probe-hl-unr-")), unr = join(t, "unreadable", "locked");
  try {
    mkdirSync(join(t, "dirA"), { recursive: true });
    mkdirSync(join(t, "dirB"), { recursive: true });
    mkdirSync(unr, { recursive: true });
    writeFileSync(join(t, "dirA", "solo"), Buffer.alloc(64 * 1024));
    writeFileSync(join(t, "dirA", "shared"), Buffer.alloc(64 * 1024));
    linkSync(join(t, "dirA", "shared"), join(t, "dirB", "shared"));
    writeFileSync(join(unr, "secret"), Buffer.alloc(8 * 1024));
    chmodSync(unr, 0o000);
    const out = execFileSync("sh", ["-s", "--", `0|${join(t, "dirA")}`, `0|${join(t, "unreadable")}`], { input: PROBE_SCRIPT, encoding: "utf8" });
    const parsed = parseProbe("gad", out);
    const cs = consumersOf("gad", parsed, Date.now());
    const dirA = cs.find((x) => x.path.endsWith("/dirA"))!, locked = cs.find((x) => x.path.endsWith("/unreadable"))!;
    assert.ok((dirA.exclusiveBytes ?? 0) >= 64 * 1024 && (dirA.sharedBytes ?? 0) >= 64 * 1024, JSON.stringify(dirA));
    assert.equal(locked.unreadable, true);
    assert.ok((locked.unreadableCount ?? 0) >= 1);
    assert.equal(locked.score, 0);
    assert.equal(locked.safe, false);
    assert.equal(decide(locked, 50).rule, "unreadable");
    assert.equal(decide(locked, 50).action, "keep");
    // Synthetic #loop line keeps backing file out of virtual btrfs recursion on /
    const loopProbe = parseProbe("gad", [
      "#vol\t957000000\t40000000\t/",
      "#loop\t47365885952\t/tmp/w/out.btrfs\t/tmp/w/btrfs",
      `${100 << 20}\t0\t/tmp/w/btrfs/out_awai_vm`,
      `${44 << 20}\t0\t/tmp/w`,
    ].join("\n"));
    const loopCs = consumersOf("gad", loopProbe, Date.now());
    assert.ok(!loopCs.some((x) => x.path.includes("/tmp/w/btrfs/")), JSON.stringify(loopCs));
  } finally {
    try { chmodSync(unr, 0o755); } catch {}
    rmSync(t, { recursive: true, force: true });
  }
});
