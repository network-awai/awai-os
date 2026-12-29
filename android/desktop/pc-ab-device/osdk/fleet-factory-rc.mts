// fleet-factory-rc.mts: typed fail-closed generator & verifier for reusable fresh-7735HS fleet factory RC
// images and installer autorun scripts (AWAI-4678 / AWAI-4316, e.g. 1796450147).
//
//   node fleet-factory-rc.mts render --fleet FILE --out FILE
//   node fleet-factory-rc.mts verify --fleet FILE --autorun FILE
//
// Unlike unit-locked esp-preserving-recovery.mts (which preserves an existing unit's ESP/TPM NV), this fleet
// installer is reusable across confirmed fresh AMD Ryzen 7 7735HS units using the fresh-TPM db-v2 GBL (fa58f262...).
// It enforces a client-side CPU guard (refuses 6600H / unknown CPUs before registering), refuses any non-blank disk
// whose GPT disk GUID does not match the fleet GUID or an owner-approved wipe=<GUID>, and verifies full pre-write
// and post-write SHA-256 readbacks. Never embeds per-unit MAC, SMBIOS UUID, NVMe WWID, or 609d34's GBL (224dec9b...).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FRESH_TPM_GBL_SHA256 = "fa58f262cea4f52829cc1ccda1929aec2b774bcbe22fe00d963b130b90982645";
export const FORBIDDEN_609D34_GBL_SHA256 = "224dec9bb5040191cdf4c110ef1c9688da135d32e26cbcf80774d0c9e3065b34";
export const FLEET_DISK_GUID = "DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D";
export const EXPECTED_FACTORY_RAW_BYTES = 34_359_738_368;
export const REQUIRED_CPU_PREFIX = "AMD Ryzen 7 7735HS";
export const ZERO_1MIB_SHA256 = "30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58";

export const EXPECTED_BOOT_BYTES = 134_217_728;
export const EXPECTED_VENDOR_BOOT_BYTES = 134_217_728;
export const EXPECTED_VBMETA_BYTES = 8_192;
export const EXPECTED_SEED_BYTES = 1_048_576;

export interface FleetFactoryPartition {
  number: number;
  name: string;
  firstLba: number;
  sectors: number;
  notes?: string;
}

/** Canonical 14-partition GPT layout from 7735hs-shipment-1 (512-byte sectors). */
export const FLEET_FACTORY_PARTITIONS: readonly FleetFactoryPartition[] = [
  { number: 1, name: "EFI", firstLba: 2_048, sectors: 262_144, notes: "fresh-TPM db-v2 GBL fa58f262..." },
  { number: 2, name: "super", firstLba: 264_192, sectors: 25_165_824 },
  { number: 3, name: "misc", firstLba: 25_430_016, sectors: 2_048 },
  { number: 4, name: "persist", firstLba: 25_432_064, sectors: 131_072 },
  { number: 5, name: "awai_ab_metadata", firstLba: 25_563_136, sectors: 131_072 },
  { number: 6, name: "firmware", firstLba: 25_694_208, sectors: 131_072 },
  { number: 7, name: "vendor_boot_a", firstLba: 25_825_280, sectors: 262_144 },
  { number: 8, name: "vendor_boot_b", firstLba: 26_087_424, sectors: 262_144 },
  { number: 9, name: "boot_a", firstLba: 26_349_568, sectors: 262_144 },
  { number: 10, name: "boot_b", firstLba: 26_611_712, sectors: 262_144 },
  { number: 11, name: "vbmeta_a", firstLba: 26_873_856, sectors: 2_048 },
  { number: 12, name: "vbmeta_b", firstLba: 26_875_904, sectors: 2_048 },
  { number: 13, name: "userdata", firstLba: 26_877_952, sectors: 33_554_432, notes: "16 GiB in the image; the installer moves it behind p14 and gives it the rest of the disk (AWAI-4332)" },
  { number: 14, name: "awai_boot_state", firstLba: 60_432_384, sectors: 2_048 },
];

export interface FleetConfig {
  schema: string;
  fleetId: string;
  banner: string;
  reference: string;
  idPrefix: string;
  server?: string;
  serverHostOctet?: number;
  serverPort?: number;
  image: {
    url?: string;
    filename?: string;
    diskGuid: string;
    zstSha256: string;
    rawSha256: string;
    rawBytes: number;
  };
  lanPool: { network: string; first: number; last: number; prefix: number };
  probeAddresses: { network: string; first: number; count: number; prefix: number };
}

