// esp-preserving-recovery.mts: fail-closed generator & verifier for unit-specific, ESP-preserving
// Awai OS recovery payloads (AWAI-4315 / item:1483, e.g. 7735hs-609d34 with TPM NV 0x01500028/29 + v4mig-609d34).
//
//   node esp-preserving-recovery.mts render --manifest-json IN.json --out-dir DIR [--unit 7735hs-609d34]
//   node esp-preserving-recovery.mts verify --manifest recovery-manifest --script root-install-nvme.sh --expected-json IN.json
//
// Never touches ESP (p1 EFI), persist (p4), firmware (p6), GPT layout, or TPM NV/efivars.
// Never uses generic installer-fleet-rc.efi (which overwrites ESP with a fresh-TPM GBL).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface PartitionSpec {
  number: number;
  name: string;
  start: number;
  sectors: number;
}

export interface RecoveryTargetSpec {
  unitId: string;
  wiredMac: string;
  smbiosUuid: string;
  nvmeWwids: readonly string[];
  diskBytes: number;
  sectorBytes: number;
  diskGuid: string;
  espGblSha256: string;
  tpmNvIndexes: readonly string[];
  preservedPartitions: readonly number[];
  writablePartitions: readonly PartitionSpec[];
}

export interface RecoveryManifestInput {
  build: string;
  superZstHash: string;
  superRawHash: string;
  bootHash: string;
  bootBytes: number;
  vendorBootHash: string;
  vendorBootBytes: number;
  vbmetaHash: string;
  vbmetaBytes: number;
  metadataZstHash: string;
  metadataRawHash: string;
  userdataZstHash: string;
  userdataRawHash: string;
  seedHash: string;
  seedBytes: number;
}

export const ZERO_1MIB_SHA256 = "30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58";
export const EXPECTED_BOOT_BYTES = 134_217_728;
export const EXPECTED_VENDOR_BOOT_BYTES = 134_217_728;
export const EXPECTED_VBMETA_BYTES = 8_192;
export const EXPECTED_SEED_BYTES = 1_048_576;

export const UNIT_609D34_TARGET: RecoveryTargetSpec = {
  unitId: "7735hs-609d34",
  wiredMac: "0c:47:a9:60:9d:34",
  smbiosUuid: "C918AE26-AFDD-61FE-9693-0C47A9609D34",
  nvmeWwids: ["eui.541d61c0310e2930", "eui.30290e31c0611d54"],
  diskBytes: 256_060_514_304,
  sectorBytes: 512,
  diskGuid: "DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D",
  espGblSha256: "224dec9bb5040191cdf4c110ef1c9688da135d32e26cbcf80774d0c9e3065b34",
  tpmNvIndexes: ["0x01500028", "0x01500029"],
  preservedPartitions: [1, 4, 6],
  writablePartitions: [
    { number: 2, name: "super", start: 264_192, sectors: 25_165_824 },
    { number: 3, name: "misc", start: 25_430_016, sectors: 2_048 },
    { number: 5, name: "awai_ab_metadata", start: 25_563_136, sectors: 131_072 },
    { number: 7, name: "vendor_boot_a", start: 25_825_280, sectors: 262_144 },
    { number: 8, name: "vendor_boot_b", start: 26_087_424, sectors: 262_144 },
    { number: 9, name: "boot_a", start: 26_349_568, sectors: 262_144 },
    { number: 10, name: "boot_b", start: 26_611_712, sectors: 262_144 },
    { number: 11, name: "vbmeta_a", start: 26_873_856, sectors: 2_048 },
    { number: 12, name: "vbmeta_b", start: 26_875_904, sectors: 2_048 },
    { number: 13, name: "userdata", start: 26_877_952, sectors: 33_554_432 },
    { number: 14, name: "awai_boot_state", start: 60_432_384, sectors: 2_048 },
  ],
};

const SHA256_RE = /^[0-9a-f]{64}$/;
const BUILD_RE = /^\d{8,14}$/;
const UUID_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const WWID_RE = /^eui\.[0-9a-f]{16}$/;

const HASH_FIELDS: readonly (keyof RecoveryManifestInput)[] = [
  "superZstHash",
  "superRawHash",
  "bootHash",
  "vendorBootHash",
  "vbmetaHash",
  "metadataZstHash",
  "metadataRawHash",
  "userdataZstHash",
  "userdataRawHash",
  "seedHash",
];

