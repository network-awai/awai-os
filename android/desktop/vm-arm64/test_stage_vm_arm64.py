"""AWAI-4098, AWAI-4887: the arm64 VM's edits against the text that the patches and stagers of this repository write."""

import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from xml.etree import ElementTree

HERE = Path(__file__).resolve().parent
DESKTOP = HERE.parent


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


STAGER = load("stage_vm_arm64", HERE / "stage-vm-arm64.py")
CANDIDATE = load("test_stage_build_candidate", DESKTOP / "mainline-generic/test_stage_build_candidate.py").staged(True, arch="arm64")[1]
PATCHES = {
    "TaskbarLauncherStateController.java": "mainline-generic/patches/launcher3-show-pinned-taskbar-on-home.patch",
    "ItonamiTaskbar.java": "mainline-generic/itonami-launcher/ItonamiTaskbar.java",
    "NavigationSettingsActivity.kt": "mainline-generic/patches/setupwizard-itonami-taskbar-navigation.patch",
    "FactoryResetReceiver.kt": "mainline-generic/patches/setupwizard-close-factory-reset.patch",
    "PcPackagePolicy.java": "pc-ab-device/patches/updater-generic-auto-maintenance.patch",
    "ReleaseManifestVerifier.java": "pc-ab-device/patches/updater-signed-release-manifest.patch",
}


def added(patch):
    """The text a patch or a copied file adds, which is what the stager finds in the tree after the shared profiles."""
    if not patch.endswith(".patch"):
        return (DESKTOP / patch).read_text(encoding="utf-8")
    lines = (DESKTOP / patch).read_text(encoding="utf-8").splitlines()
    return "".join(line[1:] + "\n" for line in lines if line.startswith("+") and not line.startswith("+++"))


VERIFIER = f"{STAGER.UPDATER_JAVA}/misc/ReleaseManifestVerifier.java"


class StageVmArm64(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name).resolve()
        for path, _, _ in STAGER.EDITS:
            file = self.src / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(CANDIDATE[path].decode() if path in CANDIDATE else added(PATCHES[file.name]), encoding="utf-8")

    def test_stages_once_and_checks(self):
        with self.assertRaisesRegex(ValueError, "not fully staged"):
            STAGER.run(self.src, True)
        self.assertEqual(STAGER.run(self.src, False), "changed 9 files")
        self.assertEqual(STAGER.run(self.src, True), "staged")
        self.assertEqual(STAGER.run(self.src, False), "changed 0 files")
        for path, _, _ in STAGER.EDITS:
            self.assertNotIn('"Generic_x86_64"', (self.src / path).read_text(encoding="utf-8"), path)

    def test_the_product_has_a_name_for_people_and_no_bluetooth(self):
        STAGER.run(self.src, False)
        product = (self.src / STAGER.PRODUCT_MK).read_text(encoding="utf-8")
        before = CANDIDATE[STAGER.PRODUCT_MK].decode()
        self.assertLess(product.index("TARGET_BLUETOOTH_HAL := none\n"), product.index("$(call inherit-product,"))
        self.assertIn("PRODUCT_MODEL := Awai OS VM\nPRODUCT_MANUFACTURER := Awai\nPRODUCT_DEVICE := Generic_arm64\n", product)
        # Only new lines: the device and the brand, which the update feed and the fingerprint carry, stay.
        self.assertEqual([line for line in product.splitlines() if line in before.splitlines()], before.splitlines())
        self.assertNotIn("PRODUCT_BRAND", product)
        board = (self.src / STAGER.BOARD_MK).read_text(encoding="utf-8")
        section = board[board.index("ifeq ($(TARGET_PRODUCT),lineage_Generic_arm64_awai_ab)"):]
        self.assertIn("$(call soong_config_set,mainline_common_libinit,set_properties_from,none)\n", section)
        features = ElementTree.parse(self.src / STAGER.FEATURES).getroot()
        self.assertEqual([(e.tag, e.get("name")) for e in features],
                         [("unavailable-feature", f"android.hardware.{name}") for name in ("bluetooth", "bluetooth_le")])
        self.assertIn(f"{STAGER.FEATURES}:$(TARGET_COPY_OUT_PRODUCT)/etc/permissions/", product)

    def test_the_updater_takes_arm64_manifests_and_refuses_pc_ones(self):
        STAGER.run(self.src, False)
        verifier = (self.src / VERIFIER).read_text(encoding="utf-8")
        self.assertIn('!"vm-arm64".equals(root.get("target"))', verifier)
        self.assertNotIn("pc-x86_64", verifier)

    def test_missing_text_stops_the_run_before_any_change(self):
        (self.src / VERIFIER).write_text("class X {}\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "expected exactly once"):
            STAGER.run(self.src, False)
        self.assertIn('"Generic_x86_64"', (self.src / STAGER.EDITS[0][0]).read_text(encoding="utf-8"))


class Definition(unittest.TestCase):
    def test_every_device_check_of_the_shared_sources_is_covered(self):
        found = set()
        for file in DESKTOP.rglob("*"):
            if file.suffix in (".patch", ".java", ".kt", ".cpp", ".c", ".rc", ".xml", ".te"):
                path = file.relative_to(DESKTOP).as_posix()
                if any(name in added(path) for name in ('"Generic_x86_64"', '"pc-x86_64"')):
                    found.add(path)
        self.assertEqual(found, set(PATCHES.values()))

    def test_the_target_is_the_pc_product_for_arm64(self):
        pc, vm = json.loads((DESKTOP / "products.json").read_text(encoding="utf-8"))["targets"]
        for key in ("product", "deviceTree", "productMakefile"):
            self.assertEqual(vm[key], pc[key].replace("x86_64", "arm64"))
        self.assertIs(vm["pcHardware"], False)

    def test_the_apps_are_those_of_the_pc(self):
        apps = lambda name: {app["package"] for app in json.loads((DESKTOP / f"mainline-standard-apps/lock-{name}.json").read_text(encoding="utf-8"))["apps"]}
        # Drive follows with its publisher-signed arm64 APK (AWAI-4887).
        self.assertEqual(apps("7735hs") - apps("vm-arm64"), {"network.awai.drive"})
        self.assertEqual(apps("vm-arm64") - apps("7735hs"), set())


if __name__ == "__main__":
    unittest.main()
