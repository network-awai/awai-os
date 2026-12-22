# Awai OS on Android Emulator

`lineage_sdk_awai_arm64` builds Awai OS from the pinned Android source snapshot
also used for Desktop. It inherits the LineageOS ARM64 emulator device and
packages a Ranchu system image for Apple Silicon Macs. The build includes the
existing Awai Welcome changes, the shared Home and Store system APK modules, and
the Launcher3 fallback priority used by Desktop. It also applies the
[Awai Launcher pilot](../desktop/mainline-generic/README.md#itonami-launcher-pilot)
([AWAI-4244](https://linear.app/kotobalabs/issue/AWAI-4244)); on ARM64 its left
rail is enabled only for this `lineage_sdk_awai_arm64` development product.
The image includes only the Home and Store APKs; Itonami and Murakumo are not
part of it, so Manimani in the rail falls back to Awai Home. The target
replaces the SDK's automatic setup with the Awai Welcome flow.

## Build the development image

Use a dedicated x86_64 Linux build checkout and the
[Android source build requirements](https://source.android.com/docs/setup/start/requirements).
Sync the exact [Awai source manifest](../desktop/manifest/pinned-manifest.xml)
into the checkout, using the same manifest setup as the Desktop build kit.
From the root of the new Android checkout, run the following, with
`awai_repo` set to the absolute path of this Awai OS worktree.

```sh
# repo init (lineage-24.0), the pinned manifest as default.xml, then repo sync
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action lineage-source-sync \
  --param source=/abs/new-android-checkout
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

Supply signed Awai Home and Store APKs for the matching Awai revision. Set
`AWAI_HOME_APK`, `AWAI_STORE_APK` and `AWAI_APKSIGNER` to absolute paths.
Set `AWAI_HOME_APK_SHA256` and `AWAI_STORE_APK_SHA256` to the APK digests, and
`AWAI_HOME_EXPECTED_SIGNER_SHA256` and `AWAI_STORE_EXPECTED_SIGNER_SHA256` to
the expected certificate digests from the app producer. A development APK
can use the development signer. Verify the reported package names are
`network.awai.home` and `network.awai.store` before supplying them.

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action avd-build \
  --param source=/abs/new-android-checkout \
  --param out=/absolute/path/to/new-build-output
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

The script compares the source revisions, stages the target and patches in the
dedicated checkout, and builds `emu_img_zip` as `userdebug`. Soong writes
intermediates to `out_awai_vm` inside the LineageOS source checkout. Mount a
separate Linux build volume at that path if the source filesystem lacks
capacity. The output directory passed to `build.sh` receives
`awai-arm64-avd.zip`, `SHA256SUMS`, the exact source manifest, and the build log.
A subsequent clean build needs a fresh checkout or a reset of the explicitly
staged source projects and target directory.

## Verify on an Apple Silicon Mac

Use Android Emulator and Platform Tools from an SDK that supports the built
Android API level. Verify the archive digest against the Linux build receipt
before extracting it. Pass the extracted `arm64-v8a` directory to the verifier.

```sh
node android/desktop/pc-ab-device/osdk/gates.mts plan verify-on-mac -- /absolute/path/to/arm64-v8a .agent-output/mac-avd
# then: node android/desktop/pc-ab-device/osdk/gates.mts run verify-on-mac --receipt <receiptDigest from plan> -- <the same arguments>
```

The verifier starts a fresh AVD with snapshots disabled and 3072 MiB of guest RAM
by default. Follow the prompts to complete initial setup in the emulator, change
font size in Android Settings and open Store from Home. It verifies the default
Home, checks that a guest reboot generates a new boot ID, then reads back the
provisioning flags, Home selection and changed font size. It records screenshots,
the sampled macOS RSS and physical footprint, and the guest-visible memory.
The emulator stops when the verifier exits and its test data stays in the output
directory. The memory metrics cover the emulator process from launch through
30 seconds after Android reports boot complete.

This is a development image and an emulator acceptance check. The PC UEFI,
NVMe and production OTA checks use the Desktop build and its own test routes.

### Bring an existing Orca bot directory into Itonami

Run the read-only exporter on the Mac that owns the Orca homes and save the
result in a private task folder:

```sh
umask 077
node android/desktop/pc-ab-device/osdk/sign-publish.mts function script --spec avd.export-orca-catalog --stdout jacob-orca-catalog.json -- \
  --host jacob
```

In an Itonami build from this source, open Soshiki and choose the file under
「Bot登録を取り込む」. Soshiki creates a host circle, keeps the Orca UUID, name,
profile and agent in the local record, and ignores execution data supplied by
the file. Repeat imports are idempotent. A conflicting UUID leaves current
records intact. Orca's prompts, memory, credentials, jobs and sessions stay on
the source machine. These local records do not bind the original Orca sessions
to the separate Itonami conversation service.
