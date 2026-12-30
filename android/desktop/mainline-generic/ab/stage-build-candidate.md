# Stage the Generic x86_64 A/B build candidate

Use a dedicated Repo checkout at the pinned manifest. The base manifest
pins the Lineage kernel configuration fragments. Add the Generic A/B
kernel and the Debian packaging source in that checkout:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action stage-kernel-manifest \
  --param source=/abs/lineage-src
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

The overlay pins AOSP's Android Mainline 7.3.0 source, including the x86
`gki_defconfig`, at the path expected by the Generic board. The pinned
Debian packaging checkout supplies the common and amd64 configuration
files used by the board's `debian-filtered.config` rule. Build the kernel
and its DLKM modules from the same checkout and record both source revisions
with the target-files. A new kernel still needs device qualification.

Store candidate inputs in a separate file with a Make-safe absolute path.
Keep QA key material outside the shared source checkout. Make it available
through a private mount inside the isolated build source so Soong sees a
source-relative key path. The external input file needs these values:

```make
BOARD_BOOTIMAGE_PARTITION_SIZE := <planned GPT boot slot size in bytes>
BOARD_VENDOR_BOOTIMAGE_PARTITION_SIZE := <planned GPT vendor_boot slot size in bytes>
AWAI_GENERIC_AB_AVB_KEY_PATH := <candidate signing key path relative to the private build source>
BOARD_AVB_ALGORITHM := SHA256_RSA4096
BOARD_AVB_ROLLBACK_INDEX := <candidate rollback index>
```

Configure signing in the authorized build environment. The stage script
can read the path to the input file and never handles key bytes.

Staging runs only through the `stage-build-candidate` Action (codex:osdk-build). It ships this directory from
a pinned awai-os commit (`repoRev`, checked by SHA-256) to the build host and runs `stage-build-candidate.py`
there; the script is the Action's implementation and is not run directly. Validate, then execute with the receipt:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action stage-build-candidate --param repoRev="$AWAI_OS_REV" \
  --param source="$LINEAGE_SRC" --param config="$CANDIDATE_CONFIG" --param mode=stage
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
# the same with --param mode=check
```

An A/B OTA build (`--ota-layout`) also needs the release Updater and the
OTA downgrade guard (AWAI-4297). Pass the release feed URL with
`--updater-feed` on stage. Stage then runs `updater-feed.py configure-release`
on `packages/apps/Updater`, which applies every Updater patch and sets the feed,
and applies `vendor-lineage-no-ota-downgrade.patch` to `vendor/lineage`, so a
userdebug lab image refuses older OTAs too. `check` with `--ota-layout` stops when any Updater
patch, the feed URL or the vendor patch is missing. `unstage` leaves both in place.
These patches are pinned in `android/desktop/manifest/manifest-inputs.sha256`.

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action stage-build-candidate --param repoRev="$AWAI_OS_REV" \
  --param source="$LINEAGE_SRC" --param config="$CANDIDATE_CONFIG" --param mode=stage \
  --param otaLayout=true --param updaterFeed="$AWAI_OTA_FEED"
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
# then --param mode=check --param otaLayout=true
```

The Action accepts only a feed under `https://ota.awai.network/v1/pc/pilot/`; the customer feed is refused.

After signing, run `updater-feed.py verify-target-files` on the signed
target-files before generating the OTA. `publish-index.py` refuses to publish
without the signed target-files and its SHA-256.

For a shipment GPU, read the PCI function from that device with
`readlink -f /sys/class/drm/card0/device`. Pass it with `--gpu-pci-path` during
stage, check, and unstage (Action parameter `gpuPciPath`). Add `--gpu-drm-node` (Action parameter
`gpuDrmNodes`) for each observed DRM node
when the names differ from `card0` and `renderD128`. The staged SELinux labels
cover the GPU attributes Mesa uses for identification. Record the device evidence
used for the input with the candidate.

For a Radeon and Realtek shipment build, pass `--param pcFirmware="$LINUX_FIRMWARE_SRC"`
on stage, check, and unstage. The source must contain the Linux firmware revision
pinned by `android/desktop/pc-ab-device/pc-firmware.py`. The Generic A/B product
installs these inputs in the AVB-protected vendor image. Verify the staged
target-files with the `pc-firmware-verify` Function (`build-ops.mts function pc-firmware-verify
--param targetFiles=... --param firmware=... --param generic=true`) before signing.

The script adds the separate `lineage_Generic_x86_64_awai_ab` product while
retaining the `Generic_x86_64` Android device identity. Its BoardConfig
only applies to that product. The pinned source still has its legacy
Generic product and board path. The common init patch requires the
candidate fstab and explicit verified-loader inputs before taking the A/B
path. The loader selects `_a` or `_b`, supplies the corresponding boot
PARTUUID, and publishes the verified handoff defined in [the first-stage
contract](README.md). These values are runtime inputs from the trusted
loader and excluded from the candidate config file.

