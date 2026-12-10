#!/usr/bin/env python3
"""Prepare Android target-files for local signing without access to release keys."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile


METADATA = "META/misc_info.txt"
OTA_KEYS = "META/otakeys.txt"
DEDICATED_OTA_KEY = "awai-ota-release"


def archive_receipt(archive, metadata_members):
    members = archive.infolist()
    for name in metadata_members:
        if sum(member.filename == name for member in members) != 1:
            raise ValueError(f"expected one {name} entry")
    return sorted(
        (member.filename, member.file_size, member.CRC)
        for member in members if member.filename not in metadata_members
    )


def protected_pc_layout(archive, *, reject_diagnostic_adb=False):
    """Check the protected Generic NVMe boot and OTA inputs before release operations."""
    entries = archive.infolist()

    def members(name):
        return [entry for entry in entries if entry.filename == name]

    def read_small(name, limit, purpose):
        found = members(name)
        if len(found) != 1 or not 0 < found[0].file_size <= limit:
            raise ValueError(f"expected one bounded {name} for {purpose}")
        return archive.read(found[0])

    init = members("BOOT/RAMDISK/system/bin/generic_init")
    if len(init) > 1 or (init and init[0].file_size > 32 * (1 << 20)):
        raise ValueError("invalid generic_init archive member")
    if not init or b"awai_boot_state_part_uuid" not in archive.read(init[0]):
        return "legacy"

    fstab = read_small("VENDOR/etc/fstab.generic_awai_ab", 65536, "protected A/B")
    ramdisk = read_small("VENDOR_BOOT/RAMDISK/system/etc/fstab.generic_awai_ab",
                         65536, "protected A/B")
    if fstab != ramdisk:
        raise ValueError("protected A/B fstab differs between vendor and the boot ramdisk")

    mounts = {"/system", "/vendor", "/system_dlkm", "/vendor_dlkm", "/misc"}
    remaining = mounts.copy()
    for line in fstab.decode("ascii").splitlines():
        fields = line.partition("#")[0].split()
        if len(fields) < 2 or fields[1] not in mounts:
            continue
        mount = fields[1]
        if mount not in remaining or len(fields) != 5:
            raise ValueError(f"duplicate or malformed protected A/B fstab entry for {mount}")
        if mount == "/misc":
            if fields != ["/dev/block/by-name/misc", "/misc", "emmc", "defaults", "defaults"]:
                raise ValueError("protected A/B /misc must refer to the raw boot disk partition")
        else:
            avb_flags = [flag for flag in fields[4].split(",")
                         if flag == "avb" or flag.startswith("avb=")]
            if avb_flags != ["avb=vbmeta"]:
                raise ValueError(f"protected A/B mount {mount} must declare avb=vbmeta")
        remaining.remove(mount)
    if remaining:
        raise ValueError("protected A/B fstab missing: " + ", ".join(sorted(remaining)))

    contexts = read_small("VENDOR/etc/selinux/vendor_file_contexts", 4 << 20, "protected A/B")
    ota_labels = {
        "misc": "misc_block_device",
        "super": "super_block_device",
        "boot_[ab]": "boot_block_device",
        "vendor_boot_[ab]": "boot_block_device",
        "vbmeta_[ab]": "boot_block_device",
    }
    paths = {f"/dev/block/by-name/{alias}": kind for alias, kind in ota_labels.items()}
    seen = set()
    for line in contexts.decode("utf-8").splitlines():
        fields = line.split()
        if not fields or fields[0] not in paths:
            continue
        path = fields[0]
        if path in seen or fields[1:] != [f"u:object_r:{paths[path]}:s0"]:
            raise ValueError(f"invalid protected A/B OTA label for {path}")
        seen.add(path)
    if missing := paths.keys() - seen:
        raise ValueError("protected A/B OTA labels missing: " + ", ".join(sorted(missing)))

    if members("VENDOR/etc/init/init_dev_config_override.rc"):
        raise ValueError("protected A/B hardware-detector override in vendor crosses the Treble boundary")
    hardware_rc = "SYSTEM/system_ext/etc/init/init_dev_config_override.rc"
    config = read_small(hardware_rc, 65536, "the protected A/B Generic hardware detector").splitlines()
    if b"service init_dev_config /vendor/bin/hardware_detect" not in config or not any(
        line.strip() == b"override" for line in config
    ):
        raise ValueError("protected A/B Generic hardware detector must override init_dev_config")
    security_contexts = [line.split() for line in config if line.split()[:1] == [b"seclabel"]]
    if security_contexts != [[b"seclabel", b"u:r:init_dev_config:s0"]]:
        raise ValueError("protected A/B Generic hardware detector must use the platform early-init domain")
    detector = members("VENDOR/bin/hardware_detect")
    if len(detector) != 1:
        raise ValueError("protected A/B is missing the Generic hardware detector binary")
    with archive.open(detector[0]) as binary:
        if binary.read(4) != b"\x7fELF":
            raise ValueError("protected A/B Generic hardware detector is not an ELF binary")

    if reject_diagnostic_adb:
        for entry in entries:
            if entry.filename.rsplit("/", 1)[-1] not in {"adb_keys", "awai_qa_adb.rc"}:
                continue
            upstream_link_target = b"/product/etc/security/adb_keys"
            if (
                entry.filename == "ROOT/adb_keys"
                and entry.create_system == 3
                and stat.S_ISLNK(entry.external_attr >> 16)
                and entry.file_size == len(upstream_link_target)
                and len(members(entry.filename)) == 1
                and archive.read(entry) == upstream_link_target
            ):
                continue
            raise ValueError(f"protected A/B target-files contain isolated QA ADB material: {entry.filename}")
    return "protected-v3"


def prepare(source, expected_sha256, destination, *, dedicated_ota_key=False, require_protected_pc=False):
    if os.path.lexists(destination):
        raise FileExistsError(f"destination already exists: {destination}")
    with TemporaryDirectory(dir=destination.parent, prefix=".prepare-target-files-") as directory:
        work = Path(directory)
        candidate = work / "target-files.zip"
        digest = hashlib.sha256()
        with source.open("rb") as raw, candidate.open("xb") as prepared:
            for chunk in iter(lambda: raw.read(4 * 1024 * 1024), b""):
                digest.update(chunk)
                prepared.write(chunk)
        if digest.hexdigest() != expected_sha256:
            raise ValueError("source SHA-256 differs from the build record")

        checked_members = {METADATA}
        if dedicated_ota_key:
            checked_members.add(OTA_KEYS)
        with ZipFile(candidate) as archive:
            unchanged = archive_receipt(archive, checked_members)
            metadata = archive.read(METADATA).decode("utf-8")
            if require_protected_pc and protected_pc_layout(
                    archive, reject_diagnostic_adb=True) != "protected-v3":
                raise ValueError("target-files do not use the protected A/B boot path")
        tool_entries = [line for line in metadata.splitlines() if line.startswith("avb_avbtool=")]
        if len(tool_entries) > 1 or tool_entries == ["avb_avbtool="]:
            raise ValueError("invalid avb_avbtool declaration")
        edits = {}
        if not tool_entries:
            metadata = metadata.rstrip("\n") + "\navb_avbtool=avbtool\n"
            edits[METADATA] = metadata
        if dedicated_ota_key:
            edits[OTA_KEYS] = f"{DEDICATED_OTA_KEY}.x509.pem\n"
        if edits:
            (work / "META").mkdir()
            for name, content in edits.items():
                (work / name).write_text(content, encoding="utf-8")
            subprocess.run(["zip", "-q", "-X", str(candidate), *edits], cwd=work, check=True)

        with ZipFile(candidate) as archive:
            if (archive_receipt(archive, checked_members) != unchanged
                    or archive.read(METADATA) != metadata.encode()
                    or any(archive.read(name) != content.encode() for name, content in edits.items())):
                raise ValueError("unexpected target-files member changes")
        finished = hashlib.sha256()
        with candidate.open("rb") as prepared:
            for chunk in iter(lambda: prepared.read(4 * 1024 * 1024), b""):
                finished.update(chunk)
        os.link(candidate, destination)
    receipt = {"sourceSha256": expected_sha256, "preparedSha256": finished.hexdigest(),
               "unchangedMembers": len(unchanged), "addedAvbTool": not tool_entries}
    if dedicated_ota_key:
        receipt["otaKeyRole"] = DEDICATED_OTA_KEY
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path, nargs="?")
    parser.add_argument("--source-sha256")
    parser.add_argument("--inspect-protected-pc", action="store_true",
                        help="validate protected Generic NVMe inputs without preparing an archive")
    parser.add_argument("--dedicated-ota-key", action="store_true",
                        help="stage a separately mapped OTA certificate role for local signing")
    parser.add_argument("--require-protected-pc", action="store_true",
                        help="refuse an archive without valid protected Generic NVMe inputs")
    args = parser.parse_args()
    if args.inspect_protected_pc:
        if args.destination or args.source_sha256 or args.dedicated_ota_key or args.require_protected_pc:
            parser.error("--inspect-protected-pc accepts only the source archive")
        try:
            with ZipFile(args.source) as archive:
                print(protected_pc_layout(archive))
        except (BadZipFile, OSError, ValueError) as error:
            parser.exit(1, f"{error}\n")
        return
    if not args.destination or not args.source_sha256:
        parser.error("preparation requires the destination and --source-sha256")
    try:
        receipt = prepare(args.source, args.source_sha256, args.destination.parent.resolve() / args.destination.name,
                          dedicated_ota_key=args.dedicated_ota_key,
                          require_protected_pc=args.require_protected_pc)
    except (BadZipFile, OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
