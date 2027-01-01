#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""AWAI-4098, AWAI-4887: what only the arm64 VM (target vm-arm64) needs, in a private source checkout.

Usage: stage-vm-arm64.py [--check] <source tree root>

Run it last: after the shared source patch profiles and `stage-build-candidate.py --arch arm64`, which stages the
product itself. The patches name the 7735HS device, Generic_x86_64; this changes that name in the tree, so the PC patches
stay as they are. It also gives the product the name people see, and leaves Bluetooth out: a VM has no adapter, and the
Bluetooth process ends again and again without one; some pages of Settings have to be told. Two patches repair the
colours of a screen without 3D (AWAI-4861). One edit is for the build itself: its memory limit. Every text it replaces must be present exactly once; otherwise it stops. A second run changes
nothing.
"""

import argparse
import hashlib
from pathlib import Path
import subprocess

DEVICE = "Generic_arm64"
# The value a signed release manifest names for this target. The PC value stays out, so a PC update is never accepted.
MANIFEST_TARGET = "vm-arm64"
# Settings, the Updater and other devices show this name. ro.product.device and the update feed keep DEVICE.
MODEL = "Awai OS VM"
MANUFACTURER = "Awai"
GENERIC = "device/mainline/generic"
PRODUCT_MK = f"{GENERIC}/Generic_arm64/lineage_Generic_arm64_awai_ab.mk"
BOARD_MK = f"{GENERIC}/Generic_arm64/BoardConfig.mk"
FEATURES = f"{GENERIC}/awai-vm-arm64/awai-vm-arm64-features.xml"
# Without 3D the kernel takes every simple buffer as BGRX, and Android writes RGBA: red and blue were swapped. The library
# now creates the buffer with its real format, and the composer sends its frames, which the kernel then no longer does.
# (project, patch, SHA-256)
PATCHES = (
    ("external/minigbm-upstream", "minigbm-upstream-2d-real-format.patch", "99fb34b89e667ca3031c3eb5e709485e5f4eb59df957ab19a08bcf460a4588bf"),
    ("external/drm_hwcomposer-upstream", "drm-hwcomposer-upstream-2d-send-frames.patch", "84aa42cc9f21429b5283165208b0e7869a05f8d45ec2f4b50cd9600c82f6008a"),
)
# New files: (file, content). pc_core_hardware.xml, which the PC shares, declares Bluetooth; this takes it back.
FILES = (
    (FEATURES, """<?xml version="1.0" encoding="utf-8"?>
<!-- AWAI-4887: a virtual machine has no Bluetooth adapter. Without the feature, Android does not start Bluetooth. -->
<permissions>
    <unavailable-feature name="android.hardware.bluetooth" />
    <unavailable-feature name="android.hardware.bluetooth_le" />
