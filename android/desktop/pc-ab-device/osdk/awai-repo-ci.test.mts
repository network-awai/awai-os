import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { sharedConnection } from "./awai-pr-ci.mts";
import { buildRepoCiDockerArgs, buildRepoCiReceipt, folderPeakCommand, gadHelperCommand, groupCommand, joinWorkdir, keepArtifactCommand, lastLine, logTailCommand, memoryPeakOf, mergeJobOutcomes, parseFolderPeak, togetherPeakOf, parseGroup, parseKeptArtifact, pendingRepoCiJobs, phaseCommand, phaseGroups, publicStageFetch, publicTarballUrl, readSpec, REPO_CI_RETRY_POLICY, repoCiAdmission, repoCiRetryBackoffMs, repoCiRetryDecision, repoCiStatusDescription, repoCiStoreDir, STALE_PENDING_MS, stageTimeoutMs, tierJobIds, validateRepoCiSpec, waitMsOf } from "./awai-repo-ci.mts";
import { DEBUG_KEYSTORE, debugKeyCommand } from "./awai-repo-ci-images.mts";

const good = {
  schema: "awai-repo-ci.v1",
  image: "awai-ci-node24:20261216",
  jobs: [{ id: "web", install: ["pnpm install --frozen-lockfile"], steps: [{ id: "check", run: "pnpm check" }, { id: "test", run: "pnpm test", workdir: "pkg" }] }],
};

test("the limit of steps is for each job, because each job is a run of its own", () => {
  const job = (id: string, n: number) => ({ id, steps: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, run: "true" })) });
  const spec = (...jobs: unknown[]) => validateRepoCiSpec({ schema: "awai-repo-ci.v1", image: "awai-ci-node24:20261216", jobs });
  assert.equal(spec(job("a", 40), job("b", 40)).ok, true);
  assert.deepEqual(spec(job("a", 41), job("b", 1)), { ok: false, errors: ["job a: at most 40 steps, it has 41"] });
});

test("repo CI spec validation is fail-closed", () => {
  assert.equal(validateRepoCiSpec(good).ok, true);
  const bad = (patch: (s: any) => void) => {
    const s = structuredClone(good) as any;
    patch(s);
    return validateRepoCiSpec(s).ok;
  };
  assert.equal(bad((s) => (s.image = "ubuntu:latest")), false);
  assert.equal(bad((s) => (s.image = "awai-ci-clj24:20261216")), true);
  assert.equal(bad((s) => (s.image = "awai-ci-clj24:latest")), false);
  assert.equal(bad((s) => (s.image = "awai-ci-native:20261224")), true);
  assert.equal(bad((s) => (s.image = "awai-ci-android:20261224")), true);
  assert.equal(bad((s) => (s.jobs[0].artifacts = ["app/build/app-debug.apk"])), true);
  for (const wrong of [[], ["../x.apk"], ["/etc/passwd"], ["app/"], ["a b.apk"], ["a.apk;id"], Array(6).fill("a.apk"), "a.apk"]) assert.equal(bad((s) => (s.jobs[0].artifacts = wrong)), false, JSON.stringify(wrong));
  assert.equal(bad((s) => (s.image = "awai-ci-tauri-rust:0839563634a0")), false);
  assert.equal(bad((s) => (s.image = "awai-ci-rust:20261230")), true);
  assert.equal(bad((s) => (s.image = "awai-ci-rust:latest")), false);
  assert.equal(bad((s) => (s.jobs[0].steps[0].workdir = "../etc")), false);
  assert.equal(bad((s) => (s.jobs[0].steps[0].workdir = "/abs")), false);
  assert.equal(bad((s) => (s.jobs[0].steps[0].env = { GITHUB_TOKEN: "x" })), false);
  assert.equal(bad((s) => (s.jobs[0].steps[0].run = "bash build" + ".sh")), false);
  assert.equal(bad((s) => s.jobs[0].steps.push({ id: "check", run: "x" })), false);
  assert.equal(bad((s) => (s.schema = "v0")), false);
  assert.equal(bad((s) => (s.jobs[0].memoryMiB = 3072)), true);
  assert.equal(bad((s) => (s.jobs[0].steps[0].parallel = true)), true);
  assert.equal(bad((s) => (s.jobs[0].steps[0].parallel = "yes")), false);
  for (const wrong of [512, 8192, 2048.5, "2048"]) assert.equal(bad((s) => (s.jobs[0].memoryMiB = wrong)), false);
});

