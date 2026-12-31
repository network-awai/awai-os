// AWAI-4889: an image build gives way before other services of the shared host. The real step runs against a fake Soong and a fake /proc.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BUILD_GUARD, BUILD_GUARD_PY, BUILD_UNIT_LIMITS, buildLimits } from "./build-guard.mts";
import { BUILD_ACTIONS, SOURCE_BUILD_OVERLAY_STEP } from "./build-ops.mts";
import { HOSTED_PROGRAM } from "./fleet-ops.mts";

const meminfo = (availableGiB: number, swapGiB: number) => `MemTotal:       94367744 kB\nMemAvailable:   ${availableGiB * 2 ** 20} kB\nSwapFree:       ${swapGiB * 2 ** 20} kB\n`;
const guard = { ...BUILD_GUARD, everySec: 0.1, graceSec: 1 };

/** Run the step with `soong` (Python) as the build; the fake /proc is ../proc for it. */
function build(soong: string, o: { free?: [number, number]; processes?: Record<string, string[]>; input?: object; change?: string; before?: string } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "guard-")), src = path.join(dir, "src"), proc = path.join(dir, "proc"), ui = path.join(src, "build/soong/soong_ui.bash");
  mkdirSync(path.dirname(ui), { recursive: true }); mkdirSync(proc);
  writeFileSync(ui, `#!/usr/bin/env python3\nimport os, signal, sys, time\n${soong}\n`); chmodSync(ui, 0o755);
  writeFileSync(path.join(proc, "meminfo"), meminfo(...(o.free ?? [70, 30])));
  for (const [pid, argv] of Object.entries(o.processes ?? {})) { mkdirSync(path.join(proc, pid)); writeFileSync(path.join(proc, pid, "cmdline"), argv.join("\0") + "\0"); }
  const files = ["step.py", "in.json", "out.json"].map((f) => path.join(dir, f));
  writeFileSync(files[0], (o.change ? `open(${JSON.stringify(path.join(dir, "begun"))}, "w").close()\n` : "") + (o.before ? `import os, sys, time\n${o.before}\n` : "") + SOURCE_BUILD_OVERLAY_STEP);
  writeFileSync(files[1], JSON.stringify({ workdir: dir, testMode: true, lowerSource: src, layerRoot: path.join(dir, "layer"), product: "lineage_Generic_arm64_awai_ab", variant: "user",
    jobs: 4, outDirName: "out", minFreeGiB: 0, stopBelowGiB: 0, guard, procRoot: proc, ...o.input }));
  if (o.change) spawn("python3", ["-I", "-c", `import os, time\nos.chdir(${JSON.stringify(proc)})\nwhile not os.path.exists("../begun"): time.sleep(0.05)\ntime.sleep(2)\n${o.change}`], { stdio: "ignore" });
  execFileSync("python3", ["-I", ...files], { timeout: 300_000 });
  return { dir, src, out: JSON.parse(readFileSync(files[2], "utf8")) };
}

test("a build does not start when memory or swap is short, or while another image build runs", () => {
  const never = "open('started', 'w')";
  for (const [free, why] of [[[59, 30], /59\.0 GiB memory available, the floor is 60/], [[70, 11], /11\.0 GiB swap free, the floor is 12/]] as const) {
    const r = build(never, { free: [...free] });
    assert.match(r.out.error, why);
    assert.ok(!existsSync(path.join(r.src, "started")) && !existsSync(path.join(r.dir, "layer")));
  }
  for (const argv of [["/x/out/soong_ui", "--make-mode"], ["bash", "build/soong/soong_ui.bash", "-j8"], ["prebuilts/siso/linux-x86/siso", "ninja"]])
    assert.match(build(never, { processes: { 41: argv } }).out.error, /another image build runs on this host: process 41/);
  // A shell that only looks for a build is none.
  assert.ok(existsSync(path.join(build(never, { processes: { 41: ["bash", "-c", "pgrep soong_ui"], 42: ["node", "x"] } }).src, "started")));
});

