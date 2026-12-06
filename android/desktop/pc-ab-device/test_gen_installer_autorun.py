"""AWAI-4313: device files regenerate their reviewed factory installer scripts byte for byte."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import copy
import json
import shutil
import subprocess
import unittest

HERE = Path(__file__).resolve().parent
DEVICES = HERE / "devices"
spec = spec_from_file_location("gen_installer_autorun", HERE / "gen-installer-autorun.py")
gen = module_from_spec(spec)
spec.loader.exec_module(gen)


def load(name):
    return json.loads((DEVICES / f"{name}.json").read_text())


class GenInstallerAutorunTest(unittest.TestCase):
    def test_golden_scripts(self):
        goldens = sorted((DEVICES / "golden").glob("*.autorun.sh"))
        self.assertTrue(goldens)
        for golden in goldens:
            device, installer = golden.name[: -len(".autorun.sh")].split(".", 1)
            with self.subTest(golden=golden.name):
                self.assertEqual(gen.render(load(device), installer), golden.read_text())

    def test_every_installer_has_a_golden(self):
        for path in DEVICES.glob("*.json"):
            for installer in json.loads(path.read_text()).get("installers") or {}:
                self.assertTrue((DEVICES / "golden" / f"{path.stem}.{installer}.autorun.sh").exists())

    def test_goldens_parse(self):
        shell = shutil.which("bash")
        if not shell:
            self.skipTest("bash not available")
        for golden in (DEVICES / "golden").glob("*.autorun.sh"):
            subprocess.run([shell, "-n", str(golden)], check=True)

    def test_identity_and_guid(self):
        script = gen.render(load("lab-6600h-1"), "factory-v4-lab")
        self.assertIn("1C969B33-CEAA-7C1F-27AA-0C47A960994A|1C969B33-CEAA-7C1F-27AA0C47A960994A) ;;", script)
        self.assertIn('= 0c:47:a9:60:99:4a || continue', script)
        self.assertIn('sgdisk -U "$device_guid" "$disk"', script)
        self.assertIn("EXISTING_DATA_NOT_WRITTEN", script)

    def test_same_guid_does_not_rewrite(self):
        device = load("lab-6600h-1")
        device["installers"]["factory-v4-lab"]["image"]["diskGuid"] = device["gpt"]["diskGuid"]
        self.assertNotIn("sgdisk -U", gen.render(device, "factory-v4-lab"))

    def test_known_disk_is_pinned(self):
        device = load("lab-6600h-1")
        device["identity"]["nvmeWwids"] = ["eui.0011223344556677"]
        device["identity"]["diskBytes"] = 256060514304
        script = gen.render(device, "factory-v4-lab")
        self.assertIn("    eui.0011223344556677) ;;", script)
        self.assertIn('test "$size" = 256060514304', script)

    def test_refusals(self):
        base = load("lab-6600h-1")
        cases = {
            "bad sha": lambda d: d["installers"]["factory-v4-lab"]["image"].update(zstSha256="x"),
            "no mac": lambda d: d["model"].pop("lanMac"),
            "quote in banner": lambda d: d["installers"]["factory-v4-lab"].update(banner="it's"),
            "small disk": lambda d: d["identity"].update(diskBytes=1024),
            "bad url": lambda d: d["installers"]["factory-v4-lab"]["image"].update(url="http://x/a b"),
        }
        for label, mutate in cases.items():
            device = copy.deepcopy(base)
            mutate(device)
            with self.subTest(case=label), self.assertRaises(SystemExit):
                gen.render(device, "factory-v4-lab")
        with self.assertRaises(SystemExit):
            gen.render(base, "missing")


if __name__ == "__main__":
    unittest.main()