test("a job image must be an allowlisted reviewed image (AWAI-4839)", () => {
  const withJob = (patch: (s: any) => void) => {
    const s = structuredClone(good) as any;
    patch(s);
    return validateRepoCiSpec(s).ok;
  };
  assert.equal(withJob((s) => (s.jobs[0].image = "awai-ci-rust:20261229")), true);
  assert.equal(withJob((s) => (s.jobs[0].image = "awai-ci-rust:latest")), false);
  assert.equal(withJob((s) => (s.jobs[0].image = "ubuntu:latest")), false);
});

test("the committed awai-os .awai/ci.json is valid", () => {
  const spec = JSON.parse(readFileSync(new URL("../../../../.awai/ci.json", import.meta.url), "utf8"));
  const v = validateRepoCiSpec(spec);
  assert.deepEqual(v.ok ? [] : v.errors, []);
});

test("no phase has a network; install gets the way to the registries; never root", () => {
  const step = buildRepoCiDockerArgs({ name: "n", workDir: "/dev/shm/awai-pr-ci/n", image: "awai-ci-node24:20261216", workdir: joinWorkdir(undefined, "pkg"), network: "none", command: "pnpm test" });
  const at = (a: string[], k: string) => a[a.indexOf(k) + 1];
  assert.equal(at(step, "--network"), "none");
  assert.equal(at(step, "--user"), "1000:1000");
  assert.equal(at(step, "--memory"), "6144m");
  assert.equal(at(buildRepoCiDockerArgs({ name: "n", workDir: "/w", image: "i", workdir: "/w", network: "none", command: "x", memoryMiB: 2048 }), "--memory"), "2048m");
  assert.equal(at(step, "--cap-drop"), "ALL");
  assert.equal(at(step, "--workdir"), "/w/pkg");
  assert.ok(step.includes("--read-only"));
  assert.ok(step.includes("LANG=C.UTF-8"));
  // pnpm store sits outside /w so git-hosted dependency prepare cannot see the repo workspace.
  assert.ok(step.includes("npm_config_store_dir=/awai-store"));
  assert.ok(step.includes("HOME=/home/ci"));
  assert.deepEqual(step.slice(-4), ["bash", "-e", "-c", "pnpm test"]);
  assert.ok(step.includes("/dev/shm/awai-pr-ci/n.store:/awai-store:rw"));
  const install = buildRepoCiDockerArgs({ name: "n", workDir: "/w", image: "awai-ci-node24:20261216", workdir: "/w", network: "registries", command: "pnpm install" });
  assert.equal(at(install, "--network"), "none");
  assert.equal(joinWorkdir(".", undefined), "/w");
});

test("repo CI receipt: success only when every step ran and passed", () => {
  const base = { repo: "network-awai/awai-os", sha: "a".repeat(40), jobId: "web", prNumber: 1, admissionDigest: "d".repeat(64), durationMs: 1, recordedAt: "2026-12-16T00:00:00.000Z" };
  const ok = buildRepoCiReceipt({ ...base, totalSteps: 2, steps: [{ id: "a", phase: "install", passed: true, exitCode: 0, durationMs: 1 }, { id: "b", phase: "step", passed: true, exitCode: 0, durationMs: 1 }] });
  assert.equal(ok.state, "success");
  assert.equal(ok.context, "awai-vm/web");
  assert.match(repoCiStatusDescription(ok), /receipt [0-9a-f]{16}/);
  assert.equal(buildRepoCiReceipt({ ...base, totalSteps: 2, steps: [{ id: "a", phase: "install", passed: true, exitCode: 0, durationMs: 1 }] }).state, "failure");
  assert.equal(buildRepoCiReceipt({ ...base, totalSteps: 1, steps: [], error: "x" }).state, "error");
});