test("a build may wait for the memory and for the end of another image build, and starts at the first moment it can", () => {
  // A second process changes the fake /proc 2 s after the step has begun.
  const later = (o: { free: [number, number]; processes?: Record<string, string[]> }, waitMinutes: number, change: string) =>
    build("open('started', 'w')", { ...o, input: { waitMinutes }, change });
  const memory = later({ free: [50, 30] }, 1, `open("new", "w").write(${JSON.stringify(meminfo(61, 30))}); os.replace("new", "meminfo")`);
  assert.equal(memory.out.soongRc, 0, memory.out.error);
  assert.ok(memory.out.memory.waitedSeconds >= 1 && memory.out.memory.waitedSeconds < 20);
  const other = later({ free: [70, 30], processes: { 41: ["siso", "ninja"] } }, 1, `os.remove("41/cmdline")`);
  assert.ok(other.out.memory.waitedSeconds >= 1);
  // Never below the start values: at the end of the time it refuses, with the best reading.
  const never = later({ free: [50, 30] }, 0.06, `open("new", "w").write(${JSON.stringify(meminfo(59, 11))}); os.replace("new", "meminfo")`);
  assert.match(never.out.error, /not enough free memory to start: .*; waited 0 minutes, at best 59\.0 GiB available with 11\.0 GiB swap free/);
  assert.ok(!existsSync(path.join(never.src, "started")) && !existsSync(path.join(never.dir, "layer")));
  const re = BUILD_ACTIONS["source-build-overlay"].params.waitMinutes.re;
  for (const good of ["0", "5", "45", "99", "100", "120"]) assert.match(good, re);
  for (const bad of ["121", "130", "200", "-1", "1.5", ""]) assert.doesNotMatch(bad, re);
});

test("of two builds that start in the same moment, one waits until the other has ended", () => {
  // Another step holds the lock and has no build process yet.
  const holder = `import fcntl\nlock = open("image-build.lock", "a"); fcntl.flock(lock, fcntl.LOCK_EX); open("held", "w").close(); time.sleep(3)`;
  const step = (waitMinutes: number) => build("open('started', 'w').write(str(os.path.exists('../proc/held')))", { input: { waitMinutes }, change: holder, before: "while not os.path.exists(os.path.join(os.path.dirname(os.path.abspath(sys.argv[1])), 'proc/held')): time.sleep(0.05)" });
  const refused = step(0);
  assert.match(refused.out.error, /another image build has just started on this host/);
  assert.ok(!existsSync(path.join(refused.src, "started")));
  const waited = step(1);
  assert.equal(waited.out.soongRc, 0, waited.out.error);
  assert.ok(waited.out.memory.waitedSeconds >= 1 && waited.out.memory.waitedSeconds < 20);
});

test("the build is asked to stop when the host gets short of memory or swap, and may save its state first", () => {
  for (const [low, why] of [[[15, 30], /15\.0 GiB memory available, the floor is 16/], [[70, 7], /7\.0 GiB swap free, the floor is 8/]] as const) {
    const r = build(`def save(*_):
    time.sleep(0.3); open("saved", "w"); sys.exit(1)
signal.signal(signal.SIGTERM, save)
open("new", "w").write(${JSON.stringify(meminfo(...(low as unknown as [number, number])))}); os.replace("new", "../proc/meminfo")
time.sleep(20)`);
    assert.match(r.out.stoppedFor, why);
    assert.deepEqual([r.out.ok, r.out.stoppedForSpace, r.out.killedAfterGrace], [false, false, false]);
    assert.ok(existsSync(path.join(r.src, "saved")));
  }
});

test("a build that does not end in the grace time after a stop or a failed step is killed, and the result is still written", () => {
  const deaf = "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n";
  const failed = build(deaf + "print('[1/2] ok\\nFAILED: out/x.jar', flush=True)\ntime.sleep(20)").out;
  assert.deepEqual([failed.ok, failed.stoppedFor, failed.killedAfterGrace, failed.soongRc], [false, null, true, -9]);
  assert.match(failed.logTail, /FAILED: out\/x\.jar/);
  assert.equal(build(deaf + `open("new", "w").write(${JSON.stringify(meminfo(1, 1))}); os.replace("new", "../proc/meminfo")\ntime.sleep(20)`).out.killedAfterGrace, true);
  // One that ends by itself is left alone; a mention inside a line is no failed step.
  const soon = build("print('FAILED: out/x.jar', flush=True)\ntime.sleep(0.4); sys.exit(1)").out;
  assert.deepEqual([soon.soongRc, soon.killedAfterGrace], [1, false]);
  assert.equal(build("print('note: FAILED: 0', flush=True)\ntime.sleep(1.8)").out.killedAfterGrace, false);
});

test("the Action gives the build its limits and the number of memory-heavy jobs", () => {
  const spec = BUILD_ACTIONS["source-build-overlay"], impl = spec.impl;
  assert.ok(impl.kind === "hosted");
  assert.equal(spec.params.highmemJobs.default, "2");
  for (const bad of ["0", "17", "x"]) assert.doesNotMatch(bad, spec.params.highmemJobs.re);
  const input = impl.input({ highmemJobs: "2", jobs: "4" }) as Record<string, unknown>;
  assert.deepEqual([input.highmemJobs, input.guard, input.unitLimits], ["2", BUILD_GUARD, BUILD_UNIT_LIMITS]);
  assert.deepEqual(BUILD_UNIT_LIMITS, { MemoryMax: "40G", MemorySwapMax: "4G", OOMScoreAdjust: "1000", OOMPolicy: "continue" });
  assert.match(HOSTED_PROGRAM, /"--property=%s=%s" % kv for kv in sorted\(a\["input"\]\.get\("unitLimits", \{\}\)\.items\(\)\)/);
  const r = build("open('jobs', 'w').write(os.environ['NINJA_HIGHMEM_NUM_JOBS'])", { input: { highmemJobs: "2" } });
  assert.equal(readFileSync(path.join(r.src, "jobs"), "utf8"), "2");
  assert.deepEqual(Object.keys(r.out.memory), ["peakGiB", "peakProcessesGiB", "peakSwapGiB", "kernelKills", "guard", "analysisLimit", "waitedSeconds"]);
});

