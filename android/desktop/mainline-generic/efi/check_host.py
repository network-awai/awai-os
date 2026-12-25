#!/usr/bin/env python3
"""Host checks of the staged adapter against the pinned GBL checkout.

    python3 -I check_host.py GBL_CHECKOUT RUSTC OUTPUT_DIRECTORY [--json]

Replaces check-host.sh (AWAI-4373). Compiles and runs check-linked-backend, check-boot-state-record,
check-boot-state-efi, check-start-guard (C, with $CC or cc) and the awai_generic.rs unit tests (rustc). Stops at the first failure.
"""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

PIN = "f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5"
HERE = Path(__file__).resolve().parent
C_FLAGS = ("-std=c11", "-Wall", "-Wextra", "-Werror")


def checks(gbl: Path, rustc: str) -> list[tuple[str, list[str]]]:
    """Each check: its name and the compile command; the output binary is named after the check."""
    awai, types = gbl / "efi" / "awai", gbl / "libefi_types" / "include"
    here = lambda *names: [str(HERE / name) for name in names]
    pinned = lambda *names: [str(awai / name) for name in names]
    cc = os.environ.get("CC", "cc")
    return [
        ("check-linked-backend", [cc, *C_FLAGS, "-Wno-unused-function", "-I", str(awai), "-I", str(types),
            *here("check-linked-backend.c", "linked-backend.c", "linked-backend-none.c", "locked-boot-policy.c"),
            *pinned("avb-platform.c", "gbl-registration.c", "gbl-efi-registration.c", "gbl-efi-provider.c",
                    "gbl-efi-tables.c"),
            *here("tpm-nv-rollback.c", "tpm-nv-tcg2.c", "boot-state-efi.c", "boot-state-record.c")]),
        ("check-boot-state-record", [cc, *C_FLAGS, "-I", str(awai),
            *here("boot-state-record.c", "check-boot-state-record.c"), *pinned("avb-platform.c")]),
        ("check-boot-state-efi", [cc, *C_FLAGS, "-I", str(awai), "-I", str(types),
            *here("boot-state-efi.c", "boot-state-record.c", "check-boot-state-efi.c")]),
        ("check-start-guard", [cc, *C_FLAGS, "-Wno-unused-function", "-I", str(awai), "-I", str(types),
            *here("check-start-guard.c", "start-guard.c")]),
        ("check-bootconfig", [rustc, "--edition", "2024", "--test", str(HERE / "awai_generic.rs")]),
    ]


def run(checkout: Path, rustc: str, output: Path) -> list[dict]:
    gbl = checkout.resolve() / "gbl"
    head = subprocess.run(["git", "-C", str(gbl), "rev-parse", "HEAD"], check=True, capture_output=True,
                          text=True).stdout.strip()
    if head != PIN:
        raise SystemExit(f"the GBL checkout is not at {PIN}")
    output.mkdir(parents=True, exist_ok=True)
    results = []
    for name, command in checks(gbl, rustc):
        binary = output / name
        for step, argv in (("compile", [*command, "-o", str(binary)]), ("run", [str(binary)])):
            done = subprocess.run(argv, capture_output=True, text=True)
            results.append({"check": name, "step": step, "rc": done.returncode,
                            "output": (done.stdout + done.stderr)[-4000:]})
            if done.returncode:
                return results
    return results


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("rustc")
    parser.add_argument("output", type=Path)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    results = run(args.checkout, args.rustc, args.output)
    ok = all(r["rc"] == 0 for r in results) and len(results) == 2 * len(checks(Path("."), args.rustc))
    if args.json:
        print(json.dumps({"ok": ok, "results": results}))
    else:
        for r in results:
            print(f"{r['check']} {r['step']}: {'ok' if r['rc'] == 0 else 'FAILED'}")
            if r["rc"]:
                print(r["output"], file=sys.stderr)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