export function validateManifestInput(input: RecoveryManifestInput): string[] {
  const errors: string[] = [];
  if (!BUILD_RE.test(String(input.build ?? ""))) {
    errors.push(`invalid build: ${String(input.build)}`);
  }
  for (const field of HASH_FIELDS) {
    const val = String(input[field] ?? "");
    if (!SHA256_RE.test(val)) {
      errors.push(`invalid sha256 for ${field}: ${val}`);
    }
  }
  if (input.bootBytes !== EXPECTED_BOOT_BYTES) {
    errors.push(`bootBytes must be ${EXPECTED_BOOT_BYTES}, got ${String(input.bootBytes)}`);
  }
  if (input.vendorBootBytes !== EXPECTED_VENDOR_BOOT_BYTES) {
    errors.push(`vendorBootBytes must be ${EXPECTED_VENDOR_BOOT_BYTES}, got ${String(input.vendorBootBytes)}`);
  }
  if (input.vbmetaBytes !== EXPECTED_VBMETA_BYTES) {
    errors.push(`vbmetaBytes must be ${EXPECTED_VBMETA_BYTES}, got ${String(input.vbmetaBytes)}`);
  }
  if (input.seedBytes !== EXPECTED_SEED_BYTES) {
    errors.push(`seedBytes must be ${EXPECTED_SEED_BYTES}, got ${String(input.seedBytes)}`);
  }
  return errors;
}

export function renderRecoveryManifest(input: RecoveryManifestInput): string {
  const errors = validateManifestInput(input);
  if (errors.length) {
    throw new Error(`Invalid recovery manifest input: ${errors.join("; ")}`);
  }
  return [
    `super_zst_hash=${input.superZstHash}`,
    `super_raw_hash=${input.superRawHash}`,
    `boot_hash=${input.bootHash}`,
    `boot_bytes=${input.bootBytes}`,
    `vendor_boot_hash=${input.vendorBootHash}`,
    `vendor_boot_bytes=${input.vendorBootBytes}`,
    `vbmeta_hash=${input.vbmetaHash}`,
    `vbmeta_bytes=${input.vbmetaBytes}`,
    `metadata_zst_hash=${input.metadataZstHash}`,
    `metadata_raw_hash=${input.metadataRawHash}`,
    `userdata_zst_hash=${input.userdataZstHash}`,
    `userdata_raw_hash=${input.userdataRawHash}`,
    `build=${input.build}`,
    `seed_hash=${input.seedHash}`,
    `seed_bytes=${input.seedBytes}`,
    "",
  ].join("\n");
}

export function parseRecoveryManifest(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) throw new Error(`Malformed manifest line: ${line}`);
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (key in out) throw new Error(`Duplicate manifest key: ${key}`);
    out[key] = val;
  }
  return out;
}

