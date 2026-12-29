#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4098: stage the arm64 VM parts of Awai OS (target vm-arm64) in a private source checkout.

Usage: stage-vm-arm64.py [--check] [--updater-feed URL] <source tree root>

Run it last: after the shared source patch profiles, `apply.py --target vm-arm64` and
`stage-standard-apps.py --target vm-arm64`. Everything here belongs to arm64 only, so the PC patches stay as they are.
Every text it replaces must be present exactly once; otherwise it stops. A second run changes nothing.
"""

import argparse
from pathlib import Path
import runpy
import subprocess

HERE = Path(__file__).resolve().parent
PC_AB = HERE.parent / "pc-ab-device"
DEVICE = "virtio_arm64only"
PRODUCT = "lineage_virtio_arm64only"
TREE = f"device/virt/{DEVICE}"
STAGED = f"{TREE}/awai-vm-arm64"
OVERLAY = f"{TREE}/awai-framework-defaults-overlay"
# The value a signed release manifest names for this target. The PC value stays out, so a PC update is never accepted.
MANIFEST_TARGET = "vm-arm64"
# The Updater asks here. Nothing is published for this target, so the feed answers 404 until the owner decides to publish.
FEED = "https://ota.awai.network/v1/vm-arm64/{device}/{incr}/builds.json"
PINS = {
    "device/virt/virtio_arm64": "e333e1459d5430dcf5d364adce60edfaa00f6823",
    TREE: "344b4b79d91f9a22aeb3bd03bfdcd6eb1c96f86f",
}
# The PC AVB patches carry no PC driver; the edit of 01-diskimage.mk below admits arm64.
AVB_PATCHES = (
    ("device/virt/virtio_arm64", "virtio-x86-64-awai-avb-build.patch"),
    ("device/virt/virt-common", "virt-common-awai-vbmeta-stock.patch"),
)
UPDATER = "packages/apps/Updater"
UPDATER_JAVA = f"{UPDATER}/app/src/main/java/org/lineageos/updater"
VENDOR_INHERIT = "$(call inherit-product, vendor/lineage/config/common_full_tablet_wifionly.mk)\n"
DEVICE_INHERIT = f"$(call inherit-product, {TREE}/device.mk)\n"
BOARD_INCLUDE = "include device/virt/virtio_arm64/BoardConfig.mk\n"
# (file, text, replacement)
EDITS = (
    (f"{TREE}/{PRODUCT}.mk", VENDOR_INHERIT,
     "# AWAI-3595: must be set before the vendor/lineage config.\nTARGET_EXCLUDES_AUDIOFX := true\n" + VENDOR_INHERIT),
    (f"{TREE}/{PRODUCT}.mk", DEVICE_INHERIT, DEVICE_INHERIT + f"include {STAGED}/product.mk\n"),
    (f"{TREE}/BoardConfig.mk", BOARD_INCLUDE, f"include {STAGED}/board.mk\n" + BOARD_INCLUDE),
    ("device/virt/virt-common/build/tasks/01-diskimage.mk",
     "ifneq ($(TARGET_ARCH)/$(AB_OTA_UPDATER)/$(BOARD_AVB_ENABLE),x86_64/true/true)",
     "ifneq ($(TARGET_ARCH)/$(AB_OTA_UPDATER)/$(BOARD_AVB_ENABLE),arm64/true/true)"),
    ("device/virt/virt-common/build/tasks/10-bootmgr-defs.mk",
     "ifeq ($(TARGET_PRODUCT),lineage_virtio_x86_64)", f"ifeq ($(TARGET_PRODUCT),{PRODUCT})"),
    ("packages/apps/Launcher3/quickstep/src/com/android/launcher3/taskbar/TaskbarLauncherStateController.java",
     '"Generic_x86_64".equals(Build.DEVICE)', f'"{DEVICE}".equals(Build.DEVICE)'),
    ("packages/apps/SetupWizard/app/src/main/java/org/lineageos/setupwizard/settings/NavigationSettingsActivity.kt",
     'Build.DEVICE == "Generic_x86_64" &&', f'Build.DEVICE == "{DEVICE}" &&'),
    (f"{UPDATER_JAVA}/controller/PcPackagePolicy.java", '"Generic_x86_64".equals(device)', f'"{DEVICE}".equals(device)'),
    (f"{UPDATER_JAVA}/misc/ReleaseManifestVerifier.java",
     '!"pc-x86_64".equals(root.get("target"))', f'!"{MANIFEST_TARGET}".equals(root.get("target"))'),
)
FILE_CONTEXTS = "device/virt/virtio_arm64/sepolicy/vendor/file_contexts"


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)


def patch_state(repo, patch):
    if git(repo, "apply", "--reverse", "--check", str(patch)).returncode == 0:
        return "applied"
    return "pending" if git(repo, "apply", "--check", str(patch)).returncode == 0 else "conflict"


def edited(text, old, new, where):
    """The text with old replaced once, or unchanged if it already has new."""
    if text.count(new) == 1 and text.replace(new, "").count(old) == 0:
        return text
    if text.count(old) != 1:
        raise ValueError(f"{where}: expected exactly once: {old.strip()}")
    return text.replace(old, new)


def staged_files():
    files = {f"{STAGED}/{name}": (HERE / name).read_bytes() for name in ("product.mk", "board.mk")}
    source = PC_AB / "framework-defaults-overlay"
    for path in [source / "framework-defaults-overlay.mk", *sorted((source / "rro").rglob("*"))]:
        if path.is_file():
            files[f"{OVERLAY}/{path.relative_to(source).as_posix()}"] = path.read_bytes()
    return files


def patches(src):
    """The AVB patches still to apply. 01-diskimage.mk is edited after its patch, so its state is read from the edit."""
    pending = []
    for project, name in AVB_PATCHES:
        patch = PC_AB / "patches" / name
        disk = src / project / "build/tasks/01-diskimage.mk"
        if disk.is_file() and EDITS[3][2] in disk.read_text(encoding="utf-8"):
            continue
        state = patch_state(src / project, patch)
        if state == "conflict":
            raise ValueError(f"{project}: {name} does not apply")
        if state == "pending":
            pending.append((src / project, patch))
    return pending


def plan(src):
    """New content of every edited file. The AVB and Updater patches must be in the tree already."""
    out = {}
    for path, old, new in EDITS:
        text = out.get(path) or (src / path).read_text(encoding="utf-8")
        out[path] = edited(text, old, new, path)
    labels = (HERE / "file_contexts").read_text(encoding="utf-8")
    text = (src / FILE_CONTEXTS).read_text(encoding="utf-8")
    out[FILE_CONTEXTS] = text if labels in text else text + labels
    files = {path: text.encode() for path, text in out.items()}
    files.update(staged_files())
    return {path: body for path, body in files.items()
            if not (src / path).is_file() or (src / path).read_bytes() != body}


def requirements(src):
    for project, revision in PINS.items():
        head = git(src / project, "rev-parse", "HEAD").stdout.strip()
        if head != revision or (src / project).resolve() != src / project:
            raise ValueError(f"{project}: expected a private checkout at {revision}")
    for path in (f"{TREE}/awai-standard-apps/product.mk", "device/mainline/generic/awai-bootanimation/product.mk",
                 "packages/apps/AwaiAgentAccess/Android.bp"):
        if not (src / path).is_file():
            raise ValueError(f"stage {path} first")


def run(src, check, feed):
    requirements(src)
    updater = runpy.run_path(str(PC_AB / "updater-feed.py"))
    # updater-feed.py knows only the PC manifest target, so look at the marker before asking it.
    verifier = src / UPDATER_JAVA / "misc/ReleaseManifestVerifier.java"
    ours = verifier.is_file() and EDITS[-1][2] in verifier.read_text(encoding="utf-8")
    pending = patches(src)
    if check:
        if pending or not ours or plan(src):
            raise ValueError("the arm64 VM parts are not fully staged")
        return "staged"
    if not ours:
        updater["configure_release"](src / UPDATER, updater["feed_url"](feed))
    for repo, patch in pending:
        subprocess.run(["git", "-C", str(repo), "apply", str(patch)], check=True)
    changes = plan(src)
    for path, body in changes.items():
        target = src / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(body)
    return f"changed {len(changes)} files"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--updater-feed", default=FEED, help=f"feed URL built into the Updater (default {FEED})")
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    try:
        print(f"vm-arm64: {run(args.source.resolve(), args.check, args.updater_feed)}")
    except (OSError, ValueError, subprocess.CalledProcessError, argparse.ArgumentTypeError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
