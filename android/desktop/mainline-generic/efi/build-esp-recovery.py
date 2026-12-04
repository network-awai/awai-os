#!/usr/bin/env python3
"""Build an unsigned, target-bound EFI recovery app with a signed EFI payload."""

import argparse
import hashlib
from pathlib import Path
import subprocess
import tempfile
from uuid import UUID


def hex_bytes(value, length):
    result = bytes.fromhex(value)
    if len(result) != length:
        raise ValueError(f"Expected {length} bytes")
    return result


def initializer(data):
    return "{ " + ", ".join(f"0x{byte:02x}" for byte in data) + " }"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gbl", type=Path, required=True)
    parser.add_argument("--llvm-bin", type=Path, required=True)
    parser.add_argument("--product-efi", type=Path, required=True)
    parser.add_argument("--cert", type=Path, required=True)
    parser.add_argument("--eui", required=True)
    parser.add_argument("--esp-guid", type=UUID, required=True)
    parser.add_argument("--predecessor", action="append", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    source = Path(__file__).resolve().parent
    include = args.gbl.resolve() / "libefi_types" / "include"
    llvm = args.llvm_bin.resolve()
    output = args.output.resolve()
    eui = hex_bytes(args.eui, 8)
    predecessors = [hex_bytes(value, 32) for value in args.predecessor]
    if not any(eui) or not args.esp_guid.int or len(set(predecessors)) != len(predecessors):
        parser.error("Target identifiers must be nonzero and predecessor hashes must be unique")

    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        work = Path(temp)
        payload = args.product_efi.read_bytes()
        (work / "product.efi").write_bytes(payload)
        subprocess.run(
            ["sbverify", "--cert", str(args.cert.resolve()), "product.efi"],
            cwd=work,
            check=True,
        )
        profile = [
            f"#define AWAI_RECOVERY_PAYLOAD_SIZE {len(payload)}",
            f"static const uint8_t awai_recovery_eui[] = {initializer(eui)};",
            f"static const uint8_t awai_recovery_eui_reversed[] = {initializer(eui[::-1])};",
            f"static const uint8_t awai_recovery_esp_guid[] = {initializer(args.esp_guid.bytes_le)};",
            "static const uint8_t awai_recovery_predecessors[][32] = {",
            *(f"    {initializer(digest)}," for digest in predecessors),
            "};",
        ]
        (work / "restore-product-esp-profile.h").write_text("\n".join(profile) + "\n")
        (work / "payload.S").write_text(
            '.section .rdata,"dr"\n.globl awai_recovery_payload\n'
            'awai_recovery_payload:\n.incbin "product.efi"\n'
        )
        (work / "string.h").write_text(
            "#include <stddef.h>\nint memcmp(const void *, const void *, size_t);\n"
        )
        (work / "memory.c").write_text(
            '#include "string.h"\n\n'
            "int memcmp(const void *left, const void *right, size_t size) {\n"
            "    const unsigned char *a = left;\n"
            "    const unsigned char *b = right;\n"
            "    for (size_t i = 0; i < size; ++i)\n"
            "        if (a[i] != b[i])\n"
            "            return a[i] - b[i];\n"
            "    return 0;\n"
            "}\n"
        )
        for name in (source / "restore-product-esp.c", Path("memory.c"), Path("payload.S")):
            subprocess.run(
                [str(llvm / "clang"), "--target=x86_64-pc-windows-msvc", "-std=c11",
                 "-Oz", "-ffreestanding", "-fno-stack-protector", "-Wall", "-Wextra",
                 "-Werror", "-I", str(work), "-I", str(include), "-c", str(name),
                 "-o", f"{name.stem}.obj"],
                cwd=work,
                check=True,
            )
        subprocess.run(
            [str(llvm / "lld-link"), "/nodefaultlib", "/subsystem:efi_application",
             "/entry:efi_main", "/timestamp:0", "/out:recovery.efi",
             "restore-product-esp.obj", "memory.obj", "payload.obj"],
            cwd=work,
            check=True,
        )
        (work / "recovery.efi").replace(output)
    print(f"Payload SHA-256 {hashlib.sha256(payload).hexdigest()}")
    print(f"Unsigned recovery SHA-256 {hashlib.sha256(output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
