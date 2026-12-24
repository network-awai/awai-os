import assert from "node:assert/strict";
import { test } from "node:test";
import * as control from "../src/control.js";
import { activityRows, classify, closedTerminal, cpuPlan, evidenceOnly, postpone, removable, REMOVE_CHECK, removeOutcome, type Worktree } from "../supervisor/supervisor.mts";
import { execFileSync, spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const disks = (mac: any, gad: any, before: any = null) => [{ id: "mac", freeGiB: mac, before }, { id: "gad", freeGiB: gad, before: null }];
test("the owner's worktree limits: 20 starts finishing first, over 30 stops new ones", () => {
  assert.deepEqual([19, 20, 30, 31, null].map(control.worktree_level), ["ok", "busy", "busy", "over", "unknown"]);
  const p = control.plan({ worktrees: 31, disks: disks(200, 200), queue: [] });
  assert.deepEqual([p.constraint, p.priorities[0], p.admit.newWorktree], ["worktrees", "worktree-finish", false]);
  assert.equal(control.plan({ worktrees: 30, disks: disks(200, 200), queue: [] }).admit.newWorktree, true);
});
test("free space: 300 GiB is the ideal, 50 or less cleans up, 30 or less comes before everything, and it does not flap", () => {
  assert.deepEqual([control.limits.freeGiB.ideal, control.limits.freeGiB.min], [300, 30]);
  assert.deepEqual([301, 300, 299, 100, 51, 50, 31, 30, 0].map((f) => control.disk_level(f, null)), ["ok", "ok", "watch", "watch", "watch", "low", "low", "urgent", "urgent"]);
  assert.equal(control.disk_level(54, "low"), "low"); assert.equal(control.disk_level(55, "low"), "watch");
  const p = control.plan({ worktrees: 148, disks: disks(60, 29), queue: [] });
  assert.deepEqual([p.constraint, p.priorities, p.admit.heavyBuild], ["gad", ["disk-cleanup-now", "worktree-finish", "normal"], false]);
  const low = control.plan({ worktrees: 148, disks: disks(45, 80), queue: [] });
  assert.deepEqual([low.constraint, low.priorities[0]], ["mac", "disk-cleanup"]);
});
test("a disk that cannot be read is unknown, never fine", () => {
  const p = control.plan({ worktrees: 3, disks: disks(200, null), queue: [] });
  assert.equal(p.constraint, "gad"); assert.equal(p.levels.disks[1].level, "unknown");
});
test("what is closest to done comes first", () => {
  const p = control.plan({ worktrees: 40, disks: disks(200, 200), queue: ["commit", "held", "merge", "remove", "push"].map((stage) => ({ path: stage, stage, idleHours: 9 })) });
  assert.deepEqual(p.queue.map((q: any) => q.stage), ["remove", "merge", "push", "commit"]); assert.equal(p.held, 1);
});

const base = (o: Partial<Worktree>): Worktree => ({ repo: `${homedir()}/github/network-awai/awai-os`, path: `${homedir()}/github/wt/a/b`, head: "h1", branch: "b", locked: false, broken: false, dirty: 0, left: [], ignored: [], ancestor: false, unpushed: 0, idleHours: 48, busy: false, prs: [], ...o });
const pr = (state: string, head = "h1", o = {}) => ({ number: 1, state, isDraft: false, headRefOid: head, mergeable: "MERGEABLE", ...o });
const can = (o: Partial<Worktree>) => removable(classify(base(o), []));
test("only a clean worktree whose head is merged may go, when its commits are not all on origin", () => {
  const can = (o: Partial<Worktree>) => removable(classify(base({ unpushed: 1, ...o }), []));
  assert.equal(can({ prs: [pr("MERGED")] }), true); assert.equal(can({ ancestor: true }), true);
  for (const o of [{ prs: [pr("MERGED", "other")] }, { prs: [pr("CLOSED")] }, { prs: [pr("MERGED"), pr("OPEN", "h2")] }, { prs: [pr("MERGED")], dirty: 1 }, { ancestor: true, dirty: null }, { prs: [pr("MERGED")], ignored: [".env"] },
    { ancestor: true, busy: true }, { ancestor: true, idleHours: 1 }, { ancestor: true, locked: true }, { ancestor: true, broken: true }, { ancestor: true, prs: null },
    { ancestor: true, repo: `${homedir()}/github/someone/else` }, { ancestor: true, path: `${homedir()}/orca/workspaces/a/b` }] as Partial<Worktree>[]) assert.equal(can(o), false, JSON.stringify(o));
  assert.equal(removable(classify(base({ ancestor: true }), [`${homedir()}/github/wt/a`])), false, "keep list");
});
test("external-disk worktrees (Decision #511 update): completed+pushed/merged may go; all safety holds stay", () => {
  const ext = (o: Partial<Worktree> = {}) => ({ path: "/Volumes/Extreme SSD/261201-development/worktrees/t", ...o });
  assert.equal(can(ext({ unpushed: 0 })), true, "pushed clean external worktree");
  assert.equal(can(ext({ unpushed: 1, ancestor: true })), true, "merged clean external worktree");
  assert.equal(classify(base(ext({ unpushed: 0 })), []).stage, "remove");
  for (const o of [
    ext({ dirty: 1 }), ext({ dirty: null }), ext({ unpushed: 1 }), ext({ unpushed: null }),
    ext({ ignored: ["out/x"] }), ext({ left: ["release.p12"] }), ext({ left: ["id_ed25519"] }),
    ext({ busy: true }), ext({ idleHours: 1 }), ext({ locked: true }), ext({ broken: true }),
    ext({ prs: null }), ext({ repo: `${homedir()}/github/someone/else` }),
    ext({ repo: `${homedir()}/github/kotoba-lang/hikari-baito-ludo` }),
  ] as Partial<Worktree>[]) assert.equal(can(o), false, JSON.stringify(o));
  assert.equal(removable(classify(base(ext({ ancestor: true })), ["/Volumes/Extreme SSD/261201-development/worktrees/t"])), false, "keep list");
  assert.equal(evidenceOnly(classify(base(ext({ ancestor: true, dirty: 1, left: [".agent-output/x.json"] })), []), 0), false, "incomplete external worktree stays held (no cross-volume moveEvidence)");
});
test("closed exact-head pushed prunes, dirty or unpushed closed does not", () => { assert.equal(can({ prs: [pr("CLOSED")] }), true); assert.equal(classify(base({ prs: [pr("CLOSED")] }), []).stage, "remove"); assert.equal(closedTerminal(base({ prs: [pr("CLOSED")] })), true); assert.equal(closedTerminal(base({ prs: [pr("CLOSED"), pr("OPEN", "h2")] })), false, "open PR blocks terminal"); assert.equal(closedTerminal(base({ prs: [pr("CLOSED", "other")] })), false, "exact head only"); for (const o of [{ prs: [pr("CLOSED")], dirty: 1 }, { prs: [pr("CLOSED")], unpushed: 1 }] as Partial<Worktree>[]) assert.equal(can(o), false, JSON.stringify(o)); });
test("pushed code is shipped: a clean worktree on a pushed branch may go before its PR merges (owner 2026-12-18)", () => {
  assert.equal(can({}), true, "pushed, no PR");
  assert.equal(can({ prs: [pr("OPEN")] }), true, "pushed, PR still open");
  assert.equal(classify(base({ prs: [pr("OPEN")] }), []).stage, "remove");
  for (const o of [{ unpushed: 1 }, { unpushed: null }, { dirty: 1 }, { dirty: null }, { branch: "" }, { branch: "", head: "detached" }, { ignored: ["build.log"] },
    { left: ["src/new.ts"], dirty: 1 }, { left: ["release.p12"], ignored: [], dirty: 0 }, { left: [".env.local"] }, { left: ["keys/id_ed25519"] }, { busy: true }, { prs: null }] as Partial<Worktree>[])
    assert.equal(can(o), false, JSON.stringify(o));
  assert.equal(classify(base({ left: ["release.p12"] }), []).hold, "鍵の素材が残っている");
  assert.equal(classify(base({ unpushed: 2 }), []).stage, "push");
  assert.equal(classify(base({ dirty: 3 }), []).stage, "commit");
});
test("releasing shipped work needs no second copy: no B2 call on the decision or removal path", () => {
  const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  for (const f of ["../supervisor/supervisor.mts", "../supervisor/consumers.mts"]) assert.doesNotMatch(src(f).replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, ""), /\bb2\b|backblaze|offload\.mts (upload|release)|\bupload\(/i, f);
  assert.match(src("../supervisor/supervisor.mts"), /^import \{ SECRET_NAME \} from "\.\/offload\.mts";$/m, "only the key-name rule comes from offload.mts");
  assert.doesNotMatch(src("../skills/disk-consumers/SKILL.md"), /offload\.mts (upload|release)/);
});
test("the removal check on the host: closed on hard links, mounts it cannot read and open files; reports what df saw freed", () => {
  const t = mkdtempSync(join(tmpdir(), "remove-check-")), old = new Date(Date.now() - 10 * 86400e3);
  const age = (p: string) => utimesSync(p, old, old);
  const check = (p: string, env: NodeJS.ProcessEnv = process.env) => spawnSync("/bin/sh", ["-c", REMOVE_CHECK(24), "sh", p], { encoding: "utf8", env });
  try {
    const plain = join(t, "out"); mkdirSync(plain); writeFileSync(join(plain, "a.o"), Buffer.alloc(4096)); age(join(plain, "a.o")); age(plain);
    const linked = join(t, "linked"); mkdirSync(linked); writeFileSync(join(t, "big"), Buffer.alloc(2 << 20)); linkSync(join(t, "big"), join(linked, "big")); age(join(linked, "big")); age(linked);
    const fresh = join(t, "fresh"); mkdirSync(fresh); writeFileSync(join(fresh, "x"), "x");
    assert.equal(removeOutcome(check(join(t, "none")).stdout).check, "gone");
    assert.equal(removeOutcome(check(fresh).stdout).check, "recent");
    assert.equal(removeOutcome(check(linked).stdout).check, "shared", "a hard-linked file frees nothing while its other name stays");
    assert.equal(removeOutcome(check(plain, { ...process.env, PATH: "/nonexistent" }).stdout).removed, false, "no mount table or lsof: nothing is called unused");
    const units = join(t, "units"); mkdirSync(units);
    const named = (text: string) => { writeFileSync(join(units, "a.service"), text); return removeOutcome(spawnSync("/bin/sh", ["-c", REMOVE_CHECK(24, `'${units}'`), "sh", kept], { encoding: "utf8" }).stdout); };
    const app = join(t, "app"), kept = join(app, "node_modules"); mkdirSync(kept, { recursive: true }); age(kept);
    assert.equal(named(`ExecStart=/usr/bin/nbb --classpath /srv/x:${app}/src main.cljs\n`).check, "a service names its folder", "a stopped service still needs what it loads");
    assert.equal(named(`WorkingDirectory=${app}\n`).removed, false);
    assert.equal(named(`WorkingDirectory=${app}-2\nExecStart=${app}.old/run\n`).removed, true, "another folder with the same beginning");
    const r = removeOutcome(check(plain).stdout);
    assert.equal(r.removed, true, JSON.stringify(r)); assert.equal(typeof r.freedBytes, "number"); assert.equal(r.linkedBytes, 0);
    assert.deepEqual(removeOutcome("removed 100 300 4"), { removed: true, check: "removed", freedBytes: 200 * 1024, linkedBytes: 4096 });
    assert.deepEqual(removeOutcome("open"), { removed: false, check: "open", freedBytes: null, linkedBytes: null });
  } finally { rmSync(t, { recursive: true, force: true }); }
});
test("evidence may move out; untracked source may not", () => {
  const e = (o: Partial<Worktree>, tracked = 0) => evidenceOnly(classify(base({ ancestor: true, dirty: 1, left: [".agent-output/x.json"], ...o }), []), tracked);
  assert.equal(e({}), true);
  for (const o of [{ left: ["src/new.ts"] }, { idleHours: 5 }, { busy: true }, { ancestor: false, unpushed: 1 }, { ancestor: false, branch: "" }, { left: [".agent-output/signing.key"] }] as Partial<Worktree>[]) assert.equal(e(o), false, JSON.stringify(o));
  assert.equal(e({ ancestor: false }), true, "a pushed branch's evidence moves out too, checksummed, on this host");
  assert.equal(e({}, 1), false, "a changed tracked file");
});
test("a busy Mac puts the round off, but not when a disk is almost full", () => {
  assert.deepEqual([postpone(0.16, false), postpone(0.6, false), postpone(0.16, true)], [true, false, false]);
});
test("only a headless Chrome that draws on the CPU goes to the low-power cores", () => {
  const gpu = "/Applications/Google Chrome.app/Helper --type=gpu-process --headless --use-angle=swiftshader", at = (pid: number, pri: number, cpu: number, command: string) => ({ pid, pri, cpu, command });
  const rows = [at(1, 47, 460, gpu), at(2, 4, 95, gpu), at(3, 47, 10, gpu), at(4, 47, 460, "/Applications/Google Chrome.app/Helper --type=gpu-process"), at(5, 31, 120, "node bench.cljs")];
  assert.deepEqual(cpuPlan(rows), [1]);
  assert.deepEqual(cpuPlan(rows, true), [2]);
});
const reading = (o: any = {}) => ({ at: "2026-12-10T14:00:00Z", cores: 10, processes: 3, readable: 2, cpu: { free: 0.6, load: 99 }, memory: { pressure: 1, swapUsedBytes: 0, swapInBytesPerSec: 0 }, disk: { readBytesPerSec: 1, writeBytesPerSec: 1, msPerOperation: 0.4 }, network: { bytesPerSec: 9 }, energy: { onBattery: false, batteryPercent: 80, hot: false },
  groups: [{ kind: "task", name: "wt/a/b", processes: 2, cores: 5, memoryBytes: 1, diskBytesPerSec: 0, networkBytesPerSec: 0, energy: 50, diskUnknown: 0 }, { kind: "app", name: "Claude", processes: 9, cores: 0.1, memoryBytes: 9, diskBytesPerSec: 3, networkBytesPerSec: 0, energy: 1, diskUnknown: 1 }], ...o });
test("a high load average with a free CPU is no constraint", () => {
  assert.equal(control.host_plan(reading(), null).constraint, null);
});
test("the resource nearest its end is the constraint, and its largest user comes first", () => {
  const p = control.host_plan(reading({ cpu: { free: 0.16, load: 1 } }), "cpu");
  assert.deepEqual([p.constraint, p.sustained, p.users.cpu[0].name, p.users.memory[0].name], ["cpu", true, "wt/a/b", "Claude"]);
  assert.equal(control.host_plan(reading({ cpu: { free: 0.16, load: 1 } }), null).sustained, false);
  assert.equal(control.host_plan(reading({ cpu: { free: 0.16, load: 1 }, memory: { pressure: 4 } }), null).constraint, "memory");
  assert.equal(control.host_plan(reading({ disk: { msPerOperation: 25 } }), null).constraint, "disk");
  assert.equal(control.host_plan(reading({ energy: { onBattery: true, batteryPercent: 15 } }), null).constraint, "energy");
  assert.equal(control.host_plan(reading({ energy: { onBattery: false, batteryMilliamps: -141, batteryPercent: 9 } }), null).constraint, "energy", "a charger too weak for the load");
  assert.equal(control.host_plan(reading({ energy: { onBattery: false, batteryMilliamps: 900, batteryPercent: 9 } }), null).constraint, null);
});
test("a reading macOS refused is unknown, and a busy network is not called a constraint", () => {
  const p = control.host_plan(reading({ cpu: { free: null }, memory: { pressure: 0 }, disk: null, network: { bytesPerSec: 1e12 } }), null);
  assert.deepEqual([p.levels.cpu, p.levels.memory, p.levels.disk, p.levels.network, p.constraint], ["unknown", "unknown", "unknown", "unjudged", null]);
});
test("what goes to OSDK is the host and its largest users, each once, with declared properties only", () => {
  const r: any = reading(); r.plan = control.host_plan(r, null);
  const rows = activityRows(r), ids = rows.slice(1).map((x) => x.params.useId);
  assert.equal(rows.length, 3); assert.equal(new Set(ids).size, 2);
  const types = JSON.parse(readFileSync(new URL("../supervisor/ontology.json", import.meta.url), "utf8")).ontology.objectTypes;
  const declared = (t: string) => { const s = JSON.stringify(types[t]); return (k: string) => s.includes(`"${k}"`); };
  for (const k of Object.keys(rows[0].params)) assert.ok(declared("ActivityReading")(k), k);
  for (const k of Object.keys(rows[1].params)) assert.ok(declared("ActivityUse")(k), k);
});
