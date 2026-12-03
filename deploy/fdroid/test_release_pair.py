import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile


spec = spec_from_file_location("verifier", Path(__file__).with_name("verify-standard-apps.py"))
verifier = module_from_spec(spec)
spec.loader.exec_module(verifier)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def asset_apk(assets):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as apk:
        for name, data in assets.items():
            apk.writestr(f"assets/{name}", data)
    return out.getvalue()


class ReleasePairTest(unittest.TestCase):
    repository = "https://example.invalid/fdroid/repo"
    repo_pin = "a" * 64
    installer_pin = "b" * 64

    def fixture(self, target, *, altered=False, omit_installer=False, trust_diff=False):
        trust = {name: name.encode() for name in verifier.TRUST_ASSET_LIMITS}
        settings = dict(repository=self.repository + "/", repositorySha256=self.repo_pin,
                        installerSha256=self.installer_pin, earliestTimestampMs=1, latestTimestampMs=3)
        store = asset_apk({**trust, "fdroid-update.json": json.dumps(settings)})
        apps = {}
        with zipfile.ZipFile(target, "w") as outer:
            for app_id, (package, module) in verifier.stager.APPS.items():
                content = store if app_id == "itonami-store" else package.encode()
                apps[package] = dict(apkBytes=len(content), sha256=digest(content), signerSha256="c" * 64)
                if altered and app_id == "drive":
                    content = b"x" + content[1:]
                outer.writestr(f"SYSTEM/product/app/{module}/{module}.apk", content)
            if not omit_installer:
                authority = dict(schema="awai.installer.trust.v1", repositoryUrl=self.repository + "/",
                                 repositorySha256=self.repo_pin, repositoryEarliestMs=1, repositoryLatestMs=3,
                                 publishers={package: pin["signerSha256"] for package, pin in apps.items()})
                if trust_diff:
                    trust["keys.sig"] = b"different"
                outer.writestr("SYSTEM/product/priv-app/AwaiUpdateInstaller/AwaiUpdateInstaller.apk",
                               asset_apk({**trust, "installer-trust.json": json.dumps(authority)}))
        return dict(repositoryAddress=self.repository, repositoryUrl=self.repository,
                    repositoryFingerprint=self.repo_pin, indexTimestamp=2, apps=apps)

    def verify(self, *, invalid_signer=False, invalid_sha=False, invalid_address=False, **fixture_options):
        with TemporaryDirectory() as scratch:
            target = Path(scratch) / "target-files.zip"
            receipt = self.fixture(target, **fixture_options)
            if invalid_address:
                receipt["repositoryUrl"] += "/other"
            signer = "d" * 64 if invalid_signer else self.installer_pin
            responses = ["package: name='network.awai.installer' versionCode='1'",
                         f"Signer #1 certificate SHA-256 digest: {signer}\n"]
            with patch.object(verifier.stager, "checked_output", side_effect=responses):
                return verifier.verify_target_files(
                    target, "e" * 64 if invalid_sha else digest(target.read_bytes()),
                    self.installer_pin, receipt, Path("/fixture/tools"),
                )

    def test_verified_pair(self):
        self.assertEqual(self.verify()["matchingProductApks"], 6)

    def test_incompatible_pair_is_rejected(self):
        for options, message in (
            ({"altered": True}, "target-files APK digest"),
            ({"omit_installer": True}, "priv-app/AwaiUpdateInstaller"),
            ({"invalid_signer": True}, "installer certificate differs"),
            ({"trust_diff": True}, "trust material differs"),
            ({"invalid_address": True}, "differs from the HTTPS readback"),
            ({"invalid_sha": True}, "target-files digest differs"),
        ):
            with self.subTest(options=options), self.assertRaisesRegex(ValueError, message):
                self.verify(**options)


if __name__ == "__main__":
    unittest.main()
