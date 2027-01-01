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
PROTECTED = HERE / "protected-v3"
GENERIC = "3d402dc58aa2086a960abd076204836259387a79"
VENDOR = "a3baa61e40ab74294ca0063b81155f259c855e6b"
ZSTD = "1bfdf8aef6bdec0e817c1f75aeaf382db22de668"
# Only --protected-boot changes these projects.
SEPOLICY = "d61fd80832f558d52de026097d30d695634e8b0f"
SYSTEM_CORE = "65d661b1a536701e8b118be4e9728d7b5ca727c9"
# One A/B layer for both architectures; x86_64 is the shipping PC, arm64 the virtual machine of AWAI-4098.
ARCHES = ("x86_64", "arm64")
DEVICE = "device/mainline/generic"
STANDARD_APPS_PRODUCT = f"{DEVICE}/awai-standard-apps/product.mk"
UPDATE_INSTALLER_PRODUCT = f"{DEVICE}/awai-update-installer/product.mk"
# A virtual machine has none of these phone, board and PC card GPUs. Mesa's Android.mk has no module name for two of the
# drivers, and the AMD ones need a newer libdrm than the pinned source has.
ABSENT_GPU_DRIVERS = ("asahi broadcom etnaviv freedreno imagination lima panfrost tegra v3d vc4 "
                      "amd nouveau r300 r600 radeonsi")
BOOT_ANIMATION_PRODUCT = f"{DEVICE}/awai-bootanimation/product.mk"
INIT = "services/generic_init/first_stage_init.cpp"
# AWAI-4297: an A/B OTA build ships the release Updater and refuses OTA downgrades in every build type.
PC_AB = HERE.parents[1] / "pc-ab-device"
UPDATER = "packages/apps/Updater"
VENDOR_LINEAGE = "vendor/lineage"
NO_DOWNGRADE = PC_AB / "patches/vendor-lineage-no-ota-downgrade.patch"
DYNAMIC_MOUNT = "services/generic_init/dynamic_mount_handler.cpp"
# AWAI-4332: grow /data to the size of its partition after a one-time move of p13 behind p14.
USERDATA_GROW = PC_AB / "userdata-grow"
USERDATA_GROW_FILES = ["Android.bp", "awai_userdata_grow.c", "awai_userdata_grow.rc", "sepolicy/awai_userdata_grow.te",
                       "sepolicy/file_contexts", "sepolicy/property_contexts"]
# AWAI-3595: wagara mon launcher icon RRO overlays for RC 146+.
WAGARA_OVERLAYS = PC_AB / "wagara-icon-overlays"
# AWAI-4593 / AWAI-4683: framework-res defaults RRO (Kagitaba CredentialProviderService + Burauza browser).
FRAMEWORK_DEFAULTS_OVERLAY = PC_AB / "framework-defaults-overlay"


def wagara_overlay_files():
    files = ["wagara-icon-overlays.mk"]
    for p in sorted((WAGARA_OVERLAYS / "rro").rglob("*")):
        if p.is_file():
            files.append(p.relative_to(WAGARA_OVERLAYS).as_posix())
    return files


def framework_defaults_overlay_files():
    files = ["framework-defaults-overlay.mk"]
    for p in sorted((FRAMEWORK_DEFAULTS_OVERLAY / "rro").rglob("*")):
        if p.is_file():
            files.append(p.relative_to(FRAMEWORK_DEFAULTS_OVERLAY).as_posix())
    return files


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
            ["git", "apply", "--no-index", str(patch)],
            cwd=root, check=True,
        )
        for path, before in originals.items():
            staged = (root / path).read_bytes()
            if staged == before:
                raise ValueError(f"{patch.name} did not change the pinned source: {path}")
            yield path, before, staged


def candidate_file(name, protected_boot):
    """Return the protected v3 file if this is a protected build and it has one."""
    if protected_boot and (PROTECTED / name).is_file():
        return PROTECTED / name
    return HERE / name


def gpu_genfs_contexts(pci_path, nodes):
    trial = runpy.run_path(str(HERE.parents[1] / "pc-ab-device/gpu-sysfs-trial.py"))
    try:
        entries = trial["entries_for"](trial["normalize_path"](pci_path), nodes or trial["DEFAULT_NODES"])
    except trial["TrialError"] as error:
        raise ValueError(str(error)) from error
    return "".join(f"genfscon sysfs {path} u:object_r:{label}:s0\n" for path, label in entries).encode()


# The display of the arm64 VM; test_stage_build_candidate.py holds the runner to it.
# QEMU's `virt` machine started from a device tree has its PCI root here.
VM_GPU = "/devices/platform/4010000000.pcie/pci0000:00/0000:00:02.0"