test("a build that keeps the analysis gets less memory, may start with as much less free, and stops when an analysis starts", () => {
  const impl = BUILD_ACTIONS["source-build-overlay"].impl; assert.ok(impl.kind === "hosted");
  const small = impl.input({ reuseAnalysis: "true" }) as ReturnType<typeof buildLimits>, full = impl.input({ reuseAnalysis: "false" }) as ReturnType<typeof buildLimits>;
  assert.deepEqual([small.unitLimits, full.unitLimits], [{ ...BUILD_UNIT_LIMITS, MemoryMax: "24G" }, BUILD_UNIT_LIMITS]);
  assert.deepEqual([small.guard, full.guard], [{ ...BUILD_GUARD, startAvailGiB: 44, noAnalysis: true }, BUILD_GUARD]);
  // What is left for the other services at the start is the same: 20 GiB.
  for (const { guard: g, unitLimits } of [small, full]) assert.equal(g.startAvailGiB - parseInt(unitLimits.MemoryMax), 20);
  const soong = `os.mkdir("../proc/77"); open("../proc/77/cmdline", "w").write("/x/out/host/linux-x86/bin/soong_build\\0-o\\0x")\ntime.sleep(1.5)`;
  assert.match(build(soong, { input: { guard: { ...guard, noAnalysis: true } } }).out.stoppedFor, /^analysis: Soong repeats its analysis/);
  assert.equal(build(soong).out.stoppedFor, null);
});

test("the memory limit reaches the analysis without a change of the source: a source without the edit gets it as a bind", () => {
  const go = (extra: string) => `package build\nfunc x() {\n\tinvocationEnv := make(map[string]string)\n${extra}\tif pb.debugPort != "" {}\n}\n`;
  const run = (text: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), "limit-")), file = path.join(dir, "source/build/soong/ui/build/soong.go");
    mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text);
    const program = `import hashlib, json, os, re, sys, time, glob
a, allow_any, mounts = {}, True, []
mnt = lambda *x: mounts.append(x)
sha256_file = lambda f: hashlib.sha256(open(f, "rb").read()).hexdigest()
${BUILD_GUARD_PY}
limit_analysis(sys.argv[1] + "/source", sys.argv[1])
print(json.dumps([LIMITED["analysisLimit"], mounts]))`;
    const [how, mounts] = JSON.parse(execFileSync("python3", ["-I", "-c", program, dir], { encoding: "utf8" }));
    assert.equal(readFileSync(file, "utf8"), text, "the source stays as it is");
    return { dir, file, how, mounts };
  };
  const pc = run(go("")), own = path.join(pc.dir, "soong.go"), edited = readFileSync(own, "utf8");
  assert.match(pc.how, /^bound over build\/soong\/ui\/build\/soong\.go, sha256 [0-9a-f]{64}$/);
  assert.deepEqual(pc.mounts, [["--bind", own, pc.file], ["-o", "remount,bind,ro", pc.file]]);
  // The same edit as the arm64 source has.
  const arm = readFileSync(new URL("../../vm-arm64/stage-vm-arm64.py", import.meta.url), "utf8");
  for (const line of ['os.Getenv(\\"GOMEMLIMIT\\"); limit != \\"\\" {', 'invocationEnv[\\"GOMEMLIMIT\\"] = limit']) assert.ok(arm.includes(line) && edited.includes(line.replaceAll("\\", "")), line);
  const has = run(edited);
  assert.deepEqual([has.how, has.mounts], ["in the source", []]);
  assert.throws(() => run("package build\n"), /no single place for the memory limit/);
});

test("an analysis alone gives the digests of its build files and no image", () => {
  const r = build("os.makedirs('out/soong'); open('out/build-x.ninja', 'w').write('a'); open('out/soong/build.x.ninja', 'w').write('b')", { input: { targets: "nothing" } }).out;
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(Object.keys(r.analysis), ["build-x.ninja", "soong/build.x.ninja"]);
  assert.equal(r.targetFiles, undefined);
  assert.match("nothing", BUILD_ACTIONS["source-build-overlay"].params.targets.re);
});
