import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildRepoCiReceipt, type RepoCiReceipt } from "./awai-repo-ci.mts";
import { newerHead, parseUse, settledReceipt, useCommand, useTrap } from "./awai-repo-ci-settled.mts";

const SHA = "a".repeat(40), OTHER = "b".repeat(40);
const asked = Date.parse("2026-12-24T17:30:00Z");
const want = { repo: "network-awai/awai-os", sha: SHA, context: "awai-vm/web", stepsTotal: 2, requestedAtMs: asked };
const receipt = (o: { at?: string; passed?: boolean; sha?: string; job?: string; steps?: number } = {}): RepoCiReceipt =>
  buildRepoCiReceipt({
    repo: want.repo, sha: o.sha ?? SHA, jobId: o.job ?? "web", prNumber: 1, admissionDigest: "d", totalSteps: o.steps ?? 2, durationMs: 1, recordedAt: o.at ?? "2026-12-24T17:35:00Z",
    steps: Array.from({ length: o.steps ?? 2 }, (_, i) => ({ id: `s${i}`, phase: "step" as const, passed: i > 0 || o.passed !== false, exitCode: 0, durationMs: 1 })),
  });
const lines = (...r: RepoCiReceipt[]) => r.map((x) => JSON.stringify(x)).join("\n") + "\n";

test("a success of the same job of the same commit, written while the run waited, is reused", () => {
  assert.equal(settledReceipt(lines(receipt()), want)?.receiptDigest, receipt().receiptDigest);
});

test("nothing else is reused: the job runs", () => {
  const late = "2026-12-24T17:36:00Z";
  for (const [why, text] of Object.entries({
    "no receipt": "",
    "a red one": lines(receipt({ passed: false })),
    "a red one after a green one": lines(receipt(), receipt({ passed: false, at: late })),
    "a red one after a green one, in the other order": lines(receipt({ passed: false, at: late }), receipt()),
    "a success from before the run was asked for": lines(receipt({ at: "2026-12-24T17:29:59Z" })),
    "another commit": lines(receipt({ sha: OTHER })),
    "another job": lines(receipt({ job: "oac-drift" })),
    "another number of steps": lines(receipt({ steps: 1 })),
    "a changed receipt": lines({ ...receipt({ passed: false }), state: "success", stepsPassed: 2 } as RepoCiReceipt),
    "a line that can not be read": `${lines(receipt())}{"sha":"${SHA}`,
  })) assert.equal(settledReceipt(text, want), null, why);
});

test("only a different head of an open pull request makes a run outdated", () => {
  assert.equal(newerHead(SHA, `open ${OTHER}\n`), OTHER);
  for (const a of [`open ${SHA}`, `closed ${OTHER}`, `open ${OTHER.slice(1)}`, "", "Not Found", null]) assert.equal(newerHead(SHA, a), null, String(a));
});

test("a step's use is written when it ends, and its exit code stays", () => {
  const dir = mkdtempSync(join(tmpdir(), "rci-use-"));
  try {
    mkdirSync(join(dir, "w"));
    writeFileSync(join(dir, "memory.peak"), "3145728\n");
    writeFileSync(join(dir, "cpu.stat"), "usage_usec 2540000\nuser_usec 2000000\n");
    const trap = (id: string) => useTrap(id).replaceAll("/sys/fs/cgroup", dir).replaceAll("/w/.awai-ci", join(dir, "w")).replace("du -scm /w /awai-store", "printf '2000\\t/w\\n650\\t/awai-store\\n2650\\ttotal\\n'");
    const step = (id: string, run: string) => spawnSync("bash", ["-e", "-c", trap(id) + run], { encoding: "utf8" });
    assert.equal(step("ok", "echo hi").status, 0);
    assert.equal(step("red", "(exit 7)\necho not reached").status, 7);
    assert.equal(step("red", "exit 7").stdout, "");
    // no cgroup files: the step is not disturbed
    const none = spawnSync("bash", ["-e", "-c", `${useTrap("none")}echo hi`], { encoding: "utf8" });
    assert.deepEqual([none.status, none.stdout, none.stderr], [0, "hi\n", ""]);
    const got = parseUse(spawnSync("bash", ["-c", useCommand(join(dir, "w"))], { encoding: "utf8" }).stdout);
    assert.deepEqual([...got], [["ok", { memoryPeakMiB: 3, cpuSeconds: 2.5, folderBeforeMiB: 2650 }], ["red", { memoryPeakMiB: 3, cpuSeconds: 2.5, folderBeforeMiB: 2650 }]]);
    // without the size of the folder, as from a client before it, or with something else in its place
    rmSync(join(dir, "w", "ok.before")), writeFileSync(join(dir, "w", "red.before"), "x\n");
    assert.deepEqual([...parseUse(spawnSync("bash", ["-c", useCommand(join(dir, "w"))], { encoding: "utf8" }).stdout)], [["ok", { memoryPeakMiB: 3, cpuSeconds: 2.5 }]]);
    assert.equal(parseUse("x  \n").size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run asks both questions before it uses its slot, and measures every step", () => {
  const src = readFileSync(new URL("./awai-repo-ci.mts", import.meta.url), "utf8");
  const at = (s: string) => { const i = src.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at("whyNeedless(target, job, lease.requestedAtMs)") < at("git init -q"));
  at("command: useTrap(p.id) + p.run");
});
