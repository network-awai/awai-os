"""stage_pinned_gbl.py: the PC loader never takes the arm64 patch (AWAI-4098), and a loader with a test AVB key is never
signed for a PC (AWAI-4866)."""
import hashlib
import re
import runpy
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

EFI = Path(__file__).resolve().parent / "efi"
TOOL = runpy.run_path(str(EFI / "stage_pinned_gbl.py"))
stage, header, StageError = TOOL["stage"], lambda key: TOOL["avb_key_header"](key, True), TOOL["StageError"]
SIGN_EFI = EFI.parents[1] / "pc-ab-device/uefi-keys/sign-efi.py"
loader_problem = runpy.run_path(str(SIGN_EFI))["loader_problem"]
KEY = (4096).to_bytes(4, "big") + bytes(range(256)) * 4 + bytes(4)


class StagePinnedGblTest(unittest.TestCase):
    def test_a_loader_with_a_test_key_gets_no_product_signature(self):
        release = bytes(int(value, 16) for value in re.findall(r"0x([0-9a-f]{2})", (EFI / "release-avb-key.h").read_text()))
        mark = b"\0AWAI_EFI_REFUSED=%s\0"
        self.assertIsNone(loader_problem(b"MZ" + mark + release + b"tail"))
        self.assertIsNone(loader_problem(b"MZ another EFI program"))
        self.assertIn("test loader", loader_problem(b"MZ" + mark + KEY))
        with TemporaryDirectory() as folder:
            source = Path(folder) / "in.efi"
            source.write_bytes(b"MZ" + mark + KEY)
            done = subprocess.run([sys.executable, "-I", str(SIGN_EFI), "signer-is-not-run", str(source),
                                   hashlib.sha256(source.read_bytes()).hexdigest(), str(Path(folder) / "out.efi")],
                                  capture_output=True, text=True)
            self.assertNotEqual(done.returncode, 0)
            self.assertIn("test loader for a VM", done.stderr)

    def test_unknown_architectures_are_refused(self):
        with TemporaryDirectory() as folder:
            with self.assertRaisesRegex(StageError, "unknown architecture"):
                stage(Path(folder), arch="riscv64")

    def test_the_arm64_loader_has_its_own_release_key(self):
        """AWAI-4885: never the PC's key, and nothing at all until the owner has made the arm64 key."""
        own = EFI / TOOL["ARM64_RELEASE_KEY"]
        with TemporaryDirectory() as folder:
            if not own.exists():
                with self.assertRaisesRegex(StageError, "no AVB key yet"):
                    stage(Path(folder), arch="arm64")
            else:
                text = TOOL["avb_key_header"](own.read_bytes(), False).decode()
                self.assertNotIn("TEST KEY", text)
                self.assertIn(hashlib.sha256(own.read_bytes()).hexdigest(), text)
        pc = bytes(int(value, 16) for value in re.findall(r"0x([0-9a-f]{2})", (EFI / "release-avb-key.h").read_text()))
        with self.assertRaisesRegex(StageError, "is the PC release key"):
            TOOL["avb_key_header"](pc, False)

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
