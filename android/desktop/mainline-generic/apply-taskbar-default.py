#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-3061: apply Launcher3 taskbar defaults to an isolated Mainline Generic PC
development checkout.
"""

from pathlib import Path
import subprocess
import sys

EXPECTED_LAUNCHER = "3e0e4f1955992788768547ae2c4115537bc957a6"
EXPECTED_DEVICE = "3d402dc58aa2086a960abd076204836259387a79"
PATCH_NAMES = (
    "launcher3-pin-taskbar-by-default",
    "launcher3-show-pinned-taskbar-on-home",
)


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply-taskbar-default.py [--check] LINEAGE_SOURCE_ROOT", file=sys.stderr)
        sys.exit(2)
    return check_only, Path(args[0])


def git_rev_parse(repo: Path) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
    )
    return proc.stdout.strip() if proc.returncode == 0 else ""


def main(argv: list[str]) -> int:
    check_only, src = parse_args(argv)
    here = Path(__file__).resolve().parent
    launcher = src / "packages/apps/Launcher3"
    device = src / "device/mainline/generic"

    if git_rev_parse(device) != EXPECTED_DEVICE or git_rev_parse(launcher) != EXPECTED_LAUNCHER:
        print("Expected the pinned LineageOS Mainline Generic and Launcher3 revisions.", file=sys.stderr)
        return 1

    pending: list[str] = []
    for name in PATCH_NAMES:
        patch = here / "patches" / f"{name}.patch"
        rev = subprocess.run(
            ["git", "-C", str(launcher), "apply", "--reverse", "--check", str(patch)],
            capture_output=True,
        )
        if rev.returncode != 0:
            pending.append(str(patch))

    if not pending:
        print("Launcher3 taskbar patches already applied.")
        return 0

    proc = subprocess.run(["git", "-C", str(launcher), "apply", "--check", *pending])
    if proc.returncode != 0:
        return proc.returncode

    if check_only:
        print("Launcher3 taskbar patches pending.")
        return 0

    proc = subprocess.run(["git", "-C", str(launcher), "apply", *pending])
    return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
