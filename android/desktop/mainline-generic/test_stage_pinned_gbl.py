"""stage_pinned_gbl.py: the PC loader never takes the arm64 patch or a test AVB key (AWAI-4098)."""
import hashlib
import re
import runpy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

EFI = Path(__file__).resolve().parent / "efi"
TOOL = runpy.run_path(str(EFI / "stage_pinned_gbl.py"))
stage, header, StageError = TOOL["stage"], TOOL["test_avb_key_header"], TOOL["StageError"]
KEY = (4096).to_bytes(4, "big") + bytes(range(256)) * 4 + bytes(4)


class StagePinnedGblTest(unittest.TestCase):
    def test_the_pc_loader_takes_no_test_key(self):
        with TemporaryDirectory() as folder:
            key = Path(folder) / "key.bin"
            key.write_bytes(KEY)
            with self.assertRaisesRegex(StageError, "release AVB key only"):
                stage(Path(folder), test_avb_key=key)
            with self.assertRaisesRegex(StageError, "unknown architecture"):
                stage(Path(folder), arch="riscv64")

    def test_the_arm64_patch_is_not_among_the_shared_patches(self):
        self.assertNotIn(TOOL["ARM64_PATCH"], TOOL["PATCHES"])
        self.assertTrue((EFI / TOOL["ARM64_PATCH"]).is_file())

    def test_the_test_key_header_holds_exactly_the_key(self):
        text = header(KEY).decode()
        self.assertEqual(bytes(int(value, 16) for value in re.findall(r"0x([0-9a-f]{2})", text)), KEY)
        self.assertIn("TEST KEY", text)
        self.assertIn(hashlib.sha256(KEY).hexdigest(), text)

    def test_other_keys_are_refused(self):
        release = (EFI / "release-avb-key.h").read_text()
        own = bytes(int(value, 16) for value in re.findall(r"0x([0-9a-f]{2})", release))
        with self.assertRaisesRegex(StageError, "is the release key"):
            header(own)
        with self.assertRaisesRegex(StageError, "RSA4096"):
            header(KEY[:-1])


if __name__ == "__main__":
    unittest.main()
