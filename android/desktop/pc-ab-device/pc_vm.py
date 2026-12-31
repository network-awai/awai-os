#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4953: use a PC image in a virtual PC on gad: screen, pointer, keyboard, ADB, restarts and updates.

Run by the build-ops Action `pc-vm-run`, started on gad, as it uses files and KVM there. DIR holds one VM, as with
vm-arm64/vm.py, whose step language and commands this program takes over. What is different: OVMF with Secure Boot and
a key made for this VM only, a disk that is written from a target-files archive, the graphics card at the one PCI address
the vendor policy knows, pictures over VNC, and no way out of the VM: its network ends at gad's loopback.

With `start --network recorded` the VM is in a network namespace with a false internet (vm_network_sink.py): every name has an
address, a TLS connection is read for its server name and closed, and only Android's connectivity check goes to its real host.
So the image believes that it is online, and DIR/net.jsonl has every name and address that it asked for.
`--network linking` is the same, and carries relay.awai.network too: a device can be linked to an account, and nothing else gets out.
`--clock 2027-02-01T03:00:00` starts the VM at that time (UTC).

  disk DIR --base FACTORY.raw --target-files ZIP --sha256 DIGEST --loader UNSIGNED.efi --loader-sha256 DIGEST --tools HOST
                     makes DIR/disk.raw: the partitions and the empty user data of the factory image, both slots from the archive
  start | do | status | cut DIR [STEPS]             as in vm.py
  stop DIR           shuts Android down over ADB, then waits. The power button of this product only turns the screen off

A pass here is a pass in a VM. It says nothing about the TPM, the firmware, the graphics or the disk of a real PC.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
import zipfile
import zlib

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("awai_vm", HERE.parent / "vm-arm64/vm.py")
vm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vm)

AGENT = Path(pwd.getpwnam("gad").pw_dir, "github/workspaces/codex/awai-3064-mainline-real-build/.agent-output")
SWTPM = AGENT / "awai-3612-gbl-normal-backend.owgjkj2A/swtpm-deps/tools/usr"
ENROLL = AGENT / "awai-3612-boot-console.fcHG9kae/same-profile-vm/tooling/tool/usr"
OVMF = Path("/usr/share/OVMF")
OWNER = "1cb716c7-5bd2-4c57-893e-90c1432038ec"
NAME = "awai-pc-vm"
MIB = 1 << 20
ENV = {**os.environ, "PATH": f"{SWTPM}/bin:/usr/bin:/bin:/usr/sbin:/sbin", "LD_LIBRARY_PATH": f"{SWTPM}/lib/x86_64-linux-gnu:{SWTPM}/lib/x86_64-linux-gnu/swtpm"}
# The vendor policy labels the graphics card only at the 7735HS's own path 08.1/05:00.0; anywhere else SurfaceFlinger dies
# (AWAI-4332). Four root ports before it give the fifth one bus number 5.
PORTS = [("rp1", "0x2.0x0,multifunction=on"), ("rp2", "0x2.0x1"), ("rp3", "0x2.0x2"), ("rp4", "0x8.0x0,multifunction=on"), ("rp5", "0x8.0x1")]


CONNECTIVITY = "connectivitycheck.gstatic.com,www.google.com"  # as CONNECTIVITY_HOSTS in osdk/vm-network-step.mts
CARRIED = {"recorded": CONNECTIVITY, "linking": CONNECTIVITY + ",relay.awai.network"}


def namespace(directory):
    return "awai-pc-" + hashlib.sha256(str(directory).encode()).hexdigest()[:8]


def relay(directory, mode):
    """Outside the namespace: carries the hosts of the mode, and nothing else, to their real address. Ends with the VM."""
    path = directory / "relay.sock"
    path.unlink(missing_ok=True)
    listener = socket.socket(socket.AF_UNIX)
    listener.bind(str(path)); listener.listen(16); listener.settimeout(20)

    def pump(source, target):
        try:
            for data in iter(lambda: source.recv(65536), b""):
                target.sendall(data)
            target.shutdown(socket.SHUT_WR)
        except OSError:
            pass

    def one(client):
        try:
            name, _, rest = client.recv(65536).partition(b"\n")
            if name.decode("latin-1") in CARRIED[mode].split(","):
                with socket.create_connection((name.decode(), 443), timeout=10) as server:
                    server.settimeout(90); client.settimeout(90); server.sendall(rest)
                    threading.Thread(target=pump, args=(client, server), daemon=True).start()
                    pump(server, client)
        except OSError:
            pass
        finally:
            client.close()

    started = time.time()
    while pid_of(directory) or time.time() - started < 60:
        try:
            threading.Thread(target=one, args=(listener.accept()[0],), daemon=True).start()
        except TimeoutError:
            pass


