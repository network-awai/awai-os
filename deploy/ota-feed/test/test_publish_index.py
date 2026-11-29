import hashlib
import io
import json
import struct
import unittest
from email.message import Message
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
    stream.headers = Message()
    for name, value in headers.items() if isinstance(headers, dict) else headers:
        stream.headers[name] = value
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

    def test_manifest_verification_requires_exact_revision_and_signed_pin(self):
        sha = "a" * 64
        name = f"{sha}.zip"
        revision = "c" * 40
        with patch.object(publisher.subprocess, "run") as run:
            run.return_value.returncode = 1
            with self.assertRaisesRegex(ValueError, "signature, format or source revision"):
                publisher.verify_manifest("manifest", "signature", name, sha, 123, revision)
            run.return_value.returncode = 0
            run.return_value.stdout = json.dumps({name: {"bytes": 124, "sha256": sha}})
            with self.assertRaisesRegex(ValueError, "signed OTA manifest differs"):
                publisher.verify_manifest("manifest", "signature", name, sha, 123, revision)
            publisher.verify_manifest("manifest", "signature", name, sha, 124, revision)
            self.assertEqual(run.call_args.args[0][-1], revision)

    def asset_transport(self, transform=lambda span, data: data):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        package = Path(scratch.name) / "asset.zip"
        content = bytes(range(240))
        package.write_bytes(content)
        digest = hashlib.sha256(content).hexdigest()
        url = f"{publisher.RELEASE}/pilot-1/{digest}.zip"
        ranges = "payload.bin:110:60,payload_metadata.bin:110:24,payload_properties.txt:190:8"
        calls = []

        def transport(request, *, timeout):
            location = "https://release-assets.githubusercontent.com/files/test?se=stub"
            redirected = publisher.AssetRedirect().redirect_request(
                request, None, 302, "Found", {}, location,
            )
            self.assertEqual(redirected.full_url, location)
            self.assertEqual(redirected.get_header("Accept-encoding"), "identity")
            span = redirected.get_header("Range")
            calls.append(span)
            if span:
                start, end = map(int, span.removeprefix("bytes=").split("-"))
                data = transform(span, content[start:end + 1])
                return response(data, 206, {"Content-Range": f"bytes {start}-{end}/{len(content)}"})
            return response(transform(None, content), 200, {"Content-Length": str(len(content))})

        return (package, url, digest, len(content), ranges), transport, calls

    def test_follows_asset_redirect_and_preserves_every_streaming_range(self):
        args, transport, calls = self.asset_transport()
        with patch.object(publisher, "build_opener") as opener:
            opener.return_value.open.side_effect = transport
            publisher.verify_asset(*args)
        self.assertEqual(calls, ["bytes=0-99", "bytes=110-133", "bytes=190-197", "bytes=110-169", None])

    def test_rejects_modified_streaming_metadata_with_correct_shape(self):
        def transform(span, data):
            return b"x" * len(data) if span == "bytes=110-133" else data

        args, transport, calls = self.asset_transport(transform)
        with patch.object(publisher, "build_opener") as opener:
            opener.return_value.open.side_effect = transport
            with self.assertRaisesRegex(ValueError, "payload_metadata.bin: public range differs"):
                publisher.verify_asset(*args)
        self.assertEqual(calls, ["bytes=0-99", "bytes=110-133"])

    def test_rejects_truncated_and_oversized_streaming_range(self):
        for truncate, message in ((True, "public range differs"), (False, "public range exceeded")):
            def transform(span, data):
                if span != "bytes=190-197":
                    return data
                return data[:-1] if truncate else data + b"x"

            args, transport, _ = self.asset_transport(transform)
            with self.subTest(truncate=truncate), patch.object(publisher, "build_opener") as opener:
                opener.return_value.open.side_effect = transport
                with self.assertRaisesRegex(ValueError, message):
                    publisher.verify_asset(*args)

    def test_rejects_unexpected_redirect_targets(self):
        request = Request(f"{publisher.RELEASE}/pilot-1/{'a' * 64}.zip")
        for target in ("https://elsewhere.invalid/asset", "http://release-assets.githubusercontent.com/a"):
            with self.subTest(target=target), self.assertRaisesRegex(ValueError, "unexpected"):
                publisher.AssetRedirect().redirect_request(request, None, 302, "Found", {}, target)

    def test_rejects_public_bytes_with_wrong_digest(self):
        args, transport, _ = self.asset_transport(lambda span, data: data if span else b"x" * len(data))
        with patch.object(publisher, "build_opener") as opener:
            opener.return_value.open.side_effect = transport
            with self.assertRaisesRegex(ValueError, "differs from the signed ZIP"):
                publisher.verify_asset(*args)

    def test_rejects_wrong_range_total(self):
        args, _, _ = self.asset_transport()
        with patch.object(publisher, "build_opener") as opener:
            opener.return_value.open.return_value = response(
                b"x" * 100, 206, {"Content-Range": "bytes 0-99/241"},
            )
            with self.assertRaisesRegex(ValueError, "expected byte range"):
                publisher.verify_asset(*args)

    def test_rejects_encoded_or_ambiguous_representations_even_with_exact_bytes(self):
        args, transport, _ = self.asset_transport()
        for test_range, headers, message in (
            (True, [("Content-Encoding", "gzip")], "identity representation"),
            (False, [("Content-Encoding", "gzip")], "identity representation"),
            (True, [("Content-Encoding", "identity"), ("Content-Encoding", "gzip")], "identity representation"),
            (True, [("Content-Range", "bytes 0-99/240")], "expected byte range"),
            (True, [("Content-Length", "99")], "range length"),
            (False, [("Content-Length", "239")], "full response headers"),
            (False, [("Content-Range", "bytes 0-239/240")], "full response headers"),
        ):
            def mutate(request, *, timeout):
                result = transport(request, timeout=timeout)
                if bool(request.get_header("Range")) == test_range:
                    for name, value in headers:
                        result.headers[name] = value
                return result

            with self.subTest(test_range=test_range, headers=headers), patch.object(publisher, "build_opener") as opener:
                opener.return_value.open.side_effect = mutate
                with self.assertRaisesRegex(ValueError, message):
                    publisher.verify_asset(*args)

    def audited_feed(self, offers):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        (root / "indexes").mkdir()
        (root / "src").mkdir()
        indexes = {"virtio_x86_64/200": offers}
        rendered = publisher.render_index(indexes)
        (root / "indexes/indexes.json").write_text(rendered + "\n")
        (root / "src/indexes.js").write_text(publisher.HEADER + rendered + ";\n")
        return root

    def test_deployed_readback_requires_exact_index_and_preserves_files(self):
        offers = [{"files": [{"size": 1, "sha256": "a" * 64}], "datetime": 1800000000}]
        root = self.audited_feed(offers)
        key = "virtio_x86_64/200"
        index = root / "indexes/indexes.json"
        worker = root / "src/indexes.js"
        before = (index.read_bytes(), worker.read_bytes())
        headers = {"Content-Type": "application/json", "Cache-Control": "no-store"}
        body = json.dumps(offers, separators=(",", ":")).encode()
        with patch.object(publisher, "build_opener") as opener:
            opener.return_value.open.return_value = response(body, 200, headers)
            result = publisher.verify_deployed(root, key)
            self.assertEqual(result, {"url": f"{publisher.FEED}/{key}/builds.json",
                "status": 200, "offers": 1, "responseSha256": hashlib.sha256(body).hexdigest()})
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual((request.full_url, request.get_header("Cache-control")),
                (result["url"], "no-cache"))
            self.assertEqual(request.get_header("User-agent"), "Awai-OTA-Feed-Verifier/1.0")
            self.assertIsInstance(opener.call_args.args[0], publisher.FeedRedirect)
        for wrong in (b"[]", body.replace(b'"size":1', b'"size":true'),
                      body.replace(b'"size":1', b'"size":9,"size":1')):
            with self.subTest(wrong=wrong), patch.object(publisher, "build_opener") as opener:
                opener.return_value.open.return_value = response(wrong, 200, headers)
                with self.assertRaisesRegex(ValueError, "differs|duplicate"):
                    publisher.verify_deployed(root, key)
                self.assertEqual(before, (index.read_bytes(), worker.read_bytes()))

    def test_deployed_readback_rejects_missing_or_stale_local_entry_before_network(self):
        root = self.audited_feed([])
        with patch.object(publisher, "build_opener") as opener:
            with self.assertRaisesRegex(ValueError, "no explicit audited pilot entry"):
                publisher.verify_deployed(root, "virtio_x86_64/201")
            (root / "src/indexes.js").write_text(publisher.HEADER + "{};\n")
            with self.assertRaisesRegex(ValueError, "Worker index differs"):
                publisher.verify_deployed(root, "virtio_x86_64/200")
            opener.assert_not_called()

    def test_deployed_readback_verifies_empty_withdrawal_and_rejects_bad_responses(self):
        root = self.audited_feed([])
        key = "virtio_x86_64/200"
        headers = {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}
        for body, status, response_headers, failure in (
            (b"[]", 200, headers, None),
            (b"[]", 206, headers, "complete JSON"),
            (b"[]", 200, {**headers, "Content-Type": "text/html"}, "complete JSON"),
            (b"[]", 200, {**headers, "Content-Encoding": "gzip"}, "complete JSON"),
            (b"[]", 200, {**headers, "Cache-Control": 'private="a,no-store,b"'}, "missing Cache-Control"),
            (b"[]", 200, {**headers, "Content-Length": "4"}, "length differs"),
            (b" " * (publisher.INDEX_LIMIT + 1), 200, headers, "allowed JSON size"),
        ):
            with self.subTest(status=status, failure=failure), patch.object(publisher, "build_opener") as opener:
                opener.return_value.open.return_value = response(body, status, response_headers)
                if failure:
                    with self.assertRaisesRegex(ValueError, failure):
                        publisher.verify_deployed(root, key)
                else:
                    self.assertEqual(publisher.verify_deployed(root, key)["offers"], 0)
        request = Request(f"{publisher.FEED}/{key}/builds.json")
        with self.assertRaisesRegex(ValueError, "unexpected pilot feed redirect"):
            publisher.FeedRedirect().redirect_request(request, None, 302, "Found", {}, request.full_url)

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
                    "post-build-incremental=next-build\n"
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
            revision = "c" * 40
            with patch("sys.argv", base + args + ["--sha256", digest]), patch.object(
                publisher, "verify_asset",
            ) as verify_asset, patch("sys.stderr", new_callable=io.StringIO) as stderr:
                with self.assertRaises(SystemExit):
                    publisher.main()
                self.assertIn("--source-revision", stderr.getvalue())
                verify_asset.assert_not_called()
                self.assertEqual(audit.read_text(), "{}")
            args += ["--source-revision", revision]
            with patch("sys.argv", base + args + ["--sha256", digest]), patch.object(
                publisher, "verify_asset",
            ) as verify_asset, patch.object(
                publisher, "verify_manifest", side_effect=ValueError("signed source revision differs"),
            ) as verify_manifest, patch("sys.stderr", new_callable=io.StringIO) as stderr:
                with self.assertRaises(SystemExit):
                    publisher.main()
                self.assertIn("signed source revision differs", stderr.getvalue())
                verify_manifest.assert_called_once_with(Path("manifest"), Path("signature"),
                    ota.name, digest, size, revision)
                verify_asset.assert_not_called()
                self.assertEqual(audit.read_text(), "{}")
                self.assertFalse((root / "src/indexes.js").exists())
            same_build = base[:-1] + ["next-build"] + args + ["--sha256", digest]
            with patch("sys.argv", same_build), patch.object(publisher, "verify_manifest"), patch.object(
                publisher, "verify_asset",
            ) as verify_asset, patch("sys.stderr", new_callable=io.StringIO) as stderr:
                with self.assertRaises(SystemExit) as rejected:
                    publisher.main()
                self.assertEqual(rejected.exception.code, 1)
                self.assertIn("equals the installed build", stderr.getvalue())
                verify_asset.assert_not_called()
                self.assertEqual(audit.read_text(), "{}")
                self.assertFalse((root / "src/indexes.js").exists())
            with patch("sys.argv", base + args + ["--sha256", digest]), patch.object(
                publisher, "verify_asset",
            ) as verify_asset, patch.object(publisher, "verify_manifest"):
                publisher.main()
                verify_asset.assert_called_once_with(ota, url, digest, size,
                    f"payload_metadata.bin:{payload_offset}:24,payload.bin:{payload_offset}:24,"
                    f"payload_properties.txt:{properties_offset}:{len(properties)}")
            key = "virtio_x86_64/200"
            asset = json.loads(audit.read_text())[key][0]["files"][0]
            self.assertEqual((asset["url"], asset["sha256"], asset["size"]), (url, digest, size))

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
