# Mainline Generic 7735HS standard apps

This integration ships verified APKs — Awai Home (`network.awai.home`, module
`AwaiHome`) and the standard apps (`AwaiStandard*`) — as ordinary
non-privileged product apps in the Mainline Generic images
(`lineage_Generic_x86_64` and `lineage_Generic_x86_64_awai_ab`). The lock
requires a top-level `home` entry for `network.awai.home` and lists the
standard apps to include in a given image. Supply each APK and its expected
signer from the app's release evidence.

## Stage a build

The previous 7735HS desktop target-files archive
`target-files-1796029321.zip` contains the signed Itonami Store v16 at
`SYSTEM/app/AwaiStore/AwaiStore.apk`. Extract that member next to the lock
as `AwaiStore.apk`, place the non-debuggable, publisher-signed Awai Home APK
(built by `android/build.py` kind `home`) as `AwaiHome.apk`, and pin both
digests and signers in the lock:

```json
{
  "schema": "awai.desktop.standard-apps.v1",
  "home": {
    "id": "home",
    "package": "network.awai.home",
    "versionCode": 16,
    "sha256": "<64-hex-sha256-of-AwaiHome.apk>",
    "signerSha256": "<64-hex-signer-cert-sha256>",
    "path": "AwaiHome.apk"
  },
  "apps": [{
    "id": "itonami-store",
    "package": "network.awai.store",
    "versionCode": 16,
    "sha256": "22001b6c1b30cff5f6504647411f1d9dab244068ae6ac500ead6f3ce71c94c9e",
    "signerSha256": "424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5",
    "path": "AwaiStore.apk"
  }]
}
```

In an isolated LineageOS source checkout at the Awai desktop manifest
revisions, with Android SDK build tools available, apply the AWAI-4094
Launcher3 fallback patch before staging:

