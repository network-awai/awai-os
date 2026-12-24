// device-profile.mts: everything that names one physical unit, derived from devices/<id>.json (AWAI-4313).
//
//   node device-profile.mts --check    fails when a generated output differs from the device files
//   node device-profile.mts --write    writes the generated outputs again
//
// The EFI backend profile and the installer come from the same files (gen-efi-profile.py, gen-installer-autorun.py).
// This module adds Recovery (the misc-only script and the ESP-preserving target) and the OSDK Device record of
// device-ops.json. It reads no unit, signs nothing and holds no key.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PC_AB_DEVICE = path.join(HERE, "..");
const DEVICES = path.join(PC_AB_DEVICE, "devices");

export interface DevicePartition { number: number; name: string; firstLba: number; sectors: number; guid: string; typeGuid: string }
export interface DeviceFile {
  schema: string;
  deviceId: string;
  model: { cpu: string; lanMac?: string; product?: string; abi?: string };
  identity: { smbiosUuid: string; nvmeWwids: string[]; diskBytes: number | null; logicalSectorBytes: number };
  gpt: { diskGuid: string; partitions: DevicePartition[] };
  recovery?: {
    /** File under pc-ab-device/ that holds this unit's misc-only Recovery script. */
    miscScript?: string;
    /** Rewrites Android and keeps the unit's own ESP, persist, firmware and TPM indexes. */
    espPreserving?: { espGblSha256: string; tpmNvIndexes: string[]; preservedPartitions: number[] };
  };
}

const DEVICE_ID = /^[a-z0-9][a-z0-9-]{1,62}$/;
const SMBIOS = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const EUI = /^eui\.[0-9a-f]{16}$/;
const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;
const ZERO_1MIB_SHA256 = "30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58";

export function loadDevice(id: string, dir = DEVICES): DeviceFile {
  if (!DEVICE_ID.test(id)) throw new Error(`bad device id: ${id}`);
  const device = JSON.parse(readFileSync(path.join(dir, `${id}.json`), "utf8")) as DeviceFile;
  if (device.schema !== "awai.pc.device.v1") throw new Error(`${id}: expected schema awai.pc.device.v1`);
  if (device.deviceId !== id) throw new Error(`${id}: the file names ${device.deviceId}`);
  return device;
}

export function partition(device: DeviceFile, name: string): DevicePartition {
  const found = device.gpt.partitions.filter((p) => p.name === name);
  if (found.length !== 1) throw new Error(`${device.deviceId}: need exactly one ${name} partition`);
  return found[0];
}

/** What a tool that writes to the disk checks first. Refuses a file whose values were never read from the unit. */
export function writeIdentity(device: DeviceFile) {
  const { smbiosUuid, nvmeWwids, diskBytes, logicalSectorBytes } = device.identity;
  if (!SMBIOS.test(smbiosUuid)) throw new Error(`${device.deviceId}: SMBIOS UUID is not known`);
  if (!nvmeWwids.length || nvmeWwids.some((w) => !EUI.test(w))) throw new Error(`${device.deviceId}: NVMe EUI is not known`);
  if (!Number.isSafeInteger(diskBytes) || (diskBytes as number) <= 0) throw new Error(`${device.deviceId}: disk size is not known`);
  return { smbiosUuid, nvmeWwids, diskBytes: diskBytes as number, sectorBytes: logicalSectorBytes, diskGuid: device.gpt.diskGuid };
}

