// Cross-check committed Updater release patches against manifest-inputs.sha256, the privapp
// allowlist invariant, the four standalone plain-JVM checks, and manifest.mts <-> Java policy
// interoperability (AWAI-4294 / AWAI-4295 / AWAI-4296 / AWAI-4297 / AWAI-4332).
// Runs in a small temp dir with zero Android checkout and zero device/build-host access.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const PC_AB = path.join(REPO_ROOT, "android/desktop/pc-ab-device");
const PATCHES_DIR = path.join(PC_AB, "patches");
const MANIFEST_INPUTS = path.join(REPO_ROOT, "android/desktop/manifest/manifest-inputs.sha256");
const MANIFEST_SCRIPT = path.join(REPO_ROOT, "android/release-signing/manifest.mts");

const sha256Hex = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

function readReleasePatches(): string[] {
  const src = readFileSync(path.join(PC_AB, "updater-feed.py"), "utf8");
  const match = /RELEASE_PATCHES\s*=\s*\(([\s\S]*?)\)/.exec(src);
  assert.ok(match, "RELEASE_PATCHES tuple not found in updater-feed.py");
  const names = [...match[1].matchAll(/"([^"]+\.patch)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 11, `expected >= 11 release patches, got ${names.length}`);
  return names;
}

function hasJavacAndJava(): boolean {
  return (
    spawnSync("javac", ["-version"], { stdio: "ignore" }).status === 0 &&
    spawnSync("java", ["-version"], { stdio: "ignore" }).status === 0
  );
}

function extractPatchedFiles(dir: string, steps: Array<{ include: string; patch: string }>) {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const step of steps) {
    execFileSync(
      "git",
      ["apply", "--unidiff-zero", `--include=${step.include}`, path.join(PATCHES_DIR, step.patch)],
      { cwd: dir },
    );
  }
}

test("every RELEASE_PATCHES entry and vendor no-downgrade patch is pinned by SHA-256 in manifest-inputs.sha256 (AWAI-4297)", () => {
  const pins = readFileSync(MANIFEST_INPUTS, "utf8");
  const patches = [...readReleasePatches(), "vendor-lineage-no-ota-downgrade.patch"];
  for (const name of patches) {
    const file = path.join(PATCHES_DIR, name);
    assert.ok(existsSync(file), `missing patch file ${name}`);
    const digest = sha256Hex(readFileSync(file));
    assert.ok(
      pins.includes(`${digest}  android/desktop/pc-ab-device/patches/${name}\n`),
      `manifest-inputs.sha256 does not pin ${name} (${digest})`,
    );
  }
});

test("every privileged permission added across RELEASE_PATCHES is explicitly allowlisted (AWAI-4332)", () => {
  const notPrivileged = new Set([
    "android.permission.RECEIVE_BOOT_COMPLETED",
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.WAKE_LOCK",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.FOREGROUND_SERVICE",
  ]);
  const requested = new Set<string>();
  const allowlisted = new Set<string>();
  for (const name of readReleasePatches()) {
    const text = readFileSync(path.join(PATCHES_DIR, name), "utf8");
    for (const line of text.split("\n")) {
      if (!line.startsWith("+") || line.startsWith("+++")) continue;
      for (const m of line.matchAll(/<uses-permission android:name="([^"]+)"/g)) requested.add(m[1]);
      for (const m of line.matchAll(/<permission name="([^"]+)"/g)) allowlisted.add(m[1]);
    }
  }
  assert.ok(requested.has("android.permission.SCHEDULE_EXACT_ALARM"));
  assert.ok(allowlisted.has("android.permission.SCHEDULE_EXACT_ALARM"));
  assert.ok(requested.has("android.permission.READ_PRIVILEGED_PHONE_STATE"));
  assert.ok(allowlisted.has("android.permission.READ_PRIVILEGED_PHONE_STATE"));
  for (const name of ["updater-policy-minimum-build.patch", "updater-direct-boot-storage.patch"]) {
    const text = readFileSync(path.join(PATCHES_DIR, name), "utf8");
    const addedPerms = text.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++") && l.includes("<uses-permission"));
    assert.deepEqual(addedPerms, [], `${name} must not add any <uses-permission>`);
  }
  const missing = [...requested].filter((p) => !notPrivileged.has(p) && !allowlisted.has(p));
  assert.deepEqual(missing, []);
});