def vm_gpu_genfs_contexts():
    """The labels of the PC's GPU, for the VM's display. Its DRM nodes belong to the virtio device below the PCI function."""
    entries_for = runpy.run_path(str(HERE.parents[1] / "pc-ab-device/gpu-sysfs-trial.py"))["entries_for"]
    entries = [entry for entry in entries_for(VM_GPU) if not entry[0].startswith(f"{VM_GPU}/drm")]
    entries += [entry for entry in entries_for(f"{VM_GPU}/virtio0") if entry[0].startswith(f"{VM_GPU}/virtio0/drm")]
    return "".join(f"genfscon sysfs {path} u:object_r:{label}:s0\n" for path, label in entries).encode()


def changes(source, config, action, ota_layout, standard_apps=False, update_installer=False, gpu_labels=None, pc_firmware=None, protected_boot=False,
            arch="x86_64"):
    if arch not in ARCHES:
        raise ValueError(f"unknown architecture {arch}")
    if arch != "x86_64" and (pc_firmware is not None or gpu_labels is not None):
        raise ValueError("PC firmware and GPU labels are for the x86_64 PC only")
    if arch == "arm64":
        gpu_labels = vm_gpu_genfs_contexts()
    name_of_device = f"Generic_{arch}"
    product = f"lineage_{name_of_device}_awai_ab"
    device = source / DEVICE
    vendor = source / "vendor/mainline"
    zstd = source / "external/zstd"
    pins = [(device, GENERIC), (vendor, VENDOR), (zstd, ZSTD)]
    if protected_boot:
        sepolicy = source / "system/sepolicy"
        core = source / "system/core"
        pins += [(sepolicy, SEPOLICY), (core, SYSTEM_CORE)]
    for repo, expected in pins:
        if git(repo, "rev-parse", "HEAD").decode().strip() != expected:
            raise ValueError(f"{repo}: expected pinned revision {expected}")
        # A symlink to another repository could write outside the candidate.
        if repo.resolve() != repo:
            raise ValueError(f"expected a private real directory: {repo}")
    if not re.fullmatch(r"/[A-Za-z0-9._/+\-]+", str(config)):
        raise ValueError("candidate build config must be a Make-safe absolute path")
    if not config.is_file():
        raise ValueError("candidate build config must be an existing file")
    if config.is_relative_to(source):
        raise ValueError("store candidate build inputs outside the source checkout")
    if standard_apps and action != "unstage":
        apps_product = source / STANDARD_APPS_PRODUCT
        if not apps_product.is_file() or apps_product.resolve() != apps_product:
            raise ValueError("stage verified standard apps in the private checkout first")
    # The shipping image has both.
    if (standard_apps or arch == "arm64") and action != "unstage":
        for path in (BOOT_ANIMATION_PRODUCT, "packages/apps/AwaiAgentAccess/Android.bp"):
            if not (source / path).is_file():
                raise ValueError(f"apply the source patch profile that adds {path} first")
    if update_installer:
        installer_product = source / UPDATE_INSTALLER_PRODUCT
        if not standard_apps or not ota_layout:
            raise ValueError("the update installer requires the standard apps and signed OTA layout")
        if action != "unstage" and (not installer_product.is_file() or installer_product.resolve() != installer_product):
            raise ValueError("stage the update installer in the private checkout first")

    boards = f"{name_of_device}/BoardConfig.mk"
    products = "AndroidProducts.mk"
    fragments = f"{DEVICE}/awai-ab"
    board = original(device, GENERIC, boards)
    product_list = original(device, GENERIC, products)
    product_file = device / f"{name_of_device}/{product}.mk"
    grow = f"{DEVICE}/awai-userdata-grow"
    wagara = f"{DEVICE}/awai-wagara-icon-overlays"
    fw_defaults = f"{DEVICE}/awai-framework-defaults-overlay"
    board_extra = f"BOARD_VENDOR_SEPOLICY_DIRS += {grow}/sepolicy\n"
    product_extra = (
        f"PRODUCT_PACKAGES += awai_userdata_grow\n"
        f"include {wagara}/wagara-icon-overlays.mk\n"
        f"include {fw_defaults}/framework-defaults-overlay.mk\n"
    )
    if ota_layout:
        board_extra += f"include {fragments}/dynamic-super-board.mk\n"
        product_extra += f"include {fragments}/dynamic-super-product.mk\n"
    if arch == "arm64":
        for drivers in ("BOARD_MESA3D_GALLIUM_DRIVERS", "BOARD_MESA3D_VULKAN_DRIVERS"):
            board_extra += f"{drivers} := $(filter-out {ABSENT_GPU_DRIVERS},$({drivers}))\n"
        # The PC gets the boot animation from a patch of its own product file.
        product_extra += f"PRODUCT_PACKAGES += AwaiAgentAccess\n$(call inherit-product, {BOOT_ANIMATION_PRODUCT})\n"
    elif standard_apps:
        product_extra += "PRODUCT_PACKAGES += AwaiAgentAccess\n"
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
            if firmware_tool["soong_owns"](source, name, content):
                continue
            mapping.append(f"    {staged_firmware}/{name}:$(TARGET_COPY_OUT_VENDOR)/{name}")
            yield source / staged_firmware / name, None, content
        continuation = " \\"
        firmware_makefile = "\n".join([firmware_tool["SOONG_FIRMWARE"], "", "PRODUCT_COPY_FILES +=" + continuation,
                                        (continuation + "\n").join(mapping)])
        yield source / staged_firmware / "firmware.mk", None, (firmware_makefile + "\n").encode()
        product_extra += f"include {staged_firmware}/firmware.mk\n"

    yield device / boards, board, board + f"""
ifeq ($(TARGET_PRODUCT),{product})
AWAI_GENERIC_AB_BOOT_PACKAGING := true
include {fragments}/board-inputs.mk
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
PRODUCT_MAKEFILES += $(LOCAL_DIR)/{name_of_device}/{product}.mk
COMMON_LUNCH_CHOICES += {product}-userdebug
""".encode()
    yield product_file, None, f"""# SPDX-License-Identifier: Apache-2.0
# AWAI-3595: must be set before inheriting vendor/lineage/config/common_mobile_full.mk.
TARGET_EXCLUDES_AUDIOFX := true
$(call inherit-product, {DEVICE}/{name_of_device}/lineage_{name_of_device}.mk)

AWAI_GENERIC_AB_BOOT_PACKAGING := true
include {fragments}/boot-image-product.mk
{product_extra}PRODUCT_NAME := {product}
PRODUCT_DEVICE := {name_of_device}
""".encode()

    # A copy in the tree: the build reads nothing by an absolute path, and the source check sees these values.
    yield device / "awai-ab/board-inputs.mk", None, config.read_bytes()
    for name in ["boot-image-board.mk", "boot-image-product.mk", "fstab.generic_awai_ab",
                 "init.awai_ab_persist.rc", "sepolicy/awai_ab_persist.te", "sepolicy/file_contexts",
                 "sepolicy/service_contexts"]:
        yield device / "awai-ab" / name, None, candidate_file(name, protected_boot).read_bytes()

    for name in USERDATA_GROW_FILES:
        yield device / "awai-userdata-grow" / name, None, (USERDATA_GROW / name).read_bytes()

    for name in wagara_overlay_files():
        yield device / "awai-wagara-icon-overlays" / name, None, (WAGARA_OVERLAYS / name).read_bytes()

    for name in framework_defaults_overlay_files():
        yield device / "awai-framework-defaults-overlay" / name, None, (FRAMEWORK_DEFAULTS_OVERLAY / name).read_bytes()

    policy = device / "awai-ab" / "sepolicy"
    gpu_identity = (HERE / "sepolicy/awai_gpu_identity.te").read_bytes() if gpu_labels is not None else None
    yield policy / "genfs_contexts", None, gpu_labels
    yield policy / "awai_gpu_identity.te", None, gpu_identity
    software = (HERE / "sepolicy/awai_software_graphics.te").read_bytes() if arch == "arm64" else None
    yield policy / "awai_software_graphics.te", None, software

    if ota_layout:
        for name in ["dynamic-super-board.mk", "dynamic-super-product.mk"]:
            yield device / "awai-ab" / name, None, (HERE / name).read_bytes()

    init = original(vendor, VENDOR, INIT)
    init_sources = {INIT: init}
    if protected_boot:
        init_sources[DYNAMIC_MOUNT] = original(vendor, VENDOR, DYNAMIC_MOUNT)
    init_patch = candidate_file("generic-init-first-stage.patch", protected_boot)
    for path, before, staged in patched_sources(source, init_sources, init_patch):
        yield vendor / path, before, staged
    for name in ["first_stage_awai_ab.h", "first_stage_awai_ab_persist.h"]:
        yield vendor / "services/generic_init" / name, None, candidate_file(name, protected_boot).read_bytes()
    bp = original(zstd, ZSTD, "Android.bp")
    for path, before, staged in patched_sources(source, {"Android.bp": bp}, HERE / "zstd-vendor-visibility.patch"):
        yield zstd / path, before, staged

    if not protected_boot:
        return
    for name in ["init_dev_config_override.rc", "sepolicy/awai_hardware_detect.te",
                 "sepolicy/property_contexts"]:
        yield device / "awai-ab" / name, None, (PROTECTED / name).read_bytes()
    for repo, revision, paths, patch in [
        (device, GENERIC, ["services/hardware_detect/hardware_detect.cpp",
                           "services/get_display_ppi/get_display_ppi.cpp"], "handle-display-probe-errors.patch"),
        (device, GENERIC, ["configs/input/Generic.kl"], "keyboard-esc.patch"),
        (sepolicy, SEPOLICY, ["private/property_contexts"], "early-graphics-property-contexts.patch"),
        (core, SYSTEM_CORE, ["rootdir/init.rc"], "wait-for-graphics-coldboot.patch"),
    ]:
        originals = {path: original(repo, revision, path) for path in paths}
        for path, before, staged in patched_sources(source, originals, PROTECTED / patch):
            yield repo / path, before, staged


