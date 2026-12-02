import hashlib
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest


spec = spec_from_file_location("fdroid_stager", Path(__file__).with_name("stage-standard-apps.py"))
stager = module_from_spec(spec)
spec.loader.exec_module(stager)


class StageBatchTest(unittest.TestCase):
    def test_late_conflict_rolls_back_new_links_and_matching_retry_is_idempotent(self):
        with TemporaryDirectory() as work:
            source = Path(work) / "source"
            repo = Path(work) / "repo"
            source.mkdir()
            repo.mkdir()
            first = source / "network.awai.store_16.apk"
            second = source / "network.awai.drive_1000.apk"
            pins = []
            for path, content in ((first, b"exact Store APK"), (second, b"exact Drive APK")):
                path.write_bytes(content)
                pins.append((path, hashlib.sha256(content).hexdigest()))
            existing = repo / second.name
            existing.write_bytes(b"different Drive APK")

            with self.assertRaisesRegex(ValueError, "same version already has different bytes"):
                stager.install_batch(pins, repo)
            self.assertFalse((repo / first.name).exists())
            self.assertEqual(existing.read_bytes(), b"different Drive APK")

            existing.write_bytes(second.read_bytes())
            stager.install_batch(pins, repo)
            stager.install_batch(pins, repo)
            self.assertEqual((repo / first.name).read_bytes(), first.read_bytes())
            self.assertEqual(existing.read_bytes(), second.read_bytes())
