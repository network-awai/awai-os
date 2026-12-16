import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { buildRepoCiDockerArgs, buildRepoCiReceipt, joinWorkdir, pendingRepoCiJobs, publicStageFetch, publicTarballUrl, repoCiStatusDescription, STALE_PENDING_MS, stageTimeoutMs, tierJobIds, validateRepoCiSpec } from "./awai-repo-ci.mts";

const good = {
  schema: "awai-repo-ci.v1",
  image: "awai-ci-node24:20261216",
  jobs: [{ id: "web", install: ["pnpm install --frozen-lockfile"], steps: [{ id: "check", run: "pnpm check" }, { id: "test", run: "pnpm test", workdir: "pkg" }] }],
};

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
  assert.equal(bad((s) => (s.jobs[0].steps[0].workdir = "../etc")), false);
  assert.equal(bad((s) => (s.jobs[0].steps[0].workdir = "/abs")), false);
  assert.equal(bad((s) => (s.jobs[0].steps[0].env = { GITHUB_TOKEN: "x" })), false);
  assert.equal(bad((s) => (s.jobs[0].steps[0].run = "bash build" + ".sh")), false);
  assert.equal(bad((s) => s.jobs[0].steps.push({ id: "check", run: "x" })), false);
  assert.equal(bad((s) => (s.schema = "v0")), false);
});

test("the committed awai-os .awai/ci.json is valid", () => {
  const spec = JSON.parse(readFileSync(new URL("../../../../.awai/ci.json", import.meta.url), "utf8"));
  const v = validateRepoCiSpec(spec);
  assert.deepEqual(v.ok ? [] : v.errors, []);
});

test("steps run egress-off; install gets reviewed egress; never root", () => {
  const step = buildRepoCiDockerArgs({ name: "n", workDir: "/dev/shm/awai-pr-ci/n", image: "awai-ci-node24:20261216", workdir: joinWorkdir(undefined, "pkg"), network: "none", command: "pnpm test" });
  const at = (a: string[], k: string) => a[a.indexOf(k) + 1];
  assert.equal(at(step, "--network"), "none");
  assert.equal(at(step, "--user"), "1000:1000");
  assert.equal(at(step, "--cap-drop"), "ALL");
  assert.equal(at(step, "--workdir"), "/w/pkg");
  assert.ok(step.includes("--read-only"));
  assert.ok(step.includes("LANG=C.UTF-8"));
  // pnpm store sits outside /w so git-hosted dependency prepare cannot see the repo workspace.
  assert.ok(step.includes("npm_config_store_dir=/awai-store"));
  assert.ok(step.includes("HOME=/home/ci"));
  assert.deepEqual(step.slice(-4), ["bash", "-e", "-c", "pnpm test"]);
  assert.ok(step.includes("/dev/shm/awai-pr-ci/n.store:/awai-store:rw"));
  const install = buildRepoCiDockerArgs({ name: "n", workDir: "/w", image: "awai-ci-node24:20261216", workdir: "/w", network: "bridge", command: "pnpm install" });
  assert.equal(at(install, "--network"), "bridge");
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
