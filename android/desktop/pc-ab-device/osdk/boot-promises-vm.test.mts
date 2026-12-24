import assert from "node:assert/strict";
import { test } from "node:test";
import { colours, counterPlaces, firstPicture, kernelLines, logicalStart, plainFilesystem, propertiesIn, resetRequest, verdict } from "./boot-promises-vm.mts";

const seen = (serial: string, kernelAt: number | null = null, pictureAt: number | null = null) => ({ serial, kernelAt, pictureAt });

test("the verdict separates the firmware's refusal, the loader's refusal and a start", () => {
  assert.equal(verdict(seen("AWAI_EFI_SECURE_BOOT=ON\nBooting kernel", 3, 40)), "android");
  assert.equal(verdict(seen("AWAI_EFI_SECURE_BOOT=ON\nBooting kernel", 3)), "kernel-only");
  assert.equal(verdict(seen("AWAI_EFI_SECURE_BOOT=ON\nFatal error")), "refused-by-loader");
  assert.equal(verdict(seen("BdsDxe: failed to load Boot0001: Access Denied")), "refused-by-firmware");
  assert.equal(verdict(seen("")), "silent");
});

test("a logical partition is found through its first extent", () => {
  const b = Buffer.alloc(65536), h = 12288, tables = h + 256;
  b.writeUInt32LE(0x414c5030, h); b.writeUInt32LE(256, h + 8);
  b.writeUInt32LE(0, h + 80); b.writeUInt32LE(2, h + 84); b.writeUInt32LE(52, h + 88);
  b.writeUInt32LE(104, h + 92); b.writeUInt32LE(1, h + 96); b.writeUInt32LE(24, h + 100);
  b.write("system_a", tables, "latin1"); b.writeUInt32LE(0, tables + 40); b.writeUInt32LE(1, tables + 44);
  b.write("system_b", tables + 52, "latin1");
  b.writeBigUInt64LE(2048n, tables + 104 + 12);
  assert.equal(logicalStart(b, "system_a"), 2048 * 512);
  assert.equal(logicalStart(b, "system_b"), null);
  assert.equal(logicalStart(b, "vendor_a"), null);
  assert.throws(() => logicalStart(Buffer.alloc(65536), "system_a"));
});

test("counters, reset request, file system and first picture", () => {
  assert.deepEqual(counterPlaces(Buffer.from("000000110000000000000005" + "ff" + "00000008" + "0000000000000005" + "0a", "hex"), 5), [17]);
  const r = resetRequest();
  assert.equal(r.length, 2048);
  assert.equal(r.toString("latin1", 0, 13), "boot-recovery");
  assert.match(r.toString("latin1", 64, 120), /^recovery\n--wipe_data\n/);
  const f = Buffer.alloc(4096); assert.equal(plainFilesystem(f), null);
  f.writeUInt32LE(0xf2f52010, 1024); assert.equal(plainFilesystem(f), "f2fs");
  const e = Buffer.alloc(4096); e.writeUInt16LE(0xef53, 1080); assert.equal(plainFilesystem(e), "ext4");
  assert.equal(firstPicture([{ at: 3, colours: 3 }, { at: 9, colours: 3384 }]), 9);
  assert.equal(firstPicture([{ at: 3, colours: 3 }]), null);
  assert.equal(colours(Buffer.from([0, 0, 0, 1, 1, 1, 0, 0, 0])), 2);
});

test("guest memory: a property needs its 92-byte value, a kernel message its device", () => {
  const prop = (v: string, n: string) => v.padEnd(92, "\0") + n + "\0";
  assert.deepEqual(propertiesIn("junk" + prop("encrypted", "ro.crypto.state") + "\n" + prop("a", "ro.boot.slot_suffix") + "Failed to open\0ro.crypto.type\0"),
    { "ro.crypto.state": "encrypted", "ro.boot.slot_suffix": "a" });
  assert.deepEqual(kernelLines("device-mapper: verity: unaligned io\ndevice-mapper: verity-fec: 252:5: FEC 0: corrected 1 errors\ndevice-mapper: verity: 252:5: data block 9 is corrupted\x01x\nKernel panic - not syncing: \ndevice-mapper: verity: 252:5: data block 9 is corrupted"),
    ["device-mapper: verity-fec: 252:5: FEC 0: corrected 1 errors", "device-mapper: verity: 252:5: data block 9 is corrupted"]);
});
