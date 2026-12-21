import io
import json
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

SCRIPT = Path(__file__).parents[1] / "scripts" / "publish-vm-builds.py"
spec = spec_from_file_location("publish_vm_builds", SCRIPT)
publisher = module_from_spec(spec)
spec.loader.exec_module(publisher)


def sample_entry(**overrides):
    sha = "a" * 64
    entry = {
        "id": "awai-meiji-arm64-avd-1796540000",
        "version": "24.0",
        "buildId": "1796540000",
        "datetime": 1796540000,
        "apiLevel": "37.0",
        "tagId": "awai",
        "channel": "pilot",
        "url": f"https://github.com/network-awai/awai-os/releases/download/vm-pilot-1/{sha}.zip",
        "sha256": sha,
        "size": 1500000000,
    }
    entry.update(overrides)
    return entry


def init_root(scratch):
    root = Path(scratch)
    (root / "indexes").mkdir()
    (root / "src").mkdir()
    empty = {
        "schema": publisher.SCHEMA,
        "device": publisher.DEVICE,
        "abi": publisher.ABI,
        "builds": [],
    }
    publisher.write_catalog(root, empty)
    return root


class PublishVmBuildsTest(unittest.TestCase):
    def test_committed_catalog_is_valid_and_in_sync(self):
        catalog = publisher.validate_files(Path(__file__).parents[1])
        self.assertEqual(catalog["schema"], "awai-vm-arm64-builds/v1")
        self.assertEqual(catalog["device"], "lineage_sdk_awai_arm64")
        self.assertEqual(catalog["abi"], "arm64-v8a")
        self.assertEqual(catalog["builds"], [])

    def test_valid_add_upsert_multi_version_ordering_and_withdraw(self):
        with TemporaryDirectory() as scratch:
            root = init_root(scratch)
            older_sha = "1" * 64
            newer_sha = "2" * 64
            middle_sha = "3" * 64

            # Add older build via CLI flags
            with patch("sys.stdout", new_callable=io.StringIO):
                publisher.main([
                    "--root", scratch, "--add",
                    "--id", "awai-meiji-arm64-avd-1000",
                    "--version", "24.0",
                    "--build-id", "1000",
                    "--datetime", "1796540000",
                    "--api-level", "37",
                    "--tag-id", "awai",
                    "--channel", "stable",
                    "--url", f"https://example.test/releases/{older_sha}.zip",
                    "--sha256", older_sha,
                    "--size", "1000000",
                ])

            # Add newer build via --entry JSON file
            entry_file = root / "newer.json"
            entry_file.write_text(json.dumps(sample_entry(
                id="awai-meiji-arm64-avd-3000",
                version="24.2",
                buildId="3000",
                datetime=1796540300,
                apiLevel="37.1",
                channel="pilot",
                url=f"https://example.test/releases/{newer_sha}.zip",
                sha256=newer_sha,
                size=1200000,
                notes="Pilot build with minor API level",
            )), encoding="utf-8")
            with patch("sys.stdout", new_callable=io.StringIO):
                publisher.main(["--root", scratch, "--add", "--entry", str(entry_file)])

            # Add middle build
            with patch("sys.stdout", new_callable=io.StringIO):
                publisher.main([
                    "--root", scratch, "--add",
                    "--id", "awai-meiji-arm64-avd-2000",
                    "--version", "24.1",
                    "--build-id", "2000",
                    "--datetime", "1796540150",
                    "--api-level", "37.0",
                    "--channel", "dev",
                    "--url", f"https://example.test/releases/{middle_sha}.zip",
                    "--sha256", middle_sha,
                    "--size", "1100000",
                ])

            catalog = publisher.validate_files(root)
            self.assertEqual(
                [b["id"] for b in catalog["builds"]],
                [
                    "awai-meiji-arm64-avd-3000",
                    "awai-meiji-arm64-avd-2000",
                    "awai-meiji-arm64-avd-1000",
                ],
            )
            self.assertEqual(catalog["builds"][0]["notes"], "Pilot build with minor API level")
            self.assertNotIn("notes", catalog["builds"][1])

            # Idempotent upsert updates existing entry without duplicating ID
            with patch("sys.stdout", new_callable=io.StringIO):
                publisher.main([
                    "--root", scratch, "--add",
                    "--id", "awai-meiji-arm64-avd-2000",
                    "--version", "24.1",
                    "--build-id", "2000",
                    "--datetime", "1796540500",
                    "--api-level", "37.0",
                    "--channel", "pilot",
                    "--url", f"https://example.test/releases/{middle_sha}.zip",
                    "--sha256", middle_sha,
                    "--size", "1100001",
                    "--notes", "Promoted to newest timestamp",
                ])
            catalog = publisher.validate_files(root)
            self.assertEqual(
                [b["id"] for b in catalog["builds"]],
                [
                    "awai-meiji-arm64-avd-2000",
                    "awai-meiji-arm64-avd-3000",
                    "awai-meiji-arm64-avd-1000",
                ],
            )
            self.assertEqual(catalog["builds"][0]["size"], 1100001)

            # Withdraw middle build cleanly
            with patch("sys.stdout", new_callable=io.StringIO):
                publisher.main(["--root", scratch, "--withdraw", "--id", "awai-meiji-arm64-avd-2000"])
            catalog = publisher.validate_files(root)
            self.assertEqual(
                [b["id"] for b in catalog["builds"]],
                ["awai-meiji-arm64-avd-3000", "awai-meiji-arm64-avd-1000"],
            )

            # Withdrawing a non-existent ID fails cleanly
            with patch("sys.stderr", new_callable=io.StringIO) as stderr:
                with self.assertRaises(SystemExit) as ctx:
                    publisher.main(["--root", scratch, "--withdraw", "--id", "missing-id"])
                self.assertEqual(ctx.exception.code, 1)
                self.assertIn("build id not found", stderr.getvalue())

    def test_dry_run_does_not_modify_files(self):
        with TemporaryDirectory() as scratch:
            root = init_root(scratch)
            before_json = (root / publisher.AUDIT_REL).read_text(encoding="utf-8")
            before_js = (root / publisher.MODULE_REL).read_text(encoding="utf-8")
            entry_file = root / "entry.json"
            entry_file.write_text(json.dumps(sample_entry()), encoding="utf-8")

            with patch("sys.stdout", new_callable=io.StringIO) as stdout:
                publisher.main(["--root", scratch, "--add", "--entry", str(entry_file), "--dry-run"])
            rendered = json.loads(stdout.getvalue())
            self.assertEqual(len(rendered["builds"]), 1)
            self.assertEqual((root / publisher.AUDIT_REL).read_text(encoding="utf-8"), before_json)
            self.assertEqual((root / publisher.MODULE_REL).read_text(encoding="utf-8"), before_js)

    def test_validation_rejects_invalid_entries(self):
        cases = [
            ("http url", {"url": "http://example.test/build.zip"}, "https"),
            ("url without zip", {"url": "https://example.test/build.tar.gz"}, ".zip"),
            ("url with query", {"url": "https://example.test/build.zip?sig=1"}, "query"),
            ("url with fragment", {"url": "https://example.test/build.zip#frag"}, "fragment"),
            ("url with dot segment", {"url": "https://example.test/a/../build.zip"}, "dot"),
            ("url with credentials", {"url": "https://user:pass@example.test/build.zip"}, "credentials"),
            ("short sha256", {"sha256": "a" * 63}, "64 lowercase"),
            ("uppercase sha256", {"sha256": "A" * 64}, "64 lowercase"),
            ("non-hex sha256", {"sha256": "g" * 64}, "64 lowercase"),
            ("bad apiLevel letters", {"apiLevel": "android-37"}, "apiLevel"),
            ("bad apiLevel trailing dot", {"apiLevel": "37."}, "apiLevel"),
            ("bad apiLevel two dots", {"apiLevel": "37.0.1"}, "apiLevel"),
            ("bad apiLevel zero", {"apiLevel": "0"}, "apiLevel"),
            ("bad apiLevel int", {"apiLevel": 37}, "apiLevel"),
            ("wrong tagId", {"tagId": "google_apis"}, "tagId"),
            ("wrong channel", {"channel": "nightly"}, "channel"),
            ("zero size", {"size": 0}, "size"),
            ("negative size", {"size": -10}, "size"),
            ("bool size", {"size": True}, "size"),
            ("zero datetime", {"datetime": 0}, "datetime"),
            ("bool datetime", {"datetime": True}, "datetime"),
            ("bad id slash", {"id": "a/b"}, "id"),
            ("blank notes", {"notes": "   "}, "notes"),
            ("extra field", {"unexpected": 1}, "unexpected"),
        ]
        for label, overrides, expected in cases:
            with self.subTest(label=label):
                with self.assertRaisesRegex(ValueError, expected):
                    publisher.validate_entry(sample_entry(**overrides))

    def test_validate_catalog_rejects_duplicate_ids_and_unsorted_builds(self):
        base = {
            "schema": publisher.SCHEMA,
            "device": publisher.DEVICE,
            "abi": publisher.ABI,
        }
        dup = {
            **base,
            "builds": [sample_entry(datetime=2000), sample_entry(datetime=1000)],
        }
        with self.assertRaisesRegex(ValueError, "duplicate build id"):
            publisher.validate_catalog(dup)

        unsorted = {
            **base,
            "builds": [
                sample_entry(id="older", datetime=1000),
                sample_entry(id="newer", datetime=2000),
            ],
        }
        with self.assertRaisesRegex(ValueError, "sorted by datetime descending"):
            publisher.validate_catalog(unsorted)

    def test_validate_detects_json_vs_js_drift(self):
        with TemporaryDirectory() as scratch:
            root = init_root(scratch)
            # Valid initially
            with patch("sys.stdout", new_callable=io.StringIO) as stdout:
                publisher.main(["--root", scratch, "--validate"])
            self.assertIn("OK:", stdout.getvalue())

            # Modify JSON without regenerating JS
            audit = root / publisher.AUDIT_REL
            updated = publisher.add_build(publisher.load_catalog(root), sample_entry())
            audit.write_text(publisher.render_json(updated), encoding="utf-8")

            with patch("sys.stderr", new_callable=io.StringIO) as stderr:
                with self.assertRaises(SystemExit) as ctx:
                    publisher.main(["--root", scratch, "--validate"])
                self.assertEqual(ctx.exception.code, 1)
                self.assertIn("out of sync", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
