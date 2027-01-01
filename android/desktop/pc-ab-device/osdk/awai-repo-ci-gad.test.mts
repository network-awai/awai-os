import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { BLOCKED_MS, cleanRun, containerOfRun, deadTicket, expectedMsOf, flockOn, hold, JOB_FOLDER_MIB, JOB_MEMORY_MIB, LATE_MS, MAX_CONTAINER_MS, MAX_SLOTS, nameLargest, newerRequest, OLD_CLIENT_MAX, parseRequest, perProcess, PLACE_KEPT_MS, queueGates, queueView, QUIET_MS, readMax, readTickets, remembered, RESERVE, RUN_LEDGER, runOf, SILENT_MS, sweep, takeTicket, topOf, tryTakeSlot, UNKNOWN_JOB_MS, waitingInOrder, isApkJob, MAX_APK_JOBS, PASS_MS, MIN_RESERVE_MIB, reserveOf, writeTicket, type QueueDeps, type QueueView, type SweepDeps, type Ticket } from "./awai-repo-ci-gad.mts";
import { SANDBOX_LIMITS } from "./awai-pr-ci.mts";
import { buildRepoCiDockerArgs, REPO_CI_LEDGER } from "./awai-repo-ci.mts";

const RUN = "rci-0123456789ab-web-my1sexx4";
const LATER = Date.now() + QUIET_MS + 60_000;

function setup(t: TestContext, patch: Partial<SweepDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), "rci-sweep-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const add = (name: string) => {
    mkdirSync(join(root, name, "sub"), { recursive: true });
    writeFileSync(join(root, name, "sub", "file"), "x".repeat(5000));
  };
  const receipts: Array<Record<string, unknown>> = [], stopped: string[] = [];
  const deps: SweepDeps = { root, nowMs: LATER, containers: () => [], processPaths: () => ["/", "/home/gad"], removeContainer: (n) => void stopped.push(n), receipt: (r) => void receipts.push(r), ...patch };
  return { root, add, deps, receipts, stopped, has: (n: string) => existsSync(join(root, n)) };
}

test("a dead run's folder and store are removed, with one receipt line each", (t) => {
  const s = setup(t);
  s.add(RUN);
  s.add(`${RUN}.store`);
  sweep(s.deps);
  assert.equal(s.has(RUN) || s.has(`${RUN}.store`), false);
  assert.deepEqual(s.receipts.map((r) => [r.removed, r.name, r.run]), [["folder", RUN, RUN], ["folder", `${RUN}.store`, RUN]]);
  assert.ok(s.receipts.every((r) => (r.bytes as number) >= 4096));
  assert.deepEqual(sweep(s.deps), []);
});

test("a running job stays: its container exists", (t) => {
  const s = setup(t, { containers: () => [{ name: `${RUN}-test`, createdAtMs: LATER - 30 * 60_000 }] });
  s.add(RUN);
  s.add(`${RUN}.store`);
  assert.deepEqual(sweep(s.deps), []);
  assert.ok(s.has(RUN) && s.has(`${RUN}.store`));
  assert.deepEqual(s.stopped, []);
});

test("a job between two phases stays: no container, but one of its folders was written a moment ago", (t) => {
  const s = setup(t, { nowMs: Date.now() + QUIET_MS - 60_000 });
  s.add(RUN);
  s.add(`${RUN}.store`);
  assert.deepEqual(sweep(s.deps), []);
  assert.ok(s.has(RUN) && s.has(`${RUN}.store`));
});

test("a folder that a process uses stays, and so does its store", (t) => {
  const s = setup(t);
  s.add(RUN);
  s.add(`${RUN}.store`);
  assert.deepEqual(sweep({ ...s.deps, processPaths: () => [join(s.root, RUN, "sub")] }), []);
  assert.ok(s.has(RUN) && s.has(`${RUN}.store`));
  // a neighbour whose name only starts the same is not a use
  assert.equal(sweep({ ...s.deps, processPaths: () => [join(s.root, `${RUN}0`)] }).length, 2);
});

test("names that are not runs of this CI stay", (t) => {
  const s = setup(t);
  const others = ["prci-0123456789ab-my1sexx4", "rci-xyz-web", "rci-0123456789ab", "awai-qa-explore1", ".pnpm-store", `x${RUN}`];
  others.forEach(s.add);
  assert.deepEqual(sweep(s.deps), []);
  assert.ok(others.every(s.has));
  assert.equal(runOf(`${RUN}.store`), RUN);
  assert.equal(runOf("../etc"), null);
});

test("nothing is removed when Docker or the processes cannot be read", (t) => {
  const fail = () => { throw new Error("no answer"); };
  const s = setup(t);
  s.add(RUN);
  assert.deepEqual(sweep({ ...s.deps, containers: fail }), []);
  assert.deepEqual(sweep({ ...s.deps, processPaths: fail }), []);
  assert.ok(s.has(RUN));
});

