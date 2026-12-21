import assert from "node:assert/strict";
import { test } from "node:test";

import { buildLaunchdPlist, canonicalPrRef, doneReposFromLedger, throttleWaitMs, LAUNCHD_LABEL_PREFIX, AWAI_BOT_BRANCHES, AWAI_PR_CI_STATUS_CONTEXT, buildReceipt, buildSandboxRunArgs, buildStatusPayload, evaluateAdmission, evaluateMergeEligibility, evaluateRepoScope, gadDeviceDecision, isGeneratorWorkflow, migrationPrBody, onlyConcurrencyRefused, parsePrRef, redact, type GadProbe } from "./awai-pr-ci.mts";
import {
  classifyCheckRunFailure,
  detectGithubHostedRunners,
  evaluateCiExecutionPlane,
} from "./pipeline-functions.mts";

const healthy: GadProbe = {
  reachable: true,
  memAvailableGiB: 70,
  shmFreeGiB: 36,
  rootFreeGiB: 120,
  activeCiRuns: 0,
  dockerOk: true,
  toolchainOk: true,
  murakumoHealthy: true,
  imageId: `sha256:${"ab".repeat(32)}`,
  serialSha256: "5e".repeat(32),
  machine: "x86_64",
  onLabLan: true,
  inventory: null,
};

/** An approving owner-gates device decision, as evaluateOwnedDeviceVerification returns it. */
const approved = { decision: "agent-autonomous-execute" as const, requiresOwner: false, reasons: [], digest: "d".repeat(64), rule: "owned-device-verification" };

const BILLING =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings";

test("execution plane rule: github-hosted fails closed, Awai planes are canonical", () => {
  for (const p of ["github-actions", "github-hosted"]) {
    const d = evaluateCiExecutionPlane({ executionPlane: p, phase: "ci", repo: "cloud-itonami/x" });
    assert.equal(d.decision, "fail-closed");
    assert.equal(d.requiresOwner, false);
    assert.match(d.reasons[0]!, /GitHub-hosted/);
  }
  assert.equal(evaluateCiExecutionPlane({ executionPlane: "awai-vm-linux", phase: "cs", repo: "r" }).decision, "fail-closed");
  assert.equal(evaluateCiExecutionPlane({ executionPlane: "mystery", phase: "cd-delivery", repo: "r" }).decision, "fail-closed");
  for (const p of ["gad-baremetal-kvm", "awai-vm-android", "pc-7735hs-awai-os"]) {
    assert.equal(evaluateCiExecutionPlane({ executionPlane: p, phase: "ci", repo: "r" }).decision, "canonical");
  }
});

test("detectGithubHostedRunners flags hosted labels and expressions, ignores self-hosted", () => {
  const yaml = [
    "jobs:",
    "  a:",
    "    runs-on: ubuntu-latest",
    "  b:",
    "    runs-on: [self-hosted, awai-gad]",
    "  c:",
    "    runs-on: macos-15 # mac",
    "  d:",
    "    runs-on: ${{ matrix.os }}",
    "  e:",
    "    runs-on: ubuntu-24.04",
  ].join("\n");
  assert.deepEqual(detectGithubHostedRunners(yaml), ["ubuntu-latest", "macos-15", "${{ matrix.os }}", "ubuntu-24.04"]);
  assert.deepEqual(detectGithubHostedRunners("runs-on: self-hosted"), []);
});

test("check-run failure classification separates billing-not-started from code failures", () => {
  assert.equal(classifyCheckRunFailure(BILLING), "github-billing-not-started");
  assert.equal(classifyCheckRunFailure("Process completed with exit code 1."), "code-failure");
  assert.equal(classifyCheckRunFailure(""), "code-failure");
});

