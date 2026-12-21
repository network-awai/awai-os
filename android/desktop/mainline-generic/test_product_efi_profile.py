# SPDX-License-Identifier: Apache-2.0
from copy import deepcopy
from pathlib import Path
import runpy
import unittest
from zlib import crc32

render = runpy.run_path(str(Path(__file__).with_name("efi") / "render-product-profile.py"))["render"]


def sample_seed():
    env = b"# GRUB Environment Block\n" + b"#" * (1024 - len(b"# GRUB Environment Block\n"))
    generation = b"\0" * 7 + b"\1"
    data = bytearray(4096)
    data[:16] = b"AWAIST01" + generation
    data[64:1088] = env
    seal = bytearray(4096)
    seal[:16] = b"AWAIOK01" + generation
    seal[16:20] = crc32(data).to_bytes(4, "big")
    seal[20:24] = crc32(seal[:20]).to_bytes(4, "big")
    return bytes(data + seal + bytearray((1 << 20) - 8192))


class ProductEfiProfileTest(unittest.TestCase):
    def setUp(self):
        self.qualification = {
            "device": "fixture", "logicalSectorBytes": 512,
            "diskGuid": "01020304-1122-3344-8000-111111111111",
            "persist": {"guid": "02030405-1122-3344-8000-111111111111", "firstLba": 8192, "lastLba": 12287},
            "bootState": {"guid": "03040506-1122-3344-8000-111111111111", "firstLba": 16384, "lastLba": 18431},
            "writerFencingEvidenceSha256": "aa" * 32, "durableFlushEvidenceSha256": "bb" * 32,
        }
        self.plan = {
            "device": "fixture", "result": "no-inventory-collision",
            "proposedNvIndexes": {"0": "0x01500020"},
            "managedVerity": {"nvIndex": "0x01500021", "byteLength": 33},
        }
        self.info = b"Rollback Index: 5\nRollback Index Location: 0\n"

    def test_factory_profile_preserves_raw_gpt_guid_and_enrolled_nv_configuration(self):
        emitted = render(self.qualification, self.plan, self.info, sample_seed())
        self.assertIn("qualified_disk[] = { 0x04, 0x03, 0x02, 0x01, 0x22, 0x11", emitted)
        self.assertIn(".first_lba = 16384ull, .last_lba = 18431ull", emitted)
        self.assertIn(".root_index = 0x01500020u, .verity_index = 0x01500021u, .minimum_root_value = 5ull", emitted)
        self.assertIn("factory_environment[AWAI_GRUBENV_SIZE] = {\n    0x23, 0x20, 0x47", emitted)

    def test_gbl_epoch_policy_and_recommissioning_are_opt_in(self):
        default = render(self.qualification, self.plan, self.info, sample_seed())
        self.assertNotIn("bind_gbl_epoch", default)
        self.assertNotIn("allow_recommission", default)
        off = {**self.qualification, "bindGblEpoch": False, "allowRecommission": False}
        self.assertEqual(render(off, self.plan, self.info, sample_seed()), default)
        epoch = render({**self.qualification, "bindGblEpoch": True}, self.plan, self.info, sample_seed())
        self.assertIn(".define_factory_indexes = false, .bind_gbl_epoch = true }", epoch)
        self.assertNotIn("allow_recommission", epoch)
        service = render({**self.qualification, "allowRecommission": True}, self.plan, self.info, sample_seed())
        self.assertIn("    .allow_recommission = true,\n};", service)
        self.assertNotIn("bind_gbl_epoch", service)
        for field in ("bindGblEpoch", "allowRecommission"):
            for value in ("true", 1, None):
                with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                    render({**self.qualification, field: value}, self.plan, self.info, sample_seed())

    def test_factory_profile_rejects_drift_between_storage_and_tpm_inputs(self):
        for name, value in (("device", "other"), ("writerFencingEvidenceSha256", ""), ("logicalSectorBytes", 4096)):
            with self.subTest(name=name), self.assertRaises(ValueError):
                render({**self.qualification, name: value}, self.plan, self.info, sample_seed())

        invalid = deepcopy(self.qualification)
        invalid["persist"]["lastLba"] = invalid["bootState"]["firstLba"]
        with self.assertRaisesRegex(ValueError, "separate"):
            render(invalid, self.plan, self.info, sample_seed())

        collision = {**self.plan, "proposedNvIndexes": {"0": "0x01500021"}}
        with self.assertRaisesRegex(ValueError, "distinct"):
            render(self.qualification, collision, self.info, sample_seed())

    def test_profile_rejects_a_zero_rollback_floor(self):
        with self.assertRaisesRegex(ValueError, "nonzero"):
            render(self.qualification, self.plan, self.info.replace(b"Index: 5", b"Index: 0"), sample_seed())

    def test_profile_rejects_modified_or_non_initial_seed(self):
        for offset in (15, 64, 4096, 8192):
            seed = bytearray(sample_seed())
            seed[offset] ^= 1
            with self.subTest(offset=offset), self.assertRaisesRegex(ValueError, "generation-1"):
                render(self.qualification, self.plan, self.info, seed)


if __name__ == "__main__":
    unittest.main()
