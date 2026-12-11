# Brave on the 7735HS development image

The 7735HS `lineage_Generic_x86_64-userdebug` build can include the official
Brave mono APK as a regular product app. It appears in the launcher under
`com.brave.browser`. The Soong import keeps the upstream APK bytes and signer.
Android grants runtime permissions through its usual prompts.

| Input | Pinned value |
| --- | --- |
| Version | 1.100.59 (430005908) |
| Package | `com.brave.browser` |
| ABI | `x86_64` |
| Bytes | 407232737 |
| APK SHA-256 | `e26b7605b90fedf153ddbb5a72d80fc76817dcc81343aadc8ea26be38a3f2791` |
| APK signer SHA-256 | `9c2db70513515fdbfbbc585b3edf3d7123d4dc67c94ffd306361c1d79bbf18ac` |

The [GitHub release](https://github.com/brave/brave-browser/releases/tag/v1.100.59)
and the signed index of Brave's [stable F-Droid repository](https://brave-browser-apk-release.s3.brave.com/fdroid/repo/index.html)
list the same APK hash. The F-Droid index also reports the Android signing
certificate. Use the x86_64 mono APK for the native libraries required by
this target. [Brave Android installation guide](https://github.com/brave/brave-browser/wiki/Installing-Brave-on-Android)

## Build

Download `BraveMonox64.apk` from the pinned release. From [`../../pc-ab-device/osdk`](../../pc-ab-device/osdk/README.md), run fleet-ops `stage-brave-apk` (replaces [`stage.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/mainline-generic/brave/stage.sh), AWAI-4377) with Python 3 and Android SDK Build Tools 36.1.0:

```sh
node fleet-ops.mts plan --kind stage-brave-apk --param lineageRoot="$LINEAGE_SRC" \
  --param apk="$BRAVE_APK" --param buildTools="$ANDROID_SDK_ROOT/build-tools/36.1.0"
node fleet-ops.mts run --operation <id> --approval <reference> --gate <bot-execution-ontology>/gate.mts
```

The stager verifies the input and adds the module to the existing
`lineage_Generic_x86_64` product. The product build rechecks the staged
APK's SHA-256 with `sha256sum`. Build `AwaiBrave` or the full development
image from that checkout. For image acceptance, read back the installed APK,
check the certificate, then open Brave from the launcher on the x86_64 test
image. Android presents Brave as a standard product app and lets the user
choose the default browser.

## Distribution

Brave describes distribution under its open-source license in the announcement
for its F-Droid repository. Its terms for the executable and use of its marks
have a separate scope. This staging recipe covers the development image.
Commercial distribution of the official APK inside an Awai image or public
OTA still needs an applicable distribution basis for that binary and its
marks. [Brave's F-Droid announcement](https://brave.com/blog/f-droid/)
[Brave's terms of use](https://brave.com/terms-of-use/)
