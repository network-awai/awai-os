#!/usr/bin/env python3
"""Automated verification for Awai VM Web-download-first ARM64 image preparation."""

import argparse
from collections import Counter
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile


def make_image_zip(
    api_level: str = "37.0",
    tag_id: str = "awai",
    abi: str = "arm64-v8a",
    prefix: str = "arm64-v8a/",
    extra_entries=None,
) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        if prefix:
            dir_info = zipfile.ZipInfo(prefix)
            dir_info.create_system = 3
            dir_info.external_attr = (0o040755 << 16)
            zf.writestr(dir_info, b"")
        props = (
            "Pkg.Desc=Awai OS Meiji System Image\n"
            "Pkg.Revision=1\n"
            f"AndroidVersion.ApiLevel={api_level}\n"
            f"SystemImage.Abi={abi}\n"
            f"SystemImage.TagId={tag_id}\n"
            "SystemImage.TagDisplay=Awai OS\n"
        )
        zf.writestr(f"{prefix}source.properties", props)
        for name in ("system.img", "vendor.img", "ramdisk.img", "kernel-ranchu"):
            zf.writestr(f"{prefix}{name}", f"dummy-{name}-payload\n".encode("utf-8"))
        for entry in extra_entries or []:
            info, data = entry
            zf.writestr(info, data)
    return buf.getvalue()


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class MockImageServer:
    def __init__(self, routes: dict[str, tuple[int, bytes, str, dict[str, str]]]):
        self.routes = routes
        self.hits = Counter()
        self._lock = threading.Lock()

        server_self = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                with server_self._lock:
                    server_self.hits[self.path] += 1
                if self.path not in server_self.routes:
                    self.send_response(404)
                    self.end_headers()
                    return
                status, body, content_type, extra_headers = server_self.routes[self.path]
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                for k, v in extra_headers.items():
                    self.send_header(k, v)
                self.end_headers()
                if body:
                    self.wfile.write(body)

            def log_message(self, format, *args):
                return

        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=5)

    def url(self, path: str) -> str:
        return f"http://127.0.0.1:{self.port}{path}"


