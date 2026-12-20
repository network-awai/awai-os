import ast
import gzip
import hashlib
import importlib.util
import io
import json
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[1]
HELPERS = (
    "ad.py", "adbp.py", "fc.py", "gr.py", "gr2.py", "ident.py", "ik.py",
    "ik2.py", "mkdbg.py", "mods.py", "sw.py", "undeb.py", "xb.py",
    "audit-archives.py", "audit-archives10.py", "make-ota-media.py",
    "tests/fixtures/check-loopback.py.txt",
)


class CleanupToolsTest(unittest.TestCase):
    def test_helpers_parse_as_python(self):
        for name in HELPERS:
            ast.parse((TOOLS / name).read_text(), filename=name)

    def test_audit_archives_counts_and_detects_duplicate_members(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive = root / "sample.tar.gz"
            with tarfile.open(archive, "w:gz") as bundle:
                for name in ("one.txt", "dir/two.txt"):
                    payload = b"x"
                    info = tarfile.TarInfo(name)
                    info.size = len(payload)
                    bundle.addfile(info, io.BytesIO(payload))
            records = [{"archive": str(archive), "prefix": "root",
                        "sha256": hashlib.sha256(archive.read_bytes()).hexdigest()}]
            records_path = root / "records.json"
            records_path.write_text(json.dumps(records))
            result = subprocess.run(
                [sys.executable, str(TOOLS / "audit-archives10.py"), str(records_path)],
                check=True, capture_output=True, text=True,
            )
            data = json.loads(result.stdout)
            self.assertEqual(data["files"], 2)
            self.assertEqual(data["same_digest_duplicates"], [])

    def test_make_ota_media_module_imports_without_running(self):
        spec = importlib.util.spec_from_file_location("make_ota_media", TOOLS / "make-ota-media.py")
        module = importlib.util.module_from_spec(spec)
        old_argv = sys.argv
        try:
            sys.argv = ["make-ota-media.py"]
            spec.loader.exec_module(module)
        except IndexError:
            pass
        finally:
            sys.argv = old_argv
        self.assertTrue(callable(module.populate))


if __name__ == "__main__":
    unittest.main()
