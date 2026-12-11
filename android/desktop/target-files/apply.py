#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-3061: apply the target-files fix to a LineageOS source tree.

Usage: apply.py [--check] <source tree root>
"""

from pathlib import Path
import subprocess
import sys

MARKER = "--header_version $(BOARD_BOOT_HEADER_VERSION)"
PATCH_NAME = "mkbootimg-header-version.patch"


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply.py [--check] <source tree root>", file=sys.stderr)
        sys.exit(2)
    return check_only, Path(args[0])


def main(argv: list[str]) -> int:
    check_only, src = parse_args(argv)
    here = Path(__file__).resolve().parent
    dev = src / "device/mainline/generic"
    board_config = dev / "BoardConfig.mk"
    patch = here / PATCH_NAME

    if not board_config.is_file():
        print(f"no {board_config}", file=sys.stderr)
        return 1

    if MARKER in board_config.read_text(encoding="utf-8", errors="replace"):
        print("already applied")
        return 0

    chk = subprocess.run(["git", "-C", str(dev), "apply", "--check", str(patch)])
    if chk.returncode != 0:
        return chk.returncode

    if check_only:
        print(f"pending for {dev}")
        return 0

    proc = subprocess.run(["git", "-C", str(dev), "apply", str(patch)])
    if proc.returncode != 0:
        return proc.returncode

    print(f"applied to {dev}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