export function renderRootInstallScript(target: RecoveryTargetSpec = UNIT_609D34_TARGET): string {
  if (!UUID_RE.test(target.smbiosUuid)) throw new Error(`Invalid smbiosUuid: ${target.smbiosUuid}`);
  if (!UUID_RE.test(target.diskGuid)) throw new Error(`Invalid diskGuid: ${target.diskGuid}`);
  if (!target.nvmeWwids.length || target.nvmeWwids.some((w) => !WWID_RE.test(w))) {
    throw new Error("Invalid nvmeWwids");
  }
  const partChecks = target.writablePartitions.map(
    (p) => `part ${p.number} ${p.name} ${p.start} ${p.sectors}`,
  );
  return [
    "#!/bin/sh",
    `# Rewrite Android partitions on approved ${target.unitId} NVMe for a v2 AVB-signed release.`,
    "# Preserves p1 (EFI/v4mig), p4 (persist), p6 (firmware), GPT, and TPM NV indexes.",
    "set -eu",
    "set -o pipefail",
    "endpoint=$1",
    ". /recovery-manifest",
    "disk=/dev/nvme0n1",
    'identity=$(tr "[:lower:]" "[:upper:]" </sys/class/dmi/id/product_uuid)',
    'printf "Recovery %s, SMBIOS %s\\n" "$build" "$identity"',
    `test "$identity" = ${target.smbiosUuid}`,
    'test -b "$disk"',
    "wwid=$(cat /sys/class/block/nvme0n1/wwid)",
    'case "$wwid" in',
    `    ${target.nvmeWwids.join("|")}) ;;`,
    '    *) printf "NVME_EUI_MISMATCH %s\\n" "$wwid" >&2; exit 1 ;;',
    "esac",
    `test "$(blockdev --getsize64 "$disk")" = ${target.diskBytes}`,
    `test "$(blockdev --getss "$disk")" = ${target.sectorBytes}`,
    `sgdisk -p "$disk" | grep -Fx "Disk identifier (GUID): ${target.diskGuid}"`,
    'if awk -v disk="$disk" "\\$1 ~ (\\"^\\" disk \\"p?[0-9]*\\$\\") {found=1} END {exit !found}" /proc/mounts /proc/swaps; then',
    "    exit 1",
    "fi",
    "part() {",
    "    number=$1 name=$2 offset=$3 sectors=$4",
    '    sys="/sys/class/block/nvme0n1p$number"',
    '    test -b "${disk}p$number"',
    '    grep -Fx "PARTNAME=$name" "$sys/uevent"',
    '    test "$(cat "$sys/start")" = "$offset"',
    '    test "$(cat "$sys/size")" = "$sectors"',
    "}",
    ...partChecks,
    'test "$(stat -f -c %T /run)" = tmpfs || test "$(stat -f -c %T /run)" = ramfs',
    'test "$(stat -c %s /bootstate.seed)" = "$seed_bytes"',
    'test "$(stat -c %s /product-vbmeta.img)" = "$vbmeta_bytes"',
    'printf "%s  %s\\n%s  %s\\n" "$seed_hash" /bootstate.seed "$vbmeta_hash" /product-vbmeta.img | sha256sum -c',
    "# Fetch and check every input before the first write.",
    "fetch() {",
    '    wget -q -T 60 -O "/run/$1" "$endpoint/$1"',
    '    printf "%s  /run/%s\\n" "$2" "$1" | sha256sum -c',
    "}",
    'fetch "boot-$build.img" "$boot_hash"',
    'test "$(stat -c %s "/run/boot-$build.img")" = "$boot_bytes"',
    'fetch "vendor_boot-$build.img" "$vendor_boot_hash"',
    'test "$(stat -c %s "/run/vendor_boot-$build.img")" = "$vendor_boot_bytes"',
    "fetch metadata-factory.raw.zst \"$metadata_zst_hash\"",
    "fetch userdata-factory.raw.zst \"$userdata_zst_hash\"",
    'fetch "super-$build.raw.zst" "$super_zst_hash"',
    'for name in metadata-factory.raw.zst userdata-factory.raw.zst "super-$build.raw.zst"; do zstd -t "/run/$name"; done',
    'printf "WRITING_RELEASE_SUPER_%s\\n" "$build"',
    'zstd -dc "/run/super-$build.raw.zst" | dd of="${disk}p2" bs=4M conv=fsync',
    'printf "%s  %sp2\\n" "$super_raw_hash" "$disk" | sha256sum -c',
    'rm "/run/super-$build.raw.zst"',
    "for slot in 7 8; do",
    '    dd if="/run/vendor_boot-$build.img" of="${disk}p$slot" bs=4M conv=fsync',
    '    printf "%s  %sp%s\\n" "$vendor_boot_hash" "$disk" "$slot" | sha256sum -c',
    "done",
    "for slot in 9 10; do",
    '    dd if="/run/boot-$build.img" of="${disk}p$slot" bs=4M conv=fsync',
    '    printf "%s  %sp%s\\n" "$boot_hash" "$disk" "$slot" | sha256sum -c',
    "done",
    "for slot in 11 12; do",
    '    dd if=/product-vbmeta.img of="${disk}p$slot" bs=4k conv=fsync',
    '    test "$(head -c "$vbmeta_bytes" "${disk}p$slot" | sha256sum | cut -d" " -f1)" = "$vbmeta_hash"',
    "done",
    'printf "RESETTING_FACTORY_STATE\\n"',
    'dd if=/dev/zero of="${disk}p3" bs=1M count=1 conv=fsync',
    `test "$(sha256sum <"\${disk}p3" | cut -d" " -f1)" = ${ZERO_1MIB_SHA256}`,
    'zstd -dc /run/metadata-factory.raw.zst | dd of="${disk}p5" bs=4M conv=fsync',
    'printf "%s  %sp5\\n" "$metadata_raw_hash" "$disk" | sha256sum -c',
    'zstd -dc /run/userdata-factory.raw.zst | dd of="${disk}p13" bs=4M conv=fsync',
    'printf "%s  %sp13\\n" "$userdata_raw_hash" "$disk" | sha256sum -c',
    'dd if=/bootstate.seed of="${disk}p14" bs=1M conv=fsync',
    'printf "%s  %sp14\\n" "$seed_hash" "$disk" | sha256sum -c',
    "sync",
    'printf "NVME_RELEASE_%s_READBACK_VERIFIED\\n" "$build"',
    "",
  ].join("\n");
}

