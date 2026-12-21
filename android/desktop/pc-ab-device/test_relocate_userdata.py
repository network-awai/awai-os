#!/usr/bin/env python3
"""Unit tests for AWAI-4332 (4332-relocate) relocate_userdata.py."""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import shutil
import struct
import subprocess
import tempfile
import unittest

import relocate_userdata as ru

REAL_SGDISK = shutil.which("sgdisk") or ("/usr/sbin/sgdisk" if os.path.exists("/usr/sbin/sgdisk") else None)
REAL_MKE2FS = (
    shutil.which("mke2fs")
    or ("/usr/sbin/mke2fs" if os.path.exists("/usr/sbin/mke2fs") else None)
    or ("/sbin/mke2fs" if os.path.exists("/sbin/mke2fs") else None)
)


def _create_factory_sparse_disk(
    path: pathlib.Path,
    *,
    size_bytes: int = 256_060_514_304,
    disk_guid: str = ru.EXPECTED_DISK_GUID,
    p13_start: int = ru.OLD_P13_START,
    p13_end: int = ru.OLD_P13_END,
    p13_name: str = "userdata",
    p14_start: int = ru.P14_START,
    p14_end: int = ru.P14_END,
    p14_name: str = "awai_boot_state",
    include_p14: bool = True,
) -> tuple[str, str]:
    """Create a 32 GiB GPT image with the exact 7735HS layout, then grow sparsely to size_bytes."""
    assert REAL_SGDISK is not None
    # Start at 32 GiB (exact factory raw size) so backup GPT starts at 32 GiB before sgdisk -e.
    initial_size = min(size_bytes, 32 * 1024 * 1024 * 1024)
    with open(path, "wb") as f:
        f.truncate(initial_size)

    p13_part_guid = "C42BD061-D6F4-4882-9FDD-A52D1E2B6F48"
    p14_part_guid = "309E3A64-635C-4E0B-A1E6-B80F0783EE0C"
    cmd = [
        REAL_SGDISK,
        "-o",
        "-U", disk_guid,
        "-n", "1:2048:264191", "-t", "1:EF00", "-c", "1:EFI",
        "-n", "2:264192:25430015", "-c", "2:super",
        "-n", "3:25430016:25432063", "-c", "3:misc",
        "-n", "4:25432064:25563135", "-c", "4:persist",
        "-n", "5:25563136:25694207", "-c", "5:awai_ab_metadata",
        "-n", "6:25694208:25825279", "-c", "6:firmware",
        "-n", "7:25825280:26087423", "-c", "7:vendor_boot_a",
        "-n", "8:26087424:26349567", "-c", "8:vendor_boot_b",
        "-n", "9:26349568:26611711", "-c", "9:boot_a",
        "-n", "10:26611712:26873855", "-c", "10:boot_b",
        "-n", "11:26873856:26875903", "-c", "11:vbmeta_a",
        "-n", "12:26875904:26877951", "-c", "12:vbmeta_b",
        "-n", f"13:{p13_start}:{p13_end}", "-u", f"13:{p13_part_guid}", "-c", f"13:{p13_name}",
    ]
    if include_p14:
        cmd += ["-n", f"14:{p14_start}:{p14_end}", "-u", f"14:{p14_part_guid}", "-c", f"14:{p14_name}"]
    cmd.append(str(path))
    subprocess.run(cmd, check=True, capture_output=True, text=True)

    # Write non-zero sentinels into p5, old p13 head, p14, and new p13 head (after growing sparsely).
    if size_bytes > initial_size:
        with open(path, "r+b") as f:
            f.truncate(size_bytes)

    p14_sentinel = (b"AWAI_BOOT_STATE_SEED_V12_" * 42000)[: ru.P14_SECTORS * ru.SECTOR_SIZE]
    p5_sentinel = b"AWAI_METADATA_UNTOUCHED_MARKER"
    with open(path, "r+b") as f:
        f.seek(25563136 * ru.SECTOR_SIZE)
        f.write(p5_sentinel)
        f.seek(p13_start * ru.SECTOR_SIZE)
        f.write(b"\x53\xef" * 2048)  # stale ext4-like bytes at old p13
        if include_p14:
            f.seek(p14_start * ru.SECTOR_SIZE)
            f.write(p14_sentinel)
        if size_bytes >= (ru.NEW_P13_START * ru.SECTOR_SIZE + ru.NEW_HEAD_ZERO_BYTES):
            f.seek(ru.NEW_P13_START * ru.SECTOR_SIZE)
            f.write(b"\xaa" * 65536)  # stale bytes at new p13 head to verify zeroing

    return hashlib.sha256(p14_sentinel).hexdigest(), p13_part_guid


