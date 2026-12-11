#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-3682: close the ADB routes a shipping (user) image must not have.

Usage: apply-shipping-debug-lockdown.py [--check] <source tree root>

Run after apply.py, on the same dedicated source checkout. apply.py does not
call this script: the patches have not been through a build or a boot yet
(see README.md, "Shipping debug lockdown").

--check reports what would happen and changes nothing.
Every patch is checked before any is applied, so a tree that does not match
is left untouched.
"""

from pathlib import Path
import subprocess
import sys

PATCHES = (
    ("device/virt/virt-common", "virt-common-user-no-adb-tcp.patch"),
    ("device/mainline/common", "mainline-common-user-no-insecure-debugging.patch"),
    ("build/make", "build-no-trade-in-mode-trigger.patch"),
)


def parse_args(argv: list[str]) -> tuple[bool, Path]:
    check_only = False
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) != 1 or not args[0]:
        print("usage: apply-shipping-debug-lockdown.py [--check] <source tree root>", file=sys.stderr)
        sys.exit(2)
    return check_only, Path(args[0])


def patch_state(project_dir: Path, patch_path: Path) -> str:
    rev = subprocess.run(
        ["git", "-C", str(project_dir), "apply", "--reverse", "--check", str(patch_path)],
        capture_output=True,
    )
    if rev.returncode == 0:
        return "applied"
    chk = subprocess.run(
        ["git", "-C", str(project_dir), "apply", "--check", str(patch_path)],
        capture_output=True,
    )
    if chk.returncode == 0:
        return "pending"
    return "mismatch"


def main(argv: list[str]) -> int:
    check_only, src = parse_args(argv)
    here = Path(__file__).resolve().parent

    failed = False
    states: list[tuple[str, str, Path, Path, str]] = []
    for project_rel, patch_name in PATCHES:
        project_dir = src / project_rel
        patch_path = here / "patches" / patch_name
        if not project_dir.is_dir():
            print(f"{project_rel}: no such project", file=sys.stderr)
            failed = True
            continue
        state = patch_state(project_dir, patch_path)
        print(f"{project_rel}: {patch_name}: {state}")
        if state == "mismatch":
            failed = True
        states.append((project_rel, patch_name, project_dir, patch_path, state))

    if failed:
        print("nothing applied: at least one project does not match its patch", file=sys.stderr)
        return 1

    if check_only:
        return 0

    for project_rel, patch_name, project_dir, patch_path, _ in states:
        if patch_state(project_dir, patch_path) == "pending":
            proc = subprocess.run(["git", "-C", str(project_dir), "apply", str(patch_path)])
            if proc.returncode != 0:
                return proc.returncode
            print(f"{project_rel}: applied {patch_name}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
