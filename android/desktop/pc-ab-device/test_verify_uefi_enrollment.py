import hashlib
import json
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from uuid import UUID


VERIFIER = Path(__file__).with_name("verify-uefi-enrollment.py")
GLOBAL = "8be4df61-93ca-11d2-aa0d-00e098032b8c"
SECURITY = "d719b2cb-3d3a-4596-a3bc-dad00e67656f"
X509 = UUID("a5c059a1-94e4-4aa7-87b5-ab155c2bf072").bytes_le
SHA256 = UUID("c1c41626-504c-4092-aca9-41f936934328").bytes_le


def signature_list(kind, *values):
    entry_size = 16 + len(values[0])
    entries = b"".join(bytes(16) + value for value in values)
    return struct.pack("<16sIII", kind, 28 + len(entries), 0, entry_size) + entries


class VerifyUefiEnrollmentTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.variables = Path(scratch.name)
        self.put("SetupMode", GLOBAL, b"\x00")
        self.put("SecureBoot", GLOBAL, b"\x01")
        self.put("PK", GLOBAL, signature_list(X509, b"platform"))
        self.put("KEK", GLOBAL, signature_list(X509, b"key exchange"))
        self.db = signature_list(SHA256, bytes(32)) + signature_list(X509, b"firmware", b"boot key")
        self.put("db", SECURITY, self.db)
        self.dbx = signature_list(SHA256, bytes([7]) * 32)
        self.put("dbx", SECURITY, self.dbx)
        self.pins = [hashlib.sha256(cert).hexdigest() for cert in (b"platform", b"key exchange", b"boot key")]

    def put(self, name, guid, data):
        (self.variables / f"{name}-{guid}").write_bytes(struct.pack("<I", 7) + data)

    def run_verifier(self, pins=None):
        pk, kek, db = pins or self.pins
        return subprocess.run(
            [sys.executable, str(VERIFIER), "--efivars", str(self.variables),
             "--pk-sha256", pk, "--kek-sha256", kek, "--db-sha256", db],
            capture_output=True, text=True,
        )

    def test_checks_each_certificate_and_records_dbx(self):
        result = self.run_verifier()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {
            "secureBootEnforcing": True,
            "enrolledCertificateSha256": dict(zip(("PK", "KEK", "db"), self.pins)),
            "dbxSha256": hashlib.sha256(self.dbx).hexdigest(),
        })

    def test_does_not_accept_setup_mode_with_secure_boot_setting(self):
        self.put("SetupMode", GLOBAL, b"\x01")
        result = self.run_verifier()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Setup Mode", result.stderr)

    def test_rejects_wrong_role_and_malformed_database(self):
        wrong = self.run_verifier([self.pins[2], self.pins[1], self.pins[0]])
        self.assertNotEqual(wrong.returncode, 0)
        self.assertIn("absent from PK", wrong.stderr)
        self.put("db", SECURITY, self.db[:-1])
        malformed = self.run_verifier()
        self.assertNotEqual(malformed.returncode, 0)
        self.assertIn("bounds in db", malformed.stderr)


if __name__ == "__main__":
    unittest.main()
