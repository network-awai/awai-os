#!/usr/bin/env python3
"""Verify a source-built Awai ARM64 AVD and measure macOS startup memory."""

import argparse
import csv
import ctypes
import json
import os
from pathlib import Path
import platform
import re
import socket
import subprocess
import threading
import time
import uuid


PRODUCT = "lineage_sdk_awai_arm64"
WIZARD = "org.lineageos.setupwizard"
HOME = "network.awai.home"
STORE = "network.awai.store"


class RUsage(ctypes.Structure):
    # rusage_info_v0 from the macOS SDK's sys/resource.h.
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [
        (name, ctypes.c_uint64) for name in (
            "user_time", "system_time", "pkg_idle_wakeups", "interrupt_wakeups",
            "pageins", "wired", "resident", "physical_footprint", "start", "exit",
        )
    ]


def memory_samples(pid, start, samples, stopped):
    proc = ctypes.CDLL("/usr/lib/libproc.dylib").proc_pid_rusage
    proc.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.POINTER(RUsage))
    proc.restype = ctypes.c_int
    while not stopped.is_set():
        usage = RUsage()
        if proc(pid, 0, ctypes.byref(usage)) == 0:
            samples.append((time.monotonic() - start, usage.resident, usage.physical_footprint))
        stopped.wait(0.25)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def validate_image(path):
    properties = dict(
        line.strip().split("=", 1)
        for line in (path / "source.properties").read_text().splitlines()
        if line and not line.startswith("#") and "=" in line
    )
    require(properties.get("SystemImage.TagId") == "awai", "Expected the Awai system image.")
    require(properties.get("SystemImage.Abi") == "arm64-v8a", "Expected an ARM64 image.")
    for name in ("system.img", "vendor.img", "ramdisk.img", "kernel-ranchu", "build.prop"):
        require((path / name).is_file() and (path / name).stat().st_size > 0, f"Missing {name}.")
    return int(properties["AndroidVersion.ApiLevel"])


def until(check, description, timeout=180):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            value = check()
            if value:
                return value
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(0.5)
    raise RuntimeError(f"Timed out waiting for {description}.")


def boot_report(samples, boot_s):
    require(boot_s is not None and samples, "No startup memory samples were captured.")
    before = [row for row in samples if row[0] <= boot_s]
    after = [row for row in samples if boot_s <= row[0] <= boot_s + 30]
    require(before and after, "Samples did not cover the startup window.")
    at_boot = min(samples, key=lambda row: abs(row[0] - boot_s))
    at_30s = min(samples, key=lambda row: abs(row[0] - boot_s - 30))

    def mib(resident, footprint):
        return {
            "rss_mib": round(resident / 2**20, 1),
            "physical_footprint_mib": round(footprint / 2**20, 1),
        }

    return {
        "boot_completed_s": round(boot_s, 2),
        "at_boot": mib(*at_boot[1:]),
        "30s_after_boot": mib(*at_30s[1:]),
        "peak_through_30s_after_boot": mib(
            max(row[1] for row in before + after), max(row[2] for row in before + after)
        ),
    }


