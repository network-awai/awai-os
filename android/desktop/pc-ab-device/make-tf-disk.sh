#!/bin/bash
# Awai PC: assemble and read back the disk image from Android target-files.
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: $0 TARGET_FILES STOCK_DISK OUTPUT_DISK" >&2
    exit 2
fi

target_files=$(realpath -- "$1")
stock_disk=$(realpath -- "$2")
output=$(realpath -- "$(dirname -- "$3")")/$(basename -- "$3")
test -f "$target_files"
test -f "$stock_disk"
if [[ -e "$output" || -L "$output" ]]; then
    echo "Output already exists: $output" >&2
    exit 1
fi

check_input() {
    local description=$1 path=$2 expected=$3 digest
    digest=$(sha256sum -- "$path")
    digest=${digest%% *}
    if [[ -n "$expected" && "$digest" != "$expected" ]]; then
        echo "$description SHA-256 differs from the build or signing record" >&2
        return 1
    fi
    printf '%s SHA-256 %s\n' "$description" "$digest"
}

android_root=${AWAI_ANDROID_ROOT:-/root/build/src}
host_out=${AWAI_ANDROID_HOST_OUT:-"$android_root/out/host/linux-x86"}
host_bin="$host_out/bin"
if [[ -n ${AWAI_ANDROID_HOST_OUT:-} ]]; then
    for tool in build_super_image lpmake simg2img; do
        if [[ ! -x "$host_bin/$tool" ]]; then
            echo "Missing Android host tool: $host_bin/$tool" >&2
            exit 1
        fi
    done
fi

check_input "target-files" "$target_files" "${AWAI_TARGET_FILES_SHA256:-}"
check_input "stock disk" "$stock_disk" "${AWAI_STOCK_DISK_SHA256:-}"

# Check the protected boot inputs before assembling super and cloning the disk.
layout=$(python3 - "$target_files" <<'PYTHON'
from zipfile import ZipFile
import sys

with ZipFile(sys.argv[1]) as archive:
    init = [entry for entry in archive.infolist()
            if entry.filename == "BOOT/RAMDISK/system/bin/generic_init"]
    if len(init) > 1 or (init and init[0].file_size > 32 * (1 << 20)):
        sys.exit("invalid generic_init archive member")
    if not init or b"awai_boot_state_part_uuid" not in archive.read(init[0]):
        print("legacy")
        sys.exit(0)

    copies = []
    for name in ("VENDOR/etc/fstab.generic_awai_ab", "VENDOR_BOOT/RAMDISK/system/etc/fstab.generic_awai_ab"):
        matches = [entry for entry in archive.infolist() if entry.filename == name]
        if len(matches) != 1 or not 0 < matches[0].file_size <= 65536:
            sys.exit(f"expected one small {name} for protected A/B")
        copies.append(archive.read(matches[0]).decode("ascii"))
    if copies[0] != copies[1]:
        sys.exit("protected A/B fstab differs between vendor and the boot ramdisk")
    protected_mounts = {"/system", "/vendor", "/system_dlkm", "/vendor_dlkm"}
    missing = protected_mounts.copy()
    for line in copies[0].splitlines():
        fields = line.partition("#")[0].split()
        if len(fields) < 2 or fields[1] not in protected_mounts:
            continue
        mount = fields[1]
        if mount not in missing or len(fields) != 5:
            sys.exit(f"duplicate or malformed protected A/B fstab entry for {mount}")
        flags = fields[4].split(",")
        if [flag for flag in flags if flag == "avb" or flag.startswith("avb=")] != ["avb=vbmeta"]:
            sys.exit(f"protected A/B mount {mount} must declare avb=vbmeta")
        missing.remove(mount)
    if missing:
        sys.exit("protected A/B fstab missing: " + ", ".join(sorted(missing)))

    if "VENDOR/etc/init/init_dev_config_override.rc" in archive.namelist():
        sys.exit("protected A/B hardware-detector override in vendor crosses the Treble boundary")
    hardware_rc = "SYSTEM/system_ext/etc/init/init_dev_config_override.rc"
    configs = [entry for entry in archive.infolist() if entry.filename == hardware_rc]
    if len(configs) != 1 or not 0 < configs[0].file_size <= 65536:
        sys.exit("protected A/B needs the Generic hardware detector in system_ext init before APEX bootstrap")
    config = archive.read(configs[0]).splitlines()
    if b"service init_dev_config /vendor/bin/hardware_detect" not in config or not any(
        line.strip() == b"override" for line in config
    ):
        sys.exit("protected A/B Generic hardware detector must override init_dev_config")
    security_contexts = [
        line.split() for line in config if line.split()[:1] == [b"seclabel"]
    ]
    if security_contexts != [[b"seclabel", b"u:r:init_dev_config:s0"]]:
        sys.exit("protected A/B Generic hardware detector must use the platform early-init domain")
    detector = [entry for entry in archive.infolist() if entry.filename == "VENDOR/bin/hardware_detect"]
    if len(detector) != 1:
        sys.exit("protected A/B is missing the Generic hardware detector binary")
    with archive.open(detector[0]) as binary:
        if binary.read(4) != b"\x7fELF":
            sys.exit("protected A/B Generic hardware detector is not an ELF binary")
    print("protected-v3")
PYTHON
)