test("scope: owned orgs only; mithril / excluded / external fail closed", () => {
  assert.equal(evaluateRepoScope(parsePrRef("cloud-itonami/app-x#3")).ok, true);
  assert.equal(evaluateRepoScope(parsePrRef("mithril-lang/x#1")).ok, false);
  assert.equal(evaluateRepoScope(parsePrRef("kotoba-lang/hikari-baito-ludo#1")).ok, false);
  assert.equal(evaluateRepoScope(parsePrRef("someone/else#1")).ok, false);
  assert.throws(() => parsePrRef("cloud-itonami/app-x"));
});

test("7-gate admission preserves Murakumo headroom and concurrency caps", () => {
  const ref = parsePrRef("network-awai/app-y#7");
  const ok = evaluateAdmission(ref, healthy, "host:gad", approved);
  assert.equal(ok.admitted, true);
  assert.equal(ok.gates.length, 7);
  assert.equal(evaluateAdmission(ref, { ...healthy, memAvailableGiB: 9 }, "host:gad", approved).admitted, false);
  assert.equal(evaluateAdmission(ref, { ...healthy, activeCiRuns: 2 }, "host:gad", approved).admitted, false);
  assert.equal(evaluateAdmission(ref, { ...healthy, shmFreeGiB: 2 }, "host:gad", approved).admitted, false);
  assert.equal(evaluateAdmission(ref, healthy, "host:21mbp", approved).admitted, false);
  assert.equal(evaluateAdmission(ref, healthy, "host:gad", approved).digest, evaluateAdmission(ref, healthy, "host:gad", approved).digest);
});

test("g7: no run on gad without an approving owner-gates device decision", () => {
  const ref = parsePrRef("network-awai/app-y#7");
  const g7 = (d: Parameters<typeof evaluateAdmission>[3]) => evaluateAdmission(ref, healthy, "host:gad", d).gates.find((g) => g.id === "g7-owned-device-verification")!;
  assert.equal(g7(null).passed, false);
  assert.equal(g7({ ...approved, decision: "fail-closed-block", reasons: ["image-hash-missing-or-malformed"] }).passed, false);
  assert.equal(g7({ ...approved, decision: "requires-owner-gate" }).passed, false);
  assert.equal(g7(approved).passed, true);
  // Evaluators not loaded (no pinned west-manifest checkout): fail closed, never a silent pass.
  const none = gadDeviceDecision(healthy, null);
  assert.equal(none.decision, "fail-closed-block");
  assert.equal(evaluateAdmission(ref, healthy, "host:gad", none).admitted, false);
});

test("sandbox args are egress-off, capability-dropped, read-only and resource-capped", () => {
  const a = buildSandboxRunArgs("prci-x", "/dev/shm/awai-pr-ci/prci-x");
  const at = (k: string) => a[a.indexOf(k) + 1];
  assert.equal(at("--network"), "none");
  assert.equal(at("--cap-drop"), "ALL");
  assert.ok(a.includes("--read-only"));
  assert.equal(at("--user"), "1000:1000");
  assert.equal(at("--memory"), "1536m");
  assert.ok(!a.join(" ").match(/TOKEN|SECRET|GH_/));
});

test("receipt is deterministic, canonical-plane bound and published with digest", () => {
  const gates = [
    { id: "build-sdk", passed: true, exitCode: 0, durationMs: 10, tail: "ok" },
    { id: "test", passed: true, exitCode: 0, durationMs: 20, tail: "ok" },
  ];
  const base = {
    runId: "prci-1",
    repo: "cloud-itonami/app-x",
    prNumber: 3,
    headSha: "a".repeat(40),
    executionPlane: "gad-baremetal-kvm",
    hostId: "host:gad",
    admissionDigest: "d".repeat(64),
    durationMs: 30,
    recordedAt: "2026-12-16T00:00:00.000Z",
  };
  const r1 = buildReceipt({ ...base, gates });
  const r2 = buildReceipt({ ...base, gates });
  assert.equal(r1.state, "success");
  assert.equal(r1.receiptDigest, r2.receiptDigest);
  assert.equal(r1.planeDecision, "canonical");
  const failed = buildReceipt({ ...base, gates: [{ ...gates[0]!, passed: false, exitCode: 1 }] });
  assert.equal(failed.state, "failure");
  const hosted = buildReceipt({ ...base, executionPlane: "github-actions", gates });
  assert.equal(hosted.state, "error");
  assert.equal(hosted.planeDecision, "fail-closed");
  const p = buildStatusPayload(r1);
  assert.equal(p.context, AWAI_PR_CI_STATUS_CONTEXT);
  assert.match(p.description, /receipt [0-9a-f]{16}/);
  assert.ok(p.description.length <= 140);
});

