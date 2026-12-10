# SPDX-License-Identifier: Apache-2.0
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

EFI = Path(__file__).with_name("efi")
sys.path.insert(0, str(EFI))
from tpm_nv_policy import rollback_policy  # noqa: E402

PCRS = {index: bytes([index]) * 32 for index in (4, 7, 13)}


class NvIndexPlanTest(unittest.TestCase):
    def plan(self, pcrs, *options):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "inventory").write_text(
                "AWAI_EFI_TPM2=RESPONDED\nAWAI_EFI_TPM2_NV_INVENTORY=COMPLETE\nAWAI_EFI_SECURE_BOOT=ON\n")
            (root / "vbmeta").write_text("Rollback Index: 5\nRollback Index Location: 0\n")
            profile = json.dumps({"device": "fixture", "bank": "sha256",
                                  "pcrs": {str(index): PCRS[index].hex() for index in pcrs}}).encode()
            (root / "pcrs").write_bytes(profile)
            return subprocess.run(
                [sys.executable, str(EFI / "check-nv-index-plan.py"), "--device", "fixture",
                 "--inventory", str(root / "inventory"), "--vbmeta-info", str(root / "vbmeta"),
                 "--assign", "0=0x01500020", "--managed-verity-index", "0x01500021",
                 "--approved-pcr-profile", str(root / "pcrs"),
                 "--approved-pcr-profile-sha256", hashlib.sha256(profile).hexdigest(), *options],
                capture_output=True, text=True)

    def policy(self, pcrs, *options):
        done = self.plan(pcrs, *options)
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)["policy"]

    def test_default_policy_is_pcr_4_and_7(self):
        policy = self.policy((4, 7))
        self.assertEqual(policy["pcrSelection"], "900000")
        self.assertEqual(policy, rollback_policy({4: PCRS[4], 7: PCRS[7]}))
        self.assertEqual(self.policy((4, 7), "--pcr-policy", "4+7"), policy)
        # PCR 13 in the approved profile does not change it.
        self.assertEqual(self.policy((4, 7, 13)), policy)

    def test_pcr_7_and_13_only_on_request(self):
        policy = self.policy((7, 13), "--pcr-policy", "7+13")
        self.assertEqual(policy["pcrSelection"], "802000")
        self.assertEqual(policy, rollback_policy({7: PCRS[7], 13: PCRS[13]}))
        self.assertEqual(self.policy((4, 7, 13), "--pcr-policy", "7+13"), policy)

    def test_missing_pcr_is_refused(self):
        for pcrs, options in (((7, 13), ()), ((4, 13), ()), ((4, 7), ("--pcr-policy", "7+13")),
                              ((4, 13), ("--pcr-policy", "7+13"))):
            with self.subTest(pcrs=pcrs, options=options):
                done = self.plan(pcrs, *options)
                self.assertEqual(done.returncode, 1)
                self.assertIn("approved PCR profile must include", done.stderr)

    def test_unknown_policy_is_refused(self):
        self.assertEqual(self.plan((4, 7, 13), "--pcr-policy", "7").returncode, 2)


if __name__ == "__main__":
    unittest.main()