def network(directory, mode):
    """The namespace, the false internet in it and the relay beside it. Returns how a program is started in there."""
    name = namespace(directory)
    close_network(directory)
    run("ip", "netns", "add", name)
    inside = ["ip", "netns", "exec", name]
    run(*inside, "ip", "link", "set", "lo", "up")
    run(*inside, "ip", "route", "add", "local", "0.0.0.0/0", "dev", "lo")
    log = open(directory / "net.log", "a")
    quiet = {"stdin": subprocess.DEVNULL, "stdout": log, "stderr": log, "start_new_session": True, "cwd": directory}
    subprocess.Popen([sys.executable, "-I", str(Path(__file__).resolve()), "relay", str(directory), "--network", mode], **quiet)
    sink = subprocess.Popen([*inside, sys.executable, "-I", str(HERE / "vm_network_sink.py"), str(directory / "net.jsonl"), str(directory / "relay.sock"), CARRIED[mode]], **quiet)
    (directory / "sink.pid").write_text(str(sink.pid))
    return inside


def close_network(directory):
    name, pid = namespace(directory), directory / "sink.pid"
    if pid.exists():
        try:
            if b"vm_network_sink.py" in Path(f"/proc/{int(pid.read_text())}/cmdline").read_bytes():
                os.kill(int(pid.read_text()), 15)
        except (OSError, ValueError):
            pass
        pid.unlink()
    if Path("/run/netns", name).exists():
        run("ip", "netns", "del", name)


def run(*argv, **options):
    done = subprocess.run([str(a) for a in argv], capture_output=True, text=True, **options)
    if done.returncode:
        raise RuntimeError(f"{Path(str(argv[0])).name}: {(done.stdout + done.stderr)[-800:]}")
    return done.stdout


