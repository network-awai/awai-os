// AWAI-4889: an image build gives way before other services of the shared host. The real step runs against a fake Soong and a fake /proc.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BUILD_GUARD, BUILD_UNIT_LIMITS } from "./build-guard.mts";
import { BUILD_ACTIONS, SOURCE_BUILD_OVERLAY_STEP } from "./build-ops.mts";
import { HOSTED_PROGRAM } from "./fleet-ops.mts";

const meminfo = (availableGiB: number, swapGiB: number) => `MemTotal:       94367744 kB\nMemAvailable:   ${availableGiB * 2 ** 20} kB\nSwapFree:       ${swapGiB * 2 ** 20} kB\n`;
const guard = { ...BUILD_GUARD, everySec: 0.1, graceSec: 1 };

/** Run the step with `soong` (Python) as the build; the fake /proc is ../proc for it. */
function build(soong: string, o: { free?: [number, number]; processes?: Record<string, string[]>; input?: object } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "guard-")), src = path.join(dir, "src"), proc = path.join(dir, "proc"), ui = path.join(src, "build/soong/soong_ui.bash");
  mkdirSync(path.dirname(ui), { recursive: true }); mkdirSync(proc);
  writeFileSync(ui, `#!/usr/bin/env python3\nimport os, signal, sys, time\n${soong}\n`); chmodSync(ui, 0o755);
  writeFileSync(path.join(proc, "meminfo"), meminfo(...(o.free ?? [70, 30])));
  for (const [pid, argv] of Object.entries(o.processes ?? {})) { mkdirSync(path.join(proc, pid)); writeFileSync(path.join(proc, pid, "cmdline"), argv.join("\0") + "\0"); }
  const files = ["step.py", "in.json", "out.json"].map((f) => path.join(dir, f));
  writeFileSync(files[0], SOURCE_BUILD_OVERLAY_STEP);
  writeFileSync(files[1], JSON.stringify({ workdir: dir, testMode: true, lowerSource: src, layerRoot: path.join(dir, "layer"), product: "lineage_Generic_arm64_awai_ab", variant: "user",
    jobs: 4, outDirName: "out", minFreeGiB: 0, stopBelowGiB: 0, guard, procRoot: proc, ...o.input }));
  execFileSync("python3", ["-I", ...files], { timeout: 30_000 });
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

test("the build is asked to stop when the host gets short of memory or swap, and may save its state first", () => {
  for (const [low, why] of [[[15, 30], /15\.0 GiB memory available, the floor is 16/], [[70, 7], /7\.0 GiB swap free, the floor is 8/]] as const) {
    const r = build(`def save(*_):
    time.sleep(0.3); open("saved", "w"); sys.exit(1)
signal.signal(signal.SIGTERM, save)
open("../proc/meminfo", "w").write(${JSON.stringify(meminfo(...(low as unknown as [number, number])))})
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
  assert.equal(build(deaf + `open("../proc/meminfo", "w").write(${JSON.stringify(meminfo(1, 1))})\ntime.sleep(20)`).out.killedAfterGrace, true);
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
  assert.deepEqual(Object.keys(r.out.memory), ["peakGiB", "peakProcessesGiB", "peakSwapGiB", "kernelKills", "guard"]);
});
