#!/usr/bin/env python3
"""The disk of the arm64 Awai OS VM (AWAI-4098), from target-files. Runs on the Linux build host, without root.

    python3 -I vm-disk.py profile --target-files TF.zip --host-tools DIR --seed SEED --out NEW_DIR
    python3 -I vm-disk.py compose --target-files TF.zip --host-tools DIR --seed SEED --mtools DIR
                                  --loader SIGNED.efi --loader-sha256 HEX --out NEW.img

`profile` writes the reviewed inputs of render-product-profile.py for this disk and the rendered profile.c, which the
loader is built with (fleet-ops gbl-build, arch=arm64). `compose` writes the disk itself and reads every part back.

The partitions and their names are those of the 7735HS factory disk. Two things differ, because nothing installs this
disk onto another one: awai_boot_state lies before userdata, and userdata takes the rest of the disk.
--host-tools is an unpacked otatools.zip (bin, lib64) of the same build. Seeds come from seed-boot-state.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tempfile
import uuid
from zipfile import ZipFile

EFI = Path(__file__).resolve().parent.parent / "mainline-generic" / "efi"
INSTALLER_LAYOUT = runpy.run_path(str(EFI.parents[1] / "pc-ab-device" / "awai-pc-install.py"))["LAYOUT"]
SECTOR, MIB = 512, 2048  # sectors in a MiB
DISK_SECTORS = 64 * 1024 * MIB
# The identity of this disk model, in the loader's profile. Not the 7735HS fleet's.
DISK_GUID = uuid.UUID("a4098a64-7a5c-4d0e-9b1f-61726d363476")
NV_ROOT, NV_VERITY = "0x01500020", "0x01500021"  # as on the 7735HS; the VM's TPM starts empty
SEED_BYTES = 1 << 20
PARTITIONS = (  # number, name, first sector, sectors
    (1, "EFI", 2048, 128 * MIB), (2, "super", 264192, 12288 * MIB), (3, "misc", 25430016, MIB),
    (4, "persist", 25432064, 64 * MIB), (5, "awai_ab_metadata", 25563136, 64 * MIB), (6, "firmware", 25694208, 64 * MIB),
    (7, "vendor_boot_a", 25825280, 128 * MIB), (8, "vendor_boot_b", 26087424, 128 * MIB),
    (9, "boot_a", 26349568, 128 * MIB), (10, "boot_b", 26611712, 128 * MIB),
    (11, "vbmeta_a", 26873856, MIB), (12, "vbmeta_b", 26875904, MIB),
    (14, "awai_boot_state", 26877952, MIB), (13, "userdata", 26880000, DISK_SECTORS - 26880000 - MIB),
)
STORAGE = """The disk is a file that one QEMU process holds open; no second system writes to it.
QEMU passes an NVMe FLUSH of the guest on to the file (cache=writeback, never unsafe).
This describes the arm64 test VM. It is not a measurement of a real drive."""


def guid(name: str) -> str:
    # On every Awai A/B disk the installer's table fixes the GUID of some partitions; the loader and first-stage init
    # find the boot slots by it.
    fixed = {part: value for part, _, value, _ in INSTALLER_LAYOUT if value}
    return fixed.get(name) or str(uuid.uuid5(DISK_GUID, name))


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def tools_env(host_tools: Path) -> dict:
    return dict(os.environ, PATH=f"{host_tools / 'bin'}:/usr/sbin:/sbin:{os.environ.get('PATH', '')}",
                LD_LIBRARY_PATH=str(host_tools / "lib64"))


def run(*argv, env=None) -> str:
    done = subprocess.run([str(a) for a in argv], env=env, capture_output=True, text=True)
    if done.returncode:
        raise ValueError(f"{Path(str(argv[0])).name} failed: {(done.stdout + done.stderr)[-1500:]}")
    return done.stdout


def check_target_files(archive: ZipFile) -> dict:
    """What this disk may be made from: a verified user build of the arm64 product. The signing keys are reported, not judged."""
    props = {}
    for member in ("SYSTEM/build.prop", "VENDOR/build.prop"):
        for line in archive.read(member).decode().splitlines():
            key, eq, value = line.partition("=")
            if eq and not key.startswith("#"):
                props.setdefault(key, value)
    misc = dict(line.partition("=")[::2] for line in archive.read("META/misc_info.txt").decode().splitlines())
    if props.get("ro.build.type") != "user" or misc.get("avb_enable") != "true":
        raise ValueError("expected a user build with Android Verified Boot")
    if props.get("ro.product.vendor.device") != "Generic_arm64":
        raise ValueError(f"expected Generic_arm64, not {props.get('ro.product.vendor.device')}")
    return {"incremental": props.get("ro.build.version.incremental"), "tags": props.get("ro.build.tags"),
            "securityPatch": props.get("ro.build.version.security_patch")}


def profile(args) -> dict:
    out = args.out
    out.mkdir()
    seed = args.seed.read_bytes()
    with ZipFile(args.target_files) as archive:
        build = check_target_files(archive)
        (out / "vbmeta.img").write_bytes(archive.read("IMAGES/vbmeta.img"))
    env = tools_env(args.host_tools)
    (out / "vbmeta-info.txt").write_text(run("avbtool", "info_image", "--image", out / "vbmeta.img", env=env))
    (out / "storage.txt").write_text(STORAGE + "\n")
    part = {name: {"guid": guid(name), "firstLba": first, "lastLba": first + count - 1} for _, name, first, count in PARTITIONS}
    device = "awai-vm-arm64"
    plan = {"device": device, "result": "no-inventory-collision", "proposedNvIndexes": {"0": NV_ROOT},
            "managedVerity": {"nvIndex": NV_VERITY, "byteLength": 33}, "vbmetaInfoSha256": sha256_file(out / "vbmeta-info.txt")}
    (out / "nv-plan.json").write_text(json.dumps(plan, indent=1))
    storage = sha256_file(out / "storage.txt")
    qualification = {"device": device, "diskGuid": str(DISK_GUID), "persist": part["persist"], "bootState": part["awai_boot_state"],
                     "logicalSectorBytes": SECTOR, "writerFencingEvidenceSha256": storage, "durableFlushEvidenceSha256": storage,
                     "nvPlanSha256": sha256_file(out / "nv-plan.json"), "factorySeedSha256": hashlib.sha256(seed).hexdigest(),
                     "defineFactoryIndexes": True}
    (out / "qualification.json").write_text(json.dumps(qualification, indent=1))
    run(sys.executable, "-I", EFI / "render-product-profile.py", "--qualification", out / "qualification.json",
        "--qualification-sha256", sha256_file(out / "qualification.json"), "--nv-plan", out / "nv-plan.json",
        "--vbmeta-info", out / "vbmeta-info.txt", "--factory-seed", args.seed, "--output", out / "profile.c")
    return {"build": build, "profile": str(out / "profile.c"), "profileSha256": sha256_file(out / "profile.c")}


def write_part(disk, first: int, sectors: int, payload: Path) -> dict:
    """Write one payload, leaving its zero blocks as holes, and read it back."""
    size = payload.stat().st_size
    if not 0 < size <= sectors * SECTOR:
        raise ValueError(f"{payload.name}: {size} bytes do not fit {sectors} sectors")
    want, got, zero = hashlib.sha256(), hashlib.sha256(), bytes(1 << 20)
    with payload.open("rb") as source:
        at = first * SECTOR
        for chunk in iter(lambda: source.read(1 << 20), b""):
            want.update(chunk)
            if chunk != zero[:len(chunk)]:
                disk.seek(at)
                disk.write(chunk)
            at += len(chunk)
    disk.flush()
    disk.seek(first * SECTOR)
    left = size
    while left:
        chunk = disk.read(min(left, 8 << 20))
        got.update(chunk)
        left -= len(chunk)
    if want.digest() != got.digest():
        raise ValueError(f"{payload.name}: the disk holds something else")
    return {"bytes": size, "sha256": want.hexdigest()}


def compose(args) -> dict:
    if args.out.exists():
        raise ValueError(f"{args.out} exists")
    loader = args.loader.read_bytes()
    if hashlib.sha256(loader).hexdigest() != args.loader_sha256:
        raise ValueError("the loader is not the one named")
    pe = int.from_bytes(loader[60:64], "little")
    if loader[:2] != b"MZ" or loader[pe:pe + 6] != b"PE\0\0\x64\xaa":
        raise ValueError("the loader is not an arm64 EFI program")
    if args.seed.stat().st_size != SEED_BYTES:
        raise ValueError("the boot-state seed has the wrong size")
    env = tools_env(args.host_tools)
    mtools = dict(os.environ, PATH=f"{args.mtools}:{os.environ.get('PATH', '')}")
    place = {name: (first, count) for _, name, first, count in PARTITIONS}
    with tempfile.TemporaryDirectory(prefix=".vm-disk.", dir=args.out.parent) as folder:
        work = Path(folder)
        with ZipFile(args.target_files) as archive:
            build = check_target_files(archive)
            for name in ("boot", "vendor_boot", "vbmeta"):
                (work / f"{name}.img").write_bytes(archive.read(f"IMAGES/{name}.img"))
        run("build_super_image", args.target_files, work / "super.img", env=dict(env, TMPDIR=str(work)))
        with (work / "super.img").open("rb") as stream:
            sparse = stream.read(4) == bytes.fromhex("3aff26ed")
        if sparse:
            run("simg2img", work / "super.img", work / "super.raw", env=env)
        else:
            (work / "super.img").rename(work / "super.raw")

        def blank(name: str) -> Path:
            path = work / f"{name}.part"
            with path.open("xb") as stream:
                stream.truncate(place[name][1] * SECTOR)
            return path
        esp = blank("EFI")
        run("mkfs.vfat", "-F", "32", "-n", "AWAI_EFI", "-i", "41574149", esp, env=dict(os.environ, PATH="/usr/sbin:/usr/bin:/bin"))
        (work / "BOOTAA64.EFI").write_bytes(loader)
        run("mmd", "-i", esp, "::/EFI", "::/EFI/BOOT", env=mtools)
        run("mcopy", "-i", esp, work / "BOOTAA64.EFI", "::/EFI/BOOT/BOOTAA64.EFI", env=mtools)
        run("mcopy", "-i", esp, "::/EFI/BOOT/BOOTAA64.EFI", work / "readback.efi", env=mtools)
        if (work / "readback.efi").read_bytes() != loader:
            raise ValueError("the loader on the EFI partition differs")
        persist = blank("persist")
        run("mkfs.vfat", "-n", "PERSIST", "-i", "41574150", persist, env=dict(os.environ, PATH="/usr/sbin:/usr/bin:/bin"))
        # The fstab never formats these; the features are those of the factory disk (make-tf-disk.py).
        for name, features in (("awai_ab_metadata", "metadata_csum"), ("userdata", "metadata_csum,encrypt,quota")):
            path = blank(name)
            run("/usr/sbin/mke2fs", "-q", "-t", "ext4", "-F", "-b", "4096", "-I", "256", "-O", features,
                "-E", "nodiscard,lazy_itable_init=0,lazy_journal_init=0", path)
            run("/usr/sbin/e2fsck", "-fn", path)
        payloads = {"EFI": esp, "super": work / "super.raw", "persist": persist, "awai_ab_metadata": work / "awai_ab_metadata.part",
                    "userdata": work / "userdata.part", "awai_boot_state": args.seed}
        for slot in "ab":
            payloads |= {f"{name}_{slot}": work / f"{name}.img" for name in ("boot", "vendor_boot", "vbmeta")}

        disk = work / "disk.img"
        with disk.open("xb") as stream:
            stream.truncate(DISK_SECTORS * SECTOR)
        table = ["/usr/sbin/sgdisk", "-o", "-U", str(DISK_GUID)]
        for number, name, first, count in sorted(PARTITIONS):
            table += ["-n", f"{number}:{first}:{first + count - 1}", "-t", f"{number}:{'EF00' if name == 'EFI' else '8300'}",
                      "-c", f"{number}:{name}", "-u", f"{number}:{guid(name)}"]
        run(*table, disk)
        with disk.open("r+b") as stream:
            written = {name: write_part(stream, *place[name], path) for name, path in payloads.items()}
            os.fsync(stream.fileno())
        run("/usr/sbin/sgdisk", "-v", disk)
        os.link(disk, args.out)
    return {"build": build, "disk": str(args.out), "bytes": DISK_SECTORS * SECTOR, "sha256": sha256_file(args.out),
            "loaderSha256": args.loader_sha256, "partitions": written}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=("profile", "compose"))
    for name in ("target-files", "host-tools", "seed", "out"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    for name in ("mtools", "loader"):
        parser.add_argument(f"--{name}", type=Path)
    parser.add_argument("--loader-sha256", default="")
    args = parser.parse_args(argv)
    if args.action == "compose" and not (args.mtools and args.loader and re.fullmatch(r"[0-9a-f]{64}", args.loader_sha256)):
        parser.error("compose needs --mtools, --loader and --loader-sha256")
    try:
        print(json.dumps(profile(args) if args.action == "profile" else compose(args)))
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"vm-disk refused: {error}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