test("RELEASE_PATCHES keep WorkManager on CE storage and directBootAware limited to BootReport (AWAI-4296)", () => {
  const patches = readReleasePatches();
  const directBootComponents: string[] = [];
  for (const name of patches) {
    const text = readFileSync(path.join(PATCHES_DIR, name), "utf8");
    const added = text.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1));
    assert.ok(
      !added.some((l) => l.includes('android:defaultToDeviceProtectedStorage="true"')),
      `${name} must not set defaultToDeviceProtectedStorage="true" (breaks WorkManager)`,
    );
    assert.ok(
      !added.some((l) => l.includes("InitializationProvider") || l.includes("androidx.work.impl.")),
      `${name} must not override Startup/WorkManager manifest components`,
    );
    const dbaLines = added.filter((l) => l.includes('android:directBootAware="true"'));
    if (dbaLines.length > 0) directBootComponents.push(`${name}:${dbaLines.length}`);
  }
  assert.deepEqual(directBootComponents, ["updater-boot-report.patch:2"]);
  const dbPatch = readFileSync(path.join(PATCHES_DIR, "updater-direct-boot-storage.patch"), "utf8");
  const dbAdded = dbPatch.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");
  assert.ok(!dbAdded.includes("WorkManager.getInstance"), "DirectBootStorage must not initialize WorkManager");
  assert.ok(dbAdded.includes("Configuration.Provider"), "UpdaterApplication must implement Configuration.Provider");
  assert.ok(dbAdded.includes('android:versionCode="2"'), "Updater manifest must bump versionCode to 2");
});

