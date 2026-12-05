# Mainline Generic 7735HS standard apps

This integration ships verified APKs as ordinary product apps in the
`lineage_Generic_x86_64-userdebug` image. The lock lists the apps to include
in a given image. Supply each APK and its expected signer from the app's
release evidence.

## Stage a build

The previous 7735HS desktop target-files archive
`target-files-1796029321.zip` contains the signed Itonami Store v16 at
`SYSTEM/app/AwaiStore/AwaiStore.apk`. Extract that member next to the lock
as `AwaiStore.apk` to reproduce this Store-only development input:

```json
{
  "schema": "awai.desktop.standard-apps.v1",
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
revisions, with Android SDK build tools available:

```sh
python3 "$AWAI_OS/android/desktop/mainline-standard-apps/stage-standard-apps.py" \
    --source-root "$LINEAGE_SRC" --build-tools "$ANDROID_BUILD_TOOLS" \
    --lock "$APK_LOCK"
git -C "$LINEAGE_SRC/device/mainline/generic" apply \
    "$AWAI_OS/android/desktop/mainline-standard-apps/mainline-userdebug-standard-apps.patch"
```

The stage verifies the APK SHA-256, signer, package, version, launchable
activity, native ABI and APK alignment. Soong copies the presigned bytes
into `PRODUCT/app/<module>/<module>.apk` in target-files. The generated
`receipt.json` records each staged APK for final-image comparison. Android's
usual first-launch permissions and per-operation consent still apply.

The pinned Soong checker requires uncompressed JNI entries. If a first-party
build emits compressed JNI, prepare and align the unsigned bytes before
publisher signing. Compare the ZIP entry payloads and verify the signed
artifact against a new lock before staging.

## App readiness

| App | Package or runtime | APK evidence |
| --- | --- | --- |
| Itonami Store | `network.awai.store` | Previous PC image's v16 is signed by the Awai OS Production Store Release certificate and has no native libraries. Verified for staging. Its bundled catalog and app update behavior require runtime checks on this image. |
| Itonami | `network.itonami.app` | [Catalog r106 v1002](https://github.com/network-awai/awai-os/blob/0dc2ae2f034be9853f01ff5de2f7e2543e805d98/store/distribution/dev-20261120-r106/itonami.apk) is debug-signed. The non-debug v1004 has the arm64-v8a and x86_64 ABIs and awaits publisher signing. |
| Manimani | Itonami's default bot | Introduce the entry through Itonami and Awai Home according to the [runtime and Home responsibilities](../../../docs/otehon/home-itonami-manimani-responsibilities-20261122.md). The verified product sources define no independent Android package. |
| Murakumo | `network.awai.murakumo` | The desktop build has a dual-ABI build path and unsigned v1000 evidence ([PR #545](https://github.com/network-awai/awai-os/pull/545)). A signed release APK and digest are needed. |
| Gaka | `network.awai.gaka` | [Catalog r112 v1000](https://github.com/network-awai/awai-os/blob/0dc2ae2f034be9853f01ff5de2f7e2543e805d98/store/distribution/dev-20261123-r112/gaka.apk) has only arm64-v8a. The non-debug v1001 has the arm64-v8a and x86_64 ABIs and awaits publisher signing. |
| Dougaka | `network.itonami.dougaka` | [Catalog r113 v1000](https://github.com/network-awai/awai-os/blob/0dc2ae2f034be9853f01ff5de2f7e2543e805d98/store/distribution/dev-20261123-r113/dougaka.apk) has only arm64-v8a. A separate non-debug x86_64 release build from [the owning source](https://github.com/cloud-itonami/app-itonami-dougaka/tree/ef90276bef2940fb94db9dc32ca1bb0db8675bf9/app) produced unsigned v1000 and awaits publisher signing. |
| Awai Drive | `network.awai.drive` | The non-debug x86_64 release build from the [owning source](https://github.com/network-awai/app-drive/tree/f7b7e3d65c0b0672404575016150591b0ba60acd/tauri) produced unsigned v1000. It awaits publisher signing. |
| Syachi | `network.itonami.syachi` (planned) | Requested as a default app on 2026-12-05 ([AWAI-4278](https://linear.app/kotobalabs/issue/AWAI-4278)). The [owning source](https://github.com/cloud-itonami/app-itonami-syachi) now builds Android release APKs for arm64-v8a and x86_64 (app PRs [#40](https://github.com/cloud-itonami/app-itonami-syachi/pull/40) and [#43](https://github.com/cloud-itonami/app-itonami-syachi/pull/43)). They request no INTERNET permission and are 16 KB aligned. The store is sealed with an Android Keystore key, and desktop-only host features are hidden. The owner approved the publisher key role on 2026-12-05 ([AWAI-4282](https://linear.app/kotobalabs/issue/AWAI-4282)). The key has not been created yet. Add the lock entry, Catalog and installer pins after the owner signs the release APK and the signer certificate is recorded. |

A staged APK is a build input. Device acceptance covers the final image's
APK digests, the app list after setup, and launching each app on the 7735HS.
