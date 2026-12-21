import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


module_path = Path(__file__).with_name("verify-wired-payload.py")
spec = importlib.util.spec_from_file_location("verify_wired_payload", module_path)
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class PayloadRouteTest(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        original = self.directory / "original-kit"
        original.mkdir()
        pinned = self.directory / "pinned-kit"
        pinned.mkdir()
        self.original = original / "ota_from_target_files"
        self.runner = pinned / "ota_from_target_files"
        self.original.write_text(
            f"#!{sys.executable}\n"
            "import os, pathlib, sys\n"
            "tool = pathlib.Path(sys.argv[0]).resolve().with_name('delta_generator')\n"
            "os.execv(tool, [str(tool), *sys.argv[1:]])\n",
            encoding="utf-8",
        )
        self.original.chmod(0o700)
        self.runner.write_bytes(self.original.read_bytes())
        self.runner.chmod(0o700)
        stock = original / "delta_generator"
        stock.write_text("#!/bin/sh\nexit 9\n", encoding="utf-8")
        stock.chmod(0o700)
        self.wrapper = pinned / "delta_generator"
        self.wrapper.write_text(
            f"#!{sys.executable}\n"
            "import hashlib, json, pathlib, sys\n"
            "root = pathlib.Path(sys.argv[1])\n"
            "sha = lambda data: hashlib.sha256(data).hexdigest()\n"
            "request = json.dumps({'sha256': {'system.img': sha(b'fixture partition')},"
            " 'flags': {'--major_version': '2'}}).encode()\n"
            "payload = b'fixture payload bytes'\n"
            "(root / 'request.json').write_bytes(request)\n"
            "(root / 'payload.bin').write_bytes(payload)\n"
            "(root / 'receipt.json').write_text(json.dumps({'bytes': len(payload),"
            " 'sha256': sha(payload), 'partitionsVerified': 1, 'requestSha256': sha(request)}))\n",
            encoding="utf-8",
        )
        self.wrapper.chmod(0o700)
        self.runner_sha = digest(self.runner)
        self.wrapper_sha = digest(self.wrapper)

    def select(self, runner=None):
        return verifier.verify_selection(runner or self.runner, self.runner_sha, self.wrapper, self.wrapper_sha)

    def execute_fixture(self):
        self.output = self.directory / "fixture"
        self.output.mkdir()
        subprocess.run([self.runner, self.output], check=True)
        self.request = self.output / "request.json"
        self.receipt = self.output / "receipt.json"
        self.payload = self.output / "payload.bin"
        self.request_sha = digest(self.request)
        self.receipt_sha = digest(self.receipt)

    def verify_dispatch(self, partitions=1):
        return verifier.verify_dispatch(self.request, self.request_sha, self.receipt,
                                        self.receipt_sha, self.payload, partitions)

    def test_pinned_copy_selects_and_executes_fixture_wrapper(self):
        self.assertEqual(self.select()["status"], "selection-verified")
        self.execute_fixture()
        result = self.verify_dispatch()
        self.assertEqual(result["status"], "dispatch-receipt-verified")
        self.assertEqual(result["payloadSha256"], digest(self.payload))
        self.assertEqual(result["partitionsVerified"], 1)

    def test_symlink_keeps_original_sibling_and_fails_preflight(self):
        self.runner.unlink()
        self.runner.symlink_to(self.original)
        with self.assertRaisesRegex(ValueError, "without a symlink"):
            self.select()
        result = subprocess.run([self.runner, self.directory], check=False)
        self.assertEqual(result.returncode, 9, "the original adjacent tool ran")

    def test_wrapper_in_other_directory_fails_selection(self):
        with self.assertRaisesRegex(ValueError, "intended adjacent"):
            self.select(self.original)

    def test_fails_when_pinned_executable_or_wrapper_changes(self):
        for path in (self.runner, self.wrapper):
            with self.subTest(path=path):
                contents = path.read_bytes()
                path.write_bytes(contents + b"\n")
                with self.assertRaisesRegex(ValueError, "differs from the pinned value"):
                    self.select()
                path.write_bytes(contents)

    def test_rejects_request_byte_changes_and_missing_receipt(self):
        self.execute_fixture()
        contents = self.request.read_bytes()
        self.request.write_bytes(contents + b"\n")
        with self.assertRaisesRegex(ValueError, "dispatch request SHA-256 differs"):
            self.verify_dispatch()
        self.request.write_bytes(contents)
        self.receipt.unlink()
        with self.assertRaisesRegex(ValueError, "worker receipt must be a regular file"):
            self.verify_dispatch()

    def test_rejects_other_request_and_incomplete_partition_coverage(self):
        self.execute_fixture()
        with self.assertRaisesRegex(ValueError, "expected partition count"):
            self.verify_dispatch(partitions=2)
        record = json.loads(self.receipt.read_bytes())
        record["requestSha256"] = "a" * 64
        self.receipt.write_text(json.dumps(record), encoding="utf-8")
        self.receipt_sha = digest(self.receipt)
        with self.assertRaisesRegex(ValueError, "different raw dispatch request"):
            self.verify_dispatch()

    def test_rejects_worker_receipt_changes_and_changed_payload(self):
        self.execute_fixture()
        contents = self.receipt.read_bytes()
        self.receipt.write_bytes(contents + b"\n")
        with self.assertRaisesRegex(ValueError, "worker receipt SHA-256 differs"):
            self.verify_dispatch()
        self.receipt.write_bytes(contents)
        self.payload.write_bytes(b"other payload bytes!!")
        with self.assertRaisesRegex(ValueError, "received payload does not match"):
            self.verify_dispatch()

    def test_receipt_verification_fails_through_cli_without_receipt(self):
        self.execute_fixture()
        command = [
            sys.executable, module_path, "verify-dispatch", "--request", self.request,
            "--request-sha256", self.request_sha, "--receipt", self.receipt,
            "--receipt-sha256", self.receipt_sha, "--payload", self.payload, "--partitions", "1",
        ]
        accepted = subprocess.run(command, capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(accepted.stdout)["status"], "dispatch-receipt-verified")
        self.receipt.unlink()
        refused = subprocess.run(command, capture_output=True, text=True, check=False)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("worker receipt", refused.stderr)
        self.assertEqual(refused.stdout, "")


if __name__ == "__main__":
    unittest.main()
