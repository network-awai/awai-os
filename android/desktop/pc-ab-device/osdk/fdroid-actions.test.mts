// Tests for the F-Droid OSDK script-actions wrappers and worker-only deploy-feed-worker support (AWAI-4261).
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { Audit, PATHS, PILOT, REPO_ROOT, realSys, scriptFunction, validate, type Sys } from "./sign-publish.mts";
import { specById } from "./script-actions.mts";

const tmp = () => mkdtempSync(join(tmpdir(), "fdroid-osdk-"));
const HEX = "a".repeat(64);

function fakeSys(): Sys & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    run(cmd, args, o) {
      calls.push([cmd, ...args]);
      if (cmd === "git" || cmd === process.execPath) return realSys.run(cmd, args, o);
      return { status: 127, stdout: "", stderr: `unexpected ${cmd}` };
    },
    async fetch() { return { status: 200, headers: { "cache-control": "no-store" }, body: "[]" }; },
    now: () => new Date().toISOString(),
    readManifestKey: () => "",
  };
}

function inputs(dir: string) {
  const lock = join(dir, "lock.json");
  const tools = join(dir, "build-tools");
  const repo = join(dir, "repo");
  const metadata = join(dir, "metadata");
  const target = join(dir, "target-files.zip");
  writeFileSync(lock, "{}");
  mkdirSync(tools, { recursive: true });
  mkdirSync(repo, { recursive: true });
  mkdirSync(metadata, { recursive: true });
  writeFileSync(target, "zip");
  return { lock, tools, repo, metadata, target };
}

test("fdroid.* specs are declared without --help probing and requireOwner=false", () => {
  for (const [id, effect] of [
    ["fdroid.stage", "action"],
    ["fdroid.verify", "function"],
    ["fdroid.prepare-release", "action"],
  ] as const) {
    const spec = specById(id);
    assert.ok(spec, `missing spec ${id}`);
    assert.equal(spec.effect, effect);
    assert.notEqual(spec.flags, "help");
    assert.equal(Boolean(spec.requiresOwner), false);
  }
});

test("fdroid.stage validates required inputs and rejects unknown flags and secret markers", async () => {
  const dir = tmp();
  const f = inputs(dir);
  const sys = fakeSys();
  const ctx = { sys, audit: new Audit(tmp()), repo: REPO_ROOT };

  const ok = await validate(ctx, "script", {
    spec: "fdroid.stage",
    build: "1796450150",
    args: JSON.stringify(["--lock", f.lock, "--build-tools", f.tools, "--repo", f.repo, "--metadata-dir", f.metadata]),
  });
  assert.equal(ok.decision, "allow-validate-only", ok.reasons.join(","));
  assert.equal(ok.requiresOwner, false);
  assert.equal(sys.calls.some((c) => c.includes("--help")), false);

  const missing = await validate(ctx, "script", {
    spec: "fdroid.stage",
    build: "1796450150",
    args: JSON.stringify(["--lock", f.lock, "--repo", f.repo]),
  });
  assert.equal(missing.decision, "fail-closed-block");
  assert.ok(missing.reasons.includes("flag-required:--build-tools"));

  const unknown = await validate(ctx, "script", {
    spec: "fdroid.stage",
    build: "1796450150",
    args: JSON.stringify(["--lock", f.lock, "--build-tools", f.tools, "--repo", f.repo, "--bogus", "1"]),
  });
  assert.equal(unknown.decision, "fail-closed-block");
  assert.ok(unknown.reasons.includes("flag-not-declared:--bogus"));

  const secret = await validate(ctx, "script", {
    spec: "fdroid.stage",
    build: "1796450150",
    args: JSON.stringify(["--lock", f.lock, "--build-tools", f.tools, "--repo", "op://vault/item/field"]),
  });
  assert.equal(secret.decision, "fail-closed-block");
  assert.ok(secret.reasons.includes("key-material-or-vault-reference-in-argument"));
});

