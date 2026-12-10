#!/usr/bin/env python3
"""Automated verification for Awai VM in-VM GPU Vulkan paravirtualization and Awai Drive storage."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest


class AwaiVMGuestGPUDriveTests(unittest.TestCase):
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

    def test_a_host_gpu_vulkan_default_and_host_ollama_bridge_removed(self):
        launcher_swift = (self.launcher_dir / "LauncherView.swift").read_text(encoding="utf-8")
        instance_swift = (self.launcher_dir / "Instance.swift").read_text(encoding="utf-8")
        app_swift = (self.launcher_dir / "App.swift").read_text(encoding="utf-8")
        guest_gpu_swift = (self.launcher_dir / "GuestGPU.swift").read_text(encoding="utf-8")

        self.assertFalse(
            (self.launcher_dir / "InferenceBridge.swift").exists(),
            "Legacy host-Ollama InferenceBridge.swift must be removed",
        )
        self.assertRegex(
            launcher_swift,
            r'@AppStorage\("graphics"\)\s+private\s+var\s+graphics\s*=\s*Graphics\.host',
            'LauncherView must default @AppStorage("graphics") to Graphics.host',
        )
        self.assertNotRegex(
            launcher_swift,
            r'@AppStorage\("graphics"\)\s+private\s+var\s+graphics\s*=\s*Graphics\.software',
            "LauncherView must not default graphics to Graphics.software",
        )
        self.assertIn('case host = "host"', instance_swift)
        self.assertIn('case automatic = "auto"', instance_swift)
        self.assertIn('case software = "swiftshader_indirect"', instance_swift)
        self.assertIn("static let defaultMode: Graphics = .host", instance_swift)
        self.assertIn('"-feature", "Vulkan"', instance_swift)
        self.assertIn("ANDROID_EMU_VK_SELECT_ICD", guest_gpu_swift)

        # Ensure host Ollama :11434 and adb reverse runtime coupling are removed.
        for name, text in [
            ("LauncherView.swift", launcher_swift),
            ("Instance.swift", instance_swift),
            ("GuestGPU.swift", guest_gpu_swift),
        ]:
            self.assertNotIn("11434", text, f"{name} must not reference host Ollama port 11434")
            self.assertNotIn("adb reverse", text, f"{name} must not invoke adb reverse")
            self.assertNotIn('"reverse"', text, f"{name} must not execute adb reverse subcommand")
            self.assertNotIn("awai-host-inference.json", text, f"{name} must not write legacy host bridge file")
        self.assertIn("--probe-gpu", app_swift)

    def test_b_probe_gpu_reports_vulkan_launch_args_and_icds(self):
        proc = self.run_cli("--probe-gpu")
        self.assertEqual(proc.returncode, 0, f"stderr: {proc.stderr}")

        report = json.loads(proc.stdout)
        self.assertEqual(report["schema"], "awai-vm-guest-gpu/v1")
        self.assertEqual(report["architecture"], "in-vm-vulkan-compute")
        self.assertTrue(report["hostOllamaBridgeRemoved"])
        self.assertEqual(report["inVMInferenceMode"], "in-vm-ollama-ggml-vulkan")

        gpu = report["hostGpuCapability"]
        self.assertIn("hostGpu", gpu)
        self.assertIn("metalAvailable", gpu)
        self.assertIn("gpuName", gpu)

        emu_vk = report["emulatorVulkan"]
        self.assertEqual(emu_vk["requestedICD"], "moltenvk")
        self.assertIn(emu_vk["effectiveICD"], {"moltenvk", "kosmickrisp", "auto"})

        launch = report["launchConfiguration"]
        self.assertEqual(launch["graphicsMode"], "host")
        self.assertTrue(launch["vulkanFeatureEnabled"])
        args = launch["emulatorArguments"]
        self.assertIn("-gpu", args)
        self.assertEqual(args[args.index("-gpu") + 1], "host")
        self.assertIn("-feature", args)
        self.assertEqual(args[args.index("-feature") + 1], "Vulkan")
        if emu_vk["moltenVKAvailable"]:
            self.assertEqual(emu_vk["effectiveICD"], "moltenvk")
            self.assertFalse(emu_vk["fallbackApplied"])
            self.assertEqual(launch["emulatorEnvironment"].get("ANDROID_EMU_VK_SELECT_ICD"), "moltenvk")

        # Verify kosmickrisp and auto ICD modes
        krisp_proc = self.run_cli("--probe-gpu", "--vulkan-icd", "kosmickrisp")
        self.assertEqual(krisp_proc.returncode, 0, f"stderr: {krisp_proc.stderr}")
        krisp_report = json.loads(krisp_proc.stdout)
        self.assertEqual(krisp_report["emulatorVulkan"]["requestedICD"], "kosmickrisp")
        if krisp_report["emulatorVulkan"]["kosmicKrispAvailable"]:
            self.assertEqual(krisp_report["emulatorVulkan"]["effectiveICD"], "kosmickrisp")
            self.assertEqual(
                krisp_report["launchConfiguration"]["emulatorEnvironment"].get("ANDROID_EMU_VK_SELECT_ICD"),
                "kosmickrisp",
            )

        auto_proc = self.run_cli("--probe-gpu", "--vulkan-icd", "auto")
        self.assertEqual(auto_proc.returncode, 0, f"stderr: {auto_proc.stderr}")
        auto_report = json.loads(auto_proc.stdout)
        self.assertEqual(auto_report["emulatorVulkan"]["effectiveICD"], "auto")
        self.assertNotIn("ANDROID_EMU_VK_SELECT_ICD", auto_report["launchConfiguration"]["emulatorEnvironment"])

        # Verify software graphics omits -feature Vulkan and ICD override cleanly
        sw_proc = self.run_cli("--probe-gpu", "--graphics", "swiftshader_indirect")
        self.assertEqual(sw_proc.returncode, 0, f"stderr: {sw_proc.stderr}")
        sw_report = json.loads(sw_proc.stdout)
        sw_launch = sw_report["launchConfiguration"]
        self.assertFalse(sw_launch["vulkanFeatureEnabled"])
        self.assertNotIn("-feature", sw_launch["emulatorArguments"])
        self.assertEqual(sw_launch["emulatorEnvironment"], {})

    def test_c_fail_closed_validation_and_removed_legacy_flags(self):
        invalid_invocations = [
            ("--probe-gpu", "--vulkan-icd", "invalid-icd"),
            ("--probe-gpu", "--graphics", "invalid-gpu"),
            ("--probe-gpu", "--serial", "-bad"),
            ("--probe-gpu", "--serial", "emulator;rm -rf /"),
            ("--probe-gpu", "--serial", "bad serial"),
            ("--probe-gpu", "--unknown-flag"),
            ("--probe-inference", "--ports", "11434"),
            ("--sync-bridge", "emulator-5554", "--ports", "11434"),
        ]
        for args in invalid_invocations:
            with self.subTest(args=args):
                proc = self.run_cli(*args)
                self.assertNotEqual(
                    proc.returncode,
                    0,
                    f"Expected non-zero exit for {args}, got stdout={proc.stdout}",
                )
                self.assertTrue(proc.stderr.strip(), f"Expected error on stderr for {args}")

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

            prohibited_paths = [
                apfs_dir / "forbidden.sparsebundle",
                apfs_dir / "forbidden.sparsebundle" / "vm-data",
                apfs_dir / "legacy.sparseimage" / "vm",
                apfs_dir / "archive.dmg" / "vm",
                Path("/Volumes/261201/forbidden-top-level"),
            ]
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
    parser = argparse.ArgumentParser(description="Verify Awai VM in-VM GPU Vulkan paravirtualization and Drive storage.")
    parser.add_argument("app_path", help="Path to built Awai VM.app bundle")
    parsed, _ = parser.parse_known_args()

    app = Path(parsed.app_path).resolve()
    binary = app / "Contents" / "MacOS" / "AwaiVM"
    if not binary.is_file():
        print(f"AwaiVM binary not found at: {binary}", file=sys.stderr)
        return 2

    AwaiVMGuestGPUDriveTests.app_path = app
    AwaiVMGuestGPUDriveTests.binary_path = binary

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(AwaiVMGuestGPUDriveTests)
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
