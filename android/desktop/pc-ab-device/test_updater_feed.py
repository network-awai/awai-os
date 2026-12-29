import argparse
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import io
import json
import re
from pathlib import Path
import re
import struct
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree
from zipfile import ZIP_DEFLATED, ZipFile


spec = spec_from_file_location("updater_feed", Path(__file__).with_name("updater-feed.py"))
updater = module_from_spec(spec)
spec.loader.exec_module(updater)
FEED = "https://release.example/{device}/{type}/{incr}/builds?track=pilot&limit=1"
UPSTREAM = "https://download.lineageos.org/api/v2/devices/{device}/builds"


class UpdaterFeedTest(unittest.TestCase):
    def test_release_target_files_need_apps_and_safe_ab_properties(self):
        test_cases = (
            ("boot\nvendor_boot\nsystem\n", "", True, None),
            ("boot\nvendor_boot\nsystem\nEFI\n", "", True, "protected boot"),
            ("boot\nvendor_boot\nsystem\n", "ro.ota.allow_downgrade=true\n", True, "downgrade"),
            ("boot\nvendor_boot\nsystem\n", f"lineage.updater.uri={UPSTREAM}\n", True, "override"),
            ("boot\nvendor_boot\nsystem\n", "", False, "Awai Welcome"),
        )
        with TemporaryDirectory() as directory:
            package = Path(directory) / "target-files.zip"
            for partitions, extra, welcome, error in test_cases:
                with self.subTest(error=error):
                    with ZipFile(package, "w") as archive:
                        archive.writestr("META/misc_info.txt", "ab_update=true\n")
                        archive.writestr("META/ab_partitions.txt", partitions)
                        archive.writestr("SYSTEM/build.prop", "ro.build.tags=release-keys\n")
                        archive.writestr("PRODUCT/etc/build.prop", "ro.lineage.device=virtio_x86_64\n" + extra)
                        archive.writestr("VENDOR/build.prop", "ro.build.ab_update=true\n")
                        archive.writestr("SYSTEM_EXT/priv-app/Updater/Updater.apk", b"updater")
                        archive.writestr("SYSTEM_EXT/priv-app/LineageSetupWizard/LineageSetupWizard.apk", b"welcome")
                    def resources(apk, _aapt):
                        if apk.read_bytes() == b"updater":
                            return f'  resource 0x7f12045b string/updater_server_url\n    () "{FEED}"\n'
                        return "  resource 0x7f12045b layout/awai_welcome_activity\n" if welcome else ""
                    digest = sha256(package.read_bytes()).hexdigest()
                    args = (package, digest, FEED, "virtio_x86_64", "aapt2")
                    with patch.object(updater, "apk_resources", side_effect=resources):
                        if error:
                            with self.assertRaisesRegex(ValueError, error):
                                updater.verify_target_files(*args)
                        else:
                            self.assertEqual(updater.verify_target_files(*args)["targetFilesSha256"], digest)

    def test_signed_target_files_can_check_exact_preinstalled_apk(self):
        entry = "PRODUCT/app/AwaiStandardItonami/AwaiStandardItonami.apk"
        apk = b"expected preinstalled bytes"
        digest = sha256(apk).hexdigest()
        with TemporaryDirectory() as directory:
            package = Path(directory) / "target-files.zip"
            with ZipFile(package, "w") as archive:
                archive.writestr(entry, apk)
            with ZipFile(package) as archive:
                self.assertEqual(updater.verify_standard_apks(archive, [(entry, digest)]), {entry: digest})
                for pin, error in (
                    ((entry, "0" * 64), "digest differs"),
                    ((entry.replace("Itonami", "Gaka"), digest), "expected one preinstalled APK"),
                    (("DATA/app/AwaiStandardItonami/AwaiStandardItonami.apk", digest), "invalid preinstalled APK path"),
                ):
                    with self.subTest(pin=pin), self.assertRaisesRegex(ValueError, error):
                        updater.verify_standard_apks(archive, [pin])
                with self.assertRaisesRegex(ValueError, "duplicate"):
                    updater.verify_standard_apks(archive, [(entry, digest), (entry, digest)])

    def test_the_arm64_product_gets_the_same_checks_as_the_pc(self):
        arm64 = {"ro.product.system.device": "Generic_arm64"}
        self.assertEqual(updater.mainline_generic_device(arm64), "Generic_arm64")
        self.assertIsNone(updater.mainline_generic_device({"ro.product.device": "virtio_arm64"}))
        with self.assertRaisesRegex(ValueError, "more than one Mainline Generic device"):
            updater.mainline_generic_device(arm64 | {"ro.lineage.device": "Generic_x86_64"})
        with TemporaryDirectory() as directory:
            root = Path(directory)
            package = root / "target-files.zip"
            with ZipFile(package, "w") as archive:
                archive.writestr("SYSTEM/build.prop", "ro.product.system.device=Generic_arm64\n")
                archive.writestr("META/misc_info.txt", "ab_update=true\navb_enable=false\n")
            with self.assertRaisesRegex(ValueError, "requires AVB"):
                updater.target_build(package, sha256(package.read_bytes()).hexdigest())

            ota = root / "ota.zip"
            with ZipFile(ota, "w") as archive:
                archive.writestr("META-INF/com/android/metadata", "ota-type=AB\npre-device=Generic_x86_64\n")
                archive.writestr("payload.bin", b"fixture")
            pc = {"ro.product.system.device": "Generic_x86_64"}
            with patch.object(updater, "verify_certificate"):
                with patch.object(updater, "read_target_build", return_value=(arm64, None)), \
                        self.assertRaisesRegex(ValueError, "expected OTA device identity Generic_arm64"):
                    updater.verify_ota(ota, None, "", package, "", None, None, "checker")
                build = {"ro.build.fingerprint": "new", "ro.build.version.incremental": "2", "ro.build.date.utc": "20"}
                with ZipFile(ota, "w") as archive:
                    archive.writestr("META-INF/com/android/metadata", "ota-type=AB\npre-device=Generic_arm64\n"
                                     "post-build=new\npost-build-incremental=2\npost-timestamp=20\n")
                    archive.writestr("payload.bin", b"fixture")
                with patch.object(updater, "read_target_build", side_effect=[(arm64 | build, None), (pc, None)]), \
                        self.assertRaisesRegex(ValueError, "between Mainline Generic and another device"):
                    updater.verify_ota(ota, None, "", package, "", package, "", "checker")

    def test_mainline_generic_target_build_requires_complete_ab_inputs(self):
        dynamic = ("use_dynamic_partitions=true\nsuper_metadata_device=super\n"
                   "dynamic_partition_list=system vendor system_dlkm vendor_dlkm product\n")
        entries = {
            "SYSTEM/build.prop": "ro.product.system.device=Generic_x86_64\n",
            "META/misc_info.txt": "ab_update=true\navb_enable=true\n",
            "META/ab_partitions.txt": "boot\nvendor_boot\nvbmeta\nsystem\nvendor\nsystem_dlkm\nvendor_dlkm\nproduct\n",
            "META/dynamic_partitions_info.txt": dynamic,
            "VENDOR/apex/com.android.hardware.boot.grub.apex": b"apex",
            "IMAGES/boot.img": b"ANDROID!",
            "IMAGES/vendor_boot.img": b"VNDRBOOT",
            "IMAGES/vbmeta.img": b"AVB0",
            "IMAGES/system.img": b"system",
            "IMAGES/vendor.img": b"vendor",
            "IMAGES/system_dlkm.img": b"system_dlkm",
            "IMAGES/vendor_dlkm.img": b"vendor_dlkm",
            "IMAGES/product.img": b"product",
        }
        cases = (
            ({}, None),
            ({"META/misc_info.txt": "ab_update=false\navb_enable=true\n"}, "expected A/B"),
            ({"META/misc_info.txt": "ab_update=true\navb_enable=false\n"}, "requires AVB"),
            ({"META/ab_partitions.txt": entries["META/ab_partitions.txt"] + "userdata\n"},
             "protected disk partitions"),
            ({"META/ab_partitions.txt": entries["META/ab_partitions.txt"] + "awai_ab_metadata\n"},
             "protected disk partitions"),
            ({"META/ab_partitions.txt": entries["META/ab_partitions.txt"] + "userdata_a\n"},
             "protected disk partitions"),
            ({"META/ab_partitions.txt": entries["META/ab_partitions.txt"] + "awai_boot_state\n",
              "IMAGES/awai_boot_state.img": b"boot-state"},
             "protected disk partitions"),
            ({"META/ab_partitions.txt": entries["META/ab_partitions.txt"] + "awai_boot_state_b\n",
              "IMAGES/awai_boot_state_b.img": b"boot-state"},
             "protected disk partitions"),
            ({"META/ab_partitions.txt": entries["META/ab_partitions.txt"] + "super\n"},
             "protected disk partitions"),
            ({"META/ab_partitions.txt": entries["META/ab_partitions.txt"].replace("vbmeta\n", "")},
             "lacks boot, vendor_boot, vbmeta"),
            ({"META/ab_partitions.txt": entries["META/ab_partitions.txt"].replace("system_dlkm\n", ""),
              "META/dynamic_partitions_info.txt": dynamic.replace(" system_dlkm", ""),
              "IMAGES/system_dlkm.img": None},
             "required logical partition"),
            ({"META/dynamic_partitions_info.txt": dynamic.replace(" vendor_dlkm", "")},
             "single-super partition layout"),
            ({"META/dynamic_partitions_info.txt": dynamic.replace(" product", " product boot")},
             "single-super partition layout"),
            ({"VENDOR/apex/com.android.hardware.boot.grub.apex": None}, "requires the GRUB BootControl"),
            ({"IMAGES/boot.img": b"UPSTREAM"}, "invalid IMAGES/boot.img header"),
            ({"IMAGES/product.img": None}, "requires one nonempty IMAGES/product.img"),
            ({"IMAGES/vendor_dlkm.img": None}, "requires one nonempty IMAGES/vendor_dlkm.img"),
        )
        with TemporaryDirectory() as directory:
            package = Path(directory) / "target-files.zip"
            for changes, error in cases:
                with self.subTest(error=error):
                    with ZipFile(package, "w") as archive:
                        for name, data in (entries | changes).items():
                            if data is not None:
                                archive.writestr(name, data)
                    digest = sha256(package.read_bytes()).hexdigest()
                    if error:
                        with self.assertRaisesRegex(ValueError, error):
                            updater.target_build(package, digest)
                    else:
                        self.assertTrue(updater.mainline_generic_device(updater.target_build(package, digest)))

            publisher = b"-----BEGIN CERTIFICATE-----\nYQ==\n-----END CERTIFICATE-----\n"
            alternate = b"-----BEGIN CERTIFICATE-----\nYg==\n-----END CERTIFICATE-----\n"
            for certificates, error in (
                (None, "expected one bounded system OTA certificate archive"),
                ([alternate], "does not contain the pinned signing certificate"),
                ([b"x" * 65536, publisher], "invalid size of system OTA certificates"),
                ([alternate, publisher], None),
            ):
                with self.subTest(certificates=error):
                    with ZipFile(package, "w") as archive:
                        for name, data in entries.items():
                            archive.writestr(name, data)
                        if certificates is not None:
                            container = io.BytesIO()
                            with ZipFile(container, "w", compression=ZIP_DEFLATED) as trust:
                                for i, certificate in enumerate(certificates):
                                    trust.writestr(f"cert-{i}.x509.pem", certificate)
                            archive.writestr(updater.SYSTEM_OTA_CERTIFICATES, container.getvalue())
                    digest = sha256(package.read_bytes()).hexdigest()
                    pin = sha256(b"a").hexdigest()
                    if error:
                        with self.assertRaisesRegex(ValueError, error):
                            updater.target_build(package, digest, ota_certificate_sha256=pin)
                    else:
                        self.assertTrue(updater.mainline_generic_device(
                            updater.target_build(package, digest, ota_certificate_sha256=pin)))

    def test_mainline_generic_avb_requires_a_verified_digest_for_each_boot_partition(self):
        partitions = updater.MAINLINE_GENERIC_AVB | {"vbmeta"}
        with TemporaryDirectory() as directory:
            root = Path(directory)
            package = root / "target-files.zip"
            key = root / "release-public.pem"
            not_public = root / "not-public.pem"
            key.write_bytes(b"-----BEGIN PUBLIC KEY-----\n")
            not_public.write_bytes(b"invalid test key envelope\n")
            with ZipFile(package, "w") as archive:
                for partition in partitions:
                    archive.writestr(f"IMAGES/{partition}.img", partition.encode())
            with ZipFile(package) as archive:
                with self.assertRaisesRegex(ValueError, "public PEM key"):
                    updater.verify_mainline_generic_avb(archive, partitions, root, not_public, "avbtool")
                for missing in (None, "system_dlkm", "vendor_dlkm"):
                    with self.subTest(missing=missing):
                        records = [{"name": part, "digest": "" if part == missing else "a1"}
                                   for part in updater.MAINLINE_GENERIC_AVB]
                        with patch.object(updater.subprocess, "check_output", side_effect=[
                            "Algorithm:                SHA256_RSA2048\nFlags:                    0\n",
                            json.dumps({"partitions": records}),
                        ]), patch.object(updater.subprocess, "run") as verify, patch.dict(
                            updater.os.environ, {"ANDROID_SECURE_STORAGE_CMD": "test-only"},
                        ):
                            if missing:
                                with self.assertRaisesRegex(ValueError, f"lacks digests for: {missing}"):
                                    updater.verify_mainline_generic_avb(archive, partitions, root, key, "avbtool")
                            else:
                                updater.verify_mainline_generic_avb(archive, partitions, root, key, "avbtool")
                            self.assertEqual(verify.call_args.args[0], [
                                "avbtool", "verify_image", "--image", str(root / "vbmeta.img"), "--key", str(key),
                            ])
                            self.assertTrue(verify.call_args.kwargs["check"])
                            self.assertNotIn("ANDROID_SECURE_STORAGE_CMD", verify.call_args.kwargs["env"])

    def test_mainline_generic_feed_rejects_an_ota_with_another_device_identity(self):
        with TemporaryDirectory() as directory:
            package = Path(directory) / "update.zip"
            url = f"https://release.example/files/{package.name}"
            with ZipFile(package, "w") as archive:
                archive.writestr("META-INF/com/android/metadata", "ota-type=AB\n"
                                 "pre-device=virtio_x86_64|Generic_x86_64\npost-timestamp=1800000000\n")
                archive.writestr("payload.bin", b"fixture")
                archive.writestr("payload_properties.txt", b"fixture")
            digest = sha256(package.read_bytes()).hexdigest()
            with self.assertRaisesRegex(ValueError, "expected OTA device identity Generic_x86_64"):
                updater.make_index(package, url, digest, "Generic_x86_64", "RELEASE", "24.0", None)

    def test_configuration_is_literal_and_idempotent(self):
        with TemporaryDirectory() as directory:
            checkout = Path(directory)
            strings = checkout / updater.STRINGS
            strings.parent.mkdir(parents=True)
            strings.write_text(
                '<resources><string name="updater_server_url" translatable="false">'
                f'{UPSTREAM}</string><string name="app_name">Updater</string></resources>',
                encoding="utf-8",
            )
            updater.configure(checkout, updater.feed_url(FEED))
            first = strings.read_bytes()
            updater.configure(checkout, updater.feed_url(FEED))
            self.assertEqual(first, strings.read_bytes())
            root = ElementTree.fromstring(first)
            self.assertEqual(root.find("./string[@name='updater_server_url']").text, FEED)
            self.assertEqual(root.find("./string[@name='app_name']").text, "Updater")

    def test_configure_release_applies_the_144_patches_last(self):
        revision = "1445c6104ffb33123d4e449a60e3c054ed5a9ee0"
        chain = [
            "updater-empty-feed-withdrawal.patch",
            "updater-serialize-ab-preparation.patch",
            "updater-pc-maintenance.patch",
            "updater-generic-auto-maintenance.patch",
            "updater-pc-default-on.patch",
            "updater-current-local-build.patch",
            "updater-ab-auto-resume.patch",
            "updater-signed-release-manifest.patch",
            "updater-restart-deadline.patch",
            "updater-unattended.patch",
            "updater-boot-report.patch",
            "updater-policy-minimum-build.patch",
            "updater-direct-boot-storage.patch",
        ]
        self.assertEqual(list(updater.RELEASE_PATCHES), chain)
        for present, expected in ((set(), chain), (set(chain[:-1]), chain[-1:]),
                                  (set(chain[:-2]), chain[-2:]), (set(chain[:-3]), chain[-3:]),
                                  (set(chain[:-4]), chain[-4:]), (set(chain[:-5]), chain[-5:]),
                                  (set(chain), [])):
            applied = []

            def run(cmd, **_):
                name = Path(cmd[-1]).name
                if "--reverse" in cmd:
                    return subprocess.CompletedProcess(cmd, 0 if name in present | set(applied) else 1)
                applied.append(name)
                return subprocess.CompletedProcess(cmd, 0)

            with self.subTest(present=len(present)), \
                    patch.object(updater.subprocess, "check_output", return_value=revision + "\n"), \
                    patch.object(updater.subprocess, "run", side_effect=run), \
                    patch.object(updater, "configure") as configure:
                updater.configure_release(Path("Updater"), FEED)
                self.assertEqual(applied, expected)
                configure.assert_called_once()
        for name in chain:
            self.assertTrue((Path(__file__).with_name("patches") / name).is_file(), name)

    def test_every_permission_a_release_patch_adds_is_allowlisted_or_not_privileged(self):
        # Permissions the Updater patches may add without a privapp entry: none of them is privileged.
        not_privileged = {"android.permission.RECEIVE_BOOT_COMPLETED", "android.permission.INTERNET",
                          "android.permission.ACCESS_NETWORK_STATE", "android.permission.WAKE_LOCK",
                          "android.permission.POST_NOTIFICATIONS", "android.permission.FOREGROUND_SERVICE"}
        requested, allowlisted = set(), set()
        for name in updater.RELEASE_PATCHES:
            text = (Path(__file__).with_name("patches") / name).read_text()
            for line in text.splitlines():
                if line.startswith("+") and not line.startswith("+++"):
                    requested.update(re.findall(r'<uses-permission android:name="([^"]+)"', line))
                    allowlisted.update(re.findall(r'<permission name="([^"]+)"', line))
        self.assertIn("android.permission.SCHEDULE_EXACT_ALARM", requested)
        self.assertIn("android.permission.SCHEDULE_EXACT_ALARM", allowlisted)
        self.assertIn("android.permission.READ_PRIVILEGED_PHONE_STATE", requested)
        self.assertIn("android.permission.READ_PRIVILEGED_PHONE_STATE", allowlisted)
        self.assertEqual(requested - not_privileged - allowlisted, set())

    def test_direct_boot_patches_keep_workmanager_on_ce_storage(self):
        direct_boot_patches = []
        for name in updater.RELEASE_PATCHES:
            text = (Path(__file__).with_name("patches") / name).read_text()
            added = [line[1:] for line in text.splitlines() if line.startswith("+") and not line.startswith("+++")]
            self.assertFalse(
                any('android:defaultToDeviceProtectedStorage="true"' in line for line in added),
                f"{name} must not set defaultToDeviceProtectedStorage=true",
            )
            self.assertFalse(
                any("InitializationProvider" in line or "androidx.work.impl." in line for line in added),
                f"{name} must not override Startup/WorkManager components",
            )
            dba = sum(1 for line in added if 'android:directBootAware="true"' in line)
            if dba:
                direct_boot_patches.append((name, dba))
        self.assertEqual(direct_boot_patches, [("updater-boot-report.patch", 2)])

    def test_release_proof_and_markers_cover_every_release_patch(self):
        covered = set(updater.RELEASE_PROOF) | {name for name, _, _ in updater.RELEASE_MARKERS}
        self.assertEqual(set(updater.RELEASE_PATCHES) - covered, set())

    def test_release_missing_detects_missing_non_leaf_patch_markers(self):
        with TemporaryDirectory() as directory:
            checkout = Path(directory)
            strings = checkout / updater.STRINGS
            strings.parent.mkdir(parents=True)
            strings.write_text(
                f'<resources><string name="updater_server_url" translatable="false">{FEED}</string></resources>',
                encoding="utf-8",
            )
            for _, rel_path, markers in updater.RELEASE_MARKERS:
                target = checkout / rel_path
                target.parent.mkdir(parents=True, exist_ok=True)
                existing = target.read_text(encoding="utf-8") if target.exists() else ""
                target.write_text(existing + "\n" + "\n".join(markers) + "\n", encoding="utf-8")

            def git_ok(cmd, **_):
                if "rev-parse" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout=updater.UPDATER_REVISION + "\n")
                return subprocess.CompletedProcess(cmd, 0)

            with patch.object(updater.subprocess, "run", side_effect=git_ok):
                self.assertEqual(updater.release_missing(checkout), [])
                for patch_name, rel_path, markers in (
                    ("updater-signed-release-manifest.patch", "app/src/main/java/org/lineageos/updater/data/UpdatesRepository.kt", "filter { it.isSignedRelease() }"),
                    ("updater-restart-deadline.patch", "app/src/main/java/org/lineageos/updater/controller/RebootSchedule.java", "class RebootSchedule"),
                    ("updater-empty-feed-withdrawal.patch", "app/src/main/java/org/lineageos/updater/data/UpdatesRepository.kt", "localDataSource.removeUpdate(it.downloadId)"),
                    ("updater-serialize-ab-preparation.patch", "app/src/main/java/org/lineageos/updater/controller/ABUpdateInstaller.java", "reservePreparation(String downloadId)"),
                ):
                    with self.subTest(missing_patch=patch_name):
                        target = checkout / rel_path
                        saved = target.read_text(encoding="utf-8")
                        target.write_text(saved.replace(markers, ""), encoding="utf-8")
                        try:
                            self.assertIn(patch_name, updater.release_missing(checkout))
                        finally:
                            target.write_text(saved, encoding="utf-8")

    def test_privapp_check_finds_privileged_permissions_missing_from_the_allowlist(self):
        framework = """N: android=http://schemas.android.com/apk/res/android
  E: manifest (line=2)
    E: permission (line=10)
      A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.permission.SCHEDULE_EXACT_ALARM" (Raw: "android.permission.SCHEDULE_EXACT_ALARM")
      A: http://schemas.android.com/apk/res/android:protectionLevel(0x01010009)=0x00000052
    E: permission (line=20)
      A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.permission.INTERNET" (Raw: "android.permission.INTERNET")
      A: http://schemas.android.com/apk/res/android:protectionLevel(0x01010009)=0x00000000
    E: permission (line=30)
      A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.permission.REBOOT" (Raw: "android.permission.REBOOT")
      A: http://schemas.android.com/apk/res/android:protectionLevel(0x01010009)=0x00000012
"""
        listing = ("package: org.lineageos.updater\nuses-permission: name='android.permission.INTERNET'\n"
                   "uses-permission: name='android.permission.REBOOT'\n"
                   "uses-permission: name='android.permission.SCHEDULE_EXACT_ALARM'\n")
        allow = ('<permissions><privapp-permissions package="org.lineageos.updater">'
                 '<permission name="android.permission.REBOOT"/>{extra}</privapp-permissions></permissions>')

        def aapt2(cmd, **_):
            out = framework if cmd[2] == "xmltree" else listing
            return subprocess.CompletedProcess(cmd, 0, stdout=out)

        for extra, enforce, expected in (
            ("", "enforce", "org.lineageos.updater: android.permission.SCHEDULE_EXACT_ALARM"),
            ('<permission name="android.permission.SCHEDULE_EXACT_ALARM"/>', "enforce", None),
            ('<deny-permission name="android.permission.SCHEDULE_EXACT_ALARM"/>', "enforce", None),
            ("", "log", None),
        ):
            files = {
                "SYSTEM/framework/framework-res.apk": b"framework",
                "SYSTEM/framework/org.lineageos.platform-res.apk": b"lineage",
                "SYSTEM/system_ext/priv-app/Updater/Updater.apk": b"updater",
                "SYSTEM/system_ext/etc/permissions/Updater.xml": allow.format(extra=extra).encode(),
            }
            props = [{"ro.control_privapp_permissions": enforce}, {}]
            with self.subTest(extra=extra, enforce=enforce), patch.object(updater.subprocess, "run", side_effect=aapt2):
                if expected:
                    with self.assertRaisesRegex(ValueError, expected):
                        updater.check_privapp(list(files), files.__getitem__, props, "aapt2")
                else:
                    self.assertEqual(updater.check_privapp(list(files), files.__getitem__, props, "aapt2"),
                                     enforce == "enforce")
        with patch.object(updater.subprocess, "run", side_effect=aapt2), \
                self.assertRaisesRegex(ValueError, "framework-res"):
            updater.check_privapp(["SYSTEM/system_ext/priv-app/Updater/Updater.apk"], files.__getitem__,
                                  [{"ro.control_privapp_permissions": "enforce"}], "aapt2")

    def test_boot_report_patch_runs_before_unlock_and_sends_no_identity(self):
        text = (Path(__file__).with_name("patches") / "updater-boot-report.patch").read_text()
        self.assertNotIn("\n-", text.replace("\n--- ", "\n"), "the patch only adds lines")
        added = "\n".join(line[1:] for line in text.splitlines()
                          if line.startswith("+") and not line.startswith("+++"))
        self.assertIn('"https://ota.awai.network/v1/report"', added)
        self.assertEqual(added.count('android:directBootAware="true"'), 2)
        self.assertIn("android.intent.action.LOCKED_BOOT_COMPLETED", added)
        self.assertIn("createDeviceProtectedStorageContext()", added)
        self.assertNotIn("getDefaultSharedPreferences", added)
        self.assertNotIn("WorkManager", added)
        # The serial number leaves the device only as its SHA-256.
        self.assertIn('.put("serialSha256", sha256(Build.getSerial()))', added)
        keys = re.findall(r'\.put\("([A-Za-z0-9]+)"', added)
        self.assertEqual(keys, ["schema", "serialSha256", "build", "slot", "vbstate", "dataKiB", "bootCount",
                                "userUnlocked"])
        self.assertIn('<permission name="android.permission.READ_PRIVILEGED_PHONE_STATE"/>', added)
        self.assertIn('android:permission="android.permission.BIND_JOB_SERVICE"', added)

    def test_unattended_patch_allowlists_the_updater_and_keeps_its_fixes(self):
        text = (Path(__file__).with_name("patches") / "updater-unattended.patch").read_text()
        added = "\n".join(line[1:] for line in text.splitlines()
                          if line.startswith("+") and not line.startswith("+++"))
        # Power-save allowlist, installed with the Updater.
        self.assertIn('<allow-in-power-save package="org.lineageos.updater" />', added)
        self.assertIn('sub_dir: "sysconfig"', added)
        self.assertIn('"sysconfig_awai_updater",', added)
        # Exact restart timer, expedited resume and restart check.
        self.assertIn("setExactAndAllowWhileIdle", added)
        self.assertIn('<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />', added)
        # A privileged permission needs its privapp allowlist entry, or system_server fails at boot (AWAI-4332).
        self.assertIn('<permission name="android.permission.SCHEDULE_EXACT_ALARM"/>', added)
        self.assertEqual(added.count("setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)"), 2)
        # No failure notice for an interrupted apply; a resumed or applied update clears it.
        self.assertIn("!UpdaterService.hasInterruptedAbInstall(context)", added)
        self.assertEqual(added.count("cancelUpdateFailedNotification()"), 3)
        # Maintenance does not depend on the streaming switch.
        removed = "\n".join(line[1:] for line in text.splitlines()
                            if line.startswith("-") and not line.startswith("---"))
        self.assertIn("it[UserPreferencesKeys.STREAM_UPDATES] != false", removed)
        self.assertNotIn("STREAM_UPDATES", added)

    def test_rejects_unsafe_or_upstream_feed_values(self):
        for url in (UPSTREAM, "https://lineageos.org./feed", "http://release.example/feed",
                    "https://secret@release.example/feed", "https://release.example/{build}/feed",
                    "https://release.example/feed#", "https://release.example/feed\0"):
            with self.subTest(url=url), self.assertRaises(argparse.ArgumentTypeError):
                updater.feed_url(url)

    def test_built_feed_must_match_exactly(self):
        for url in (FEED, UPSTREAM):
            result = subprocess.CompletedProcess([], 0, stdout=(
                f'  resource 0x7f12045b string/updater_server_url\n    () "{url}"\n'
            ))
            with self.subTest(url=url), patch.object(updater.subprocess, "run", return_value=result):
                if url == FEED:
                    updater.verify_apk(Path("Updater.apk"), FEED, "aapt2")
                else:
                    with self.assertRaisesRegex(ValueError, "does not match"):
                        updater.verify_apk(Path("Updater.apk"), FEED, "aapt2")

    def test_ota_checks_incremental_source_and_both_signature_results(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            cert = root / "cert.pem"
            cert.write_text("-----BEGIN CERTIFICATE-----\nYQ==\n-----END CERTIFICATE-----\n")
            cert_digest = sha256(b"a").hexdigest()

            def target(name, time):
                path = root / f"{name}.zip"
                with ZipFile(path, "w") as archive:
                    archive.writestr("META/misc_info.txt", "ab_update=true\n")
                    archive.writestr("SYSTEM/build.prop", f"ro.build.fingerprint={name}\n"
                                    f"ro.build.version.incremental={name}\nro.build.date.utc={time}\n")
                return path, sha256(path.read_bytes()).hexdigest()

            source, source_sha = target("old", 10)
            latest, latest_sha = target("new", 20)
            different, different_sha = target("other", 12)
            ota = root / "ota.zip"
            with ZipFile(ota, "w") as archive:
                archive.writestr("META-INF/com/android/metadata", "ota-type=AB\n"
                                 "pre-build=old\npre-build-incremental=old\npost-build=new\n"
                                 "post-build-incremental=new\npost-timestamp=20\n")
                archive.writestr("payload.bin", b"fixture")
            with patch.object(updater.subprocess, "run") as verify:
                verify.return_value.stdout = ("Whole package signature VERIFIED\n"
                                              "Payload signatures VERIFIED\n")
                args = (ota, cert, cert_digest, latest, latest_sha)
                with self.assertRaisesRegex(ValueError, "missing OTA streaming ranges"):
                    updater.verify_ota(*args, source, source_sha, "checker", require_streaming=True)
                verify.assert_not_called()
                record = updater.verify_ota(*args, source, source_sha, "checker")
                self.assertFalse(record["streamingVerified"])
                self.assertEqual(record["sourceTargetFilesSha256"], source_sha)
                with self.assertRaisesRegex(ValueError, "source build"):
                    updater.verify_ota(*args, different, different_sha, "checker")
                with self.assertRaisesRegex(ValueError, "expected a full OTA"):
                    updater.verify_ota(*args, None, None, "checker")
                # The installed build is Mainline Generic, the release is for another device profile.
                with patch.object(updater, "mainline_generic_device", side_effect=lambda build:
                                  "Generic_x86_64" if build["ro.build.version.incremental"] == "old" else None), \
                        patch.object(updater, "verify_mainline_generic_ab"), \
                        patch.object(updater, "verify_system_ota_certificate"), \
                        self.assertRaisesRegex(ValueError, "between Mainline Generic and another device"):
                    updater.verify_ota(*args, source, source_sha, "checker")
                verify.return_value.stdout = "Whole package signature VERIFIED\n"
                with self.assertRaisesRegex(ValueError, "both package and payload"):
                    updater.verify_ota(*args, source, source_sha, "checker")

    def test_generic_publication_enforces_installed_root_rollback_index(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            cert = root / "cert.pem"
            cert.write_text("-----BEGIN CERTIFICATE-----\nYQ==\n-----END CERTIFICATE-----\n")
            trust = io.BytesIO()
            with ZipFile(trust, "w") as archive:
                archive.writestr("ota.pem", cert.read_bytes())

            def target(name, timestamp, index, location=0):
                package = root / f"{name}-{index}-{location}.zip"
                vbmeta = bytearray(256)
                vbmeta[:4] = b"AVB0"
                struct.pack_into(">QII", vbmeta, 112, index, 0, location)
                with ZipFile(package, "w") as archive:
                    archive.writestr("META/misc_info.txt", "ab_update=true\n")
                    archive.writestr("SYSTEM/build.prop", "ro.product.system.device=Generic_x86_64\n"
                                     f"ro.build.fingerprint={name}\nro.build.version.incremental={name}\n"
                                     f"ro.build.date.utc={timestamp}\n")
                    archive.writestr(updater.SYSTEM_OTA_CERTIFICATES, trust.getvalue())
                    archive.writestr("IMAGES/vbmeta.img", vbmeta)
                return package, sha256(package.read_bytes()).hexdigest()

            source = target("old", 10, 5)
            ota = root / "ota.zip"
            for full in (True, False):
                with ZipFile(ota, "w") as archive:
                    prebuild = "" if full else "pre-build=old\npre-build-incremental=old\n"
                    archive.writestr("META-INF/com/android/metadata",
                                     "ota-type=AB\npre-device=Generic_x86_64\n"
                                     f"{prebuild}post-build=new\npost-build-incremental=new\npost-timestamp=20\n")
                    archive.writestr("payload.bin", b"fixture")
                with patch.object(updater, "verify_mainline_generic_ab"), patch.object(updater.subprocess, "run") as verify:
                    verify.return_value.stdout = "Whole package signature VERIFIED\nPayload signatures VERIFIED\n"
                    for index, location, installed, error in (
                        (3, 0, "old", "below installed index 5"),
                        (5, 1, "old", "location 0"),
                        (5, 0, "different", "do not match the OTA feed build"),
                        (5, 0, "old", None),
                    ):
                        with self.subTest(full=full, index=index, location=location, installed=installed):
                            args = (ota, cert, sha256(b"a").hexdigest(), *target("new", 20, index, location),
                                    *source, "checker")
                            options = dict(require_mainline_generic=True, installed_build=installed, full_ota=full)
                            if error:
                                with self.assertRaisesRegex(ValueError, error):
                                    updater.verify_ota(*args, **options)
                                verify.assert_not_called()
                            else:
                                receipt = updater.verify_ota(*args, **options)
                                self.assertTrue(receipt["payloadVerified"])
                                self.assertEqual((receipt["installedRootAvbRollbackIndex"],
                                                  receipt["targetRootAvbRollbackIndex"]), (5, 5))
                                verify.assert_called_once()

    def test_index_binds_ota_to_digest_device_and_source(self):
        with TemporaryDirectory() as directory:
            package = Path(directory) / "update.zip"
            url = f"https://release.example/files/{package.name}"
            for source in (None, "build-1"):
                with self.subTest(source=source):
                    with ZipFile(package, "w") as archive:
                        metadata = "ota-type=AB\npre-device=awai_pc\npost-timestamp=1800000000\npost-sdk-level=36\n"
                        if source:
                            metadata += f"pre-build-incremental={source}\n"
                        archive.writestr("META-INF/com/android/metadata", metadata)
                        archive.writestr("payload.bin", b"fixture")
                        archive.writestr("payload_properties.txt", b"fixture")
                    digest = sha256(package.read_bytes()).hexdigest()
                    output = updater.make_index(package, url, digest, "awai_pc", "RELEASE", "24.0", source)
                    self.assertEqual(output, [{
                        "type": "RELEASE", "version": "24.0", "datetime": 1800000000,
                        "files": [{"filename": package.name, "sha256": digest, "size": package.stat().st_size,
                                   "url": url, "os_sdk_level": 36}],
                    }])
                    # One statement per assertRaises block: nothing after the line that raises would run.
                    with self.assertRaisesRegex(ValueError, "missing OTA streaming ranges"):
                        updater.make_index(package, url, digest, "awai_pc", "RELEASE", "24.0", source,
                                           require_streaming=True)
                    for invalid_digest, device, build, error in (
                        ("0" * 64, "awai_pc", source, "digest differs"),
                        (digest, "wrong_device", source, "selected device"),
                        (digest, "awai_pc", "another_build", "source build"),
                    ):
                        with self.assertRaisesRegex(ValueError, error):
                            updater.make_index(package, url, invalid_digest, device, "RELEASE", "24.0", build)

    def test_index_checks_ranges_against_signed_zip_layout(self):
        payload = struct.pack(">4sQQI", b"CrAU", 2, 2, 1) + b"met" + b"data"
        properties = b"FILE_SIZE=31\n"
        payload_offset = 30 + len("payload.bin")
        properties_offset = payload_offset + len(payload) + 30 + len("payload_properties.txt")
        ranges = f"payload_metadata.bin:{payload_offset}:27,payload.bin:{payload_offset}:{len(payload)},"
        ranges += f"payload_properties.txt:{properties_offset}:{len(properties)}"
        with TemporaryDirectory() as directory:
            package = Path(directory) / "update.zip"
            url = f"https://release.example/files/{package.name}"
            for candidate, error in (
                (ranges + "   ", None),
                (ranges.replace(f"payload.bin:{payload_offset}:", f"payload.bin:{payload_offset + 1}:"), "differs"),
                (ranges + ",metadata:999999999:1", "exceeds"),
                (ranges + f",payload_metadata.bin:{payload_offset}:27", "duplicate"),
            ):
                with self.subTest(candidate=candidate):
                    with ZipFile(package, "w") as archive:
                        archive.writestr("payload.bin", payload)
                        archive.writestr("payload_properties.txt", properties)
                        archive.writestr("META-INF/com/android/metadata", (
                            "ota-type=AB\npre-device=awai_pc\npost-timestamp=1800000000\n"
                            f"ota-property-files={candidate}\n"
                        ))
                    digest = sha256(package.read_bytes()).hexdigest()
                    args = (package, url, digest, "awai_pc", "RELEASE", "24.0", None)
                    if error:
                        with self.assertRaisesRegex(ValueError, error):
                            updater.make_index(*args)
                    else:
                        files = updater.make_index(*args, require_streaming=True)[0]["files"]
                        self.assertEqual(files[0]["ota_property_files"], candidate)

            with ZipFile(package, "w") as archive:
                large = b"x" * 65_537
                archive.writestr("payload.bin", payload)
                archive.writestr("payload_properties.txt", large)
                oversized = ranges.removesuffix(str(len(properties))) + str(len(large))
                archive.writestr("META-INF/com/android/metadata",
                                 "ota-type=AB\npre-device=awai_pc\npost-timestamp=1800000000\n"
                                 f"ota-property-files={oversized}\n")
            digest = sha256(package.read_bytes()).hexdigest()
            with self.assertRaisesRegex(ValueError, "payload properties exceed"):
                updater.make_index(package, url, digest, "awai_pc", "RELEASE", "24.0", None,
                                   require_streaming=True)


if __name__ == "__main__":
    unittest.main()
