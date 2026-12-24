#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Apply the Itonami Launcher pilot to an isolated 7735HS development checkout."""

import filecmp
import os
from pathlib import Path
import shutil
import subprocess
import sys

EXPECTED_LAUNCHER = "3e0e4f1955992788768547ae2c4115537bc957a6"
EXPECTED_WIZARD = "1d158e23847b5d9f9523ce6cfc51df2b0c54f6cd"
EXPECTED_DEVICE = "3d402dc58aa2086a960abd076204836259387a79"


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply-itonami-launcher.py [--check] LINEAGE_SOURCE_ROOT", file=sys.stderr)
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
    wizard = src / "packages/apps/SetupWizard"
    device = src / "device/mainline/generic"
    assets = here / "itonami-launcher"
    launcher_patch = here / "patches/launcher3-itonami-taskbar.patch"
    navigation_patch = here / "patches/setupwizard-itonami-taskbar-navigation.patch"

    if (
        git_rev_parse(device) != EXPECTED_DEVICE
        or git_rev_parse(launcher) != EXPECTED_LAUNCHER
        or git_rev_parse(wizard) != EXPECTED_WIZARD
    ):
        print(
            "Expected the pinned LineageOS Mainline Generic, Launcher3 and SetupWizard revisions.",
            file=sys.stderr,
        )
        return 1

    asset_pairs = (
        (
            assets / "ItonamiTaskbar.java",
            launcher / "quickstep/src/com/android/launcher3/taskbar/ItonamiTaskbar.java",
        ),
        (
            assets / "AwaiLaunchRule.java",
            launcher / "src/com/android/launcher3/util/AwaiLaunchRule.java",
        ),
        (
            assets / "strings.xml",
            launcher / "quickstep/res/values/strings_itonami.xml",
        ),
        (
            assets / "strings-ja.xml",
            launcher / "quickstep/res/values-ja/strings_itonami.xml",
        ),
    )

    for src_asset, dst_asset in asset_pairs:
        if dst_asset.is_symlink() or dst_asset.parent.is_symlink() or (
            dst_asset.exists()
            and (not dst_asset.is_file() or not filecmp.cmp(src_asset, dst_asset, shallow=False))
        ):
            print(f"Refusing to replace a modified Launcher3 file: {dst_asset}", file=sys.stderr)
            return 1

    # Check both patches before either one changes the sources.
    nav_rev = subprocess.run(
        ["git", "-C", str(wizard), "apply", "--reverse", "--check", str(navigation_patch)],
        capture_output=True,
    )
    navigation_applied = nav_rev.returncode == 0
    if not navigation_applied:
        chk = subprocess.run(["git", "-C", str(wizard), "apply", "--check", str(navigation_patch)])
        if chk.returncode != 0:
            return chk.returncode

    launcher_rev = subprocess.run(
        ["git", "-C", str(launcher), "apply", "--reverse", "--check", str(launcher_patch)],
        capture_output=True,
    )
    launcher_applied = launcher_rev.returncode == 0
    if not launcher_applied:
        chk = subprocess.run(["git", "-C", str(launcher), "apply", "--check", str(launcher_patch)])
        if chk.returncode != 0:
            return chk.returncode

    if check_only:
        return 0

    if not launcher_applied:
        proc = subprocess.run(["git", "-C", str(launcher), "apply", str(launcher_patch)])
        if proc.returncode != 0:
            return proc.returncode

    for src_asset, dst_asset in asset_pairs:
        if not dst_asset.is_file():
            dst_asset.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src_asset, dst_asset)
            os.chmod(dst_asset, 0o644)

    if not navigation_applied:
        proc = subprocess.run(["git", "-C", str(wizard), "apply", str(navigation_patch)])
        if proc.returncode != 0:
            return proc.returncode

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
