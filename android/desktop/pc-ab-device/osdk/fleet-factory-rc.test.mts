import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  EXPECTED_BOOT_BYTES,
  FLEET_FACTORY_PARTITIONS,
  FORBIDDEN_609D34_GBL_SHA256,
  RC147_COMPOSITION_INPUTS,
  RC148_COMPOSITION_INPUTS,
  RC149_COMPOSITION_INPUTS,
  renderFleetAutorun,
  resolveFleetUrls,
  validateCompositionManifest,
  verifyFleetInstallerPayload,
  type FleetConfig,
} from "./fleet-factory-rc.mts";

const FLEET_JSON_PATH = fileURLToPath(
  new URL("../devices/fleets/7735hs-fleet-rc147.json", import.meta.url),
);

function loadFleet(): FleetConfig {
  return JSON.parse(readFileSync(FLEET_JSON_PATH, "utf8")) as FleetConfig;
}

test("7735hs-fleet-rc147 renders valid BusyBox script passing all fail-closed checks", () => {
  const fleet = loadFleet();
  const autorunText = renderFleetAutorun(fleet);
  const res = verifyFleetInstallerPayload({
    fleet,
    autorunText,
    composition: RC147_COMPOSITION_INPUTS,
  });
  assert.deepEqual(res, { ok: true, errors: [] });

  // Syntax check via POSIX sh -n
  const dir = mkdtempSync(path.join(tmpdir(), "awai-rc147-"));
  const p = path.join(dir, "autorun.sh");
  writeFileSync(p, autorunText);
  execFileSync("/bin/sh", ["-n", p]);

  // Verify boot_a/boot_b (p9/p10) are modeled in canonical 14-partition table.
  assert.equal(FLEET_FACTORY_PARTITIONS.length, 14);
  assert.deepEqual(
    FLEET_FACTORY_PARTITIONS.filter((x) => x.number === 9 || x.number === 10).map((x) => [x.number, x.name, x.firstLba]),
    [
      [9, "boot_a", 26_349_568],
      [10, "boot_b", 26_611_712],
    ],
  );
});

test("validateCompositionManifest refuses 609d34 GBL and missing/bad boot_a/b", () => {
  assert.deepEqual(validateCompositionManifest(RC147_COMPOSITION_INPUTS), []);

  const wrongGbl = validateCompositionManifest({
    ...RC147_COMPOSITION_INPUTS,
    gblSha256: FORBIDDEN_609D34_GBL_SHA256,
  });
  assert.ok(wrongGbl.some((e) => e.includes("forbidden 609d34")));

  const badBootHash = validateCompositionManifest({
    ...RC147_COMPOSITION_INPUTS,
    bootSha256: "deadbeef",
  });
  assert.ok(badBootHash.some((e) => e.includes("bootSha256")));

  const badBootSize = validateCompositionManifest({
    ...RC147_COMPOSITION_INPUTS,
    bootBytes: EXPECTED_BOOT_BYTES - 512,
  });
  assert.ok(badBootSize.some((e) => e.includes("bootBytes")));
});