/** Synthesize server and image URL from lanPool.network when omitted (keeps fleet JSON free of literal IPv4s). */
export function resolveFleetUrls(fleet: FleetConfig): { server: string; imageUrl: string } {
  const server = fleet.server ?? (
    fleet.lanPool && Number.isInteger(fleet.serverHostOctet) && Number.isInteger(fleet.serverPort)
      ? `http://${fleet.lanPool.network}${fleet.serverHostOctet}:${fleet.serverPort}`
      : ""
  );
  const imageUrl = fleet.image?.url ?? (
    server && fleet.image?.filename ? `${server}/${fleet.image.filename}` : ""
  );
  return { server, imageUrl };
}

export interface CompositionManifest {
  build: string;
  diskGuid: string;
  rawBytes: number;
  rawSha256: string;
  zstBytes: number;
  zstSha256: string;
  baseV4RawSha256: string;
  baseV4EspSha256: string;
  espSha256: string;
  gblSha256: string;
  superZstSha256: string;
  superRawSha256: string;
  miscZeroSha256: string;
  metadataZstSha256: string;
  metadataRawSha256: string;
  vendorBootSha256: string;
  vendorBootBytes: number;
  bootSha256: string;
  bootBytes: number;
  vbmetaSha256: string;
  vbmetaBytes: number;
  userdataZstSha256: string;
  userdataRawSha256: string;
  seedSha256: string;
  seedBytes: number;
}

/** Verified composition inputs & outputs for Awai-7735HS-1796450147-Factory-RC.raw.zst (AWAI-4678). */
export const RC147_COMPOSITION_INPUTS: CompositionManifest = {
  build: "1796450147",
  diskGuid: FLEET_DISK_GUID,
  rawBytes: EXPECTED_FACTORY_RAW_BYTES,
  rawSha256: "0853ab1c1f02890471c3f418c332d3beffe59a0ff705f3ea265d8829e24771d6",
  zstBytes: 1_453_753_667,
  zstSha256: "29e6229ff5f31eecc843dda59c8b3adde0af1481f5699bc51a5654d03db86570",
  baseV4RawSha256: "51c577fd6a26decc1d0fd126052dba4ca719215d80438fe229a735d9111cba22",
  baseV4EspSha256: "b3696fbcecbfe16835c5d107a5063cfbcf137072dfc5993c73972ccf2af626d8",
  espSha256: "e01de70ace9ae0223e8831c4b3eab4350cb0d36aebd531f12a00f68013b2a35d",
  gblSha256: FRESH_TPM_GBL_SHA256,
  superZstSha256: "05007145bd623964abde9ef47b484380bd1592cc1fa15a7de38cff2f2b031073",
  superRawSha256: "507d2b986c0e0c9a57e5b943d671951fd1212e60fbaf7a6cce9a30d09f68d466",
  miscZeroSha256: ZERO_1MIB_SHA256,
  metadataZstSha256: "d370bd51e033d2b4f99813e3e29842e142716c01893f633f9dcebeddbdef230c",
  metadataRawSha256: "29c8c26671f01c9a1c16241e1fca05f903245939f9467782b9de6df20c3e6636",
  vendorBootSha256: "8104466390c863808fdd836ba1bca9b238509c2487e88b644219e1a4534f929e",
  vendorBootBytes: EXPECTED_VENDOR_BOOT_BYTES,
  bootSha256: "0323e894feacf8807ef470c4b8ff9c3d6e1c1d22fb8cac5834c6d1fd7b90a26a",
  bootBytes: EXPECTED_BOOT_BYTES,
  vbmetaSha256: "b746cfbbef5d5d22f6f1d03ebcc3dfdfbcf6b31feb7415326f2671866fd8af56",
  vbmetaBytes: EXPECTED_VBMETA_BYTES,
  userdataZstSha256: "ad3ac0cc5410c8b6c1a9f8d813db6207712c8a2c4f527ce2f6d5dfc1f9315087",
  userdataRawSha256: "ca2d5cc3be14c209cf19ee34c62baff785c265e6e2e683aa92f19e15fb3ca384",
  seedSha256: "feb31fc68b9c2fd6469e910fa592ef6fb728b5f2357d57f0a7a19e0be55eeda9",
  seedBytes: EXPECTED_SEED_BYTES,
};

