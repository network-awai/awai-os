#!/usr/bin/env python3
"""Export a local Awai VM resource snapshot. Sends no traffic or device identity."""

import argparse
import datetime
import json
from pathlib import Path
import platform
import re
import shutil
import subprocess
import time


GIB = 2 ** 30


def command(*args):
    return subprocess.check_output(args, text=True, timeout=20)


def interface_bytes(interface):
    for line in command("netstat", "-ibn", "-I", interface).splitlines():
        columns = line.split()
        if len(columns) >= 10 and columns[0].rstrip("*") == interface and columns[2].startswith("<Link#"):
            return int(columns[-5]), int(columns[-2])
    return None


def traffic_sample(seconds):
    route = subprocess.run(["route", "-n", "get", "default"], capture_output=True, text=True, timeout=10)
    default = re.search(r"^\s*interface:\s+(\w+)$", route.stdout, re.M)
    if default is None:
        return None
    interface = default[1]
    before = interface_bytes(interface)
    started = time.monotonic()
    time.sleep(seconds)
    after = interface_bytes(interface)
    if before is None or after is None or any(a < b for a, b in zip(after, before)):
        return None
    elapsed = time.monotonic() - started
    rx, tx = (round((a - b) * 8 / elapsed / 1e6, 3) for a, b in zip(after, before))
    return {"sampleSeconds": round(elapsed, 2), "observedRxMbps": rx, "observedTxMbps": tx,
            "sustainedUploadMbps": None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("instance", type=Path, help="Awai OS.vm instance folder")
    parser.add_argument("--sample-seconds", type=int, default=5)
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        parser.error("Apple Silicon macOS is required.")
    if not 1 <= args.sample_seconds <= 30:
        parser.error("Sample duration must be between 1 and 30 seconds.")

    folder = args.instance.resolve(strict=True)
    identity = json.loads((folder / "instance.json").read_text())
    if not re.fullmatch(r"Awai_[A-F0-9]{32}", identity.get("name", "")):
        parser.error("Expected a managed Awai VM instance.")
    avd = folder / (identity["name"] + ".avd")
    effective = avd / "hardware-qemu.ini"
    config = effective if effective.is_file() else avd / "config.ini"
    hardware = dict(tuple(part.strip() for part in line.split("=", 1))
                    for line in config.read_text().splitlines() if "=" in line)
    cores = int(command("sysctl", "-n", "hw.logicalcpu"))
    ram = int(command("sysctl", "-n", "hw.memsize")) / GIB
    free = round(shutil.disk_usage(folder).free / GIB, 2)
    gpu = json.loads(command("system_profiler", "SPDisplaysDataType", "-json"))
    gpu_models = [
        {key: entry.get(value) for key, value in
         (("model", "sppci_model"), ("cores", "sppci_cores"), ("metal", "spdisplays_mtlgpufamilysupport"))}
        for entry in gpu["SPDisplaysDataType"]
    ]
    usage = traffic_sample(args.sample_seconds)
    vcpu = int(hardware["hw.cpu.ncore"])
    guest_ram = int(hardware["hw.ramSize"]) / 1024
    result = {
        "schema": "awai.vm.measurement.v1",
        "sampledAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "environment": "sdk-qa" if identity.get("fixture") else "awai-arm64",
        "host": {"cpu": cores, "ramGiB": ram, "freeDiskGiB": free, "gpu": gpu_models, "network": usage},
        "vm": {"cpu": vcpu, "ramGiB": guest_ram, "diskGiB": identity["diskGiB"],
               "renderer": hardware.get("hw.gpu.mode"), "readFrom": config.name},
        "capacity": {"cpu": min(vcpu, cores), "ram": min(guest_ram, ram),
                     "disk": min(identity["diskGiB"], free), "gpu": 0, "outbound": 0},
        "capacityBasis": "VM ceilings for scenarios only. GPU compute, sustained upload and job eligibility are unqualified.",
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
