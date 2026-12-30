#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-3586: apply the Awai PC A/B patches to a LineageOS source tree.

Usage: apply.py [--check] [--target ID] <source tree root>

--target names an entry of ../products.json. A target without pcHardware gets the shared patches only, and a tree that
already carries a PC patch is refused for it (AWAI-4808). Without --target: the older virtio PC build, which is the PC
target plus VIRTIO_PC_APPS_PATCH.
"""

import fnmatch
import json
import os
from pathlib import Path
import subprocess
import sys

MARKER_GLOBS = ("*.cfg", "*contexts", "*.mk")

PRODUCTS = Path(__file__).resolve().parent.parent / "products.json"

VIRTIO_COMMON_PATCHES = (
    ("device/virt/virtio-common", "virtio-common-awai-partition-labels.patch", "AWAI-3586: label partitions by GPT name"),
    ("device/virt/virtio-common", "virtio-common-awai-pc.patch", "AWAI-3586: Intel NIC drivers are modules"),
    ("device/virt/virtio-common", "virtio-common-rtw89-8851be.patch", "AWAI-4092: RTL8851BE load order"),
    ("device/virt/virtio-common", "virtio-common-aw-mesa-sphal.patch", "AWAI-3686: label the Mesa Gallium and RADV DRM dependencies"),
    ("device/virt/virtio-common", "virtio-common-aw-mesa-drm-labels.patch", "AWAI-3600: label current Mesa DRM dependencies"),
    ("device/virt/virtio-common", "virtio-common-awai-pc-gpu-sysfs.patch", "AWAI-4090 Awai PC, Ryzen 5 6600H iGPU"),
    ("device/virt/virtio-common", "virtio-common-awai-apps.patch", "AWAI-4094: preinstall Awai Home and Awai Store"),
    ("device/virt/virtio-common", "virtio-common-awai-userdata-grow.patch", "AWAI-4332: grow /data"),
    ("device/virt/virtio-common", "virtio-common-awai-wagara-icon-overlays.patch", "AWAI-3595: Awai OS RC 148+ wagara mon launcher icon RRO overlays"),
)

# Drivers, firmware loading and SELinux labels for PC hardware (Radeon, Realtek and Intel NICs). Only for a target with
# pcHardware=true. Every other patch in this file is shared by all targets, except VIRTIO_PC_APPS_PATCH.
PC_ONLY_PATCHES = frozenset({
    "virtio-common-awai-pc.patch",
    "virtio-common-rtw89-8851be.patch",
    "virtio-common-aw-mesa-sphal.patch",
    "virtio-common-aw-mesa-drm-labels.patch",
    "virtio-common-awai-pc-gpu-sysfs.patch",
})
# Defines AwaiHome and AwaiStore for the older virtio PC build. Other targets get every app, Home included, from
# mainline-standard-apps/stage-standard-apps.py; two modules of one name stop the build (AWAI-4098).
VIRTIO_PC_APPS_PATCH = "virtio-common-awai-apps.patch"

LAUNCHER3_PATCHES = (
    "launcher3-home-priority-fallback.patch",
    "launcher3-taskbar-single-app-without-recents.patch",
)

SETTINGS_PATCHES = ("settings-internet-skip-keyboard.patch", "settings-screen-reader-in-setup.patch")
DOCUMENTSUI_PATCH = "documentsui-overlayable-launcher-icons.patch"

VIRT_COMMON_PATCHES = (
    ("device/virt/virt-common", "virt-common-awai-pc.patch", "awai_find_part"),
    ("device/virt/virt-common", "virt-common-awai-boot-name.patch", "AWAI-3747: use the release name"),
)

VENDOR_LINEAGE_PATCHES = (
    "vendor-lineage-no-ota-downgrade.patch",
    "vendor-lineage-kernel-output-prefix.patch",
    "vendor-lineage-stats-default-off.patch",
    "vendor-lineage-exclude-audiofx.patch",
    "vendor-lineage-no-upstream-legal-link.patch",
)
LINEAGE_SDK_PATCH = "lineage-sdk-no-trust-welcome.patch"
# AudioFX overrides MusicFX, so without AudioFX the image would get MusicFX in its place (AWAI-4866).
BUILD_MAKE_PATCH = "build-exclude-musicfx.patch"


def parse_args(argv: list[str]) -> tuple[bool, str | None, Path]:
    check_only = False
    target_id = None
    args = list(argv)
    if args and args[0] == "--check":
        check_only = True
        args = args[1:]
    if len(args) >= 2 and args[0] == "--target":
        target_id = args[1]
        args = args[2:]
    if len(args) != 1 or not args[0] or args[0].startswith("--"):
        print("usage: apply.py [--check] [--target ID] <source tree root>", file=sys.stderr)
        sys.exit(2)
    return check_only, target_id, Path(args[0])


def load_target(target_id: str | None, products: Path = PRODUCTS) -> dict:
    data = json.loads(products.read_text(encoding="utf-8"))
    wanted = target_id or data["defaultTarget"]
    found = [target for target in data["targets"] if target["id"] == wanted]
    if len(found) != 1:
        print(f"unknown target {wanted}; {products.name} has: {', '.join(t['id'] for t in data['targets'])}", file=sys.stderr)
        raise SystemExit(2)
    if type(found[0].get("pcHardware")) is not bool:
        print(f"target {wanted}: pcHardware must be true or false", file=sys.stderr)
        raise SystemExit(2)
    return {**found[0], "virtioApps": target_id is None}


def virtio_common_patches(src: Path, target: dict) -> tuple[tuple[str, str, str], ...]:
    """The ordered virtio-common patches of a target. Without PC hardware, no PC patch may be in the tree either."""
    if target.get("virtioApps"):
        return VIRTIO_COMMON_PATCHES
    without = {VIRTIO_PC_APPS_PATCH} if target["pcHardware"] else PC_ONLY_PATCHES | {VIRTIO_PC_APPS_PATCH}
    for project_rel, patch_name, marker in VIRTIO_COMMON_PATCHES:
        if patch_name in without and has_marker(src / project_rel, marker):
            print(f"{project_rel}: has {patch_name}, which target {target['id']} must not carry; use a clean tree", file=sys.stderr)
            raise SystemExit(1)
    return tuple(entry for entry in VIRTIO_COMMON_PATCHES if entry[1] not in without)


def git_apply_check(repo: Path, patch: Path, *, reverse: bool = False) -> bool:
    cmd = ["git", "-C", str(repo), "apply"]
    if reverse:
        cmd.append("--reverse")
    cmd.extend(["--check", str(patch)])
    return subprocess.run(cmd, capture_output=True).returncode == 0


def git_apply(repo: Path, patch: Path) -> None:
    subprocess.run(["git", "-C", str(repo), "apply", "--check", str(patch)], check=True)
    subprocess.run(["git", "-C", str(repo), "apply", str(patch)], check=True)


def has_marker(project_dir: Path, marker: str) -> bool:
    marker_bytes = marker.encode("utf-8")
    for root, dirs, files in os.walk(project_dir):
        dirs[:] = [d for d in dirs if d != ".git"]
        for name in files:
            if any(fnmatch.fnmatchcase(name, pattern) for pattern in MARKER_GLOBS):
                file_path = Path(root) / name
                try:
                    if marker_bytes in file_path.read_bytes():
                        return True
                except OSError:
                    continue
    return False


def select_fstab_patch(virtio: Path, patches_dir: Path) -> Path | None:
    for candidate in ("virtio-userdata.patch", "virtio-userdata-block-checkpoint.patch"):
        patch = patches_dir / candidate
        if git_apply_check(virtio, patch, reverse=True):
            return None
        if git_apply_check(virtio, patch):
            return patch
    print(
        "virtio-common: unsupported userdata fstab; cannot preserve existing mount options",
        file=sys.stderr,
    )
    raise SystemExit(1)


def apply_marked(src: Path, patches_dir: Path, project_rel: str, patch_name: str, marker: str, check_only: bool) -> bool:
    project_dir = src / project_rel
    patch = patches_dir / patch_name
    if not project_dir.is_dir():
        print(f"no {project_dir}", file=sys.stderr)
        raise SystemExit(1)
    if has_marker(project_dir, marker):
        print(f"{project_rel}: already applied")
        return False
    if check_only:
        proc = subprocess.run(["git", "-C", str(project_dir), "apply", "--check", str(patch)])
        if proc.returncode != 0:
            raise SystemExit(proc.returncode)
        print(f"{project_rel}: pending {patch_name}")
        return True
    git_apply(project_dir, patch)
    print(f"{project_rel}: applied")
    return True


def main(argv: list[str]) -> int:
    check_only, target_id, src = parse_args(argv)
    target = load_target(target_id)
    here = Path(__file__).resolve().parent
    patches_dir = here / "patches"
    virtio = src / "device/virt/virtio-common"
    checkpoint_patch = patches_dir / "virtio-userdata-ext4-checkpoint.patch"
    wait_patch = patches_dir / "virtio-userdata-ext4-checkpoint-wait.patch"

    if not virtio.is_dir():
        print(f"no {virtio}", file=sys.stderr)
        return 1

    fstab_patch: Path | None = None
    if git_apply_check(virtio, wait_patch, reverse=True):
        userdata_wait_applied = True
    else:
        userdata_wait_applied = False
        fstab_patch = select_fstab_patch(virtio, patches_dir)

    awai_pc_pending = False
    sphal_pending = False
    for project_rel, patch_name, marker in virtio_common_patches(src, target):
        if check_only and awai_pc_pending and patch_name in (
            "virtio-common-rtw89-8851be.patch",
            "virtio-common-aw-mesa-sphal.patch",
            "virtio-common-aw-mesa-drm-labels.patch",
        ):
            print(f"{project_rel}: pending {patch_name} (after virtio-common-awai-pc.patch)")
            continue
        if check_only and sphal_pending and patch_name == "virtio-common-aw-mesa-drm-labels.patch":
            print(f"{project_rel}: pending {patch_name} (after virtio-common-aw-mesa-sphal.patch)")
            continue
        changed = apply_marked(src, patches_dir, project_rel, patch_name, marker, check_only)
        if patch_name == "virtio-common-awai-pc.patch" and changed:
            awai_pc_pending = True
        if patch_name == "virtio-common-aw-mesa-sphal.patch" and changed:
            sphal_pending = True

    # Lower the built-in Launcher3 HOME priority and keep its taskbar functional with Awai Home.
    launcher3 = src / "packages/apps/Launcher3"
    if not launcher3.is_dir():
        print(f"no {launcher3}", file=sys.stderr)
        return 1
    for name in LAUNCHER3_PATCHES:
        patch = patches_dir / name
        if git_apply_check(launcher3, patch, reverse=True):
            print(f"packages/apps/Launcher3 {name}: already applied")
        elif check_only:
            subprocess.run(["git", "-C", str(launcher3), "apply", "--check", str(patch)], check=True)
            print(f"packages/apps/Launcher3 {name}: pending")
        else:
            git_apply(launcher3, patch)
            print(f"packages/apps/Launcher3 {name}: applied")

    # The setup in Settings: keyboard focus on its Internet page, our screen reader on its accessibility page.
    settings = src / "packages/apps/Settings"
    for name in SETTINGS_PATCHES:
        patch = patches_dir / name
        if git_apply_check(settings, patch, reverse=True):
            print(f"packages/apps/Settings {name}: already applied")
        elif check_only:
            subprocess.run(["git", "-C", str(settings), "apply", "--check", str(patch)], check=True)
            print(f"packages/apps/Settings {name}: pending")
        else:
            git_apply(settings, patch)
            print(f"packages/apps/Settings {name}: applied")

    # Allow Awai OS wagara mon launcher icon RROs to overlay DocumentsUI icons.
    documentsui = src / "packages/apps/DocumentsUI"
    if not documentsui.is_dir():
        print(f"no {documentsui}", file=sys.stderr)
        return 1
    documentsui_patch = patches_dir / DOCUMENTSUI_PATCH
    if git_apply_check(documentsui, documentsui_patch, reverse=True):
        print("packages/apps/DocumentsUI: overlayable launcher icons already applied")
    elif check_only:
        subprocess.run(["git", "-C", str(documentsui), "apply", "--check", str(documentsui_patch)], check=True)
        print("packages/apps/DocumentsUI: overlayable launcher icons pending")
    else:
        git_apply(documentsui, documentsui_patch)
        print("packages/apps/DocumentsUI: overlayable launcher icons applied")

    for project_rel, patch_name, marker in VIRT_COMMON_PATCHES:
        apply_marked(src, patches_dir, project_rel, patch_name, marker, check_only)

    if fstab_patch is not None:
        if check_only:
            print(f"virtio-common userdata fstab: pending ({fstab_patch.name})")
        else:
            subprocess.run(["git", "-C", str(virtio), "apply", str(fstab_patch)], check=True)
            print("virtio-common userdata fstab: applied")
    else:
        print("virtio-common userdata fstab: already applied")

    if not userdata_wait_applied:
        if check_only:
            if fstab_patch is None:
                if not git_apply_check(virtio, checkpoint_patch, reverse=True):
                    subprocess.run(["git", "-C", str(virtio), "apply", "--check", str(checkpoint_patch)], check=True)
                    print("virtio-common ext4 userdata checkpoint: pending")
                else:
                    subprocess.run(["git", "-C", str(virtio), "apply", "--check", str(wait_patch)], check=True)
                    print("virtio-common ext4 userdata checkpoint device wait: pending")
            else:
                print("virtio-common ext4 userdata checkpoint: pending (after userdata fstab)")
        else:
            # The older fstab selects ext4 on a blank NVMe but has no data checkpoint.
            if not git_apply_check(virtio, checkpoint_patch, reverse=True):
                git_apply(virtio, checkpoint_patch)
                print("virtio-common ext4 userdata checkpoint: enabled")
            # fs_mgr creates dm-bow before mounting. Wait for its device node to appear.
            git_apply(virtio, wait_patch)
            print("virtio-common ext4 userdata checkpoint device wait: enabled")

    # These patches apply only in the source checkout prepared for Awai PC.
    for project, name in [("vendor/lineage", n) for n in VENDOR_LINEAGE_PATCHES] + [("lineage-sdk", LINEAGE_SDK_PATCH), ("build/make", BUILD_MAKE_PATCH)]:
        tree, patch = src / project, patches_dir / name
        if git_apply_check(tree, patch, reverse=True):
            print(f"{project} {name}: already applied")
        elif check_only:
            subprocess.run(["git", "-C", str(tree), "apply", "--check", str(patch)], check=True)
            print(f"{project} {name}: pending")
        else:
            git_apply(tree, patch)
            print(f"{project} {name}: applied")

    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except subprocess.CalledProcessError as exc:
        raise SystemExit(exc.returncode)