def patch_present(repo, patch):
    return subprocess.run(["git", "-C", str(repo), "apply", "--reverse", "--check", str(patch)],
                          capture_output=True).returncode == 0


def updater_tool():
    return runpy.run_path(str(PC_AB / "updater-feed.py"))


def ota_release(source, action, feed):
    """Stage or check the OTA inputs of an A/B build. A build without them stops here.

    stage runs updater-feed.py configure-release (all Updater patches and the release feed URL) and
    applies the vendor no-OTA-downgrade patch; check only reads. unstage leaves both in place.
    """
    updater, vendor = source / UPDATER, source / VENDOR_LINEAGE
    for repo in (updater, vendor):
        if repo.resolve() != repo or not repo.is_dir():
            raise ValueError(f"expected a private real directory: {repo}")
    tool = updater_tool()
    if action == "stage":
        if feed is None:
            raise ValueError("an OTA layout build needs --updater-feed with the release feed URL")
        tool["configure_release"](updater, tool["feed_url"](feed))
        if not patch_present(vendor, NO_DOWNGRADE):
            subprocess.run(["git", "-C", str(vendor), "apply", str(NO_DOWNGRADE)], check=True)
    missing = tool["release_missing"](updater)
    if not patch_present(vendor, NO_DOWNGRADE):
        missing.append("vendor/lineage no-OTA-downgrade patch")
    if missing:
        raise ValueError("OTA release inputs missing: " + ", ".join(missing))


