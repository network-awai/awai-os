# 7735HS Mainline Generic development image

Use the repository's [pinned LineageOS manifest](../manifest/pinned-manifest.xml)
in an isolated source checkout for the 7735HS. Apply the Launcher3 taskbar
default and the Awai SetupWizard changes before building the Generic x86_64
development target.

Each patch is a profile of the `apply-source-patches` Action (codex:osdk-build); the `apply-*.py`
scripts are its implementation and are not run directly. Validate, then execute with the receipt:

```sh
for p in taskbar-default setupwizard-welcome graphics-mapper-labels swcodec-seccomp wifi-sta-overlay gralloc-keep-stdio; do
  node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action apply-source-patches --param profile=$p --param srcRoot="$LINEAGE_SRC"
  node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
done
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action source-build --param source="$LINEAGE_SRC" --param product=lineage_Generic_x86_64 --param variant=userdebug
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

`source-build` runs Soong (`target-files-package otatools`) on the build host; a module-only build such as
`m Launcher3QuickStep LineageSetupWizard` is part of that build.

Build the image from that same checkout so the rebuilt Launcher3 is included.
Launcher3's **Always show Taskbar** preference starts enabled for profiles
without a saved choice. Profiles with a saved choice retain it. On Generic
x86_64, the pinned taskbar and its Apps button also stay visible on the normal
Home screen. The launcher hides its duplicate hotseat icons in that state.
Use the taskbar divider menu to change the preference. After setup, verify
mouse access to the app list from both Home and Settings, then reboot and
check the taskbar on both screens again. Check the explicit opt-out too.

`apply-swcodec-seccomp.py` adds `sched_setaffinity` to the vendor seccomp rules of
media.swcodec. The gbm_mesa gralloc mapper loads Mesa into the codec process and
Mesa pins its worker threads. On the 7735HS, minijail killed media.swcodec at
that call until the rule was added.

`apply-wifi-sta-overlay.py` installs `/vendor/etc/wifi/wpa_supplicant_overlay.conf`
with `p2p_disabled=1`. Without it, a newly started wpa_supplicant registers the
first `wlan0` it adds as a P2P object, the station lookup that follows returns an
error, and Wi-Fi turns itself off. On the 7735HS this happened on every boot with
Wi-Fi enabled and on the first start after Wi-Fi had been turned off. The target
does not declare the Wi-Fi Direct feature. After the change, verify on the device
that Wi-Fi stays on across a reboot and across off and on, and that a bug report
has no `CMD_STA_START_FAILURE`.

`apply-gralloc-keep-stdio.py` removes the `freopen()` of stdout and stderr from the
gbm_mesa gralloc mapper. The mapper is loaded into every app process. There the
log files under `/data/vendor` cannot be opened, the failed call closes both
streams, and the DRM device opened next receives fd 1. An app that redirects its
own standard streams then replaces the DRM fd. On the 7735HS this made Tauri apps
abort at start with `gbm_bo_import failed` (tao redirects fd 1 and 2 to logcat).
After the change, verify on the device that `/proc/PID/fd/1` and `2` of such an
app do not point at `/dev/dri`, and that the app draws. As of 2026-12-06 this
device check is still to be done; it needs a new image.

## Itonami Launcher pilot

[AWAI-4244](https://linear.app/kotobalabs/issue/AWAI-4244) tracks the
[editable launcher design](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=940-1012).
The navigation uses the agent-first sidebar and separate workspace pattern in
[Orca's renderer](https://github.com/stablyai/orca/tree/5dc5548b4570b276f231d81fbb51f8f7a066e40d/src/renderer/src/components/bots).

To opt into this pilot, run the `apply-source-patches` Action with `--param profile=itonami-launcher`
(`build-ops.mts`, as above) before building `Launcher3QuickStep`. The script
expects the same pinned Generic device and Launcher3 sources as the taskbar
default patch. It applies the Quickstep UI and label while preserving the
package ID and Home role routing. The script also applies
`setupwizard-itonami-taskbar-navigation.patch`: on Generic x86_64, setup then
offers only three-button navigation. Without the script, setup keeps the
upstream choice. The Robotnix configuration does not apply either patch.
The ARM64 development AVD ([`android/avd/build.sh`](../../avd/build.sh))
always applies the same script.

With desktop windowing and the pinned preference enabled, the rail appears
on the primary display after setup and unlock: on Generic x86_64, on ARM64
only for the `lineage_sdk_awai_arm64` development AVD product, and on the
`lineage_cf_phone_x86_64` development Cuttlefish product used for the launcher
QA on gad (OSDK `cuttlefish-launcher-qa`; its `cf-dev-product` patch profile is
for that product only). Neither development product is shipped. Manimani opens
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

`setupwizard-awai-desktop-welcome.patch` (applied by `apply-setupwizard-welcome.py`)
applies a shared `Theme.AwaiSetup` theme (soft blue gradient background, Awai
primary blue `#2154A4` / dark `#B5CFFF`, rounded white/dark cards, pill footer
buttons, and matching dialogs) across all non-managed-profile, non-TV
LineageSetupWizard pages: Welcome (phone and `w600dp` layouts), Language,
Date & time (including timezone/date/time pickers), Missing SIM, Restore intro,
Location services, Update recovery, LineageOS features, Theme, Navigation,
Device info, Finish (Awai mark and reveal tint), and the `setup_loading_page`
transition screen used by Network, Biometric, Screen lock, and Device-specific
steps (whose actual UI is hosted by Settings or other external packages outside
SetupWizard). Provisioning, page order, diagnostics default (`false`), and the
managed-profile and TV flows are unchanged.

