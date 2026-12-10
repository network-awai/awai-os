"""AwaiReleaseSigner: a throwaway Ed25519 key signs, the public half verifies, wrong input is refused.

Needs swiftc and ssh-keygen (macOS). Skipped elsewhere. No release key is used.
"""
import base64
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


@unittest.skipUnless(shutil.which("swiftc") and shutil.which("ssh-keygen"), "needs swiftc and ssh-keygen")
class ReleaseSignerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.dir = Path(cls.tmp.name)
        cls.signer = cls.dir / "signer"
        subprocess.run(["swiftc", "-O", str(HERE / "AwaiReleaseSigner.swift"), "-o", str(cls.signer)], check=True)
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", str(cls.dir / "key")], check=True)
        cls.openssh = (cls.dir / "key").read_bytes()
        cls.manifest = cls.dir / "manifest.json"
        cls.manifest.write_text('{"schema":"test"}\n')

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def run_signer(self, *args, stdin=b""):
        return subprocess.run([str(self.signer), *args], input=stdin, capture_output=True)

    def test_sign_and_verify_with_the_public_half(self):
        public = self.run_signer("public-from-ssh", stdin=(self.dir / "key.pub").read_bytes())
        self.assertEqual(public.returncode, 0, public.stderr)
        self.assertEqual(len(base64.b64decode(public.stdout)), 32)
        self.assertEqual(self.run_signer("public", stdin=self.openssh).stdout, public.stdout)
        (self.dir / "key.raw.pub").write_bytes(public.stdout)
        signature = self.run_signer("sign", str(self.manifest), stdin=self.openssh)
        self.assertEqual(signature.returncode, 0, signature.stderr)
        self.assertEqual(len(base64.b64decode(signature.stdout)), 64)
        (self.dir / "manifest.sig").write_bytes(signature.stdout)
        verified = self.run_signer("verify", str(self.dir / "key.raw.pub"), str(self.manifest), str(self.dir / "manifest.sig"))
        self.assertEqual(verified.returncode, 0, verified.stderr)
        edited = self.dir / "edited.json"
        edited.write_text('{"schema":"edited"}\n')
        self.assertNotEqual(self.run_signer("verify", str(self.dir / "key.raw.pub"), str(edited), str(self.dir / "manifest.sig")).returncode, 0)

    def test_pkcs8_key_is_the_same_key(self):
        # CryptoKit signatures are randomized, so the two formats are compared by public key and by verification.
        seed = self.openssh_seed()
        der = bytes.fromhex("302e020100300506032b657004220420") + seed
        label = b"PRIVATE" + b" KEY"   # the PEM armour is assembled here; this file holds no key
        pem = b"-----BEGIN " + label + b"-----\n" + base64.b64encode(der) + b"\n-----END " + label + b"-----\n"
        public = self.run_signer("public", stdin=pem)
        self.assertEqual(public.returncode, 0, public.stderr)
        self.assertEqual(public.stdout, self.run_signer("public", stdin=self.openssh).stdout)
        (self.dir / "pkcs8.pub").write_bytes(public.stdout)
        (self.dir / "pkcs8.sig").write_bytes(self.run_signer("sign", str(self.manifest), stdin=pem).stdout)
        self.assertEqual(self.run_signer("verify", str(self.dir / "pkcs8.pub"), str(self.manifest), str(self.dir / "pkcs8.sig")).returncode, 0)

    def openssh_seed(self):
        body = b"".join(self.openssh.split(b"\n")[1:-2])
        blob = base64.b64decode(body)
        public = base64.b64decode((self.dir / "key.pub").read_bytes().split()[1])[-32:]
        at = blob.rindex(public)          # the private section holds seed || public
        return blob[at - 32:at]

    def test_refuses_missing_or_wrong_keys(self):
        self.assertNotEqual(self.run_signer("sign", str(self.manifest)).returncode, 0)
        self.assertNotEqual(self.run_signer("sign", str(self.manifest), stdin=b"not a key").returncode, 0)
        self.assertNotEqual(self.run_signer("public-from-ssh", stdin=b"ssh-rsa AAAA test").returncode, 0)
        self.assertNotEqual(self.run_signer("create", "release-2026-12").returncode, 0)


if __name__ == "__main__":
    unittest.main()
