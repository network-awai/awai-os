#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4341: add Agent access to a source tree.

Usage: apply-agent-access.py [--check] <source tree root>

  - copies agent-access/ to packages/apps/AwaiAgentAccess (refuses if a
    different copy is there);
  - applies patches/frameworks-base-adb-ethernet.patch to frameworks/base
    (wireless debugging on an Ethernet-only unit);
  - applies patches/frameworks-base-agent-access-overlay.patch to frameworks/base
    (promotes OP_SYSTEM_ALERT_WINDOW MODE_DEFAULT -> MODE_ALLOWED solely for
    privileged system_ext network.awai.agentaccess, respecting user revocation).

The product still has to list AwaiAgentAccess in PRODUCT_PACKAGES. For an RC
staged from target files, the APK and its allowlist are added like the standard
apps instead (see agent-access/README.md).

--check reports what would happen and changes nothing. Everything is checked
before anything changes.
"""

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
        print("usage: apply-agent-access.py [--check] <source tree root>", file=sys.stderr)
        sys.exit(2)
    return check_only, Path(args[0])


def dirs_identical(src: Path, dst: Path) -> bool:
    if dst.is_symlink() or not dst.is_dir():
        return False
    cmp = filecmp.dircmp(src, dst, ignore=[])
    if cmp.left_only or cmp.right_only or cmp.funny_files or cmp.diff_files:
        return False
    for name in cmp.common_files:
        left_p = src / name
        right_p = dst / name
        if left_p.is_symlink() != right_p.is_symlink():
            return False
        if left_p.is_symlink():
            if os.readlink(left_p) != os.readlink(right_p):
                return False
        elif not filecmp.cmp(left_p, right_p, shallow=False):
            return False
    for name in cmp.common_dirs:
        if not dirs_identical(src / name, dst / name):
            return False
    return True


def main(argv: list[str]) -> int:
    check_only, src = parse_args(argv)
    here = Path(__file__).resolve().parent
    app_src = here / "agent-access"
    app_dst = src / "packages/apps/AwaiAgentAccess"
    fw = src / "frameworks/base"
    patches = [
        here / "patches/frameworks-base-adb-ethernet.patch",
        here / "patches/frameworks-base-agent-access-overlay.patch",
    ]

    if not fw.is_dir():
        print("frameworks/base: no such project", file=sys.stderr)
        return 1

    patch_states: list[tuple[Path, str]] = []
    for patch in patches:
        rev = subprocess.run(
            ["git", "-C", str(fw), "apply", "--reverse", "--check", str(patch)],
            capture_output=True,
        )
        if rev.returncode == 0:
            fw_state = "applied"
        else:
            chk = subprocess.run(
                ["git", "-C", str(fw), "apply", "--check", str(patch)],
                capture_output=True,
            )
            if chk.returncode == 0:
                fw_state = "pending"
            else:
                print(f"frameworks/base: {patch} does not apply; nothing changed", file=sys.stderr)
                return 1
        print(f"frameworks/base: {patch.name}: {fw_state}")
        patch_states.append((patch, fw_state))

    if app_dst.is_symlink():
        print(
            "packages/apps/AwaiAgentAccess exists and differs from agent-access/; nothing changed",
            file=sys.stderr,
        )
        return 1
    if app_dst.exists():
        if dirs_identical(app_src, app_dst):
            app_state = "present"
        else:
            print(
                "packages/apps/AwaiAgentAccess exists and differs from agent-access/; nothing changed",
                file=sys.stderr,
            )
            return 1
    else:
        app_state = "pending"
    print(f"packages/apps/AwaiAgentAccess: {app_state}")

    if check_only:
        return 0

    for patch, fw_state in patch_states:
        if fw_state == "pending":
            proc = subprocess.run(["git", "-C", str(fw), "apply", str(patch)])
            if proc.returncode != 0:
                return proc.returncode
            print(f"frameworks/base: applied {patch.name}")

    if app_state == "pending":
        app_dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(app_src, app_dst, symlinks=True)
        print("packages/apps/AwaiAgentAccess: copied")

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