def verify(args):
    require(platform.system() == "Darwin" and platform.machine() == "arm64",
            "Run this on an Apple Silicon Mac.")
    image = args.image.resolve(strict=True)
    api = validate_image(image)
    require(not any(character in str(image) for character in "\r\n"), "Invalid image path.")
    require(args.port % 2 == 0 and 5554 <= args.port <= 5584,
            "Use an even emulator console port from 5554 to 5584.")
    require(2048 <= args.ram_mib <= 8192, "Choose 2048–8192 MiB.")
    sdk = args.sdk.resolve()
    adb_bin = sdk / "platform-tools/adb"
    emulator = sdk / "emulator/emulator"
    serial = f"emulator-{args.port}"

    def adb(*command, binary=False):
        return subprocess.check_output(
            [adb_bin, "-s", serial, *command], text=not binary,
            stderr=subprocess.DEVNULL, timeout=10,
        )

    devices = subprocess.check_output([adb_bin, "devices"], text=True, timeout=10)
    require(not re.search(rf"^{serial}\s", devices, re.M), f"{serial} is already in use.")
    for port in (args.port, args.port + 1):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", port))

    out = args.output.resolve()
    out.mkdir(mode=0o700)
    avd_home = out / "avd"
    name = "Awai_Arm64_" + uuid.uuid4().hex[:8]
    avd = avd_home / f"{name}.avd"
    avd.mkdir(parents=True)
    (avd_home / f"{name}.ini").write_text(f"path={avd}\ntarget=android-{api}\n")
    (avd / "config.ini").write_text(
        "abi.type=arm64-v8a\nhw.cpu.arch=arm64\nhw.cpu.ncore=4\n"
        f"hw.ramSize={args.ram_mib}\nhw.lcd.width=1440\nhw.lcd.height=900\nhw.lcd.density=160\n"
        "hw.keyboard=yes\nhw.gpu.enabled=yes\ndisk.dataPartition.size=6442450944\n"
        f"image.sysdir.1={image}/\ntag.id=awai\nPlayStore.enabled=false\n"
    )
    env = dict(os.environ, ANDROID_AVD_HOME=str(avd_home))
    args_emu = [emulator, "-avd", name, "-port", str(args.port), "-no-snapshot",
                "-no-audio", "-accel", "on", "-gpu", "swiftshader_indirect"]
    report = {"status": "incomplete", "product": PRODUCT, "api": api,
              "macos": platform.mac_ver()[0], "resolution": "1440x900", "gpu": "swiftshader_indirect"}
    samples = []
    stopped = threading.Event()
    boot_s = None
    start = time.monotonic()

    def current_package():
        activities = adb("shell", "dumpsys", "activity", "activities")
        match = re.search(
            r"(?:topResumedActivity|mResumedActivity)[:=].*?\bu\d+ ([\w.]+)/", activities
        )
        return match.group(1) if match else ""

    def setup_state():
        return [adb("shell", "settings", "get", group, key).strip() for group, key in (
            ("global", "device_provisioned"), ("secure", "user_setup_complete"),
        )]

    def font_scale():
        return adb("shell", "settings", "get", "system", "font_scale").strip()

    def screenshot(name):
        data = adb("exec-out", "screencap", "-p", binary=True)
        require(data.startswith(b"\x89PNG\r\n\x1a\n"), "Screenshot capture failed.")
        (out / name).write_bytes(data)

    def wait_boot():
        def boot_completed():
            require(process.poll() is None, "Emulator exited before Android booted. See emulator.log.")
            return adb("shell", "getprop", "sys.boot_completed").strip() == "1"

        until(boot_completed, "Android boot")

    def home_is_default():
        resolved = adb("shell", "cmd", "package", "resolve-activity", "--brief",
                       "-a", "android.intent.action.MAIN", "-c", "android.intent.category.HOME")
        return any(line.startswith(HOME + "/") for line in resolved.splitlines())

    with (out / "emulator.log").open("w") as log:
        process = subprocess.Popen(args_emu, env=env, stdout=log, stderr=log)
        sampler = threading.Thread(target=memory_samples, args=(process.pid, start, samples, stopped))
        sampler.start()
        try:
            wait_boot()
            boot_s = time.monotonic() - start
            require(adb("emu", "avd", "name").splitlines()[0] == name,
                    "ADB attached to an unexpected emulator.")
            require(adb("shell", "getprop", "ro.product.name").strip() == PRODUCT,
                    "The running image is not the Awai AVD product.")
            require(adb("shell", "getprop", "ro.product.cpu.abi").strip() == "arm64-v8a",
                    "The running image is not ARM64.")
            report["fingerprint"] = adb("shell", "getprop", "ro.build.fingerprint").strip()
            effective = (avd / "hardware-qemu.ini").read_text()
            ram = re.search(r"^hw\.ramSize\s*=\s*(\d+)\s*$", effective, re.M)
            require(ram is not None, "Cannot verify the guest RAM assignment.")
            report["guest_ram_mib"] = int(ram.group(1))
            report["guest_meminfo"] = adb(
                "shell", 'grep -E "^(MemTotal|MemAvailable):" /proc/meminfo'
            ).splitlines()
            for package in (WIZARD, HOME, STORE):
                path = adb("shell", "pm", "path", package).strip()
                require(path.startswith(("package:/system/", "package:/system_ext/",
                                         "package:/product/")), f"{package} is not preinstalled.")
            require(all(value in ("0", "null") for value in setup_state()),
                    "Setup was already started on the fresh AVD.")
            until(lambda: current_package() == WIZARD, "SetupWizard in the foreground", 60)
            screenshot("01-setup.png")
            # Leave the guest untouched until the startup sample window has elapsed.
            time.sleep(max(0, start + boot_s + 30.5 - time.monotonic()))
            stopped.set()
            report["memory"] = boot_report(samples, boot_s)

            initial_font = font_scale()
            input("Complete setup in the emulator until Awai Home is visible, then press Enter here. ")
            require(setup_state() == ["1", "1"], "Android setup did not complete.")
            require(current_package() == HOME and home_is_default(), "Awai Home is not the default Home.")
            screenshot("02-home.png")
            input("Change Android's font size in Settings, return to Awai Home, then press Enter here. ")
            selected_font = font_scale()
            require(current_package() == HOME and selected_font not in (initial_font, "", "null"),
                    "Return to Awai Home with a changed font size.")
            input("Open Store from Awai Home, then press Enter here. ")
            require(current_package() == STORE, "Awai Store is not in the foreground.")
            screenshot("03-store.png")

            old_boot = adb("shell", "cat", "/proc/sys/kernel/random/boot_id").strip()
            adb("reboot")
            until(lambda: (new_boot := adb("shell", "cat", "/proc/sys/kernel/random/boot_id").strip())
                  and new_boot != old_boot, "a new Android boot ID")
            wait_boot()
            require(setup_state() == ["1", "1"] and home_is_default(),
                    "Setup or the default Home was lost after reboot.")
            require(font_scale() == selected_font, "The changed font size was lost after reboot.")
            input("Unlock the emulator if prompted and show Awai Home, then press Enter here. ")
            require(current_package() == HOME, "Awai Home did not return after reboot.")
            screenshot("04-reboot-home.png")
            report.update(status="passed", font_scale_before=initial_font,
                          font_scale_after_reboot=selected_font)
        except (OSError, RuntimeError, subprocess.SubprocessError) as error:
            report["error"] = str(error)
            raise
        finally:
            stopped.set()
            sampler.join()
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            with (out / "memory.csv").open("w", newline="") as csvfile:
                writer = csv.writer(csvfile)
                writer.writerow(("seconds", "rss_bytes", "physical_footprint_bytes"))
                writer.writerows(samples)
            (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path, help="Extracted Awai AVD image directory")
    parser.add_argument("output", type=Path, help="New experiment directory (including AVD state)")
    parser.add_argument("--sdk", type=Path, default=Path.home() / "Library/Android/sdk")
    parser.add_argument("--port", type=int, default=5578)
    parser.add_argument("--ram-mib", type=int, default=3072)
    try:
        verify(parser.parse_args())
    except (OSError, EOFError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