test("watch: only jobs without a settled awai-vm status are owed; stale pending reruns", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const fresh = new Date(now - 60_000).toISOString();
  const stale = new Date(now - STALE_PENDING_MS - 1).toISOString();
  const statuses = [
    { context: "awai-vm/web", state: "failure", updated_at: fresh },
    { context: "awai-vm/web", state: "pending", updated_at: stale },
    { context: "awai-vm/lint", state: "pending", updated_at: fresh },
    { context: "awai-vm/e2e", state: "pending", updated_at: stale },
    { context: "ci/other", state: "success", updated_at: fresh },
  ];
  assert.deepEqual(pendingRepoCiJobs(["web", "lint", "e2e", "unit"], statuses, now), ["e2e", "unit"]);
});

test("watch retry: an error is retried after its backoff, success never reruns", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const errBase = REPO_CI_RETRY_POLICY.error.baseBackoffMs;
  // one error, backoff elapsed: owed as retry 1
  const err = [{ context: "awai-vm/web", state: "error", updated_at: ago(errBase + 1) }, { context: "awai-vm/web", state: "pending", updated_at: ago(errBase + 60_000) }];
  assert.deepEqual(repoCiRetryDecision(err, now), { owed: true, reason: "retry-error", retry: 1 });
  assert.deepEqual(pendingRepoCiJobs(["web"], err, now), ["web"]);
  // still inside the backoff: not owed yet
  const early = repoCiRetryDecision([{ context: "awai-vm/web", state: "error", updated_at: ago(errBase - 1) }], now);
  assert.equal(early.owed, false);
  assert.equal(early.reason, "backoff-error");
  // success after earlier errors settles, however old it is
  const ok = [{ context: "awai-vm/web", state: "success", updated_at: ago(10 * 24 * 3600_000) }, { context: "awai-vm/web", state: "error", updated_at: ago(11 * 24 * 3600_000) }];
  assert.deepEqual(repoCiRetryDecision(ok, now), { owed: false, reason: "settled-success" });
  assert.deepEqual(pendingRepoCiJobs(["web"], ok, now), []);
  // an unknown state is settled, never retried
  assert.equal(repoCiRetryDecision([{ context: "awai-vm/web", state: "weird", updated_at: ago(1e9) }], now).owed, false);
});

test("watch retry: retries are bounded and back off exponentially", () => {
  const rule = REPO_CI_RETRY_POLICY.error;
  assert.equal(repoCiRetryBackoffMs(rule, 1), rule.baseBackoffMs);
  assert.equal(repoCiRetryBackoffMs(rule, 2), rule.baseBackoffMs * 2);
  assert.equal(repoCiRetryBackoffMs(rule, 3), rule.baseBackoffMs * 4);
  assert.equal(repoCiRetryBackoffMs(rule, 30), rule.maxBackoffMs);
  const now = Date.parse("2026-12-16T12:00:00Z");
  const errors = (n: number, newestAgoMs: number) =>
    Array.from({ length: n }, (_, i) => [
      { context: "awai-vm/web", state: "error", updated_at: new Date(now - newestAgoMs - i * 1e7).toISOString() },
      { context: "awai-vm/web", state: "pending", updated_at: new Date(now - newestAgoMs - i * 1e7 - 1000).toISOString() },
    ]).flat();
  // after the 2nd error the wait is doubled
  assert.equal(repoCiRetryDecision(errors(2, rule.baseBackoffMs + 1), now).owed, false);
  assert.deepEqual(repoCiRetryDecision(errors(2, rule.baseBackoffMs * 2 + 1), now), { owed: true, reason: "retry-error", retry: 2 });
  // maxRetries retries allowed, then the last error stands for good
  assert.equal(repoCiRetryDecision(errors(rule.maxRetries, rule.maxBackoffMs + 1), now).owed, true);
  assert.deepEqual(repoCiRetryDecision(errors(rule.maxRetries + 1, 30 * 24 * 3600_000), now), { owed: false, reason: "retries-exhausted-error" });
  // failure gets its own, smaller budget
  const f = REPO_CI_RETRY_POLICY.failure;
  const fail1 = [{ context: "awai-vm/web", state: "failure", updated_at: new Date(now - f.baseBackoffMs - 1).toISOString() }];
  assert.equal(repoCiRetryDecision(fail1, now).owed, true);
  const failN = Array.from({ length: f.maxRetries + 1 }, () => fail1[0]!);
  assert.equal(repoCiRetryDecision(failN, now).reason, "retries-exhausted-failure");
  // a custom policy with zero retries settles on the first error
  const none = { error: { maxRetries: 0, baseBackoffMs: 1, maxBackoffMs: 1 }, failure: { maxRetries: 0, baseBackoffMs: 1, maxBackoffMs: 1 } };
  assert.deepEqual(pendingRepoCiJobs(["web"], errors(1, 1e9), now, none), []);
});