In this private checkout, the stage also applies the pinned
[LineageOS zstd build patch](https://review.lineageos.org/c/LineageOS/android_external_zstd/+/496520/1)
required by Generic's `libgeneric_init` dependency. Awai carries this
unmerged upstream change explicitly. Unstaging restores the pinned
`external/zstd/Android.bp`.

In a complete build checkout, use the candidate lunch with a separate
`OUT_DIR`. Dump `PRODUCT_BUILD_BOOT_IMAGE`,
`PRODUCT_BUILD_VENDOR_BOOT_IMAGE`, `PRODUCT_BUILD_INIT_BOOT_IMAGE`,
`BOARD_BOOT_HEADER_VERSION`, and `BOARD_AVB_ENABLE` to check for
`true`, `true`, `false`, `4` and `true`, respectively, before
building `bootimage vendorbootimage`. The full build is the `source-build` Action. This product config stages the boot
slice. Dynamic-partition geometry, A/B OTA packages, trusted UEFI
activation and device migration require their corresponding integration.

To undo staging, pass the same config path:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action stage-build-candidate --param repoRev="$AWAI_OS_REV" \
  --param source="$LINEAGE_SRC" --param config="$CANDIDATE_CONFIG" --param mode=unstage
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

The script checks all managed files before applying changes. It leaves
unrelated files alone and stops when managed content differs from the
pinned source and staged content.

## Single-super A/B target-files

To enable Android A/B target-files in the isolated source candidate, add
the explicit super geometry to the same config:

```make
AWAI_GENERIC_AB_SUPER_SIZE_BYTES := <planned GPT super partition size in bytes>
AWAI_GENERIC_AB_SLOT_GROUP_BYTES := <per-slot group size in bytes>
```

Use MiB-aligned values that leave at least 4 MiB in each half of
`super` outside the logical group. Size each slot group for the
actual EROFS images and expected updates. Run `stage`, `check` and
`unstage` with `--ota-layout` appended. If upgrading the boot-only
candidate, run `unstage` without that flag before staging the OTA layout.

The dedicated product uses a launch A/B layout with one physical
`super` and two separate logical groups. Its A/B partition list contains
`system`, `vendor`, both DLKM images, `boot`, `vendor_boot`, and
`vbmeta`. The existing Generic system image still includes product
and system_ext, and its vendor image includes the ODM files. The product
selects the mainline GRUB BootControl APEX and update-engine modules.

A signed target-files and a functioning pre-kernel AVB/BootControl
handoff remain required for installation and OTA. The build configuration
does not extend the partition list to EFI, legacy data, or the newly
planned A/B data partitions. The stock Generic product keeps its prior
build behavior.

## Android Recovery in the vendor boot slots

For a 7735HS Recovery candidate, add
`AWAI_GENERIC_AB_VENDOR_BOOT_RECOVERY := true` to the private candidate
BoardConfig inputs. The AOSP build then produces a type `RECOVERY` vendor
ramdisk fragment for the existing `vendor_boot_a/b` partitions. Check the
signed `vendor_boot.img` with the build's `unpack_bootimg` and verify the
fragment contents and partition capacity. Since the layout has no standalone
`recovery.img`, the target-files metadata can still contain `no_recovery=true`.

The product EFI must load the AVB-verified Recovery fragment for the chosen
slot and leave it out during normal boot. Accept on the same physical 7735HS
with Secure Boot enforced, using the product EFI from the internal NVMe.
Record Recovery entry, subsequent normal boot via `Reboot system now`, and
retention of a test file in userdata. Track this separately from the
independent diagnostic EFI.

## Include signed standard apps

Run [`stage-standard-apps.py`](../../mainline-standard-apps/README.md) with
the release APK lock, then append `--standard-apps` to `stage`, `check`, and
`unstage`. For a staged candidate, unstage its current configuration first.
The isolated A/B product inherits the verified app modules in
both `user` and `userdebug` builds. For each module, pass the APK's SHA-256
from the staging receipt to the release verifier with
`--expect-apk PRODUCT/app/<module>/<module>.apk <sha256>`.

## Full build of the 7735HS product from one commit (AWAI-4866)

Every step is an OSDK Action, run from a clean checkout of the commit the image is to be built from.

1. `build-ops` `prepare-source-layer` with `pcFirmware=true` and a `disk`. It creates `<root>/source`, the layer
   `<root>/disk/upper`, `<root>/inputs/board.mk`, a throwaway AVB key in `<root>/build-inputs` and the pinned firmware
   commit in `<root>/linux-firmware`.
2. `fleet-ops` `apply-source-patches` with the profiles `graphics-mapper-labels`, `swcodec-seccomp`, `wifi-sta-overlay`,
   `gralloc-keep-stdio`, `pc-ab-device-7735hs`, `pc-graphics`, `taskbar-default`, `itonami-launcher`,
   `setupwizard-welcome`, `agent-access`, `shipping-debug-lockdown` and `bootanimation`, in this order.
3. `fleet-ops` `ab-packaging-check` with `profile=protected-v3` and `check=stage-boot-state-hal`.
4. `build-ops` `stage-standard-apps-7735hs` with the APKs of
   [`lock-7735hs.json`](../../mainline-standard-apps/lock-7735hs.json).
5. `build-ops` `stage-build-candidate` with `arch=x86_64`, `otaLayout`, `standardApps`, `protectedBoot`, `updaterFeed`,
   `gpuPciPath`, `gpuDrmNodes=card0,card1,renderD128` (the labels of the release candidates) and `pcFirmware=<root>/linux-firmware`.
6. `build-ops` `unmount-source-layer`, then `source-build-overlay` with `lowerLayers=<root>/disk/upper`,
   `binds=.awai-qa-inputs=<root>/build-inputs`, `variant=user`, a new `layerRoot` and a `buildNumber` no record uses.

The last step compares the layer with [`source-record-7735hs.json`](../../manifest/README.md#the-source-of-one-product-awai-4866)
first. The images carry evaluation keys.

After the build, while its layer is still there:

- `build-ops` `build-record` with `sourceRecord=source-record-7735hs.json`, `sourceUpper=<root>/disk/upper` and no
  `derivedFrom`: the manifest, kernel, apps and patches of the image. It fails when a patch is neither taken nor given a
  reason.
- `build-ops` `compare-target-files` with the release candidate as `reference`: for each file that differs, whether it is
  the signature, the build number, the build ID, code or content. `third`, one more build, helps to tell files that no
  two builds agree on from a difference in the source.
