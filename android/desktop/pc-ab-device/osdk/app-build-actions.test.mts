import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";
import { TAURI_APPS } from "./app-build-actions.mts";
import { BUILD_ACTIONS } from "./build-ops.mts";

const spec = BUILD_ACTIONS["build-tauri-apk"];
const impl = spec.impl as unknown as { user: string; step: string };

test("an app is built from a full commit ID of a repository of the table", () => {
  assert.ok(spec.params.commit.re.test("a".repeat(40)) && !spec.params.commit.re.test("main") && !spec.params.commit.re.test("a".repeat(8)));
  assert.ok(Object.keys(TAURI_APPS).every((app) => spec.params.app.re.test(app)) && !spec.params.app.re.test("drive;id"));
  for (const { repository } of Object.values(TAURI_APPS)) assert.match(repository, /^(network-awai|cloud-itonami)\/[a-z0-9-]+$/);
  assert.equal(TAURI_APPS.drive.env.AWAI_PACKAGE_ROLE, "legacy");
});

test("the step compiles, runs without root, and refuses a signed or debuggable APK and a source of another commit", () => {
  assert.equal(impl.user, "gad");
  const compiled = spawnSync("python3", ["-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: impl.step, encoding: "utf8" });
  assert.equal(compiled.status, 0, compiled.stderr);
  for (const refusal of ["the APK is signed", "the APK is debuggable", "not of the stated commit", "unexpected package or version", "a folder of the build host is named in"]) assert.ok(impl.step.includes(refusal), refusal);
});

test("git archive writes the commit ID where the step reads it", () => {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const tar = execFileSync("git", ["archive", "--format=tar.gz", commit, "package.json"], { maxBuffer: 1 << 26 });
  const read = spawnSync("python3", ["-I", "-c", "import io,sys,tarfile; print(tarfile.open(fileobj=io.BytesIO(sys.stdin.buffer.read())).pax_headers['comment'])"], { input: tar, encoding: "utf8" });
  assert.equal(read.stdout.trim(), commit, read.stderr);
});

test("the pinned engine of Murakumo comes from an earlier APK, and only there", () => {
  const input = (spec.impl as unknown as { input: (p: Record<string, string>) => Record<string, unknown> }).input;
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const p = { commit: head, versionCode: "1", work: "/w", out: "/o", jobs: "8", abis: "arm64-v8a,x86_64" };
  assert.throws(() => input({ ...p, app: "murakumo" }), /engineApk is needed/);
  assert.throws(() => input({ ...p, app: "drive", engineApk: "/x.apk" }), /for Murakumo only/);
});
