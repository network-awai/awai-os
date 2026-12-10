#!/usr/bin/env python3
"""Stage or remove the dedicated Generic A/B boot build in a private Repo checkout."""

import argparse
from pathlib import Path
import re
import runpy
import stat
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
GENERIC = "3d402dc58aa2086a960abd076204836259387a79"
VENDOR = "a3baa61e40ab74294ca0063b81155f259c855e6b"
ZSTD = "1bfdf8aef6bdec0e817c1f75aeaf382db22de668"
PRODUCT = "lineage_Generic_x86_64_awai_ab"
DEVICE = "device/mainline/generic"
STANDARD_APPS_PRODUCT = f"{DEVICE}/awai-standard-apps/product.mk"
UPDATE_INSTALLER_PRODUCT = f"{DEVICE}/awai-update-installer/product.mk"
INIT = "services/generic_init/first_stage_init.cpp"


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def original(repo, revision, path):
    return git(repo, "show", f"{revision}:{path}")


def patched_source(source, path, before, patch):
    with tempfile.TemporaryDirectory(prefix=".awai-patch-", dir=source) as temp:
        root = Path(temp)
        # Prevent git apply from interpreting paths relative to an enclosing checkout.
        subprocess.run(["git", "init", "-q"], cwd=root, check=True)
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(before)
        subprocess.run(
            ["git", "apply", "--no-index", str(HERE / patch)],
            cwd=root, check=True,
        )
        staged = target.read_bytes()
        if staged == before:
            raise ValueError(f"{patch} did not change the pinned source")
        return staged


def gpu_genfs_contexts(pci_path, nodes):
    trial = runpy.run_path(str(HERE.parents[1] / "pc-ab-device/gpu-sysfs-trial.py"))
    try:
        entries = trial["entries_for"](trial["normalize_path"](pci_path), nodes or trial["DEFAULT_NODES"])
    except trial["TrialError"] as error:
        raise ValueError(str(error)) from error
    return "".join(f"genfscon sysfs {path} u:object_r:{label}:s0\n" for path, label in entries).encode()


def changes(source, config, action, ota_layout, standard_apps=False, update_installer=False, gpu_labels=None, pc_firmware=None):
    device = source / DEVICE
    vendor = source / "vendor/mainline"
    zstd = source / "external/zstd"
    for repo, expected in [(device, GENERIC), (vendor, VENDOR), (zstd, ZSTD)]:
        if git(repo, "rev-parse", "HEAD").decode().strip() != expected:
            raise ValueError(f"{repo}: expected pinned revision {expected}")
        # A symlink to another repository could write outside the candidate.
        if repo.resolve() != repo:
            raise ValueError(f"expected a private real directory: {repo}")
    if not re.fullmatch(r"/[A-Za-z0-9._/+\-]+", str(config)):
        raise ValueError("candidate build config must be a Make-safe absolute path")
    if action != "unstage" and not config.is_file():
        raise ValueError("candidate build config must be an existing file")
    if config.is_relative_to(source):
        raise ValueError("store candidate build inputs outside the source checkout")
    if standard_apps and action != "unstage":
        apps_product = source / STANDARD_APPS_PRODUCT
        if not apps_product.is_file() or apps_product.resolve() != apps_product:
            raise ValueError("stage verified standard apps in the private checkout first")
    if update_installer:
        installer_product = source / UPDATE_INSTALLER_PRODUCT
        if not standard_apps or not ota_layout:
            raise ValueError("the update installer requires the standard apps and signed OTA layout")
        if action != "unstage" and (not installer_product.is_file() or installer_product.resolve() != installer_product):
            raise ValueError("stage the update installer in the private checkout first")

    boards = "Generic_x86_64/BoardConfig.mk"
    products = "AndroidProducts.mk"
    fragments = f"{DEVICE}/awai-ab"
    board = original(device, GENERIC, boards)
    product_list = original(device, GENERIC, products)
    product_file = device / f"Generic_x86_64/{PRODUCT}.mk"
    board_extra = product_extra = ""
    if ota_layout:
        board_extra = f"include {fragments}/dynamic-super-board.mk\n"
        product_extra = f"include {fragments}/dynamic-super-product.mk\n"
    if standard_apps:
        product_extra += f"$(call inherit-product, {STANDARD_APPS_PRODUCT})\n"
    if update_installer:
        product_extra += f"$(call inherit-product, {UPDATE_INSTALLER_PRODUCT})\n"

    if pc_firmware is not None:
        firmware_tool = runpy.run_path(str(HERE.parents[1] / "pc-ab-device/pc-firmware.py"))
        payload = firmware_tool["installed_files"](firmware_tool["pinned_files"](pc_firmware, generic=True))
        staged_firmware = f"{fragments}/pc-firmware"
        mapping = []
        for name, content in sorted(payload.items()):
            mapping.append(f"    {staged_firmware}/{name}:$(TARGET_COPY_OUT_VENDOR)/{name}")
            yield source / staged_firmware / name, None, content
        continuation = " \\"
        firmware_makefile = "\n".join(["PRODUCT_COPY_FILES +=" + continuation,
                                        (continuation + "\n").join(mapping)])
        yield source / staged_firmware / "firmware.mk", None, (firmware_makefile + "\n").encode()
        product_extra += f"include {staged_firmware}/firmware.mk\n"

    yield device / boards, board, board + f"""
ifeq ($(TARGET_PRODUCT),{PRODUCT})
AWAI_GENERIC_AB_BOOT_PACKAGING := true
include {config}
include {fragments}/boot-image-board.mk
{board_extra}endif
""".encode()
    # Keep the platform default for panels whose nominal 60 Hz mode is slightly higher.
    properties = "configs/properties/vendor.prop"
    vendor_properties = original(device, GENERIC, properties)
    restriction = b"ro.surface_flinger.enable_frame_rate_override=false\n"
    if vendor_properties.splitlines(keepends=True).count(restriction) != 1:
        raise ValueError("unexpected pinned SurfaceFlinger frame-rate configuration")
    yield device / properties, vendor_properties, vendor_properties.replace(restriction, b"")

    yield device / products, product_list, product_list + f"""
PRODUCT_MAKEFILES += $(LOCAL_DIR)/Generic_x86_64/{PRODUCT}.mk
COMMON_LUNCH_CHOICES += {PRODUCT}-userdebug
""".encode()
    yield product_file, None, f"""# SPDX-License-Identifier: Apache-2.0
$(call inherit-product, {DEVICE}/Generic_x86_64/lineage_Generic_x86_64.mk)

AWAI_GENERIC_AB_BOOT_PACKAGING := true
include {fragments}/boot-image-product.mk
{product_extra}PRODUCT_NAME := {PRODUCT}
PRODUCT_DEVICE := Generic_x86_64
""".encode()

    for name in ["boot-image-board.mk", "boot-image-product.mk", "fstab.generic_awai_ab",
                 "init.awai_ab_persist.rc", "sepolicy/awai_ab_persist.te", "sepolicy/file_contexts",
                 "sepolicy/service_contexts"]:
        yield device / "awai-ab" / name, None, (HERE / name).read_bytes()

    policy = device / "awai-ab" / "sepolicy"
    gpu_identity = (HERE / "sepolicy/awai_gpu_identity.te").read_bytes() if gpu_labels is not None else None
    yield policy / "genfs_contexts", None, gpu_labels
    yield policy / "awai_gpu_identity.te", None, gpu_identity

    if ota_layout:
        for name in ["dynamic-super-board.mk", "dynamic-super-product.mk"]:
            yield device / "awai-ab" / name, None, (HERE / name).read_bytes()

    init = original(vendor, VENDOR, INIT)
    yield vendor / INIT, init, patched_source(source, INIT, init, "generic-init-first-stage.patch")
    for name in ["first_stage_awai_ab.h", "first_stage_awai_ab_persist.h"]:
        yield vendor / "services/generic_init" / name, None, (HERE / name).read_bytes()
    bp = original(zstd, ZSTD, "Android.bp")
    yield zstd / "Android.bp", bp, patched_source(source, "Android.bp", bp, "zstd-vendor-visibility.patch")