</permissions>
"""),
)
BLUETOOTH_UTILS = "frameworks/base/packages/SettingsLib/src/com/android/settingslib/bluetooth/BluetoothUtils.java"
SETTINGS = "packages/apps/Settings/src/com/android/settings"
HEARING = f"{SETTINGS}/accessibility"
MEDIA_MANAGER = "frameworks/base/packages/SettingsLib/src/com/android/settingslib/media/LocalMediaManager.java"
HEARING_CHECKER = "frameworks/base/packages/SystemUI/src/com/android/systemui/accessibility/hearingaid/HearingDevicesChecker.java"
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
    # Before the inherited files, which only set a Bluetooth HAL if there is no choice yet.
    (PRODUCT_MK, f"TARGET_EXCLUDES_AUDIOFX := true\n$(call inherit-product, {GENERIC}/Generic_arm64/",
     f"TARGET_EXCLUDES_AUDIOFX := true\nTARGET_BLUETOOTH_HAL := none\n$(call inherit-product, {GENERIC}/Generic_arm64/"),
    (PRODUCT_MK, "PRODUCT_NAME := lineage_Generic_arm64_awai_ab\nPRODUCT_DEVICE :=",
     f"PRODUCT_COPY_FILES += {FEATURES}:$(TARGET_COPY_OUT_PRODUCT)/etc/permissions/awai-vm-arm64-features.xml\n"
     f"PRODUCT_NAME := lineage_Generic_arm64_awai_ab\nPRODUCT_MODEL := {MODEL}\nPRODUCT_MANUFACTURER := {MANUFACTURER}\nPRODUCT_DEVICE :="),
    # init otherwise replaces the product's name with that of QEMU's device tree, "linux,dummy-virt".
    (BOARD_MK, f"AWAI_GENERIC_AB_BOOT_PACKAGING := true\ninclude {GENERIC}/awai-ab/board-inputs.mk",
     "AWAI_GENERIC_AB_BOOT_PACKAGING := true\n$(call soong_config_set,mainline_common_libinit,set_properties_from,none)\n"
     f"include {GENERIC}/awai-ab/board-inputs.mk"),
    # AOSP's Settings expects an adapter on the pages below and ended without one (NullPointerException). "Connected
    # devices" now opens without Bluetooth entries, Accessibility without "Hearing devices", and the two pages that only
    # look for Bluetooth devices close at once. "Sound & vibration" and the volume panel list the outputs of the VM.
    (BLUETOOTH_UTILS, "        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();\n        try {\n            // b/381777424 ",
     "        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();\n        if (adapter == null) return false;\n"
     "        try {\n            // b/381777424 "),
    (f"{SETTINGS}/bluetooth/SavedBluetoothDeviceUpdater.java", "    public void forceUpdate() {\n        if (mBluetoothAdapter.isEnabled()) {",
     "    public void forceUpdate() {\n        if (mBluetoothAdapter == null) return;\n        if (mBluetoothAdapter.isEnabled()) {"),
    (f"{HEARING}/HearingAidHelper.java", "        mProfileManager = localBluetoothManager.getProfileManager();\n"
     "        mCachedDeviceManager = localBluetoothManager.getCachedDeviceManager();",
     "        mProfileManager = localBluetoothManager == null ? null : localBluetoothManager.getProfileManager();\n"
     "        mCachedDeviceManager = localBluetoothManager == null ? null : localBluetoothManager.getCachedDeviceManager();"),
    (f"{HEARING}/HearingAidHelper.java", "    public boolean isHearingAidSupported() {\n        return SystemProperties",
     "    public boolean isHearingAidSupported() {\n        if (mProfileManager == null) return false;\n        return SystemProperties"),
    (f"{HEARING}/HearingAidHelper.java", "    public boolean isAllHearingAidRelatedProfilesReady() {\n        HearingAidProfile",
     "    public boolean isAllHearingAidRelatedProfilesReady() {\n        if (mProfileManager == null) return true;\n        HearingAidProfile"),
    (f"{HEARING}/AvailableHearingDevicePreferenceController.java", "    public void onStart() {\n        mAvailable",
     "    public void onStart() {\n        if (mLocalBluetoothManager == null) return;\n        mAvailable"),
    (f"{HEARING}/AvailableHearingDevicePreferenceController.java", "    public void onStop() {\n        mAvailable",
     "    public void onStop() {\n        if (mLocalBluetoothManager == null) return;\n        mAvailable"),
    (f"{HEARING}/AccessibilityHearingAidPreferenceController.java",
     "        mProfileManager = mLocalBluetoothManager.getProfileManager();",
     "        mProfileManager = mLocalBluetoothManager == null ? null : mLocalBluetoothManager.getProfileManager();"),
    (f"{HEARING}/AccessibilityHearingAidPreferenceController.java", "    public void onStart() {\n        IntentFilter filter",
     "    public void onStart() {\n        if (mLocalBluetoothManager == null) return;\n        IntentFilter filter"),
    (f"{HEARING}/AccessibilityHearingAidPreferenceController.java", "    public void onStop() {\n        mContext.unregisterReceiver",
     "    public void onStop() {\n        if (mLocalBluetoothManager == null) return;\n        mContext.unregisterReceiver"),
    (f"{SETTINGS}/bluetooth/BluetoothPairingDetail.java", "        super.onStart();\n        mAvailableDevicesCategory",
     "        super.onStart();\n        if (mBluetoothAdapter == null) {\n            finish();\n            return;\n        }\n"
     "        mAvailableDevicesCategory"),
    (f"{SETTINGS}/bluetooth/DevicePickerFragment.java", "        super.onStart();\n        mLocalManager.",
     "        super.onStart();\n        if (mLocalManager == null) {\n            finish();\n            return;\n        }\n        mLocalManager."),
    (f"{SETTINGS}/bluetooth/DevicePickerFragment.java", "        disableScanning();\n        super.onStop();",
     "        if (mLocalManager != null) disableScanning();\n        super.onStop();"),
    (f"{SETTINGS}/network/AirplaneModeSyncPreference.kt", "getSystemService(BluetoothManager::class.java).adapter.isEnabled\n",
     "getSystemService(BluetoothManager::class.java).adapter?.isEnabled == true\n"),
    (MEDIA_MANAGER, "is not supported on this device\");\n            return;\n        }\n\n        mInfoMediaManager =",
     "is not supported on this device\");\n        }\n\n        mInfoMediaManager ="),
    (f"{SETTINGS}/sound/MediaOutputPreferenceController.java", "        super.displayPreference(screen);\n\n        // Always use",
     "        super.displayPreference(screen);\n        if (mProfileManager == null) return;\n\n        // Always use"),
    (f"{SETTINGS}/sound/MediaOutputPreferenceController.java", "        if (preference == null) {\n            // In case UI",
     "        if (preference == null || mProfileManager == null) {\n            // In case UI"),
    # The quick settings offered a "Hearing devices" tile whose dialog needs an adapter.
    (HEARING_CHECKER, "    public boolean isHearingDeviceSupported() {\n        return mSystem",
     "    public boolean isHearingDeviceSupported() {\n        if (mLocalBluetoothManager == null) return false;\n        return mSystem"),
    # soong_build starts with an empty environment. Without the limit that source-build-overlay sets, its analysis takes
    # up to 45 GiB, more than an image build may have on gad (AWAI-4889). No built file changes.
    ("build/soong/ui/build/soong.go", "\tinvocationEnv := make(map[string]string)\n\tif pb.debugPort",
     "\tinvocationEnv := make(map[string]string)\n\tif limit := os.Getenv(\"GOMEMLIMIT\"); limit != \"\" {\n"
     "\t\tinvocationEnv[\"GOMEMLIMIT\"] = limit\n\t}\n\tif pb.debugPort"),
)


def edited(text, old, new, where):
    """The text with old replaced once, or unchanged if it already has new."""
    if text.count(new) == 1 and old not in text:
        return text
    if text.count(old) != 1:
        raise ValueError(f"{where}: expected exactly once: {old}")
    return text.replace(old, new)


def pending_patches(src):
    """The patches that are not in the tree yet. One that neither fits nor is there stops the run."""
    found = []
    for project, name, sha256 in PATCHES:
        patch = Path(__file__).resolve().parent / "patches" / name
        if hashlib.sha256(patch.read_bytes()).hexdigest() != sha256:
            raise ValueError(f"{name}: not the pinned SHA-256")
        fits = lambda *options: subprocess.run(["git", "-C", str(src / project), "apply", *options, "--check", str(patch)], capture_output=True).returncode == 0
        if fits("--reverse"):
            continue
        if not fits():
            raise ValueError(f"{project} {name}: does not apply")
        found.append((src / project, patch))
    return found


def run(src, check):
    changes = {}
    for path, old, new in EDITS:
        file = src / path
        if file.resolve() != file:
            raise ValueError(f"{path}: expected a private file")
        before = changes.get(file) or file.read_text(encoding="utf-8")
        after = edited(before, old, new, path)
        if after != before:
            changes[file] = after
    for path, content in FILES:
        file = src / path
        if file.resolve() != file:
            raise ValueError(f"{path}: expected a private file")
        if not file.exists() or file.read_text(encoding="utf-8") != content:
            changes[file] = content
    patches = pending_patches(src)
    if check:
        if changes or patches:
            raise ValueError("the arm64 VM is not fully staged")
        return "staged"
    for repo, patch in patches:
        subprocess.run(["git", "-C", str(repo), "apply", "--whitespace=nowarn", str(patch)], check=True)
    for file, text in changes.items():
        file.parent.mkdir(exist_ok=True)
        file.write_text(text, encoding="utf-8")
    return f"changed {len(changes)} files" + (f", applied {len(patches)} patches" if patches else "")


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