class RelocateUserdataParserTests(unittest.TestCase):
    def test_aligned_end_lba_for_256gb_yxf800e3(self) -> None:
        total_sectors = 256_060_514_304 // 512  # 500118192
        last_usable = total_sectors - 34  # 500118158
        end = ru.aligned_end_lba(last_usable)
        self.assertEqual(end, 500_117_503)
        self.assertEqual((end + 1) % 2048, 0)
        self.assertEqual(end - ru.NEW_P13_START + 1, 439_683_072)

    def test_parse_gpt_and_info_roundtrip(self) -> None:
        sample_p = (
            "Disk /tmp/x.raw: 500118192 sectors, 238.5 GiB\n"
            "Sector size (logical): 512 bytes\n"
            "Disk identifier (GUID): de8e770f-775e-4d96-8acd-e3af4ed8df1d\n"
            "First usable sector is 34, last usable sector is 500118158\n"
            "Number  Start (sector)    End (sector)  Size       Code  Name\n"
            "  13        26877952        60432383   16.0 GiB    8300  userdata\n"
            "  14        60432384        60434431   1024.0 KiB  8300  awai_boot_state\n"
        )
        parsed = ru.parse_gpt_print(sample_p)
        self.assertEqual(parsed["totalSectors"], 500_118_192)
        self.assertEqual(parsed["diskGuid"], ru.EXPECTED_DISK_GUID)
        self.assertEqual(parsed["partitions"][13]["name"], "userdata")
        self.assertEqual(parsed["partitions"][14]["sectors"], 2048)

        sample_i = (
            "Partition GUID code: 0fc63daf-8483-4772-8e79-3d69d8477de4 (Linux filesystem)\n"
            "Partition unique GUID: c42bd061-d6f4-4882-9fdd-a52d1e2b6f48\n"
            "First sector: 26877952 (at 12.8 GiB)\n"
            "Last sector: 60432383 (at 28.8 GiB)\n"
            "Attribute flags: 0000000000000000\n"
            "Partition name: 'userdata'\n"
        )
        info = ru.parse_part_info(sample_i, 13)
        self.assertEqual(info["typeGuid"], "0FC63DAF-8483-4772-8E79-3D69D8477DE4")
        self.assertEqual(info["partGuid"], "C42BD061-D6F4-4882-9FDD-A52D1E2B6F48")
        self.assertEqual(info["sectors"], ru.OLD_P13_SECTORS)

    def test_verify_ext4_superblock_checks_magic_size_blocks_and_features(self) -> None:
        with tempfile.TemporaryDirectory(prefix="relocate-sb-test-") as tmp:
            img = pathlib.Path(tmp) / "sb.raw"
            expected_blocks = 54_960_384
            sb = bytearray(1024)
            struct.pack_into("<I", sb, 0x04, expected_blocks & 0xFFFFFFFF)
            struct.pack_into("<I", sb, 0x150, expected_blocks >> 32)
            struct.pack_into("<I", sb, 0x18, 2)  # 1024 << 2 = 4096
            struct.pack_into("<H", sb, 0x38, ru.EXT4_MAGIC)
            struct.pack_into("<I", sb, 0x60, ru.EXT4_INCOMPAT_64BIT | ru.EXT4_INCOMPAT_ENCRYPT)
            struct.pack_into("<I", sb, 0x64, ru.EXT4_RO_COMPAT_QUOTA | ru.EXT4_RO_COMPAT_METADATA_CSUM)
            with open(img, "wb") as f:
                f.seek(1024)
                f.write(sb)
            ru.verify_ext4_superblock(img, 0, expected_blocks)

            # Corrupt magic
            bad_magic = bytearray(sb)
            struct.pack_into("<H", bad_magic, 0x38, 0x0000)
            with open(img, "r+b") as f:
                f.seek(1024)
                f.write(bad_magic)
            with self.assertRaisesRegex(ru.RelocateError, "ext4 magic mismatch"):
                ru.verify_ext4_superblock(img, 0, expected_blocks)

            # Missing encrypt incompat flag
            no_encrypt = bytearray(sb)
            struct.pack_into("<I", no_encrypt, 0x60, ru.EXT4_INCOMPAT_64BIT)
            with open(img, "r+b") as f:
                f.seek(1024)
                f.write(no_encrypt)
            with self.assertRaisesRegex(ru.RelocateError, "ext4 incompat flags"):
                ru.verify_ext4_superblock(img, 0, expected_blocks)

            # Missing quota ro_compat flag
            no_quota = bytearray(sb)
            struct.pack_into("<I", no_quota, 0x64, ru.EXT4_RO_COMPAT_METADATA_CSUM)
            with open(img, "r+b") as f:
                f.seek(1024)
                f.write(no_quota)
            with self.assertRaisesRegex(ru.RelocateError, "ext4 ro_compat flags"):
                ru.verify_ext4_superblock(img, 0, expected_blocks)

            # Block count mismatch
            with open(img, "r+b") as f:
                f.seek(1024)
                f.write(sb)
            with self.assertRaisesRegex(ru.RelocateError, "ext4 block count"):
                ru.verify_ext4_superblock(img, 0, expected_blocks + 1)