class AwaiVMWebDownloadTests(unittest.TestCase):
    app_path: Path = Path()
    binary_path: Path = Path()

    def run_cli(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [str(self.binary_path), *args],
            capture_output=True,
            text=True,
            timeout=60,
        )

    def assert_tmp_clean(self, storage_dir: Path):
        tmp_dir = storage_dir / "Awai OS Images" / ".tmp"
        if tmp_dir.exists():
            leftovers = list(tmp_dir.iterdir())
            self.assertEqual(leftovers, [], f"Expected empty .tmp dir, found: {leftovers}")

    def test_a_valid_download_manifest_and_sibling_sha256sums(self):
        valid_zip = make_image_zip(api_level="37.0")
        valid_sha = sha256_hex(valid_zip)
        unverified_zip = make_image_zip(api_level="36")
        unverified_sha = sha256_hex(unverified_zip)

        manifest_json = json.dumps(
            {
                "schema": "awai.vm.image.v1",
                "url": "/releases/awai-arm64-avd.zip",
                "sha256": valid_sha,
                "bytes": len(valid_zip),
            }
        ).encode("utf-8")
        release_manifest_json = json.dumps(
            {
                "schema": "awai.os.release-manifest.v1",
                "files": {
                    "awai-arm64-avd.zip": {
                        "sha256": valid_sha,
                        "bytes": len(valid_zip),
                    }
                },
            }
        ).encode("utf-8")
        sums_txt = f"{valid_sha}  awai-arm64-avd.zip\n".encode("utf-8")

        routes = {
            "/releases/awai-arm64-avd.zip": (200, valid_zip, "application/zip", {}),
            "/releases/SHA256SUMS": (200, sums_txt, "text/plain", {}),
            "/releases/manifest.json": (200, manifest_json, "application/json", {}),
            "/releases/release-manifest.json": (200, release_manifest_json, "application/json", {}),
            "/unverified/awai-arm64-avd.zip": (200, unverified_zip, "application/zip", {}),
        }

        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)

            # 1. Direct ZIP + manual SHA-256
            storage1 = tmp_path / "storage1"
            storage1.mkdir()
            res = self.run_cli(
                "--prepare-url",
                srv.url("/releases/awai-arm64-avd.zip"),
                "--storage",
                str(storage1),
                "--sha256",
                valid_sha,
                "--allow-insecure-localhost",
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            payload = json.loads(res.stdout)
            self.assertTrue(payload["digestVerified"])
            self.assertEqual(payload["digestSource"], "manual")
            self.assertFalse(payload["fromCache"])
            self.assertEqual(payload["sha256"], valid_sha)
            self.assertEqual(payload["apiLevel"], "37.0")
            self.assertEqual(payload["tagId"], "awai")
            resolved_image = Path(payload["imagePath"]).resolve()
            resolved_cache_root = (storage1 / "Awai OS Images").resolve()
            self.assertTrue(
                str(resolved_image).startswith(str(resolved_cache_root) + "/"),
                f"{resolved_image} not under {resolved_cache_root}",
            )
            self.assert_tmp_clean(storage1)

            # Validate extracted directory through Instance.validateImage
            val = self.run_cli("--validate-image", payload["imagePath"])
            self.assertEqual(val.returncode, 0, val.stderr)
            val_payload = json.loads(val.stdout)
            self.assertEqual(val_payload["apiLevel"], "37.0")
            self.assertEqual(val_payload["tagId"], "awai")

            # 2. Direct ZIP without --sha256 resolves sibling SHA256SUMS automatically
            storage2 = tmp_path / "storage2"
            storage2.mkdir()
            res2 = self.run_cli(
                "--prepare-url",
                srv.url("/releases/awai-arm64-avd.zip"),
                "--storage",
                str(storage2),
                "--allow-insecure-localhost",
            )
            self.assertEqual(res2.returncode, 0, res2.stderr)
            payload2 = json.loads(res2.stdout)
            self.assertTrue(payload2["digestVerified"])
            self.assertEqual(payload2["digestSource"], "sibling_sha256sums")
            self.assertEqual(payload2["sha256"], valid_sha)
            self.assert_tmp_clean(storage2)

            # 3. JSON manifest
            storage3 = tmp_path / "storage3"
            storage3.mkdir()
            res3 = self.run_cli(
                "--prepare-url",
                srv.url("/releases/manifest.json"),
                "--storage",
                str(storage3),
                "--allow-insecure-localhost",
            )
            self.assertEqual(res3.returncode, 0, res3.stderr)
            payload3 = json.loads(res3.stdout)
            self.assertTrue(payload3["digestVerified"])
            self.assertEqual(payload3["digestSource"], "manifest")
            self.assertEqual(payload3["resolvedURL"], srv.url("/releases/awai-arm64-avd.zip"))
            self.assert_tmp_clean(storage3)

            # 4. Awai release-manifest.v1 `files` format
            storage4 = tmp_path / "storage4"
            storage4.mkdir()
            res4 = self.run_cli(
                "--prepare-url",
                srv.url("/releases/release-manifest.json"),
                "--storage",
                str(storage4),
                "--allow-insecure-localhost",
            )
            self.assertEqual(res4.returncode, 0, res4.stderr)
            payload4 = json.loads(res4.stdout)
            self.assertTrue(payload4["digestVerified"])
            self.assertEqual(payload4["sha256"], valid_sha)
            self.assert_tmp_clean(storage4)

            # 5. Direct SHA256SUMS text manifest URL
            storage5 = tmp_path / "storage5"
            storage5.mkdir()
            res5 = self.run_cli(
                "--prepare-url",
                srv.url("/releases/SHA256SUMS"),
                "--storage",
                str(storage5),
                "--allow-insecure-localhost",
            )
            self.assertEqual(res5.returncode, 0, res5.stderr)
            payload5 = json.loads(res5.stdout)
            self.assertTrue(payload5["digestVerified"])
            self.assertEqual(payload5["sha256"], valid_sha)
            self.assert_tmp_clean(storage5)

            # 6. Unverified direct ZIP (no manual SHA-256 and no sibling SHA256SUMS)
            storage6 = tmp_path / "storage6"
            storage6.mkdir()
            res6 = self.run_cli(
                "--prepare-url",
                srv.url("/unverified/awai-arm64-avd.zip"),
                "--storage",
                str(storage6),
                "--allow-insecure-localhost",
            )
            self.assertEqual(res6.returncode, 0, res6.stderr)
            payload6 = json.loads(res6.stdout)
            self.assertFalse(payload6["digestVerified"])
            self.assertEqual(payload6["digestSource"], "none")
            self.assertEqual(payload6["sha256"], unverified_sha)
            self.assertEqual(payload6["apiLevel"], "36")
            self.assert_tmp_clean(storage6)

    def test_b_sha256_mismatch_rejected_and_cleaned_up(self):
        valid_zip = make_image_zip()
        wrong_sha = "0" * 64
        bad_manifest = json.dumps(
            {
                "schema": "awai.vm.image.v1",
                "url": "/awai-arm64-avd.zip",
                "sha256": wrong_sha,
            }
        ).encode("utf-8")
        missing_sha_manifest = json.dumps(
            {
                "schema": "awai.vm.image.v1",
                "url": "/awai-arm64-avd.zip",
            }
        ).encode("utf-8")

        routes = {
            "/awai-arm64-avd.zip": (200, valid_zip, "application/zip", {}),
            "/bad-manifest.json": (200, bad_manifest, "application/json", {}),
            "/missing-sha.json": (200, missing_sha_manifest, "application/json", {}),
        }

        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp) / "storage"
            storage.mkdir()

            res = self.run_cli(
                "--prepare-url",
                srv.url("/awai-arm64-avd.zip"),
                "--storage",
                str(storage),
                "--sha256",
                wrong_sha,
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("SHA-256", res.stderr)
            self.assert_tmp_clean(storage)

            res2 = self.run_cli(
                "--prepare-url",
                srv.url("/bad-manifest.json"),
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res2.returncode, 0)
            self.assertIn("SHA-256", res2.stderr)
            self.assert_tmp_clean(storage)

            # Schema starting with awai.* requires SHA-256
            res3 = self.run_cli(
                "--prepare-url",
                srv.url("/missing-sha.json"),
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res3.returncode, 0)
            self.assertIn("SHA-256", res3.stderr)
            self.assert_tmp_clean(storage)

            # Manual SHA-256 conflicting with manifest SHA-256 fails closed
            valid_sha = sha256_hex(valid_zip)
            res4 = self.run_cli(
                "--prepare-url",
                srv.url("/bad-manifest.json"),
                "--storage",
                str(storage),
                "--sha256",
                valid_sha,
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res4.returncode, 0)
            self.assertIn("SHA-256", res4.stderr)
            self.assert_tmp_clean(storage)

            # Malformed manual SHA-256 fails closed immediately
            res5 = self.run_cli(
                "--prepare-url",
                srv.url("/awai-arm64-avd.zip"),
                "--storage",
                str(storage),
                "--sha256",
                "not-a-hex-digest",
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res5.returncode, 0)
            self.assertIn("SHA-256", res5.stderr)
            self.assert_tmp_clean(storage)

    def test_c_zip_slip_and_symlink_rejected(self):
        slip_info = zipfile.ZipInfo("../evil.txt")
        slip_zip = make_image_zip(extra_entries=[(slip_info, b"pwned")])
        slip_sha = sha256_hex(slip_zip)

        nested_slip_info = zipfile.ZipInfo("arm64-v8a/../../evil-nested.txt")
        nested_slip_zip = make_image_zip(extra_entries=[(nested_slip_info, b"pwned")])
        nested_slip_sha = sha256_hex(nested_slip_zip)

        abs_info = zipfile.ZipInfo("/tmp/evil-abs.txt")
        abs_zip = make_image_zip(extra_entries=[(abs_info, b"pwned")])
        abs_sha = sha256_hex(abs_zip)

        symlink_info = zipfile.ZipInfo("arm64-v8a/evil-link")
        symlink_info.create_system = 3  # UNIX
        symlink_info.external_attr = (0o120777 << 16)
        symlink_zip = make_image_zip(extra_entries=[(symlink_info, b"/etc/passwd")])
        symlink_sha = sha256_hex(symlink_zip)

        routes = {
            "/slip.zip": (200, slip_zip, "application/zip", {}),
            "/nested-slip.zip": (200, nested_slip_zip, "application/zip", {}),
            "/abs.zip": (200, abs_zip, "application/zip", {}),
            "/symlink.zip": (200, symlink_zip, "application/zip", {}),
        }

        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp) / "storage"
            storage.mkdir()

            for path, digest, expected_word in (
                ("/slip.zip", slip_sha, "ディレクトリ外"),
                ("/nested-slip.zip", nested_slip_sha, "ディレクトリ外"),
                ("/abs.zip", abs_sha, "不正なパス"),
                ("/symlink.zip", symlink_sha, "シンボリックリンク"),
            ):
                res = self.run_cli(
                    "--prepare-url",
                    srv.url(path),
                    "--storage",
                    str(storage),
                    "--sha256",
                    digest,
                    "--allow-insecure-localhost",
                )
                self.assertNotEqual(res.returncode, 0, f"{path} should have been rejected")
                self.assertIn(expected_word, res.stderr, f"Unexpected stderr for {path}: {res.stderr}")
                self.assert_tmp_clean(storage)
                self.assertFalse((storage / "Awai OS Images" / "evil.txt").exists())
                self.assertFalse((storage / "evil.txt").exists())

    def test_d_repeated_preparation_uses_cache_without_redownload(self):
        valid_zip = make_image_zip(api_level="37.0")
        valid_sha = sha256_hex(valid_zip)
        manifest_json = json.dumps(
            {
                "schema": "awai.vm.image.v1",
                "url": "/cached/awai-arm64-avd.zip",
                "sha256": valid_sha,
            }
        ).encode("utf-8")

        routes = {
            "/cached/awai-arm64-avd.zip": (200, valid_zip, "application/zip", {}),
            "/cached/manifest.json": (200, manifest_json, "application/json", {}),
        }

        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp) / "storage"
            storage.mkdir()

            # First run downloads the ZIP
            first = self.run_cli(
                "--prepare-url",
                srv.url("/cached/awai-arm64-avd.zip"),
                "--storage",
                str(storage),
                "--sha256",
                valid_sha,
                "--allow-insecure-localhost",
            )
            self.assertEqual(first.returncode, 0, first.stderr)
            first_payload = json.loads(first.stdout)
            self.assertFalse(first_payload["fromCache"])
            self.assertEqual(srv.hits["/cached/awai-arm64-avd.zip"], 1)

            # Second run with same URL + SHA-256 -> cache hit, ZERO HTTP hits
            second = self.run_cli(
                "--prepare-url",
                srv.url("/cached/awai-arm64-avd.zip"),
                "--storage",
                str(storage),
                "--sha256",
                valid_sha,
                "--allow-insecure-localhost",
            )
            self.assertEqual(second.returncode, 0, second.stderr)
            second_payload = json.loads(second.stdout)
            self.assertTrue(second_payload["fromCache"])
            self.assertEqual(second_payload["imagePath"], first_payload["imagePath"])
            self.assertEqual(srv.hits["/cached/awai-arm64-avd.zip"], 1)

            # Third run via manifest pointing to same archive URL + SHA-256 -> still cache hit!
            third = self.run_cli(
                "--prepare-url",
                srv.url("/cached/manifest.json"),
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertEqual(third.returncode, 0, third.stderr)
            third_payload = json.loads(third.stdout)
            self.assertTrue(third_payload["fromCache"])
            self.assertEqual(third_payload["imagePath"], first_payload["imagePath"])
            self.assertEqual(srv.hits["/cached/awai-arm64-avd.zip"], 1)

    def test_e_non_https_urls_and_insecure_redirects_rejected(self):
        routes = {
            "/redirect-insecure": (302, b"", "text/plain", {"Location": "http://example.com/awai.zip"}),
            "/awai-arm64-avd.zip": (200, make_image_zip(), "application/zip", {}),
        }

        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp) / "storage"
            storage.mkdir()

            # Remote HTTP rejected even with --allow-insecure-localhost
            res_remote = self.run_cli(
                "--prepare-url",
                "http://example.com/awai-arm64-avd.zip",
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res_remote.returncode, 0)
            self.assertIn("https://", res_remote.stderr)

            # Localhost HTTP rejected WITHOUT --allow-insecure-localhost
            res_local_default = self.run_cli(
                "--prepare-url",
                srv.url("/awai-arm64-avd.zip"),
                "--storage",
                str(storage),
            )
            self.assertNotEqual(res_local_default.returncode, 0)
            self.assertIn("https://", res_local_default.stderr)

            # file:// scheme rejected
            res_file = self.run_cli(
                "--prepare-url",
                "file:///etc/passwd",
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res_file.returncode, 0)

            # Redirect to remote http:// rejected
            res_redir = self.run_cli(
                "--prepare-url",
                srv.url("/redirect-insecure"),
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res_redir.returncode, 0)
            self.assertIn("https://", res_redir.stderr)

    def test_f_existing_local_extracted_directory_accepted(self):
        with tempfile.TemporaryDirectory() as tmp:
            for api_level in ("36", "37.0"):
                img_dir = Path(tmp) / f"local-{api_level}"
                img_dir.mkdir()
                (img_dir / "source.properties").write_text(
                    f"AndroidVersion.ApiLevel={api_level}\n"
                    "SystemImage.Abi=arm64-v8a\n"
                    "SystemImage.TagId=awai\n",
                    encoding="utf-8",
                )
                for fname in ("system.img", "vendor.img", "ramdisk.img", "kernel-ranchu"):
                    (img_dir / fname).write_bytes(b"img-bytes")

                res = self.run_cli("--validate-image", str(img_dir))
                self.assertEqual(res.returncode, 0, res.stderr)
                payload = json.loads(res.stdout)
                self.assertEqual(payload["apiLevel"], api_level)
                self.assertEqual(payload["tagId"], "awai")

    def test_g_forecast_and_ui_policy_bundle_intact(self):
        res = self.run_cli("--check-forecast")
        self.assertEqual(res.returncode, 0, res.stderr)
        values = json.loads(res.stdout.strip())
        self.assertEqual(len(values), 3)

        policy_path = self.app_path / "Contents" / "Resources" / "ui-policy.json"
        self.assertTrue(policy_path.is_file())
        policy = json.loads(policy_path.read_text(encoding="utf-8"))
        self.assertEqual(policy["schema"], "awai.vm.ui.v1")

    def test_h_invalid_image_metadata_rejected_and_cleaned_up(self):
        wrong_tag_zip = make_image_zip(tag_id="default")
        wrong_tag_sha = sha256_hex(wrong_tag_zip)
        routes = {
            "/wrong-tag.zip": (200, wrong_tag_zip, "application/zip", {}),
        }
        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp) / "storage"
            storage.mkdir()
            res = self.run_cli(
                "--prepare-url",
                srv.url("/wrong-tag.zip"),
                "--storage",
                str(storage),
                "--sha256",
                wrong_tag_sha,
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("Awai OS", res.stderr)
            self.assert_tmp_clean(storage)

    def test_i_catalog_multi_version_list_and_select_non_latest(self):
        old_zip = make_image_zip(api_level="36", tag_id="awai")
        old_sha = sha256_hex(old_zip)
        new_zip = make_image_zip(api_level="37.0", tag_id="awai")
        new_sha = sha256_hex(new_zip)

        old_id = "awai-meiji-arm64-avd-1796500000"
        new_id = "awai-meiji-arm64-avd-1796540000"

        # Start server first to know exact port for build URLs
        routes = {
            "/builds/v23.zip": (200, old_zip, "application/zip", {}),
            "/builds/v24.zip": (200, new_zip, "application/zip", {}),
        }
        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            catalog_payload = {
                "schema": "awai-vm-arm64-builds/v1",
                "device": "lineage_sdk_awai_arm64",
                "abi": "arm64-v8a",
                # Deliberately place older entry first to verify newest-first sorting
                "builds": [
                    {
                        "id": old_id,
                        "version": "23.0",
                        "buildId": "1796500000",
                        "datetime": 1796500000,
                        "apiLevel": "36",
                        "tagId": "awai",
                        "channel": "stable",
                        "url": srv.url("/builds/v23.zip"),
                        "sha256": old_sha,
                        "size": len(old_zip),
                        "notes": "Previous stable ARM64 VM build",
                    },
                    {
                        "id": new_id,
                        "version": "24.0",
                        "buildId": "1796540000",
                        "datetime": 1796540000,
                        "apiLevel": "37.0",
                        "tagId": "awai",
                        "channel": "pilot",
                        "url": srv.url("/builds/v24.zip"),
                        "sha256": new_sha,
                        "size": len(new_zip),
                        "notes": "Pilot API 37.0 build",
                    },
                ],
            }
            srv.routes["/v1/vm/arm64/builds.json"] = (
                200,
                json.dumps(catalog_payload).encode("utf-8"),
                "application/json",
                {},
            )

            storage = Path(tmp) / "storage"
            storage.mkdir()

            # 1. List versions via --list-catalog -> sorted newest-first
            listed = self.run_cli(
                "--list-catalog",
                srv.url("/v1/vm/arm64/builds.json"),
                "--allow-insecure-localhost",
            )
            self.assertEqual(listed.returncode, 0, listed.stderr)
            catalog = json.loads(listed.stdout)
            self.assertEqual(catalog["schema"], "awai-vm-arm64-builds/v1")
            self.assertEqual(catalog["abi"], "arm64-v8a")
            self.assertEqual(catalog["device"], "lineage_sdk_awai_arm64")
            self.assertEqual([b["id"] for b in catalog["builds"]], [new_id, old_id])

            # 2. Select specific non-latest version by id via --prepare-catalog
            prep_old = self.run_cli(
                "--prepare-catalog",
                srv.url("/v1/vm/arm64/builds.json"),
                "--version-id",
                old_id,
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertEqual(prep_old.returncode, 0, prep_old.stderr)
            old_res = json.loads(prep_old.stdout)
            self.assertTrue(old_res["digestVerified"])
            self.assertEqual(old_res["digestSource"], "manifest")
            self.assertFalse(old_res["fromCache"])
            self.assertEqual(old_res["sha256"], old_sha)
            self.assertEqual(old_res["apiLevel"], "36")
            self.assertEqual(old_res["tagId"], "awai")
            self.assertEqual(old_res["versionId"], old_id)
            self.assertEqual(old_res["version"], "23.0")
            self.assertEqual(srv.hits["/builds/v23.zip"], 1)
            self.assertEqual(srv.hits["/builds/v24.zip"], 0)
            self.assert_tmp_clean(storage)

            # Validate extracted image with Instance.validateImage
            val_old = self.run_cli("--validate-image", old_res["imagePath"])
            self.assertEqual(val_old.returncode, 0, val_old.stderr)
            self.assertEqual(json.loads(val_old.stdout)["apiLevel"], "36")

            # 3. --prepare-url on multi-version catalog with --version-id hits cache
            prep_old_cached = self.run_cli(
                "--prepare-url",
                srv.url("/v1/vm/arm64/builds.json"),
                "--version-id",
                old_id,
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertEqual(prep_old_cached.returncode, 0, prep_old_cached.stderr)
            cached_res = json.loads(prep_old_cached.stdout)
            self.assertTrue(cached_res["fromCache"])
            self.assertEqual(cached_res["imagePath"], old_res["imagePath"])
            self.assertEqual(srv.hits["/builds/v23.zip"], 1)

            # 4. --prepare-url without --version-id picks the newest build (24.0 / API 37.0)
            prep_newest = self.run_cli(
                "--prepare-url",
                srv.url("/v1/vm/arm64/builds.json"),
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertEqual(prep_newest.returncode, 0, prep_newest.stderr)
            new_res = json.loads(prep_newest.stdout)
            self.assertTrue(new_res["digestVerified"])
            self.assertEqual(new_res["sha256"], new_sha)
            self.assertEqual(new_res["apiLevel"], "37.0")
            self.assertEqual(new_res["versionId"], new_id)
            self.assertEqual(new_res["version"], "24.0")
            self.assertEqual(srv.hits["/builds/v24.zip"], 1)
            self.assert_tmp_clean(storage)

            # 5. Unknown --version-id fails closed
            prep_unknown = self.run_cli(
                "--prepare-catalog",
                srv.url("/v1/vm/arm64/builds.json"),
                "--version-id",
                "awai-meiji-arm64-avd-does-not-exist",
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(prep_unknown.returncode, 0)
            self.assertIn("見つかりません", prep_unknown.stderr)
            self.assert_tmp_clean(storage)

    def test_j_empty_catalog_handled_gracefully(self):
        empty_catalog = json.dumps(
            {
                "schema": "awai-vm-arm64-builds/v1",
                "device": "lineage_sdk_awai_arm64",
                "abi": "arm64-v8a",
                "builds": [],
            }
        ).encode("utf-8")

        routes = {
            "/v1/vm/arm64/builds.json": (200, empty_catalog, "application/json", {}),
        }

        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp) / "storage"
            storage.mkdir()

            # --list-catalog succeeds cleanly with empty builds list
            listed = self.run_cli(
                "--list-catalog",
                srv.url("/v1/vm/arm64/builds.json"),
                "--allow-insecure-localhost",
            )
            self.assertEqual(listed.returncode, 0, listed.stderr)
            payload = json.loads(listed.stdout)
            self.assertEqual(payload["schema"], "awai-vm-arm64-builds/v1")
            self.assertEqual(payload["builds"], [])

            # --prepare-catalog fails gracefully with clear status message (no crash)
            prep_cat = self.run_cli(
                "--prepare-catalog",
                srv.url("/v1/vm/arm64/builds.json"),
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertEqual(prep_cat.returncode, 1)
            self.assertIn("バージョンがありません", prep_cat.stderr)
            self.assert_tmp_clean(storage)

            # --prepare-url on empty catalog also fails gracefully
            prep_url = self.run_cli(
                "--prepare-url",
                srv.url("/v1/vm/arm64/builds.json"),
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertEqual(prep_url.returncode, 1)
            self.assertIn("バージョンがありません", prep_url.stderr)
            self.assert_tmp_clean(storage)

            # 404 catalog handled cleanly with HTTP 404 status
            not_found = self.run_cli(
                "--list-catalog",
                srv.url("/v1/vm/arm64/missing.json"),
                "--allow-insecure-localhost",
            )
            self.assertEqual(not_found.returncode, 1)
            self.assertIn("HTTP 404", not_found.stderr)

    def test_k_malformed_catalog_entries_rejected_fail_closed(self):
        valid_zip = make_image_zip(api_level="37.0", tag_id="awai")
        valid_sha = sha256_hex(valid_zip)

        routes = {
            "/builds/valid.zip": (200, valid_zip, "application/zip", {}),
        }

        with MockImageServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            def valid_entry(entry_id: str = "awai-valid-1"):
                return {
                    "id": entry_id,
                    "version": "24.0",
                    "buildId": "1796540000",
                    "datetime": 1796540000,
                    "apiLevel": "37.0",
                    "tagId": "awai",
                    "channel": "pilot",
                    "url": srv.url("/builds/valid.zip"),
                    "sha256": valid_sha,
                    "size": len(valid_zip),
                }

            bad_catalogs = [
                (
                    "/bad-non-https.json",
                    {
                        "schema": "awai-vm-arm64-builds/v1",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "arm64-v8a",
                        "builds": [
                            {**valid_entry("bad-http"), "url": "http://ota.awai.network/v1/vm/arm64/a.zip"}
                        ],
                    },
                    "https://",
                ),
                (
                    "/bad-tag-mixed.json",
                    {
                        "schema": "awai-vm-arm64-builds/v1",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "arm64-v8a",
                        # Mix one valid entry + one bad tagId entry -> entire catalog rejected fail-closed
                        "builds": [
                            valid_entry("good-1"),
                            {**valid_entry("bad-tag"), "tagId": "default"},
                        ],
                    },
                    "tagId",
                ),
                (
                    "/bad-sha.json",
                    {
                        "schema": "awai-vm-arm64-builds/v1",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "arm64-v8a",
                        "builds": [{**valid_entry("bad-sha"), "sha256": "deadbeef"}],
                    },
                    "sha256",
                ),
                (
                    "/bad-api.json",
                    {
                        "schema": "awai-vm-arm64-builds/v1",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "arm64-v8a",
                        "builds": [{**valid_entry("bad-api"), "apiLevel": "37.0.1"}],
                    },
                    "apiLevel",
                ),
                (
                    "/bad-empty-id.json",
                    {
                        "schema": "awai-vm-arm64-builds/v1",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "arm64-v8a",
                        "builds": [{**valid_entry(""), "id": "   "}],
                    },
                    "id",
                ),
                (
                    "/bad-dup-id.json",
                    {
                        "schema": "awai-vm-arm64-builds/v1",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "arm64-v8a",
                        "builds": [valid_entry("dup-1"), valid_entry("dup-1")],
                    },
                    "重複",
                ),
                (
                    "/bad-abi.json",
                    {
                        "schema": "awai-vm-arm64-builds/v1",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "x86_64",
                        "builds": [valid_entry("wrong-abi")],
                    },
                    "arm64-v8a",
                ),
                (
                    "/bad-schema.json",
                    {
                        "schema": "awai-vm-arm64-builds/v999",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "arm64-v8a",
                        "builds": [valid_entry("wrong-schema")],
                    },
                    "awai-vm-arm64-builds/v1",
                ),
            ]

            for path, payload, _ in bad_catalogs:
                srv.routes[path] = (
                    200,
                    json.dumps(payload).encode("utf-8"),
                    "application/json",
                    {},
                )

            storage = Path(tmp) / "storage"
            storage.mkdir()

            for path, _, expected_substr in bad_catalogs:
                res_list = self.run_cli(
                    "--list-catalog",
                    srv.url(path),
                    "--allow-insecure-localhost",
                )
                self.assertNotEqual(res_list.returncode, 0, f"{path} should fail --list-catalog")
                self.assertIn(expected_substr, res_list.stderr, f"Unexpected stderr for {path}: {res_list.stderr}")

                res_prep = self.run_cli(
                    "--prepare-catalog",
                    srv.url(path),
                    "--storage",
                    str(storage),
                    "--allow-insecure-localhost",
                )
                self.assertNotEqual(res_prep.returncode, 0, f"{path} should fail --prepare-catalog")
                self.assertIn(expected_substr, res_prep.stderr, f"Unexpected stderr for {path}: {res_prep.stderr}")
                self.assert_tmp_clean(storage)

            # Ensure zero archive bytes were downloaded for any rejected catalog
            self.assertEqual(srv.hits["/builds/valid.zip"], 0)

            # Localhost HTTP catalog rejected without --allow-insecure-localhost
            srv.routes["/good-local.json"] = (
                200,
                json.dumps(
                    {
                        "schema": "awai-vm-arm64-builds/v1",
                        "device": "lineage_sdk_awai_arm64",
                        "abi": "arm64-v8a",
                        "builds": [valid_entry("local-1")],
                    }
                ).encode("utf-8"),
                "application/json",
                {},
            )
            res_no_override = self.run_cli("--list-catalog", srv.url("/good-local.json"))
            self.assertNotEqual(res_no_override.returncode, 0)
            self.assertIn("https://", res_no_override.stderr)

            # --version-id rejected fail-closed on non-catalog direct ZIP URL
            res_vid_zip = self.run_cli(
                "--prepare-url",
                srv.url("/builds/valid.zip"),
                "--version-id",
                "local-1",
                "--storage",
                str(storage),
                "--allow-insecure-localhost",
            )
            self.assertNotEqual(res_vid_zip.returncode, 0)
            self.assertIn("--version-id", res_vid_zip.stderr)
            self.assert_tmp_clean(storage)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path, help="Path to built Awai VM.app")
    args = parser.parse_args()

    app = args.app.resolve(strict=True)
    binary = app / "Contents" / "MacOS" / "AwaiVM"
    if not binary.is_file():
        parser.exit(2, f"Missing executable: {binary}\n")

    AwaiVMWebDownloadTests.app_path = app
    AwaiVMWebDownloadTests.binary_path = binary
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(AwaiVMWebDownloadTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)


if __name__ == "__main__":
    main()
