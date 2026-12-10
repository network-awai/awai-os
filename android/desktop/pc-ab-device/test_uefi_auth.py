"""AWAI-4316: UEFI authenticated variables for the 7735HS product key enrollment."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import hashlib
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
KEYS = HERE / "uefi-keys"
spec = spec_from_file_location("uefi_auth", KEYS / "uefi-auth.py")
assert spec and spec.loader
auth = module_from_spec(spec)
spec.loader.exec_module(auth)


def run(*args):
    return subprocess.run([sys.executable, str(KEYS / "uefi-auth.py"), *map(str, args)], capture_output=True, text=True)


class UefiAuth(unittest.TestCase):
    def setUp(self):
        self.work = Path(tempfile.mkdtemp())
        for role in ("PK", "KEK", "db"):
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", self.work / f"{role}.key",
                            "-out", self.work / f"{role}.pem", "-subj", f"/CN=test {role}", "-days", "2", "-sha256"],
                           capture_output=True, check=True)

    def sign(self, var, signer):
        self.assertEqual(run("request", var, self.work / f"{var}.pem", self.work).returncode, 0)
        subprocess.run(["openssl", "cms", "-sign", "-binary", "-noattr", "-nosmimecap", "-md", "sha256",
                        "-in", self.work / f"{var}.tosign", "-signer", self.work / f"{signer}.pem",
                        "-inkey", self.work / f"{signer}.key", "-outform", "DER", "-out", self.work / f"{var}.p7"],
                       capture_output=True, check=True)
        return run("assemble", var, self.work / f"{var}.pem", self.work / f"{var}.p7", self.work / f"{signer}.pem",
                   self.work / f"{var}.auth")

    def test_chain_assembles_and_checks(self):
        for var in ("PK", "KEK", "db"):
            signer = auth.SIGNER_ROLE[var]
            self.assertEqual(self.sign(var, signer).returncode, 0)
            self.assertEqual(run("check", var, self.work / f"{var}.pem", self.work / f"{signer}.pem",
                                 self.work / f"{var}.auth").returncode, 0)
            data = (self.work / f"{var}.auth").read_bytes()
            timestamp, signature, payload = auth.split_auth(data)
            self.assertEqual(timestamp, auth.efi_time())
            self.assertEqual(payload, (self.work / f"{var}.esl").read_bytes())
            self.assertEqual(signature[0], 0x30)
            self.assertNotEqual(signature[2:13], bytes.fromhex("06092a864886f70d010702"))  # SignedData, not ContentInfo

    def test_wrong_signer_is_refused(self):
        self.sign("db", "PK")  # signed by PK; the db request must verify against KEK
        result = run("assemble", "db", self.work / "db.pem", self.work / "db.p7", self.work / "KEK.pem", self.work / "x.auth")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.work / "x.auth").exists())

    def test_esl_layout(self):
        esl = auth.esl(self.work / "db.pem")
        der = auth.der_of(self.work / "db.pem")
        self.assertEqual(esl[:16], auth.X509.bytes_le)
        self.assertEqual(int.from_bytes(esl[16:20], "little"), len(esl))
        self.assertEqual(esl[28:44], auth.OWNER.bytes_le)
        self.assertEqual(esl[44:], der)

    def test_product_files_match_pinned_certificates(self):
        product = KEYS / "product-v1"
        sums = dict(line.split()[::-1] for line in (product / "SHA256SUMS").read_text().splitlines())
        for name, digest in sums.items():
            self.assertEqual(hashlib.sha256((product / name).read_bytes()).hexdigest(), digest)
        certs = KEYS / "certs"
        for var in ("PK", "KEK", "db"):
            signer = auth.SIGNER_ROLE[var]
            result = run("check", var, certs / f"7735hs-{var}-v1.pem", certs / f"7735hs-{signer}-v1.pem",
                         product / f"{var}.auth")
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual((product / f"{var}.esl").read_bytes(), auth.esl(certs / f"7735hs-{var}-v1.pem"))

    def test_certificates_are_public_only(self):
        for path in (KEYS / "certs").iterdir():
            self.assertNotIn(b"PRIVATE", path.read_bytes())


if __name__ == "__main__":
    unittest.main()
