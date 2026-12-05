import importlib.util
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

module_path = Path(__file__).with_name("check-seinfo-certs.py")
spec = importlib.util.spec_from_file_location("check_seinfo_certs", module_path)
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


@unittest.skipUnless(shutil.which("openssl"), "openssl is required")
class SeinfoCertificateTest(unittest.TestCase):
    def setUp(self):
        workspace = TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name)
        self.certs = {}
        for name in ("platform", "other"):
            key, cert = self.root / f"{name}.key", self.root / f"{name}.pem"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", f"/CN={name}",
                            "-days", "2", "-keyout", key, "-out", cert], check=True, capture_output=True)
            der = subprocess.run(["openssl", "x509", "-in", cert, "-outform", "DER"], check=True, capture_output=True)
            self.certs[name] = der.stdout.hex()
        self.tree = self.root / "tree"
        (self.tree / "SYSTEM/framework").mkdir(parents=True)
        (self.tree / "SYSTEM/etc/selinux").mkdir(parents=True)
        block = subprocess.run(["openssl", "smime", "-sign", "-binary", "-outform", "DER", "-signer", self.root / "platform.pem",
                                "-inkey", self.root / "platform.key"], input=b"manifest", check=True, capture_output=True)
        with ZipFile(self.tree / "SYSTEM/framework/framework-res.apk", "w") as apk:
            apk.writestr("META-INF/CERT.RSA", block.stdout)
        self.apks = {"platform": "SYSTEM/framework/framework-res.apk"}

    def write_policy(self, signature):
        (self.tree / "SYSTEM/etc/selinux/plat_mac_permissions.xml").write_text(
            f'<policy><signer signature="{signature}"><seinfo value="platform"/></signer>'
            f'<signer signature="{self.certs["other"]}"><seinfo value="media"/></signer></policy>')

    def test_matching_certificate(self):
        self.write_policy(self.certs["platform"])
        receipt = checker.check(self.tree, self.apks)
        self.assertEqual(receipt["mismatches"], [])
        self.assertEqual(receipt["unchecked"], ["media"])

    def test_stale_certificate_is_reported(self):
        self.write_policy(self.certs["other"])
        receipt = checker.check(self.tree, self.apks)
        self.assertEqual([m["role"] for m in receipt["mismatches"]], ["platform"])

    def test_missing_seinfo_is_an_error(self):
        self.write_policy(self.certs["platform"])
        with self.assertRaises(ValueError):
            checker.check(self.tree, {"bluetooth": "SYSTEM/framework/framework-res.apk"})


if __name__ == "__main__":
    unittest.main()
