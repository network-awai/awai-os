"""AWAI-4808: the shared Awai OS parts reach every target, and PC parts stay out of a target without PC hardware."""

import contextlib
import hashlib
import io
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import test_source_appliers as appliers  # noqa: E402

PC = HERE / "pc-ab-device"
APPLY = runpy.run_path(str(PC / "apply.py"))
FIRMWARE = runpy.run_path(str(PC / "pc-firmware.py"))
NOT_FOR_ARM64 = APPLY["PC_ONLY_PATCHES"] | {APPLY["VIRTIO_PC_APPS_PATCH"]}
PC_MARKERS = [marker for _, name, marker in APPLY["VIRTIO_COMMON_PATCHES"] if name in APPLY["PC_ONLY_PATCHES"]]
ARM64 = {"id": "arm64-test", "arch": "arm64", "abi": "arm64-v8a", "pcHardware": False, "product": "lineage_arm64_test",
         "deviceTree": "device/virt/virtio_arm64", "productMakefile": "lineage_arm64_test.mk", "shipProfile": "ship-os-arm64-test.json"}


def added_lines(patch):
    return [line[1:] for line in patch.read_text(encoding="utf-8").splitlines()
            if line.startswith("+") and not line.startswith("+++")]


class ProductTargets(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        # A copy of the appliers beside a product list that also has an arm64 target.
        self.pc = self.root / "desktop/pc-ab-device"
        self.pc.mkdir(parents=True)
        shutil.copy(PC / "apply.py", self.pc)
        shutil.copytree(PC / "patches", self.pc / "patches")
        products = json.loads((HERE / "products.json").read_text(encoding="utf-8"))
        products["targets"].append(ARM64)
        (self.root / "desktop/products.json").write_text(json.dumps(products), encoding="utf-8")
        self.tree = self.root / "tree"
        case = appliers.PcAbDeviceAppliersTest("test_every_marker_is_added_by_its_own_patch")
        case.pc = PC
        case._build_pc_ab_source_tree(self.tree, "virtio-userdata.patch")

    def apply(self, *args):
        return subprocess.run([sys.executable, "-I", str(self.pc / "apply.py"), *args, str(self.tree)], capture_output=True, text=True)

    def test_arm64_gets_the_shared_patches_and_no_pc_patch(self):
        for args in (("--check", "--target", "arm64-test"), ("--target", "arm64-test"), ("--target", "arm64-test")):
            result = self.apply(*args)
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        virtio = self.tree / "device/virt/virtio-common"
        for _, name, marker in APPLY["VIRTIO_COMMON_PATCHES"]:
            with self.subTest(patch=name):
                self.assertEqual(APPLY["has_marker"](virtio, marker), name not in NOT_FOR_ARM64)
        for config in (virtio / "configs/kernel").glob("*"):
            self.assertNotRegex(config.read_text(encoding="utf-8"), r"CONFIG_(DRM_AMDGPU|RTW89|R8169|E1000E|IGC)\w*=")
        self.assertFalse((virtio / "configs/kernel/awai-pc.config").exists())

    def test_a_tree_with_pc_patches_is_refused_for_arm64(self):
        default = self.apply("--check")
        self.assertEqual(default.returncode, 0, default.stderr + default.stdout)
        self.assertIn("virtio-common-awai-pc.patch", default.stdout)
        board = self.tree / "device/virt/virtio-common/BoardConfigCommon.mk"
        board.write_text(board.read_text(encoding="utf-8") + f"# {PC_MARKERS[0]}\n", encoding="utf-8")
        refused = self.apply("--target", "arm64-test")
        self.assertEqual(refused.returncode, 1, refused.stdout)
        self.assertIn("must not carry", refused.stderr)

    def test_an_unknown_target_changes_nothing(self):
        result = self.apply("--target", "nothing")
        self.assertEqual(result.returncode, 2)
        self.assertTrue(appliers.git_status_clean(self.tree / "device/virt/virtio-common"))


class SharedParts(unittest.TestCase):
    def test_shared_patches_carry_no_pc_driver_or_firmware(self):
        shared = [name for _, name, _ in APPLY["VIRTIO_COMMON_PATCHES"] + APPLY["VIRT_COMMON_PATCHES"]
                  if name not in APPLY["PC_ONLY_PATCHES"]]
        self.assertIn("virtio-common-awai-partition-labels.patch", shared)
        for name in shared:
            with self.subTest(patch=name):
                self.assertNotRegex("\n".join(added_lines(PC / "patches" / name)), r"(?i)amdgpu|radeon|rtw89|rtl_nic|r8169|e1000e")

    def test_embedded_userdata_grow_and_overlays_equal_their_shared_sources(self):
        """The virtio tree gets these as patches, the 7735HS tree as files. Both must be the same parts."""
        for patch, folder in (
            ("virtio-common-awai-userdata-grow.patch", "userdata-grow"),
            ("virtio-common-awai-wagara-icon-overlays.patch", "wagara-icon-overlays"),
        ):
            text = (PC / "patches" / patch).read_text(encoding="utf-8")
            compared = 0
            for block in text.split("diff --git ")[1:]:
                path = block.split(" b/", 1)[1].split("\n", 1)[0]
                source = PC / folder / path.split("/", 1)[-1]
                if "new file mode" not in block or not source.is_file() or "GIT binary patch" in block:
                    continue
                body = "".join(line[1:] + "\n" for line in block.split("\n") if line.startswith("+") and not line.startswith("+++"))
                with self.subTest(file=path):
                    self.assertEqual(body, source.read_text(encoding="utf-8"))
                compared += 1
            self.assertGreater(compared, 1, f"{patch}: nothing compared")

    def test_target_files_without_pc_hardware_must_not_carry_pc_firmware(self):
        with tempfile.TemporaryDirectory() as temp:
            def package(*names):
                path = Path(temp) / "tf.zip"
                with zipfile.ZipFile(path, "w") as out:
                    for name in names:
                        out.writestr(name, b"x")
                return path
            with contextlib.redirect_stdout(io.StringIO()):
                FIRMWARE["verify_absent"](package("META/misc_info.txt", "VENDOR/firmware/regulatory.db"))
            for bad in ("VENDOR/firmware/amdgpu/yellow_carp_ce.bin", "VENDOR/firmware/rtw89/rtw8851b_fw.bin",
                        "VENDOR_DLKM/lib/firmware/rtl_nic/rtl8168h-2.fw", "VENDOR/etc/awai-pc-firmware/revision.txt"):
                with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "PC firmware"):
                    FIRMWARE["verify_absent"](package("META/misc_info.txt", bad))
            with self.assertRaisesRegex(ValueError, "not a target-files"):
                FIRMWARE["verify_absent"](package("VENDOR/firmware/regulatory.db"))


