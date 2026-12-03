#!/usr/bin/env python3
"""Stage or remove the dedicated Generic A/B boot build in a private Repo checkout."""

import argparse
from pathlib import Path
import re
import stat
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
GENERIC = "3d402dc58aa2086a960abd076204836259387a79"
VENDOR = "a3baa61e40ab74294ca0063b81155f259c855e6b"
ZSTD = "1bfdf8aef6bdec0e817c1f75aeaf382db22de668"
SEPOLICY = "d61fd80832f558d52de026097d30d695634e8b0f"
SYSTEM_CORE = "65d661b1a536701e8b118be4e9728d7b5ca727c9"
PRODUCT = "lineage_Generic_x86_64_awai_ab"
DEVICE = "device/mainline/generic"
STANDARD_APPS_PRODUCT = f"{DEVICE}/awai-standard-apps/product.mk"
INIT = "services/generic_init/first_stage_init.cpp"


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def original(repo, revision, path):
    return git(repo, "show", f"{revision}:{path}")


def patched_sources(source, originals, patch):
    with tempfile.TemporaryDirectory(prefix=".awai-patch-", dir=source) as temp:
        root = Path(temp)
        # Prevent git apply from interpreting paths relative to an enclosing checkout.
        subprocess.run(["git", "init", "-q"], cwd=root, check=True)
        for path, before in originals.items():
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(before)
        subprocess.run(
            ["git", "apply", "--no-index", str(HERE / patch)],
            cwd=root, check=True,
        )
        for path, before in originals.items():
            staged = (root / path).read_bytes()
            if staged == before:
                raise ValueError(f"{patch} did not change the pinned source: {path}")
            yield path, before, staged


def changes(source, config, action, ota_layout, standard_apps=False):
    device = source / DEVICE
    vendor = source / "vendor/mainline"
    zstd = source / "external/zstd"
    sepolicy = source / "system/sepolicy"
    core = source / "system/core"
    pins = [(device, GENERIC), (vendor, VENDOR), (zstd, ZSTD),
            (sepolicy, SEPOLICY), (core, SYSTEM_CORE)]
    for repo, expected in pins:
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

    yield device / boards, board, board + f"""
ifeq ($(TARGET_PRODUCT),{PRODUCT})
AWAI_GENERIC_AB_BOOT_PACKAGING := true
include {config}
include {fragments}/boot-image-board.mk
{board_extra}endif
""".encode()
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
                 "init.awai_ab_persist.rc", "init_dev_config_override.rc",
                 "sepolicy/awai_ab_persist.te", "sepolicy/awai_hardware_detect.te",
                 "sepolicy/file_contexts", "sepolicy/property_contexts"]:
        yield device / "awai-ab" / name, None, (HERE / name).read_bytes()

    if ota_layout:
        for name in ["dynamic-super-board.mk", "dynamic-super-product.mk"]:
            yield device / "awai-ab" / name, None, (HERE / name).read_bytes()

    display_probes = (
        "services/hardware_detect/hardware_detect.cpp",
        "services/get_display_ppi/get_display_ppi.cpp",
    )
    display_sources = {path: original(device, GENERIC, path) for path in display_probes}
    for path, before, staged in patched_sources(source, display_sources, "handle-display-probe-errors.patch"):
        yield device / path, before, staged

    dynamic_mount = "services/generic_init/dynamic_mount_handler.cpp"
    init_sources = {path: original(vendor, VENDOR, path) for path in (INIT, dynamic_mount)}
    for path, before, staged in patched_sources(source, init_sources, "generic-init-first-stage.patch"):
        yield vendor / path, before, staged
    for name in ["first_stage_awai_ab.h", "first_stage_awai_ab_persist.h"]:
        yield vendor / "services/generic_init" / name, None, (HERE / name).read_bytes()
    bp = original(zstd, ZSTD, "Android.bp")
    for path, before, staged in patched_sources(source, {"Android.bp": bp}, "zstd-vendor-visibility.patch"):
        yield zstd / path, before, staged
    property_contexts = "private/property_contexts"
    labels = original(sepolicy, SEPOLICY, property_contexts)
    for path, before, staged in patched_sources(
        source, {property_contexts: labels}, "early-graphics-property-contexts.patch"
    ):
        yield sepolicy / path, before, staged
    init_rc = "rootdir/init.rc"
    platform_init = original(core, SYSTEM_CORE, init_rc)
    for path, before, staged in patched_sources(
        source, {init_rc: platform_init}, "wait-for-graphics-coldboot.patch"
    ):
        yield core / path, before, staged


def select_changes(source, config, action, ota_layout, standard_apps=False):
    selected = []
    for path, original_bytes, staged_bytes in changes(source, config, action, ota_layout, standard_apps):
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


def apply(action, source, config, ota_layout, standard_apps=False):
    selected = select_changes(source, config, action, ota_layout, standard_apps)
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
    args = parser.parse_args()
    try:
        apply(args.action, args.source.resolve(), args.config.resolve(), args.ota_layout, args.standard_apps)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
