#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Apply the opt-in AOSP AVB build configuration to the dedicated PC checkout."""

from pathlib import Path
import subprocess
import sys

PATCH_NAME = "virtio-x86-64-awai-avb-build.patch"


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply-pc-avb-build.py [--check] <source tree root>", file=sys.stderr)
        sys.exit(2)
    return check_only, Path(args[0])


def main(argv: list[str]) -> int:
    check_only, src = parse_args(argv)
    here = Path(__file__).resolve().parent
    board = src / "device/virt/virtio_x86_64"
    patch = here / "patches" / PATCH_NAME

    if not board.is_dir():
        print(f"no {board}", file=sys.stderr)
        return 1

    rev = subprocess.run(
        ["git", "-C", str(board), "apply", "--reverse", "--check", str(patch)],
        capture_output=True,
    )
    if rev.returncode == 0:
        print("PC AVB build configuration already applied")
        return 0

    chk = subprocess.run(["git", "-C", str(board), "apply", "--check", str(patch)])
    if chk.returncode != 0:
        return chk.returncode

    if check_only:
        print("PC AVB build configuration pending")
        return 0

    proc = subprocess.run(["git", "-C", str(board), "apply", str(patch)])
    if proc.returncode != 0:
        return proc.returncode
    print("PC AVB build configuration applied")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
