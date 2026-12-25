import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { colours, counterPlaces, extentsOf, firstPicture, kernelLines, logicalStart, otherSlotMetadata, plainFilesystem, propertiesIn, resetRequest, slotState, verdict, withSlotState } from "./boot-promises-vm.mts";

const seen = (serial: string, kernelAt: number | null = null, pictureAt: number | null = null) => ({ serial, kernelAt, pictureAt });

test("the verdict separates the firmware's refusal, the loader's refusal and a start", () => {
  assert.equal(verdict(seen("AWAI_EFI_SECURE_BOOT=ON\nBooting kernel", 3, 40)), "android");
  assert.equal(verdict(seen("AWAI_EFI_SECURE_BOOT=ON\nBooting kernel", 3)), "kernel-only");
  assert.equal(verdict(seen("AWAI_EFI_SECURE_BOOT=ON\nFatal error")), "refused-by-loader");
  assert.equal(verdict(seen("AWAI_EFI_QUICK_RESTARTS=6\nAWAI_EFI_STOPPED=QUICK_RESTARTS")), "stopped");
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

test("slot B's metadata: names change sides, one partition moves, both checksums hold", () => {
  const m = Buffer.alloc(4096), t = 256;
  m.writeUInt32LE(0x414c5030, 0); m.writeUInt32LE(t, 8); m.writeUInt32LE(3 * 52 + 2 * 24 + 48, 44);
  for (const [i, off, count, size] of [[0, 0, 3, 52], [1, 156, 2, 24], [2, 204, 1, 48]]) { m.writeUInt32LE(off!, 80 + 12 * i!); m.writeUInt32LE(count!, 84 + 12 * i!); m.writeUInt32LE(size!, 88 + 12 * i!); }
  ["system_a", "system_b", "vendor_a"].forEach((n, i) => { m.write(n, t + 52 * i, "latin1"); m.writeUInt32LE(i === 2 ? 1 : 0, t + 52 * i + 40); m.writeUInt32LE(i === 1 ? 0 : 1, t + 52 * i + 44); });
  [[4096, 2048], [100, 8192]].forEach(([n, at], i) => { m.writeBigUInt64LE(BigInt(n!), t + 156 + 24 * i); m.writeBigUInt64LE(BigInt(at!), t + 156 + 24 * i + 12); });
  m.write("group_a", t + 204, "latin1");
  assert.deepEqual(extentsOf(m, "system_a"), { extents: [{ at: 2048, sectors: 4096 }], free: 10240 });
  const b = otherSlotMetadata(m, "system_a", 10240);
  assert.deepEqual(extentsOf(b, "system_b").extents, [{ at: 10240, sectors: 4096 }]);
  assert.deepEqual(extentsOf(b, "system_a").extents, []);
  assert.deepEqual(extentsOf(b, "vendor_b").extents, [{ at: 8192, sectors: 100 }]);
  assert.equal(b.toString("latin1", t + 204, t + 211), "group_b");
  const header = Buffer.from(b.subarray(0, t)); header.fill(0, 12, 44);
  assert.deepEqual(b.subarray(12, 44), createHash("sha256").update(header).digest());
  assert.deepEqual(b.subarray(48, 80), createHash("sha256").update(b.subarray(t, t + 252)).digest());
});

test("the slot state is read from the newer record and sealed again after a change", () => {
  const region = Buffer.alloc(16384);
  for (const [i, generation, active] of [[0, 3n, "a"], [1, 2n, "b"]] as const) {
    region.write("AWAIST01", i * 8192, "latin1"); region.writeBigUInt64BE(generation, i * 8192 + 8);
    region.write(`# GRUB Environment Block\nactive=${active}\nretry=XX\n`.padEnd(1024, "#"), i * 8192 + 64, "latin1");
  }
  assert.deepEqual(slotState(region), { record: 0, env: { active: "a", retry: "XX" } });
  const next = withSlotState(region, { active: "b", retry: "" });
  assert.deepEqual(slotState(next).env, { active: "b", retry: "" });
  assert.equal(next.toString("latin1", 64, 1088).length, 1024);
  assert.equal(next.readUInt32BE(4096 + 16), crc32(next.subarray(0, 4096)));
  assert.equal(next.readUInt32BE(4096 + 20), crc32(next.subarray(4096, 4096 + 20)));
  assert.deepEqual(next.subarray(8192), region.subarray(8192));
  assert.throws(() => withSlotState(region, { nothing: "x" }));
  assert.throws(() => slotState(Buffer.alloc(16384)));
});
