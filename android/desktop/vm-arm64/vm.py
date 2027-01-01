#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4098: run the arm64 Awai OS disk headless on an Apple silicon Mac (QEMU, HVF, UEFI).

Run by the build-ops Action `vm-arm64-run`. DIR holds one VM: a copy-on-write layer over the built disk, the UEFI
variables, the state of its own TPM, the serial log and the QMP socket. The built disk and the firmware are only read.
Secure Boot is on: the firmware is a Secure Boot build of AAVMF, and its variables trust the test certificate only.

  start DIR --system IMG --firmware CODE.fd --variables VARS.fd [--memory MIB] [--cpus N]
                     the first start makes the VM; later starts reuse it
  do DIR STEPS       JSON list: ["wait", s] ["shot", name] ["tap", x, y] ["swipe", x1, y1, x2, y2] ["key", "ret"]
                     ["text", "abc"] ["serial", regex, s] (wait for a new line of the serial log) ["forward", host, guest]
                     ["pair", pairing port, connect port, "code"] as shown on this VM's Agent access screen, then
                     ["adb", "shell", "getprop"] on this VM only (output in DIR/adb.log)
                     ["picture", "/sdcard/Pictures/awai-colours.png"] puts a picture with red, green and blue areas there
                     ["colours", name] compares this VM's screen, read from outside, with a picture taken inside; the command
                     fails when red and blue are swapped (AWAI-4861). ["colours", name, "moving"] for a video
                     ["esc"] fails when the keyboard table of this VM does not make ESCAPE of the Esc key (AWAI-5170).
                     ["esc", "twice"] also presses it twice on the Agent access screen and fails when adb still answers
  status DIR         process, CPU time and resident memory
  stop DIR           ACPI power button, then waits; refuses to kill a VM that does not stop
  cut DIR            ends QEMU at once, as a power cut (the interrupted-update test)