test("merge gate: needs Awai success receipt; tolerates only billing-not-started GitHub check failures", () => {
  const awai = { context: AWAI_PR_CI_STATUS_CONTEXT, state: "success", description: "PASS 5/5 gates on host:gad egress-off; receipt 0123456789abcdef" };
  const billingFail = { id: 1, name: "osdk-check", status: "completed", conclusion: "failure", annotationsText: BILLING };
  assert.equal(evaluateMergeEligibility({ mergeable: true, statuses: [awai], checkRuns: [billingFail] }).eligible, true);
  assert.equal(evaluateMergeEligibility({ mergeable: true, statuses: [awai], checkRuns: [] }).eligible, true);
  assert.equal(evaluateMergeEligibility({ mergeable: true, statuses: [], checkRuns: [] }).eligible, false);
  assert.equal(
    evaluateMergeEligibility({ mergeable: true, statuses: [awai], checkRuns: [{ ...billingFail, annotationsText: "exit code 1" }] }).eligible,
    false,
  );
  assert.equal(evaluateMergeEligibility({ mergeable: true, statuses: [{ ...awai, state: "failure" }], checkRuns: [] }).eligible, false);
  assert.equal(evaluateMergeEligibility({ mergeable: true, statuses: [{ ...awai, description: "PASS" }], checkRuns: [] }).eligible, false);
  assert.equal(evaluateMergeEligibility({ mergeable: null, statuses: [awai], checkRuns: [] }).eligible, false);
  assert.equal(
    evaluateMergeEligibility({ mergeable: true, statuses: [awai], checkRuns: [{ ...billingFail, status: "in_progress", conclusion: null }] }).eligible,
    false,
  );
});

test("generator workflow fingerprint and secret redaction", () => {
  const wf = "name: OSDK & OaC Verification\njobs:\n  osdk-check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm --dir osdk run check\n";
  assert.equal(isGeneratorWorkflow(wf), true);
  assert.equal(isGeneratorWorkflow("name: CI\nruns-on: ubuntu-latest"), false);
  const fake = ["gh", "p_", "abcdefghijklmnopqrstuvwxyz0123"].join("");
  assert.equal(redact(`token ${fake}`), "token [REDACTED]");
});

test("default-branch migration uses its own bot branch and an Awai-plane PR body", () => {
  assert.ok(AWAI_BOT_BRANCHES.has("bot/awai-ci-plane"));
  assert.ok(AWAI_BOT_BRANCHES.has("bot/ontologic-osdk"));
  assert.ok(!AWAI_BOT_BRANCHES.has("main"));
  const body = migrationPrBody("cloud-itonami/app-x");
  assert.match(body, /awai-vm\/osdk-check/);
  assert.match(body, /no force push/);
});

test("sweep retries only pure g5 concurrency refusals", () => {
  const gates = (failed: string[]) => ["g1-owned-scope", "g3-memory-murakumo-headroom", "g5-concurrency"].map((id) => ({ id, passed: !failed.includes(id) }));
  assert.equal(onlyConcurrencyRefused({ admission: { admitted: false, gates: gates(["g5-concurrency"]) } }), true);
  assert.equal(onlyConcurrencyRefused({ admission: { admitted: false, gates: gates(["g5-concurrency", "g3-memory-murakumo-headroom"]) } }), false);
  assert.equal(onlyConcurrencyRefused({ admission: { admitted: true, gates: gates([]) } }), false);
  assert.equal(onlyConcurrencyRefused({ ok: true }), false);
});

