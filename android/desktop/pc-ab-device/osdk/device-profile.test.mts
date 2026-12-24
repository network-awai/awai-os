import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { drift, espPreservingTarget, loadDevice, outputs, partition, renderMiscRecovery, type DeviceFile } from "./device-profile.mts";
import { renderRootInstallScript } from "./esp-preserving-recovery.mts";

const text = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const changed = (id: string, edit: (d: DeviceFile) => void) => { const d = structuredClone(loadDevice(id)); edit(d); return d; };

test("the committed Recovery script and OSDK records are the ones the device files give", () => {
  assert.deepEqual(drift(outputs()), []);
});

test("a changed device file or a hand edit of an output is reported as drift", () => {
  const edited = (id: string) => (id === "7735hs-shipment-1" ? changed(id, (d) => { d.gpt.diskGuid = "00000000-0000-0000-0000-000000000001"; })
    : changed(id, (d) => { d.model.lanMac = "0c:47:a9:00:00:01"; }));
  assert.deepEqual(drift(outputs(undefined, edited)), ["lab/misc-recovery/clear-misc.sh", "osdk/device-ops.json"]);
  const hand = (file: string) => text(`../${file}`).replace("25430016", "25430017");
  assert.deepEqual(drift(outputs(), hand), ["lab/misc-recovery/clear-misc.sh"]);
});

test("the ESP-preserving Recovery script keeps its reviewed bytes and follows the device file", () => {
  assert.equal(sha(renderRootInstallScript()), "aacff8338c396e2cfca53bb25dd42446a07ceecdaae8ffedfbe05932aee1940e");
  const moved = changed("7735hs-609d34", (d) => { partition(d, "userdata").firstLba += 8; });
  assert.match(renderRootInstallScript(espPreservingTarget(moved)), /^part 13 userdata 26877960 33554432$/m);
});

test("a unit whose identity was not read cannot get a tool that writes to its disk", () => {
  assert.throws(() => renderMiscRecovery(loadDevice("lab-6600h-1")), /SMBIOS UUID is not known|NVMe EUI is not known/);
  assert.throws(() => renderMiscRecovery(loadDevice("7735hs-609cbf")), /SMBIOS UUID is not known/);
  assert.throws(() => renderMiscRecovery(changed("7735hs-shipment-1", (d) => { d.identity.diskBytes = null; })), /disk size is not known/);
  assert.throws(() => espPreservingTarget(loadDevice("7735hs-shipment-1")), /no recovery\.espPreserving/);
});

// These programs run on hosts and units without the device files next to them, so they carry the fleet layout as
// numbers. The numbers have to stay those of the reference device file.
test("the fleet layout typed into the host programs is the reference device's", () => {
  const ref = loadDevice("7735hs-shipment-1");
  const at = (name: string) => partition(ref, name).firstLba;
  const span = (name: string) => `(${at(name)}, ${partition(ref, name).sectors})`;
  const ops = text("./fleet-ops.mts");
  const has = (source: string, line: string) => assert.ok(source.includes(line), `missing: ${line}`);
  has(ops, `SECTOR, MISC, METADATA, USERDATA, BOOTSTATE = 512, ${at("misc")}, ${at("awai_ab_metadata")}, ${at("userdata")}, ${at("awai_boot_state")}`);
  has(ops, `VENDOR_BOOT, BOOT, VBMETA, SUPER = (${at("vendor_boot_a")}, ${at("vendor_boot_b")}), (${at("boot_a")}, ${at("boot_b")}), (${at("vbmeta_a")}, ${at("vbmeta_b")}), ${at("super")}`);
  has(ops, `DEVICE_BYTES = ${ref.identity.diskBytes}`);
  const builders = text("./fleet-builders.mts");
  has(builders, `s_super = sectors["super"] if sectors else ${span("super")}`);
  has(builders, `s_meta = sectors["metadata"] if sectors else ${span("awai_ab_metadata")}`);
  has(builders, `s_user = sectors["userdata"] if sectors else ${span("userdata")}`);
  has(builders, `s_seed = sectors["seed"] if sectors else ${span("awai_boot_state")}`);
  for (const [name, source] of Object.entries({ builders, relocate: text("../relocate_userdata.py"), rc: text("./fleet-factory-rc.mts") })) {
    const guids = source.match(/DE8E770F-[0-9A-F-]{27}/g) ?? [];
    assert.ok(guids.length > 0 && guids.every((g) => g === ref.gpt.diskGuid), name);
  }
});