def sha256(path):
    with open(path, "rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def partitions(disk):
    """name -> (first byte, bytes) from the GPT of a disk with 512-byte sectors."""
    with open(disk, "rb") as f:
        f.seek(512)
        header = f.read(92)
        if header[:8] != b"EFI PART":
            raise ValueError("the base has no GPT")
        start, count, size = struct.unpack_from("<QII", header, 72)
        f.seek(start * 512)
        table = f.read(count * size)
    found = {}
    for entry in (table[i * size:(i + 1) * size] for i in range(count)):
        if entry[:16] != bytes(16):
            first, last = struct.unpack_from("<QQ", entry, 32)
            found[entry[56:128].decode("utf-16-le").split("\0")[0]] = (first * 512, (last - first + 1) * 512)
    return found


def sparse(disk, offset, chunks):
    """Writes the chunks; a block of zeros becomes a hole, so that a super image of 12 GB takes the space of its data."""
    for chunk in chunks:
        if chunk.count(0) == len(chunk):
            subprocess.run(["fallocate", "-p", "-o", str(offset), "-l", str(len(chunk)), disk], check=True)
        else:
            with open(disk, "r+b") as f:
                f.seek(offset)
                f.write(chunk)
        offset += len(chunk)


def blocks(source):
    return iter(lambda: source.read(4 * MIB), b"")


def make_disk(directory, base, archive, digest, loader, loader_digest, tools):
    for path, expected in ((archive, digest), (loader, loader_digest)):
        if sha256(path) != expected:
            raise ValueError(f"SHA-256 differs: {path}")
    directory.mkdir(parents=True)
    disk, tmp = directory / "disk.raw", directory / "tmp"
    tmp.mkdir()
    run("cp", "--sparse=always", base, disk)
    places = partitions(disk)
    run(tools / "bin/build_super_image", archive, tmp / "super.img", env={**os.environ, "PATH": f"{tools}/bin:/usr/bin:/bin", "LD_LIBRARY_PATH": f"{tools}/lib64", "TMPDIR": str(tmp)})
    with zipfile.ZipFile(archive) as z:
        writes = [("super", open(tmp / "super.img", "rb"))] + [(f"{n}_{s}", z.open(f"IMAGES/{n}.img")) for n in ("boot", "vendor_boot", "vbmeta") for s in "ab"]
        for name, source in writes:
            with source:
                sparse(disk, places[name][0], blocks(source))
    # A key for this VM alone: it signs the loader, and only this VM's firmware trusts it.
    key, certificate, signed, esp = tmp / "key.pem", directory / "vm-db.pem", tmp / "loader.efi", tmp / "esp.img"
    run("openssl", "req", "-new", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "7", "-subj", "/CN=pc-vm throw-away/", "-keyout", key, "-out", certificate)
    run("sbsign", "--key", key, "--cert", certificate, "--output", signed, loader)
    run(ENROLL / "bin/virt-fw-vars", "--input", OVMF / "OVMF_VARS_4M.fd", "--output", directory / "vars.fd", "--set-pk", OWNER, certificate, "--add-kek", OWNER, certificate, "--add-db", OWNER, certificate, "--secure-boot",
        env={**os.environ, "PYTHONPATH": str(ENROLL / "lib/python3/dist-packages")})
    first, size = places[next(n for n in places if n.lower() in ("esp", "efi", "awai_esp", "efi system partition"))]
    mounted = tmp / "esp"
    mounted.mkdir()
    run("mount", "-o", f"loop,offset={first},sizelimit={size}", disk, mounted)
    try:
        for name in ("BOOTX64.EFI", "AWAI-NVME-V4.EFI"):
            if not (mounted / "EFI/BOOT" / name).exists():
                raise ValueError(f"the base has no {name}")
            shutil.copyfile(signed, mounted / "EFI/BOOT" / name)
    finally:
        run("umount", mounted)
    shutil.rmtree(tmp)
    return {"disk": str(disk), "bytesOnDisk": disk.stat().st_blocks * 512, "targetFilesSha256": digest, "loaderSha256": loader_digest}


def pid_of(directory):
    try:
        pid = int((directory / "pid").read_text())
        command = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
        return pid if b"qemu-system-x86_64" in command[0] and NAME.encode() in command else None
    except (OSError, ValueError):
        return None


def start(directory, memory, cpus, mode="none", clock=None):
    if pid_of(directory):
        raise RuntimeError("this VM is already running")
    for name in ("qmp", "vnc", "tpm.sock", "adb-port"):
        (directory / name).unlink(missing_ok=True)
    (directory / "tpm").mkdir(exist_ok=True)
    log = directory / "serial.log"
    offset = log.stat().st_size if log.exists() else 0
    subprocess.run(["swtpm", "socket", "--tpm2", "--tpmstate", "dir=tpm", "--ctrl", "type=unixio,path=tpm.sock", "--terminate", "--pid", "file=tpm.pid", "--daemon"], cwd=directory, env=ENV, check=True)
    devices = [v for i, (name, address) in enumerate(PORTS) for v in ("-device", f"pcie-root-port,id={name},bus=pcie.0,addr={address},chassis={i + 1}")]
    argv = [
        "qemu-system-x86_64", "-name", NAME, "-nodefaults", "-no-user-config", "-machine", "q35,accel=kvm,smm=on", "-cpu", "host", "-smp", str(cpus), "-m", str(memory),
        "-global", "driver=cfi.pflash01,property=secure,value=on", "-drive", f"if=pflash,format=raw,unit=0,readonly=on,file={OVMF}/OVMF_CODE_4M.secboot.fd", "-drive", "if=pflash,format=raw,unit=1,file=vars.fd",
        "-smbios", "type=1,uuid=E17C4588-8669-66FC-1CAF-0C47A9609CBF",
        # cache=unsafe: a flush of the guest does not wait for the host's disk. Next to a build on gad it took over 30 s, and the start hung.
        # The disk outlives the end of the VM, not a crash of the host.
        "-drive", "if=none,id=disk,format=raw,cache=unsafe,discard=unmap,detect-zeroes=unmap,file=disk.raw", "-device", "nvme,id=awai,serial=LAB-PRODUCT,addr=0x6,bootindex=1", "-device", "nvme-ns,drive=disk,bus=awai,nsid=1,eui64=0x9c84c9aa4d619cbf",
        "-chardev", "socket,id=tpm,path=tpm.sock", "-tpmdev", "emulator,id=tpm0,chardev=tpm", "-device", "tpm-tis,tpmdev=tpm0", "-device", "virtio-rng-pci",
        *devices, "-device", f"virtio-vga-gl,bus=rp5,addr=0x0,xres={vm.WIDTH},yres={vm.HEIGHT}", "-display", "egl-headless,rendernode=/dev/dri/renderD128", "-vnc", "unix:vnc",
        "-device", "qemu-xhci", "-device", "usb-tablet", "-device", "usb-kbd",
        "-netdev", "user,id=net0,ipv6=off" if mode != "none" else "user,id=net0,restrict=on", "-device", "virtio-net-pci,netdev=net0,romfile=",
        *(["-object", "filter-dump,id=cap,netdev=net0,file=net.pcap"] if mode != "none" else []), *(["-rtc", f"base={clock}"] if clock else []),
        "-chardev", "file,id=serial,path=serial.log,append=on", "-serial", "chardev:serial", "-qmp", "unix:qmp,server=on,wait=off", "-pidfile", "pid", "-daemonize",
    ]
    inside = network(directory, mode) if mode != "none" else []
    with open(directory / "qemu.log", "a") as out:
        subprocess.run([*inside, *argv], cwd=directory, env=ENV, stdout=out, stderr=out, check=True)
    return {"pid": pid_of(directory), "serialOffset": offset, "memoryMiB": memory, "cpus": cpus, "network": mode, "clock": clock}


def picture(directory, target):
    """One picture over VNC (RFB 3.8). QEMU's own screendump has no surface once Android draws through the GPU."""
    with socket.socket(socket.AF_UNIX) as peer:
        peer.settimeout(20)
        cwd = os.getcwd()
        os.chdir(directory)
        try:
            peer.connect("vnc")
        finally:
            os.chdir(cwd)
        stream = peer.makefile("rb")
        def read(size):
            data = stream.read(size)
            if len(data) != size:
                raise RuntimeError("VNC ended")
            return data
        read(12); peer.sendall(b"RFB 003.008\n")
        read(read(1)[0]); peer.sendall(b"\1")
        read(4); peer.sendall(b"\1")
        width, height, *_ , name = struct.unpack(">HH16sI", read(24))
        read(name)
        # 32 bits a pixel, red first; raw encoding only; then the whole screen
        peer.sendall(struct.pack(">BxxxBBBBHHHBBBxxx", 0, 32, 24, 0, 1, 255, 255, 255, 0, 8, 16) + struct.pack(">BxHi", 2, 1, 0) + struct.pack(">BBHHHH", 3, 0, 0, 0, width, height))
        rows = [bytearray(width * 4) for _ in range(height)]
        if read(1) != b"\0":
            raise RuntimeError("no picture")
        _, count = struct.unpack(">BH", read(3))
        for _ in range(count):
            x, y, w, h, _encoding = struct.unpack(">HHHHi", read(12))
            for row in range(y, y + h):
                rows[row][x * 4:(x + w) * 4] = read(w * 4)
    lines = bytearray()
    for row in rows:
        lines.append(0)
        rgb = bytearray(width * 3)
        for channel in range(3):
            rgb[channel::3] = row[channel::4]
        lines += rgb
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    target.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(lines), 6)) + chunk(b"IEND", b""))


