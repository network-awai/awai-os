"""AWAI-4098: the arm64 VM stager against small Git trees made from upstream lines and the patches in this repository."""

import importlib.util
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
import unittest
from unittest import mock
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
DESKTOP = HERE.parent
SPEC = importlib.util.spec_from_file_location("stage_vm_arm64", HERE / "stage-vm-arm64.py")
STAGER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(STAGER)
FEED = STAGER.FEED

PRODUCT = """$(call inherit-product, $(SRC_TARGET_DIR)/product/core_64_bit_only.mk)
$(call inherit-product, vendor/lineage/config/common_full_tablet_wifionly.mk)
$(call inherit-product, device/virt/virtio_arm64only/device.mk)
PRODUCT_NAME := lineage_virtio_arm64only
"""
ARM64_BOARD = "\n" * 47 + "TARGET_VM_UTM_TEMPLATE_DIR := $(DEVICE_PATH)/vm_templates/utm\n"


def added(patch):
    """The text a patch adds, which is what the stager finds in the tree after the shared profiles."""
    lines = (DESKTOP / patch).read_text(encoding="utf-8").splitlines()
    return "".join(line[1:] + "\n" for line in lines if line.startswith("+") and not line.startswith("+++"))


def preimage(patch, path):
    """The lines a one-line-context patch expects of a file, at their line numbers."""
    block = (DESKTOP / patch).read_text(encoding="utf-8").split(f"+++ b/{path}\n")[1].split("diff --git ")[0]
    out = []
    for hunk in re.split(r"(?m)^@@ ", block)[1:]:
        start = int(re.match(r"-(\d+)", hunk).group(1))
        out += [f"# line {n}\n" for n in range(len(out) + 1, start)]
        out += [line[1:] + "\n" for line in hunk.split("\n")[1:] if line[:1] in (" ", "-")]
    return "".join(out)