test("a container older than any step may run is removed; a younger one and a foreign one stay", (t) => {
  const s = setup(t, {
    containers: () => [
      { name: `${RUN}-test`, createdAtMs: LATER - MAX_CONTAINER_MS - 1 },
      { name: "rci-ba9876543210-web-my1seqh7-test", createdAtMs: LATER - MAX_CONTAINER_MS + 60_000 },
      { name: "awai-supply-a", createdAtMs: 0 },
    ],
  });
  assert.deepEqual(sweep(s.deps).map((r) => [r.removed, r.name]), [["container", `${RUN}-test`]]);
  assert.deepEqual(s.stopped, [`${RUN}-test`]);
});

test("a container name that Docker's limit cut still belongs to its run", () => {
  const long = `rci-0123456789ab-${"j".repeat(37)}-my1sexx4`;
  assert.ok(containerOfRun(`${long}-install-1`.slice(0, 63), long));
  assert.ok(containerOfRun(`${RUN}-install-1`, RUN));
  assert.equal(containerOfRun(`${RUN}0-test`, RUN), false);
});

// ---------------------------------------------------------------------------
// Tickets and slots
// ---------------------------------------------------------------------------

const SHA = "0123456789abcdef0123456789abcdef01234567";
const runId = (n: number) => `rci-0123456789ab-job${n}-my1sexx${n}`;
const request = (n: number) => ({ runId: runId(n), repo: "network-awai/awai-os", sha: SHA, job: `job${n}`, memoryMiB: JOB_MEMORY_MIB });
const roomy = { memAvailableMiB: 80 * 1024, shmFreeMiB: 40 * 1024, rootFreeMiB: 45 * 1024 };

function queue(t: TestContext, patch: Partial<QueueDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "rci-queue-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "root");
  mkdirSync(root);
  const dead = new Set<string>(), receipts: Array<Record<string, unknown>> = [];
  let clock = 1_000_000, chain: Promise<unknown> = Promise.resolve();
  const deps: QueueDeps = {
    dir, root, now: () => clock, self: "boot 1 1", alive: (h) => !dead.has(h), containers: () => [], host: () => roomy,
    removeContainer: () => {}, receipt: (r) => void receipts.push(r), largest: () => "", expectedMs: () => 60_000, reserve: (r) => ({ memoryMiB: r.memoryMiB, folderMiB: JOB_FOLDER_MIB }),
    locked: (f) => {
      const r = chain.then(f);
      chain = r.catch(() => {});
      return r;
    },
    ...patch,
  };
  /** Takes a ticket as process `n`, at a later moment than the one before. */
  const ask = (n: number) => (clock++, takeTicket({ ...deps, self: `boot ${n} ${n}` }, request(n)));
  return { deps, dead, receipts, ask, root, tick: (ms: number) => void (clock += ms), try: (n: number) => tryTakeSlot(deps, readTickets(deps).find((x) => x.runId === runId(n))!) };
}

const failed = (r: { gates: Array<{ id: string; passed: boolean }> }) => r.gates.filter((g) => !g.passed).map((g) => g.id);

test("a run whose commit took long to arrive keeps the place of the time it was asked for (AWAI-5172)", (t) => {
  const q = queue(t);
  q.tick(3_600_000);
  q.ask(1), q.ask(2);
  const late = takeTicket({ ...q.deps, self: "boot 3 3" }, parseRequest(JSON.stringify({ ...request(3), waitedMs: 600_000 })));
  assert.deepEqual([late.requestedAtMs, "waitedMs" in late], [q.deps.now() - 600_000, false]);
  assert.equal(q.try(3).ticket.slot, 1);
  assert.throws(() => parseRequest(JSON.stringify({ ...request(3), waitedMs: -1 })), /waitedMs/);
});

test("of jobs with the same length the oldest request goes first, whoever asks", (t) => {
  const q = queue(t);
  q.ask(1), q.ask(2), q.ask(3);
  assert.deepEqual(failed(q.try(3)), ["g0-first-come"]);
  assert.deepEqual(failed(q.try(2)), ["g0-first-come"]);
  assert.equal(q.try(1).ticket.slot, 1);
  assert.equal(q.try(3).ticket.slot, null);
  assert.equal(q.try(2).ticket.slot, 2);
  assert.equal(q.try(3).ticket.slot, 3);
});

const waiting = (n: number, requestedAtMs: number, expectedMs?: number, more: Partial<Ticket> = {}): Ticket =>
  ({ schema: "awai-repo-ci-ticket.v1", ...request(n), requestedAtMs, state: "waiting", holder: "", beatAtMs: 0, slot: null, startedAtMs: null, folderMiB: 0, ...(expectedMs === undefined ? {} : { expectedMs }), ...more });
const orderOf = (nowMs: number, tickets: Ticket[]) => waitingInOrder({ tickets, alive: () => true, nowMs }).map((x) => Number(/job(\d+)/.exec(x.job)![1]));

