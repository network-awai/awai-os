"""fleet-ops collect-ota-readback step (replaces collect-ota-readback.sh, AWAI-4377) against a fake adb; no device."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BUILDERS_MTS = Path(__file__).resolve().parent / "osdk/fleet-builders.mts"
FAKE_ADB = """#!/bin/sh
shift 2
IFS='|' read -r P_DEV P_INC P_SLOT P_BOOT P_VB <<EOF
$FAKE_PROPS
EOF
case "$*" in
    get-state) echo device ;;
    "shell getprop ro.product.device") echo "$P_DEV" ;;
    "shell getprop ro.build.version.incremental") echo "$P_INC" ;;
    "shell getprop ro.boot.slot_suffix") echo "$P_SLOT" ;;
    "shell getprop sys.boot_completed") echo "$P_BOOT" ;;
    "shell getprop ro.boot.verifiedbootstate") echo "$P_VB" ;;
    *sha256sum*) echo "$FAKE_SHA  marker" ;;
    logcat*) echo "update_verifier: Marked slot as booted successfully" ;;
esac
"""
MARKER = "/sdcard/Documents/awai-ota-test.txt"


def load_readback_step():
    return subprocess.check_output(
        ["node", "--input-type=module", "-e",
         f"import {{ COLLECT_OTA_READBACK_STEP }} from {json.dumps(BUILDERS_MTS.as_uri())}; process.stdout.write(COLLECT_OTA_READBACK_STEP);"],
        text=True, timeout=30,
    )


class Readback(unittest.TestCase):
    def collect(self, payload, props="Generic_x86_64|200|_b|1|green", sha="a" * 64):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            adb = root / "adb"
            adb.write_text(FAKE_ADB)
            adb.chmod(0o755)
            step = root / "step.py"
            step.write_text(load_readback_step())
            in_json = root / "input.json"
            out_json = root / "result.json"
            in_json.write_text(json.dumps({"workdir": tmp, **payload}))
            env = dict(os.environ, PATH=f"{tmp}{os.pathsep}{os.environ['PATH']}", FAKE_PROPS=props, FAKE_SHA=sha)
            proc = subprocess.run([sys.executable, "-I", str(step), str(in_json), str(out_json)],
                                  env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            return json.loads(out_json.read_text())

    def test_updated_pc_passes(self):
        r = self.collect({"serial": "host:5555", "expectedIncremental": "200", "previousSlot": "_a",
                          "retainedFile": MARKER, "retainedSha256": "A" * 64})
        self.assertTrue(r["ok"], r.get("error"))
        self.assertIn("product=Generic_x86_64", r["output"])
        self.assertIn("Marked slot as booted successfully", r["output"])
        self.assertIn("retained_marker_sha256=" + "a" * 64, r["output"])

    def test_wrong_state_fails(self):
        for props in ("virtio_x86_64|200|_b|1|green", "Generic_x86_64|199|_b|1|green", "Generic_x86_64|200|_a|1|green",
                      "Generic_x86_64|200||1|green", "Generic_x86_64|200|_b||green", "Generic_x86_64|200|_b|1|orange"):
            with self.subTest(props=props):
                r = self.collect({"serial": "host:5555", "expectedIncremental": "200", "previousSlot": "_a"}, props=props)
                self.assertFalse(r["ok"])

    def test_changed_marker_fails(self):
        r = self.collect({"serial": "host:5555", "expectedIncremental": "200", "previousSlot": "_a",
                          "retainedFile": MARKER, "retainedSha256": "b" * 64})
        self.assertFalse(r["ok"])

    def test_bad_arguments_are_refused(self):
        for payload in (
            {"serial": "host;id", "expectedIncremental": "200"},
            {"serial": "host:5555", "expectedIncremental": "200", "previousSlot": "_c"},
            {"serial": "host:5555", "expectedIncremental": "200", "previousSlot": "_a", "retainedFile": MARKER},
            {"serial": "host:5555", "expectedIncremental": "200", "previousSlot": "_a", "retainedFile": "/data/x", "retainedSha256": "a" * 64},
        ):
            with self.subTest(payload=payload):
                r = self.collect(payload)
                self.assertFalse(r["ok"])


if __name__ == "__main__":
    unittest.main()
