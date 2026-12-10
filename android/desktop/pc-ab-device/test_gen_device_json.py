"""AWAI-4316: a new unit goes from a probe to a device file and its factory installer, untouched by hand."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import json
import os
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
DEVICES = HERE / "devices"


def load_module(name, file):
    spec = spec_from_file_location(name, HERE / file)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gen = load_module("gen_device_json", "gen-device-json.py")
autorun = load_module("gen_installer_autorun", "gen-installer-autorun.py")


def device(name):
    return json.loads((DEVICES / f"{name}.json").read_text())


def write(root, path, text):
    target = Path(root) / path.lstrip("/")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text)


def fake_unit(root, *, wired=1, cpu="AMD Ryzen 7 7735HS with Radeon Graphics"):
    """A sysfs/proc tree like a 7735HS unit's, enough for probe-unit.sh."""
    write(root, "/proc/cpuinfo", f"processor\t: 0\nmodel name\t: {cpu}\nflags\t: fpu\n")
    write(root, "/sys/class/dmi/id/product_uuid", "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9\n")
    write(root, "/sys/class/dmi/id/board_name", "F7BSD\n")
    write(root, "/sys/class/dmi/id/bios_vendor", "American Megatrends International, LLC.\n")
    write(root, "/sys/class/dmi/id/bios_version", "5.27\n")
    write(root, "/sys/class/dmi/id/bios_date", "06/12/2026\n")
    write(root, "/sys/block/nvme0n1/size", "500118192\n")
    write(root, "/sys/block/nvme0n1/wwid", "eui.0123456789abcdef\n")
    write(root, "/sys/block/nvme0n1/queue/logical_block_size", "512\n")
    write(root, "/sys/block/nvme0n1/device/model", "KINGSTON OM8PGP4256Q-A0                  \n")
    nics = [("enp2s0", "wired", "0c:47:a9:61:00:01", "r8169")]
    nics += [(f"enp3s{i}", "wired", f"0c:47:a9:61:00:1{i}", "r8169") for i in range(wired - 1)]
    nics += [("wlan0", "wireless", "d8:12:65:00:00:02", "rtw89_8851be")]
    for name, kind, mac, driver in nics:
        base = Path(root) / "sys/class/net" / name
        (base / "device").mkdir(parents=True)
        os.symlink(f"../../../bus/pci/drivers/{driver}", base / "device" / "driver")
        (base / "address").write_text(mac + "\n")
        if kind == "wireless":
            (base / "wireless").mkdir()
    (Path(root) / "sys/class/net/lo").mkdir(parents=True)
    write(root, "/sys/class/net/lo/address", "00:00:00:00:00:00\n")


def probe(**unit):
    shell = shutil.which("sh")
    with tempfile.TemporaryDirectory() as root:
        fake_unit(root, **unit)
        out = subprocess.run([shell, str(HERE / "probe-unit.sh")], env={"PROBE_ROOT": root, "PATH": os.environ["PATH"]},
                             check=True, capture_output=True, text=True).stdout
    return out.encode(), json.loads(out)


class GenDeviceJsonTest(unittest.TestCase):
    def setUp(self):
        self.reference = device("7735hs-shipment-1")

    def build(self, data, **kw):
        raw, parsed = data
        kw.setdefault("installer_source", (device("lab-6600h-1"), "factory-v4-lab"))
        kw.setdefault("lan", "10.10.10.31/24")
        return gen.build(parsed, raw, kw.pop("device_id", "7735hs-unit-02"), self.reference, **kw)

    def test_probe_reads_the_unit(self):
        _, parsed = probe()
        self.assertEqual(parsed["smbiosUuid"], "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9")
        self.assertEqual(parsed["disk"]["model"], "KINGSTON OM8PGP4256Q-A0")
        self.assertEqual(parsed["disk"]["sectors512"], "500118192")
        self.assertEqual({n["name"]: n["kind"] for n in parsed["nics"]}, {"enp2s0": "wired", "wlan0": "wireless"})
        self.assertEqual(parsed["nics"][0]["driver"], "r8169")

    def test_probe_to_installer(self):
        new = self.build(probe())
        self.assertEqual(new["gpt"], self.reference["gpt"])  # shared disk GUID: one EFI for the fleet
        self.assertEqual(new["model"]["lanMac"], "0c:47:a9:61:00:01")
        self.assertEqual(new["identity"], {"smbiosUuid": "0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9",
                                           "nvmeWwids": ["eui.0123456789abcdef"],
                                           "diskBytes": 500118192 * 512, "logicalSectorBytes": 512})
        self.assertEqual(new["uefiKeys"], "undecided")
        script = autorun.render(new, "factory-v4-lab")
        self.assertIn("0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9) ;;", script)
        self.assertIn("= 0c:47:a9:61:00:01 || continue", script)
        self.assertIn("10.10.10.31/24", script)
        self.assertIn(f'test "$size" = {500118192 * 512}', script)
        self.assertNotIn("sgdisk -U", script)  # the image already carries the fleet disk GUID

    def test_output_is_deterministic(self):
        data = probe()
        self.assertEqual(json.dumps(self.build(data)), json.dumps(self.build(data)))

    def test_refusals(self):
        cases = [
            ("not the reference", dict(cpu="AMD Ryzen 5 6600H with Radeon Graphics"), {}),
            ("not the reference", dict(cpu="AMD Ryzen 7 7735HSX"), {}),
            ("exactly one wired NIC", dict(wired=2), {}),
            ("already the address", {}, dict(lan="10.10.10.252/24")),
            ("own id", {}, dict(device_id="7735hs-shipment-1")),
            ("IPv4 CIDR", {}, dict(lan="10.10.10.31")),
        ]
        for message, unit, kw in cases:
            with self.subTest(message=message):
                with self.assertRaisesRegex(gen.Refused, message):
                    self.build(probe(**unit), **kw)

    def test_refuses_the_reference_unit_and_a_small_disk(self):
        raw, parsed = probe()
        parsed["smbiosUuid"] = self.reference["identity"]["smbiosUuid"]
        with self.assertRaisesRegex(gen.Refused, "reference unit itself"):
            self.build((raw, parsed))
        raw, parsed = probe()
        parsed["disk"]["sectors512"] = "1000"
        with self.assertRaisesRegex(gen.Refused, "partition table needs"):
            self.build((raw, parsed))

    def test_without_installer(self):
        new = self.build(probe(), installer_source=None, lan=None)
        self.assertNotIn("installers", new)


if __name__ == "__main__":
    unittest.main()