test("the shortest job goes first; one that waited LATE_MS goes before all, the oldest first", () => {
  const long = waiting(1, 0, 900_000), short = waiting(2, 60_000, 5_000), middle = waiting(3, 30_000, 60_000), same = waiting(4, 20_000, 60_000);
  assert.deepEqual(orderOf(100_000, [long, short, middle, same]), [2, 4, 3, 1]);
  assert.deepEqual(orderOf(LATE_MS, [long, short, middle, same]), [2, 4, 3, 1]);
  assert.deepEqual(orderOf(LATE_MS + 1, [long, short, middle, same]), [1, 2, 4, 3]);
  assert.deepEqual(orderOf(LATE_MS + 60_001, [long, short, middle, same]), [1, 4, 3, 2]);
});

test("old clients, who know only the oldest first, and new ones never wait for each other", () => {
  // An old client goes when it is the oldest of all waiting tickets, a new one when it is first in the new order.
  let checked = 0;
  for (let mask = 0; mask < 3 ** 5; mask++) {
    const kinds = Array.from({ length: 5 }, (_, i) => Math.floor(mask / 3 ** i) % 3); // 0 old, 1 new and long, 2 new and short
    const tickets = kinds.map((k, i) => waiting(i, i * 400_000, k === 0 ? undefined : k === 1 ? 900_000 : 1_000));
    for (let nowMs = 0; nowMs <= LATE_MS + 5 * 400_000; nowMs += 100_000) {
      const oldGoes = tickets[0]!.expectedMs === undefined, first = waitingInOrder({ tickets, alive: () => true, nowMs })[0]!;
      assert.ok(oldGoes || first.expectedMs !== undefined, `${kinds} at ${nowMs}`);
      checked++;
    }
  }
  assert.ok(checked > 5000);
  // an old client that is late is not passed by any more
  assert.deepEqual(orderOf(LATE_MS + 1, [waiting(1, 0), waiting(2, 10, 1_000)]), [1, 2]);
  assert.deepEqual(orderOf(LATE_MS - 1, [waiting(1, 0), waiting(2, 10, 1_000)]), [2, 1]);
});

test("the expected length is the median of the last nine successful runs of this job in this repository", () => {
  const line = (durationMs: number, more = {}) => JSON.stringify({ repo: "o/r", context: "awai-vm/web", state: "success", durationMs, ...more });
  const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => line(n * 1000));
  assert.equal(expectedMsOf([line(999_000), ...nine, ""].join("\n"), "o/r", "web"), 5000);
  assert.equal(expectedMsOf(['cut"awai-vm/web" "o/r"', line(7000), line(1, { state: "failure" }), line(2, { repo: "o/r2" }), line(3, { context: "awai-vm/web-tests" })].join("\n"), "o/r", "web"), 7000);
  assert.equal(expectedMsOf("", "o/r", "web"), UNKNOWN_JOB_MS);
  assert.equal(RUN_LEDGER, REPO_CI_LEDGER);
});

test("a later request for another commit of the same pull request is named, nothing else", () => {
  const other = "f".repeat(40), mine = waiting(1, 100, 1, { pr: 7 });
  assert.equal(newerRequest([mine, waiting(2, 200, 1, { pr: 7, sha: other })], mine), other);
  for (const t of [waiting(2, 200, 1, { pr: 7 }), waiting(2, 50, 1, { pr: 7, sha: other }), waiting(2, 200, 1, { pr: 8, sha: other }), waiting(2, 200, 1, { sha: other }), waiting(2, 200, 1, { pr: 7, sha: other, repo: "o/r" })]) assert.equal(newerRequest([mine, t], mine), null);
  assert.equal(newerRequest([waiting(2, 200, 1, { sha: other })], waiting(1, 100, 1)), null);
});

test("hold tells its client once that a newer commit asked", async (t) => {
  const q = queue(t);
  writeFileSync(join(q.deps.dir, "max"), "0");
  const lines: Array<Record<string, unknown>> = [];
  const done = hold(q.deps, { ...request(1), pr: 7 }, new Promise((ok) => setTimeout(ok, 80)), (l) => void lines.push(l), () => {}, 5);
  await new Promise((ok) => setTimeout(ok, 20));
  q.tick(1);
  takeTicket({ ...q.deps, self: "boot 2 2" }, { ...request(2), pr: 7, sha: "f".repeat(40) });
  await done;
  assert.deepEqual(lines.filter((l) => l.newer), [{ newer: "f".repeat(40) }]);
});

test("a dead ticket blocks nobody; its place is kept ten minutes for the same job", (t) => {
  const q = queue(t);
  q.ask(1), q.ask(2);
  q.dead.add("boot 1 1");
  assert.equal(q.try(2).ticket.slot, 1);
  q.ask(3);
  const again = takeTicket({ ...q.deps, self: "boot 9 9" }, { ...request(1), runId: runId(9) });
  assert.deepEqual([again.requestedAtMs, q.try(9).ticket.slot], [1_000_001, 2]);
  assert.equal(readTickets(q.deps).some((x) => x.runId === runId(1)), false);

  q.dead.add("boot 3 3");
  q.tick(PLACE_KEPT_MS + 1);
  assert.equal(takeTicket({ ...q.deps, self: "boot 8 8" }, { ...request(3), runId: runId(8) }).requestedAtMs, q.deps.now());
});

