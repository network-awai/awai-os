"""AWAI-4313: every device file regenerates its reviewed EFI backend profiles byte for byte."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import json
import unittest

HERE = Path(__file__).resolve().parent
DEVICES = HERE / "devices"
spec = spec_from_file_location("gen_efi_profile", HERE / "gen-efi-profile.py")
gen = module_from_spec(spec)
spec.loader.exec_module(gen)


def load(name):
    return json.loads((DEVICES / f"{name}.json").read_text())


class GenEfiProfileTest(unittest.TestCase):
    def test_golden_profiles(self):
        goldens = sorted((DEVICES / "golden").glob("*.c"))
        self.assertTrue(goldens)
        for golden in goldens:
            device, profile = golden.stem.split(".", 1)
            with self.subTest(golden=golden.name):
                self.assertEqual(gen.render(load(device), profile, DEVICES), golden.read_text())

    def test_every_profile_has_a_golden(self):
        for path in DEVICES.glob("*.json"):
            for profile in json.loads(path.read_text())["efiProfiles"]:
                self.assertTrue((DEVICES / "golden" / f"{path.stem}.{profile}.c").exists(), f"{path.stem}.{profile}")

    def test_device_files_are_consistent(self):
        for path in DEVICES.glob("*.json"):
            device = json.loads(path.read_text())
            with self.subTest(device=path.stem):
                self.assertEqual(device["schema"], "awai.pc.device.v1")
                self.assertEqual(device["deviceId"], path.stem)
                parts = sorted(device["gpt"]["partitions"], key=lambda p: p["firstLba"])
                self.assertEqual(len({p["name"] for p in parts}), len(parts))
                for left, right in zip(parts, parts[1:]):
                    self.assertLessEqual(left["firstLba"] + left["sectors"], right["firstLba"])

    def test_refuses_unknown_profile(self):
        with self.assertRaises(SystemExit):
            gen.render(load("7735hs-shipment-1"), "no-such-profile", DEVICES)

    def test_refuses_missing_partition(self):
        device = load("7735hs-shipment-1")
        device["gpt"]["partitions"] = [p for p in device["gpt"]["partitions"] if p["name"] != "persist"]
        with self.assertRaises(SystemExit):
            gen.render(device, "factory-v4", DEVICES)

    def test_disk_guid_changes_only_qualified_disk(self):
        device = load("7735hs-shipment-1")
        before = gen.render(device, "factory-v4", DEVICES).splitlines()
        device["gpt"]["diskGuid"] = "4E75CFE0-5E21-4465-8889-11B0DEEBCD67"
        after = gen.render(device, "factory-v4", DEVICES).splitlines()
        changed = [b for a, b in zip(before, after) if a != b]
        self.assertEqual(len(changed), 1)
        self.assertTrue(changed[0].startswith("static const uint8_t qualified_disk[] = { 0xe0, 0xcf, 0x75, 0x4e,"))


if __name__ == "__main__":
    unittest.main()