/** Verified composition inputs & outputs for Awai-7735HS-1796450148-Factory-RC.raw.zst (AWAI-4683 / AWAI-4593). */
export const RC148_COMPOSITION_INPUTS: CompositionManifest = {
  build: "1796450148",
  diskGuid: FLEET_DISK_GUID,
  rawBytes: EXPECTED_FACTORY_RAW_BYTES,
  rawSha256: "3b59ad9af6e48f358238e706221325aa573960d40474bc090f47c6cd948863ee",
  zstBytes: 1_472_898_609,
  zstSha256: "f414a962a2120418eddc0f8ed4904c42398ce91196aa99b555508ad501c081af",
  baseV4RawSha256: "51c577fd6a26decc1d0fd126052dba4ca719215d80438fe229a735d9111cba22",
  baseV4EspSha256: "b3696fbcecbfe16835c5d107a5063cfbcf137072dfc5993c73972ccf2af626d8",
  espSha256: "9549482051d5a695641c3d0b5abdcab8db2ea73b1a554e4b963f6402bbc9bbc8",
  gblSha256: FRESH_TPM_GBL_SHA256,
  superZstSha256: "520adbf4372a65959268476fd355c32097e545bf0ac6091bce01f3e8e7c9af18",
  superRawSha256: "e2e41fdd09c1229af88cef0d4bdb4be1e3d0a52f3cc2dc953c4cf9034b2bfb34",
  miscZeroSha256: ZERO_1MIB_SHA256,
  metadataZstSha256: "d370bd51e033d2b4f99813e3e29842e142716c01893f633f9dcebeddbdef230c",
  metadataRawSha256: "29c8c26671f01c9a1c16241e1fca05f903245939f9467782b9de6df20c3e6636",
  vendorBootSha256: "8104466390c863808fdd836ba1bca9b238509c2487e88b644219e1a4534f929e",
  vendorBootBytes: EXPECTED_VENDOR_BOOT_BYTES,
  bootSha256: "0323e894feacf8807ef470c4b8ff9c3d6e1c1d22fb8cac5834c6d1fd7b90a26a",
  bootBytes: EXPECTED_BOOT_BYTES,
  vbmetaSha256: "27189b5519ed58690fd4770cb629e4d0d1f1c9a0ce1a652ca3107f9010b16488",
  vbmetaBytes: EXPECTED_VBMETA_BYTES,
  userdataZstSha256: "ad3ac0cc5410c8b6c1a9f8d813db6207712c8a2c4f527ce2f6d5dfc1f9315087",
  userdataRawSha256: "ca2d5cc3be14c209cf19ee34c62baff785c265e6e2e683aa92f19e15fb3ca384",
  seedSha256: "feb31fc68b9c2fd6469e910fa592ef6fb728b5f2357d57f0a7a19e0be55eeda9",
  seedBytes: EXPECTED_SEED_BYTES,
};