class StandardApps(unittest.TestCase):
    def test_an_arm64_target_stages_the_same_apps_for_its_own_abi(self):
        sys.path.insert(0, str(HERE / "mainline-standard-apps"))
        import test_stage_standard_apps as staging
        stager = staging.STAGER
        with tempfile.TemporaryDirectory() as temp:
            apk = Path(temp) / "a.apk"
            tools = Path(temp) / "tools"
            staging._write_stub_tools(tools)
            badging = "package: name='network.awai.store' versionCode='16'\nlaunchable-activity: name='x'\n"
            for lib in ("x86_64", "arm64-v8a"):
                with zipfile.ZipFile(apk, "w") as out:
                    out.writestr("META-INF/stub-meta.json", json.dumps({"badging": badging, "signers": ["1" * 64]}))
                    out.writestr(f"lib/{lib}/liba.so", b"x")
                pin = {"package": "network.awai.store", "versionCode": 16, "signerSha256": "1" * 64,
                       "sha256": hashlib.sha256(apk.read_bytes()).hexdigest()}
                for abi in ("x86_64", "arm64-v8a"):
                    with self.subTest(lib=lib, abi=abi):
                        if abi == lib:
                            stager.verify_apk(apk, pin, tools, abi)
                        else:
                            with self.assertRaisesRegex(ValueError, f"do not support {abi}"):
                                stager.verify_apk(apk, pin, tools, abi)
        self.assertEqual(str(stager.stage_dir(ARM64)), "device/virt/virtio_arm64/awai-standard-apps")
        self.assertEqual(str(stager.STAGE), "device/mainline/generic/awai-standard-apps")


if __name__ == "__main__":
    unittest.main()
