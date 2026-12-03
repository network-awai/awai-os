#!/usr/bin/env python3
"""Install the pinned Authenticode EFI into the factory disk's existing ESP."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile

MAX_EFI_BYTES = 32 << 20
ESP_BOOT_FILE = "::/EFI/BOOT/BOOTX64.EFI"


def certificate_offset(image):
    if len(image) < 64 or image[:2] != b"MZ":
        raise ValueError("expected a PE image")
    pe = struct.unpack_from("<I", image, 60)[0]
    if pe < 64 or pe + 24 > len(image) or image[pe:pe + 4] != b"PE\0\0":
        raise ValueError("invalid PE header")
    machine, sections = struct.unpack_from("<HH", image, pe + 4)
    optional_size = struct.unpack_from("<H", image, pe + 20)[0]
    optional = pe + 24
    table_end = optional + optional_size + sections * 40
    if machine != 0x8664 or not sections or optional_size < 152 or table_end > len(image):
        raise ValueError("expected a complete x86_64 PE32+ image")
    magic = struct.unpack_from("<H", image, optional)[0]
    subsystem = struct.unpack_from("<H", image, optional + 68)[0]
    entries = struct.unpack_from("<I", image, optional + 108)[0]
    if magic != 0x20B or subsystem != 10 or entries < 5:
        raise ValueError("expected an x86_64 UEFI application with a certificate directory")
    offset, size = struct.unpack_from("<II", image, optional + 112 + 4 * 8)
    if offset < table_end or offset % 8 or size < 8 or offset + size != len(image):
        raise ValueError("expected an Authenticode certificate table at the end of the EFI")
    return offset


def verify_no_test_footer(image, offset, scratch):
    # An AVB footer precedes any PE certificate table and its alignment padding.
    # Use avbtool to interpret its property descriptors.
    for padding in range(8):
        footer_end = offset - padding
        if any(image[footer_end:offset]):
            break
        if image[footer_end - 64:footer_end - 60] != b"AVBf":
            continue
        prefix = scratch / "efi-with-avb-footer"
        prefix.write_bytes(image[:footer_end])
        info = subprocess.check_output(["avbtool", "info_image", "--image", str(prefix)], text=True)
        if re.search(r"^\s*Prop:\s*testkey\s*->", info, flags=re.IGNORECASE | re.MULTILINE):
            raise ValueError("refused the upstream GBL test-key build")
        return


def install(disk, first, last, efi, efi_pin, certificate, cert_pin):
    if not all(re.fullmatch(r"[0-9a-f]{64}", pin) for pin in (efi_pin, cert_pin)):
        raise ValueError("expected two SHA-256 pins from the release record")
    if not disk.is_file() or not 0 < first <= last or (last + 1) * 512 > disk.stat().st_size:
        raise ValueError("invalid EFI System Partition extent on the staging image")
    if not efi.is_file() or not certificate.is_file():
        raise ValueError("expected regular EFI and certificate input files")
    with efi.open("rb") as stream:
        image = stream.read(MAX_EFI_BYTES + 1)
    if len(image) > MAX_EFI_BYTES or hashlib.sha256(image).hexdigest() != efi_pin:
        raise ValueError("EFI digest does not match the independently recorded pin")
    offset = certificate_offset(image)
    with tempfile.TemporaryDirectory(prefix="verified-efi-", dir=disk.parent) as folder:
        scratch = Path(folder)
        staged = scratch / "bootx64.efi"
        staged.write_bytes(image)
        der = subprocess.check_output(
            ["openssl", "x509", "-in", str(certificate), "-outform", "DER"])
        if hashlib.sha256(der).hexdigest() != cert_pin:
            raise ValueError("EFI signing certificate digest differs from the approved pin")
        # Verify with a PEM generated from the exact DER bytes that were pinned.
        cert = scratch / "certificate.pem"
        cert.write_bytes(subprocess.check_output(
            ["openssl", "x509", "-inform", "DER", "-outform", "PEM"], input=der))
        subprocess.run(["sbverify", "--cert", str(cert), str(staged)], check=True)
        verify_no_test_footer(image, offset, scratch)
        esp = scratch / "esp.fat"
        size = (last - first + 1) * 512
        with disk.open("rb") as source, esp.open("xb") as destination:
            source.seek(first * 512)
            remaining = size
            while remaining:
                block = source.read(min(remaining, 4 << 20))
                if not block:
                    raise ValueError("short read while staging EFI System Partition")
                destination.write(block)
                remaining -= len(block)
        subprocess.run(["mcopy", "-o", "-i", str(esp), str(staged), ESP_BOOT_FILE], check=True)
        readback = scratch / "readback.efi"
        subprocess.run(["mcopy", "-i", str(esp), ESP_BOOT_FILE, str(readback)], check=True)
        if readback.read_bytes() != image or esp.stat().st_size != size:
            raise ValueError("EFI readback differs or EFI System Partition changed size")
        subprocess.run(["sbverify", "--cert", str(cert), str(readback)], check=True)
        # The FAT tool operates on a bounded file. Only this verified extent goes back.
        with disk.open("r+b") as destination, esp.open("rb") as source:
            destination.seek(first * 512)
            shutil.copyfileobj(source, destination)
            destination.flush()
            os.fsync(destination.fileno())
            destination.seek(first * 512)
            source.seek(0)
            for block in iter(lambda: source.read(4 << 20), b""):
                if destination.read(len(block)) != block:
                    raise ValueError("EFI System Partition disk readback differs")
    print(f"BOOTX64.EFI {len(image)} bytes SHA-256 {efi_pin}; certificate SHA-256 {cert_pin}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("disk", type=Path)
    parser.add_argument("first", type=int)
    parser.add_argument("last", type=int)
    args = parser.parse_args()
    try:
        install(
            args.disk, args.first, args.last,
            Path(os.environ["AWAI_PRODUCT_EFI"]), os.environ["AWAI_PRODUCT_EFI_SHA256"],
            Path(os.environ["AWAI_PRODUCT_EFI_CERT"]), os.environ["AWAI_PRODUCT_EFI_CERT_SHA256"],
        )
    except (KeyError, OSError, ValueError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"REFUSED product EFI: {exc}\n")