def select_changes(source, config, action, ota_layout, standard_apps=False, update_installer=False, gpu_labels=None, pc_firmware=None):
    selected = []
    for path, original_bytes, staged_bytes in changes(source, config, action, ota_layout, standard_apps,
                                                     update_installer, gpu_labels, pc_firmware):
        # Refuse symlinks, directories and local content even if unrelated paths are dirty.
        if path.resolve() != path or (path.exists() and not path.is_file()):
            raise ValueError(f"refusing unexpected filesystem entry: {path}")
        current = path.read_bytes() if path.exists() else None
        if current not in (original_bytes, staged_bytes):
            raise ValueError(f"refusing to overwrite local content: {path}")
        desired = original_bytes if action == "unstage" else staged_bytes
        if current != desired:
            selected.append((path, desired))
    return selected


def apply(action, source, config, ota_layout, standard_apps=False, update_installer=False, gpu_labels=None, pc_firmware=None):
    selected = select_changes(source, config, action, ota_layout, standard_apps, update_installer, gpu_labels, pc_firmware)
    if action == "check":
        if selected:
            raise ValueError("candidate staging is incomplete")
        return
    for path, content in selected:
        if content is None:
            path.unlink()
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        mode = stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o644
        with tempfile.TemporaryDirectory(prefix=".awai-source-", dir=path.parent) as temp:
            replacement = Path(temp) / path.name
            replacement.write_bytes(content)
            replacement.chmod(mode)
            replacement.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("stage", "check", "unstage"))
    parser.add_argument("source", type=Path, help="private pinned Android Repo checkout")
    parser.add_argument("config", type=Path, help="candidate board inputs outside source checkout")
    parser.add_argument("--ota-layout", action="store_true",
                        help="stage single-super classic A/B target-files settings")
    parser.add_argument("--standard-apps", action="store_true",
                        help="inherit previously staged, verified standard apps in this product")
    parser.add_argument("--update-installer", action="store_true",
                        help="inherit the separately staged product installer")
    parser.add_argument("--gpu-pci-path", help="GPU function path observed on the shipment hardware")
    parser.add_argument("--gpu-drm-node", action="append",
                        help="observed card or render node name; defaults to card0 and renderD128")
    parser.add_argument("--pc-firmware", type=Path,
                        help="linux-firmware checkout containing the pinned Radeon and Realtek inputs")
    args = parser.parse_args()
    if args.gpu_drm_node and not args.gpu_pci_path:
        parser.error("--gpu-drm-node requires --gpu-pci-path")
    try:
        gpu_labels = gpu_genfs_contexts(args.gpu_pci_path, args.gpu_drm_node) if args.gpu_pci_path else None
        apply(args.action, args.source.resolve(), args.config.resolve(), args.ota_layout, args.standard_apps,
              args.update_installer, gpu_labels, args.pc_firmware)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