test("all five standalone plain-JVM Updater checks compile and pass directly from committed patches", (t) => {
  assert.ok(hasJavacAndJava(), "javac/java required for standalone Updater JVM checks");
  const work = mkdtempSync(path.join(tmpdir(), "awai-updater-jvm-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const policyJava = "app/src/main/java/org/lineageos/updater/controller/PcPackagePolicy.java";
  const resumeJava = "app/src/main/java/org/lineageos/updater/controller/AbResumePolicy.java";
  const verifierJava = "app/src/main/java/org/lineageos/updater/misc/ReleaseManifestVerifier.java";
  const rebootJava = "app/src/main/java/org/lineageos/updater/controller/RebootSchedule.java";
  const directBootJava = "app/src/main/java/org/lineageos/updater/misc/DirectBootPolicy.java";

  extractPatchedFiles(work, [
    { include: policyJava, patch: "updater-pc-maintenance.patch" },
    { include: policyJava, patch: "updater-generic-auto-maintenance.patch" },
    { include: resumeJava, patch: "updater-ab-auto-resume.patch" },
    { include: verifierJava, patch: "updater-signed-release-manifest.patch" },
    { include: verifierJava, patch: "updater-restart-deadline.patch" },
    { include: verifierJava, patch: "updater-policy-minimum-build.patch" },
    { include: rebootJava, patch: "updater-restart-deadline.patch" },
    { include: directBootJava, patch: "updater-direct-boot-storage.patch" },
  ]);

  const out = path.join(work, "classes");
  mkdirSync(out, { recursive: true });
  const suites = [
    {
      sources: [path.join(work, policyJava), path.join(REPO_ROOT, "deploy/ota-feed/test/PcPackagePolicyTest.java")],
      mainClass: "org.lineageos.updater.controller.PcPackagePolicyTest",
    },
    {
      sources: [path.join(work, resumeJava), path.join(PC_AB, "updater-checks/AbResumePolicyCheck.java")],
      mainClass: "org.lineageos.updater.controller.AbResumePolicyCheck",
    },
    {
      sources: [path.join(work, verifierJava), path.join(PC_AB, "updater-checks/ReleaseManifestVerifierCheck.java")],
      mainClass: "org.lineageos.updater.misc.ReleaseManifestVerifierCheck",
    },
    {
      sources: [path.join(work, rebootJava), path.join(PC_AB, "updater-checks/RebootScheduleCheck.java")],
      mainClass: "org.lineageos.updater.controller.RebootScheduleCheck",
    },
    {
      sources: [path.join(work, directBootJava), path.join(PC_AB, "updater-checks/DirectBootPolicyCheck.java")],
      mainClass: "org.lineageos.updater.misc.DirectBootPolicyCheck",
    },
  ];
  for (const suite of suites) {
    execFileSync("javac", ["-d", out, ...suite.sources], { stdio: "pipe" });
    const run = spawnSync("java", ["-cp", out, suite.mainClass], { encoding: "utf8" });
    assert.equal(run.status, 0, `${suite.mainClass} failed:\n${run.stdout}\n${run.stderr}`);
  }
});

test("manifest.mts and ReleaseManifestVerifier/RebootSchedule agree on signed policy fields and rejections (AWAI-4294/4295)", (t) => {
  assert.ok(hasJavacAndJava(), "javac/java required for cross-language policy interop check");
  const work = mkdtempSync(path.join(tmpdir(), "awai-policy-interop-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const verifierJava = "app/src/main/java/org/lineageos/updater/misc/ReleaseManifestVerifier.java";
  const rebootJava = "app/src/main/java/org/lineageos/updater/controller/RebootSchedule.java";
  extractPatchedFiles(work, [
    { include: verifierJava, patch: "updater-signed-release-manifest.patch" },
    { include: verifierJava, patch: "updater-restart-deadline.patch" },
    { include: verifierJava, patch: "updater-policy-minimum-build.patch" },
    { include: rebootJava, patch: "updater-restart-deadline.patch" },
  ]);

  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const rawPub = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  const pubPath = path.join(work, "key.pub");
  writeFileSync(pubPath, rawPub);
  const revision = "c".repeat(40);
  const otaBytes = Buffer.from("interop-ota-bytes");
  const otaSha = sha256Hex(otaBytes);
  const otaName = `${otaSha}.zip`;
  const otaPath = path.join(work, otaName);
  writeFileSync(otaPath, otaBytes);

  const makeSigned = (label: string, policy: Record<string, unknown>) => {
    const policyPath = path.join(work, `${label}-policy.json`);
    const manifestPath = path.join(work, `${label}-manifest.json`);
    const sigPath = path.join(work, `${label}-manifest.sig`);
    writeFileSync(policyPath, JSON.stringify(policy));
    const made = spawnSync(process.execPath, [MANIFEST_SCRIPT, "make-ota", otaPath, revision, manifestPath, policyPath], {
      encoding: "utf8",
    });
    assert.equal(made.status, 0, made.stderr);
    const bytes = readFileSync(manifestPath);
    const sigB64 = sign(null, bytes, privateKey).toString("base64");
    writeFileSync(sigPath, sigB64);
    const ver = spawnSync(process.execPath, [MANIFEST_SCRIPT, "verify-ota", manifestPath, sigPath, pubPath], {
      encoding: "utf8",
    });
    assert.equal(ver.status, 0, ver.stderr);
    return {
      bytes,
      manifestB64: bytes.toString("base64"),
      sigB64,
      tsPolicy: JSON.parse(ver.stdout).policy as Record<string, unknown>,
    };
  };

  const mandatory = makeSigned("mandatory", {
    minimumBuild: "1796450140",
    deadline: "2027-01-31T00:00:00Z",
    mandatory: true,
  });
  assert.deepEqual(mandatory.tsPolicy, {
    minimumBuild: "1796450140",
    deadline: "2027-01-31T00:00:00Z",
    mandatory: true,
    deferHours: 72,
  });

  const custom = makeSigned("custom", { minimumBuild: "1796450140", deferHours: 48 });
  assert.deepEqual(custom.tsPolicy, {
    minimumBuild: "1796450140",
    deferHours: 48,
  });

  const tamperedManifest = Buffer.from(mandatory.bytes.toString("utf8").replace("1796450140", "1796450139"));
  const tamperedPath = path.join(work, "tampered.json");
  writeFileSync(tamperedPath, tamperedManifest);
  const tsTampered = spawnSync(
    process.execPath,
    [MANIFEST_SCRIPT, "verify-ota", tamperedPath, path.join(work, "mandatory-manifest.sig"), pubPath],
    { encoding: "utf8" },
  );
  assert.notEqual(tsTampered.status, 0);

  const malformed = Buffer.from(JSON.stringify({ ...JSON.parse(mandatory.bytes.toString("utf8")), policy: { minimumBuild: "bad" } }));
  const malformedSig = sign(null, malformed, privateKey).toString("base64");
  const malformedPath = path.join(work, "malformed.json");
  const malformedSigPath = path.join(work, "malformed.sig");
  writeFileSync(malformedPath, malformed);
  writeFileSync(malformedSigPath, malformedSig);
  const tsMalformed = spawnSync(
    process.execPath,
    [MANIFEST_SCRIPT, "verify-ota", malformedPath, malformedSigPath, pubPath],
    { encoding: "utf8" },
  );
  assert.notEqual(tsMalformed.status, 0);

  const driverPath = path.join(work, "PolicyInteropDriver.java");
  writeFileSync(
    driverPath,
    `package org.lineageos.updater.misc;
import java.time.Instant;
import java.util.Map;
import org.lineageos.updater.controller.RebootSchedule;
public final class PolicyInteropDriver {
    public static void main(String[] args) {
        Map<String, String> keys = Map.of("release-2026-12", args[0]);
        String name = args[1];
        String sha = args[2];
        long size = Long.parseLong(args[3]);
        ReleaseManifestVerifier.Result m1 = ReleaseManifestVerifier.verify(args[4], args[5], name, sha, size, keys);
        if (!m1.verified || m1.policy == null) throw new AssertionError("mandatory failed: " + m1.reason);
        if (!"1796450140".equals(m1.policy.minimumBuild) || !"2027-01-31T00:00:00Z".equals(m1.policy.deadline)
                || !m1.policy.mandatory || m1.policy.deferHours == null || m1.policy.deferHours != 72) {
            throw new AssertionError("mandatory policy mismatch");
        }
        ReleaseManifestVerifier.Result m2 = ReleaseManifestVerifier.verify(args[6], args[7], name, sha, size, keys);
        if (!m2.verified || m2.policy == null) throw new AssertionError("custom failed: " + m2.reason);
        if (!"1796450140".equals(m2.policy.minimumBuild) || m2.policy.mandatory
                || m2.policy.deferHours == null || m2.policy.deferHours != 48) {
            throw new AssertionError("custom policy mismatch");
        }
        long ready = Instant.parse("2027-01-30T12:00:00Z").toEpochMilli();
        long warning = 15 * RebootSchedule.MINUTE;
        long d1 = RebootSchedule.deadline(ready, m1.policy.mandatory, m1.policy.deferHours, m1.policy.deadlineMillis(), 168, 72, warning);
        if (d1 != Instant.parse("2027-01-31T00:00:00Z").toEpochMilli()) {
            throw new AssertionError("earlier signed deadline did not win: " + d1);
        }
        long d2 = RebootSchedule.deadline(ready, m2.policy.mandatory, m2.policy.deferHours, m2.policy.deadlineMillis(), 168, 72, warning);
        if (d2 != ready + 48 * RebootSchedule.HOUR) {
            throw new AssertionError("custom deferHours not honored: " + d2);
        }
        if (!m2.policy.isRequiredFor("1796450139") || m2.policy.isRequiredFor("1796450140")) {
            throw new AssertionError("minimumBuild isRequiredFor mismatch");
        }
        long dMin = RebootSchedule.deadline(ready, m2.policy.isRequiredFor("1796450139"), null, 0L, 168, 72, warning);
        if (dMin != ready + 72 * RebootSchedule.HOUR) {
            throw new AssertionError("minimumBuild did not select 72h window: " + dMin);
        }
        if (ReleaseManifestVerifier.verify(args[8], args[5], name, sha, size, keys).verified) {
            throw new AssertionError("tampered manifest accepted");
        }
        if (ReleaseManifestVerifier.verify(args[4], args[5], name, sha, size + 1, keys).verified) {
            throw new AssertionError("mismatched size accepted");
        }
        if (ReleaseManifestVerifier.verify(args[4], args[5], name, "0".repeat(64), size, keys).verified) {
            throw new AssertionError("mismatched sha accepted");
        }
        if (ReleaseManifestVerifier.verify(args[9], args[10], name, sha, size, keys).verified) {
            throw new AssertionError("malformed policy accepted");
        }
        System.out.println("INTEROP_OK");
    }
}
`,
  );

  const out = path.join(work, "classes");
  mkdirSync(out, { recursive: true });
  execFileSync("javac", ["-d", out, path.join(work, verifierJava), path.join(work, rebootJava), driverPath], {
    stdio: "pipe",
  });
  const run = spawnSync(
    "java",
    [
      "-cp", out, "org.lineageos.updater.misc.PolicyInteropDriver",
      rawPub, otaName, otaSha, String(otaBytes.length),
      mandatory.manifestB64, mandatory.sigB64,
      custom.manifestB64, custom.sigB64,
      tamperedManifest.toString("base64"),
      malformed.toString("base64"), malformedSig,
    ],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /INTEROP_OK/);
});
