#!/usr/bin/env python3
"""Owner-approved AWAI-4332 (4332-relocate): relocate p13 userdata after p14 awai_boot_state.

Deterministic, fail-closed GPT relocation utility:
- Keeps Disk GUID, p1..p12, and p14 (awai_boot_state) bit-for-bit unchanged.
- Expands backup GPT header to disk end (sgdisk -e).
- Moves p13 (userdata) from LBA 26877952..60432383 (16 GiB) to aligned LBA 60434432..aligned disk end,
  preserving its partition type GUID and unique partition GUID.
- Zeroes the first 16 MiB at the new p13 start (LBA 60434432) and the first 1 MiB at old LBA 26877952
  (clearing the stale ext4 header), then by default formats the relocated p13 as Android-compatible ext4
  (encrypt, quota, metadata_csum, 64bit, 4 KiB blocks) via mke2fs -E offset=... so unmodified shipped
  7735HS images (whose /vendor/etc/fstab omits `formattable`) mount full-disk /data on first boot without
  triggering `init_user0_failed` -> recovery. Pass --no-format for zero-only relocation.
- Does NOT modify p5 (awai_ab_metadata) or p14 (awai_boot_state).
- Re-reads GPT, ext4 superblock (when formatted), and p14 bytes after mutation and fails closed on any drift.

--copy keeps the data instead (AWAI-4332, installed units): it saves the GPT, moves only the backup GPT
to the disk end, copies the 16 GiB of p13 byte for byte to LBA 60434432, reads the copy back against the
source, and only then points p13 at the new range. Nothing is zeroed or formatted and the old range is
left as it was, so --rollback BACKUP restores the old GPT and with it the old /data. With metadata
encryption the copy stays readable (dm-default-key IVs count from the start of the partition); the
filesystem keeps its 16 GiB until the build's awai_userdata_grow step grows it online on the next boot.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import stat
import struct
import subprocess
import sys
from typing import Any

SECTOR_SIZE = 512
ALIGN_SECTORS = 2048  # 1 MiB alignment
EXT4_BLOCK_SIZE = 4096
EXT4_INODE_SIZE = 256
EXT4_MAGIC = 0xEF53
EXT4_INCOMPAT_64BIT = 0x0080
EXT4_INCOMPAT_ENCRYPT = 0x10000
EXT4_RO_COMPAT_QUOTA = 0x0100
EXT4_RO_COMPAT_METADATA_CSUM = 0x0400
EXT4_FEATURES = (
    "has_journal,ext_attr,resize_inode,dir_index,filetype,extent,64bit,flex_bg,"
    "encrypt,sparse_super,large_file,huge_file,dir_nlink,extra_isize,quota,metadata_csum"
)
EXPECTED_DISK_GUID = "DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D"
OLD_P13_START = 26877952
OLD_P13_END = 60432383
OLD_P13_SECTORS = 33554432  # 16 GiB
P14_START = 60432384
P14_END = 60434431
P14_SECTORS = 2048  # 1 MiB
NEW_P13_START = 60434432
NEW_HEAD_ZERO_BYTES = 16 * 1024 * 1024  # 16 MiB
OLD_HEAD_ZERO_BYTES = 1 * 1024 * 1024  # 1 MiB
GPT_BACKUP_SECTORS = 33  # 32 partition array sectors + 1 backup header sector


class RelocateError(RuntimeError):
    """Raised when any fail-closed pre-check, mutation, or post-check fails."""


def find_sgdisk(env: dict[str, str] | None = None) -> str:
    path = (env or os.environ).get("PATH")
    found = shutil.which("sgdisk", path=path)
    if found:
        return found
    if os.path.exists("/usr/sbin/sgdisk"):
        return "/usr/sbin/sgdisk"
    raise RelocateError("sgdisk binary not found in PATH or /usr/sbin/sgdisk")


def find_mke2fs(env: dict[str, str] | None = None) -> str:
    path = (env or os.environ).get("PATH")
    found = shutil.which("mke2fs", path=path)
    if found:
        return found
    for candidate in ("/usr/sbin/mke2fs", "/sbin/mke2fs"):
        if os.path.exists(candidate):
            return candidate
    raise RelocateError("mke2fs binary not found in PATH or /usr/sbin/mke2fs")


def format_ext4_partition(
    mke2fs_bin: str,
    target: str | os.PathLike[str],
    start_lba: int,
    sectors: int,
    env: dict[str, str] | None = None,
) -> int:
    if (sectors * SECTOR_SIZE) % EXT4_BLOCK_SIZE != 0:
        raise RelocateError(f"p13 size ({sectors} sectors) is not a multiple of {EXT4_BLOCK_SIZE} bytes")
    blocks_4k = (sectors * SECTOR_SIZE) // EXT4_BLOCK_SIZE
    offset_bytes = start_lba * SECTOR_SIZE
    run_env = dict(os.environ if env is None else env)
    run_env["LC_ALL"] = "C"
    proc = subprocess.run(
        [
            mke2fs_bin,
            "-q",
            "-t",
            "ext4",
            "-b",
            str(EXT4_BLOCK_SIZE),
            "-I",
            str(EXT4_INODE_SIZE),
            "-O",
            EXT4_FEATURES,
            "-E",
            f"offset={offset_bytes},nodiscard,lazy_itable_init=1,lazy_journal_init=1",
            "-F",
            os.fspath(target),
            str(blocks_4k),
        ],
        capture_output=True,
        text=True,
        env=run_env,
    )
    if proc.returncode != 0:
        detail = (proc.stdout + "\n" + proc.stderr).strip()[-1000:]
        raise RelocateError(f"mke2fs failed (exit {proc.returncode}): {detail}")
    return blocks_4k


def verify_ext4_superblock(target: str | os.PathLike[str], start_lba: int, expected_blocks: int) -> None:
    with open(target, "rb") as f:
        f.seek(start_lba * SECTOR_SIZE + 1024)
        sb = f.read(1024)
    if len(sb) < 344:
        raise RelocateError("post-check failed: truncated ext4 superblock")
    magic = struct.unpack_from("<H", sb, 0x38)[0]
    if magic != EXT4_MAGIC:
        raise RelocateError(f"post-check failed: ext4 magic mismatch (got {magic:#x}, expected {EXT4_MAGIC:#x})")
    log_block_size = struct.unpack_from("<I", sb, 0x18)[0]
    block_size = 1024 << log_block_size
    if block_size != EXT4_BLOCK_SIZE:
        raise RelocateError(f"post-check failed: ext4 block size {block_size} != {EXT4_BLOCK_SIZE}")
    blocks_lo = struct.unpack_from("<I", sb, 0x04)[0]
    blocks_hi = struct.unpack_from("<I", sb, 0x150)[0]
    blocks = blocks_lo | (blocks_hi << 32)
    if blocks != expected_blocks:
        raise RelocateError(f"post-check failed: ext4 block count {blocks} != {expected_blocks}")
    incompat = struct.unpack_from("<I", sb, 0x60)[0]
    ro_compat = struct.unpack_from("<I", sb, 0x64)[0]
    req_incompat = EXT4_INCOMPAT_64BIT | EXT4_INCOMPAT_ENCRYPT
    if (incompat & req_incompat) != req_incompat:
        raise RelocateError(
            f"post-check failed: ext4 incompat flags {incompat:#x} missing required bits {req_incompat:#x}"
        )
    req_ro_compat = EXT4_RO_COMPAT_QUOTA | EXT4_RO_COMPAT_METADATA_CSUM
    if (ro_compat & req_ro_compat) != req_ro_compat:
        raise RelocateError(
            f"post-check failed: ext4 ro_compat flags {ro_compat:#x} missing required bits {req_ro_compat:#x}"
        )


def run_sgdisk(sgdisk_bin: str, args: list[str], env: dict[str, str] | None = None) -> str:
    run_env = dict(os.environ if env is None else env)
    run_env["LC_ALL"] = "C"
    proc = subprocess.run(
        [sgdisk_bin, *args],
        capture_output=True,
        text=True,
        env=run_env,
    )
    if proc.returncode != 0:
        detail = (proc.stdout + "\n" + proc.stderr).strip()[-1000:]
        raise RelocateError(f"sgdisk {' '.join(args)} failed (exit {proc.returncode}): {detail}")
    return proc.stdout


def parse_gpt_print(text: str) -> dict[str, Any]:
    disk_m = re.search(r"^Disk\s+.+?:\s+(\d+)\s+sectors\b", text, re.MULTILINE)
    if not disk_m:
        raise RelocateError("unable to parse total sector count from sgdisk -p")
    total_sectors = int(disk_m.group(1))

    sec_m = re.search(
        r"^(?:Sector size \(logical(?:/physical)?\)|Logical sector size):\s*(\d+)(?:\s*/\s*\d+)?\s+bytes$",
        text,
        re.MULTILINE,
    )
    if not sec_m or int(sec_m.group(1)) != SECTOR_SIZE:
        raise RelocateError("expected 512-byte logical sector size")

    guid_m = re.search(r"^Disk identifier \(GUID\):\s*([0-9A-Fa-f-]{36})\s*$", text, re.MULTILINE)
    if not guid_m:
        raise RelocateError("unable to parse Disk GUID from sgdisk -p")
    disk_guid = guid_m.group(1).upper()

    usable_m = re.search(
        r"^First usable sector is (\d+), last usable sector is (\d+)\s*$", text, re.MULTILINE
    )
    if not usable_m:
        raise RelocateError("unable to parse usable sector bounds from sgdisk -p")
    first_usable = int(usable_m.group(1))
    last_usable = int(usable_m.group(2))

    partitions: dict[int, dict[str, Any]] = {}
    row_re = re.compile(
        r"^\s*(\d+)\s+(\d+)\s+(\d+)\s+[\d.]+\s+\S+\s+([0-9A-Fa-f]{4})(?:\s+(.*?))?\s*$"
    )
    for line in text.splitlines():
        m = row_re.match(line)
        if not m:
            continue
        num = int(m.group(1))
        start = int(m.group(2))
        end = int(m.group(3))
        code = m.group(4).upper()
        name = (m.group(5) or "").strip()
        if num in partitions:
            raise RelocateError(f"duplicate partition number {num} in GPT")
        partitions[num] = {
            "number": num,
            "start": start,
            "end": end,
            "sectors": end - start + 1,
            "code": code,
            "name": name,
        }
    return {
        "totalSectors": total_sectors,
        "diskGuid": disk_guid,
        "firstUsable": first_usable,
        "lastUsable": last_usable,
        "partitions": partitions,
    }


def parse_part_info(text: str, number: int) -> dict[str, Any]:
    type_m = re.search(r"^Partition GUID code:\s*([0-9A-Fa-f-]{36})\b", text, re.MULTILINE)
    part_m = re.search(r"^Partition unique GUID:\s*([0-9A-Fa-f-]{36})\b", text, re.MULTILINE)
    first_m = re.search(r"^First sector:\s*(\d+)\b", text, re.MULTILINE)
    last_m = re.search(r"^Last sector:\s*(\d+)\b", text, re.MULTILINE)
    attr_m = re.search(r"^Attribute flags:\s*([0-9A-Fa-f]+)\s*$", text, re.MULTILINE)
    name_m = re.search(r"^Partition name:\s*'(.*)'\s*$", text, re.MULTILINE)
    if not (type_m and part_m and first_m and last_m and name_m):
        raise RelocateError(f"unable to parse sgdisk -i {number} output")
    start = int(first_m.group(1))
    end = int(last_m.group(1))
    return {
        "number": number,
        "typeGuid": type_m.group(1).upper(),
        "partGuid": part_m.group(1).upper(),
        "start": start,
        "end": end,
        "sectors": end - start + 1,
        "attributes": attr_m.group(1).upper() if attr_m else "0000000000000000",
        "name": name_m.group(1),
    }


def read_snapshot(sgdisk_bin: str, target: str, env: dict[str, str] | None = None) -> dict[str, Any]:
    gpt = parse_gpt_print(run_sgdisk(sgdisk_bin, ["-p", target], env=env))
    details: dict[int, dict[str, Any]] = {}
    for num in sorted(gpt["partitions"]):
        info = parse_part_info(run_sgdisk(sgdisk_bin, ["-i", str(num), target], env=env), num)
        p_row = gpt["partitions"][num]
        if (
            info["start"] != p_row["start"]
            or info["end"] != p_row["end"]
            or info["name"] != p_row["name"]
        ):
            raise RelocateError(f"sgdisk -p and -i mismatch for partition {num}")
        details[num] = info
    gpt["details"] = details
    return gpt


def read_range_sha256(target: str, start_lba: int, sectors: int) -> str:
    h = hashlib.sha256()
    remaining = sectors * SECTOR_SIZE
    with open(target, "rb") as f:
        f.seek(start_lba * SECTOR_SIZE)
        while remaining > 0:
            chunk = f.read(min(1024 * 1024, remaining))
            if not chunk:
                raise RelocateError(
                    f"unexpected EOF reading LBA {start_lba} (+{sectors} sectors) from {target}"
                )
            h.update(chunk)
            remaining -= len(chunk)
    return h.hexdigest()


def zero_range(target: str, start_lba: int, num_bytes: int) -> None:
    buf = bytes(min(1024 * 1024, num_bytes))
    remaining = num_bytes
    with open(target, "r+b") as f:
        f.seek(start_lba * SECTOR_SIZE)
        while remaining > 0:
            n = min(len(buf), remaining)
            f.write(buf[:n])
            remaining -= n
        f.flush()
        os.fsync(f.fileno())


COPY_CHUNK_BYTES = 4 * 1024 * 1024


def _drop_cache(f) -> None:
    try:
        os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)
    except (AttributeError, OSError):
        pass


def copy_range(target: str, src_lba: int, dst_lba: int, sectors: int) -> str:
    """Copy sectors from src_lba to dst_lba (non-overlapping), fsync, then read the copy back and compare.

    An all-zero source chunk is not written when the destination chunk already reads as zero, so a
    sparse test image stays sparse; on a disk the comparison still covers every byte. Returns the
    SHA-256 of the copied range."""
    total = sectors * SECTOR_SIZE
    if src_lba < dst_lba < src_lba + sectors or dst_lba < src_lba < dst_lba + sectors:
        raise RelocateError("copy source and destination overlap")
    zero = bytes(COPY_CHUNK_BYTES)
    h = hashlib.sha256()
    with open(target, "r+b", buffering=0) as f:
        done = 0
        while done < total:
            n = min(COPY_CHUNK_BYTES, total - done)
            f.seek(src_lba * SECTOR_SIZE + done)
            chunk = f.read(n)
            if len(chunk) != n:
                raise RelocateError(f"short read at source LBA {src_lba} + {done} bytes")
            h.update(chunk)
            f.seek(dst_lba * SECTOR_SIZE + done)
            if chunk == zero[:n]:
                current = f.read(n)
                if current == chunk:
                    done += n
                    continue
                f.seek(dst_lba * SECTOR_SIZE + done)
            if f.write(chunk) != n:
                raise RelocateError(f"short write at destination LBA {dst_lba} + {done} bytes")
            done += n
        os.fsync(f.fileno())
        _drop_cache(f)
        done = 0
        while done < total:
            n = min(COPY_CHUNK_BYTES, total - done)
            f.seek(src_lba * SECTOR_SIZE + done)
            a = f.read(n)
            f.seek(dst_lba * SECTOR_SIZE + done)
            b = f.read(n)
            if a != b or len(a) != n:
                raise RelocateError(f"copy verification failed at offset {done} of the userdata range")
            done += n
    return h.hexdigest()


def aligned_end_lba(last_usable_lba: int) -> int:
    # Inclusive end LBA such that (end + 1) is 2048-sector (1 MiB) aligned and <= last_usable_lba + 1.
    return ((last_usable_lba + 1) // ALIGN_SECTORS) * ALIGN_SECTORS - 1


def relocate_userdata(
    target: str,
    *,
    allow_any_guid: bool = False,
    format_ext4: bool = True,
    copy_data: bool = False,
    gpt_backup: str | None = None,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    if copy_data:
        format_ext4 = False
        if not gpt_backup:
            raise RelocateError("--copy needs --gpt-backup PATH so the move can be rolled back")
    if gpt_backup and os.path.exists(gpt_backup):
        raise RelocateError(f"GPT backup already exists, refusing to overwrite: {gpt_backup}")
    target_path = pathlib.Path(target)
    if not target_path.exists():
        raise RelocateError(f"target does not exist: {target}")
    st = os.stat(target)
    if not (stat.S_ISREG(st.st_mode) or stat.S_ISBLK(st.st_mode)):
        raise RelocateError(f"target must be a regular file or block device: {target}")

    sgdisk_bin = find_sgdisk(env)
    before = read_snapshot(sgdisk_bin, target, env=env)

    # Fail-closed pre-checks
    if not allow_any_guid and before["diskGuid"] != EXPECTED_DISK_GUID:
        raise RelocateError(
            f"Disk GUID mismatch: got {before['diskGuid']}, expected {EXPECTED_DISK_GUID}"
        )

    details = before["details"]
    if 13 not in details:
        raise RelocateError("p13 (userdata) missing from GPT")
    if 14 not in details:
        raise RelocateError("p14 (awai_boot_state) missing from GPT")

    p13 = details[13]
    if (
        p13["name"] != "userdata"
        or p13["start"] != OLD_P13_START
        or p13["end"] != OLD_P13_END
        or p13["sectors"] != OLD_P13_SECTORS
    ):
        raise RelocateError(
            f"p13 pre-check failed: got name={p13['name']!r} {p13['start']}..{p13['end']} "
            f"({p13['sectors']} sectors), expected 'userdata' {OLD_P13_START}..{OLD_P13_END} "
            f"({OLD_P13_SECTORS} sectors)"
        )

    p14 = details[14]
    if (
        p14["name"] != "awai_boot_state"
        or p14["start"] != P14_START
        or p14["end"] != P14_END
        or p14["sectors"] != P14_SECTORS
    ):
        raise RelocateError(
            f"p14 pre-check failed: got name={p14['name']!r} {p14['start']}..{p14['end']} "
            f"({p14['sectors']} sectors), expected 'awai_boot_state' {P14_START}..{P14_END} "
            f"({P14_SECTORS} sectors)"
        )

    for num, info in details.items():
        if num in (13, 14):
            continue
        if num > 14 or info["end"] >= OLD_P13_START:
            raise RelocateError(
                f"unexpected partition p{num} ({info['name']!r} {info['start']}..{info['end']}) "
                f"overlaps relocation zone or lies beyond p14"
            )

    total_sectors = before["totalSectors"]
    expected_last_usable = total_sectors - GPT_BACKUP_SECTORS - 1
    new_end = aligned_end_lba(expected_last_usable)
    new_sectors = new_end - NEW_P13_START + 1
    if new_sectors <= OLD_P13_SECTORS:
        raise RelocateError(
            f"disk too small for userdata relocation: aligned sectors after LBA {NEW_P13_START} = "
            f"{new_sectors} (<= {OLD_P13_SECTORS}, 16 GiB)"
        )

    # Pre-mutation snapshot of p1..p12 + p14 definitions and p14 raw bytes
    preserved_before = {num: details[num] for num in sorted(details) if num != 13}
    p14_sha_before = read_range_sha256(target, P14_START, P14_SECTORS)

    # 0. Keep the current GPT for --rollback (copy mode).
    if gpt_backup:
        run_sgdisk(sgdisk_bin, [f"--backup={gpt_backup}", target], env=env)

    # 1. Relocate backup GPT header to disk end (the old backup GPT lies inside the new p13 range)
    run_sgdisk(sgdisk_bin, ["-e", target], env=env)

    # 1b. Copy mode: copy the data before the GPT points at it; a stop before step 2 leaves the old
    #     layout in use and the copy unused.
    copy_sha256: str | None = None
    if copy_data:
        copy_sha256 = copy_range(target, OLD_P13_START, NEW_P13_START, OLD_P13_SECTORS)

    # 2. Delete p13 and recreate p13 at 60434432..new_end preserving type GUID, unique GUID, and name
    run_sgdisk(
        sgdisk_bin,
        [
            "-d",
            "13",
            "-n",
            f"13:{NEW_P13_START}:{new_end}",
            "-t",
            f"13:{p13['typeGuid']}",
            "-u",
            f"13:{p13['partGuid']}",
            "-c",
            "13:userdata",
            target,
        ],
        env=env,
    )

    # 3. Zero first 16 MiB of new p13 and first 1 MiB of old p13 (never touching p5 or p14).
    #    Copy mode zeroes nothing: the new head holds the copied data and the old range is the rollback.
    if not copy_data:
        zero_range(target, NEW_P13_START, NEW_HEAD_ZERO_BYTES)
        zero_range(target, OLD_P13_START, OLD_HEAD_ZERO_BYTES)

    # 3b. Format new p13 as Android-compatible ext4 (encrypt, quota, metadata_csum) so unmodified
    #     shipped 7735HS images (whose fstab omits `formattable`) mount /data on first boot.
    ext4_blocks: int | None = None
    if format_ext4:
        mke2fs_bin = find_mke2fs(env)
        ext4_blocks = format_ext4_partition(mke2fs_bin, target, NEW_P13_START, new_sectors, env=env)

    # 4. Fail-closed post-relocation verification
    after = read_snapshot(sgdisk_bin, target, env=env)
    if after["diskGuid"] != before["diskGuid"]:
        raise RelocateError(
            f"post-check failed: Disk GUID changed {before['diskGuid']} -> {after['diskGuid']}"
        )

    preserved_after = {num: after["details"][num] for num in sorted(after["details"]) if num != 13}
    if preserved_after != preserved_before:
        raise RelocateError("post-check failed: one or more p1..p12 or p14 GPT entries changed")

    if 13 not in after["details"]:
        raise RelocateError("post-check failed: relocated p13 missing")
    new_p13 = after["details"][13]
    if (
        new_p13["name"] != "userdata"
        or new_p13["start"] != NEW_P13_START
        or new_p13["end"] != new_end
        or new_p13["sectors"] != new_sectors
        or new_p13["typeGuid"] != p13["typeGuid"]
        or new_p13["partGuid"] != p13["partGuid"]
    ):
        raise RelocateError(f"post-check failed: relocated p13 mismatch: {new_p13}")

    if format_ext4 and ext4_blocks is not None:
        verify_ext4_superblock(target, NEW_P13_START, ext4_blocks)

    p14_sha_after = read_range_sha256(target, P14_START, P14_SECTORS)
    if p14_sha_after != p14_sha_before:
        raise RelocateError(
            f"post-check failed: p14 awai_boot_state SHA-256 changed {p14_sha_before} -> {p14_sha_after}"
        )

    return {
        "ok": True,
        "target": str(target),
        "diskGuid": after["diskGuid"],
        "totalSectors": after["totalSectors"],
        "lastUsableSector": after["lastUsable"],
        "oldUserdata": {
            "start": p13["start"],
            "end": p13["end"],
            "sectors": p13["sectors"],
            "bytes": p13["sectors"] * SECTOR_SIZE,
            "typeGuid": p13["typeGuid"],
            "partGuid": p13["partGuid"],
        },
        "newUserdata": {
            "start": new_p13["start"],
            "end": new_p13["end"],
            "sectors": new_p13["sectors"],
            "bytes": new_p13["sectors"] * SECTOR_SIZE,
            "typeGuid": new_p13["typeGuid"],
            "partGuid": new_p13["partGuid"],
        },
        "formattedExt4": format_ext4,
        "ext4BlockSize": EXT4_BLOCK_SIZE if format_ext4 else None,
        "ext4BlockCount": ext4_blocks,
        "p14Sha256Before": p14_sha_before,
        "p14Sha256After": p14_sha_after,
        "p14Unchanged": True,
        "preservedPartitions": sorted(preserved_after.keys()),
        "zeroedNewHeadBytes": 0 if copy_data else NEW_HEAD_ZERO_BYTES,
        "zeroedOldHeadBytes": 0 if copy_data else OLD_HEAD_ZERO_BYTES,
        "copiedData": copy_data,
        "copiedSha256": copy_sha256,
        "gptBackup": gpt_backup,
    }


def rollback_userdata(
    target: str,
    gpt_backup: str | None,
    *,
    allow_any_guid: bool = False,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Undo a --copy move: p13 is the old 16 GiB range again.

    With a saved GPT it is restored as saved. Without one (the installer's move keeps no file), p13
    is recreated at the old range with its current type and unique GUIDs, which is the same entry.
    The old range was never written by --copy, so /data returns as it was at the move. Anything
    written to /data after the move is not carried back. p14 bytes must not change."""
    if gpt_backup is not None and not os.path.isfile(gpt_backup):
        raise RelocateError(f"GPT backup not found: {gpt_backup}")
    sgdisk_bin = find_sgdisk(env)
    current = read_snapshot(sgdisk_bin, target, env=env)
    if not allow_any_guid and current["diskGuid"] != EXPECTED_DISK_GUID:
        raise RelocateError(f"Disk GUID mismatch: got {current['diskGuid']}, expected {EXPECTED_DISK_GUID}")
    p13 = current["details"].get(13)
    if not p13 or p13["name"] != "userdata" or p13["start"] != NEW_P13_START:
        raise RelocateError(f"p13 is not the relocated userdata, nothing to roll back: {p13}")
    p14_sha_before = read_range_sha256(target, P14_START, P14_SECTORS)
    preserved_before = {n: i for n, i in current["details"].items() if n != 13}

    if gpt_backup is not None:
        run_sgdisk(sgdisk_bin, [f"--load-backup={gpt_backup}", target], env=env)
        run_sgdisk(sgdisk_bin, ["-e", target], env=env)
    else:
        run_sgdisk(
            sgdisk_bin,
            [
                "-d",
                "13",
                "-n",
                f"13:{OLD_P13_START}:{OLD_P13_END}",
                "-t",
                f"13:{p13['typeGuid']}",
                "-u",
                f"13:{p13['partGuid']}",
                "-c",
                "13:userdata",
                target,
            ],
            env=env,
        )

    after = read_snapshot(sgdisk_bin, target, env=env)
    if after["diskGuid"] != current["diskGuid"]:
        raise RelocateError("post-check failed: Disk GUID changed during rollback")
    old = after["details"].get(13)
    if (
        not old
        or old["name"] != "userdata"
        or old["start"] != OLD_P13_START
        or old["end"] != OLD_P13_END
        or old["partGuid"] != p13["partGuid"]
        or old["typeGuid"] != p13["typeGuid"]
    ):
        raise RelocateError(f"post-check failed: restored p13 is not the old userdata range: {old}")
    if {n: i for n, i in after["details"].items() if n != 13} != preserved_before:
        raise RelocateError("post-check failed: rollback changed partitions other than p13")
    p14_sha_after = read_range_sha256(target, P14_START, P14_SECTORS)
    if p14_sha_after != p14_sha_before:
        raise RelocateError("post-check failed: p14 awai_boot_state changed during rollback")
    return {
        "ok": True,
        "rolledBack": True,
        "target": str(target),
        "diskGuid": after["diskGuid"],
        "userdata": {"start": old["start"], "end": old["end"], "sectors": old["sectors"]},
        "p14Sha256": p14_sha_after,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="AWAI-4332 (4332-relocate): relocate p13 userdata after p14 awai_boot_state."
    )
    parser.add_argument("target", help="Target disk image or block device path")
    parser.add_argument(
        "--allow-any-guid",
        action="store_true",
        help="Allow a Disk GUID other than DE8E770F-775E-4D96-8ACD-E3AF4ED8DF1D (for unit tests only)",
    )
    parser.add_argument(
        "--no-format",
        action="store_true",
        help="Skip mke2fs ext4 formatting of relocated p13 (zero heads only)",
    )
    parser.add_argument(
        "--copy",
        action="store_true",
        help="Keep the data: copy old p13 to the new range, no zeroing or formatting (needs --gpt-backup)",
    )
    parser.add_argument(
        "--gpt-backup",
        metavar="PATH",
        help="Save the GPT here before the move (sgdisk --backup); required with --copy",
    )
    parser.add_argument(
        "--rollback",
        metavar="GPT_BACKUP",
        nargs="?",
        const="",
        help="Undo a --copy move: restore this saved GPT, or without a file recreate p13 at the old range",
    )
    parser.add_argument(
        "--json",
        dest="emit_json",
        action="store_true",
        help="Emit structured JSON receipt to stdout",
    )
    args = parser.parse_args(argv)
    try:
        if args.rollback is not None:
            if args.copy or args.no_format or args.gpt_backup:
                raise RelocateError("--rollback cannot be combined with --copy, --no-format or --gpt-backup")
            receipt = rollback_userdata(args.target, args.rollback or None, allow_any_guid=args.allow_any_guid)
            if args.emit_json:
                print(json.dumps(receipt, sort_keys=True))
            else:
                print(f"Restored p13 userdata to {receipt['userdata']['start']}..{receipt['userdata']['end']}.")
            return 0
        if args.copy and args.no_format:
            raise RelocateError("--copy already skips formatting; do not combine it with --no-format")
        receipt = relocate_userdata(
            args.target,
            allow_any_guid=args.allow_any_guid,
            format_ext4=not args.no_format,
            copy_data=args.copy,
            gpt_backup=args.gpt_backup,
        )
    except (RelocateError, OSError) as exc:
        if args.emit_json:
            print(json.dumps({"ok": False, "error": str(exc)}, sort_keys=True))
        else:
            print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if args.emit_json:
        print(json.dumps(receipt, sort_keys=True))
    else:
        gib = receipt["newUserdata"]["bytes"] / (1024 ** 3)
        print(
            f"Relocated p13 userdata: {receipt['oldUserdata']['start']}..{receipt['oldUserdata']['end']} -> "
            f"{receipt['newUserdata']['start']}..{receipt['newUserdata']['end']} "
            f"({gib:.2f} GiB), Disk GUID {receipt['diskGuid']} & p14 sha256 {receipt['p14Sha256After'][:12]} unchanged."
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