@unittest.skipUnless(REAL_SGDISK is not None and REAL_MKE2FS is not None, "sgdisk and mke2fs required")
class RelocateUserdataIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="relocate-userdata-test-")
        self.dir = pathlib.Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_relocates_256gb_sparse_image_with_default_ext4_and_preserves_guid_p1_to_p12_and_p14(self) -> None:
        img = self.dir / "disk256.raw"
        p14_sha, p13_guid = _create_factory_sparse_disk(img)
        receipt = ru.relocate_userdata(str(img))
        self.assertTrue(receipt["ok"])
        self.assertEqual(receipt["diskGuid"], ru.EXPECTED_DISK_GUID)
        self.assertEqual(receipt["p14Sha256Before"], p14_sha)
        self.assertEqual(receipt["p14Sha256After"], p14_sha)
        self.assertTrue(receipt["p14Unchanged"])
        self.assertEqual(receipt["preservedPartitions"], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14])
        self.assertEqual(receipt["newUserdata"]["start"], ru.NEW_P13_START)
        self.assertEqual(receipt["newUserdata"]["end"], 500_117_503)
        self.assertEqual(receipt["newUserdata"]["sectors"], 439_683_072)
        self.assertEqual(receipt["newUserdata"]["partGuid"], p13_guid)
        self.assertEqual(receipt["zeroedNewHeadBytes"], ru.NEW_HEAD_ZERO_BYTES)
        self.assertEqual(receipt["zeroedOldHeadBytes"], ru.OLD_HEAD_ZERO_BYTES)
        self.assertTrue(receipt["formattedExt4"])
        self.assertEqual(receipt["ext4BlockSize"], 4096)
        self.assertEqual(receipt["ext4BlockCount"], 439_683_072 // 8)

        # Verify valid Android-compatible ext4 superblock at new p13, zeroed old head, and untouched p5 metadata
        ru.verify_ext4_superblock(img, ru.NEW_P13_START, 439_683_072 // 8)
        with open(img, "rb") as f:
            f.seek(25563136 * ru.SECTOR_SIZE)
            self.assertEqual(f.read(30), b"AWAI_METADATA_UNTOUCHED_MARKER")
            f.seek(ru.OLD_P13_START * ru.SECTOR_SIZE)
            self.assertEqual(f.read(ru.OLD_HEAD_ZERO_BYTES), bytes(ru.OLD_HEAD_ZERO_BYTES))
            f.seek(ru.NEW_P13_START * ru.SECTOR_SIZE + 1024)
            sb = f.read(1024)
            self.assertEqual(struct.unpack_from("<H", sb, 0x38)[0], ru.EXT4_MAGIC)
            self.assertEqual(struct.unpack_from("<H", sb, 0x58)[0], ru.EXT4_INODE_SIZE)

        # Re-running on an already relocated disk fails closed
        with self.assertRaisesRegex(ru.RelocateError, "p13 pre-check failed"):
            ru.relocate_userdata(str(img))

    def test_no_format_opt_out_zeroes_new_head_without_ext4(self) -> None:
        img = self.dir / "disk256-noformat.raw"
        p14_sha, p13_guid = _create_factory_sparse_disk(img)
        receipt = ru.relocate_userdata(str(img), format_ext4=False)
        self.assertTrue(receipt["ok"])
        self.assertEqual(receipt["p14Sha256After"], p14_sha)
        self.assertEqual(receipt["newUserdata"]["partGuid"], p13_guid)
        self.assertFalse(receipt["formattedExt4"])
        self.assertIsNone(receipt["ext4BlockSize"])
        self.assertIsNone(receipt["ext4BlockCount"])

        with open(img, "rb") as f:
            f.seek(ru.OLD_P13_START * ru.SECTOR_SIZE)
            self.assertEqual(f.read(ru.OLD_HEAD_ZERO_BYTES), bytes(ru.OLD_HEAD_ZERO_BYTES))
            f.seek(ru.NEW_P13_START * ru.SECTOR_SIZE)
            self.assertEqual(f.read(ru.NEW_HEAD_ZERO_BYTES), bytes(ru.NEW_HEAD_ZERO_BYTES))
        with self.assertRaisesRegex(ru.RelocateError, "ext4 magic mismatch"):
            ru.verify_ext4_superblock(img, ru.NEW_P13_START, 439_683_072 // 8)

    def test_refuses_wrong_disk_guid_unless_allow_any_guid(self) -> None:
        img = self.dir / "wrong-guid.raw"
        alt_guid = "11111111-2222-3333-4444-555555555555"
        _create_factory_sparse_disk(img, disk_guid=alt_guid)
        with self.assertRaisesRegex(ru.RelocateError, "Disk GUID mismatch"):
            ru.relocate_userdata(str(img))
        receipt = ru.relocate_userdata(str(img), allow_any_guid=True)
        self.assertTrue(receipt["ok"])
        self.assertEqual(receipt["diskGuid"], alt_guid)
        self.assertTrue(receipt["formattedExt4"])

    def test_refuses_too_small_disk_without_mutating_p14(self) -> None:
        img = self.dir / "small40g.raw"
        # 40 GiB leaves only ~11.18 GiB after LBA 60434432 (<= 16 GiB) -> must refuse
        p14_sha, _ = _create_factory_sparse_disk(img, size_bytes=40 * 1024 * 1024 * 1024)
        with self.assertRaisesRegex(ru.RelocateError, "disk too small"):
            ru.relocate_userdata(str(img))
        self.assertEqual(ru.read_range_sha256(str(img), ru.P14_START, ru.P14_SECTORS), p14_sha)

    def test_refuses_missing_p14_or_wrong_p13_name(self) -> None:
        img_no_p14 = self.dir / "no-p14.raw"
        _create_factory_sparse_disk(img_no_p14, include_p14=False)
        with self.assertRaisesRegex(ru.RelocateError, "p14 .* missing"):
            ru.relocate_userdata(str(img_no_p14))

        img_bad_name = self.dir / "bad-name.raw"
        _create_factory_sparse_disk(img_bad_name, p13_name="not_userdata")
        with self.assertRaisesRegex(ru.RelocateError, "p13 pre-check failed"):
            ru.relocate_userdata(str(img_bad_name))

    def test_copy_keeps_data_and_old_range_then_rollback_restores_old_layout(self) -> None:
        img = self.dir / "copy256.raw"
        p14_sha, p13_guid = _create_factory_sparse_disk(img)
        tail = b"AWAI4332_TAIL_OF_OLD_USERDATA" + bytes(512 - 29)
        mid = b"AWAI4332_MIDDLE" * 100
        with open(img, "r+b") as f:
            f.seek((ru.OLD_P13_END) * ru.SECTOR_SIZE)
            f.write(tail)
            f.seek((ru.OLD_P13_START + 12_345_678) * ru.SECTOR_SIZE)
            f.write(mid)
        old_sha = ru.read_range_sha256(str(img), ru.OLD_P13_START, ru.OLD_P13_SECTORS)
        backup = self.dir / "gpt-before.bin"

        with self.assertRaisesRegex(ru.RelocateError, "needs --gpt-backup"):
            ru.relocate_userdata(str(img), copy_data=True)

        receipt = ru.relocate_userdata(str(img), copy_data=True, gpt_backup=str(backup))
        self.assertTrue(receipt["ok"])
        self.assertTrue(receipt["copiedData"])
        self.assertFalse(receipt["formattedExt4"])
        self.assertEqual(receipt["copiedSha256"], old_sha)
        self.assertEqual(receipt["zeroedNewHeadBytes"], 0)
        self.assertEqual(receipt["zeroedOldHeadBytes"], 0)
        self.assertEqual(receipt["newUserdata"]["start"], ru.NEW_P13_START)
        self.assertEqual(receipt["newUserdata"]["end"], 500_117_503)
        self.assertEqual(receipt["newUserdata"]["partGuid"], p13_guid)
        self.assertEqual(receipt["p14Sha256After"], p14_sha)
        self.assertTrue(backup.is_file())
        # The copy is byte for byte, and the old range is untouched (it is the rollback).
        self.assertEqual(ru.read_range_sha256(str(img), ru.NEW_P13_START, ru.OLD_P13_SECTORS), old_sha)
        self.assertEqual(ru.read_range_sha256(str(img), ru.OLD_P13_START, ru.OLD_P13_SECTORS), old_sha)
        with open(img, "rb") as f:
            f.seek(ru.NEW_P13_START * ru.SECTOR_SIZE)
            self.assertEqual(f.read(4), b"\x53\xef\x53\xef")
            f.seek((ru.NEW_P13_START + ru.OLD_P13_SECTORS - 1) * ru.SECTOR_SIZE)
            self.assertEqual(f.read(512), tail)
            f.seek(25563136 * ru.SECTOR_SIZE)
            self.assertEqual(f.read(30), b"AWAI_METADATA_UNTOUCHED_MARKER")

        with self.assertRaisesRegex(ru.RelocateError, "already exists"):
            ru.relocate_userdata(str(img), copy_data=True, gpt_backup=str(backup))

        back = ru.rollback_userdata(str(img), str(backup))
        self.assertTrue(back["rolledBack"])
        self.assertEqual(back["userdata"], {"start": ru.OLD_P13_START, "end": ru.OLD_P13_END, "sectors": ru.OLD_P13_SECTORS})
        self.assertEqual(back["p14Sha256"], p14_sha)
        self.assertEqual(ru.read_range_sha256(str(img), ru.OLD_P13_START, ru.OLD_P13_SECTORS), old_sha)
        with self.assertRaisesRegex(ru.RelocateError, "nothing to roll back"):
            ru.rollback_userdata(str(img), str(backup))

        # After the rollback the move can be made again (same pre-checks as a fresh unit).
        again = ru.relocate_userdata(str(img), copy_data=True, gpt_backup=str(self.dir / "gpt-2.bin"))
        self.assertEqual(again["copiedSha256"], old_sha)

    def test_installer_shell_move_matches_python_and_rolls_back_without_backup(self) -> None:
        """The installer's busybox relocate_userdata() (gen-installer-autorun.py) on a loop-free image file."""
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "gen_installer_autorun", pathlib.Path(ru.__file__).resolve().parent / "gen-installer-autorun.py"
        )
        gen = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(gen)
        out: list[str] = []
        gen.relocate_userdata(out.append)
        # Test-only: keep the sparse image sparse (GNU dd conv=sparse). The read-backs use iflag=direct, so the
        # image must sit on a filesystem with O_DIRECT (not tmpfs).
        func = "".join(out).replace("conv=notrunc,fsync", "conv=notrunc,fsync,sparse")
        self.assertIn("conv=notrunc,fsync,sparse", func)
        img = self.dir / "shell256.raw"
        p14_sha, p13_guid = _create_factory_sparse_disk(img)
        with open(img, "r+b") as f:
            f.seek(ru.OLD_P13_END * ru.SECTOR_SIZE)
            f.write(b"SHELL_TAIL")
        old_sha = ru.read_range_sha256(str(img), ru.OLD_P13_START, ru.OLD_P13_SECTORS)
        size = img.stat().st_size
        # conv=sparse skips zero source blocks, so the destination must read as zero first: move the
        # backup GPT out of the range and punch the range (on a disk, plain dd writes every block).
        fallocate = shutil.which("fallocate")
        if not fallocate:
            self.skipTest("fallocate required")
        subprocess.run([REAL_SGDISK, "-e", str(img)], check=True, capture_output=True)
        subprocess.run(
            [fallocate, "-p", "-o", str(ru.NEW_P13_START * ru.SECTOR_SIZE), "-l",
             str(ru.OLD_P13_SECTORS * ru.SECTOR_SIZE), str(img)],
            check=True,
        )
        # blockdev only works on block devices; give the function the image size the same way.
        script = (
            "set -eu\nset -o pipefail\n"
            f"disk={img}\n"
            "report() { echo \"REPORT $1\"; }\n"
            f"blockdev() {{ echo {size}; }}\n"
            + func
            + "relocate_userdata\nrelocate_userdata\n"
        )
        env = dict(os.environ, PATH=f"{pathlib.Path(REAL_SGDISK).parent}:{os.environ.get('PATH', '')}")
        proc = subprocess.run(["bash", "-c", script], capture_output=True, text=True, env=env)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn(f"REPORT userdata-copied-{old_sha}", proc.stdout)
        self.assertIn("REPORT userdata-relocated-500117503", proc.stdout)
        self.assertIn("REPORT userdata-already-relocated", proc.stdout)
        snap = ru.read_snapshot(REAL_SGDISK, str(img))
        p13 = snap["details"][13]
        self.assertEqual((p13["start"], p13["end"], p13["partGuid"]), (ru.NEW_P13_START, 500_117_503, p13_guid))
        self.assertEqual(ru.read_range_sha256(str(img), ru.NEW_P13_START, ru.OLD_P13_SECTORS), old_sha)
        self.assertEqual(ru.read_range_sha256(str(img), ru.OLD_P13_START, ru.OLD_P13_SECTORS), old_sha)
        self.assertEqual(ru.read_range_sha256(str(img), ru.P14_START, ru.P14_SECTORS), p14_sha)

        back = ru.rollback_userdata(str(img), None)
        self.assertEqual(back["userdata"]["start"], ru.OLD_P13_START)
        self.assertEqual(ru.read_snapshot(REAL_SGDISK, str(img))["details"][13]["partGuid"], p13_guid)
        self.assertEqual(ru.read_range_sha256(str(img), ru.OLD_P13_START, ru.OLD_P13_SECTORS), old_sha)

        # The installer's own rollback (fleet server answer "userdata=rollback"): move again, refuse a hash the
        # old range does not have, then point p13 back and leave an already rolled back disk alone.
        rb: list[str] = []
        gen.rollback_userdata(rb.append)
        base = script.replace("relocate_userdata\nrelocate_userdata\n", "") + "".join(rb)
        run = lambda tail: subprocess.run(["bash", "-c", base + tail], capture_output=True, text=True, env=env)
        proc = run("relocate_userdata\n")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertEqual(ru.read_snapshot(REAL_SGDISK, str(img))["details"][13]["start"], ru.NEW_P13_START)
        proc = run(f"userdata_sha={'0' * 64}\nrollback_userdata\n")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("REPORT userdata-rollback-old-range-changed", proc.stdout)
        self.assertEqual(ru.read_snapshot(REAL_SGDISK, str(img))["details"][13]["start"], ru.NEW_P13_START)
        proc = run("userdata_sha=\nrollback_userdata\n")
        self.assertIn("REPORT userdata-rollback-no-sha", proc.stdout)
        proc = run(f"userdata_sha={old_sha}\nrollback_userdata\nrollback_userdata\n")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("REPORT userdata-rolled-back", proc.stdout)
        self.assertIn("REPORT userdata-not-relocated", proc.stdout)
        snap = ru.read_snapshot(REAL_SGDISK, str(img))
        self.assertEqual((snap["details"][13]["start"], snap["details"][13]["end"], snap["details"][13]["partGuid"]),
                         (ru.OLD_P13_START, ru.OLD_P13_END, p13_guid))
        self.assertEqual(ru.read_range_sha256(str(img), ru.OLD_P13_START, ru.OLD_P13_SECTORS), old_sha)
        self.assertEqual(ru.read_range_sha256(str(img), ru.P14_START, ru.P14_SECTORS), p14_sha)

    def test_copy_range_refuses_overlap(self) -> None:
        img = self.dir / "overlap.raw"
        with open(img, "wb") as f:
            f.truncate(8 * 1024 * 1024)
        with self.assertRaisesRegex(ru.RelocateError, "overlap"):
            ru.copy_range(str(img), 0, 100, 1000)

    def test_cli_json_receipt_default_and_no_format(self) -> None:
        img = self.dir / "cli256.raw"
        _create_factory_sparse_disk(img)
        proc = subprocess.run(
            ["python3", str(pathlib.Path(ru.__file__).resolve()), str(img), "--json"],
            capture_output=True,
            text=True,
            check=True,
        )
        data = json.loads(proc.stdout.strip())
        self.assertTrue(data["ok"])
        self.assertEqual(data["newUserdata"]["start"], ru.NEW_P13_START)
        self.assertTrue(data["formattedExt4"])
        self.assertEqual(data["ext4BlockCount"], 439_683_072 // 8)

        img_nf = self.dir / "cli256-noformat.raw"
        _create_factory_sparse_disk(img_nf)
        proc_nf = subprocess.run(
            ["python3", str(pathlib.Path(ru.__file__).resolve()), str(img_nf), "--no-format", "--json"],
            capture_output=True,
            text=True,
            check=True,
        )
        data_nf = json.loads(proc_nf.stdout.strip())
        self.assertTrue(data_nf["ok"])
        self.assertFalse(data_nf["formattedExt4"])
        self.assertIsNone(data_nf["ext4BlockCount"])


if __name__ == "__main__":
    unittest.main()
