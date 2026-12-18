#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4299: stop the gbm_mesa gralloc mapper from reopening stdout and stderr.

In app processes the reopen fails and closes both, so the DRM device takes
fd 1 and is lost when the app redirects its own standard streams.
"""

from pathlib import Path
import subprocess
import sys

EXPECTED_HARDWARE = "2856c8d4c52007add6f79480dba29987ec68c6b0"
PATCH_NAME = "mainline-hardware-gralloc-keep-stdio.patch"


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply-gralloc-keep-stdio.py [--check] LINEAGE_SOURCE_ROOT", file=sys.stderr)
        sys.exit(2)
    return check_only, Path(args[0])


def git_rev_parse(repo: Path) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
    )
    return proc.stdout.strip() if proc.returncode == 0 else ""


def git_apply_check(repo: Path, patch: Path, *, reverse: bool = False) -> bool:
    cmd = ["git", "-C", str(repo), "apply"]
    if reverse:
        cmd.append("--reverse")
    cmd.extend(["--check", str(patch)])
    return subprocess.run(cmd, capture_output=True).returncode == 0


def main(argv: list[str]) -> int:
    check_only, src = parse_args(argv)
    here = Path(__file__).resolve().parent
    hardware = src / "hardware/mainline/common"
    patch = here / "patches" / PATCH_NAME

    if git_rev_parse(hardware) != EXPECTED_HARDWARE:
        print("Expected the pinned LineageOS Mainline common hardware revision.", file=sys.stderr)
        return 1

    if git_apply_check(hardware, patch, reverse=True):
        print("Gralloc standard stream change already applied.")
        return 0

    proc = subprocess.run(["git", "-C", str(hardware), "apply", "--check", str(patch)])
    if proc.returncode != 0:
        return proc.returncode

    if check_only:
        print("Gralloc standard stream change pending.")
        return 0

    proc = subprocess.run(["git", "-C", str(hardware), "apply", str(patch)])
    return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