test("never more than MAX_SLOTS, and `max` on gad can lower it at once but not raise it", (t) => {
  const q = queue(t, { host: () => ({ ...roomy, memAvailableMiB: 1e6, shmFreeMiB: 1e6 }) });
  for (let n = 1; n <= MAX_SLOTS + 1; n++) q.ask(n);
  for (let n = 1; n <= MAX_SLOTS; n++) assert.equal(q.try(n).ticket.slot, n);
  assert.deepEqual(failed(q.try(MAX_SLOTS + 1)), ["g5-concurrency"]);
  const set = (v: string) => (writeFileSync(join(q.deps.dir, "max"), v), readMax(q.deps));
  assert.deepEqual(["2\n", "0", "99", "", "x", "-1"].map(set), [2, 0, MAX_SLOTS, MAX_SLOTS, MAX_SLOTS, MAX_SLOTS]);
});

function view(running: number, patch: Partial<QueueView> = {}): QueueView {
  const tickets = Array.from({ length: running }, (_, i) => ({ ...request(i + 1), schema: "awai-repo-ci-ticket.v1", state: "running", slot: i + 1, requestedAtMs: 0, holder: "", beatAtMs: 0, startedAtMs: 0, folderMiB: 0 }) as Ticket);
  return { tickets, alive: () => true, usedMiB: new Map(), foreign: [], host: roomy, max: MAX_SLOTS, nowMs: 0, ...patch };
}

test("the memory gate counts what the admitted jobs may still take", () => {
  const job = JOB_MEMORY_MIB + JOB_FOLDER_MIB, need = job + RESERVE.floorMiB + RESERVE.murakumoMiB;
  const at = (memAvailableMiB: number, v: QueueView) => failed(queueGates({ ...v, host: { ...roomy, memAvailableMiB } }, null));
  assert.deepEqual(at(need, view(0)), []);
  assert.deepEqual(at(need - 1, view(0)), ["g3-memory-murakumo-headroom"]);
  assert.deepEqual(at(need + 2 * job - 1, view(2)), ["g3-memory-murakumo-headroom"]);
  assert.deepEqual(at(need + 2 * job, view(2)), []);
  // what a job already uses is gone from `available`, so it is not counted twice
  const half = view(1, { usedMiB: new Map([[runId(1), 4096]]) });
  half.tickets[0]!.folderMiB = 2048;
  assert.deepEqual(at(need + job - 6144, half), []);
  assert.deepEqual(at(need + job - 6145, half), ["g3-memory-murakumo-headroom"]);
  // a job that declares less memory is kept less
  const small = view(1);
  small.tickets[0]!.memoryMiB = 2048;
  assert.deepEqual(at(need + 2048 + JOB_FOLDER_MIB, small), []);
  // a run without a ticket counts too
  assert.deepEqual(at(need + job - 1, view(0, { foreign: [{ name: "rci-x", memoryMiB: 0 }] })), ["g3-memory-murakumo-headroom"]);
});

test("a job is kept the most its last runs took and a quarter more", () => {
  const run = (memoryMiB: number, folderMiB: number, more = {}) => JSON.stringify({ repo: "o/r", context: "awai-vm/web", state: "success", peak: { memoryMiB, folderMiB }, ...more });
  const old = (...mib: number[]) => JSON.stringify({ repo: "o/r", context: "awai-vm/web", state: "success", steps: mib.map((memoryPeakMiB) => ({ use: { memoryPeakMiB } })) });
  const of = (lines: string[], limit = 6144) => reserveOf(lines.join("\n"), "o/r", "web", limit);
  const all = { memoryMiB: 6144, folderMiB: JOB_FOLDER_MIB };
  assert.deepEqual(of([run(1000, 400), run(2000, 800), run(1600, 100)]), { memoryMiB: 2500, folderMiB: 1000 });
  assert.deepEqual(of([run(100, 40), run(100, 40), run(100, 40)]), { memoryMiB: MIN_RESERVE_MIB, folderMiB: 50 });
  assert.deepEqual(of([run(6000, 8000), run(1, 1), run(1, 1)]), { memoryMiB: 6144, folderMiB: 10_000 });
  assert.equal(of([run(2000, 1), run(1, 1), run(1, 1)], 1024).memoryMiB, 1024);
  // no record, or none that succeeded
  assert.deepEqual([of([]), of([run(10, 10, { state: "failure" })]), of([run(10, 10, { repo: "o/r2" }), run(10, 10, { context: "awai-vm/web-tests" }), "cut"])], [all, all, all]);
  // a failed run may have taken the most
  assert.equal(of([run(1000, 1), run(1000, 1), run(4000, 1, { state: "failure" })]).memoryMiB, 5000);
  // before `peak`: the three largest steps together, until three runs have it
  assert.deepEqual(of([old(100, 1000, 900, 800)]), { memoryMiB: 3375, folderMiB: JOB_FOLDER_MIB });
  assert.deepEqual(of([old(3000), run(1000, 400), run(1000, 1)]), { memoryMiB: 3750, folderMiB: 500 });
  assert.equal(of([old(3000), run(1000, 1), run(1000, 1), run(1000, 1)]).memoryMiB, MIN_RESERVE_MIB);
  // only the last nine successes count
  assert.equal(of([run(4000, 1), ...Array.from({ length: 9 }, () => run(2000, 1))]).memoryMiB, 2500);
});