function codeLines(scriptText: string): string {
  return scriptText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .join("\n");
}

export function verifyRecoveryPayload(params: {
  manifestText: string;
  scriptText: string;
  target: RecoveryTargetSpec;
  expectedHashes: RecoveryManifestInput;
}): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const { manifestText, scriptText, target, expectedHashes } = params;

  errors.push(...validateManifestInput(expectedHashes));

  let parsed: Record<string, string>;
  try {
    parsed = parseRecoveryManifest(manifestText);
  } catch (err) {
    return { ok: false, errors: [...errors, (err as Error).message] };
  }

  const expectedMap: Record<string, string> = {
    build: expectedHashes.build,
    super_zst_hash: expectedHashes.superZstHash,
    super_raw_hash: expectedHashes.superRawHash,
    boot_hash: expectedHashes.bootHash,
    boot_bytes: String(expectedHashes.bootBytes),
    vendor_boot_hash: expectedHashes.vendorBootHash,
    vendor_boot_bytes: String(expectedHashes.vendorBootBytes),
    vbmeta_hash: expectedHashes.vbmetaHash,
    vbmeta_bytes: String(expectedHashes.vbmetaBytes),
    metadata_zst_hash: expectedHashes.metadataZstHash,
    metadata_raw_hash: expectedHashes.metadataRawHash,
    userdata_zst_hash: expectedHashes.userdataZstHash,
    userdata_raw_hash: expectedHashes.userdataRawHash,
    seed_hash: expectedHashes.seedHash,
    seed_bytes: String(expectedHashes.seedBytes),
  };
  for (const [k, v] of Object.entries(expectedMap)) {
    if (parsed[k] !== v) {
      errors.push(`manifest mismatch for ${k}: got=${parsed[k] ?? "<missing>"} expected=${v}`);
    }
  }

  const code = codeLines(scriptText);

  // 1. Hardware locks.
  if (!code.includes(`test "$identity" = ${target.smbiosUuid}`)) {
    errors.push(`missing SMBIOS UUID lock for ${target.smbiosUuid}`);
  }
  for (const wwid of target.nvmeWwids) {
    if (!code.includes(wwid)) errors.push(`missing NVMe WWID lock: ${wwid}`);
  }
  if (!code.includes(`test "$(blockdev --getsize64 "$disk")" = ${target.diskBytes}`)) {
    errors.push(`missing diskBytes lock for ${target.diskBytes}`);
  }
  if (!code.includes(`Disk identifier (GUID): ${target.diskGuid}`)) {
    errors.push(`missing Disk GUID lock for ${target.diskGuid}`);
  }

  // 2. Partition offset checks for all writable partitions.
  for (const p of target.writablePartitions) {
    const check = `part ${p.number} ${p.name} ${p.start} ${p.sectors}`;
    if (!code.includes(check)) errors.push(`missing partition geometry check: ${check}`);
  }

  // 3. Write + readback assertions for all writable partitions (including boot_a/b p9/p10).
  const writeReadbackRequirements: Array<[string, RegExp]> = [
    ["p2 super write", /of="\$\{disk\}p2"/],
    ["p2 super readback", /super_raw_hash.*sha256sum -c/],
    ["p3 misc zero write", /of="\$\{disk\}p3"/],
    ["p3 misc readback", new RegExp(`\\$\\{disk\\}p3.*${ZERO_1MIB_SHA256}`)],
    ["p5 metadata write", /of="\$\{disk\}p5"/],
    ["p5 metadata readback", /metadata_raw_hash.*sha256sum -c/],
    ["p7/p8 vendor_boot loop", /for slot in 7 8; do[\s\S]*?vendor_boot_hash.*sha256sum -c/],
    ["p9/p10 boot loop", /for slot in 9 10; do[\s\S]*?boot_hash.*sha256sum -c/],
    ["p11/p12 vbmeta loop", /for slot in 11 12; do[\s\S]*?vbmeta_hash/],
    ["p13 userdata write", /of="\$\{disk\}p13"/],
    ["p13 userdata readback", /userdata_raw_hash.*sha256sum -c/],
    ["p14 bootstate write", /of="\$\{disk\}p14"/],
    ["p14 bootstate readback", /seed_hash.*sha256sum -c/],
  ];
  for (const [label, re] of writeReadbackRequirements) {
    if (!re.test(code)) errors.push(`missing ${label}`);
  }
  if (!code.includes('NVME_RELEASE_%s_READBACK_VERIFIED')) {
    errors.push("missing NVME_RELEASE_%s_READBACK_VERIFIED sentinel");
  }

  // 4. ESP / persist / firmware / GPT preservation assertions (fail closed).
  const forbiddenEspAndGpt: Array<[string, RegExp]> = [
    ["write to preserved p1 EFI", /of=[^\n]*p1(?![0-9])/i],
    ["write to preserved p4 persist", /of=[^\n]*p4(?![0-9])/i],
    ["write to preserved p6 firmware", /of=[^\n]*p6(?![0-9])/i],
    ["reference to preserved partition 1/4/6", /\bpart\s+(?:1|4|6)\b/],
    ["EFI reference in executable code", /\bEFI\b/i],
    ["v4mig reference in executable code", /v4mig/i],
    ["BOOTX64 reference in executable code", /BOOTX64/i],
    ["sgdisk mutation flag (-d/-n/-Z/-g/-e/-o)", /\bsgdisk\b[^\n]*\s-(?:[dnZgeo]|-zap-all|--delete|--new)\b/],
    ["mkfs/mke2fs call", /\bmk(?:fs|e2fs)\b/i],
  ];
  for (const [label, re] of forbiddenEspAndGpt) {
    if (re.test(code)) errors.push(`forbidden ESP/GPT operation: ${label}`);
  }

  // 5. TPM NV / efivar preservation assertions (fail closed).
  const forbiddenTpm: Array<[string, RegExp]> = [
    ["/dev/tpm access", /\/dev\/tpm/i],
    ["tpm2_* command", /\btpm2_/i],
    ["efivar access", /\befivar/i],
    ["TPM nvdefine/nvwrite", /\bnv(?:define|write)\b/i],
  ];
  for (const [label, re] of forbiddenTpm) {
    if (re.test(code)) errors.push(`forbidden TPM/EFI var operation: ${label}`);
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { cmd, flags } = parseFlags(process.argv.slice(2));
  if (cmd === "render") {
    const manifestJson = flags["manifest-json"];
    const outDir = flags["out-dir"];
    const unit = flags.unit ?? UNIT_609D34_TARGET.unitId;
    if (!manifestJson || !outDir) throw new Error("Usage: render --manifest-json FILE --out-dir DIR [--unit 7735hs-609d34]");
    if (unit !== UNIT_609D34_TARGET.unitId) throw new Error(`Unsupported unit target: ${unit}`);
    const input = JSON.parse(readFileSync(manifestJson, "utf8")) as RecoveryManifestInput;
    const manifestText = renderRecoveryManifest(input);
    const scriptText = renderRootInstallScript(UNIT_609D34_TARGET);
    const check = verifyRecoveryPayload({ manifestText, scriptText, target: UNIT_609D34_TARGET, expectedHashes: input });
    if (!check.ok) throw new Error(`Rendered payload failed self-check: ${check.errors.join("; ")}`);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, "recovery-manifest"), manifestText, { mode: 0o644 });
    writeFileSync(path.join(outDir, "root-install-nvme.sh"), scriptText, { mode: 0o755 });
    console.log(JSON.stringify({ ok: true, unit, build: input.build, outDir }));
  } else if (cmd === "verify") {
    const manifestPath = flags.manifest;
    const scriptPath = flags.script;
    const expectedJson = flags["expected-json"];
    if (!manifestPath || !scriptPath || !expectedJson) {
      throw new Error("Usage: verify --manifest FILE --script FILE --expected-json FILE");
    }
    const manifestText = readFileSync(manifestPath, "utf8");
    const scriptText = readFileSync(scriptPath, "utf8");
    const expectedHashes = JSON.parse(readFileSync(expectedJson, "utf8")) as RecoveryManifestInput;
    const res = verifyRecoveryPayload({ manifestText, scriptText, target: UNIT_609D34_TARGET, expectedHashes });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
  } else {
    console.error("Usage: esp-preserving-recovery.mts render|verify ...");
    process.exitCode = 2;
  }
}
