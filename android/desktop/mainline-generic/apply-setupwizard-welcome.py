#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Apply the Awai SetupWizard welcome and factory-reset lockdown patches."""

import filecmp
import os
from pathlib import Path
import shutil
import subprocess
import sys

EXPECTED_DEVICE = "3d402dc58aa2086a960abd076204836259387a79"
EXPECTED_WIZARD = "1d158e23847b5d9f9523ce6cfc51df2b0c54f6cd"
PATCH_NAMES = (
    "setupwizard-awai-desktop-welcome",
    "setupwizard-close-factory-reset",
    "setupwizard-awai-minimal-branding",
    "setupwizard-region-time-zone",
)


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply-setupwizard-welcome.py [--check] LINEAGE_SOURCE_ROOT", file=sys.stderr)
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
    wizard = src / "packages/apps/SetupWizard"
    device = src / "device/mainline/generic"
    mark = here / "../../client/assets/awai-startup-mark.png"
    drawables = wizard / "app/src/main/res/drawable-nodpi"
    destination = drawables / "awai_desktop_welcome_mark.png"

    if git_rev_parse(device) != EXPECTED_DEVICE or git_rev_parse(wizard) != EXPECTED_WIZARD:
        print("Expected the pinned LineageOS Mainline Generic and SetupWizard revisions.", file=sys.stderr)
        return 1

    if (
        drawables.is_symlink()
        or destination.is_symlink()
        or (
            destination.exists()
            and (not destination.is_file() or not filecmp.cmp(mark, destination, shallow=False))
        )
    ):
        print("Existing SetupWizard logo destination differs from the Awai input.", file=sys.stderr)
        return 1

    # Check every patch before one changes the sources. They touch different files.
    missing: list[Path] = []
    for name in PATCH_NAMES:
        patch = here / "patches" / f"{name}.patch"
        rev = subprocess.run(
            ["git", "-C", str(wizard), "apply", "--reverse", "--check", str(patch)],
            capture_output=True,
        )
        if rev.returncode != 0:
            chk = subprocess.run(["git", "-C", str(wizard), "apply", "--check", str(patch)])
            if chk.returncode != 0:
                return chk.returncode
            missing.append(patch)

    if check_only:
        return 0

    if not destination.is_file():
        drawables.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(mark, destination)
        os.chmod(destination, 0o644)

    for patch in missing:
        proc = subprocess.run(["git", "-C", str(wizard), "apply", str(patch)])
        if proc.returncode != 0:
            return proc.returncode

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