test("with the folder counted once a job is kept less, and never more than before", () => {
  const run = (memoryMiB: number, folderMiB: number, togetherMiB?: number, more = {}) => JSON.stringify({ repo: "o/r", context: "awai-vm/web", state: "success", peak: { memoryMiB, folderMiB, ...(togetherMiB ? { togetherMiB } : {}) }, ...more });
  const of = (lines: string[], limit = 6144) => reserveOf(lines.join("\n"), "o/r", "web", limit);
  // web-tests of itonami on 2026-12-31: install 4815 with 310 before it, the largest tests 3869 with 2664 before them
  const real = run(4815, 2664, 2664 + 3869);
  assert.deepEqual(of([real, real, real]), { memoryMiB: 6019, folderMiB: 3330, togetherMiB: 8167 });
  // two runs with the number, or none: as before
  assert.deepEqual([of([real, real, run(4815, 2664)]), of([run(4815, 2664)])], [{ memoryMiB: 6019, folderMiB: 3330 }, { memoryMiB: 6019, folderMiB: 3330 }]);
  // the largest counts, also of a run that failed
  assert.equal(of([real, real, real, run(4815, 2664, 7000, { state: "failure" })]).togetherMiB, 8750);
  // a folder larger than the peak; and never less than the folder alone, never more than both alone
  assert.deepEqual(of([1, 2, 3].map(() => run(1000, 8000, 8900))), { memoryMiB: 1536, folderMiB: 10_000, togetherMiB: 11_125 });
  assert.equal(of([1, 2, 3].map(() => run(1000, 8000, 1100))).togetherMiB, 10_000);
  assert.equal(of([1, 2, 3].map(() => run(4000, 100, 4050)), 2048).togetherMiB, 2048 + 125);
  // runs that failed after or in the install know only that step: three of them change nothing, also not beside two good ones
  const before = Array.from({ length: 9 }, () => run(4767, 2697)), today = { memoryMiB: 5959, folderMiB: 3372 }, red = { state: "failure" };
  for (const early of [run(4735, 2622, 5045, red), run(300, 320, 620, red)]) {
    assert.deepEqual(of([...before, early, early, early]), today);
    assert.deepEqual(of([...before, early, run(4767, 2697, 7153), early, run(4767, 2697, 7153), early]), today);
    assert.equal(of([...before, early, early, early, ...[1, 2, 3].map(() => run(4767, 2697, 7153))]).togetherMiB, 8942);
  }
  // never less than the memory alone: an older run took more than the three with the number
  assert.equal(of([run(4800, 100), ...[1, 2, 3].map(() => run(1000, 100, 1050))]).togetherMiB, 6000);
  // a number that cannot be right does not count
  assert.equal(of([1, 2, 3].map(() => run(4000, 100, 3999))).togetherMiB, undefined);
});

test("the memory gate counts the folder once for a job that has the number", () => {
  const k = { memoryMiB: 6019, folderMiB: 3330, togetherMiB: 8167 }, base = RESERVE.floorMiB + RESERVE.murakumoMiB;
  const at = (memAvailableMiB: number, v: QueueView) => failed(queueGates({ ...v, tickets: [...v.tickets, { ...view(1).tickets[0]!, ...request(9), state: "waiting", slot: null }], reserve: () => k, host: { ...roomy, memAvailableMiB } }, runId(9)));
  assert.deepEqual([at(base + 8167, view(0)), at(base + 8166, view(0))], [[], ["g3-memory-murakumo-headroom"]]);
  // it runs, its folder has 2664 and its own memory 3000: 2503 may still come. Files of the folder in its container are not taken off twice.
  const one = view(1, { usedMiB: new Map([[runId(1), 5300]]), ownMiB: new Map([[runId(1), 3000]]) });
  one.tickets[0]!.folderMiB = 2664;
  assert.deepEqual([at(base + 8167 + 2503, one), at(base + 8167 + 2502, one)], [[], ["g3-memory-murakumo-headroom"]]);
  // its own memory is not known: everything but the folder may still come
  assert.deepEqual([at(base + 8167 + 5503, { ...one, ownMiB: undefined }), at(base + 8167 + 5502, { ...one, ownMiB: undefined })], [[], ["g3-memory-murakumo-headroom"]]);
});

