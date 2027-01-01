import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


spec = spec_from_file_location("prepare_release", Path(__file__).with_name("prepare-release-assets.py"))
publisher = module_from_spec(spec)
spec.loader.exec_module(publisher)


class PrepareReleaseTest(unittest.TestCase):
    def stage(self, root, *, repo_url=publisher.REPO_URL, image_error=None, storage="drive"):
        source = root / "repo"
        source.mkdir()
        files = {"entry.jar": b"signed index", publisher.VERIFIER.CATALOG_NAME: b"signed Awai catalog"}
        pins = []
        packages = {}
        selected = sorted(
            ("itonami-store", "itonami", "murakumo", "gaka", "dougaka", storage)
        )
        for app_id in selected:
            package, _ = publisher.VERIFIER.FDROID_APPS[app_id]
            pins.append({"id": app_id, "package": package, "versionCode": 1})
            files[f"{package}_1.apk"] = package.encode()
            packages[package] = {"versions": {hashlib.sha256(package.encode()).hexdigest(): {}}}
        files["index-v2.json"] = json.dumps({"packages": packages}).encode()
        for name, data in files.items():
            (source / name).write_bytes(data)
        output = root / "release"
        with (
            patch.object(publisher.VERIFIER.stager, "load_lock", return_value=pins),
            patch.object(publisher.VERIFIER, "verify_snapshot", return_value={"repositoryAddress": repo_url}) as snapshot,
            patch.object(publisher.VERIFIER, "verify_target_files", return_value={"matchingProductApks": 6},
                         side_effect=image_error) as image,
        ):
            publisher.prepare(source, root / "lock", root / "tools", "a" * 64,
                              root / "target-files.zip", "b" * 64, "c" * 64, "standard-apps-1", output)
            self.assertNotEqual(snapshot.call_args.args[0], source)
            image.assert_called_once()
        return output, files

    def test_verified_pair_stages_the_exact_nine_assets(self):
        for storage in ("drive", "hozon"):
            with self.subTest(storage=storage), TemporaryDirectory() as directory:
                output, files = self.stage(Path(directory), storage=storage)
                source = (output / "fdroid-release.js").read_text()
                release = json.loads(source.split("export const FDROID_RELEASE = ")[1].strip().removesuffix(";"))
                self.assertEqual(release["tag"], "standard-apps-1")
                self.assertEqual(set(release["files"]), set(files))
                self.assertEqual(len(files), 9)
                for name, data in files.items():
                    entry = release["files"][name]
                    self.assertTrue(entry["asset"].startswith(hashlib.sha256(data).hexdigest()))
                    self.assertEqual(entry["bytes"], len(data))
                    self.assertEqual((output / "assets" / entry["asset"]).read_bytes(), data)

    def test_qa_repository_and_mismatched_product_image_never_create_a_release(self):
        for options, error in (
            ({"repo_url": "https://staging.invalid/fdroid/repo"}, "production F-Droid"),
            ({"image_error": ValueError("installer signer differs")}, "installer signer"),
        ):
            with self.subTest(options=options), TemporaryDirectory() as directory:
                root = Path(directory)
                with self.assertRaisesRegex(ValueError, error):
                    self.stage(root, **options)
                self.assertFalse((root / "release").exists())


if __name__ == "__main__":
    unittest.main()