/** lab/misc-recovery/clear-misc.sh: zeroes the bootloader control block of one approved unit and nothing else. */
export function renderMiscRecovery(device: DeviceFile): string {
  const id = writeIdentity(device);
  const misc = partition(device, "misc");
  if (misc.sectors * id.sectorBytes !== 1 << 20) throw new Error(`${device.deviceId}: misc is not 1 MiB`);
  const [low, high] = ["[:lower:]", "[:upper:]"];
  return `#!/bin/sh
# AWAI-4308: clear the bootloader control block (misc) of this approved 7735HS NVMe and nothing else.
# A "boot-recovery" command left in misc makes the product GBL refuse to boot. No network, no image.
set -eu
disk=/dev/nvme0n1
identity=$(tr "${low}" "${high}" </sys/class/dmi/id/product_uuid)
printf "Misc recovery, SMBIOS %s\\n" "$identity"
test "$identity" = ${id.smbiosUuid}
test -b "$disk"
wwid=$(cat /sys/class/block/nvme0n1/wwid)
case "$wwid" in
    ${id.nvmeWwids.join("|")}) ;;
    *) printf "NVME_EUI_MISMATCH %s\\n" "$wwid" >&2; exit 1 ;;
esac
test "$(blockdev --getsize64 "$disk")" = ${id.diskBytes}
test "$(blockdev --getss "$disk")" = ${id.sectorBytes}
sgdisk -p "$disk" | grep -Fx "Disk identifier (GUID): ${id.diskGuid}"
sys=/sys/class/block/nvme0n1p${misc.number}
grep -Fx "PARTNAME=misc" "$sys/uevent"
test "$(cat "$sys/start")" = ${misc.firstLba}
test "$(cat "$sys/size")" = ${misc.sectors}
printf "BCB before: %s\\n" "$(head -c 32 "\${disk}p${misc.number}" | tr -c "[:print:]" ".")"
dd if=/dev/zero of="\${disk}p${misc.number}" bs=1M count=1 conv=fsync
test "$(sha256sum <"\${disk}p${misc.number}" | cut -d" " -f1)" = ${ZERO_1MIB_SHA256}
sync
printf "MISC_CLEARED_VERIFIED\\n"
`;
}

/** The target of esp-preserving-recovery.mts (root-install-nvme.sh). */
export function espPreservingTarget(device: DeviceFile) {
  const keep = device.recovery?.espPreserving;
  if (!keep) throw new Error(`${device.deviceId}: the device file has no recovery.espPreserving`);
  if (!MAC.test(device.model.lanMac ?? "")) throw new Error(`${device.deviceId}: LAN MAC is not known`);
  return {
    unitId: device.deviceId,
    wiredMac: device.model.lanMac as string,
    ...writeIdentity(device),
    espGblSha256: keep.espGblSha256,
    tpmNvIndexes: keep.tpmNvIndexes,
    preservedPartitions: keep.preservedPartitions,
    writablePartitions: device.gpt.partitions
      .filter((p) => !keep.preservedPartitions.includes(p.number))
      .map((p) => ({ number: p.number, name: p.name, start: p.firstLba, sectors: p.sectors })),
  };
}

/** The facts of the OSDK Device object that never change over a unit's life. The rest is read back from the unit. */
export function deviceRecord(device: DeviceFile) {
  const { product, abi, lanMac } = device.model;
  if (!product || !abi || !MAC.test(lanMac ?? "")) throw new Error(`${device.deviceId}: the OSDK record needs model.product, model.abi and model.lanMac`);
  return { deviceId: device.deviceId, unitId: device.deviceId, model: product, abi, wiredMac: lanMac as string };
}

export interface Output { file: string; content: string }

/** Every generated file, from the device files. `read` returns the committed text of a file under pc-ab-device/. */
export function outputs(read = (file: string) => readFileSync(path.join(PC_AB_DEVICE, file), "utf8"), load: (id: string) => DeviceFile = loadDevice): Output[] {
  const recovery = load("7735hs-shipment-1");
  const script = recovery.recovery?.miscScript;
  if (!script) throw new Error("7735hs-shipment-1: the device file has no recovery.miscScript");
  const ops = JSON.parse(read("osdk/device-ops.json")) as { devices: Array<{ device: Record<string, unknown> & { deviceId: string } }> };
  for (const entry of ops.devices) Object.assign(entry.device, deviceRecord(load(entry.device.deviceId)));
  return [
    { file: script, content: renderMiscRecovery(recovery) },
    { file: "osdk/device-ops.json", content: `${JSON.stringify(ops, null, 2)}\n` },
  ];
}

export function drift(list: Output[], read = (file: string) => readFileSync(path.join(PC_AB_DEVICE, file), "utf8")): string[] {
  return list.filter((o) => read(o.file) !== o.content).map((o) => o.file);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const mode = process.argv[2];
  if (mode === "--write") {
    const list = outputs();
    for (const file of drift(list)) writeFileSync(path.join(PC_AB_DEVICE, file), list.find((o) => o.file === file)!.content);
    console.log(JSON.stringify({ ok: true, files: list.map((o) => o.file) }));
  } else if (mode === "--check") {
    const changed = drift(outputs());
    console.log(JSON.stringify({ ok: changed.length === 0, drift: changed }));
    if (changed.length) process.exitCode = 1;
  } else {
    console.error("Usage: device-profile.mts --check | --write");
    process.exitCode = 2;
  }
}