export PATH="$host_bin:$android_root/prebuilts/jdk/jdk21/linux-x86/bin:$PATH"
if [[ -n ${AWAI_ANDROID_HOST_OUT:-} ]]; then
    export LD_LIBRARY_PATH="$host_out/lib64${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
workspace=$(mktemp -d "$(dirname -- "$output")/.awai-tf-disk.XXXXXX")
trap 'rm -rf -- "$workspace"' EXIT
candidate="$workspace/disk.img"
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
unzip -q "$target_files" "IMAGES/boot.img" "IMAGES/vendor_boot.img" -d "$workspace"
if ! build_super_image "$target_files" "$workspace/super.img" > "$workspace/super.log" 2>&1; then
    tail -n 15 "$workspace/super.log" >&2
    exit 1
fi
python3 - "$workspace/super.img" "$workspace/super.raw" <<'PYTHON'
from pathlib import Path
import subprocess
import sys

image, raw = map(Path, sys.argv[1:])
with image.open("rb") as source:
    magic = source.read(4)
if len(magic) != 4:
    sys.exit("build_super_image did not produce a complete image header")
# Android sparse images start with little-endian magic 0xED26FF3A.
if magic == bytes.fromhex("3aff26ed"):
    subprocess.run(["simg2img", str(image), str(raw)], check=True)
else:
    image.rename(raw)
PYTHON

cp --sparse=always -- "$stock_disk" "$candidate"
python3 - "$candidate" "$workspace" "$target_files" "$script_dir" "$layout" <<'PY'
from collections import Counter
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from zipfile import ZipFile

disk, workspace, target_files, script_dir = map(Path, sys.argv[1:5])
v3 = sys.argv[5] == "protected-v3"
partitions = {
    "boot_a": "IMAGES/boot.img",
    "boot_b": "IMAGES/boot.img",
    "vendor_boot_a": "IMAGES/vendor_boot.img",
    "vendor_boot_b": "IMAGES/vendor_boot.img",
    "super": "super.raw",
}

table = subprocess.check_output(["/usr/sbin/sgdisk", "-p", str(disk)], text=True,
                                env={**os.environ, "LC_ALL": "C"})
sector = re.search(r"^(?:Sector size \(logical(?:/physical)?\)|Logical sector size): "
                   r"(\d+)(?:\s*(?:bytes\s*)?/\s*\d+)? bytes$", table, re.MULTILINE)
if not sector or int(sector[1]) != 512:
    sys.exit("expected a stock disk image with 512-byte logical sectors")
rows = re.findall(r"^\s*\d+\s+(\d+)\s+(\d+)\s+\S+\s+\S+\s+(\S+)\s+(\S+)\s*$",
                  table, re.MULTILINE)
names = Counter(name for _, _, _, name in rows)
extents = sorted((int(start), int(end)) for start, end, _, _ in rows)
if any(right_start <= left_end for (_, left_end), (right_start, _) in zip(extents, extents[1:])):
    sys.exit("stock disk contains overlapping partition extents")