/** Verified composition inputs & outputs for Awai-7735HS-1796450149-Factory-RC.raw.zst (AWAI-4683 / AWAI-4412). */
export const RC149_COMPOSITION_INPUTS: CompositionManifest = {
  build: "1796450149",
  diskGuid: FLEET_DISK_GUID,
  rawBytes: EXPECTED_FACTORY_RAW_BYTES,
  rawSha256: "5b6a2acd7797928e31527a8bc421aecd1ff9265bc5aaa1d0f7533056841d4cae",
  zstBytes: 1_455_658_677,
  zstSha256: "89eb74776c2b664a7db887ad6a54c088237d205c2b6f6ae7b778c097fb07aa40",
  baseV4RawSha256: "51c577fd6a26decc1d0fd126052dba4ca719215d80438fe229a735d9111cba22",
  baseV4EspSha256: "b3696fbcecbfe16835c5d107a5063cfbcf137072dfc5993c73972ccf2af626d8",
  espSha256: "50d982d36a01bbf14f52e8b4b5833c0f3f044e07194d9c4e3123f0a2aa637762",
  gblSha256: FRESH_TPM_GBL_SHA256,
  superZstSha256: "16bb147ea17f96efb60530155f4b0046c0f71d2092b458444451df45f775a765",
  superRawSha256: "2a0a8207ce30ba84e722aac711ae6b013a125ccfcda567f068c49a7e188a672e",
  miscZeroSha256: ZERO_1MIB_SHA256,
  metadataZstSha256: "d370bd51e033d2b4f99813e3e29842e142716c01893f633f9dcebeddbdef230c",
  metadataRawSha256: "29c8c26671f01c9a1c16241e1fca05f903245939f9467782b9de6df20c3e6636",
  vendorBootSha256: "8104466390c863808fdd836ba1bca9b238509c2487e88b644219e1a4534f929e",
  vendorBootBytes: EXPECTED_VENDOR_BOOT_BYTES,
  bootSha256: "0323e894feacf8807ef470c4b8ff9c3d6e1c1d22fb8cac5834c6d1fd7b90a26a",
  bootBytes: EXPECTED_BOOT_BYTES,
  vbmetaSha256: "1a2d8fa0a51b64a185210a3968585a576947a01788a7b9c561edc49ede3fce30",
  vbmetaBytes: EXPECTED_VBMETA_BYTES,
  userdataZstSha256: "ad3ac0cc5410c8b6c1a9f8d813db6207712c8a2c4f527ce2f6d5dfc1f9315087",
  userdataRawSha256: "ca2d5cc3be14c209cf19ee34c62baff785c265e6e2e683aa92f19e15fb3ca384",
  seedSha256: "feb31fc68b9c2fd6469e910fa592ef6fb728b5f2357d57f0a7a19e0be55eeda9",
  seedBytes: EXPECTED_SEED_BYTES,
};

const SHA256_RE = /^[0-9a-f]{64}$/;
const BUILD_RE = /^\d{8,14}$/;
const GUID_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const URL_RE = /^http:\/\/[0-9A-Za-z.:-]+\/[0-9A-Za-z._/-]+$/;
const SERVER_RE = /^http:\/\/[0-9A-Za-z.:-]+$/;
const NET_RE = /^(\d{1,3}\.){3}$/;

const SHA_FIELDS: readonly (keyof CompositionManifest)[] = [
  "rawSha256",
  "zstSha256",
  "baseV4RawSha256",
  "baseV4EspSha256",
  "espSha256",
  "gblSha256",
  "superZstSha256",
  "superRawSha256",
  "miscZeroSha256",
  "metadataZstSha256",
  "metadataRawSha256",
  "vendorBootSha256",
  "bootSha256",
  "vbmetaSha256",
  "userdataZstSha256",
  "userdataRawSha256",
  "seedSha256",
];

function shellWord(text: string): string {
  if (!text || text.includes("'") || text.includes("\n")) {
    throw new Error(`Invalid shell literal: ${JSON.stringify(text)}`);
  }
  return `'${text}'`;
}

export function validateCompositionManifest(m: CompositionManifest): string[] {
  const errors: string[] = [];
  if (!BUILD_RE.test(String(m.build ?? ""))) errors.push(`invalid build: ${String(m.build)}`);
  if (m.diskGuid !== FLEET_DISK_GUID) errors.push(`diskGuid must be ${FLEET_DISK_GUID}, got ${String(m.diskGuid)}`);
  if (m.rawBytes !== EXPECTED_FACTORY_RAW_BYTES) errors.push(`rawBytes must be ${EXPECTED_FACTORY_RAW_BYTES}, got ${String(m.rawBytes)}`);
  if (!Number.isInteger(m.zstBytes) || m.zstBytes <= 0) errors.push(`invalid zstBytes: ${String(m.zstBytes)}`);
  for (const field of SHA_FIELDS) {
    const val = String(m[field] ?? "");
    if (!SHA256_RE.test(val)) errors.push(`invalid sha256 for ${field}: ${val}`);
  }
  if (m.gblSha256 === FORBIDDEN_609D34_GBL_SHA256) {
    errors.push("forbidden 609d34 migration GBL (224dec9b...) in reusable fleet factory image");
  }
  if (m.gblSha256 !== FRESH_TPM_GBL_SHA256) {
    errors.push(`gblSha256 must be fresh-TPM db-v2 GBL (${FRESH_TPM_GBL_SHA256}), got ${String(m.gblSha256)}`);
  }
  if (m.miscZeroSha256 !== ZERO_1MIB_SHA256) {
    errors.push(`miscZeroSha256 must be zero 1 MiB (${ZERO_1MIB_SHA256}), got ${String(m.miscZeroSha256)}`);
  }
  if (m.bootBytes !== EXPECTED_BOOT_BYTES) errors.push(`bootBytes must be ${EXPECTED_BOOT_BYTES}, got ${String(m.bootBytes)}`);
  if (m.vendorBootBytes !== EXPECTED_VENDOR_BOOT_BYTES) {
    errors.push(`vendorBootBytes must be ${EXPECTED_VENDOR_BOOT_BYTES}, got ${String(m.vendorBootBytes)}`);
  }
  if (m.vbmetaBytes !== EXPECTED_VBMETA_BYTES) errors.push(`vbmetaBytes must be ${EXPECTED_VBMETA_BYTES}, got ${String(m.vbmetaBytes)}`);
  if (m.seedBytes !== EXPECTED_SEED_BYTES) errors.push(`seedBytes must be ${EXPECTED_SEED_BYTES}, got ${String(m.seedBytes)}`);
  return errors;
}

