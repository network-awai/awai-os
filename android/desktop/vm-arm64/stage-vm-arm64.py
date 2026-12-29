#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4098: give the shared patches the device name of the arm64 VM (target vm-arm64) in a private source checkout.

Usage: stage-vm-arm64.py [--check] <source tree root>

Run it last: after the shared source patch profiles and `stage-build-candidate.py --arch arm64`, which stages the
product itself. The patches name the 7735HS device, Generic_x86_64; this changes that name in the tree, so the PC patches
stay as they are. Every text it replaces must be present exactly once; otherwise it stops. A second run changes nothing.
"""

import argparse
from pathlib import Path

DEVICE = "Generic_arm64"
# The value a signed release manifest names for this target. The PC value stays out, so a PC update is never accepted.
MANIFEST_TARGET = "vm-arm64"
SETUP = "packages/apps/SetupWizard/app/src/main/java/org/lineageos/setupwizard"
UPDATER_JAVA = "packages/apps/Updater/app/src/main/java/org/lineageos/updater"
# (file, text, replacement)
EDITS = (
    *((f"packages/apps/Launcher3/quickstep/src/com/android/launcher3/taskbar/{name}.java",
       '"Generic_x86_64".equals(Build.DEVICE)', f'"{DEVICE}".equals(Build.DEVICE)')
      for name in ("TaskbarLauncherStateController", "ItonamiTaskbar")),
    (f"{SETUP}/settings/NavigationSettingsActivity.kt",
     'Build.DEVICE == "Generic_x86_64" &&', f'Build.DEVICE == "{DEVICE}" &&'),
    (f"{SETUP}/receiver/FactoryResetReceiver.kt", 'Build.DEVICE != "Generic_x86_64" ||', f'Build.DEVICE != "{DEVICE}" ||'),
    (f"{UPDATER_JAVA}/controller/PcPackagePolicy.java", '"Generic_x86_64".equals(device)', f'"{DEVICE}".equals(device)'),
    (f"{UPDATER_JAVA}/misc/ReleaseManifestVerifier.java",
     '!"pc-x86_64".equals(root.get("target"))', f'!"{MANIFEST_TARGET}".equals(root.get("target"))'),
)


def edited(text, old, new, where):
    """The text with old replaced once, or unchanged if it already has new."""
    if text.count(new) == 1 and old not in text:
        return text
    if text.count(old) != 1:
        raise ValueError(f"{where}: expected exactly once: {old}")
    return text.replace(old, new)


def run(src, check):
    changes = {}
    for path, old, new in EDITS:
        file = src / path
        if file.resolve() != file:
            raise ValueError(f"{path}: expected a private file")
        before = file.read_text(encoding="utf-8")
        after = edited(before, old, new, path)
        if after != before:
            changes[file] = after
    if check:
        if changes:
            raise ValueError("the arm64 device name is not fully staged")
        return "staged"
    for file, text in changes.items():
        file.write_text(text, encoding="utf-8")
    return f"changed {len(changes)} files"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    try:
        print(f"vm-arm64: {run(args.source.resolve(), args.check)}")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
