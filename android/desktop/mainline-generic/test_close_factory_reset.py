# SPDX-License-Identifier: Apache-2.0
"""AWAI-4308: the release Setup Wizard refuses a factory reset, and an RC cannot be staged without that."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
BUILDERS_MTS = HERE.parent / "pc-ab-device/osdk/fleet-builders.mts"
NAME = "setupwizard-close-factory-reset.patch"
PLATFORM = "f4387023c0e9c3bac91e0d74ae8b9ee72f9b84a6173011030bfe2aea634ac819"
A = "{http://schemas.android.com/apk/res/android}"
RECEIVER = 'A: http://schemas.android.com/apk/res/android:name(0x01010003)="org.lineageos.setupwizard.receiver.FactoryResetReceiver"'


def load_stage_step():
    return subprocess.check_output(
        ["node", "--input-type=module", "-e",
         f"import {{ STAGE_SETUPWIZARD_STEP }} from {json.dumps(BUILDERS_MTS.as_uri())}; process.stdout.write(STAGE_SETUPWIZARD_STEP);"],
        text=True, timeout=30,
    )


def added(path):
    """The lines the patch adds to the one file ending in path."""
    for part in (HERE / "patches" / NAME).read_text().split("diff --git ")[1:]:
        if part.splitlines()[0].endswith(path):
            return "\n".join(line[1:] for line in part.splitlines() if re.match(r"\+(?!\+\+ )", line))
    raise AssertionError(f"{NAME} does not change {path}")


class Wizard(unittest.TestCase):
    def test_receiver_runs_on_every_start_before_unlock(self):
        manifest = added("AndroidManifest.xml")
        self.assertIn('"android.permission.RECEIVE_BOOT_COMPLETED"', manifest)
        xml = re.search(r"<receiver.*</receiver>", manifest, re.S).group()
        receiver = ET.fromstring(xml.replace("<receiver", '<receiver xmlns:android="http://schemas.android.com/apk/res/android"', 1))
        self.assertEqual(receiver.get(A + "name"), ".receiver.FactoryResetReceiver")
        self.assertEqual(receiver.get(A + "directBootAware"), "true")
        self.assertEqual(receiver.get(A + "exported"), "false")
        self.assertEqual([a.get(A + "name") for a in receiver.iter("action")], ["android.intent.action.LOCKED_BOOT_COMPLETED"])

    def test_receiver_sets_the_restriction_on_the_release_device_only(self):
        source = added("FactoryResetReceiver.kt")
        self.assertIn(".setUserRestriction(UserManager.DISALLOW_FACTORY_RESET, true)", source)
        self.assertIn('Build.DEVICE != "Generic_x86_64"', source)

    def test_running_at_start_does_not_lock_the_status_bar_again(self):
        self.assertIn('android:process=":reset"', added("AndroidManifest.xml"))
        patch = (HERE / "patches" / NAME).read_text()
        guard = patch.index("+        if (Application.getProcessName() != packageName) {\n+            return")
        self.assertLess(guard, patch.index("         statusBarManager = SetupWizardUtils.disableStatusBar(this)"))

    def test_both_builds_apply_it(self):
        self.assertIn(NAME.removesuffix(".patch"), (HERE / "apply-setupwizard-welcome.sh").read_text())
        self.assertIn(NAME, (HERE / "robotnix/awai-pc.nix").read_text())


class Stage(unittest.TestCase):
    def stage(self, receiver=RECEIVER, cert=PLATFORM, package="org.lineageos.setupwizard", sha=None, presigned=False):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        tools = root / "bin"
        tools.mkdir()
        for tool, body in (("apksigner", f"echo 'Signer #1 certificate SHA-256 digest: {cert}'"),
                           ("aapt2", f"[ $2 = badging ] && echo \"package: name='{package}' versionCode='5'\" || echo '{receiver}'")):
            (tools / tool).write_text(f"#!/bin/sh\n{body}\n")
            (tools / tool).chmod(0o755)
        self.app = root / "tf/SYSTEM/system_ext/priv-app/LineageSetupWizard"
        (self.app / "oat").mkdir(parents=True)
        old = self.app / "LineageSetupWizard.apk"
        old.write_text("old")
        self.donor = root / "donor.apk"
        os.link(old, self.donor)
        self.certs = root / "tf/META/apkcerts.txt"
        self.certs.parent.mkdir()
        mine = 'certificate="PRESIGNED" private_key=""' if presigned else 'certificate="x.x509.pem" private_key="x.pk8"'
        self.certs.write_text(f'name="Settings.apk" certificate="y.x509.pem" private_key="y.pk8"\nname="LineageSetupWizard.apk" {mine} partition="system_ext"\n')
        apk = root / "new.apk"
        apk.write_text("new")
        step_py = root / "step.py"
        step_py.write_text(load_stage_step())
        in_json = root / "input.json"
        out_json = root / "result.json"
        in_json.write_text(json.dumps({
            "workdir": str(root), "testMode": True,
            "targetFilesDir": str(root / "tf"), "apk": str(apk),
            "apkSha256": sha or sha256(b"new").hexdigest(), "toolsBin": str(tools),
        }))
        proc = subprocess.run([sys.executable, "-I", str(step_py), str(in_json), str(out_json)],
                              capture_output=True, text=True, timeout=30)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return json.loads(out_json.read_text())

    def test_replaces_only_the_wizard(self):
        for presigned in (False, True):
            with self.subTest(presigned=presigned):
                result = self.stage(presigned=presigned)
                self.assertTrue(result["ok"], result.get("error"))
                self.assertEqual(result["marker"], "SETUPWIZARD_REPLACED")
                self.assertEqual([p.name for p in self.app.iterdir()], ["LineageSetupWizard.apk"])
                self.assertEqual((self.app / "LineageSetupWizard.apk").read_text(), "new")
                self.assertEqual(self.donor.read_text(), "old")
                self.assertEqual(self.certs.read_text().splitlines(), [
                    'name="Settings.apk" certificate="y.x509.pem" private_key="y.pk8"',
                    'name="LineageSetupWizard.apk" certificate="PRESIGNED" private_key="" partition="system_ext"'])

    def test_refuses_a_wrong_apk_and_changes_nothing(self):
        for wrong in ({"receiver": "other"}, {"cert": "0" * 64}, {"package": "com.android.settings"}, {"sha": "0" * 64}):
            with self.subTest(**wrong):
                result = self.stage(**wrong)
                self.assertFalse(result["ok"])
                self.assertIn("REFUSED", result["error"])
                self.assertEqual((self.app / "LineageSetupWizard.apk").read_text(), "old")
                self.assertNotIn("PRESIGNED", self.certs.read_text())


if __name__ == "__main__":
    unittest.main()
