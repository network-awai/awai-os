# 7735HS Mainline Generic development image

Use the repository's [pinned LineageOS manifest](../manifest/pinned-manifest.xml)
in an isolated source checkout for the 7735HS. Apply the Launcher3 taskbar
default and the Awai SetupWizard changes before building the Generic x86_64
development target.

```sh
/path/to/awai-os/android/desktop/mainline-generic/apply-taskbar-default.sh "$LINEAGE_SRC"
/path/to/awai-os/android/desktop/mainline-generic/apply-setupwizard-welcome.sh "$LINEAGE_SRC"
cd "$LINEAGE_SRC"
source build/envsetup.sh
lunch lineage_Generic_x86_64-userdebug
m Launcher3QuickStep LineageSetupWizard
```

Build the image from that same checkout so the rebuilt Launcher3 is included.
Launcher3's **Always show Taskbar** preference starts enabled for profiles
without a saved choice. Profiles with a saved choice retain it. On Generic
x86_64, the pinned taskbar and its Apps button also stay visible on the normal
Home screen. The launcher hides its duplicate hotseat icons in that state.
Use the taskbar divider menu to change the preference. After setup, verify
mouse access to the app list from both Home and Settings, then reboot and
check the taskbar on both screens again. Check the explicit opt-out too.

## Itonami Launcher pilot

[AWAI-4244](https://linear.app/kotobalabs/issue/AWAI-4244) tracks the
[editable launcher design](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=940-1012).
The navigation uses the agent-first sidebar and separate workspace pattern in
[Orca's renderer](https://github.com/stablyai/orca/tree/5dc5548b4570b276f231d81fbb51f8f7a066e40d/src/renderer/src/components/bots).

To opt into this pilot, run `./apply-itonami-launcher.sh "$LINEAGE_SRC"`
from this directory before building `Launcher3QuickStep`. The script
expects the same pinned Generic device and Launcher3 sources as the taskbar
default patch. It applies the Quickstep UI and label while preserving the
package ID and Home role routing.

With desktop windowing and the pinned preference enabled, the rail appears
on the primary Generic x86_64 display after setup and unlock. Manimani opens
Itonami when installed, otherwise Awai Home when available. The app list
uses Android's current-profile LauncherApps catalog. The launch path asks
Android for freeform bounds to the right of the rail. WindowManager retains
final placement, including behavior for fullscreen-only apps and existing
tasks. While the left rail is visible, Quickstep hides the duplicate app
shortcuts on the bottom bar. Android's system navigation and Recents remain
available.

Physical acceptance on 7735HS includes setup and keyguard hiding the rail,
Manimani/Settings/Store launch, switching between two apps with a mouse,
the actual task bounds, Home and Recents, and rotation or display
reconnection. Test an app that doesn't support freeform and the existing
taskbar opt-out. Record the NVMe build ID before qualifying an OTA.

## Setup Wizard

On a fresh desktop setup, verify the Awai OS mark and message on Welcome.
Start should open Language with 日本語 first. Selecting it should continue setup
in Japanese. Confirm that another language and the Accessibility button still
work through the upstream flow.

Use the Mainline Generic Welcome patch for this target. The earlier
`scripts/operator/same-build` kit supplies its own SetupWizard patch for that
build path. Both include the diagnostics opt-in default.

## OTA baseline

For the 7735HS lab unit, see the [NVMe A/B debugging handoff](7735hs-nvme-handoff.md)
for the last physical readback and where to resume installation.

The installed development disk has one Android system container next to EFI,
metadata and userdata. The pinned Generic board configuration also disables
A/B OTA generation. An OTA needs a base with bootable A/B slots, a matching
boot-control implementation and signed target-files for that device. The
VirtIO desktop release uses different boot artifacts, partition metadata and
device identity.

First qualify a 7735HS-specific A/B base and a data-preserving migration to it.
Reuse the parts of the [PC A/B pipeline](../pc-ab-device/README.md) that operate
on target-files and signed payloads. Keep the current NVMe boot path and
userdata recoverable during the migration. Then build a base with the original
default and a newer image with this patch, sign both on the same development
key lineage, and verify installation, slot change, user data and rollback
through the 7735HS updater. When the OTA adds or updates standard apps, verify the exact signed APKs in
the signed target-files before generating the OTA. Add one `--expect-apk
ZIP_ENTRY SHA256` pair for each APK to the existing `verify-target-files`
command. For example:

```sh
python3 android/desktop/pc-ab-device/updater-feed.py verify-target-files \
    "$SIGNED_TARGET_FILES" "$AWAI_OTA_FEED" \
    --sha256 "$SIGNED_TARGET_FILES_SHA256" --device "$GENERIC_OTA_DEVICE" \
    --avb-public-key "$AVB_PUBLIC_KEY_PEM" \
    --expect-apk PRODUCT/app/AwaiStandardItonami/AwaiStandardItonami.apk "$ITONAMI_APK_SHA256"
```

Preserve the package ID and signing lineage for APK updates, use increasing
version codes, and use 7735HS-compatible APKs. Check on the device after OTA
that new apps are visible, existing apps keep their data, and the expected
versions are active. OTA tracking lives in
[AWAI-3064](https://linear.app/kotobalabs/issue/AWAI-3064).

## Robotnix

The initial integration target is Robotnix's `repo2nix` tooling at
[`b731f1aa2bfd26763714495a12ad50f6a9bd12ca`](https://github.com/nix-community/robotnix/tree/b731f1aa2bfd26763714495a12ad50f6a9bd12ca/pkgs/repo2nix).
Use a manifest repository containing the pinned manifest as `default.xml`
when generating the lock. Compare the lock with the project paths, revisions,
and checkout operations in the pinned manifest before adopting it.

That Robotnix revision's [LineageOS flavor](https://github.com/nix-community/robotnix/blob/b731f1aa2bfd26763714495a12ad50f6a9bd12ca/flavors/lineageos/default.nix)
supports versions through 23.2. The 24.0 Generic PC build requires a new flavor
version and a device definition. Use the pinned Repo and Soong build for this
image while validating Robotnix's lock generation independently.
