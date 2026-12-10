"""collect-ota-readback.sh against a fake adb; no device."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().with_name("collect-ota-readback.sh")
FAKE_ADB = """#!/bin/sh
shift 2
case "$*" in
    get-state) echo device ;;
    *ro.product.device*) echo "$FAKE_PROPS" ;;
    *sha256sum*) echo "$FAKE_SHA  marker" ;;
    logcat*) echo "update_verifier: Marked slot as booted successfully" ;;
esac
"""
MARKER = "/sdcard/Documents/awai-ota-test.txt"


class Readback(unittest.TestCase):
    def collect(self, *args, props="Generic_x86_64|200|_b|1|green", sha="a" * 64):
        with tempfile.TemporaryDirectory() as tmp:
            adb = Path(tmp) / "adb"
            adb.write_text(FAKE_ADB)
            adb.chmod(0o755)
            env = dict(os.environ, PATH=f"{tmp}{os.pathsep}{os.environ['PATH']}", FAKE_PROPS=props, FAKE_SHA=sha)
            return subprocess.run(["bash", str(SCRIPT), *args], env=env, capture_output=True, text=True, timeout=60)

    def test_updated_pc_passes(self):
        r = self.collect("host:5555", "200", "_a", MARKER, "A" * 64)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("product=Generic_x86_64", r.stdout)
        self.assertIn("Marked slot as booted successfully", r.stdout)
        self.assertIn("retained_marker_sha256=" + "a" * 64, r.stdout)

    def test_wrong_state_fails(self):
        for props in ("virtio_x86_64|200|_b|1|green", "Generic_x86_64|199|_b|1|green", "Generic_x86_64|200|_a|1|green",
                      "Generic_x86_64|200||1|green", "Generic_x86_64|200|_b||green", "Generic_x86_64|200|_b|1|orange"):
            with self.subTest(props=props):
                self.assertEqual(self.collect("host:5555", "200", "_a", props=props).returncode, 1)

    def test_changed_marker_fails(self):
        self.assertEqual(self.collect("host:5555", "200", "_a", MARKER, "b" * 64).returncode, 1)

    def test_bad_arguments_are_refused(self):
        for args in (["host:5555"], ["host;id", "200"], ["host:5555", "200", "_c"], ["host:5555", "200", "_a", MARKER],
                     ["host:5555", "200", "_a", "/data/x", "a" * 64]):
            with self.subTest(args=args):
                self.assertEqual(self.collect(*args).returncode, 2)


if __name__ == "__main__":
    unittest.main()