test("throttleWaitMs waits for the core reset, never 0 on an unreadable rate limit", () => {
  const now = 1_000_000_000_000;
  assert.equal(throttleWaitMs({ remaining: 3000, resetEpochSec: now / 1000 + 600 }, 600, now), 0);
  assert.equal(throttleWaitMs({ remaining: 100, resetEpochSec: now / 1000 + 600 }, 600, now), 605_000);
  assert.equal(throttleWaitMs({ remaining: 100, resetEpochSec: now / 1000 - 10 }, 600, now), 30_000);
  assert.equal(throttleWaitMs({ remaining: 100, resetEpochSec: now / 1000 + 99_999 }, 600, now), 3_600_000);
  assert.equal(throttleWaitMs(null, 600, now), 60_000);
});

test("doneReposFromLedger resumes: merged and terminal codes are done, errors and throttle lines are not", () => {
  const ledger = [
    JSON.stringify({ throttle: true, remaining: 218, at: "x" }),
    JSON.stringify({ repo: "cloud-itonami/a", merged: true }),
    JSON.stringify({ repo: "cloud-itonami/b", merged: false, awaiState: "error" }),
    JSON.stringify({ repo: "cloud-itonami/c", ok: true, code: "ABSENT" }),
    JSON.stringify({ repo: "cloud-itonami/d", ok: false, code: "EXCEPTION" }),
    "not json",
    JSON.stringify({ repo: "cloud-itonami/a", ok: true, code: "ABSENT" }),
  ].join("\n");
  const done = doneReposFromLedger(ledger);
  assert.deepEqual([...done.entries()].sort(), [["cloud-itonami/a", "MIGRATED"], ["cloud-itonami/c", "ABSENT"]]);
});

test("launchd lane plist: KeepAlive off, RunAtLoad, minimal env, escaped args, safe label", () => {
  const p = buildLaunchdPlist({
    lane: "e",
    programArguments: ["/opt/homebrew/bin/node", "/x/awai-pr-ci.mts", "migrate-batch", "--repos-file", "/w/a&b.json"],
    workingDirectory: "/x",
    out: "/w/lane-e.jsonl.out",
    home: "/Users/u",
    path: "/usr/bin:/bin",
  });
  assert.match(p, new RegExp(`<key>Label</key><string>${LAUNCHD_LABEL_PREFIX.replace(/\./g, "\\.")}e</string>`));
  assert.match(p, /<key>KeepAlive<\/key><false\/>/);
  assert.match(p, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(p, /<key>ExitTimeOut<\/key><integer>600<\/integer>/);
  assert.match(p, /<string>\/w\/a&amp;b\.json<\/string>/);
  assert.match(p, /<key>EnvironmentVariables<\/key><dict><key>HOME<\/key><string>\/Users\/u<\/string><key>PATH<\/key><string>\/usr\/bin:\/bin<\/string><\/dict>/);
  assert.doesNotMatch(p, /ORCA_|TOKEN|SECRET/);
  assert.throws(() => buildLaunchdPlist({ lane: "../x", programArguments: [], workingDirectory: "/", out: "/o", home: "/h", path: "/p" }));
});

test("canonicalPrRef follows a rename (app-music -> app-ongaku) so the fork-head guard does not reject it", () => {
  assert.deepEqual(canonicalPrRef("network-awai/app-music", "network-awai/app-ongaku", 8), { org: "network-awai", repo: "app-ongaku", slug: "network-awai/app-ongaku", number: 8 });
  assert.deepEqual(canonicalPrRef("network-awai/app-notes", undefined, 8), { org: "network-awai", repo: "app-notes", slug: "network-awai/app-notes", number: 8 });
  assert.equal(canonicalPrRef("a/b", "../x", 1).slug, "a/b");
  assert.equal(canonicalPrRef("network-awai/x", "someone-else/x", 1).slug, "network-awai/x");
});