export function validateFleetConfig(fleet: FleetConfig): string[] {
  const errors: string[] = [];
  if (fleet.schema !== "awai.pc.fleet.v1") errors.push(`invalid schema: ${String(fleet.schema)}`);
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(String(fleet.fleetId ?? ""))) errors.push(`invalid fleetId: ${String(fleet.fleetId)}`);
  if (!fleet.banner || fleet.banner.includes("'") || fleet.banner.includes("\n")) errors.push("invalid banner");
  const { server, imageUrl } = resolveFleetUrls(fleet);
  if (!SERVER_RE.test(server)) errors.push(`invalid server: ${server}`);
  const img = fleet.image;
  if (!img || !URL_RE.test(imageUrl)) errors.push(`invalid image.url: ${imageUrl}`);
  if (!GUID_RE.test(String(img?.diskGuid ?? ""))) errors.push(`invalid image.diskGuid: ${String(img?.diskGuid)}`);
  if (!SHA256_RE.test(String(img?.zstSha256 ?? ""))) errors.push(`invalid image.zstSha256: ${String(img?.zstSha256)}`);
  if (!SHA256_RE.test(String(img?.rawSha256 ?? ""))) errors.push(`invalid image.rawSha256: ${String(img?.rawSha256)}`);
  if (img?.rawBytes !== EXPECTED_FACTORY_RAW_BYTES) errors.push(`image.rawBytes must be ${EXPECTED_FACTORY_RAW_BYTES}`);
  const p = fleet.probeAddresses;
  const l = fleet.lanPool;
  if (!p || !NET_RE.test(p.network) || p.first < 1 || p.count < 1 || p.first + p.count > 255 || p.prefix < 8 || p.prefix > 30) {
    errors.push("invalid probeAddresses");
  }
  if (!l || !NET_RE.test(l.network) || l.first < 1 || l.last < l.first || l.last > 254 || l.prefix < 8 || l.prefix > 30) {
    errors.push("invalid lanPool");
  }
  if (p && l && p.network === l.network && Math.max(l.first, p.first) <= Math.min(l.last, p.first + p.count - 1)) {
    errors.push("lanPool and probeAddresses overlap");
  }
  return errors;
}

/** relocate_userdata() of gen-installer-autorun.py: one source for the shell that moves p13 (AWAI-4332). */
export function relocateFunction(): string {
  const script = fileURLToPath(new URL("../gen-installer-autorun.py", import.meta.url));
  return execFileSync("python3", ["-I", script, "--relocate-function"], { encoding: "utf8" }).trimEnd();
}

