import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  EXPECTED_BOOT_BYTES,
  EXPECTED_SEED_BYTES,
  EXPECTED_VBMETA_BYTES,
  EXPECTED_VENDOR_BOOT_BYTES,
  UNIT_609D34_TARGET,
  renderRecoveryManifest,
  renderRootInstallScript,
  validateManifestInput,
  verifyRecoveryPayload,
  type RecoveryManifestInput,
} from "./esp-preserving-recovery.mts";

const SAMPLE_147: RecoveryManifestInput = {
  build: "1796450147",
  superZstHash: "a".repeat(64),
  superRawHash: "b".repeat(64),
  bootHash: "0323e894feacf8807ef470c4b8ff9c3d6e1c1d22fb8cac5834c6d1fd7b90a26a",
  bootBytes: EXPECTED_BOOT_BYTES,
  vendorBootHash: "8104466390c863808fdd836ba1bca9b238509c2487e88b644219e1a4534f929e",
  vendorBootBytes: EXPECTED_VENDOR_BOOT_BYTES,
  vbmetaHash: "b746cfbbef5d5d22f6f1d03ebcc3dfdfbcf6b31feb7415326f2671866fd8af56",
  vbmetaBytes: EXPECTED_VBMETA_BYTES,
  metadataZstHash: "d370bd51e033d2b4f99813e3e29842e142716c01893f633f9dcebeddbdef230c",
  metadataRawHash: "29c8c26671f01c9a1c16241e1fca05f903245939f9467782b9de6df20c3e6636",
  userdataZstHash: "ad3ac0cc5410c8b6c1a9f8d813db6207712c8a2c4f527ce2f6d5dfc1f9315087",
  userdataRawHash: "ca2d5cc3be14c209cf19ee34c62baff785c265e6e2e683aa92f19e15fb3ca384",
  seedHash: "feb31fc68b9c2fd6469e910fa592ef6fb728b5f2357d57f0a7a19e0be55eeda9",
  seedBytes: EXPECTED_SEED_BYTES,
};

test("renders valid 1796450147 ESP-preserving manifest and syntactically valid BusyBox script", () => {
  const manifestText = renderRecoveryManifest(SAMPLE_147);
  const scriptText = renderRootInstallScript(UNIT_609D34_TARGET);
  const res = verifyRecoveryPayload({ manifestText, scriptText, target: UNIT_609D34_TARGET, expectedHashes: SAMPLE_147 });
  assert.deepEqual(res, { ok: true, errors: [] });

  // Syntax check via POSIX sh -n
  const dir = mkdtempSync(path.join(tmpdir(), "awai-rec-"));
  const scriptPath = path.join(dir, "root-install-nvme.sh");
  writeFileSync(scriptPath, scriptText);
  execFileSync("/bin/sh", ["-n", scriptPath]);

  // Confirm preserved partitions 1, 4, 6 are never listed in part checks
  assert.ok(!scriptText.includes("part 1 EFI"));
  assert.ok(!scriptText.includes("part 4 persist"));
  assert.ok(!scriptText.includes("part 6 firmware"));
});

test("validateManifestInput rejects bad SHA-256, build, and partition byte sizes", () => {
  assert.deepEqual(validateManifestInput(SAMPLE_147), []);
  assert.match(validateManifestInput({ ...SAMPLE_147, build: "abc" }).join("\n"), /invalid build/);
  assert.match(validateManifestInput({ ...SAMPLE_147, bootHash: "deadbeef" }).join("\n"), /invalid sha256 for bootHash/);
  assert.match(validateManifestInput({ ...SAMPLE_147, bootBytes: 4096 }).join("\n"), /bootBytes/);
  assert.match(validateManifestInput({ ...SAMPLE_147, vbmetaBytes: 4096 }).join("\n"), /vbmetaBytes/);
  assert.match(validateManifestInput({ ...SAMPLE_147, seedBytes: 512 }).join("\n"), /seedBytes/);
});