test("the gates keep what a job is expected to take, and the reserves stay whole", () => {
  const v = view(2, { reserve: () => ({ memoryMiB: 2000, folderMiB: 500 }) });
  v.tickets.push(waiting(9, 0, 1));
  const need = 3 * 2500 + RESERVE.floorMiB + RESERVE.murakumoMiB, shm = 3 * 500 + RESERVE.shmFreeMiB;
  const at = (memAvailableMiB: number, shmFreeMiB: number) => failed(queueGates({ ...v, host: { ...roomy, memAvailableMiB, shmFreeMiB } }, runId(9)));
  assert.deepEqual([at(need, shm), at(need - 1, shm), at(need, shm - 1)], [[], ["g3-memory-murakumo-headroom"], ["g4-storage"]]);
});

test("two Android builds run at most, and those that wait hold up nobody", () => {
  assert.deepEqual(["apk", "apk-debug", "home-apk", "apks", "webapk", "osdk"].map(isApkJob), [true, true, true, false, false, false]);
  const apk = (n: number, at: number, more: Partial<Ticket> = {}) => ({ ...waiting(n, at, 900_000, { apkLimit: true, ...more }), job: `job${n}-apk` });
  const run = (n: number) => apk(n, 0, { state: "running", slot: n });
  const short = waiting(5, LATE_MS, 1000, { apkLimit: true }), oldShort = waiting(6, 0, 1000), late = apk(3, 0), later = apk(4, 1);
  const now = LATE_MS + 2;
  assert.deepEqual(orderOf(now, [run(1), late, later, short]), [3, 4, 5]);
  // a client that does not know the limit waits for the late build, so nobody waits for that client
  assert.deepEqual(orderOf(now, [run(1), run(2), later, late, short, oldShort]), [5, 6, 3, 4]);
  const gates = (running: number) => {
    const v = view(0, { nowMs: now, tickets: [...Array.from({ length: running }, (_, i) => run(i + 1)), late] });
    return failed(queueGates({ ...v, host: { ...roomy, memAvailableMiB: 1e6 } }, late.runId));
  };
  assert.deepEqual([gates(MAX_APK_JOBS - 1), gates(MAX_APK_JOBS)], [[], ["g6-apk-jobs"]]);
});

test("while the first job does not fit, one short and small job at a time goes past it, and not for ever", () => {
  const small = { memoryMiB: 1536, folderMiB: 512 }, now = 1_000_000;
  const big = waiting(1, 0, 1000), short = waiting(2, 1, 2000, { mayPass: true }), next = waiting(3, 2, 3000, { mayPass: true });
  const need = RESERVE.floorMiB + RESERVE.murakumoMiB;
  const at = (tickets: Ticket[], mine: Ticket, free = 3000) => {
    const v: QueueView = { ...view(0, { nowMs: now, tickets }), host: { ...roomy, memAvailableMiB: need + free }, reserve: (t) => (t.job === big.job ? { memoryMiB: 6144, folderMiB: 3072 } : small) };
    return queueGates(v, mine.runId);
  };
  const p = at([big, short, next], short);
  assert.deepEqual([p.slot, p.passes, failed(p)], [1, true, []]);
  assert.deepEqual(failed(at([big, short, next], next)), ["g0-first-come"], "one of them, not each");
  assert.deepEqual(failed(at([big, short, next], short, 20_000)), ["g0-first-come"], "the first one fits: it goes");
  assert.deepEqual(failed(at([big, short, next], short, 2047)), ["g3-memory-murakumo-headroom"], "it has to fit itself");
  const running: Ticket = { ...short, state: "running", slot: 1, passed: true };
  assert.deepEqual(failed(at([big, running, next], next, 6000)), ["g0-first-come"], "one at a time");
  assert.equal(at([big, { ...running, passed: undefined }, next], next, 6000).slot, 2);
  const blocked = (ms: number) => at([{ ...big, blockedAtMs: now - ms }, short], short).passes;
  assert.deepEqual([blocked(BLOCKED_MS), blocked(BLOCKED_MS + 1)], [true, false]);
  const other = (more: Partial<Ticket>) => at([big, { ...short, ...more }], { ...short, ...more }).passes;
  assert.deepEqual([other({ expectedMs: PASS_MS }), other({ expectedMs: PASS_MS + 1 }), other({ mayPass: undefined }), other({ job: "home-apk" })], [true, false, false, false]);
});

test("the storage floors stay, and count the folders that admitted jobs may still fill", () => {
  const at = (host: Partial<QueueView["host"]>, n = 0) => failed(queueGates({ ...view(n), host: { ...roomy, memAvailableMiB: 1e6, ...host } }, null));
  const need = RESERVE.shmFreeMiB + JOB_FOLDER_MIB;
  assert.deepEqual([at({ shmFreeMiB: need }), at({ shmFreeMiB: need - 1 }), at({ shmFreeMiB: need + JOB_FOLDER_MIB - 1 }, 1)], [[], ["g4-storage"], ["g4-storage"]]);
  assert.deepEqual([at({ rootFreeMiB: RESERVE.rootFreeMiB }), at({ rootFreeMiB: RESERVE.rootFreeMiB - 1 })], [[], ["g4-storage"]]);
});

