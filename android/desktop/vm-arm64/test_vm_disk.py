"""The VM disk keeps the factory layout and refuses what it must not hold (AWAI-4098)."""
import io
import json
from pathlib import Path
import re
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest import mock
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
TOOL = runpy.run_path(str(HERE / "vm-disk.py"))
FACTORY = (HERE.parent / "pc-ab-device/osdk/fleet-factory-rc.mts").read_text()


def target_files(build_type="user", device="Generic_arm64", avb="true"):
    data = io.BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("SYSTEM/build.prop", f"ro.build.type={build_type}\nro.build.version.incremental=1796450901\n")
        archive.writestr("VENDOR/build.prop", f"ro.product.vendor.device={device}\n")
        archive.writestr("META/misc_info.txt", f"avb_enable={avb}\n")
    return ZipFile(data)


class VmDiskTest(unittest.TestCase):
    def test_the_layout_is_the_factory_one_up_to_the_slot_state(self):
        factory = {name: (int(number), int(first.replace("_", "")), int(count.replace("_", "")))
                   for number, name, first, count in re.findall(r'number: (\d+), name: "(\w+)", firstLba: ([\d_]+), sectors: ([\d_]+)', FACTORY)}
        ours = {name: (number, first, count) for number, name, first, count in TOOL["PARTITIONS"]}
        self.assertEqual(ours.keys(), factory.keys())
        for name in factory.keys() - {"userdata", "awai_boot_state"}:
            self.assertEqual(ours[name], factory[name], name)
        for name in ("userdata", "awai_boot_state"):
            self.assertEqual(ours[name][0], factory[name][0], name)

    def test_no_partition_overlaps_and_userdata_takes_the_rest(self):
        spans = sorted((first, first + count, name) for _, name, first, count in TOOL["PARTITIONS"])
        for (_, end, _), (start, _, name) in zip(spans, spans[1:]):
            self.assertLessEqual(end, start, name)
        self.assertEqual((spans[-1][2], spans[-1][1]), ("userdata", TOOL["DISK_SECTORS"] - 2048))
        self.assertEqual(TOOL["PARTITIONS"][-1][2] % 2048, 0)

    def test_the_boot_slots_have_the_identity_first_stage_init_asks_for(self):
        init = (HERE.parent / "mainline-generic/ab/protected-v3/first_stage_awai_ab.h").read_text()
        for slot in ("boot_a", "boot_b"):
            self.assertIn(f'"{TOOL["guid"](slot)}"', init)
        self.assertEqual(len({TOOL["guid"](part[1]) for part in TOOL["PARTITIONS"]}), len(TOOL["PARTITIONS"]))

    def test_only_a_verified_arm64_user_build_is_taken(self):
        check = TOOL["check_target_files"]
        self.assertEqual(check(target_files())["incremental"], "1796450901")
        for wrong in ({"build_type": "userdebug"}, {"device": "Generic_x86_64"}, {"avb": "false"}):
            with self.assertRaises(ValueError):
                check(target_files(**wrong))

    def test_the_profile_binds_this_disk_and_not_the_fleet(self):
        info = b"Rollback Index:           1\n    Rollback Index Location: 0\n"
        self.assertNotIn(str(TOOL["DISK_GUID"]).upper(), FACTORY)
        with TemporaryDirectory() as folder:
            out, seed_file = Path(folder) / "out", Path(folder) / "seed.img"
            seed_file.write_bytes(bytes(1 << 20))
            args = mock.Mock(out=out, seed=seed_file, target_files=Path(folder) / "tf.zip", host_tools=Path(folder))
            data = target_files().fp.getvalue()
            with ZipFile(args.target_files, "w") as archive, ZipFile(io.BytesIO(data)) as source:
                for name in source.namelist():
                    archive.writestr(name, source.read(name))
                archive.writestr("IMAGES/vbmeta.img", b"AVB0")
            calls = []

            def run(*argv, env=None):
                calls.append([str(a) for a in argv])
                if argv[0] != "avbtool":
                    (out / "profile.c").write_text("profile")
                return info.decode()
            with mock.patch.dict(TOOL["profile"].__globals__, run=run):
                result = TOOL["profile"](args)
            qualification = json.loads((out / "qualification.json").read_text())
        self.assertTrue(qualification["defineFactoryIndexes"])
        self.assertEqual(qualification["bootState"]["lastLba"] - qualification["bootState"]["firstLba"], 2047)
        self.assertNotEqual(qualification["persist"]["guid"], qualification["bootState"]["guid"])
        self.assertIn("render-product-profile.py", calls[1][2])
        self.assertEqual(result["build"]["incremental"], "1796450901")


class VmPortTest(unittest.TestCase):
    def test_a_step_reaches_only_the_vm_of_its_folder(self):
        vm = runpy.run_path(str(HERE / "vm.py"))
        with TemporaryDirectory() as first, TemporaryDirectory() as second:
            folders, calls = [Path(first), Path(second)], []

            def adb(*argv):
                calls.append(argv)
                return "device"
            qmp = mock.Mock(return_value="")
            with mock.patch.dict(vm["pair"].__globals__, adb=adb):
                with self.assertRaisesRegex(ValueError, "not paired"):
                    vm["serial_of"](folders[0])
                for folder in folders:
                    self.assertEqual(vm["pair"](folder, qmp, 1111, 2222, "123456"), "paired")
            serials = [vm["serial_of"](folder) for folder in folders]
            self.assertNotEqual(*serials)
            self.assertEqual([c[1] for c in calls if c[0] == "-s"], serials)


if __name__ == "__main__":
    unittest.main()
