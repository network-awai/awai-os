# The arm64 VM image from one full build, and two apps put in afterwards (AWAI-4901)

1796452014 is built from one commit into an empty directory, and checked in the VM on the Mac. It carries test keys and is not
published. A short build on top of its output then replaced Dougaka and Drive by copies signed with a throw-away key, as the owner's
signing session will do with the real ones.

| Asked | Shown |
| --- | --- |
| Full build within the limits of AWAI-4889 | 4 h 26 min, 30.3 GiB at most in its processes, nothing ended by the kernel |
| Every difference from 1796452010 has a reason | [below](#compared-with-1796452010); 5,440 files differ or are on one side only |
| Starts in the VM, updates from 1796452010 with user data kept | yes, [below](#in-the-vm) |
| One release record with the PC | [`awai-meiji-1796452014.json`](../../../releases/awai-meiji-1796452014.json), with PC 1796452002. A draft: both carry test keys |
| Two signed apps by a short build, nothing else changed | 7 min 24 s; 6 of 13,530 files differ, [below](#two-apps-on-top) |

## The full build

| | |
| --- | --- |
| Source | `f619c9f9`, equal to `source-record-vm-arm64.json` before and after the build |
| Time | 15,971 s for 174,616 steps, 8 jobs, 2 of them heavy |
| Memory | processes 30.25 GiB at most; unit 40 GiB with the page cache, its limit; 4 GiB of swap |
| The host meanwhile | never below 25.8 GiB of memory and 12.6 GiB of swap free |
| target-files | 2,768,016,638 bytes, SHA-256 `12a89737e531904ba3751464e2691b119b959a5c818d7ea78179f81433774c70` |
| Disk image | SHA-256 `5ce55ac8ae607309e77c659602a925f5537382d53a6de2126aa4c4e505b59231`, the same on gad and on the Mac |
| Loader | that of 1796452010, `409aee70…625d44f2a21`; the profile of the disk is the same |

[`build-record-1796452014.json`](build-record-1796452014.json) has the revision of each of the 1,259 projects, the kernel and its configuration.

## Compared with 1796452010

8,098 files are equal. [`comparison-1796452010.json`](comparison-1796452010.json) names every other file except the 5,148 kernel files, with its cause.

| Files | Why |
| ---: | --- |
| 8 only in 1796452010 | Nyuryoku, Yomiage, TalkBack, and 5 files of Bluetooth, taken out in AWAI-4887 |
| 2 only in 1796452014 | Drive, and the file that says the VM has no Bluetooth |
| 5,148 | kernel modules and lists: they hold the path and the date of the kernel build |
| 19 | the source changed: names, Bluetooth, Settings, SystemUI, Dougaka's APK, `init` without the vendor library, and the notices |
| 92 | images and archives made from the other files |
| 5 | build number and date, and lists of files or projects |
| 150 | 144 `.odex` and 5 `.art` name the checksums of the boot image, which changed with `framework.jar`; their code is the same. `libgallium_dri.so` differs in its build ID only |
| 16 | the comparison tool has no class for them. Each follows from `framework.jar` or `services.jar`, checked one by one: `followsFrom` in the record |

## In the VM

MacBook Pro with M1 Max and 32 GB, on mains power; QEMU with HVF, 4 processors and 4 GiB. Other work ran on the Mac. Raw values:
[`vm-1796452014.txt`](vm-1796452014.txt) and [`update-1796452010-to-1796452014.txt`](update-1796452010-to-1796452014.txt).

| | |
| --- | --- |
| First start, to the welcome screen | 27 s (load 6.9); green, locked, encrypted |
| Two watches of 10 minutes, on the welcome screen and with Home open | no crash, no hang, no dialog, no Bluetooth process |
| Apps with an icon | 20 of 20 open without a crash |
| Restart, to the lock screen | 15.5 s (load 7.2) |
| Memory used with Home open | 1,698,462 of 3,974,568 KiB |
| Update from 1796452010 | 75 s to install, then slot B, green. Two files, the device name, the display time and the finished setup are as before |
| Packages | 207 before, 205 after: Nyuryoku, Yomiage and TalkBack are gone, Drive is new |

![Home after the update](home-after-update.png)

One finding, not from this work: just before "Reboot" is offered, Android compiles the apps for the new image. In 1796452010 that step
gives up (`dexopt_chroot_setup`), because `/system_ext` is a link in this product. The update is not affected; the apps are
left to be compiled later, which was not measured. 1796452014 has the same link, so its next update will show it too.

## Two apps on top

`build-ops app-layer` put the two APKs into a layer of their own, and `source-build-overlay` built over the finished output, with the same number
and date. The output below was only read.

| | Short build | Older image on top of it |
| --- | ---: | ---: |
| Time | 444 s | 489 s |
| Steps | 97 | 90 |
| Peak of the processes | 19.7 GiB | 20.0 GiB |
| Limit of the unit | 40 GiB | 24 GiB |
| Waited for memory | 244 s, for 60 GiB | 0 s, for 44 GiB |

[`comparison-short-build.json`](comparison-short-build.json): 13,524 files are equal, no file is new or missing, and 6 differ.

| File | Why |
| --- | --- |
| `AwaiStandardDougaka.apk`, `AwaiStandardDrive.apk` | the signature; without it they are equal |
| `system.img` | contains the two apps |
| `vbmeta.img`, `vbmeta_digest.txt` | contain the digest of `system.img` |
| `product/etc/build.prop` | `ro.lineage.version` and `ro.lineage.display.version` hold the day of the build: 20261231 instead of 20261230. `vendor/lineage` takes it from the clock, not from the build date. Built on the same UTC day, the file is equal |

So the checks of the full build hold for the image with the two signed apps. In the VM the new image starts (green, locked), names the new SHA-256 of
both apps, and opens all 20 apps without a crash: [`vm-short-build.txt`](vm-short-build.txt).

The older image has a lower number and a date one hour earlier, for the update test of the signing session. It differs from the full build in 17 files: the
same six, and those that hold the number and the date.

Soong does not repeat its analysis when only these files, the number or the date change. That is why such a build now gets 24 GiB instead of 40, and may start
with 44 GiB free instead of 60 (`reuseAnalysis`). It stops if Soong starts an analysis after all.

## Not shown here

- Product keys and the publishers' keys of Dougaka and Drive. The short build used a throw-away key, which is deleted.
- Dougaka with Murakumo: Murakumo accepts only apps with its own signer.
- An update to the image of the short build, 3D graphics, audible sound, and times on a quiet Mac.
