# SPDX-License-Identifier: Apache-2.0
"""Protected v3 staging is opt-in. The default stages only what robotnix/awai-ab.nix provides."""
import importlib.util
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
AB = HERE / "ab"
DEFAULT_PROJECTS = {"device/mainline/generic", "vendor/mainline", "external/zstd"}


def load():
    spec = importlib.util.spec_from_file_location("stage_build_candidate", AB / "stage-build-candidate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def staged(protected_boot, arch="x86_64", **options):
    """Return (pinned projects, {staged path: content}, applied patches) without an Android checkout."""
    tool = load()
    projects, patches = set(), []
    with TemporaryDirectory() as directory:
        source = Path(directory).resolve() / "source"
        config = Path(directory).resolve() / "candidate.mk"
        config.write_bytes((AB / "board-inputs.mk").read_bytes())
        for path in ("device/mainline/generic/awai-bootanimation/product.mk", "packages/apps/AwaiAgentAccess/Android.bp"):
            (source / path).parent.mkdir(parents=True)
            (source / path).write_text("")
        pins = {"device/mainline/generic": tool.GENERIC, "vendor/mainline": tool.VENDOR,
                "external/zstd": tool.ZSTD, "system/sepolicy": tool.SEPOLICY, "system/core": tool.SYSTEM_CORE}

        def git(repo, *args):
            project = str(repo.relative_to(source))
            projects.add(project)
            if args == ("rev-parse", "HEAD"):
                return pins[project].encode()
            return b"ro.surface_flinger.enable_frame_rate_override=false\n"

        def patched_sources(_, originals, patch):
            patches.append(str(patch.relative_to(AB)))
            for path, before in originals.items():
                yield path, before, b"patched"

        tool.git, tool.patched_sources = git, patched_sources
        files = {str(path.relative_to(source)): content for path, _, content
                 in tool.changes(source, config, "stage", False, protected_boot=protected_boot, arch=arch, **options)}
    return projects, files, patches


class StageBuildCandidateTest(unittest.TestCase):
    def test_default_needs_only_the_projects_robotnix_stages(self):
        projects, files, patches = staged(False)
        self.assertEqual(projects, DEFAULT_PROJECTS)
        block = re.search(r"staged = \{(.*?)\};", (HERE / "robotnix/awai-ab.nix").read_text(), re.DOTALL)
        self.assertEqual(set(re.findall(r'"([a-z/]+)" = scriptPin', block[1])), projects)
        self.assertEqual(patches, ["generic-init-first-stage.patch", "zstd-vendor-visibility.patch"])
        self.assertTrue(all(any(path.startswith(f"{project}/") for project in projects) for path in files))

    def test_default_stages_no_protected_file(self):
        _, files, _ = staged(False)
        for path, content in files.items():
            for protected in (AB / "protected-v3").rglob("*"):
                if protected.is_file() and content == protected.read_bytes():
                    self.fail(f"{path} is the protected {protected.name}")
            self.assertNotIn(b"generic_x86_64_v3", content or b"")
            self.assertNotIn(b"awai_boot_state", content or b"")
        prefix = "device/mainline/generic/awai-ab/"
        for path in files:
            if path.startswith(prefix) and files[path] is not None:
                self.assertEqual(files[path], (AB / path.removeprefix(prefix)).read_bytes())

    def test_protected_boot_is_explicit(self):
        projects, files, patches = staged(True)
        self.assertEqual(projects, DEFAULT_PROJECTS | {"system/sepolicy", "system/core"})
        self.assertIn("protected-v3/generic-init-first-stage.patch", patches)
        self.assertIn(b"generic_x86_64_v3", files["vendor/mainline/services/generic_init/first_stage_awai_ab.h"])
        # main's additions apply to both candidates.
        self.assertIn("device/mainline/generic/awai-ab/sepolicy/service_contexts", files)
        for name in ("sepolicy/awai_hardware_detect.te", "sepolicy/property_contexts", "init_dev_config_override.rc"):
            self.assertIn(f"device/mainline/generic/awai-ab/{name}", files)



    def test_arm64_is_the_same_layer_without_pc_parts(self):
        # AWAI-4098: the VM on a Mac is the 7735HS product for another architecture.
        generic = "device/mainline/generic/"
        _, pc, pc_patches = staged(True)
        projects, vm, patches = staged(True, arch="arm64")
        self.assertEqual(patches, pc_patches)
        own = {f"{generic}Generic_{{}}/BoardConfig.mk", f"{generic}Generic_{{}}/lineage_Generic_{{}}_awai_ab.mk", f"{generic}AndroidProducts.mk",
               f"{generic}awai-ab/sepolicy/genfs_contexts", f"{generic}awai-ab/sepolicy/awai_gpu_identity.te",
               f"{generic}awai-ab/sepolicy/awai_software_graphics.te"}
        for arch, files in (("x86_64", pc), ("arm64", vm)):
            shared = {path: body for path, body in files.items() if path not in {name.replace("{}", arch) for name in own}}
            self.assertEqual(shared, {path: body for path, body in pc.items() if path in shared})
        self.assertEqual(len(pc), len(vm))
        product = vm[f"{generic}Generic_arm64/lineage_Generic_arm64_awai_ab.mk"].decode()
        added = f"PRODUCT_PACKAGES += AwaiAgentAccess\n$(call inherit-product, {generic}awai-bootanimation/product.mk)\n"
        # The PC's own GPU drivers stay out of the virtual machine; the PC board file has no such filter.
        self.assertRegex(vm[f"{generic}Generic_arm64/BoardConfig.mk"].decode(),
                         r"BOARD_MESA3D_VULKAN_DRIVERS := \$\(filter-out [^,]* amd [^,]* radeonsi,")
        self.assertNotIn("MESA3D", pc[f"{generic}Generic_x86_64/BoardConfig.mk"].decode())
        self.assertEqual(product.replace(added, "").replace("arm64", "x86_64"),
                         pc[f"{generic}Generic_x86_64/lineage_Generic_x86_64_awai_ab.mk"].decode())
        # Only the machine without a 3D display lets the compositor run generated code.
        self.assertIsNone(pc[f"{generic}awai-ab/sepolicy/awai_software_graphics.te"])
        self.assertIn(b"execmem", vm[f"{generic}awai-ab/sepolicy/awai_software_graphics.te"])
        own_text = b"".join(vm[name.replace("{}", "arm64")] for name in sorted(own)).decode()
        # The line that takes the PC's GPU drivers out is the one place that may name them.
        own_text = "\n".join(line for line in own_text.splitlines() if "$(filter-out " not in line)
        self.assertNotRegex(own_text, r"(?i)amdgpu|radeon|rtw89|rtl_nic|firmware\.mk|x86")

    def test_arm64_labels_the_display_where_the_vm_has_it(self):
        # Without these labels hardware_detect cannot read the card and SurfaceFlinger gets no usable graphics.
        _, vm, _ = staged(True, arch="arm64")
        labels = vm["device/mainline/generic/awai-ab/sepolicy/genfs_contexts"].decode().splitlines()
        runner = (HERE.parent / "vm-arm64/vm.py").read_text()
        slot = re.search(r'"virtio-gpu-pci,bus=pcie\.0,addr=0x([0-9a-f]+),', runner).group(1)
        gpu = f"/devices/platform/4010000000.pcie/pci0000:00/0000:00:{int(slot, 16):02x}.0"
        for name in ("uevent", "vendor", "device", "subsystem_vendor", "subsystem_device", "revision", "virtio0/drm"):
            self.assertIn(f"genfscon sysfs {gpu}/{name} u:object_r:sysfs_gpu:s0", labels)
        self.assertTrue(all(line.split()[2].startswith(f"{gpu}/") for line in labels))
        self.assertIn("sysfs_gpu:file", vm["device/mainline/generic/awai-ab/sepolicy/awai_gpu_identity.te"].decode())

    def test_arm64_refuses_pc_firmware_and_gpu_labels(self):
        for options in ({"pc_firmware": Path("/x")}, {"gpu_labels": b""}):
            with self.assertRaisesRegex(ValueError, "x86_64 PC only"):
                staged(True, arch="arm64", **options)

    def test_both_candidates_ship_the_userdata_grow_step(self):
        # AWAI-4332: the 7735HS releases are this product, not virtio_x86_64.
        grow = HERE.parent / "pc-ab-device/userdata-grow"
        for protected_boot in (False, True):
            _, files, _ = staged(protected_boot)
            board = files["device/mainline/generic/Generic_x86_64/BoardConfig.mk"].decode()
            product = files["device/mainline/generic/Generic_x86_64/lineage_Generic_x86_64_awai_ab.mk"].decode()
            block = board[board.index("ifeq ($(TARGET_PRODUCT),lineage_Generic_x86_64_awai_ab)"):]
            self.assertIn("BOARD_VENDOR_SEPOLICY_DIRS += device/mainline/generic/awai-userdata-grow/sepolicy\n", block)
            self.assertIn("PRODUCT_PACKAGES += awai_userdata_grow\n", product)
            shipped = {path.removeprefix("device/mainline/generic/awai-userdata-grow/"): content
                       for path, content in files.items() if "/awai-userdata-grow/" in path}
            expected = {str(f.relative_to(grow)): f.read_bytes() for f in grow.rglob("*") if f.is_file()}
            self.assertEqual(shipped, expected)

    def test_both_candidates_ship_the_wagara_icon_overlays(self):
        # AWAI-3595: RC 146+ wagara mon launcher icon RROs are wired into both A/B candidates.
        wagara = HERE.parent / "pc-ab-device/wagara-icon-overlays"
        expected = {"wagara-icon-overlays.mk": (wagara / "wagara-icon-overlays.mk").read_bytes()}
        for f in sorted((wagara / "rro").rglob("*")):
            if f.is_file():
                expected[f.relative_to(wagara).as_posix()] = f.read_bytes()
        for protected_boot in (False, True):
            _, files, _ = staged(protected_boot)
            product = files["device/mainline/generic/Generic_x86_64/lineage_Generic_x86_64_awai_ab.mk"].decode()
            self.assertIn("include device/mainline/generic/awai-wagara-icon-overlays/wagara-icon-overlays.mk\n", product)
            shipped = {path.removeprefix("device/mainline/generic/awai-wagara-icon-overlays/"): content
                       for path, content in files.items() if "/awai-wagara-icon-overlays/" in path}
            self.assertEqual(shipped, expected)

    def test_both_candidates_ship_the_framework_defaults_overlay(self):
        # AWAI-4593 / AWAI-4683: static product RRO sets Kagitaba CredentialProvider and Burauza browser defaults.
        fw_dir = HERE.parent / "pc-ab-device/framework-defaults-overlay"
        expected = {"framework-defaults-overlay.mk": (fw_dir / "framework-defaults-overlay.mk").read_bytes()}
        for f in sorted((fw_dir / "rro").rglob("*")):
            if f.is_file():
                expected[f.relative_to(fw_dir).as_posix()] = f.read_bytes()
        for protected_boot in (False, True):
            _, files, _ = staged(protected_boot)
            product = files["device/mainline/generic/Generic_x86_64/lineage_Generic_x86_64_awai_ab.mk"].decode()
            self.assertIn(
                "include device/mainline/generic/awai-framework-defaults-overlay/framework-defaults-overlay.mk\n",
                product,
            )
            shipped = {
                path.removeprefix("device/mainline/generic/awai-framework-defaults-overlay/"): content
                for path, content in files.items()
                if "/awai-framework-defaults-overlay/" in path
            }
            self.assertEqual(shipped, expected)
            cfg = shipped["rro/AwaiFrameworkDefaultsOverlay/res/values/config.xml"].decode()
            self.assertIn('<bool name="config_dreamsActivatedOnSleepByDefault">true</bool>', cfg)  # AWAI-4072: a PC has no dock
            self.assertIn('name="config_enabledCredentialProviderService"', cfg)
            self.assertIn('name="config_primaryCredentialProviderService"', cfg)
            self.assertIn("network.awai.kagitaba/.KagitabaCredentialProviderService", cfg)
            self.assertIn('name="default_browser"', cfg)
            # AWAI-168: without this line Windows key + Alt + T and both volume keys start no screen reader.
            self.assertIn('name="config_defaultAccessibilityService" translatable="false">com.android.talkback/com.google.android.marvin.talkback.TalkBackService<', cfg)
            self.assertIn("network.awai.burauza", cfg)

    def test_both_candidates_exclude_audiofx_before_lineage_inherit(self):
        # AWAI-3595: TARGET_EXCLUDES_AUDIOFX must precede common_mobile_full.mk via lineage_Generic_x86_64.mk.
        for protected_boot in (False, True):
            _, files, _ = staged(protected_boot)
            product = files["device/mainline/generic/Generic_x86_64/lineage_Generic_x86_64_awai_ab.mk"].decode()
            exclude_pos = product.index("TARGET_EXCLUDES_AUDIOFX := true\n")
            inherit_pos = product.index("$(call inherit-product, device/mainline/generic/Generic_x86_64/lineage_Generic_x86_64.mk)")
            self.assertLess(exclude_pos, inherit_pos)


class OtaReleaseGateTest(unittest.TestCase):
    """AWAI-4297: an A/B OTA build stops when the release Updater or the no-downgrade patch is missing."""

    def setUp(self):
        self.tool = load()
        self.directory = TemporaryDirectory()
        self.source = Path(self.directory.name).resolve()
        for project in (self.tool.UPDATER, self.tool.VENDOR_LINEAGE):
            (self.source / project).mkdir(parents=True)
        self.calls = []
        self.missing = []
        self.vendor_patched = False
        calls, gate = self.calls, self

        def updater_tool():
            return {
                "feed_url": lambda url: url,
                "configure_release": lambda checkout, url: calls.append(("configure-release", checkout.name, url)),
                "release_missing": lambda checkout: list(gate.missing),
            }

        def patch_present(repo, patch):
            self.assertEqual(patch.name, "vendor-lineage-no-ota-downgrade.patch")
            return gate.vendor_patched

        self.tool.updater_tool = updater_tool
        self.tool.patch_present = patch_present

    def tearDown(self):
        self.directory.cleanup()

    def test_check_stops_without_the_release_updater(self):
        self.missing, self.vendor_patched = ["updater-ab-auto-resume.patch", "release feed URL"], True
        with self.assertRaisesRegex(ValueError, "updater-ab-auto-resume.patch, release feed URL"):
            self.tool.ota_release(self.source, "check", None)

    def test_check_stops_without_the_no_downgrade_patch(self):
        with self.assertRaisesRegex(ValueError, "no-OTA-downgrade"):
            self.tool.ota_release(self.source, "check", None)

    def test_check_passes_and_reads_only(self):
        self.vendor_patched = True
        self.tool.ota_release(self.source, "check", None)
        self.assertEqual(self.calls, [])

    def test_stage_needs_the_feed(self):
        with self.assertRaisesRegex(ValueError, "--updater-feed"):
            self.tool.ota_release(self.source, "stage", None)
        self.assertEqual(self.calls, [])

    def test_stage_configures_the_release_updater(self):
        self.vendor_patched = True
        self.tool.ota_release(self.source, "stage", "https://example.invalid/{device}/{incr}/builds.json")
        self.assertEqual(self.calls, [("configure-release", "Updater", "https://example.invalid/{device}/{incr}/builds.json")])

    def test_stage_refuses_before_writing_anything_without_the_feed(self):
        config = self.source.parent / "candidate.mk"
        with self.assertRaisesRegex(ValueError, "--updater-feed"):
            self.tool.select_changes = lambda *args: []
            self.tool.apply("stage", self.source, config, True)

    def test_every_release_patch_is_pinned_in_the_manifest_inputs(self):
        inputs = (HERE.parent / "manifest/manifest-inputs.sha256").read_text()
        updater = load_updater_feed()
        for name in (*updater["RELEASE_PATCHES"], self.tool.NO_DOWNGRADE.name):
            path = self.tool.PC_AB / "patches" / name
            digest = __import__("hashlib").sha256(path.read_bytes()).hexdigest()
            self.assertIn(f"{digest}  android/desktop/pc-ab-device/patches/{name}\n", inputs, name)


def load_updater_feed():
    import runpy
    return runpy.run_path(str(HERE.parent / "pc-ab-device/updater-feed.py"))


if __name__ == "__main__":
    unittest.main()
