import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TAURI_APPS } from "./app-build-actions.mts";
import { BUILD_ACTIONS } from "./build-ops.mts";
import { AWAI_5001_DEVICE_LIST_DECISION } from "./murakumo-net-devices-decision.mts";
import { computeInputsDigest, computeTotals } from "./shipping-agent-ops-decisions.mts";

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
  for (const refusal of ["the APK is signed", "the APK is debuggable", "not of the stated commit", "a folder of the build host is named in", "unexpected package or version"]) assert.ok(impl.step.includes(refusal), refusal);
});

test("an app with a release script is built by it, for the processors of the table, and its checks come back", () => {
  const { release, abis } = TAURI_APPS.itonami;
  assert.deepEqual(abis, ["arm64-v8a", "x86_64"]);
  assert.match(release!.script, /^scripts\/[a-z-]+\.mts$/);
  assert.ok(Object.entries(TAURI_APPS).every(([app, spec]) => app === "itonami" || (!spec.release && spec.abis.length === 2)));
  const { input } = spec.impl as unknown as { input: (p: Record<string, string>) => Record<string, unknown> };
  assert.throws(() => input({ app: "itonami", commit: "0".repeat(40), versionCode: "1", work: "/w", out: "/o", jobs: "8" }), "a commit that is not in the clone");
  for (const part of ['"--commit", a["commit"]', '"checks": checks', "did not check this APK", '"privateListsChecked"', '.record"']) assert.ok(impl.step.includes(part), part);
});

test("git archive writes the commit ID where the step reads it", () => {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const tar = execFileSync("git", ["archive", "--format=tar.gz", commit, "package.json"], { maxBuffer: 1 << 26 });
  const read = spawnSync("python3", ["-I", "-c", "import io,sys,tarfile; print(tarfile.open(fileobj=io.BytesIO(sys.stdin.buffer.read())).pax_headers['comment'])"], { input: tar, encoding: "utf8" });
  assert.equal(read.stdout.trim(), commit, read.stderr);
});

test("the pinned engine of Murakumo comes from an earlier APK, and only there", () => {
  const { input } = spec.impl as unknown as { input: (p: Record<string, string>) => Record<string, unknown> };
  const p = { commit: "0".repeat(40), versionCode: "1", work: "/w", out: "/o", jobs: "8" };
  assert.throws(() => input({ ...p, app: "murakumo" }), /engineApk is needed/);
  assert.throws(() => input({ ...p, app: "drive", engineApk: "/x.apk" }), /for murakumo only/);
});

test("the decision on the device list of Murakumo Net recomputes", () => {
  const d = AWAI_5001_DEVICE_LIST_DECISION, totals = computeTotals(d.input);
  assert.equal(computeInputsDigest(d.input), d.expectedInputsDigest);
  assert.deepEqual(totals, d.expectedTotals);
  assert.equal(Object.entries(totals).sort((a, b) => b[1] - a[1])[0][0], d.expectedWinner);
});

test("Murakumo is built for the inference broker whose certificate is in the repository", () => {
  const cert = new X509Certificate(readFileSync(new URL("../../../release-signing/delegated/inference-broker-apk.x509.pem", import.meta.url)));
  assert.equal(TAURI_APPS.murakumo.env.AWAI_BROKER_SIGNER_SHA256, cert.fingerprint256.replaceAll(":", "").toLowerCase());
});

test("every folder that the Gradle files of the Murakumo apps name is in what git archive packs", () => {
  for (const app of ["murakumo", "murakumo-net"]) {
    const { directory, paths } = TAURI_APPS[app];
    const gradle = readFileSync(new URL(`../../../../${directory}/src-tauri/gen/android/app/build.gradle.kts`, import.meta.url), "utf8");
    const outside = [...gradle.matchAll(/"(?:\.\.\/){6}([\w./-]+)"/g)].map((m) => m[1]);
    for (const name of outside) assert.ok(paths.some((path) => name === path || name.startsWith(`${path}/`) || path.startsWith(`${name}/`)), `${app}: ${name}`);
  }
});
