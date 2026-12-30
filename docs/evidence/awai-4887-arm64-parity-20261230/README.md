# The arm64 VM product before the build with product keys (AWAI-4887)

Three test builds on top of the output of 1796452010, checked in the VM on the Mac. All carry test keys. Nothing was
published, and none of them is a release candidate.

| Asked | Shown in the last test build, 1796452013 |
| --- | --- |
| The PC's app list | the 9 apps of `lock-7735hs.json`, all opened without a crash. Dougaka and Drive carry the public AOSP test key; their publishers' signatures are still to come. Nyuryoku, Yomiage and TalkBack are out |
| No Bluetooth crash and no dialog for 10 minutes | two starts of 10 minutes each: no crash, no hang, no error dialog, no Bluetooth process |
| A name for people | `Awai OS VM` as model and device name. `ro.product.device` is still `Generic_arm64` |
| PC sources unchanged | no changed file is named in `source-record-7735hs.json`, and 1796452002 still matches its record |
| Start time and memory | below |

## What Settings did without an adapter

With Bluetooth gone, AOSP's Settings ended on every page that expects an adapter, "Accessibility", "Connected devices" and
"Sound & vibration" among them. To find them all, each page was opened by name and by action, each in a new process:
[`settings-pages.json`](settings-pages.json). Of 429 names 305 open, of 334 actions 258; the others are refused to `adb`.

| Build | Commit | Pages and actions that ended | Fixed in it |
| --- | --- | ---: | --- |
| 1796452011 | `352ecc16` | 51: 48 names, and 3 actions before the check was cut off | Bluetooth off, names, apps |
| 1796452012 | `225578f1` | 59 | Accessibility, Hearing devices, Connected devices, Pairing, device picker, audio sharing |
| 1796452013 | `3037f666` | 53 | Sound & vibration, the volume panel, the "Hearing devices" tile in the quick settings |

None of the 53 left comes from the missing adapter. They are stock AOSP, and this work does not change them:

- pages for a phone, a face or a fingerprint reader, which the VM does not have;
- pages opened without the app, channel, device or address they are about. A link from another page gives them that;
- faults of AOSP itself: Wi-Fi Direct when it closes, the network setup page, the notification redaction page, the
  screen automation page, the old Bluetooth alias, and "Language & region" when opened by name.

![Sound & vibration](sound-page.png)

Also [`volume-panel.png`](volume-panel.png), [`about-page.png`](about-page.png) (taken in 1796452011) and [`home.png`](home.png).
"Connected devices" in the list of Settings still has the fixed subtitle "Bluetooth, pairing".

## Start time and memory

MacBook Pro with M1 Max and 32 GB, on mains power; QEMU with HVF, 4 processors and 4 GiB. The Mac was not quiet: other
work ran on it, so these are not best values. [`vm-1796452013.txt`](vm-1796452013.txt) has the raw values.

| | Time | Load of the Mac |
| --- | ---: | ---: |
| First start, from the start of QEMU to the welcome screen | 27.7 s | 5.4 |
| Third start, from the start of QEMU to the lock screen's first picture | 15.4 s | 5.3 |
| Third start, from the kernel to the end of the start animation | 8.6 s | 5.3 |

| Memory with Home open, 11 minutes after the start (load 4.7) | |
| --- | ---: |
| Used in the VM | 1,695,997 of 3,974,564 KiB |
| Free, with caches | 2,372,482 KiB |
| QEMU on the Mac, resident | 4,660,720 KiB |

The same measurement in 1796452011 gave 1,878,314 KiB used, at load 5.6.

## The builds

`source-build-overlay` on gad, over the output of 1796452010, 4 jobs, 2 of them heavy. Each started only after the layer equalled
`source-record-vm-arm64.json`, and it did so again after the build: 0 differences.

| | 1796452011 | 1796452012 | 1796452013 |
| --- | ---: | ---: | ---: |
| Steps | 2,627 | 223 | 209 |
| Time | 2,611 s | 669 s | 873 s |
| Peak of the processes | 31.9 GiB | 28.4 GiB | 32.2 GiB |
| Processes the kernel ended | 0 | 0 | 0 |

| 1796452013 | |
| --- | --- |
| target-files | 2,767,984,830 bytes, SHA-256 `df48a123d212634f827d82dd49a0b944883e04fe0d92691d4b5ecc2f467b78fe` |
| Disk image | SHA-256 `d18c015178b72a5271d93788ec9adcb274a8ca8d8dd565b7dc8f57f8e49f338a`, the same on gad and on the Mac |
| Loader | that of 1796452010, `409aee70…625d44f2a21`; the profile of the new disk is the same |

An earlier try of the first test build used too much memory and gad ended another service, ComfyUI, four times. The limits were
corrected before the builds above ([AWAI-4889](https://linear.app/kotobalabs/issue/AWAI-4889)).

## The next full build

For the publisher-signed Dougaka and Drive only `lock-vm-arm64.json` and the entries of the two apps in
`source-record-vm-arm64.json` change. The steps are in [the README](../../../android/desktop/vm-arm64/README.md#changing-or-adding-an-app).

## Not shown here

- A build from an empty directory. In these test builds the vendor `build.prop` still names 1796452011, because the build
  reused it; a full build writes it anew.
- Dougaka with Murakumo. Murakumo accepts only apps with its own signer.
- An update from 1796452010 to one of these builds, 3D graphics, audible sound, and times on a quiet Mac.