export function renderFleetAutorun(fleet: FleetConfig): string {
  const errors = validateFleetConfig(fleet);
  if (errors.length) throw new Error(`Invalid fleet config: ${errors.join("; ")}`);
  const { image, probeAddresses: probe, lanPool: lan } = fleet;
  const { server, imageUrl } = resolveFleetUrls(fleet);
  return [
    "#!/bin/sh",
    `# Generated by fleet-factory-rc.mts from devices/fleets/${fleet.fleetId}.json.`,
    "# Do not edit; change the fleet file and regenerate. Needs /bin/probe-unit.sh in the initrd.",
    "set -eu",
    "set -o pipefail",
    "export PATH=/bin",
    "disk=/dev/nvme0n1",
    `device_guid=${image.diskGuid}`,
    `raw_sha=${image.rawSha256}`,
    `zst_sha=${image.zstSha256}`,
    `server=${server}`,
    "stopped() {",
    "    rc=$?",
    "    trap - EXIT",
    '    [ "$rc" = 0 ] && return 0',
    '    echo "AWAI_FLEET_STOPPED rc=$rc; restarting in 60 s"',
    '    wget -q -T 10 -O /dev/null "$server/report/stopped-rc-$rc?unit=${id:-}" 2>/dev/null || :',
    "    sync; sleep 60; reboot -f",
    "}",
    "trap stopped EXIT",
    "trap 'exit 143' TERM",
    `printf '%s\\n' ${shellWord(fleet.banner)}`,
    "id=",
    'report() { echo "REPORT $1"; wget -q -T 10 -O /dev/null "$server/report/$1?unit=$id" 2>/dev/null || :; }',
    "nic=",
    "for dev in /sys/class/net/*; do",
    '    test -e "$dev/device" || continue',
    '    test ! -d "$dev/wireless" && test ! -e "$dev/phy80211" || continue',
    '    test -z "$nic" || { echo SEVERAL_WIRED_NICS; exit 1; }',
    "    nic=${dev##*/}",
    "done",
    'test -n "$nic" || { echo LAN_NIC_NOT_FOUND; exit 1; }',
    'ip link set "$nic" up',
    "for i in 1 2 3 4 5 6 7 8 9 10; do",
    '    test "$(cat "/sys/class/net/$nic/carrier" 2>/dev/null || :)" != 1 || break',
    "    sleep 1",
    "done",
    'test "$(cat "/sys/class/net/$nic/carrier")" = 1',
    'mac=$(cat "/sys/class/net/$nic/address")',
    "last=$((0x${mac##*:}))",
    "temp=",
    "for step in 0 1 2 3 4; do",
    `    candidate=${probe.network}$((${probe.first} + (last + step * 7) % ${probe.count}))`,
    '    if arping -D -c 2 -w 4 -I "$nic" "$candidate"; then temp=$candidate; break; fi',
    "done",
    'test -n "$temp" || { echo NO_FREE_PROBE_ADDRESS; exit 1; }',
    `ip addr add "$temp/${probe.prefix}" dev "$nic"`,
    "cpu=$(grep -m 1 '^model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2- | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')",
    'case "$cpu " in',
    `    "${REQUIRED_CPU_PREFIX} "*) ;;`,
    '    *) report cpu-model-mismatch; echo "CPU_MODEL_MISMATCH $cpu"; exit 1 ;;',
    "esac",
    "mkdir -p /run",
    "probe-unit.sh >/run/probe.json",
    'wget -q -T 20 -O /run/plan --header \'Content-Type: application/json\' --post-file /run/probe.json "$server/probe" ||',
    "    { echo REGISTRATION_REFUSED; exit 1; }",
    "id=$(sed -n 's/^id=\\([a-z0-9][a-z0-9-]*\\)$/\\1/p' /run/plan)",
    "address=$(sed -n 's/^address=\\([0-9][0-9.]*\\/[0-9][0-9]*\\)$/\\1/p' /run/plan)",
    "wipe=$(sed -n 's/^wipe=\\([0-9A-F]\\{8\\}-[0-9A-F]\\{4\\}-[0-9A-F]\\{4\\}-[0-9A-F]\\{4\\}-[0-9A-F]\\{12\\}\\)$/\\1/p' /run/plan)",
    'test -n "$id" && test -n "$address" || { echo BAD_PLAN; exit 1; }',
    `case "$address" in ${lan.network}*/${lan.prefix}) ;; *) echo BAD_PLAN_ADDRESS; exit 1 ;; esac`,
    `ip addr del "$temp/${probe.prefix}" dev "$nic"`,
    'arping -D -c 2 -w 4 -I "$nic" "${address%/*}"',
    'ip addr add "$address" dev "$nic"',
    'echo "UNIT $id $address"',
    "report registered",
    'size=$(blockdev --getsize64 "$disk")',
    'ss=$(blockdev --getss "$disk")',
    'report "disk-size=$size-ss=$ss"',
    'test "$ss" = 512',
    `test "$size" -ge ${image.rawBytes} || { echo DISK_TOO_SMALL; exit 1; }`,
    'if awk -v disk="$disk" \'$1 ~ ("^" disk "p?[0-9]*$") {found=1} END {exit !found}\' /proc/mounts /proc/swaps; then',
    "    report mounted-refused; exit 1",
    "fi",
    "head_bytes=$(dd if=\"$disk\" bs=512 count=34 2>/dev/null | tr -d '\\000' | wc -c)",
    'if [ "$head_bytes" != 0 ]; then',
    '    if sgdisk -p "$disk" | grep -Fxq "Disk identifier (GUID): $device_guid"; then',
    "        report existing-device-guid-rewrite",
    '    elif test -n "$wipe" && sgdisk -p "$disk" | grep -Fxq "Disk identifier (GUID): $wipe"; then',
    "        report approved-wipe",
    "    else",
    '        sgdisk -p "$disk" || :',
    "        report existing-data-not-written",
    "        echo EXISTING_DATA_NOT_WRITTEN",
    "        exit 1",
    "    fi",
    "else",
    "    report blank-disk",
    "fi",
    "archive=/run/factory.raw.zst",
    "mkdir -p /run",
    "report fetching",
    `wget -T 60 -O "$archive" ${imageUrl}`,
    "printf '%s  %s\\n' \"$zst_sha\" \"$archive\" | sha256sum -c",
    'result=$(zstd -dc "$archive" | sha256sum)',
    'test "${result%% *}" = "$raw_sha"',
    "report writing",
    'zstd -dc "$archive" | dd of="$disk" bs=4M conv=fsync',
    `result=$(head -c ${image.rawBytes} "$disk" | sha256sum)`,
    'test "${result%% *}" = "$raw_sha"',
    "report readback-verified",
    'sgdisk -e "$disk"',
    relocateFunction(),
    "relocate_userdata",
    'sgdisk -v "$disk"',
    'sgdisk -p "$disk" | grep -Fx "Disk identifier (GUID): $device_guid"',
    "sync",
    "report done",
    "echo AWAI_FACTORY_WRITTEN",
    "report rebooting",
    "sleep 5",
    "reboot -f",
    "",
  ].join("\n");
}

function codeLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"))
    .join("\n");
}

export function verifyFleetInstallerPayload(params: {
  fleet: FleetConfig;
  autorunText: string;
  composition: CompositionManifest;
}): { ok: boolean; errors: string[] } {
  const { fleet, autorunText, composition } = params;
  const errors = [
    ...validateFleetConfig(fleet),
    ...validateCompositionManifest(composition),
  ];

  if (fleet.image.rawSha256 !== composition.rawSha256) {
    errors.push(`fleet rawSha256 ${fleet.image.rawSha256} != composition ${composition.rawSha256}`);
  }
  if (fleet.image.zstSha256 !== composition.zstSha256) {
    errors.push(`fleet zstSha256 ${fleet.image.zstSha256} != composition ${composition.zstSha256}`);
  }
  if (fleet.image.diskGuid !== composition.diskGuid) {
    errors.push(`fleet diskGuid ${fleet.image.diskGuid} != composition ${composition.diskGuid}`);
  }
  if (fleet.image.rawBytes !== composition.rawBytes) {
    errors.push(`fleet rawBytes ${fleet.image.rawBytes} != composition ${composition.rawBytes}`);
  }

  const { imageUrl } = resolveFleetUrls(fleet);
  const code = codeLines(autorunText);
  const requiredSnippets: Array<[string, string]> = [
    ["device_guid", `device_guid=${fleet.image.diskGuid}`],
    ["raw_sha", `raw_sha=${fleet.image.rawSha256}`],
    ["zst_sha", `zst_sha=${fleet.image.zstSha256}`],
    ["image.url", `wget -T 60 -O "$archive" ${imageUrl}`],
    ["CPU prefix guard", `"${REQUIRED_CPU_PREFIX} "*) ;;`],
    ["CPU mismatch refusal", "CPU_MODEL_MISMATCH"],
    ["foreign disk refusal", "EXISTING_DATA_NOT_WRITTEN"],
    ["wipe GUID match", 'elif test -n "$wipe" && sgdisk -p "$disk" | grep -Fxq "Disk identifier (GUID): $wipe"; then'],
    ["pre-write zst sha256 check", 'printf \'%s  %s\\n\' "$zst_sha" "$archive" | sha256sum -c'],
    ["pre-write raw sha256 check", 'result=$(zstd -dc "$archive" | sha256sum)'],
    ["post-write full readback", `result=$(head -c ${fleet.image.rawBytes} "$disk" | sha256sum)`],
    ["done sentinel", "echo AWAI_FACTORY_WRITTEN"],
  ];
  for (const [label, needle] of requiredSnippets) {
    if (!code.includes(needle)) errors.push(`missing ${label}`);
  }

  // Every install gives /data the rest of the disk, after the image was read back and before "done" (AWAI-4332).
  const order = ["report readback-verified", relocateFunction().split("\n").at(-2)!.trim(), "\nrelocate_userdata\n", "report done"].map((s) => code.lastIndexOf(s));
  if (order.some((at, i) => at < 0 || (i > 0 && at <= order[i - 1]))) errors.push("missing the move of userdata to the rest of the disk");

  // Must never execute server output or bake per-unit identities.
  const forbiddenPatterns: Array<[string, RegExp]> = [
    ["sources /run/plan", /(?:^|\n)\s*(?:\.|source)\s+\/run\/plan/],
    ["executes /run/plan", /\bsh\s+\/run\/plan/],
    ["hardcoded MAC address", /0c:47:a9:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}/i],
    ["hardcoded SMBIOS UUID", /(?:C918AE26|E17C4588)-[0-9A-F-]{27}/i],
    ["hardcoded NVMe WWID", /eui\.[0-9a-f]{16}/i],
    ["609d34 unit reference", /609d34/i],
    ["609cbf unit reference", /609cbf/i],
  ];
  for (const [label, re] of forbiddenPatterns) {
    if (re.test(code)) errors.push(`forbidden in reusable fleet autorun: ${label}`);
  }

  return { ok: errors.length === 0, errors };
}