class Qmp(vm.Qmp):
    directory = None

    def __call__(self, command, **arguments):
        if command == "screendump":
            return picture(self.directory, Path(arguments["filename"]))
        return super().__call__(command, **arguments)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("disk", "start", "do", "status", "stop", "cut", "relay"))
    parser.add_argument("directory", type=Path)
    parser.add_argument("steps", nargs="?", default="[]")
    for name in ("base", "target-files", "loader", "tools"):
        parser.add_argument(f"--{name}", type=Path)
    for name in ("sha256", "loader-sha256"):
        parser.add_argument(f"--{name}")
    parser.add_argument("--memory", type=int, default=6144)
    parser.add_argument("--cpus", type=int, default=4)
    parser.add_argument("--network", choices=("none", *CARRIED), default="none")
    parser.add_argument("--clock", help="UTC, as 2027-02-01T03:00:00")
    args = parser.parse_args()
    directory, vm.pid_of, vm.Qmp, Qmp.directory = args.directory, pid_of, Qmp, args.directory
    # An ADB server and key of its own: the server at the usual port belongs to other people's devices.
    os.environ.update(ANDROID_ADB_SERVER_PORT="50537", HOME=str(directory))
    name = namespace(directory)
    if args.command in ("do", "stop") and Path("/run/netns", name).exists() and not os.environ.get("AWAI_VM_INSIDE"):
        # ADB has to be where the VM's ports are. Its server there must not take a phone that is plugged into gad.
        hide = "import os, subprocess, sys; subprocess.run(['mount', '-t', 'tmpfs', 'none', '/dev/bus/usb'], check=True); os.execv(sys.argv[1], sys.argv[1:])"
        os.environ["AWAI_VM_INSIDE"] = name
        done = subprocess.run(["ip", "netns", "exec", name, sys.executable, "-I", "-c", hide, sys.executable, "-I", *sys.argv])
        if args.command == "stop" and done.returncode == 0:
            close_network(directory)
        return done.returncode
    try:
        if args.command == "relay":
            relay(directory, args.network)
            return 0
        if args.command == "disk":
            result = make_disk(directory, args.base, args.target_files, args.sha256, args.loader, args.loader_sha256, args.tools)
        elif args.command == "start":
            result = start(directory, args.memory, args.cpus, args.network, args.clock)
        elif args.command == "do":
            result = vm.do(directory, json.loads(args.steps))
        elif args.command == "status":
            result = {"running": bool(pid_of(directory)), "pid": pid_of(directory)}
        else:
            if args.command == "stop":
                vm.adb("-s", vm.serial_of(directory), "shell", "svc power shutdown")
            else:
                Qmp(directory)("quit")
            vm.wait_end(directory, 180 if args.command == "stop" else 20)
            if (directory / ".android").exists():
                vm.adb("kill-server")
            if not os.environ.get("AWAI_VM_INSIDE"):
                close_network(directory)
            result = {"running": False}
        print(json.dumps({"ok": True, **result}))
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{type(error).__name__}: {error}\n")


if __name__ == "__main__":
    sys.exit(main())
