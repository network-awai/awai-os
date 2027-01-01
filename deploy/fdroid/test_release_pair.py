import base64
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import io
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch
import zipfile


spec = spec_from_file_location("verifier", Path(__file__).with_name("verify-standard-apps.py"))
verifier = module_from_spec(spec)
spec.loader.exec_module(verifier)

installer_spec = spec_from_file_location("installer", Path(__file__).with_name("stage-installer.py"))
installer = module_from_spec(installer_spec)
installer_spec.loader.exec_module(installer)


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

    def fixture(self, target, *, altered=False, omit_installer=False, trust_diff=False, storage="drive"):
        trust = {name: name.encode() for name in verifier.TRUST_ASSET_LIMITS}
        settings = dict(repository=self.repository + "/", repositorySha256=self.repo_pin,
                        installerSha256=self.installer_pin, earliestTimestampMs=1, latestTimestampMs=3)
        store = asset_apk({**trust, "fdroid-update.json": json.dumps(settings)})
        apps = {}
        selected = sorted(
            ("itonami-store", "itonami", "murakumo", "gaka", "dougaka", storage)
        )
        with zipfile.ZipFile(target, "w") as outer:
            for app_id in selected:
                package, module = verifier.FDROID_APPS[app_id]
                content = store if app_id == "itonami-store" else package.encode()
                apps[package] = dict(apkBytes=len(content), sha256=digest(content), signerSha256="c" * 64)
                if altered and app_id == storage:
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
        self.assertEqual(self.verify(storage="hozon")["matchingProductApks"], 6)

    def test_validate_release_pins_matches_six_app_fdroid_product_set(self):
        core = [{"id": app_id} for app_id in ("itonami-store", "itonami", "murakumo", "gaka", "dougaka")]
        verifier.validate_release_pins(core + [{"id": "drive"}])
        verifier.validate_release_pins(core + [{"id": "hozon"}])
        verifier.validate_release_pins(core[:2], allow_subset=True)
        for bad, pattern in (
            (core, "six standard apps"),
            (core + [{"id": "drive"}, {"id": "hozon"}], "six standard apps"),
            (core + [{"id": "drive"}, {"id": "talkback"}], "unsupported F-Droid app id"),
        ):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, pattern):
                verifier.validate_release_pins(bad)
        with self.assertRaisesRegex(ValueError, "unsupported F-Droid app id"):
            verifier.validate_release_pins([{"id": "talkback"}], allow_subset=True)

    def test_catalog_uses_product_key_and_matches_index(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            keys = {}
            for purpose in ("root", "catalog", "pointer"):
                key = root / (purpose + ".pem")
                subprocess.run(["openssl", "genrsa", "-out", key, "2048"], check=True, capture_output=True)
                keys[purpose] = subprocess.run(
                    ["openssl", "pkey", "-in", key, "-pubout", "-outform", "DER"],
                    check=True, capture_output=True).stdout

            def sign(purpose, raw):
                return subprocess.run(["openssl", "dgst", "-sha256", "-sign", root / (purpose + ".pem")],
                                      input=raw, check=True, capture_output=True).stdout

            now = int(time.time())
            key_list = f"itonami.store.keys.v1\nsequence 1\nissued {now}\nexpires {now + 3600}\n"
            for purpose in ("catalog", "pointer"):
                key_list += f"key {purpose} {base64.b64encode(keys[purpose]).decode()}\n"
            key_list = key_list.encode()
            baseline = json.dumps(dict(revision=1, expiresAt=now + 1800)).encode()
            store = root / "store.apk"
            store.write_bytes(asset_apk({"store-root.der": keys["root"], "keys.txt": key_list,
                                         "keys.sig": sign("root", key_list), "catalog.json": baseline,
                                         "catalog.sig": sign("catalog", baseline)}))
            package = "network.itonami.app"
            artifact = dict(platform="android", runtime="android", kind="apk", asset="packages/itonami.apk",
                            bytes=88_803_347, sha256="a" * 64, signerSha256="b" * 64)
            receipt = {"apps": {package: dict(versionCode=1004, apkBytes=artifact["bytes"],
                                              sha256=artifact["sha256"], signerSha256=artifact["signerSha256"])}}
            envelope = root / verifier.CATALOG_NAME

            def check(revision=2, purpose="catalog", digest_override=None):
                apk = dict(artifact)
                if digest_override is not None:
                    apk["sha256"] = digest_override
                catalog = dict(schema="itonami.store.bundled.v1", revision=revision, expiresAt=now + 1200,
                               apps=[dict(id=package, versionCode=1004, artifacts=[apk])])
                raw = json.dumps(catalog)
                envelope.write_text(json.dumps(dict(raw=raw, signature=base64.b64encode(
                    sign(purpose, raw.encode())).decode())))
                return verifier.verify_store_catalog(envelope, store, receipt, root)

            self.assertEqual(check()["revision"], 2)
            with self.assertRaisesRegex(ValueError, "product Store trust and revision"):
                check(purpose="pointer")
            with self.assertRaisesRegex(ValueError, "product Store trust and revision"):
                check(revision=1)
            with self.assertRaisesRegex(ValueError, "artifact differs"):
                check(digest_override="c" * 64)

    def test_installer_cli_records_repository_url(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch).resolve()
            (root / installer.STANDARD_APPS).mkdir(parents=True)
            trust = root / "trust"
            trust.mkdir()
            for name in installer.TRUST_LIMITS:
                (trust / name).write_bytes(name.encode())
            pins = [
                {"id": app_id, "package": package, "signerSha256": "c" * 64,
                 "path": str(installer.STANDARD_APPS / (module + ".apk"))}
                for app_id, (package, module) in sorted(verifier.FDROID_APPS.items())
                if app_id != "hozon"
            ]
            url = self.repository + "/"
            argv = ["stage-installer.py", "--source-root", str(root), "--build-tools", str(root),
                    "--store-trust", str(trust), "--repository-sha256", self.repo_pin,
                    "--repository-url", url, "--repository-earliest-ms", "1",
                    "--repository-latest-ms", "3", "--catalog-revision-floor", "1"]
            with (patch("sys.argv", argv), patch("sys.stdout", io.StringIO()),
                  patch.object(installer.stager, "load_lock", return_value=pins),
                  patch.object(installer.stager, "verify_apk")):
                installer.main()
            config = root / installer.DESTINATION / "assets/installer-trust.json"
            self.assertEqual(json.loads(config.read_text())["repositoryUrl"], url)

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