test("verifyFleetInstallerPayload fails closed on missing guards, server execution, baked unit IDs, and hash drift", () => {
  const fleet = loadFleet();
  const base = renderFleetAutorun(fleet);

  const noCpuGuard = verifyFleetInstallerPayload({
    fleet,
    autorunText: base.replace('CPU_MODEL_MISMATCH', "OTHER"),
    composition: RC147_COMPOSITION_INPUTS,
  });
  assert.equal(noCpuGuard.ok, false);
  assert.ok(noCpuGuard.errors.some((e) => e.includes("CPU mismatch refusal")));

  const noWipeGuard = verifyFleetInstallerPayload({
    fleet,
    autorunText: base.replace("EXISTING_DATA_NOT_WRITTEN", "SKIPPED"),
    composition: RC147_COMPOSITION_INPUTS,
  });
  assert.equal(noWipeGuard.ok, false);
  assert.ok(noWipeGuard.errors.some((e) => e.includes("foreign disk refusal")));

  // AWAI-4332: an installer that leaves /data at 16 GiB, or moves it before the readback, is refused.
  const move = "\nrelocate_userdata\n";
  for (const text of [base.replace(move, "\n"), base.replace(move, "\n").replace("\nreport readback-verified\n", `${move}report readback-verified\n`)]) {
    const noMove = verifyFleetInstallerPayload({ fleet, autorunText: text, composition: RC147_COMPOSITION_INPUTS });
    assert.deepEqual(noMove.errors, ["missing the move of userdata to the rest of the disk"]);
  }

  const sourcesPlan = verifyFleetInstallerPayload({
    fleet,
    autorunText: `${base}\n. /run/plan\n`,
    composition: RC147_COMPOSITION_INPUTS,
  });
  assert.equal(sourcesPlan.ok, false);
  assert.ok(sourcesPlan.errors.some((e) => e.includes("sources /run/plan")));

  const bakedMac = verifyFleetInstallerPayload({
    fleet,
    autorunText: `${base}\necho 0c:47:a9:60:9d:33\n`,
    composition: RC147_COMPOSITION_INPUTS,
  });
  assert.equal(bakedMac.ok, false);
  assert.ok(bakedMac.errors.some((e) => e.includes("hardcoded MAC")));

  const bakedUuid = verifyFleetInstallerPayload({
    fleet,
    autorunText: `${base}\necho C918AE26-AFDD-61FE-9693-0C47A9609D34\n`,
    composition: RC147_COMPOSITION_INPUTS,
  });
  assert.equal(bakedUuid.ok, false);
  assert.ok(bakedUuid.errors.some((e) => e.includes("hardcoded SMBIOS UUID")));

  const hashDrift = verifyFleetInstallerPayload({
    fleet: { ...fleet, image: { ...fleet.image, zstSha256: "f".repeat(64) } },
    autorunText: base,
    composition: RC147_COMPOSITION_INPUTS,
  });
  assert.equal(hashDrift.ok, false);
  assert.ok(hashDrift.errors.some((e) => e.includes("zstSha256")));
});

test("CLI render and verify round-trip cleanly", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "awai-rc147-cli-"));
  const out = path.join(dir, "autorun.sh");
  const cli = fileURLToPath(new URL("./fleet-factory-rc.mts", import.meta.url));
  execFileSync(process.execPath, [cli, "render", "--fleet", FLEET_JSON_PATH, "--out", out]);
  const verifyOut = execFileSync(process.execPath, [cli, "verify", "--fleet", FLEET_JSON_PATH, "--autorun", out], {
    encoding: "utf8",
  });
  assert.equal(JSON.parse(verifyOut).ok, true);
  assert.match(readFileSync(out, "utf8"), /AWAI_FACTORY_WRITTEN/);
});

test("7735hs-fleet-rc148 renders valid BusyBox script passing all fail-closed checks (AWAI-4683)", () => {
  const rc148Path = fileURLToPath(
    new URL("../devices/fleets/7735hs-fleet-rc148.json", import.meta.url),
  );
  const fleet = JSON.parse(readFileSync(rc148Path, "utf8")) as FleetConfig;
  const autorunText = renderFleetAutorun(fleet);
  const res = verifyFleetInstallerPayload({
    fleet,
    autorunText,
    composition: RC148_COMPOSITION_INPUTS,
  });
  assert.deepEqual(res, { ok: true, errors: [] });
  assert.deepEqual(validateCompositionManifest(RC148_COMPOSITION_INPUTS), []);
  const dir = mkdtempSync(path.join(tmpdir(), "awai-rc148-"));
  const p = path.join(dir, "autorun.sh");
  writeFileSync(p, autorunText);
  execFileSync("/bin/sh", ["-n", p]);
});

test("7735hs-fleet-rc149 synthesizes URL from lanPool.network and passes all fail-closed checks (AWAI-4683)", () => {
  const rc149Path = fileURLToPath(
    new URL("../devices/fleets/7735hs-fleet-rc149.json", import.meta.url),
  );
  const fleet = JSON.parse(readFileSync(rc149Path, "utf8")) as FleetConfig;
  const { server, imageUrl } = resolveFleetUrls(fleet);
  assert.equal(server, `http://${fleet.lanPool.network}22:8777`);
  assert.equal(imageUrl, `${server}/Awai-7735HS-1796450149-Factory-RC.raw.zst`);
  const autorunText = renderFleetAutorun(fleet);
  const res = verifyFleetInstallerPayload({
    fleet,
    autorunText,
    composition: RC149_COMPOSITION_INPUTS,
  });
  assert.deepEqual(res, { ok: true, errors: [] });
  assert.deepEqual(validateCompositionManifest(RC149_COMPOSITION_INPUTS), []);
  const dir = mkdtempSync(path.join(tmpdir(), "awai-rc149-"));
  const p = path.join(dir, "autorun.sh");
  writeFileSync(p, autorunText);
  execFileSync("/bin/sh", ["-n", p]);
});
