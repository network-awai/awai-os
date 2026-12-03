from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import unittest
from unittest.mock import patch


spec = spec_from_file_location("awai_pc_install", Path(__file__).with_name("awai-pc-install.py"))
installer = module_from_spec(spec)
spec.loader.exec_module(installer)
USABLE_SECTORS = "First usable sector is 34, last usable sector is 4095\n"


class InstallPreflightTest(unittest.TestCase):
    def test_vbmeta_layout_requires_complete_named_slot_pairs(self):
        metadata = ["vbmeta_a", "vbmeta_b", "vbmeta_system_a", "vbmeta_system_b"]
        parts = [{"name": name} for name in metadata]
        self.assertEqual(installer.vbmeta_layout([]), [])
        self.assertEqual(
            installer.vbmeta_layout(parts),
            [(name, name, None, "8300") for name in metadata],
        )
        for names, reason in (
            (metadata[1:], "both root vbmeta slots"),
            (metadata[:-1], "both vbmeta_system slots"),
            (metadata + ["vbmeta_b"], "duplicate source vbmeta"),
            (metadata + ["vbmeta_unexpected_a"], "invalid or duplicate source vbmeta"),
        ):
            with self.subTest(names=names), self.assertRaisesRegex(SystemExit, reason):
                installer.vbmeta_layout([{"name": name} for name in names])

    def test_boot_state_declares_exact_aligned_extent_or_refuses(self):
        part = {"name": "awai_boot_state", "start": 2048, "end": 4095}
        self.assertEqual(installer.boot_state_layout([]), [])
        self.assertEqual(installer.boot_state_layout([part]),
                         [("awai_boot_state", "awai_boot_state", None, "8300")])
        for invalid in ([part, part], [{**part, "start": 2049, "end": 4096}],
                        [{**part, "end": 4094}]):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(SystemExit, "boot state"):
                installer.boot_state_layout(invalid)

    def test_existing_vbmeta_is_protected_even_with_legacy_source(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "source.img"
            target = Path(folder) / "target.img"
            source.touch()
            target.touch()
            with patch.object(installer, "table", side_effect=[
                ([{"name": "VBMETA_A"}], 1, 4096), ([], 1, 4096),
            ]), self.assertRaisesRegex(SystemExit, "name-in-use"):
                installer.make_plan(target, source, 16)

    def test_accepts_512_logical_with_4096_physical(self):
        with patch.object(installer, "sgdisk", return_value=(
            "Sector size (logical/physical): 512/4096 bytes\n" + USABLE_SECTORS
        )):
            self.assertEqual(installer.table("image"), ([], 34, 4095))

    def test_rejects_unsupported_or_unknown_logical_size(self):
        for header in ("Sector size (logical/physical): 4096/4096 bytes\n", ""):
            with self.subTest(header=header), patch.object(
                installer, "sgdisk", return_value=header + USABLE_SECTORS
            ), self.assertRaisesRegex(SystemExit, "expected 512-byte logical sectors"):
                installer.table("image")

    def test_rejects_alias_before_reading_partition_table(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "source.img"
            source.touch()
            target = source.with_name("target.img")
            target.symlink_to(source)
            with patch.object(installer, "sgdisk") as command:
                with self.assertRaisesRegex(SystemExit, "same file or device"):
                    installer.make_plan(target, source, 16)
                command.assert_not_called()

    def test_hash_requires_full_range(self):
        with TemporaryDirectory() as folder:
            image = Path(folder) / "source.img"
            data = b"A" * 512
            image.write_bytes(data)
            self.assertEqual(installer.sha_range(image, 0, 0), sha256(data).hexdigest())
            with self.assertRaisesRegex(SystemExit, "short read"):
                installer.sha_range(image, 0, 1)

    def test_rejects_truncated_source_before_mutating_gpt(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "source.img"
            source.write_bytes(b"A" * 512)
            plan = {"existing": [], "new": [{"from": {"start": 1, "end": 2}}]}
            with patch.object(installer, "sgdisk") as command:
                with self.assertRaisesRegex(SystemExit, "shorter than its partition table"):
                    installer.apply("target", source, plan, "record.json")
                command.assert_not_called()

    def test_rejects_existing_record_before_applying(self):
        with TemporaryDirectory() as folder:
            record = Path(folder) / "record.json"
            record.write_text("prior result")
            with patch.object(installer, "sgdisk") as command:
                with self.assertRaisesRegex(SystemExit, "install record already exists"):
                    installer.apply("target", "source", {}, record)
                command.assert_not_called()
            self.assertEqual(record.read_text(), "prior result")

    def test_rejects_wrong_source_digest_before_applying(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "source.img"
            source.write_bytes(b"A" * 512)
            plan = {"existing": [], "new": [{"from": {"start": 0, "end": 0}}]}
            with patch.object(installer, "sgdisk") as command:
                with self.assertRaisesRegex(SystemExit, "digest does not match"):
                    installer.apply("target", source, plan, source.with_suffix(".json"), "0" * 64)
                command.assert_not_called()

    def test_copied_partitions_are_read_back_before_publishing_record(self):
        partition = {"name": "boot_a", "number": 1, "start": 1, "end": 1, "type": "8300",
                     "guid": None, "from": {"start": 0, "end": 0}}
        plan = {"existing": [], "new": [partition]}
        with TemporaryDirectory() as folder:
            source, target, record = [Path(folder) / name for name in ("source.img", "target.img", "install.json")]
            source.write_bytes(b"A" * 512)
            target.write_bytes(b"\0" * 1024)

            def changed_disk(_):
                if target.read_bytes()[512:] != b"A" * 512:
                    return [], 0, 1
                with target.open("r+b") as image:
                    image.seek(512)
                    image.write(b"B" * 512)
                return [partition], 0, 1

            with patch.object(installer, "sgdisk"), patch.object(installer, "table", side_effect=changed_disk):
                with self.assertRaisesRegex(SystemExit, "written data differs on readback"):
                    installer.apply(target, source, plan, record)
            self.assertFalse(record.exists())

            with patch.object(installer, "sgdisk"), patch.object(
                installer, "table", side_effect=[([], 0, 1), ([partition], 0, 1)]
            ):
                digest = sha256(source.read_bytes()).hexdigest()
                installer.apply(target, source, plan, record, digest)
            result = json.loads(record.read_text())
            self.assertEqual(result["sourceSha256"], digest)
            self.assertEqual(result["newPartitionReadback"]["boot_a"],
                             {"start": 1, "end": 1, "sha256": digest})



class UserdataSizingTest(unittest.TestCase):
    """AWAI-4091: remaining-based userdata sizing with an explicit override."""

    SRC_NAMES = ["EFI", "super", "persist", "firmware",
                 "vendor_boot_a", "vendor_boot_b", "boot_a", "boot_b"]

    def _source_parts(self):
        parts, cur = [], 2048
        for i, name in enumerate(self.SRC_NAMES, 1):
            parts.append({"number": i, "start": cur, "end": cur + 7,
                          "type": "EF00" if name == "EFI" else "8300",
                          "name": name})
            cur += 2048
        return parts

    def _make_plan(self, first, last, existing, userdata_gib):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "source.img"
            target = Path(folder) / "target.img"
            source.touch()
            target.touch()
            with patch.object(installer, "table", side_effect=[
                (existing, first, last),
                (self._source_parts(), 34, 4095),
            ]):
                return installer.make_plan(target, source, userdata_gib)

    def _userdata_entry(self, plan):
        for entry in plan["new"]:
            if entry["name"] == "userdata":
                return entry
        raise AssertionError("no userdata partition in plan")

    def test_remaining_based_256gb_disk(self):
        total_sectors = 256 * (1 << 30) // installer.SECTOR
        first, last = 34, total_sectors - 34
        plan = self._make_plan(first, last, [], None)
        # 8 sourced parts at 8 sectors (aligned 2048 each) + misc 2048 + metadata 65536.
        self.assertEqual(plan["userdata"],
                         {"sectors": 534685696, "mode": "remaining",
                          "requestedGiB": None,
                          "reserveSectors": installer.USERDATA_RESERVE_SECTORS,
                          "nonUserdataSectors": 83968,
                          "freeRangeSectors": 536868831,
                          "diskFirstUsableSector": first,
                          "diskLastUsableSector": last,
                          "diskUsableSectors": last - first + 1,
                          "diskTotalSectors": last + 1})
        self.assertEqual(plan["userdataSectors"], 534685696)
        self.assertEqual(installer.USERDATA_RESERVE_SECTORS, 2097152)
        self.assertEqual(plan["freeRangeUsed"], [2048, last])
        entry = self._userdata_entry(plan)
        self.assertEqual(entry["end"] - entry["start"] + 1, 534685696)
        self.assertGreater(plan["userdataSectors"], 16 * (1 << 30) // installer.SECTOR)

    def test_default_argument_is_remaining_based(self):
        total_sectors = 256 * (1 << 30) // installer.SECTOR
        first, last = 34, total_sectors - 34
        with TemporaryDirectory() as folder:
            source = Path(folder) / "source.img"
            target = Path(folder) / "target.img"
            source.touch()
            target.touch()
            with patch.object(installer, "table", side_effect=[
                ([], first, last),
                (self._source_parts(), 34, 4095),
            ]):
                plan = installer.make_plan(target, source)
        self.assertEqual(plan["userdataSectors"], 534685696)
        self.assertEqual(plan["userdata"]["mode"], "remaining")

    def test_explicit_16_gib_is_preserved(self):
        total_sectors = 256 * (1 << 30) // installer.SECTOR
        first, last = 34, total_sectors - 34
        plan = self._make_plan(first, last, [], 16)
        self.assertEqual(plan["userdataSectors"], 33554432)
        self.assertEqual(plan["userdata"]["mode"], "explicit")
        self.assertEqual(plan["userdata"]["requestedGiB"], 16)
        self.assertEqual(plan["userdata"]["reserveSectors"], 0)
        entry = self._userdata_entry(plan)
        self.assertEqual(entry["end"] - entry["start"] + 1, 33554432)

    def _last_for_userdata(self, desired_sectors):
        # Free range starts at aligned 2048; size = non-userdata + reserve + desired.
        # non-userdata = 83968 for _source_parts() (see test_remaining_based_256gb_disk).
        size = 83968 + installer.USERDATA_RESERVE_SECTORS + desired_sectors
        return 2048 + size - 1

    def test_remaining_below_min_refused(self):
        # AWAI-4091 supplement: remaining-based userdata below 16 GiB is refused,
        # even when it is a few MiB / 1 GiB / just under 16 GiB (previously accepted).
        for mib in (3, 1024, 16383):
            desired = mib * (1 << 20) // installer.SECTOR
            with self.subTest(mib=mib), self.assertRaises(SystemExit) as ctx:
                self._make_plan(34, self._last_for_userdata(desired), [], None)
            message = str(ctx.exception)
            self.assertIn("REFUSED not-enough-free-space", message)
            self.assertIn("need", message)
            self.assertIn("free ranges", message)

    def test_remaining_min_boundary(self):
        minimum = installer.USERDATA_MIN_SECTORS
        self.assertEqual(minimum, (16 << 30) // installer.SECTOR)
        # Exactly 16 GiB passes.
        plan = self._make_plan(34, self._last_for_userdata(minimum), [], None)
        self.assertEqual(plan["userdataSectors"], minimum)
        self.assertEqual(plan["userdata"]["mode"], "remaining")
        # 16 GiB - ALIGN is refused.
        with self.assertRaisesRegex(SystemExit, "not-enough-free-space"):
            self._make_plan(34, self._last_for_userdata(minimum - installer.ALIGN), [], None)

    def test_explicit_small_value_is_accepted(self):
        # Explicit --userdata-gib is the operator's decision: no floor applies.
        total_sectors = 256 * (1 << 30) // installer.SECTOR
        first, last = 34, total_sectors - 34
        plan = self._make_plan(first, last, [], 1)
        self.assertEqual(plan["userdataSectors"], (1 << 30) // installer.SECTOR)
        self.assertEqual(plan["userdata"]["mode"], "explicit")
        self.assertEqual(plan["userdata"]["requestedGiB"], 1)

    def test_refusal_paths_still_hold(self):
        # Remaining-based on a disk smaller than system + reserve refuses.
        with self.assertRaisesRegex(SystemExit, "not-enough-free-space"):
            self._make_plan(34, 4095, [], None)
        # Explicit 16 GiB on the same tiny disk refuses the same way.
        with self.assertRaisesRegex(SystemExit, "not-enough-free-space"):
            self._make_plan(34, 4095, [], 16)
        # A non-positive explicit size refuses before laying out partitions.
        with self.assertRaisesRegex(SystemExit, "userdata size must be positive"):
            self._make_plan(34, 10 ** 9, [], 0)
        # Name-in-use still refuses in remaining-based mode.
        existing = [{"number": 1, "start": 2048, "end": 4095,
                     "type": "8300", "name": "boot_a"}]
        with self.assertRaisesRegex(SystemExit, "name-in-use"):
            self._make_plan(34, 10 ** 9, existing, None)


if __name__ == "__main__":
    unittest.main()
