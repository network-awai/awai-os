#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4098: run the arm64 Awai OS disk headless on an Apple silicon Mac (QEMU, HVF, UEFI).

Run by the build-ops Action `vm-arm64-run`. DIR holds one VM: a copy-on-write layer over the built system disk
(vda), the user data disk (vdb), the UEFI variables, the serial log and the QMP socket. The built disk is only read.

  start DIR --system IMG [--memory MIB] [--cpus N] [--data-gib N]   first start makes the disks; later starts reuse them
  do DIR STEPS       JSON list: ["wait", s] ["shot", name] ["tap", x, y] ["swipe", x1, y1, x2, y2] ["key", "ret"]
                     ["text", "abc"] ["serial", regex, s] (wait for a new line of the serial log) ["forward", host, guest]
  status DIR         process, CPU time and resident memory
  stop DIR           ACPI power button, then waits; refuses to kill a VM that does not stop
  cut DIR            ends QEMU at once, as a power cut (the interrupted-update test)
"""

import argparse
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import time

FIRMWARE = Path("/opt/homebrew/share/qemu/edk2-aarch64-code.fd")
WIDTH, HEIGHT = 1920, 1080
KEYS = {" ": "spc", "\n": "ret", "-": "minus", ".": "dot", "/": "slash", ",": "comma", "=": "equal", ";": "semicolon"}


class Qmp:
    def __init__(self, directory):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(60)
        cwd = os.getcwd()
        os.chdir(directory)  # a socket path is limited to 104 bytes
        try:
            self.sock.connect("qmp")
        finally:
            os.chdir(cwd)
        self.file = self.sock.makefile("rw")
        self.file.readline()
        self("qmp_capabilities")

    def __call__(self, command, **arguments):
        self.file.write(json.dumps({"execute": command, "arguments": arguments}) + "\n")
        self.file.flush()
        while True:
            reply = json.loads(self.file.readline() or '{"error": "QEMU closed the connection"}')
            if "error" in reply:
                raise RuntimeError(f"{command}: {reply['error']}")
            if "return" in reply:
                return reply["return"]

    def events(self, *events):
        self("input-send-event", events=list(events))

    def move(self, x, y):
        self.events(*({"type": "abs", "data": {"axis": axis, "value": value * 32767 // size}} for axis, value, size in (("x", x, WIDTH), ("y", y, HEIGHT))))

    def button(self, down):
        self.events({"type": "btn", "data": {"down": down, "button": "left"}})

    def key(self, *codes):
        for down in (True, False):
            for code in codes if down else reversed(codes):
                self.events({"type": "key", "data": {"down": down, "key": {"type": "qcode", "data": code}}})
                time.sleep(0.04)


def pid_of(directory):
    try:
        pid = int((directory / "pid").read_text())
        command = subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True).stdout
        return pid if "qemu-system-aarch64" in command and "awai-vm-arm64" in command else None
    except (OSError, ValueError):
        return None


def start(directory, system, memory, cpus, data_gib):
    if pid_of(directory):
        raise RuntimeError("this VM is already running")
    directory.mkdir(parents=True, exist_ok=True)
    vda, vdb, variables = directory / "vda.qcow2", directory / "vdb.qcow2", directory / "vars.fd"
    if not vda.exists():
        subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", "-F", "raw", "-b", str(system.resolve()), str(vda)], check=True)
    if not vdb.exists():
        subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", str(vdb), f"{data_gib}G"], check=True)
    if not variables.exists():
        with variables.open("wb") as out:
            out.truncate(FIRMWARE.stat().st_size)
    (directory / "qmp").unlink(missing_ok=True)
    offset = (directory / "serial.log").stat().st_size if (directory / "serial.log").exists() else 0
    disk = "if=none,format=qcow2,discard=unmap,cache=writeback"
    argv = [
        "qemu-system-aarch64", "-name", "awai-vm-arm64", "-machine", "virt,gic-version=3", "-accel", "hvf", "-cpu", "host",
        "-smp", str(cpus), "-m", str(memory), "-nodefaults", "-no-user-config", "-display", "none",
        "-drive", f"if=pflash,format=raw,readonly=on,file={FIRMWARE}", "-drive", "if=pflash,format=raw,file=vars.fd",
        "-drive", f"{disk},id=vda,file=vda.qcow2", "-device", "virtio-blk-pci,drive=vda,bootindex=0",
        "-drive", f"{disk},id=vdb,file=vdb.qcow2", "-device", "virtio-blk-pci,drive=vdb",
        "-device", f"virtio-gpu-pci,xres={WIDTH},yres={HEIGHT}", "-device", "virtio-tablet-pci", "-device", "virtio-keyboard-pci",
        "-netdev", "user,id=net0", "-device", "virtio-net-pci,netdev=net0", "-device", "virtio-rng-pci",
        "-chardev", "file,id=serial,path=serial.log,append=on", "-serial", "chardev:serial",
        "-qmp", "unix:qmp,server=on,wait=off", "-pidfile", "pid", "-daemonize",
    ]
    subprocess.run(argv, cwd=directory, check=True)
    return {"pid": pid_of(directory), "serialOffset": offset, "memoryMiB": memory, "cpus": cpus}


def wait_serial(directory, pattern, seconds, offset):
    deadline = time.time() + seconds
    while time.time() < deadline:
        with (directory / "serial.log").open("rb") as log:
            log.seek(offset)
            found = re.search(pattern, log.read().decode("utf-8", "replace"))
        if found:
            return found.group(0)[:300]
        if not pid_of(directory):
            raise RuntimeError("the VM ended")
        time.sleep(1)
    raise RuntimeError(f"not on the serial console within {seconds} s: {pattern}")


def do(directory, steps):
    qmp, done = Qmp(directory), []
    offset = (directory / "serial.log").stat().st_size
    for name, *args in steps:
        if name == "wait":
            time.sleep(min(float(args[0]), 600))
        elif name == "shot":
            if not re.fullmatch(r"[A-Za-z0-9._-]{1,60}", args[0]):
                raise ValueError("invalid shot name")
            (directory / "shots").mkdir(exist_ok=True)
            target = directory / "shots" / f"{args[0]}.png"
            qmp("screendump", filename=str(target), format="png")
            done.append(str(target))
        elif name == "tap":
            qmp.move(*args); time.sleep(0.05); qmp.button(True); time.sleep(0.08); qmp.button(False)
        elif name == "swipe":
            x1, y1, x2, y2 = args
            qmp.move(x1, y1); qmp.button(True)
            for i in range(1, 21):
                qmp.move(x1 + (x2 - x1) * i // 20, y1 + (y2 - y1) * i // 20); time.sleep(0.015)
            qmp.button(False)
        elif name == "key":
            qmp.key(*args[0].split("+"))
        elif name == "text":
            for char in args[0]:
                code = KEYS.get(char, char.lower())
                qmp.key(*(["shift", code] if char.isupper() else [code]))
        elif name == "serial":
            done.append(wait_serial(directory, args[0], float(args[1]), offset))
        elif name == "forward":
            # Loopback only: nothing outside this Mac reaches the VM.
            done.append(qmp("human-monitor-command", **{"command-line": f"hostfwd_add net0 tcp:127.0.0.1:{int(args[0])}-:{int(args[1])}"}))
        else:
            raise ValueError(f"unknown step {name}")
    return {"done": done}


def status(directory):
    pid = pid_of(directory)
    if not pid:
        return {"running": False}
    elapsed, cpu, rss = subprocess.run(["ps", "-o", "etime=,time=,rss=", "-p", str(pid)], capture_output=True, text=True).stdout.split()
    return {"running": True, "pid": pid, "elapsed": elapsed, "cpuTime": cpu, "residentMiB": int(rss) >> 10}


def wait_end(directory, seconds):
    for _ in range(int(seconds * 2)):
        if not pid_of(directory):
            return
        time.sleep(0.5)
    raise RuntimeError(f"the VM is still running after {seconds} s")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("start", "do", "status", "stop", "cut"))
    parser.add_argument("directory", type=Path)
    parser.add_argument("steps", nargs="?", default="[]")
    parser.add_argument("--system", type=Path)
    parser.add_argument("--memory", type=int, default=4096)
    parser.add_argument("--cpus", type=int, default=4)
    parser.add_argument("--data-gib", type=int, default=32)
    args = parser.parse_args()
    directory = args.directory
    try:
        if args.command == "start":
            if not args.system or not args.system.is_file():
                raise ValueError("--system IMG is required")
            result = start(directory, args.system, args.memory, args.cpus, args.data_gib)
        elif args.command == "do":
            result = do(directory, json.loads(args.steps))
        elif args.command == "status":
            result = status(directory)
        else:
            Qmp(directory)("system_powerdown" if args.command == "stop" else "quit")
            wait_end(directory, 180 if args.command == "stop" else 20)
            result = {"running": False}
        print(json.dumps({"ok": True, **result}))
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    sys.exit(main())
