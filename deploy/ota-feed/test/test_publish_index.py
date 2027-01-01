import hashlib
import io
import json
import struct
import subprocess
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.request import Request
from zipfile import ZipFile

spec = spec_from_file_location("publish_index", Path(__file__).parents[1] / "scripts/publish-index.py")
publisher = module_from_spec(spec)
spec.loader.exec_module(publisher)


def response(content, status, headers):
    stream = io.BytesIO(content)
    stream.status = status
    stream.headers = headers
    return stream


class PublishIndexTest(unittest.TestCase):
    def test_artifact_url_and_transport_size_limits(self):
        sha = "a" * 64
        release = f"{publisher.RELEASE}/pilot-1/{sha}.zip"
        raw = f"{publisher.RAW}/{'b' * 40}/ota/{sha}.zip"
        name = f"{sha}.zip"
        publisher.validate_artifact(release, name, sha, publisher.ASSET_LIMIT - 1)
        publisher.validate_artifact(raw, name, sha, publisher.RAW_LIMIT)
        for url, size in (
            (release, publisher.ASSET_LIMIT),
            (raw, publisher.RAW_LIMIT + 1),
            (release + "?", 1024),
            (release + "#", 1024),
            (release.replace(sha, "f" * 64), 1024),
            (raw.replace("b" * 40, "b" * 39), 1024),
            (raw.replace("b" * 40, "g" * 40), 1024),
            (raw.replace("/ota/", "/../"), 1024),
            (raw.replace("https:", "http:"), 1024),
            (raw.replace("raw.githubusercontent.com", "other.invalid"), 1024),
        ):
            with self.subTest(url=url, size=size), self.assertRaises(ValueError):
                publisher.validate_artifact(url, name, sha, size)

    def test_manifest_verification_requires_an_exact_signed_pin(self):
        sha = "a" * 64
        name = f"{sha}.zip"
        with patch.object(publisher.subprocess, "run") as run:
            run.return_value.returncode = 1
            with self.assertRaisesRegex(ValueError, "signature or format"):
                publisher.verify_manifest("manifest", "signature", name, sha, 123)
            run.return_value.returncode = 0
            verified = {"files": {name: {"bytes": 124, "sha256": sha}}, "policy": None, "rehearsal": False,
                        "manifest": "bWFuaWZlc3Q=", "signature": "c2ln"}
            run.return_value.stdout = json.dumps(verified)
            with self.assertRaisesRegex(ValueError, "signed OTA manifest differs"):
                publisher.verify_manifest("manifest", "signature", name, sha, 123)
            # The offer carries the exact signed bytes (AWAI-4294).
            self.assertEqual(publisher.verify_manifest("manifest", "signature", name, sha, 124),
                             {"awai_manifest": "bWFuaWZlc3Q=", "awai_manifest_signature": "c2ln"})
            # codex:rehearsal-signing (item 1341): a rehearsal manifest, or one that does not say, is never published.
            for marked in ({**verified, "rehearsal": True}, {k: v for k, v in verified.items() if k != "rehearsal"}):
                run.return_value.stdout = json.dumps(marked)
                with self.assertRaisesRegex(ValueError, "rehearsal"):
                    publisher.verify_manifest("manifest", "signature", name, sha, 124)

    def test_follows_asset_redirect_and_preserves_range(self):
        url = f"{publisher.RELEASE}/pilot-1/{'a' * 64}.zip"
        content = b"verified bytes" * 12
        calls = []

        def transport(request, *, timeout):
            if isinstance(request, str):
                request = Request(request)
            location = "https://release-assets.githubusercontent.com/files/test?se=stub"
            redirected = publisher.AssetRedirect().redirect_request(
                request, None, 302, "Found", {}, location,
            )
            self.assertEqual(redirected.full_url, location)
            calls.append(redirected.get_header("Range"))
            if calls[-1]:
                return response(content[:100], 206, {"Content-Range": f"bytes 0-99/{len(content)}"})
            return response(content, 200, {"Content-Length": str(len(content))})

        with patch.object(publisher, "build_opener") as opener:
            opener.return_value.open.side_effect = transport
            publisher.verify_asset(url, hashlib.sha256(content).hexdigest(), len(content))
        self.assertEqual(calls, ["bytes=0-99", None])

    def test_rejects_unexpected_redirect_targets(self):
        request = Request(f"{publisher.RELEASE}/pilot-1/{'a' * 64}.zip")
        for target in ("https://elsewhere.invalid/asset", "http://release-assets.githubusercontent.com/a"):
            with self.subTest(target=target), self.assertRaisesRegex(ValueError, "unexpected"):
                publisher.AssetRedirect().redirect_request(request, None, 302, "Found", {}, target)

    def test_rejects_public_bytes_with_wrong_digest(self):
        url = f"{publisher.RELEASE}/pilot-1/{'a' * 64}.zip"
        with patch.object(publisher, "build_opener") as opener:
            opener.return_value.open.side_effect = [
                response(b"x" * 100, 206, {"Content-Range": "bytes 0-99/128"}),
                response(b"x" * 128, 200, {
                    "Content-Length": "128", "ETag": hashlib.sha256(b"y" * 128).hexdigest(),
                }),
            ]
            with self.assertRaisesRegex(ValueError, "differs from the signed artifact"):
                publisher.verify_asset(url, hashlib.sha256(b"y" * 128).hexdigest(), 128)

    def test_rejects_wrong_range_total(self):
        url = f"{publisher.RELEASE}/pilot-1/{'a' * 64}.zip"
        with patch.object(publisher, "build_opener") as opener:
            opener.return_value.open.return_value = response(
                b"x" * 100, 206, {"Content-Range": "bytes 0-99/129"},
            )
            with self.assertRaisesRegex(ValueError, "expected byte range"):
                publisher.verify_asset(url, "a" * 64, 128)

    def test_rejects_wrong_bytes_at_advertised_nonzero_offset(self):
        url = f"{publisher.RELEASE}/pilot-1/{'a' * 64}.zip"
        content = b"x" * 100 + b"original"
        with patch.object(publisher, "build_opener") as opener:
            transport = opener.return_value.open
            transport.side_effect = [
                response(content[:100], 206, {"Content-Range": "bytes 0-99/108"}),
                response(b"modified", 206, {"Content-Range": "bytes 100-107/108"}),
            ]
            with self.assertRaisesRegex(ValueError, "expected byte range"):
                publisher.verify_asset(url, hashlib.sha256(content).hexdigest(), len(content),
                                       [(100, b"original")])
            self.assertEqual(transport.call_count, 2)
            self.assertEqual(transport.call_args.args[0].get_header("Range"), "bytes=100-107")

    def test_iso_offer_requires_signed_device_pin_and_verified_download(self):
        digest = hashlib.sha256(b"installer").hexdigest()
        with TemporaryDirectory() as scratch:
            iso = Path(scratch) / f"{digest}.iso"
            iso.write_bytes(b"installer")
            url = f"{publisher.RELEASE}/pilot-1/{iso.name}"
            device = "Generic_x86_64"
            with patch.object(publisher.subprocess, "run") as run, patch.object(publisher, "verify_asset") as asset:
                verified = {
                    "device": device, "files": {iso.name: {"bytes": 9, "sha256": digest}},
                    "manifest": "signed-bytes", "signature": "signature",
                }
                run.return_value.returncode = 0
                run.return_value.stdout = json.dumps(verified)
                self.assertEqual(publisher.iso_offer(iso, url, digest, "manifest", "signature", device), [
                    {"url": url, "manifest": "signed-bytes", "signature": "signature"},
                ])
                asset.assert_called_once_with(url, digest, 9)
                asset.reset_mock()
                with self.assertRaisesRegex(ValueError, "differs from the target device"):
                    publisher.iso_offer(iso, url, digest, "manifest", "signature", "virtio_x86_64")
                with self.assertRaisesRegex(ValueError, "exact release asset URL"):
                    publisher.iso_offer(iso, url + "?x=1", digest, "manifest", "signature", device)
                run.return_value.returncode = 1
                with self.assertRaisesRegex(ValueError, "failed verification"):
                    publisher.iso_offer(iso, url, digest, "manifest", "signature", device)
                asset.assert_not_called()

    def test_publish_then_withdraw_using_verified_index_metadata(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            (root / "src").mkdir()
            (root / "indexes").mkdir()
            audit = root / "indexes/indexes.json"
            audit.write_text("{}")
            ota = root / "fixture.zip"
            payload = struct.pack(">4sQQI", b"CrAU", 2, 0, 0)
            properties = b"FILE_SIZE=24\n"
            payload_offset = 30 + len("payload.bin")
            properties_offset = payload_offset + len(payload) + 30 + len("payload_properties.txt")
            with ZipFile(ota, "w") as archive:
                archive.writestr("payload.bin", payload)
                archive.writestr("payload_properties.txt", properties)
                archive.writestr("META-INF/com/android/metadata", (
                    "ota-type=AB\npre-device=virtio_x86_64\npost-timestamp=1800000000\n"
                    f"ota-property-files=payload_metadata.bin:{payload_offset}:24,"
                    f"payload.bin:{payload_offset}:24,payload_properties.txt:{properties_offset}:{len(properties)}\n"
                ))
            digest = hashlib.sha256(ota.read_bytes()).hexdigest()
            ota = ota.rename(root / f"{digest}.zip")
            size = ota.stat().st_size
            url = f"{publisher.RELEASE}/pilot-1/{ota.name}"
            base = ["publish-index.py", "--root", scratch, "--device", "virtio_x86_64", "--incr", "200"]
            args = [
                str(ota), "--artifact-url", url, "--release-type", "RELEASE", "--version", "23.2",
                "--manifest", "manifest", "--manifest-signature", "signature",
            ]
            with patch("sys.argv", base + args + ["--sha256", digest]), patch.object(
                publisher, "verify_asset",
            ) as verify_asset, patch.object(publisher, "verify_manifest"):
                publisher.main()
                verify_asset.assert_called_once_with(
                    url, digest, size, [(payload_offset, payload), (properties_offset, properties)],
                )
            key = "virtio_x86_64/200"
            asset = json.loads(audit.read_text())[key][0]["files"][0]
            self.assertEqual((asset["url"], asset["sha256"], asset["size"]), (url, digest, size))

            # The Generic path must finish actual Android verification before
            # using the ZIP or contacting the public artifact origin.
            for device in ("Generic_arm64", "Generic_x86_64"):
                generic = [*base[:3], "--device", device, "--incr", "200"]
                generic_args = generic + args + ["--sha256", digest]
                with self.subTest(device=device), patch("sys.argv", generic_args), patch.object(
                    publisher, "verify_manifest",
                ), patch.object(publisher, "verify_asset") as verify_asset, patch(
                    "sys.stderr", new_callable=io.StringIO,
                ) as stderr:
                    with self.assertRaises(SystemExit):
                        publisher.main()
                    self.assertIn("requires the OTA certificate and target-files", stderr.getvalue())
                    verify_asset.assert_not_called()

            generic_args += [
                "--ota-certificate", "ota.pem", "--ota-certificate-sha256", "1" * 64,
                "--target-files", "target.zip", "--target-sha256", "2" * 64,
            ]
            with patch("sys.argv", generic_args), patch.object(publisher, "verify_manifest"), patch.object(
                publisher, "verify_asset",
            ) as verify_asset, patch("sys.stderr", new_callable=io.StringIO) as stderr:
                with self.assertRaises(SystemExit):
                    publisher.main()
                self.assertIn("requires installed target-files", stderr.getvalue())
                verify_asset.assert_not_called()
            generic_args += ["--source-target-files", "installed.zip", "--source-sha256", "3" * 64]
            for invalid in (subprocess.CalledProcessError(1, "AOSP checker"), {"otaSha256": "0" * 64}):
                with patch("sys.argv", generic_args), patch.object(publisher, "verify_manifest"), patch.object(
                    publisher, "verify_asset",
                ) as verify_asset, patch.object(publisher.updater, "verify_ota", autospec=True) as verify_ota, patch(
                    "sys.stderr", new_callable=io.StringIO,
                ) as stderr:
                    if isinstance(invalid, Exception):
                        verify_ota.side_effect = invalid
                        expected_error = "AOSP OTA signature verification failed"
                    else:
                        verify_ota.return_value = invalid
                        expected_error = "different ZIP bytes"
                    with self.assertRaises(SystemExit):
                        publisher.main()
                    self.assertIn(expected_error, stderr.getvalue())
                    verify_ota.assert_called_once_with(
                        ota, Path("ota.pem"), "1" * 64, Path("target.zip"), "2" * 64,
                        Path("installed.zip"), "3" * 64, "check_ota_package_signature",
                        require_streaming=True, require_mainline_generic=True,
                        installed_build="200", full_ota=True,
                    )
                    verify_asset.assert_not_called()
                    self.assertNotIn("Generic_x86_64/200", json.loads(audit.read_text()))

            # A differently named, otherwise valid archive still has to match the signing-record digest.
            fake = ota.rename(root / f"{'0' * 64}.zip")
            fake_url = url.replace(digest, "0" * 64)
            fake_args = [str(fake), "--artifact-url", fake_url, *args[3:], "--sha256", "0" * 64]
            with patch("sys.argv", base + fake_args), patch.object(
                publisher, "verify_asset",
            ) as verify_asset, patch.object(publisher, "verify_manifest"), patch(
                "sys.stderr", new_callable=io.StringIO,
            ) as stderr:
                with self.assertRaises(SystemExit):
                    publisher.main()
                self.assertIn("ZIP digest differs", stderr.getvalue())
                verify_asset.assert_not_called()
            with patch("sys.argv", base + ["--withdraw"]):
                publisher.main()
            self.assertEqual(json.loads(audit.read_text())[key], [])
            self.assertIn(f'"{key}": []', (root / "src/indexes.js").read_text())


if __name__ == "__main__":
    unittest.main()
