import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { SOURCE_PATCH_PROFILES } from "./fleet-builders.mts";
import { STANDARD_APPS } from "./maturity.mts";
import { loadProducts, productErrors, type Products } from "./products.mts";
import { loadShipProfile } from "./ship-os.mts";

const here = (f: string) => new URL(f, import.meta.url);
const root = here("../../../../");

test("each target names a ship profile of its own that resolves against the common bar", () => {
  for (const target of loadProducts().targets) {
    const profile = loadShipProfile(here(target.shipProfile));
    assert.equal(profile.targetId, target.id);
  }
});

test("the ship criterion standard-apps asks for exactly the apps marked in products.json", () => {
  const common = JSON.parse(readFileSync(here("ship-common.json"), "utf8")) as { criteria: { id: string; probe: string }[] };
  const probe = common.criteria.find((c) => c.id === "standard-apps")!.probe;
  const wanted = /AwaiStandard\{([^}]+)\}/.exec(probe)![1].split(",").map((n) => `AwaiStandard${n}`).sort();
  assert.deepEqual(loadProducts().apps.filter((a) => a.shipCriterion).map((a) => a.module).sort(), wanted);
});

test("the unit probe asks for the same apps as before the shared list", () => {
  assert.deepEqual(STANDARD_APPS, {
    "network.awai.murakumo": "AwaiStandardMurakumo.apk",
    "network.itonami.app": "AwaiStandardItonami.apk",
    "network.awai.gaka": "AwaiStandardGaka.apk",
    "network.itonami.dougaka": "AwaiStandardDougaka.apk",
    "network.awai.hozon": "AwaiStandardHozon.apk",
    "network.awai.drive": "AwaiStandardDrive.apk",
    "network.awai.store": "AwaiStandardItonamiStore.apk",
  });
});

test("PC hardware on arm64, a wrong ABI and a duplicate target are refused", () => {
  const base = loadProducts();
  const arm = { ...base.targets[0], id: "arm64-test", arch: "arm64", abi: "arm64-v8a", pcHardware: false, product: "p", shipProfile: "s.json" };
  const errors = (t: object): string[] => productErrors({ ...base, targets: [...base.targets, t] } as Products);
  assert.deepEqual(errors(arm), []);
  assert.match(errors({ ...arm, pcHardware: true }).join(), /for x86_64 only/);
  assert.match(errors({ ...arm, pcHardware: undefined }).join(), /pcHardware must be/);
  assert.match(errors({ ...arm, abi: "x86_64" }).join(), /does not go with/);
  assert.match(errors({ ...arm, id: "7735hs" }).join(), /listed twice/);
});

test("the gad patch Action ships every patch apply.py names, and the shared product list", () => {
  const { script, files } = SOURCE_PATCH_PROFILES["pc-ab-device"];
  const named = [...readFileSync(new URL(script, root), "utf8").matchAll(/"([a-z0-9-]+\.patch)"/g)].map((m) => m[1]);
  const shipped = files.filter((f) => f.endsWith(".patch")).map((f) => f.split("/").pop()!);
  for (const name of new Set(named)) assert.ok(shipped.includes(name), `${name} is not in the profile`);
  assert.ok(files.includes("android/desktop/products.json"));
  for (const f of files) assert.ok(existsSync(new URL(f, root)), f);
});

test("a target without PC hardware has a patch profile of its own, and the arm64 one ships its stager's inputs", () => {
  for (const target of loadProducts().targets.filter((t) => !t.pcHardware)) {
    assert.equal(SOURCE_PATCH_PROFILES[`pc-ab-device-${target.id}`].target, target.id);
  }
  // The stager and the two patches for a screen without 3D (AWAI-4861).
  const arm64 = "android/desktop/vm-arm64/";
  assert.deepEqual(SOURCE_PATCH_PROFILES["vm-arm64"].files, [SOURCE_PATCH_PROFILES["vm-arm64"].script, `${arm64}patches/minigbm-upstream-2d-real-format.patch`, `${arm64}patches/drm-hwcomposer-upstream-2d-send-frames.patch`]);
});