test("fdroid.verify is a read-only Function and enforces 64-hex pins and production repo URL", async () => {
  const dir = tmp();
  const f = inputs(dir);
  const sys = fakeSys();
  const ctx = { sys, audit: new Audit(tmp()), repo: REPO_ROOT };

  const asAction = await validate(ctx, "script", {
    spec: "fdroid.verify",
    build: "1796450150",
    args: JSON.stringify(["--repo", f.repo, "--lock", f.lock, "--build-tools", f.tools, "--fingerprint", HEX]),
  });
  assert.equal(asAction.decision, "fail-closed-block");
  assert.ok(asAction.reasons.includes("spec-is-a-function:use function script"));

  const badUrl = scriptFunction(ctx, {
    spec: "fdroid.verify",
    build: "1796450150",
    args: JSON.stringify(["--repo-url", "https://example.invalid/fdroid/repo/", "--lock", f.lock, "--build-tools", f.tools, "--fingerprint", HEX]),
  });
  assert.equal(badUrl.ok, false);
  assert.ok((badUrl.reasons as string[]).includes("value-not-allowed:--repo-url"));

  const badFp = scriptFunction(ctx, {
    spec: "fdroid.verify",
    build: "1796450150",
    args: JSON.stringify(["--repo", f.repo, "--lock", f.lock, "--build-tools", f.tools, "--fingerprint", "NOTHEX"]),
  });
  assert.equal(badFp.ok, false);
  assert.ok((badFp.reasons as string[]).includes("value-not-allowed:--fingerprint"));
  assert.equal(sys.calls.some((c) => c.includes("--help")), false);
});

test("fdroid.prepare-release enforces unused output, 64-hex pins, and safe release tag", async () => {
  const dir = tmp();
  const f = inputs(dir);
  const out = join(dir, "release-out");
  const sys = fakeSys();
  const ctx = { sys, audit: new Audit(tmp()), repo: REPO_ROOT };
  const baseArgs = [
    "--repo", f.repo, "--lock", f.lock, "--build-tools", f.tools, "--target-files", f.target,
    "--fingerprint", HEX, "--target-files-sha256", HEX, "--installer-signer-sha256", HEX,
    "--release-tag", "standard-apps-150", "--output", out,
  ];

  const ok = await validate(ctx, "script", { spec: "fdroid.prepare-release", build: "1796450150", args: JSON.stringify(baseArgs) });
  assert.equal(ok.decision, "allow-validate-only", ok.reasons.join(","));
  assert.equal(ok.requiresOwner, false);

  mkdirSync(out);
  const exists = await validate(ctx, "script", { spec: "fdroid.prepare-release", build: "1796450150", args: JSON.stringify(baseArgs) });
  assert.equal(exists.decision, "fail-closed-block");
  assert.ok(exists.reasons.includes("output-exists:--output"));

  const badTag = await validate(ctx, "script", {
    spec: "fdroid.prepare-release",
    build: "1796450150",
    args: JSON.stringify([...baseArgs.slice(0, -3), "bad/tag", "--output", join(dir, "release-out-2")]),
  });
  assert.equal(badTag.decision, "fail-closed-block");
  assert.ok(badTag.reasons.includes("value-not-allowed:--release-tag"));
  assert.equal(sys.calls.some((c) => c.includes("--help")), false);
});

test("deploy-feed-worker allows fdroid-release.js-only change with workerChange=true", async () => {
  const repo = tmp();
  const gitRun = (...args: string[]) => {
    const r = realSys.run("git", args, { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const put = (rel: string, content: string) => {
    const abs = join(repo, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  gitRun("init", "-b", "main");
  gitRun("config", "user.email", "test.invalid");
  gitRun("config", "user.name", "Test");
  put(PATHS.wrangler, readFileSync(join(REPO_ROOT, PATHS.wrangler), "utf8"));
  put("deploy/ota-feed/src/worker.js", "export default { fetch() { return new Response('ok'); } };\n");
  put("deploy/ota-feed/src/fdroid-release.js", "export const FDROID_RELEASE = null;\n");
  put("deploy/ota-feed/test/fdroid.test.js", "import test from 'node:test'; test('ok', () => {});\n");
  put(PILOT.files[0], JSON.stringify({ "Generic_x86_64/1796450143": [] }, null, 2) + "\n");
  put(PILOT.files[1], "export const INDEXES = {};\n");
  gitRun("add", ".");
  gitRun("commit", "-m", "base");
  const baseRev = gitRun("rev-parse", "HEAD");

  put("deploy/ota-feed/src/fdroid-release.js", 'export const FDROID_RELEASE = { tag: "std-150", files: {} };\n');
  gitRun("add", ".");
  gitRun("commit", "-m", "fdroid-release");
  gitRun("update-ref", "refs/remotes/origin/main", gitRun("rev-parse", "HEAD"));

  const ctx = { sys: fakeSys(), audit: new Audit(tmp()), repo };
  const blocked = await validate(ctx, "deploy-feed-worker", { build: "1796450150", since: baseRev });
  assert.equal(blocked.decision, "fail-closed-block");
  assert.ok(blocked.reasons.some((r) => r.startsWith("deploy-changes-outside-pilot-index:")));

  const allowed = await validate(ctx, "deploy-feed-worker", { build: "1796450150", since: baseRev, workerChange: "true" });
  assert.equal(allowed.decision, "allow-validate-only", allowed.reasons.join(","));
  assert.equal(allowed.requiresOwner, false);
});