root_names = ("vbmeta", "vbmeta_system", "vbmeta_vendor")
esp = None
with ZipFile(target_files) as archive:
    if v3 != (names["awai_boot_state"] == 1) or names["awai_boot_state"] > 1:
        sys.exit("verified boot-state layout does not match target-files")
    efi_inputs = ("AWAI_PRODUCT_EFI", "AWAI_PRODUCT_EFI_SHA256",
                  "AWAI_PRODUCT_EFI_CERT", "AWAI_PRODUCT_EFI_CERT_SHA256")
    seed_inputs = ("AWAI_BOOT_STATE_SEED", "AWAI_BOOT_STATE_SEED_SHA256")
    if v3:
        if not os.environ.get("AWAI_TARGET_FILES_SHA256") or not os.environ.get("AWAI_STOCK_DISK_SHA256"):
            sys.exit("protected A/B factory image requires target-files and disk digests")
        if not all(os.environ.get(name) for name in efi_inputs):
            sys.exit("protected A/B factory image requires the signed product EFI and certificate pins")
        properties = archive.read("SYSTEM/build.prop").decode().splitlines()
        for key, value in (("ro.build.type", "user"), ("ro.build.tags", "release-keys")):
            if [line for line in properties if line.startswith(key + "=")] != [f"{key}={value}"]:
                sys.exit("protected A/B factory image requires release-key user target-files")
        efi_extents = [(start, end) for start, end, type_code, name in rows
                       if type_code.upper() == "EF00" and name == "EFI"]
        if len(efi_extents) != 1 or names["EFI"] != 1:
            sys.exit("expected one named EFI System Partition")
        esp = efi_extents[0]
        if not all(os.environ.get(name) for name in seed_inputs):
            sys.exit("protected A/B factory image requires the boot-state seed and its SHA-256")
        first, last, type_code, _ = next(row for row in rows if row[3] == "awai_boot_state")
        if type_code.upper() != "8300" or int(first) % 2048 or int(last) - int(first) + 1 != 2048:
            sys.exit("expected a 1 MiB aligned Linux data boot-state partition")
        with Path(os.environ["AWAI_BOOT_STATE_SEED"]).open("rb") as source:
            seed = source.read((1 << 20) + 1)
        if len(seed) != (1 << 20) or hashlib.sha256(seed).hexdigest() != os.environ["AWAI_BOOT_STATE_SEED_SHA256"]:
            sys.exit("boot-state seed size or SHA-256 differs from the factory seed record")
        (workspace / "factory-boot-state.img").write_bytes(seed)
        partitions["awai_boot_state"] = "factory-boot-state.img"
    elif any(os.environ.get(name) for name in efi_inputs + seed_inputs):
        sys.exit("product EFI and boot-state seed inputs require protected A/B target-files")
    avb_properties = [
        value for line in archive.read("META/misc_info.txt").decode().splitlines()
        for key, _, value in (line.strip().partition("="),) if key == "avb_enable"
    ]
    if avb_properties not in ([], ["false"], ["true"]):
        sys.exit("invalid or duplicate target-files avb_enable value")
    avb_enabled = avb_properties == ["true"]
    members = [
        name for name in archive.namelist() if re.fullmatch(r"IMAGES/vbmeta[^/]*\.img", name)
    ]
    allowed = {f"IMAGES/{root}.img": root for root in root_names}
    if len(members) != len(set(members)) or set(members) - allowed.keys():
        sys.exit("invalid or duplicate target-files vbmeta images")
    if v3 and not avb_enabled:
        sys.exit("protected A/B factory image requires Android Verified Boot")
    if avb_enabled != ("IMAGES/vbmeta.img" in members) or (members and not avb_enabled):
        sys.exit("target-files avb_enable and vbmeta images do not match")
    expected_slots = {
        f"{allowed[member]}_{slot}" for member in members for slot in ("a", "b")
    }
    actual_slots = {
        name for name in names if re.match(r"^vbmeta(?:_|$)", name, re.IGNORECASE)
    }
    if expected_slots != actual_slots or any(names[name] != 1 for name in expected_slots):
        sys.exit("stock disk vbmeta slots do not match target-files")
    for member in members:
        root = allowed[member]
        with archive.open(member) as payload, (workspace / member).open("xb") as image:
            header = payload.read(256)
            if len(header) != 256 or not header.startswith(b"AVB0"):
                sys.exit(f"{member}: expected a raw AVB header")
            image.write(header)
            shutil.copyfileobj(payload, image)
        for slot in ("a", "b"):
            partitions[f"{root}_{slot}"] = member
if any(names[name] != 1 for name in partitions):
    sys.exit("expected one partition for each required payload")
ranges = {name: (int(start), int(end)) for start, end, _, name in rows if name in partitions}
if esp:
    subprocess.run([sys.executable, script_dir / "install-product-efi.py", disk, *esp], check=True)

def write_payload(image, source, expected, hole_tool):
    chunk_bytes = 4 << 20
    zeroes = bytes(chunk_bytes)
    for chunk in iter(lambda: source.read(chunk_bytes), b""):
        expected.update(chunk)
        if hole_tool and chunk == zeroes[:len(chunk)]:
            # Seeking alone would leave stale bytes from the stock image. Punching a
            # hole clears this exact range, including its partial filesystem blocks.
            image.flush()
            result = subprocess.run(
                [hole_tool, "--punch-hole", "--offset", str(image.tell()),
                 "--length", str(len(chunk)), "--", image.name],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            if result.returncode == 0:
                image.seek(len(chunk), os.SEEK_CUR)
                continue
            hole_tool = None
        image.write(chunk)
    return hole_tool


hole_tool = shutil.which("fallocate")
with disk.open("r+b") as image:
    disk_size = disk.stat().st_size
    for name, member in partitions.items():
        start, end = ranges[name]
        payload = workspace / member
        size = payload.stat().st_size
        if end < start or size <= 0 or size > (end - start + 1)*512 or (end + 1)*512 > disk_size:
            sys.exit(f"{name}: invalid disk range or payload size")
        expected = hashlib.sha256()
        actual = hashlib.sha256()
        image.seek(start*512)
        with payload.open("rb") as source:
            hole_tool = write_payload(image, source, expected, hole_tool)
        image.flush()
        image.seek(start*512)
        remaining = size
        while remaining:
            chunk = image.read(min(remaining, 8 << 20))
            if not chunk:
                sys.exit(f"{name}: short read after writing disk image")
            actual.update(chunk)
            remaining -= len(chunk)
        if actual.digest() != expected.digest():
            sys.exit(f"{name}: readback mismatch")
        print(name, size, actual.hexdigest())
    os.fsync(image.fileno())
PY

digest=$(sha256sum -- "$candidate")
# Publish only after all checks. The hard link refuses an existing destination atomically.
ln -T -- "$candidate" "$output"
printf '%s  %s\n' "${digest%% *}" "$output"