test("tiers (AWAI-117): a PR head owes pr jobs only; the default-branch head owes every tier", () => {
  const jobs = [
    { id: "pq-pr", tier: "pr" as const, steps: [{ id: "a", run: "true" }] },
    { id: "lint", steps: [{ id: "a", run: "true" }] },
    { id: "pq-unity", tier: "main" as const, steps: [{ id: "a", run: "true" }] },
  ];
  assert.deepEqual(tierJobIds(jobs, "pr"), ["pq-pr", "lint"]);
  assert.deepEqual(tierJobIds(jobs, "default-branch"), ["pq-pr", "lint", "pq-unity"]);
  const spec = (tier: unknown) => ({ schema: "awai-repo-ci.v1", image: "awai-ci-node24:20261216", jobs: [{ id: "j", tier, steps: [{ id: "s", run: "true" }] }] });
  assert.equal(validateRepoCiSpec(spec("main")).ok, true);
  assert.equal(validateRepoCiSpec(spec(undefined)).ok, true);
  assert.equal(validateRepoCiSpec(spec("nightly")).ok, false);
});

test("the gad stage timeout is sized from the tarball, or set by AWAI_REPO_CI_STAGE_TIMEOUT_SEC", () => {
  assert.equal(stageTimeoutMs(1_000_000, {}), 300_000);
  // The 249 MB awai-os tarball took 7m49s; the sized timeout leaves about twice that.
  assert.equal(stageTimeoutMs(249 * 1024 * 1024, {}), (249 * 4 + 120) * 1000);
  assert.ok(stageTimeoutMs(249 * 1024 * 1024, {}) > 469_000 * 2);
  assert.equal(stageTimeoutMs(1e12, {}), 4 * 3600_000);
  assert.equal(stageTimeoutMs(1, { AWAI_REPO_CI_STAGE_TIMEOUT_SEC: "1800" }), 1_800_000);
  assert.equal(stageTimeoutMs(1, { AWAI_REPO_CI_STAGE_TIMEOUT_SEC: "" }), 300_000);
  for (const bad of ["59", "14401", "10m", "-1"]) assert.throws(() => stageTimeoutMs(1, { AWAI_REPO_CI_STAGE_TIMEOUT_SEC: bad }), /60\.\.14400/);
});

