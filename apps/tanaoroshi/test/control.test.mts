import assert from "node:assert/strict";
import { test } from "node:test";
import * as control from "../src/control.js";
import { activityRows, classify, cpuPlan, evidenceOnly, postpone, removable, type Worktree } from "../supervisor/supervisor.mts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const disks = (mac: any, gad: any, before: any = null) => [{ id: "mac", freeGiB: mac, before }, { id: "gad", freeGiB: gad, before: null }];
test("the owner's worktree limits: 20 starts finishing first, over 30 stops new ones", () => {
  assert.deepEqual([19, 20, 30, 31, null].map(control.worktree_level), ["ok", "busy", "busy", "over", "unknown"]);
  const p = control.plan({ worktrees: 31, disks: disks(200, 200), queue: [] });
  assert.deepEqual([p.constraint, p.priorities[0], p.admit.newWorktree], ["worktrees", "worktree-finish", false]);
  assert.equal(control.plan({ worktrees: 30, disks: disks(200, 200), queue: [] }).admit.newWorktree, true);
});
test("free space: 50 or less cleans up, 30 or less comes before everything, and it does not flap", () => {
  assert.deepEqual([101, 100, 99, 51, 50, 31, 30, 0].map((f) => control.disk_level(f, null)), ["ok", "ok", "watch", "watch", "low", "low", "urgent", "urgent"]);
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
test("only a clean worktree whose head is merged may go", () => {
  assert.equal(can({ prs: [pr("MERGED")] }), true); assert.equal(can({ ancestor: true }), true);
  for (const o of [{ prs: [pr("MERGED", "other")] }, { prs: [pr("CLOSED")] }, { prs: [pr("MERGED"), pr("OPEN", "h2")] }, { prs: [pr("MERGED")], dirty: 1 }, { ancestor: true, dirty: null }, { prs: [pr("MERGED")], ignored: [".env"] },
    { ancestor: true, busy: true }, { ancestor: true, idleHours: 1 }, { ancestor: true, locked: true }, { ancestor: true, broken: true }, { ancestor: true, prs: null },
    { ancestor: true, repo: `${homedir()}/github/someone/else` }, { ancestor: true, path: "/Volumes/X/wt" }, { ancestor: true, path: `${homedir()}/orca/workspaces/a/b` }] as Partial<Worktree>[]) assert.equal(can(o), false, JSON.stringify(o));
  assert.equal(removable(classify(base({ ancestor: true }), [`${homedir()}/github/wt/a`])), false, "keep list");
});
test("evidence may move out; untracked source may not", () => {
  const e = (o: Partial<Worktree>, tracked = 0) => evidenceOnly(classify(base({ ancestor: true, dirty: 1, left: [".agent-output/x.json"], ...o }), []), tracked);
  assert.equal(e({}), true);
  for (const o of [{ left: ["src/new.ts"] }, { idleHours: 5 }, { busy: true }, { ancestor: false }] as Partial<Worktree>[]) assert.equal(e(o), false, JSON.stringify(o));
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