```sh
# applies the Launcher3 fallback patch, stages the APKs, then applies the userdebug standard-apps patch
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action stage-standard-apps \
  --param source=/abs/lineage-src \
  --param buildTools=/abs/android-build-tools \
  --param lock=/abs/apk-lock.json
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

The stage verifies each APK's SHA-256, signer (rejecting debug builds and the
known Android debug signer), package, versionCode, launchable activity, native
ABI, and APK alignment. For `AwaiHome.apk`, it also checks that the manifest
declares a `MAIN`/`HOME`/`DEFAULT` intent filter with no non-zero
`android:priority` and fails closed if the `home` entry or APK is missing or
mismatched.

### Default home mechanism (AWAI-4094 / AWAI-4357)

As recorded in [the AWAI-4094 default-home analysis](../pc-ab-device/home-default-20261125.md),
the pinned Android 17 / LineageOS 24.0 platform has no `config_defaultRoleHolders`
or default-HOME resource in `framework-res`, and `ComponentResolver.adjustPriority`
caps any non-privileged `android:priority > 0` back to `0` (tying Launcher3).
Accordingly:

- `AwaiHome` is staged as a normal, non-privileged `product_specific` app
  (`PRODUCT/app/AwaiHome/AwaiHome.apk`) with implicit HOME priority `0`.
- `Launcher3` / `Launcher3QuickStep` stays installed as the fallback (not
  overridden or removed) with `android:priority="-1"` on its HOME intent filter
  in both `packages/apps/Launcher3/AndroidManifest.xml` and
  `packages/apps/Launcher3/quickstep/AndroidManifest-launcher.xml`.
- Both `stage-standard-apps.py` (at staging time) and the generated
  `check-home-fallback.py` invoked by `product.mk` (at Make parse time) fail
  closed if either Launcher3 manifest is missing `android:priority="-1"`.

Soong copies the presigned bytes into `PRODUCT/app/<module>/<module>.apk` in
target-files. The generated `receipt.json` records `home` and each staged
standard app for final-image comparison (while keeping `apps` aligned with the
F-Droid standard-app tools). Android's usual first-launch permissions and
per-operation consent still apply.

The pinned Soong checker requires uncompressed JNI entries. If a first-party
build emits compressed JNI, prepare and align the unsigned bytes before
publisher signing. Compare the ZIP entry payloads and verify the signed
artifact against a new lock before staging.

## VM verification (fresh `/data`)

After building an image with the staged directory and booting a VM on a fresh
`/data` (and completing SetupWizard without manually picking a home app):

```sh
node android/desktop/pc-ab-device/osdk/device-procedures.mts function home-role --serial "$SERIAL"
```

The Function runs `cmd package resolve-activity --brief -c android.intent.category.HOME -a android.intent.action.MAIN`
and `cmd role get-role-holders --user 0 android.app.role.HOME` on that serial only.

- `resolve-activity` must print `network.awai.home/...` (e.g.
  `network.awai.home/.HomeActivity` or `network.awai.home/network.awai.home.HomeActivity`).
- `get-role-holders` must print `network.awai.home` and keep it across a reboot.
- Fallback check (disposable `userdebug` VM): after
  `adb shell pm disable-user --user 0 network.awai.home` and a reboot,
  `get-role-holders` must resolve to `com.android.launcher3` and Launcher3 must
  remain usable.

## Placeholder

A standard app whose next version is still to come can have a placeholder in a trial image: an app without code, with the
package name of the real one, `versionCode` 1 and the public AOSP test key. Its module is then in the image and in Soong's
analysis, so that the real app goes in with `app-layer` and a short build that keeps the analysis. Since 2026-12-31 both
locks have one for Itonami, until its new version ([AWAI-4953](https://linear.app/kotobalabs/issue/AWAI-4953)).

It is made from [`placeholder-AndroidManifest.xml`](placeholder-AndroidManifest.xml) with `aapt2 link --rename-manifest-package PACKAGE`, the entry
`assets/awai-placeholder`, `zipalign -P 16 4` and `apksigner` with the test key of the pinned source. An image with a
placeholder is never shipped: product signing refuses it, as an APK and inside target-files, except in a rehearsal. The Action
`stage-standard-apps-*` refuses it too, because it wants the parts of Itonami that Home talks to; only `app-layer` takes it.

`app-layer` also takes an app that the staged source does not have yet (`id`, `package`, `module`, `versionCode`). That build needs a
new analysis.

## App readiness

| App | Package or runtime | APK evidence |
| --- | --- | --- |
| Awai Home | `network.awai.home` | Built from this repository by `android/build.py` (`--home-only`, non-debuggable `--release`, `MAIN`/`HOME`/`DEFAULT` intent filter with no `android:priority`). Staged as `AwaiHome` alongside the Launcher3 `-1` fallback patch; requires publisher signing and VM fresh-`/data` acceptance. |
| Itonami Store | `network.awai.store` | Previous PC image's v16 is signed by the Awai OS Production Store Release certificate and has no native libraries. Verified for staging. Its bundled catalog and app update behavior require runtime checks on this image. |
| Itonami | `network.itonami.app` | [Catalog r106 v1002](https://github.com/network-awai/awai-os/blob/0dc2ae2f034be9853f01ff5de2f7e2543e805d98/store/distribution/dev-20261120-r106/itonami.apk) is debug-signed. The non-debug v1004 has the arm64-v8a and x86_64 ABIs and awaits publisher signing. |
| Manimani | Itonami's default bot | Introduce the entry through Itonami and Awai Home according to the [runtime and Home responsibilities](../../../docs/otehon/home-itonami-manimani-responsibilities-20261122.md). The verified product sources define no independent Android package. |
| Murakumo | `network.awai.murakumo` | The desktop build has a dual-ABI build path and unsigned v1000 evidence ([PR #545](https://github.com/network-awai/awai-os/pull/545)). A signed release APK and digest are needed. |
| Gaka | `network.awai.gaka` | [Catalog r112 v1000](https://github.com/network-awai/awai-os/blob/0dc2ae2f034be9853f01ff5de2f7e2543e805d98/store/distribution/dev-20261123-r112/gaka.apk) has only arm64-v8a. The non-debug v1001 has the arm64-v8a and x86_64 ABIs and awaits publisher signing. |
| Dougaka | `network.itonami.dougaka` | [Catalog r113 v1000](https://github.com/network-awai/awai-os/blob/0dc2ae2f034be9853f01ff5de2f7e2543e805d98/store/distribution/dev-20261123-r113/dougaka.apk) has only arm64-v8a. A separate non-debug x86_64 release build from [the owning source](https://github.com/cloud-itonami/app-itonami-dougaka/tree/ef90276bef2940fb94db9dc32ca1bb0db8675bf9/app) produced unsigned v1000 and awaits publisher signing. |
| Hozon | `network.awai.hozon` | New application ID (owner decision 2026-12-16, codex:awai-app-android-pkg-wamei). Built from [app-hozon](https://github.com/network-awai/app-hozon) `tauri/`; staged as `AwaiStandardHozon` once a signed release APK is pinned. |
| Awai Drive (retired ID) | `network.awai.drive` | Only the final handover build (`AWAI_PACKAGE_ROLE=legacy`) is staged, and only while an updated image still has data under this ID; it exports to Hozon. Previously: The non-debug x86_64 release build from the [owning source](https://github.com/network-awai/app-hozon/tree/f7b7e3d65c0b0672404575016150591b0ba60acd/tauri) produced unsigned v1000. It awaits publisher signing. |
| Syachi | `network.itonami.syachi` (planned) | Requested as a default app on 2026-12-05 ([AWAI-4278](https://linear.app/kotobalabs/issue/AWAI-4278)). The [owning source](https://github.com/cloud-itonami/app-itonami-syachi) now builds Android release APKs for arm64-v8a and x86_64 (app PRs [#40](https://github.com/cloud-itonami/app-itonami-syachi/pull/40) and [#43](https://github.com/cloud-itonami/app-itonami-syachi/pull/43)). They request no INTERNET permission and are 16 KB aligned. The store is sealed with an Android Keystore key, and desktop-only host features are hidden. The owner approved the publisher key role on 2026-12-05 ([AWAI-4282](https://linear.app/kotobalabs/issue/AWAI-4282)). The key has not been created yet. Add the lock entry, Catalog and installer pins after the owner signs the release APK and the signer certificate is recorded. |

A staged APK is a build input. Device acceptance covers the final image's
APK digests, the app list after setup, and launching each app on the 7735HS.