test("the reserves are those of SANDBOX_LIMITS, and a job's share is the limit of its container", () => {
  assert.deepEqual(RESERVE, { murakumoMiB: SANDBOX_LIMITS.murakumoReserveGiB * 1024, floorMiB: SANDBOX_LIMITS.minReclaimableGiBAfterAlloc * 1024, shmFreeMiB: SANDBOX_LIMITS.minShmFreeGiB * 1024, rootFreeMiB: SANDBOX_LIMITS.minRootFreeGiB * 1024 });
  assert.equal(OLD_CLIENT_MAX, SANDBOX_LIMITS.maxConcurrentRuns);
  const argv = buildRepoCiDockerArgs({ name: "n", workDir: "/w", image: "i", workdir: "/w", network: "none", command: "x" });
  assert.equal(argv[argv.indexOf("--memory") + 1], `${JOB_MEMORY_MIB}m`);
});

test("clients from before the queue: with them the total never passes the maximum", () => {
  // An old client enters while fewer than OLD_CLIENT_MAX labelled containers run. Every order of arrivals and ends is tried.
  const seen = new Set<string>();
  const walk = (slots: number[], old: number) => {
    const key = `${[...slots].sort()}|${old}`;
    if (seen.has(key)) return;
    seen.add(key);
    assert.ok(slots.length + old <= MAX_SLOTS, key);
    const v = view(0, { foreign: Array.from({ length: old }, (_, i) => ({ name: `rci-${i}`, memoryMiB: 0 })), host: { memAvailableMiB: 1e6, shmFreeMiB: 1e6, rootFreeMiB: 1e6 } });
    v.tickets = slots.map((slot, i) => ({ ...view(1).tickets[0]!, runId: runId(i), slot }));
    const { slot } = queueGates(v, null);
    if (slot) walk([...slots, slot], old);
    if (old + slots.filter((s) => s > MAX_SLOTS - OLD_CLIENT_MAX).length < OLD_CLIENT_MAX) walk(slots, old + 1);
    slots.forEach((s) => walk(slots.filter((x) => x !== s), old));
    if (old) walk(slots, old - 1);
  };
  walk([], 0);
  assert.ok(seen.size > 20);
});

test("an old client's run is seen by its container, and between two phases by its folder", (t) => {
  const old = "rci-ba9876543210-web-my1seqh7";
  const q = queue(t, { containers: () => [{ name: `${old}-test`, memoryMiB: 1000 }, { name: `${runId(1)}-test`, memoryMiB: 500 }, { name: "prci-ba9876543210-my1seqh8", memoryMiB: 10 }], now: Date.now });
  q.ask(1);
  tryTakeSlot(q.deps, readTickets(q.deps)[0]!);
  mkdirSync(join(q.root, old));
  mkdirSync(join(q.root, runId(1)));
  mkdirSync(join(q.root, "rci-aaaaaaaaaaaa-oac-my1seqh9"));
  const v = queueView(q.deps);
  assert.deepEqual(v.foreign.sort((a, b) => (a.name < b.name ? -1 : 1)), [{ name: "prci-ba9876543210-my1seqh8", memoryMiB: 10 }, { name: "rci-aaaaaaaaaaaa-oac-my1seqh9", memoryMiB: 0 }, { name: old, memoryMiB: 1000 }]);
  assert.equal(v.usedMiB.get(runId(1)), 500);
  assert.equal(queueView({ ...q.deps, now: () => Date.now() + SILENT_MS + 1000 }).foreign.length, 2);
});

test("a slot is freed only when its holder is gone and silent; then the run is ended", (t) => {
  const q = queue(t);
  q.ask(1);
  const mine = q.try(1).ticket;
  mkdirSync(join(q.root, runId(1)));
  assert.equal(deadTicket(mine, true, q.deps.now() + 1e9), "keep");
  q.dead.add("boot 1 1");
  q.ask(2);
  assert.equal(q.try(2).ticket.slot, 2);
  assert.ok(existsSync(join(q.root, runId(1))));
  q.tick(SILENT_MS + 1);
  q.ask(3);
  assert.equal(q.try(3).ticket.slot, 1);
  assert.equal(existsSync(join(q.root, runId(1))), false);
  assert.deepEqual(q.receipts.map((r) => [r.name, r.why]), [[runId(1), "holder-killed"]]);
});

test("the folder of a killed client goes even while its upload is still unpacking", async (t) => {
  const q = queue(t);
  const folder = join(q.root, runId(1));
  mkdirSync(folder);
  const writer = spawn(process.execPath, ["-e", "const f=require('fs');let n=0;for(const e=Date.now()+3000;Date.now()<e;){try{f.mkdirSync('d'+ ++n);f.writeFileSync('d'+n+'/x','')}catch{}}"], { cwd: folder });
  const ended = new Promise((ok) => writer.once("close", ok));
  while (readdirSync(folder).length < 50) await new Promise((ok) => setTimeout(ok, 10));
  cleanRun(q.deps, runId(1), "client-gone");
  assert.equal(existsSync(folder), false);
  await ended;
  assert.equal(existsSync(folder), false);
});