"""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import socket
import struct
import subprocess
import sys
import time
import zlib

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


def start_tpm(directory):
    """swtpm ends by itself when QEMU closes the connection; its state stays in DIR/tpm."""
    (directory / "tpm").mkdir(exist_ok=True)
    (directory / "tpm.sock").unlink(missing_ok=True)
    subprocess.run(["swtpm", "socket", "--tpm2", "--tpmstate", "dir=tpm", "--ctrl", "type=unixio,path=tpm.sock", "--terminate",
                    "--pid", "file=tpm.pid", "--daemon"], cwd=directory, check=True)


def start(directory, system, firmware, variables, memory, cpus):
    if pid_of(directory):
        raise RuntimeError("this VM is already running")
    directory.mkdir(parents=True, exist_ok=True)
    disk, code, own = directory / "disk.qcow2", directory / "code.fd", directory / "vars.fd"
    if not disk.exists():
        if not (system and firmware and variables):
            raise ValueError("the first start needs --system, --firmware and --variables")
        subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", "-F", "raw", "-b", str(system.resolve()), str(disk)], check=True)
        shutil.copyfile(firmware, code)
        shutil.copyfile(variables, own)
    (directory / "qmp").unlink(missing_ok=True)
    (directory / "adb-port").unlink(missing_ok=True)  # the forward ended with the last QEMU
    offset = (directory / "serial.log").stat().st_size if (directory / "serial.log").exists() else 0
    start_tpm(directory)
    argv = [
        "qemu-system-aarch64", "-name", "awai-vm-arm64", "-machine", "virt,gic-version=3,acpi=off", "-accel", "hvf", "-cpu", "host",
        "-smp", str(cpus), "-m", str(memory), "-nodefaults", "-no-user-config", "-display", "none",
        "-drive", "if=pflash,format=raw,readonly=on,file=code.fd", "-drive", "if=pflash,format=raw,file=vars.fd",
        # One NVMe namespace, as in the PC: first-stage init ties the slot state and userdata to the boot disk's namespace.
        "-drive", "if=none,format=qcow2,discard=unmap,detect-zeroes=unmap,cache=writeback,id=disk,file=disk.qcow2",
        "-device", "nvme,id=awai,serial=AWAI-VM-ARM64,bootindex=1", "-device", "nvme-ns,drive=disk,bus=awai,nsid=1",
        # ppi=off: that 4 KiB memory block cannot be mapped with the 16 KiB pages of HVF, and nothing here uses it.
        "-chardev", "socket,id=tpm,path=tpm.sock", "-tpmdev", "emulator,id=tpm0,chardev=tpm", "-device", "tpm-tis-device,tpmdev=tpm0,ppi=off",
        # The OS reads the display only at this PCI address (VM_GPU of the arm64 build candidate).
        "-device", f"virtio-gpu-pci,bus=pcie.0,addr=0x2,xres={WIDTH},yres={HEIGHT}", "-device", "virtio-tablet-pci", "-device", "virtio-keyboard-pci",
        "-netdev", "user,id=net0", "-device", "virtio-net-pci,netdev=net0,romfile=", "-device", "virtio-rng-pci",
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


def forward(qmp, host, guest):
    # Loopback only: nothing outside this Mac reaches the VM.
    qmp("human-monitor-command", **{"command-line": f"hostfwd_remove net0 tcp:127.0.0.1:{int(host)}"})
    refused = qmp("human-monitor-command", **{"command-line": f"hostfwd_add net0 tcp:127.0.0.1:{int(host)}-:{int(guest)}"})
    if refused.strip():
        raise RuntimeError(refused.strip())


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def serial_of(directory):
    """Every VM has its own port, so that a step never reaches another VM on this Mac."""
    port = directory / "adb-port"
    if not port.exists():
        raise ValueError("this VM is not paired yet")
    return f"127.0.0.1:{int(port.read_text())}"


def adb(*argv):
    ran = subprocess.run(["adb", *map(str, argv)], capture_output=True, text=True, timeout=1800, stdin=subprocess.DEVNULL)
    return (ran.stdout + ran.stderr).strip()


def pair(directory, qmp, pairing, connect, code):
    if not re.fullmatch(r"\d{6}", code):
        raise ValueError("the pairing code has six digits")
    pair_port = free_port()
    forward(qmp, pair_port, pairing)
    port = free_port()
    forward(qmp, port, connect)
    (directory / "adb-port").write_text(str(port))
    serial = serial_of(directory)
    answers = [adb("pair", f"127.0.0.1:{pair_port}", code)]
    for _ in range(10):  # adbd needs a moment to take the new key
        answers.append(adb("connect", serial))
        if adb("-s", serial, "get-state") == "device":
            return "paired"
        time.sleep(1)
    raise RuntimeError(f"adb did not connect: {answers}")


def colour_picture(width=1920, height=1080):
    """A PNG of eight upright bars: red, green, blue, yellow, cyan, magenta, white, grey."""
    bars = [(224, 32, 32), (32, 192, 32), (32, 32, 224), (224, 208, 32), (32, 208, 208), (208, 32, 208), (240, 240, 240), (128, 128, 128)]
    row = b"\0" + b"".join(bytes(bars[x * len(bars) // width]) for x in range(width))
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b""))


def read_ppm(data):
    found = re.match(rb"P6\s+(\d+)\s+(\d+)\s+255\s", data)
    if not found:
        raise RuntimeError("QEMU gave no picture")
    return int(found[1]), int(found[2]), data[found.end():], 3


def read_screencap(data):
    """`screencap` without -p: width, height, format 1 (RGBA_8888), colour space, then the pixels."""
    width, height, kind = struct.unpack_from("<III", data)
    if kind != 1 or len(data) != 16 + width * height * 4:
        raise RuntimeError("unexpected picture from inside the VM")
    return width, height, data[16:], 4


def compare_colours(outside, inside, moving=False, near=4):
    """Counts the pixels whose red and blue differ clearly: `same` within NEAR on every channel, `swapped` closer to the other order."""
    (width, height, a, step_a), (width_b, height_b, b, step_b) = outside, inside
    if (width, height) != (width_b, height_b):
        raise RuntimeError("the two pictures have different sizes")
    coloured = same = swapped = looked = 0
    for y in range(0, height, 3):
        for x in range(0, width, 3):
            i, j = (y * width + x) * step_a, (y * width + x) * step_b
            (r, g, u), (p, q, v) = a[i:i + 3], b[j:j + 3]
            looked += 1
            if abs(p - v) < 24:
                continue
            coloured += 1
            same += abs(r - p) <= near and abs(g - q) <= near and abs(u - v) <= near
            swapped += abs(r - v) + abs(u - p) < abs(r - p) + abs(u - v)
    result = {"looked": looked, "coloured": coloured, "same": same, "swapped": swapped}
    # One pixel in a thousand is enough colour to judge. A clock or a cursor may change between the two pictures, a video changes everywhere.
    result["ok"] = coloured * 1000 >= looked and swapped * 200 <= coloured * (20 if moving else 1) and (moving or same * 100 >= coloured * 99)
    return result


def colours(directory, qmp, name, moving=False):
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,60}", name):
        raise ValueError("invalid shot name")
    (directory / "shots").mkdir(exist_ok=True)
    target = directory / "shots" / f"{name}.ppm"
    qmp("screendump", filename=str(target))
    inside = subprocess.run(["adb", "-s", serial_of(directory), "exec-out", "screencap"], capture_output=True, timeout=60, check=True).stdout
    result = compare_colours(read_ppm(target.read_bytes()), read_screencap(inside), moving)
    target.unlink()
    with (directory / "colours.jsonl").open("a") as log:
        log.write(json.dumps({"name": name, **({"moving": True} if moving else {}), **result}) + "\n")
    if not result["ok"]:
        raise RuntimeError(f"colours {name}: {json.dumps(result)}")
    return f"colours {name}: {json.dumps(result)}"


def esc_key(table):
    """What a keyboard table makes of the Esc key (scan code 1)."""
    found = re.findall(r"(?m)^key\s+1\s+(\S+)", table)
    return found[0] if len(found) == 1 else None


def esc(directory, qmp, twice=False):
    device = ["adb", "-s", serial_of(directory), "shell"]
    shell = lambda command: subprocess.run([*device, command], capture_output=True, text=True, timeout=20)
    # The first of these files is the one Android takes.
    table = shell("for d in odm vendor system; do f=/$d/usr/keylayout/Generic.kl; [ -e $f ] && cat $f && break; done").stdout
    if esc_key(table) != "ESCAPE":
        raise RuntimeError(f"the Esc key is {esc_key(table)}, not ESCAPE")
    if not twice:
        return "esc: ESCAPE"
    shell("am start -W -n network.awai.agentaccess/.AgentAccessActivity")
    time.sleep(2)
    if shell("echo here").stdout.strip() != "here":
        raise RuntimeError("esc twice: adb did not answer before the key")
    qmp.key("esc")
    time.sleep(0.15)
    qmp.key("esc")
    time.sleep(4)
    try:
        answered = shell("echo here").stdout.strip() == "here"
    except subprocess.TimeoutExpired:
        answered = False
    if answered:
        raise RuntimeError("esc twice: adb still answers, the access did not end")
    return "esc: ESCAPE, and twice ends the access"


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
            forward(qmp, *args)
        elif name == "pair":
            done.append(pair(directory, qmp, *args))
        elif name == "picture":
            source = directory / "colours.png"
            source.write_bytes(colour_picture())
            done.append(adb("-s", serial_of(directory), "push", str(source), args[0])[-200:])
        elif name == "colours":
            done.append(colours(directory, qmp, args[0], args[1:] == ["moving"]))
        elif name == "esc":
            done.append(esc(directory, qmp, args == ["twice"]))
        elif name == "adb":
            output = adb("-s", serial_of(directory), *args)
            with (directory / "adb.log").open("a") as log:
                log.write(f"$ {' '.join(map(str, args))}\n{output}\n")
            done.append(output[-300:])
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
    for name in ("system", "firmware", "variables"):
        parser.add_argument(f"--{name}", type=Path)
    parser.add_argument("--memory", type=int, default=4096)
    parser.add_argument("--cpus", type=int, default=4)
    args = parser.parse_args()
    directory = args.directory
    try:
        if args.command == "start":
            result = start(directory, args.system, args.firmware, args.variables, args.memory, args.cpus)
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
