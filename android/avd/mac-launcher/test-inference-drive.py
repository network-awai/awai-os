#!/usr/bin/env python3
"""Automated verification for Awai VM Host GPU default, Metal Inference Bridge, and Awai Drive storage."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import threading
import unittest


class MockLoopbackHTTPServer:
    def __init__(self, routes: dict[str, tuple[int, dict]]):
        self.routes = routes
        server_self = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path not in server_self.routes:
                    self.send_response(404)
                    self.end_headers()
                    return
                status, payload = server_self.routes[self.path]
                body = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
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


def reserve_unused_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class AwaiVMHostGPUInferenceDriveTests(unittest.TestCase):
    app_path: Path = Path()
    binary_path: Path = Path()
    launcher_dir: Path = Path(__file__).resolve().parent
    repo_root: Path = Path(__file__).resolve().parents[3]

    def run_cli(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [str(self.binary_path), *args],
            capture_output=True,
            text=True,
            timeout=30,
        )

    def test_a_default_graphics_mode_is_host(self):
        launcher_swift = (self.launcher_dir / "LauncherView.swift").read_text(encoding="utf-8")
        instance_swift = (self.launcher_dir / "Instance.swift").read_text(encoding="utf-8")

        self.assertRegex(
            launcher_swift,
            r'@AppStorage\("graphics"\)\s+private\s+var\s+graphics\s*=\s*Graphics\.host',
            "LauncherView must default @AppStorage(\"graphics\") to Graphics.host",
        )
        self.assertNotRegex(
            launcher_swift,
            r'@AppStorage\("graphics"\)\s+private\s+var\s+graphics\s*=\s*Graphics\.software',
            "LauncherView must no longer default graphics to Graphics.software",
        )
        self.assertIn('case host = "host"', instance_swift)
        self.assertIn('case automatic = "auto"', instance_swift)
        self.assertIn('case software = "swiftshader_indirect"', instance_swift)
        self.assertIn("static let defaultMode: Graphics = .host", instance_swift)

    def test_b_probe_inference_detects_ollama_openai_and_unreachable(self):
        ollama_routes = {
            "/api/tags": (
                200,
                {
                    "models": [
                        {"name": "qwen3:8b"},
                        {"name": "gemma3:4b"},
                    ]
                },
            )
        }
        openai_routes = {
            "/v1/models": (
                200,
                {
                    "object": "list",
                    "data": [
                        {"id": "murakumo-local-qwen"},
                    ],
                },
            )
        }
        closed_port = reserve_unused_loopback_port()

        with MockLoopbackHTTPServer(ollama_routes) as mock_ollama, MockLoopbackHTTPServer(
            openai_routes
        ) as mock_openai:
            ports_arg = f"{mock_ollama.port},{mock_openai.port},{closed_port}"
            proc = self.run_cli("--probe-inference", "--ports", ports_arg)
            self.assertEqual(proc.returncode, 0, f"stderr: {proc.stderr}")

            report = json.loads(proc.stdout)
            self.assertEqual(report["schema"], "awai-vm-host-inference/v1")
            self.assertEqual(report["loopbackHost"], "127.0.0.1")

            gpu = report["hostGpuCapability"]
            self.assertIn("hostGpu", gpu)
            self.assertIn("metalAvailable", gpu)
            self.assertIn("gpuName", gpu)

            endpoints_by_port = {ep["port"]: ep for ep in report["endpoints"]}
            self.assertEqual(set(endpoints_by_port.keys()), {mock_ollama.port, mock_openai.port, closed_port})

            ollama_ep = endpoints_by_port[mock_ollama.port]
            self.assertTrue(ollama_ep["reachable"])
            self.assertEqual(ollama_ep["protocol"], "ollama-openai")
            self.assertEqual(ollama_ep["probePath"], "/api/tags")
            self.assertEqual(ollama_ep["guestUrl"], f"http://127.0.0.1:{mock_ollama.port}")
            self.assertIn("qwen3:8b", ollama_ep["detectedModels"])

            openai_ep = endpoints_by_port[mock_openai.port]
            self.assertTrue(openai_ep["reachable"])
            self.assertEqual(openai_ep["protocol"], "openai-v1")
            self.assertEqual(openai_ep["probePath"], "/v1/models")
            self.assertEqual(openai_ep["guestUrl"], f"http://127.0.0.1:{mock_openai.port}/v1")
            self.assertIn("murakumo-local-qwen", openai_ep["detectedModels"])

            closed_ep = endpoints_by_port[closed_port]
            self.assertFalse(closed_ep["reachable"])

            descriptor = report["descriptor"]
            self.assertEqual(descriptor["schema"], "awai-vm-host-inference/v1")
            self.assertEqual(descriptor["bridgeMode"], "adb-reverse-loopback")
            self.assertEqual(len(descriptor["endpoints"]), 3)

    def test_c_invalid_ports_and_non_loopback_rejected_fail_closed(self):
        invalid_specs = [
            "0",
            "1023",
            "70000",
            "not-a-port",
            "-1",
            "",
            "11434,70000",
            "192.168.1.10:8080",
            "http://example.com:8080",
        ]
        for spec in invalid_specs:
            with self.subTest(ports=spec):
                proc = self.run_cli("--probe-inference", "--ports", spec)
                self.assertNotEqual(
                    proc.returncode,
                    0,
                    f"Expected non-zero exit for invalid --ports '{spec}', got stdout={proc.stdout}",
                )
                self.assertTrue(proc.stderr.strip(), f"Expected error message on stderr for '{spec}'")

        # Also check --sync-bridge rejects invalid ADB serials fail-closed.
        for bad_serial in ["-bad", "emulator;rm -rf /", "bad serial"]:
            with self.subTest(serial=bad_serial):
                proc = self.run_cli("--sync-bridge", bad_serial, "--ports", "11434")
                self.assertNotEqual(proc.returncode, 0)
                self.assertTrue(proc.stderr.strip())

    def test_d_validate_drive_storage_apfs_and_reject_sparsebundle(self):
        scratch_parent = self.repo_root / ".agent-output"
        scratch_parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="awai-drive-test-", dir=str(scratch_parent)) as tmp:
            apfs_dir = Path(tmp) / "awai-storage"
            apfs_dir.mkdir(parents=True, exist_ok=True)

            proc = self.run_cli("--validate-drive-storage", str(apfs_dir))
            self.assertEqual(proc.returncode, 0, f"stderr: {proc.stderr}")

            report = json.loads(proc.stdout)
            self.assertTrue(report["valid"])
            self.assertEqual(report["schema"], "awai-vm-drive-storage/v1")
            self.assertTrue(report["sparsebundleProhibited"])
            self.assertEqual(report["volume"]["filesystem"], "apfs")
            self.assertGreater(report["volume"]["freeGiB"], 0)
            self.assertTrue(report["driveStorageMetadataReady"])

            meta_path = Path(report["driveStorageMetadataPath"])
            self.assertTrue(meta_path.is_file(), f"Missing metadata file: {meta_path}")
            self.assertEqual(meta_path.name, "drive-storage.json")
            self.assertEqual(meta_path.parent.name, "Awai OS.vm")

            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            self.assertEqual(meta["schema"], "awai-vm-drive-storage/v1")
            self.assertEqual(Path(meta["storageRoot"]).resolve(), apfs_dir.resolve())
            self.assertEqual(meta["modelsCacheRelativePath"], "Awai Drive/models")
            self.assertEqual(meta["guestSyncMode"], "e2ee-yataverse-local-cache")
            self.assertEqual(meta["volumeFilesystem"], "apfs")
            self.assertTrue(meta["sparsebundleProhibited"])
            self.assertGreater(meta["freeGiB"], 0)
            self.assertTrue((apfs_dir / "Awai Drive" / "models").is_dir())

            # Fail-closed rejection of .sparsebundle, .sparseimage, .dmg paths (both existing and non-existing)
            prohibited_paths = [
                apfs_dir / "forbidden.sparsebundle",
                apfs_dir / "forbidden.sparsebundle" / "vm-data",
                apfs_dir / "legacy.sparseimage" / "vm",
                apfs_dir / "archive.dmg" / "vm",
                Path("/Volumes/261201/forbidden-top-level"),
            ]
            # Create a real directory ending in .sparsebundle to verify even existing dirs are rejected.
            (apfs_dir / "forbidden.sparsebundle" / "vm-data").mkdir(parents=True, exist_ok=True)
            for bad_path in prohibited_paths:
                with self.subTest(path=str(bad_path)):
                    bad_proc = self.run_cli("--validate-drive-storage", str(bad_path))
                    self.assertNotEqual(
                        bad_proc.returncode,
                        0,
                        f"Expected fail-closed rejection for {bad_path}, got stdout={bad_proc.stdout}",
                    )
                    self.assertTrue(bad_proc.stderr.strip())
                    self.assertFalse((bad_path / "Awai OS.vm" / "drive-storage.json").exists())

    def test_e_system_bars_and_check_forecast_pass(self):
        forecast_proc = self.run_cli("--check-forecast")
        self.assertEqual(forecast_proc.returncode, 0, f"stderr: {forecast_proc.stderr}")
        self.assertTrue(
            re.match(r"^\[.*\]$", forecast_proc.stdout.strip()),
            f"Unexpected --check-forecast output: {forecast_proc.stdout!r}",
        )

        bars_script = self.repo_root / "scripts" / "check-system-bars.py"
        bars_proc = subprocess.run(
            [sys.executable, str(bars_script)],
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(
            bars_proc.returncode,
            0,
            f"check-system-bars.py failed:\nstdout={bars_proc.stdout}\nstderr={bars_proc.stderr}",
        )


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify Awai VM host GPU default, inference bridge, and Drive storage.")
    parser.add_argument("app_path", help="Path to built Awai VM.app bundle")
    parsed, remaining = parser.parse_known_args()

    app = Path(parsed.app_path).resolve()
    binary = app / "Contents" / "MacOS" / "AwaiVM"
    if not binary.is_file():
        print(f"AwaiVM binary not found at: {binary}", file=sys.stderr)
        return 2

    AwaiVMHostGPUInferenceDriveTests.app_path = app
    AwaiVMHostGPUInferenceDriveTests.binary_path = binary

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(AwaiVMHostGPUInferenceDriveTests)
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