class StageVmArm64(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name).resolve()
        vbmeta = "pc-ab-device/patches/virt-common-awai-vbmeta-stock.patch"
        updater = "packages/apps/Updater/app/src/main/java/org/lineageos/updater"
        self.updater_files = {
            f"{updater}/controller/PcPackagePolicy.java": added("pc-ab-device/patches/updater-generic-auto-maintenance.patch"),
            f"{updater}/misc/ReleaseManifestVerifier.java": added("pc-ab-device/patches/updater-signed-release-manifest.patch"),
        }
        trees = {
            "device/virt/virtio_arm64only": {"lineage_virtio_arm64only.mk": PRODUCT, "BoardConfig.mk": STAGER.BOARD_INCLUDE + "TARGET_2ND_ARCH :=\n",
                                             "awai-standard-apps/product.mk": "# apps\n"},
            "device/virt/virtio_arm64": {"BoardConfig.mk": ARM64_BOARD, "sepolicy/vendor/file_contexts": "/dev/ttyAMA[0-9]+ x\n"},
            "device/virt/virt-common": {
                "build/tasks/01-diskimage.mk": preimage(vbmeta, "build/tasks/01-diskimage.mk"),
                "configs/scripts/write_disk_partitions.py": preimage(vbmeta, "configs/scripts/write_disk_partitions.py"),
                "build/tasks/10-bootmgr-defs.mk": added("pc-ab-device/patches/virt-common-awai-boot-name.patch")},
            "device/mainline/generic": {"awai-bootanimation/product.mk": "# boot\n"},
            "packages/apps/AwaiAgentAccess": {"Android.bp": "// app\n"},
            "packages/apps/Launcher3": {"quickstep/src/com/android/launcher3/taskbar/TaskbarLauncherStateController.java":
                                        added("mainline-generic/patches/launcher3-show-pinned-taskbar-on-home.patch")},
            "packages/apps/SetupWizard": {"app/src/main/java/org/lineageos/setupwizard/settings/NavigationSettingsActivity.kt":
                                          added("mainline-generic/patches/setupwizard-itonami-taskbar-navigation.patch")},
        }
        for project, files in trees.items():
            for name, text in files.items():
                path = self.src / project / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text, encoding="utf-8")
            git = ["git", "-C", str(self.src / project), "-c", "user.name=t", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"]
            for args in (["init", "-q"], ["add", "-A"], ["commit", "-qm", "x"]):
                subprocess.run([*git, *args], check=True)
        pins = {project: STAGER.git(self.src / project, "rev-parse", "HEAD").stdout.strip() for project in STAGER.PINS}
        self.configured = []
        patches = [mock.patch.object(STAGER, "PINS", pins),
                   mock.patch.object(STAGER.runpy, "run_path", lambda _: {"configure_release": self.configure, "feed_url": str})]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def configure(self, _checkout, feed):
        self.configured.append(feed)
        for name, text in self.updater_files.items():
            path = self.src / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")

    def read(self, path):
        return (self.src / path).read_text(encoding="utf-8")

    def test_stages_once_and_checks(self):
        with self.assertRaisesRegex(ValueError, "not fully staged"):
            STAGER.run(self.src, True, None)
        STAGER.run(self.src, False, FEED)
        self.assertEqual(STAGER.run(self.src, True, None), "staged")
        self.assertEqual(STAGER.run(self.src, False, None), "changed 0 files")
        self.assertEqual(self.configured, [FEED])

        product = self.read("device/virt/virtio_arm64only/lineage_virtio_arm64only.mk")
        self.assertLess(product.index("TARGET_EXCLUDES_AUDIOFX := true"), product.index("vendor/lineage/config"))
        self.assertLess(product.index("virtio_arm64only/device.mk"), product.index("awai-vm-arm64/product.mk"))
        board = self.read("device/virt/virtio_arm64only/BoardConfig.mk")
        self.assertLess(board.index("awai-vm-arm64/board.mk"), board.index("virtio_arm64/BoardConfig.mk"))
        self.assertIn("BOARD_AVB_ENABLE := true", self.read("device/virt/virtio_arm64/BoardConfig.mk"))
        self.assertIn("vbmeta_[ab]", self.read("device/virt/virtio_arm64/sepolicy/vendor/file_contexts"))
        disk = self.read("device/virt/virt-common/build/tasks/01-diskimage.mk")
        self.assertIn(",arm64/true/true)", disk)
        self.assertIn("DISK_VDA_WRITE_PARTITIONS += vbmeta", disk)

    def test_the_updater_takes_arm64_manifests_and_refuses_pc_ones(self):
        STAGER.run(self.src, False, FEED)
        verifier = self.read("packages/apps/Updater/app/src/main/java/org/lineageos/updater/misc/ReleaseManifestVerifier.java")
        self.assertIn('!"vm-arm64".equals(root.get("target"))', verifier)
        self.assertNotIn("pc-x86_64", verifier)

    def test_missing_text_wrong_revision_and_missing_apps_stop_the_run(self):
        launcher = self.src / STAGER.EDITS[5][0]
        launcher.write_text("class X {}\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "expected exactly once"):
            STAGER.run(self.src, False, FEED)
        (self.src / "device/virt/virtio_arm64only/awai-standard-apps/product.mk").unlink()
        with self.assertRaisesRegex(ValueError, "awai-standard-apps/product.mk first"):
            STAGER.run(self.src, False, FEED)
        with mock.patch.object(STAGER, "PINS", {"device/virt/virtio_arm64": "0" * 40}), self.assertRaisesRegex(ValueError, "private checkout"):
            STAGER.run(self.src, False, FEED)


class Definition(unittest.TestCase):
    def test_manifest_fragment_pins_the_stager_revisions_and_leaves_the_pc_manifest_alone(self):
        manifest = DESKTOP / "manifest"
        projects = ET.parse(manifest / "vm-arm64.xml").getroot().findall("project")
        self.assertEqual({p.get("path"): p.get("revision") for p in projects}, STAGER.PINS)
        pinned = ET.parse(manifest / "pinned-manifest.xml").getroot()
        self.assertIn("github", {r.get("name") for r in pinned.findall("remote")})
        self.assertFalse({p.get("path") for p in pinned.findall("project")} & set(STAGER.PINS))

    def test_the_default_feed_is_valid_and_is_not_a_pc_feed(self):
        feed = runpy.run_path(str(DESKTOP / "pc-ab-device/updater-feed.py"))["feed_url"](FEED)
        self.assertNotIn("/v1/pc/", feed)

    def test_product_exports_its_namespace_and_names_no_pc_part(self):
        text = "".join((HERE / name).read_text(encoding="utf-8") for name in ("product.mk", "board.mk"))
        self.assertIn("PRODUCT_SOONG_NAMESPACES += $(AWAI_VM_ARM64)", text)
        self.assertNotRegex(text, r"(?i)amdgpu|radeon|rtw89|rtl_nic|firmware\.mk|x86")


if __name__ == "__main__":
    unittest.main()
