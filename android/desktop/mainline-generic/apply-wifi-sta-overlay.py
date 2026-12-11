#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4283: install /vendor/etc/wifi/wpa_supplicant_overlay.conf with
p2p_disabled=1.

With P2P enabled on the station interface, the supplicant registers the first
wlan0 it adds as a P2P object, the station lookup that follows fails, and
Wi-Fi turns itself off on the first start.
"""

from pathlib import Path
import subprocess
import sys

EXPECTED_COMMON = "e237088ec3475c6b93e7148bdcc32218e36f782f"
PATCH_NAME = "mainline-common-wifi-sta-p2p-disabled.patch"


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply-wifi-sta-overlay.py [--check] LINEAGE_SOURCE_ROOT", file=sys.stderr)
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
    common = src / "device/mainline/common"
    patch = here / "patches" / PATCH_NAME

    if git_rev_parse(common) != EXPECTED_COMMON:
        print("Expected the pinned LineageOS Mainline common device revision.", file=sys.stderr)
        return 1

    if git_apply_check(common, patch, reverse=True):
        print("Wi-Fi station overlay already applied.")
        return 0

    proc = subprocess.run(["git", "-C", str(common), "apply", "--check", str(patch)])
    if proc.returncode != 0:
        return proc.returncode

    if check_only:
        print("Wi-Fi station overlay pending.")
        return 0

    proc = subprocess.run(["git", "-C", str(common), "apply", str(patch)])
    return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