test("verifyRecoveryPayload fails closed on ESP writes, GPT mutations, TPM access, identity drift, hash drift, and missing boot_a/b readback", () => {
  const manifestText = renderRecoveryManifest(SAMPLE_147);
  const scriptText = renderRootInstallScript(UNIT_609D34_TARGET);

  const espWrite = verifyRecoveryPayload({
    manifestText,
    scriptText: `${scriptText}\ndd if=/x of="\${disk}p1" bs=4M\n`,
    target: UNIT_609D34_TARGET,
    expectedHashes: SAMPLE_147,
  });
  assert.equal(espWrite.ok, false);
  assert.ok(espWrite.errors.some((e) => e.includes("p1 EFI")));

  const sgdiskMut = verifyRecoveryPayload({
    manifestText,
    scriptText: `${scriptText}\nsgdisk -d 13 "$disk"\n`,
    target: UNIT_609D34_TARGET,
    expectedHashes: SAMPLE_147,
  });
  assert.equal(sgdiskMut.ok, false);
  assert.ok(sgdiskMut.errors.some((e) => e.includes("sgdisk mutation")));

  const tpmTouch = verifyRecoveryPayload({
    manifestText,
    scriptText: `${scriptText}\ntpm2_nvwrite 0x01500028\n`,
    target: UNIT_609D34_TARGET,
    expectedHashes: SAMPLE_147,
  });
  assert.equal(tpmTouch.ok, false);
  assert.ok(tpmTouch.errors.some((e) => e.includes("tpm2_")));

  const wrongUuid = verifyRecoveryPayload({
    manifestText,
    scriptText: scriptText.replace(UNIT_609D34_TARGET.smbiosUuid, "E17C4588-8669-66FC-1CAF-0C47A9609D20"),
    target: UNIT_609D34_TARGET,
    expectedHashes: SAMPLE_147,
  });
  assert.equal(wrongUuid.ok, false);
  assert.ok(wrongUuid.errors.some((e) => e.includes("SMBIOS UUID")));

  const wrongWwid = verifyRecoveryPayload({
    manifestText,
    scriptText: scriptText.replace("eui.541d61c0310e2930", "eui.0000000000000000"),
    target: UNIT_609D34_TARGET,
    expectedHashes: SAMPLE_147,
  });
  assert.equal(wrongWwid.ok, false);
  assert.ok(wrongWwid.errors.some((e) => e.includes("NVMe WWID")));

  const missingBootLoop = verifyRecoveryPayload({
    manifestText,
    scriptText: scriptText.replace(/for slot in 9 10; do[\s\S]*?done\n/, ""),
    target: UNIT_609D34_TARGET,
    expectedHashes: SAMPLE_147,
  });
  assert.equal(missingBootLoop.ok, false);
  assert.ok(missingBootLoop.errors.some((e) => e.includes("p9/p10 boot loop")));

  const badManifest = verifyRecoveryPayload({
    manifestText: manifestText.replace(SAMPLE_147.vbmetaHash, "f".repeat(64)),
    scriptText,
    target: UNIT_609D34_TARGET,
    expectedHashes: SAMPLE_147,
  });
  assert.equal(badManifest.ok, false);
  assert.ok(badManifest.errors.some((e) => e.includes("vbmeta_hash")));
});

test("CLI render and verify round-trip cleanly", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "awai-rec-cli-"));
  const inFile = path.join(dir, "manifest.json");
  const outDir = path.join(dir, "out");
  writeFileSync(inFile, JSON.stringify(SAMPLE_147, null, 2));
  const scriptCli = fileURLToPath(new URL("./esp-preserving-recovery.mts", import.meta.url));
  execFileSync(process.execPath, [scriptCli, "render", "--manifest-json", inFile, "--out-dir", outDir]);
  const verifyOut = execFileSync(process.execPath, [
    scriptCli,
    "verify",
    "--manifest",
    path.join(outDir, "recovery-manifest"),
    "--script",
    path.join(outDir, "root-install-nvme.sh"),
    "--expected-json",
    inFile,
  ], { encoding: "utf8" });
  assert.equal(JSON.parse(verifyOut).ok, true);
  assert.match(readFileSync(path.join(outDir, "recovery-manifest"), "utf8"), /build=1796450147/);
});