test("a public repository is fetched by gad over HTTPS and its tarball's commit id must be the target SHA", () => {
  const sha = "2247ce3dc2cb759182940120e86d504c0de085e0";
  assert.equal(publicTarballUrl("kotoba-lang/amu", sha), `https://codeload.github.com/kotoba-lang/amu/tar.gz/${sha}`);
  assert.throws(() => publicTarballUrl("kotoba-lang/amu;rm", sha));
  assert.throws(() => publicTarballUrl("kotoba-lang/amu", "main"));
  assert.throws(() => publicTarballUrl("../x/amu", sha));
  const s = publicStageFetch("kotoba-lang/amu", sha, "/dev/shm/awai-repo-ci/rci-x", 900);
  assert.match(s, /curl -fsSL --proto =https --max-time 900 /);
  assert.ok(s.includes(`git get-tar-commit-id)" = '${sha}'`), s);
  // the commit-id check runs before the extraction, and the download is removed afterwards
  assert.ok(s.indexOf("get-tar-commit-id") < s.indexOf("tar -xz"));
  assert.ok(s.trimEnd().endsWith(".src.tgz'"), s);
});

test("an artifact is stored under its hash and only counts when it reads back the same (AWAI-3834)", () => {
  const dir = mkdtempSync(join(tmpdir(), "repo-ci-artifact-"));
  try {
    mkdirSync(join(dir, "w/out"), { recursive: true });
    writeFileSync(join(dir, "w/out/app-debug.apk"), "apk bytes");
    writeFileSync(join(dir, "outside"), "secret");
    symlinkSync(join(dir, "outside"), join(dir, "w/out/link.apk"));
    symlinkSync(dir, join(dir, "w/up"));
    writeFileSync(join(dir, "w/out/empty.apk"), "");
    // macOS dd and sync lack GNU options; the hashing, the copy and the refusals are what is checked here.
    const keep = (file: string) => spawnSync("bash", ["-c", `dd() { :; }; sync() { :; }; stat() { wc -c < "$3" | tr -d ' '; }; ${keepArtifactCommand(join(dir, "w"), file, join(dir, "store"))}`], { encoding: "utf8" });
    const digest = createHash("sha256").update("apk bytes").digest("hex");
    const kept = parseKeptArtifact("out/app-debug.apk", keep("out/app-debug.apk").stdout);
    assert.deepEqual(kept, { path: "out/app-debug.apk", bytes: 9, sha256: digest, stored: join(dir, "store", digest, "app-debug.apk"), readbackSha256: digest });
    assert.equal(readFileSync(kept.stored, "utf8"), "apk bytes");
    for (const refused of ["out/link.apk", "up/outside", "out/empty.apk", "out/none.apk"]) assert.notEqual(keep(refused).status, 0, refused);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const a = "a".repeat(64), b = "b".repeat(64);
  assert.throws(() => parseKeptArtifact("x.apk", `9 ${a} /s/x.apk ${b}`), /reads back/);
  assert.throws(() => parseKeptArtifact("x.apk", ""), /no result/);
  const base = { repo: "network-awai/awai-os", sha: a.slice(0, 40), jobId: "apk", prNumber: null, admissionDigest: b, durationMs: 1, recordedAt: "2026-12-24T00:00:00.000Z", totalSteps: 1, steps: [{ id: "apk", phase: "step" as const, passed: true, exitCode: 0, durationMs: 1 }] };
  const receipt = buildRepoCiReceipt({ ...base, artifacts: [{ path: "out/x.apk", bytes: 9, sha256: a, stored: `/s/${a}/x.apk`, readbackSha256: a }] });
  assert.match(repoCiStatusDescription(receipt), /x\.apk sha256 a{16}$/);
  assert.equal("artifacts" in buildRepoCiReceipt({ ...base, artifacts: [] }), false);
});

test("one long line at the end of a log does not hide the error before it", () => {
  const dir = mkdtempSync(join(tmpdir(), "repo-ci-log-"));
  try {
    writeFileSync(join(dir, "s.log"), `error: the cause\n${"x".repeat(9000)}\nexit 1\n`);
    const tail = spawnSync("bash", ["-c", logTailCommand(join(dir, "s.log"))], { encoding: "utf8" }).stdout;
    assert.match(tail, /error: the cause/);
    assert.match(tail, /exit 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a phase ends with its container removed on gad, and keeps its exit code (AWAI-4687)", () => {
  const dir = mkdtempSync(join(tmpdir(), "rci-phase-"));
  try {
    // stand-ins for `docker` and `timeout` that write what they were asked
    writeFileSync(join(dir, "docker"), `#!/bin/bash\necho "$1 $2 $3" >> ${dir}/calls\n[ "$1" = run ] && exit 7\nexit 0\n`, { mode: 0o755 });
    writeFileSync(join(dir, "timeout"), "#!/bin/bash\nshift 3\nexec \"$@\"\n", { mode: 0o755 });
    const r = spawnSync("bash", ["-c", phaseCommand(["run", "--rm", "x"], "rci-x-test", join(dir, "log"), 900)], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    assert.equal(r.status, 7);
    assert.equal(readFileSync(join(dir, "calls"), "utf8"), "run --rm x\nrm -f rci-x-test\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the gad helper is stored under its own hash", () => {
  const c = gadHelperCommand("console.log(1)\n", ["sweep"]);
  assert.ok(c.includes(`${createHash("sha256").update("console.log(1)\n").digest("hex")}.mts`));
  assert.ok(c.endsWith(`"$f" 'sweep'`));
});

test("admission takes memory, storage and concurrency from gad's measurement under the lock (AWAI-4687)", () => {
  const ref = { org: "network-awai", repo: "awai-os", slug: "network-awai/awai-os", number: 1 };
  const gate = (id: string, passed = true) => ({ id, passed, detail: "" });
  const base = { admitted: false, digest: "", gates: [gate("g1-owned-scope"), gate("g3-memory-murakumo-headroom", false), gate("g4-storage"), gate("g5-concurrency", false), gate("g7-owned-device-verification")] };
  const measured = [gate("g0-first-come"), gate("g3-memory-murakumo-headroom"), gate("g4-storage"), gate("g5-concurrency")];
  assert.equal(repoCiAdmission(ref, base, measured).admitted, true);
  assert.equal(repoCiAdmission(ref, base, []).admitted, false);
  assert.equal(repoCiAdmission(ref, base, measured.map((g) => (g.id === "g4-storage" ? gate(g.id, false) : g))).admitted, false);
  assert.equal(repoCiAdmission(ref, { ...base, gates: [gate("g7-owned-device-verification", false)] }, measured).admitted, false);
});

test("jobs that ran side by side give one result; a missing one is never a success", () => {
  const ran = (job: string, state = "success") => ({ ok: state === "success", phase: "VALIDATE_AND_EXECUTE", results: [{ job, state }] });
  const refused = { ok: false, phase: "VALIDATE_ONLY", code: "WAIT_TIMEOUT", admission: {} };
  assert.equal(mergeJobOutcomes("a/b", "s", ["x", "y"], [ran("x"), ran("y")]).ok, true);
  assert.equal(mergeJobOutcomes("a/b", "s", ["x", "y"], [ran("x"), ran("y", "failure")]).ok, false);
  const half = mergeJobOutcomes("a/b", "s", ["x", "y"], [ran("x"), refused]) as any;
  assert.deepEqual([half.ok, half.results[1].job, half.results[1].state, half.results[1].code], [false, "y", "not-run", "WAIT_TIMEOUT"]);
  assert.equal(mergeJobOutcomes("a/b", "s", ["x", "y"], [ran("x"), { error: "no result" }]).ok, false);
  // clients that wait by themselves look for this phase and ask again
  assert.equal(mergeJobOutcomes("a/b", "s", ["x", "y"], [refused, refused]).phase, "VALIDATE_ONLY");
});

test("the holder's output is read line by line, without a line still being written", () => {
  const text = '{"wait":true,"position":2}\nssh noise\n{"wait":true,"position":1}\n{"go":true,"sl';
  assert.equal(lastLine(text, "wait")!.position, 1);
  assert.equal(lastLine(text, "go"), null);
});

test("--wait-min is 0..600 minutes", () => {
  assert.deepEqual([waitMsOf(undefined), waitMsOf("0"), waitMsOf("30")], [7_200_000, 0, 1_800_000]);
  for (const v of ["-1", "601", "x", ""]) assert.throws(() => waitMsOf(v));
});

test("Android jobs sign with one debug key, so two builds of a commit are the same file (AWAI-3834)", () => {
  const args = (image: string) => buildRepoCiDockerArgs({ name: "n", workDir: "/w", image, workdir: "/w", network: "none", command: "build" });
  const android = args("awai-ci-android:20261224");
  assert.ok(android.includes(`${DEBUG_KEYSTORE}:/awai-debug.keystore:ro`));
  assert.match(android.at(-1)!, /\nmkdir -p "\$ANDROID_USER_HOME" && cp \/awai-debug.keystore .*\nbuild$/);
  assert.equal(args("awai-ci-node24:20261216").at(-1), "build");
  assert.ok(debugKeyCommand("i").startsWith(`test -s '${DEBUG_KEYSTORE}' || `));
});

test("marked neighbours run together, at most three at once; the rest keep their order and run alone", () => {
  const p = (id: string, parallel?: boolean) => ({ id, parallel });
  assert.deepEqual(phaseGroups([p("a"), p("b", true), p("c", true), p("d"), p("e", true), p("f")]).map((g) => g.map((x) => x.id)), [["a"], ["b", "c"], ["d"], ["e"], ["f"]]);
});

test("a group runs every phase, reports each result, and shows the first failure in order", () => {
  const dir = mkdtempSync(join(tmpdir(), "group-"));
  try {
    const step = (id: string, run: string) => ({ id, command: `echo s >> ${dir}/now; wc -l < ${dir}/now > /dev/null; ${run}` });
    const count = (id: string) => step(id, `mkdir ${dir}/on.${id}; ls -d ${dir}/on.* | wc -l >> ${dir}/seen; sleep 0.4; rmdir ${dir}/on.${id}; exit 0`);
    const run = (ps: Array<{ id: string; command: string }>) => {
      const r = spawnSync("bash", ["-c", groupCommand(ps, dir)], { encoding: "utf8" });
      return parseGroup(ps.map((x) => x.id), r.stdout);
    };
    const ok = run(["a", "b", "c", "d", "e", "f"].map(count));
    assert.deepEqual(ok.results.map((r) => [r.id, r.exitCode]), ["a", "b", "c", "d", "e", "f"].map((id) => [id, 0]));
    assert.ok(ok.results.every((r) => r.durationMs >= 300));
    const most = Math.max(...readFileSync(join(dir, "seen"), "utf8").trim().split("\n").map(Number));
    assert.ok(most > 1 && most <= 3, `at once: ${most}`);
    const bad = run([step("x", "echo fine"), step("y", "sleep 0.3; echo awai-phase x 0 1; echo why-y; exit 7"), step("z", "echo why-z; exit 1")]);
    assert.deepEqual(bad.results.map((r) => r.exitCode), [0, 7, 1], "a failure does not stop or hide the others");
    assert.match(bad.tail, /why-y/);
    assert.doesNotMatch(bad.tail, /why-z/);
    assert.deepEqual(parseGroup(["a", "b"], "awai-phase a 0 5\n").results[1], { id: "b", exitCode: -1, durationMs: 0 }, "no line, no pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one connection per process, only in a folder nobody else can write", () => {
  const dir = mkdtempSync(join(tmpdir(), "ssh-"));
  try {
    assert.ok(sharedConnection(join(dir, "own")).some((a) => a === `ControlPath=${dir}/own/${process.pid}`));
    mkdirSync(join(dir, "open"));
    chmodSync(join(dir, "open"), 0o777);
    assert.deepEqual(sharedConnection(join(dir, "open")), []);
    symlinkSync(join(dir, "own"), join(dir, "link"));
    assert.deepEqual(sharedConnection(join(dir, "link")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only GitHub's 404 means there is no spec; a refusal is asked again and then named", async () => {
  const answers = (...list: Array<[number, string]>) => {
    let n = 0;
    const call = () => { const [status, text] = list[Math.min(n++, list.length - 1)]!; return { status, stdout: Buffer.from(status === 0 ? text : "{}"), stderr: status === 0 ? "" : text }; };
    return { call, asked: () => n };
  };
  const limit: [number, string] = [1, "gh: API rate limit exceeded for user (HTTP 403)"];
  const later = answers(limit, limit, [0, "{\"jobs\":[]}"]);
  assert.deepEqual(await readSpec("o/r", "a", later.call, [0, 0]), { text: "{\"jobs\":[]}" });
  const never = answers(limit);
  assert.deepEqual(await readSpec("o/r", "a", never.call, [0, 0]), { refused: limit[1] });
  assert.equal(never.asked(), 3);
  const missing = answers([1, "gh: Not Found (HTTP 404)"]);
  assert.deepEqual(await readSpec("o/r", "a", missing.call, [0, 0]), { none: true });
  assert.equal(missing.asked(), 1);
});

test("the peak of a run: its largest step, or the largest three of a group, and its folders", () => {
  const step = (id: string, mib?: number) => ({ id, phase: "step" as const, passed: true, exitCode: 0, durationMs: 1, ...(mib === undefined ? {} : { use: { memoryPeakMiB: mib, cpuSeconds: 1 } }) });
  const steps = [step("install-1", 900), step("a", 100), step("b", 400), step("c", 300), step("d", 200), step("last", 50)];
  assert.equal(memoryPeakOf(steps, new Set()), 900);
  assert.equal(memoryPeakOf(steps, new Set(["a", "b", "c", "d"])), 900);
  assert.equal(memoryPeakOf(steps.slice(1), new Set(["a", "b", "c", "d"])), 900);
  assert.equal(memoryPeakOf(steps.slice(1), new Set(["a", "b"])), 500);
  assert.equal(memoryPeakOf([...steps, step("killed")], new Set()), null);
  assert.equal(memoryPeakOf([], new Set()), null);
  // the folder is counted once: what lay there before a step, and the step's own peak with what it wrote there
  const at = (id: string, mib: number, folderBeforeMiB?: number) => ({ ...step(id), use: { memoryPeakMiB: mib, cpuSeconds: 1, ...(folderBeforeMiB ? { folderBeforeMiB } : {}) } });
  const webTests = [at("install-1", 4815, 310), at("osdk-all", 1404, 2651), at("test-2-of-3", 3340, 2664), at("test-3-of-3", 3869, 2664)];
  assert.equal(togetherPeakOf(webTests, new Set()), 2664 + 3869);
  assert.equal(togetherPeakOf(webTests.slice(0, 2), new Set()), 310 + 4815);
  assert.equal(togetherPeakOf(webTests, new Set(["test-2-of-3", "test-3-of-3"])), 2664 + 3340 + 3869);
  assert.equal(togetherPeakOf([at("a", 100, 9000), at("b", 200, 9100)], new Set()), 9300); // a folder larger than any peak
  assert.deepEqual([togetherPeakOf([...webTests, at("old", 10)], new Set()), togetherPeakOf([...webTests, step("killed")], new Set()), togetherPeakOf([], new Set())], [null, null, null]);
  const dir = mkdtempSync(join(tmpdir(), "rci-peak-"));
  try {
    const work = join(dir, "w"), ticket = join(dir, "t.json");
    mkdirSync(work), mkdirSync(repoCiStoreDir(work));
    writeFileSync(join(work, "f"), Buffer.alloc(3 << 20, 1)), writeFileSync(join(repoCiStoreDir(work), "g"), Buffer.alloc(2 << 20, 1));
    const at = () => parseFolderPeak(spawnSync("bash", ["-c", folderPeakCommand(work, ticket)], { encoding: "utf8" }).stdout);
    assert.ok(at() >= 5 && at() <= 7, String(at()));
    writeFileSync(ticket, JSON.stringify({ folderMiB: 1, folderPeakMiB: 1234, slot: 2 }));
    assert.equal(at(), 1234);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