def select_changes(source, config, action, ota_layout, standard_apps=False, update_installer=False, gpu_labels=None, pc_firmware=None, protected_boot=False,
                   arch="x86_64"):
    selected = []
    for path, original_bytes, staged_bytes in changes(source, config, action, ota_layout, standard_apps,
                                                     update_installer, gpu_labels, pc_firmware, protected_boot, arch):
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


def apply(action, source, config, ota_layout, standard_apps=False, update_installer=False, gpu_labels=None, pc_firmware=None, protected_boot=False,
          updater_feed=None, arch="x86_64"):
    selected = select_changes(source, config, action, ota_layout, standard_apps, update_installer, gpu_labels, pc_firmware,
                              protected_boot, arch)
    if action == "check":
        if selected:
            raise ValueError("candidate staging is incomplete")
        if ota_layout:
            ota_release(source, action, None)
        return
    if action == "stage" and ota_layout and updater_feed is None:
        raise ValueError("an OTA layout build needs --updater-feed with the release feed URL")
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
    if action == "stage" and ota_layout:
        ota_release(source, action, updater_feed)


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
    parser.add_argument("--protected-boot", action="store_true",
                        help="stage the v3 EFI handoff; the product EFI and awai_boot_state are then required")
    parser.add_argument("--updater-feed",
                        help="release feed URL; required with --ota-layout on stage (updater-feed.py configure-release)")
    parser.add_argument("--arch", choices=ARCHES, default="x86_64",
                        help="arm64 stages the same A/B layer on Generic_arm64 for the virtual machine")
    args = parser.parse_args()
    if args.gpu_drm_node and not args.gpu_pci_path:
        parser.error("--gpu-drm-node requires --gpu-pci-path")
    try:
        gpu_labels = gpu_genfs_contexts(args.gpu_pci_path, args.gpu_drm_node) if args.gpu_pci_path else None
        apply(args.action, args.source.resolve(), args.config.resolve(), args.ota_layout, args.standard_apps,
              args.update_installer, gpu_labels, args.pc_firmware, args.protected_boot, args.updater_feed, args.arch)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