function parseFlags(argv: string[]): { cmd: string; flags: Record<string, string> } {
  const [cmd = "", ...rest] = argv;
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i].startsWith("--")) flags[rest[i].slice(2)] = rest[++i] ?? "";
  }
  return { cmd, flags };
}

const COMPOSITION_MANIFESTS: Record<string, CompositionManifest> = {
  "7735hs-fleet-rc147": RC147_COMPOSITION_INPUTS,
  "7735hs-fleet-rc148": RC148_COMPOSITION_INPUTS,
  "7735hs-fleet-rc149": RC149_COMPOSITION_INPUTS,
};

function selectComposition(fleet: FleetConfig): CompositionManifest {
  const m = COMPOSITION_MANIFESTS[fleet.fleetId];
  if (!m) throw new Error(`No composition manifest registered for fleetId: ${fleet.fleetId}`);
  return m;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { cmd, flags } = parseFlags(process.argv.slice(2));
  if (cmd === "render") {
    if (!flags.fleet || !flags.out) throw new Error("Usage: render --fleet FILE --out FILE");
    const fleet = JSON.parse(readFileSync(flags.fleet, "utf8")) as FleetConfig;
    const autorunText = renderFleetAutorun(fleet);
    const check = verifyFleetInstallerPayload({ fleet, autorunText, composition: selectComposition(fleet) });
    if (!check.ok) throw new Error(`Rendered fleet autorun failed verification: ${check.errors.join("; ")}`);
    mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    writeFileSync(flags.out, autorunText, { mode: 0o755 });
    console.log(JSON.stringify({ ok: true, fleetId: fleet.fleetId, out: flags.out }));
  } else if (cmd === "verify") {
    if (!flags.fleet || !flags.autorun) throw new Error("Usage: verify --fleet FILE --autorun FILE");
    const fleet = JSON.parse(readFileSync(flags.fleet, "utf8")) as FleetConfig;
    const autorunText = readFileSync(flags.autorun, "utf8");
    const res = verifyFleetInstallerPayload({ fleet, autorunText, composition: selectComposition(fleet) });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
  } else {
    console.error("Usage: fleet-factory-rc.mts render|verify ...");
    process.exitCode = 2;
  }
}
