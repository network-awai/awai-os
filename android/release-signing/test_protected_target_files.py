import hashlib
import io
from pathlib import Path
import runpy
import stat
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile, ZipInfo


TOOL = runpy.run_path(str(Path(__file__).with_name("prepare-target-files.py")))
FSTAB_FILES = (
    "VENDOR/etc/fstab.generic_awai_ab",
    "VENDOR_BOOT/RAMDISK/system/etc/fstab.generic_awai_ab",
)
MISC = "/dev/block/by-name/misc /misc emmc defaults defaults\n"
FSTAB = "\n".join(
    f"{name} /{name} erofs ro logical,first_stage_mount,slotselect,avb=vbmeta"
    for name in ("system", "vendor", "system_dlkm", "vendor_dlkm")
) + "\n" + MISC
LABEL_FILE = "VENDOR/etc/selinux/vendor_file_contexts"
LABELS = "\n".join(
    f"/dev/block/by-name/{name} u:object_r:{kind}_block_device:s0"
    for name, kind in (("misc", "misc"), ("super", "super"), ("boot_[ab]", "boot"),
                       ("vendor_boot_[ab]", "boot"), ("vbmeta_[ab]", "boot"))
)
QA_ADB = "SYSTEM/system_ext/etc/init/awai_qa_adb.rc"
ADB_ROOT = "ROOT/adb_keys"
ADB_PRODUCT = "PRODUCT/etc/security/adb_keys"


def target_files(*, fstab=FSTAB, labels=LABELS, qa_entry=None, adb_link=None, protected=True):
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr("META/misc_info.txt", "avb_avbtool=avbtool\n")
        archive.writestr("META/otakeys.txt", "testkey.x509.pem\n")
        if protected:
            archive.writestr("BOOT/RAMDISK/system/bin/generic_init", "awai_boot_state_part_uuid")
            for name in FSTAB_FILES:
                archive.writestr(name, fstab)
            archive.writestr(LABEL_FILE, labels)
            archive.writestr("SYSTEM/system_ext/etc/init/init_dev_config_override.rc",
                             "service init_dev_config /vendor/bin/hardware_detect\n"
                             "    override\n    seclabel u:r:init_dev_config:s0\n")
            archive.writestr("VENDOR/bin/hardware_detect", b"\x7fELF")
        if qa_entry:
            archive.writestr(qa_entry, "diagnostic fixture\n")
        if adb_link:
            link = ZipInfo(ADB_ROOT)
            link.create_system = 3
            link.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(link, adb_link)
    return buffer.getvalue()


class ProtectedTargetFilesTest(unittest.TestCase):
    def inspect(self, **options):
        with ZipFile(io.BytesIO(target_files(**options))) as archive:
            return TOOL["protected_pc_layout"](archive)

    def test_valid_protected_and_legacy_layouts(self):
        self.assertEqual(self.inspect(), "protected-v3")
        self.assertEqual(self.inspect(protected=False), "legacy")

    def test_raw_misc_must_exist_once(self):
        with self.assertRaisesRegex(ValueError, r"fstab missing: /misc"):
            self.inspect(fstab=FSTAB.replace(MISC, ""))
        with self.assertRaisesRegex(ValueError, r"duplicate or malformed.* /misc"):
            self.inspect(fstab=FSTAB + MISC)
        with self.assertRaisesRegex(ValueError, r"/misc must refer to the raw boot disk"):
            self.inspect(fstab=FSTAB.replace("/by-name/misc", "/by-name/userdata"))

    def test_ota_labels_are_required(self):
        with self.assertRaisesRegex(ValueError, r"labels missing: /dev/block/by-name/super"):
            self.inspect(labels="\n".join(line for line in LABELS.splitlines()
                                         if "/by-name/super " not in line))
        with self.assertRaisesRegex(ValueError, r"invalid.* label for /dev/block/by-name/super"):
            self.inspect(labels=LABELS.replace("super_block_device", "block_device"))

    def test_dedicated_signing_preflight_keeps_the_qa_build_out(self):
        self.assertEqual(self.inspect(qa_entry=QA_ADB), "protected-v3")
        with TemporaryDirectory() as directory:
            raw = Path(directory) / "target.zip"
            output = Path(directory) / "prepared.zip"
            for options in ({"qa_entry": QA_ADB}, {"qa_entry": ADB_ROOT},
                            {"qa_entry": ADB_PRODUCT, "adb_link": "/product/etc/security/adb_keys"},
                            {"adb_link": "/data/misc/adb/adb_keys"}):
                with self.subTest(options=options):
                    original = target_files(**options)
                    raw.write_bytes(original)
                    entry = options.get("qa_entry", ADB_ROOT)
                    with self.assertRaisesRegex(ValueError, f"isolated QA ADB material: {entry}"):
                        TOOL["prepare"](raw, hashlib.sha256(original).hexdigest(), output,
                                        dedicated_ota_key=True, require_protected_pc=True)
                    self.assertFalse(output.exists())
            valid = target_files(adb_link="/product/etc/security/adb_keys")
            raw.write_bytes(valid)
            receipt = TOOL["prepare"](raw, hashlib.sha256(valid).hexdigest(), output,
                                      dedicated_ota_key=True, require_protected_pc=True)
            self.assertEqual(receipt["otaKeyRole"], "awai-ota-release")
            self.assertEqual(receipt["preparedSha256"], hashlib.sha256(output.read_bytes()).hexdigest())

    def test_protected_checks_are_opt_in_for_signing(self):
        with TemporaryDirectory() as directory:
            raw = Path(directory) / "target.zip"
            for index, protected in enumerate((True, False)):
                original = target_files(protected=protected, qa_entry=QA_ADB)
                raw.write_bytes(original)
                output = Path(directory) / f"prepared-{index}.zip"
                TOOL["prepare"](raw, hashlib.sha256(original).hexdigest(), output, dedicated_ota_key=True)
                self.assertTrue(output.exists())
            with self.assertRaisesRegex(ValueError, "do not use the protected"):
                TOOL["prepare"](raw, hashlib.sha256(original).hexdigest(), Path(directory) / "refused.zip",
                                dedicated_ota_key=True, require_protected_pc=True)


if __name__ == "__main__":
    unittest.main()
