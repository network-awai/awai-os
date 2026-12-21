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
            signer = "a" * 64
            pin = source / "network.awai.store.yml"
            pin.write_text(f"AllowedAPKSigningKeys:\n  - '{signer}'\n")
            metadata = Path(work) / "metadata"
            metadata.mkdir()
            destination = metadata / pin.name
            publisher_pins = [(pin, destination, signer)]

            with self.assertRaisesRegex(ValueError, "same version already has different bytes"):
                stager.install_batch(pins, repo, publisher_pins)
            self.assertFalse((repo / first.name).exists())
            self.assertFalse(destination.exists())
            self.assertEqual(existing.read_bytes(), b"different Drive APK")

            existing.write_bytes(second.read_bytes())
            stager.install_batch(pins, repo, publisher_pins)
            display_metadata = pin.read_text() + "Name: Itonami Store\n"
            destination.unlink()
            destination.write_text(display_metadata)
            stager.install_batch(pins, repo, publisher_pins)
            self.assertEqual(destination.read_text(), display_metadata)
            self.assertEqual((repo / first.name).read_bytes(), first.read_bytes())
            self.assertEqual(existing.read_bytes(), second.read_bytes())

            wrong_pin = display_metadata.replace(signer, "b" * 64)
            destination.write_text(wrong_pin)
            (repo / first.name).unlink()
            with self.assertRaisesRegex(ValueError, "AllowedAPKSigningKeys"):
                stager.install_batch(pins, repo, publisher_pins)
            self.assertFalse((repo / first.name).exists())
            self.assertEqual(destination.read_text(), wrong_pin)
