#!/usr/bin/env python3
"""Awai PC: assemble and read back the disk image from Android target-files.

Replaces make-tf-disk.sh (AWAI-4377). Invoked directly by fleet-ops (kind make-tf-disk)
and by the virtio-dryrun kit. No shell is used.
"""
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(8 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check_input(description: str, path: Path, expected: str) -> str:
    digest = sha256_file(path)
    if expected and digest != expected:
        sys.exit(f"{description} SHA-256 differs from the build or signing record")
    print(f"{description} SHA-256 {digest}")
    return digest


def write_payload(image, source, expected, hole_tool):
    chunk_bytes = 4 << 20
    zeroes = bytes(chunk_bytes)
    for chunk in iter(lambda: source.read(chunk_bytes), b""):
        expected.update(chunk)
        if hole_tool and chunk == zeroes[:len(chunk)]:
            # Seeking alone would leave stale bytes from the stock image. Punching a
            # hole clears this exact range, including its partial filesystem blocks.
            image.flush()
            result = subprocess.run(
                [hole_tool, "--punch-hole", "--offset", str(image.tell()),
                 "--length", str(len(chunk)), "--", image.name],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            if result.returncode == 0:
                image.seek(len(chunk), os.SEEK_CUR)
                continue
            hole_tool = None
        image.write(chunk)
    return hole_tool


def assemble(target_files: Path, stock_disk: Path, output: Path, emit_json: bool = False) -> dict:
    if not target_files.is_file():
        sys.exit(f"Missing target-files: {target_files}")
    if not stock_disk.is_file():
        sys.exit(f"Missing stock disk: {stock_disk}")
    if output.exists() or output.is_symlink():
        sys.exit(f"Output already exists: {output}")

    android_root = Path(os.environ.get("AWAI_ANDROID_ROOT", "/root/build/src"))
    explicit_host_out = os.environ.get("AWAI_ANDROID_HOST_OUT", "")
    host_out = Path(explicit_host_out) if explicit_host_out else android_root / "out/host/linux-x86"
    host_bin = host_out / "bin"
    if explicit_host_out:
        for tool in ("build_super_image", "lpmake", "simg2img"):
            tool_path = host_bin / tool
            if not (tool_path.is_file() and os.access(tool_path, os.X_OK)):
                sys.exit(f"Missing Android host tool: {tool_path}")

    tf_sha = check_input("target-files", target_files, os.environ.get("AWAI_TARGET_FILES_SHA256", ""))
    stock_sha = check_input("stock disk", stock_disk, os.environ.get("AWAI_STOCK_DISK_SHA256", ""))

    script_dir = Path(__file__).resolve().parent
    layout = "legacy"
    if os.environ.get("AWAI_PROTECTED_PC", "0") == "1":
        prep = script_dir / "../../release-signing/prepare-target-files.py"
        layout = subprocess.check_output(
            [sys.executable, str(prep), "--inspect-protected-pc", str(target_files)],
            text=True,
        ).strip()
        if layout != "protected-v3":
            sys.exit("AWAI_PROTECTED_PC=1 requires protected A/B target-files")

    env = dict(os.environ)
    env["PATH"] = f"{host_bin}:{android_root / 'prebuilts/jdk/jdk21/linux-x86/bin'}:{env.get('PATH', '')}"
    if explicit_host_out:
        prev_ld = env.get("LD_LIBRARY_PATH", "")
        env["LD_LIBRARY_PATH"] = f"{host_out / 'lib64'}:{prev_ld}" if prev_ld else str(host_out / "lib64")

    v3 = layout == "protected-v3"
    workspace = Path(tempfile.mkdtemp(prefix=".awai-tf-disk.", dir=output.parent))
    try:
        candidate = workspace / "disk.img"
        with ZipFile(target_files) as archive:
            for member in ("IMAGES/boot.img", "IMAGES/vendor_boot.img"):
                dest = workspace / member
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(member) as src, dest.open("wb") as dst:
                    shutil.copyfileobj(src, dst)

        super_img = workspace / "super.img"
        super_raw = workspace / "super.raw"
        super_log = workspace / "super.log"
        with super_log.open("w") as logf:
            res = subprocess.run(["build_super_image", str(target_files), str(super_img)],
                                 env=env, stdout=logf, stderr=subprocess.STDOUT)
        if res.returncode != 0:
            tail = super_log.read_text(errors="replace").splitlines()[-15:]
            sys.stderr.write("\n".join(tail) + "\n")
            sys.exit(1)

        with super_img.open("rb") as source:
            magic = source.read(4)
        if len(magic) != 4:
            sys.exit("build_super_image did not produce a complete image header")
        # Android sparse images start with little-endian magic 0xED26FF3A.
        if magic == bytes.fromhex("3aff26ed"):
            subprocess.run(["simg2img", str(super_img), str(super_raw)], env=env, check=True)
        else:
            super_img.rename(super_raw)

        if sys.platform == "linux":
            subprocess.run(["cp", "--sparse=always", "--", str(stock_disk), str(candidate)], check=True)
        else:
            shutil.copyfile(stock_disk, candidate)

        partitions = {
            "boot_a": "IMAGES/boot.img",
            "boot_b": "IMAGES/boot.img",
            "vendor_boot_a": "IMAGES/vendor_boot.img",
            "vendor_boot_b": "IMAGES/vendor_boot.img",
            "super": "super.raw",
        }

        sgdisk_bin = "/usr/sbin/sgdisk" if os.path.exists("/usr/sbin/sgdisk") else (shutil.which("sgdisk", path=env.get("PATH")) or "/usr/sbin/sgdisk")
        table = subprocess.check_output(
            [sgdisk_bin, "-p", str(candidate)], text=True, env={**env, "LC_ALL": "C"}
        )
        sector = re.search(
            r"^(?:Sector size \(logical(?:/physical)?\)|Logical sector size): "
            r"(\d+)(?:\s*(?:bytes\s*)?/\s*\d+)? bytes$", table, re.MULTILINE
        )
        if not sector or int(sector[1]) != 512:
            sys.exit("expected a stock disk image with 512-byte logical sectors")
        rows = re.findall(r"^\s*\d+\s+(\d+)\s+(\d+)\s+\S+\s+\S+\s+(\S+)\s+(\S+)\s*$", table, re.MULTILINE)
        names = Counter(name for _, _, _, name in rows)
        extents = sorted((int(start), int(end)) for start, end, _, _ in rows)
        if v3 and any(right_start <= left_end for (_, left_end), (right_start, _) in zip(extents, extents[1:])):
            sys.exit("stock disk contains overlapping partition extents")

        root_names = ("vbmeta", "vbmeta_system", "vbmeta_vendor")
        esp = None
        with ZipFile(target_files) as archive:
            if v3 and names["awai_boot_state"] != 1:
                sys.exit("protected A/B factory image requires one awai_boot_state partition")
            efi_inputs = ("AWAI_PRODUCT_EFI", "AWAI_PRODUCT_EFI_SHA256",
                          "AWAI_PRODUCT_EFI_CERT", "AWAI_PRODUCT_EFI_CERT_SHA256")
            seed_inputs = ("AWAI_BOOT_STATE_SEED", "AWAI_BOOT_STATE_SEED_SHA256")
            if v3:
                if not os.environ.get("AWAI_TARGET_FILES_SHA256") or not os.environ.get("AWAI_STOCK_DISK_SHA256"):
                    sys.exit("protected A/B factory image requires target-files and disk digests")
                if not all(os.environ.get(name) for name in efi_inputs):
                    sys.exit("protected A/B factory image requires the signed product EFI and certificate pins")
                properties = archive.read("SYSTEM/build.prop").decode().splitlines()
                for key, value in (("ro.build.type", "user"), ("ro.build.tags", "release-keys")):
                    if [line for line in properties if line.startswith(key + "=")] != [f"{key}={value}"]:
                        sys.exit("protected A/B factory image requires release-key user target-files")
                efi_extents = [(start, end) for start, end, type_code, name in rows
                               if type_code.upper() == "EF00" and name == "EFI"]
                if len(efi_extents) != 1 or names["EFI"] != 1:
                    sys.exit("expected one named EFI System Partition")
                esp = efi_extents[0]
                if not all(os.environ.get(name) for name in seed_inputs):
                    sys.exit("protected A/B factory image requires the boot-state seed and its SHA-256")
                first, last, type_code, _ = next(row for row in rows if row[3] == "awai_boot_state")
                if type_code.upper() != "8300" or int(first) % 2048 or int(last) - int(first) + 1 != 2048:
                    sys.exit("expected a 1 MiB aligned Linux data boot-state partition")
                with Path(os.environ["AWAI_BOOT_STATE_SEED"]).open("rb") as source:
                    seed = source.read((1 << 20) + 1)
                if len(seed) != (1 << 20) or hashlib.sha256(seed).hexdigest() != os.environ["AWAI_BOOT_STATE_SEED_SHA256"]:
                    sys.exit("boot-state seed size or SHA-256 differs from the factory seed record")
                (workspace / "factory-boot-state.img").write_bytes(seed)
                partitions["awai_boot_state"] = "factory-boot-state.img"
            elif any(os.environ.get(name) for name in efi_inputs + seed_inputs):
                sys.exit("product EFI and boot-state seed inputs require AWAI_PROTECTED_PC=1")

            avb_properties = [
                value for line in archive.read("META/misc_info.txt").decode().splitlines()
                for key, _, value in (line.strip().partition("="),) if key == "avb_enable"
            ]
            if avb_properties not in ([], ["false"], ["true"]):
                sys.exit("invalid or duplicate target-files avb_enable value")
            avb_enabled = avb_properties == ["true"]
            members = [name for name in archive.namelist() if re.fullmatch(r"IMAGES/vbmeta[^/]*\.img", name)]
            allowed = {f"IMAGES/{root}.img": root for root in root_names}
            if len(members) != len(set(members)) or set(members) - allowed.keys():
                sys.exit("invalid or duplicate target-files vbmeta images")
            if v3 and not avb_enabled:
                sys.exit("protected A/B factory image requires Android Verified Boot")
            if avb_enabled != ("IMAGES/vbmeta.img" in members) or (members and not avb_enabled):
                sys.exit("target-files avb_enable and vbmeta images do not match")
            expected_slots = {f"{allowed[member]}_{slot}" for member in members for slot in ("a", "b")}
            actual_slots = {name for name in names if re.match(r"^vbmeta(?:_|$)", name, re.IGNORECASE)}
            if expected_slots != actual_slots or any(names[name] != 1 for name in expected_slots):
                sys.exit("stock disk vbmeta slots do not match target-files")
            for member in members:
                root = allowed[member]
                dest = workspace / member
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(member) as payload, dest.open("xb") as image:
                    header = payload.read(256)
                    if len(header) != 256 or not header.startswith(b"AVB0"):
                        sys.exit(f"{member}: expected a raw AVB header")
                    image.write(header)
                    shutil.copyfileobj(payload, image)
                for slot in ("a", "b"):
                    partitions[f"{root}_{slot}"] = member

        filesystems = {"awai_ab_metadata": "metadata_csum",
                       "userdata": "metadata_csum,encrypt,quota"} if v3 else {}
        partitions.update({name: f"factory-{name}.img" for name in filesystems})
        if any(names[name] != 1 for name in partitions):
            sys.exit("expected one partition for each required payload")
        ranges = {name: (int(start), int(end)) for start, end, _, name in rows if name in partitions}
        disk_size = candidate.stat().st_size

        # The verified fstab does not let Android format these volumes on first boot.
        # Build them in regular files and use the same byte-for-byte readback as the OS.
        for name, features in filesystems.items():
            start, end = ranges[name]
            size = (end - start + 1) * 512
            data_types = [code.upper() for _, _, code, label in rows if label == name]
            if (data_types != ["8300"] or start < 34 or start % 8 or size <= 0
                    or size % 4096 or (end + 1) * 512 > disk_size):
                sys.exit(f"{name}: invalid ext4 partition type, alignment or size")
            payload = workspace / partitions[name]
            with payload.open("xb") as fs:
                fs.truncate(size)
            subprocess.run(["mke2fs", "-q", "-t", "ext4", "-F", "-b", "4096", "-I", "256", "-O", features,
                            "-E", "nodiscard,lazy_itable_init=0,lazy_journal_init=0", str(payload)], env=env, check=True)
            subprocess.run(["e2fsck", "-fn", str(payload)], env=env, stdout=sys.stderr, check=True)
            if payload.stat().st_size != size:
                sys.exit(f"{name}: formatter changed the payload size")

        if esp:
            subprocess.run([sys.executable, str(script_dir / "install-product-efi.py"), str(candidate), *esp],
                           env=env, check=True)

        hole_tool = shutil.which("fallocate", path=env.get("PATH"))
        partition_hashes = {}
        with candidate.open("r+b") as image:
            for name, member in partitions.items():
                start, end = ranges[name]
                payload = workspace / member
                size = payload.stat().st_size
                if end < start or size <= 0 or size > (end - start + 1) * 512 or (end + 1) * 512 > disk_size:
                    sys.exit(f"{name}: invalid disk range or payload size")
                expected = hashlib.sha256()
                actual = hashlib.sha256()
                image.seek(start * 512)
                with payload.open("rb") as source:
                    hole_tool = write_payload(image, source, expected, hole_tool)
                image.flush()
                image.seek(start * 512)
                remaining = size
                while remaining:
                    chunk = image.read(min(remaining, 8 << 20))
                    if not chunk:
                        sys.exit(f"{name}: short read after writing disk image")
                    actual.update(chunk)
                    remaining -= len(chunk)
                if actual.digest() != expected.digest():
                    sys.exit(f"{name}: readback mismatch")
                digest = actual.hexdigest()
                partition_hashes[name] = {"bytes": size, "sha256": digest}
                print(name, size, digest)
            os.fsync(image.fileno())

        final_sha = sha256_file(candidate)
        final_bytes = candidate.stat().st_size
        # Publish only after all checks. Hard link refuses an existing destination atomically.
        os.link(candidate, output)
        print(f"{final_sha}  {output}")
        summary = {
            "ok": True,
            "layout": layout,
            "targetFilesSha256": tf_sha,
            "stockDiskSha256": stock_sha,
            "output": str(output),
            "outputSha256": final_sha,
            "outputBytes": final_bytes,
            "partitions": partition_hashes,
        }
        if emit_json:
            print(json.dumps(summary))
        return summary
    finally:
        shutil.rmtree(workspace, ignore_errors=True)


def main(argv: list[str]) -> int:
    emit_json = False
    args = [a for a in argv if a != "--json"]
    if len(args) != len(argv):
        emit_json = True
    if len(args) != 3:
        sys.stderr.write(f"Usage: {sys.argv[0]} TARGET_FILES STOCK_DISK OUTPUT_DISK [--json]\n")
        return 2
    target_files = Path(args[0]).resolve()
    stock_disk = Path(args[1]).resolve()
    output = Path(args[2]).parent.resolve() / Path(args[2]).name
    assemble(target_files, stock_disk, output, emit_json=emit_json)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