test("hold: waits, starts, and when its client goes away it ends the run and lets the next one in", async (t) => {
  const live = new Set<string>();
  const q = queue(t, { containers: () => [...live].map((name) => ({ name, memoryMiB: 1 })), removeContainer: (n) => void live.delete(n) });
  writeFileSync(join(q.deps.dir, "max"), "1");
  const start = (n: number) => {
    const lines: Array<Record<string, any>> = [];
    let go!: () => void, leave!: () => void;
    const started = new Promise<void>((ok) => (go = ok));
    const gone = new Promise<void>((ok) => (leave = ok));
    const done = hold({ ...q.deps, self: `boot ${n} ${n}` }, request(n), gone, (l) => { lines.push(l); if (l.go) go(); }, () => {}, 5);
    return { lines, started, leave, done };
  };
  const a = start(1);
  await a.started;
  live.add(`${runId(1)}-test`);
  mkdirSync(join(q.root, runId(1)));
  q.tick(1);
  const b = start(2);
  while (!b.lines.length) await new Promise((ok) => setTimeout(ok, 5));
  assert.deepEqual(failed(b.lines[0] as any), ["g5-concurrency"]);
  a.leave();
  await a.done;
  assert.deepEqual([live.size, readdirSync(q.root).length, q.receipts[0]!.why], [0, 0, "client-gone"]);
  await b.started;
  b.leave();
  await b.done;
  assert.deepEqual(readTickets(q.deps), []);
  assert.equal(q.receipts.length, 1);
});

test("hold: a client that goes away while it waits leaves only its place", async (t) => {
  const q = queue(t);
  writeFileSync(join(q.deps.dir, "max"), "0");
  const lines: unknown[] = [];
  await hold(q.deps, request(1), new Promise((ok) => setTimeout(ok, 30)), (l) => void lines.push(l), () => {}, 5);
  assert.equal(lines.length, 1);
  assert.deepEqual(readTickets(q.deps).map((x) => x.state), ["left"]);
});

test("a request with an unsafe name is refused", () => {
  assert.deepEqual(parseRequest(JSON.stringify(request(1))), request(1));
  for (const bad of [{ runId: "../x" }, { runId: `${runId(1)}.store` }, { runId: `rci-0123456789ab-${"a".repeat(60)}` }, { repo: "x" }, { sha: "main" }, { job: "a b" }, { memoryMiB: 6145 }, { memoryMiB: 512 }, { memoryMiB: undefined }, { pr: 0 }, { pr: "7" }]) assert.throws(() => parseRequest(JSON.stringify({ ...request(1), ...bad })));
});

test("the lock file lets one process in at a time", { skip: process.platform !== "linux" }, async (t) => {
  const q = queue(t);
  const file = join(q.deps.dir, "n");
  writeFileSync(file, "0");
  const locks = Array.from({ length: 12 }, () => flockOn(join(q.deps.dir, "lock"))(() => {
    const n = Number(readFileSync(file, "utf8"));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    writeFileSync(file, String(n + 1));
  }));
  await Promise.all(locks);
  assert.equal(readFileSync(file, "utf8"), "12");
});

test("a refusal for memory or storage names who takes the most; other gates do not ask", () => {
  const asked: string[] = [];
  const largest = (s: string) => (asked.push(s), s === "shm" ? "" : "soong_build 31.5GiB");
  const gates = (host: QueueView["host"]) => nameLargest(queueGates({ ...view(0), host }, null).gates, host, largest).filter((g) => !g.passed).map((g) => g.detail.split("; largest: ")[1]);
  assert.deepEqual(gates(roomy), []);
  assert.deepEqual(gates({ ...roomy, memAvailableMiB: 5000 }), ["soong_build 31.5GiB"]);
  assert.deepEqual(gates({ ...roomy, rootFreeMiB: 1000 }), ["soong_build 31.5GiB"]);
  assert.deepEqual(gates({ ...roomy, shmFreeMiB: 1000 }), [undefined]);
  assert.deepEqual(asked, ["memory", "root", "shm"]);
});

test("the largest three from 1 GiB on, largest first, asked again after five minutes", () => {
  const status = "/proc/12/status:VmRSS:\t33078792 kB\n/proc/7/status:VmRSS:\t 900000 kB\nnoise\n/proc/9/status:VmRSS:\t 4612008 kB";
  const rows = perProcess(status, 1024);
  assert.deepEqual(rows.map((r) => r.pid), [12, 7, 9]);
  assert.equal(topOf(rows.map((r) => ({ mib: r.mib, name: `pid ${r.pid}` }))), "pid 12 31.5GiB, pid 9 4.4GiB");
  let n = 0, clock = 0;
  const f = remembered(() => ++n, () => clock);
  assert.deepEqual([f("a"), f("a"), f("b"), (clock = 300_000, f("a"))], [1, 1, 2, 3]);
});