`setupwizard-close-factory-reset.patch` (same script) refuses a factory reset, because it stops this PC from
starting (AWAI-4308). Setup Wizard runs as the system user, so on every start it sets `DISALLOW_FACTORY_RESET`,
on PCs already past setup too. Settings then says a reset is not available, and Android refuses ordinary reset
requests. It does not cover a reset that Android starts by itself (RescueParty, storage or encryption failure),
a restart to Recovery from the power menu or adb, or a forced request from system code. Android keeps the
restriction, so a build that can erase its data must set it to `false`.

`setupwizard-region-time-zone.patch` (same script) sets the time zone from the region chosen with the language
(AWAI-4095): 日本語, with or without 日本, gives Asia/Tokyo. It acts only while the zone is still UTC and only for a region with one zone;
for the others the person chooses on the date and time page, which always shows the zone and lets it be changed.

Fleet-ops `stage-setupwizard-apk` ([`../pc-ab-device/osdk/README.md`](../pc-ab-device/osdk/README.md); replaces [`stage-setupwizard.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/mainline-generic/stage-setupwizard.sh), AWAI-4377) puts the signed APK into an RC's target files.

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
node android/desktop/pc-ab-device/osdk/sign-publish.mts function script --spec updater-feed.verify-target-files -- \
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

[`robotnix/`](robotnix/) describes the development image above for
[Robotnix](https://github.com/nix-community/robotnix) at
`b731f1aa2bfd26763714495a12ad50f6a9bd12ca`; `flake.lock` pins that revision
and its nixpkgs. The configuration reads the 1264 projects, their link and
copy files from the [pinned manifest](../manifest/pinned-manifest.xml) and
applies the Launcher3 and SetupWizard patches from [`patches/`](patches/),
so those files stay the only definition. The product is
`lineage_Generic_x86_64-userdebug`.

Check that the configuration evaluates, from the repository root with Nix
2.36 or newer and flakes enabled. Neither command fetches Android sources:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function robotnix-flake-check
node android/desktop/pc-ab-device/osdk/build-ops.mts function robotnix-summary
```

The flake also builds the GBL EFI backend profiles from the
[device files](../pc-ab-device/devices/README.md): one package per device
and profile (`efiProfiles-<device>-<profile>`) and `efiProfiles` with all
of them. The check `efi-profiles-golden` builds them and compares each with
`devices/golden/<device>.<profile>.c` byte for byte; evaluation fails when a
profile has no golden or a golden has no profile. This needs only Python:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function robotnix-efi-profiles-golden
```

`summary` has one entry per configuration. It lists the product and its
`lunch` release, the Android version and API level, the number of
projects, the projects left out by group, a digest of the included paths
and revisions, and every patched project. Evaluation stops when a project
has no 40-hex revision.

The image itself would be
`nix build ./android/desktop/mainline-generic/robotnix#robotnixConfigurations.awai-pc.img`
on an x86_64 Linux host. **It has not been run.** Evaluation and the two
Awai-patched source directories are the only parts checked. Known gaps:

- Robotnix at this revision supports Android up to 16 and LineageOS up to
  23.2. [`android-17.nix`](robotnix/android-17.nix) sets what its
  LineageOS flavor would set for this Android 17 / LineageOS 24.0 source:
  `lunch` release `cp2a` (from `vendor/lineage`), API level 37 (from
  `build/release` `cp2a`), the flavor's environment and OTA arguments, and
  its `vendor/lineage` and `system/extras` patches. It also applies
  Robotnix's Android 16 read-only-source patches to `build/make`,
  `system/core` and `external/avb`. Each of these patches applies to the
  pinned revision; the patched source directories were built. Robotnix's
  own `apiLevel` still reads 32; no Robotnix module uses it, and `summary`
  shows both values.
- Robotnix's release-signing patches for `build/make` and `tools/apksig`
  are left out: one of them does not apply to the pinned `build/make`, and
  they only serve Robotnix's `releaseScript`. `img` and `ota` sign with the
  AOSP test keys and do not need them. Release signing is not configured.
- Sources are pinned by commit and fetched during evaluation. Robotnix's
  lock format adds a content hash per project, which needs the complete
  source fetch.
- The `awai-pc-ab` configuration is the `lineage_Generic_x86_64_awai_ab`
  product. It adds the Generic A/B kernel projects from
  [`ab/kernel-manifest.xml`](ab/kernel-manifest.xml) and runs the existing
  [`apply-bootanimation.py`](../mainline-bootanimation/README.md) and
  [`ab/stage-build-candidate.py`](ab/stage-build-candidate.md) `stage` and
  `check` on the three pinned projects they touch. The robotnix source
  directories copy in only the files those scripts change
  (`nix build .#awai-ab-staging` builds that set). The candidate input
  file takes the boot and vendor_boot slot sizes from
  [`pc-ab-device/devices/7735hs-shipment-1.json`](../pc-ab-device/devices/README.md)
  and the AOSP test AVB key. The BoardConfig includes it by its
  `/nix/store` path; whether the Android build accepts that path is not
  known until a build runs.
- Not set for `awai-pc-ab`: the standard apps (`awai.abProduct.standardApps`
  takes the directory that `stage-standard-apps.py` writes from a release
  APK lock), the single-super OTA layout (`awai.abProduct.slotGroupBytes`;
  staging with it was checked, but no product value is chosen), and the
  GPU sysfs labels (`--gpu-pci-path`).
- `img` and `ota` use the AOSP test keys. Release signing and key
  generation are not configured.

Robotnix's README asks for about 250 GB of free disk and 16 GB of memory
for an AOSP build. Use the pinned Repo and Soong build for images until a
Robotnix build has been run and compared with it.
