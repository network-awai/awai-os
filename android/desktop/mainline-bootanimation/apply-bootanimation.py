#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Stage the Awai OS Meiji bootanimation into device/mainline/generic."""

import filecmp
import os
from pathlib import Path
import shutil
import subprocess
import sys


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("Usage: apply-bootanimation.py [--check] AOSP_ROOT", file=sys.stderr)
        sys.exit(2)
    return check_only, Path(args[0])


def main(argv: list[str]) -> int:
    check_only, aosp_root = parse_args(argv)
    here = Path(__file__).resolve().parent
    device_raw = aosp_root / "device/mainline/generic"
    if not device_raw.is_dir():
        print("Expected a separate Git project at device/mainline/generic", file=sys.stderr)
        return 1
    device = device_raw.resolve(strict=True)
    patch = here / "mainline-awai-bootanimation.patch"
    destination = device / "awai-bootanimation"

    top_proc = subprocess.run(
        ["git", "-C", str(device), "rev-parse", "--show-toplevel"],
        capture_output=True,
        text=True,
    )
    if top_proc.returncode != 0 or Path(top_proc.stdout.strip()).resolve() != device:
        print("Expected a separate Git project at device/mainline/generic", file=sys.stderr)
        return 1

    rev = subprocess.run(
        ["git", "-C", str(device), "apply", "--reverse", "--check", str(patch)],
        capture_output=True,
    )
    applied = rev.returncode == 0
    if not applied:
        chk = subprocess.run(["git", "-C", str(device), "apply", "--check", str(patch)])
        if chk.returncode != 0:
            return chk.returncode

    if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
        print(f"Expected a local directory at {destination}", file=sys.stderr)
        return 1

    for name in ("product.mk", "bootanimation.zip"):
        dst_file = destination / name
        src_file = here / name
        if dst_file.is_symlink() or (
            dst_file.exists()
            and (not dst_file.is_file() or not filecmp.cmp(src_file, dst_file, shallow=False))
        ):
            print(f"Existing {dst_file} differs from the Awai bootanimation input", file=sys.stderr)
            return 1

    if check_only:
        return 0

    destination.mkdir(parents=True, exist_ok=True)
    for name in ("product.mk", "bootanimation.zip"):
        dst_file = destination / name
        if not dst_file.exists():
            shutil.copyfile(here / name, dst_file)
            os.chmod(dst_file, 0o644)

    if not applied:
        proc = subprocess.run(["git", "-C", str(device), "apply", str(patch)])
        if proc.returncode != 0:
            return proc.returncode

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
