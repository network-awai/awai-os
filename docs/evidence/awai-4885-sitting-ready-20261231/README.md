# Ready for the sitting: three more apps in the arm64 VM, and the rehearsal of what is new (AWAI-4885)

The owner decided on 31 December 2026 that Nyuryoku, Yomiage and TalkBack get publisher keys (`orca:item:1737#e32605`), and that OTA and AVB
get a copy in the delegated vault (`orca:item:1731#e32597`). 1796452016 is the image the sitting starts from. It carries test keys and is
not published. No real key was made, read or used here.

| Asked | Shown |
| --- | --- |
| The three apps in the image before the sitting | a short build in 9 min; every difference from 1796452014 has a reason, [below](#compared-with-1796452014) |
| The VM starts, runs, restarts and updates with user data kept | yes, [below](#in-the-vm) |
| Japanese: Nyuryoku, Yomiage, TalkBack | Nyuryoku and Yomiage yes. TalkBack turns on and off and speaks, but **does not move through Home**, [below](#talkback-on-home) |
| The new steps, with throw-away keys | all of steps 1 to 12 with 108 keys and five apps, [below](#the-rehearsal) |

## The build

| | |
| --- | --- |
| Source | `8e4becab`, equal to `source-record-vm-arm64.json` before and after the build |
| On top of | the output of 1796452014, which was only read |
| Time | 08:34 to 08:43 UTC; it did not wait for memory |
| target-files | 2,936,081,958 bytes, SHA-256 `eb41bc2b8b8e131fa7a9cbb0adc583d02b7f0cc858f26c90ed0e6a3fb2511540` |
| Disk image | SHA-256 `6951f22dbf6a3a7ad68cf34b64ad7085c53d06beb3d5da23189292aadd74c2d3`, the same on gad and on the Mac |
| Loader | that of 1796452014, `409aee70…625d44f2a21`; the profile of the disk is the same |

[`build-record-1796452016.json`](build-record-1796452016.json) has the revision of each of the 1,259 projects; none differs from the pin.

## Compared with 1796452014

13,512 files are equal. [`comparison-1796452014.json`](comparison-1796452014.json) names the others.

| Files | Why |
| ---: | --- |
| 3 only in 1796452016 | the APKs of Nyuryoku, Yomiage and TalkBack |
| 2 | `apkcerts.txt` and `filesystem_config.txt` list these APKs |
| 7 | `build.prop` files with the number and the date of the build |
| 1 | `vendor_service_contexts`: the label of the display's `mapper/fb` was there twice, now once |
| 8 | six images, `care_map.pb` and `vbmeta_digest.txt`, made from the files above |

## In the VM

MacBook Pro with M1 Max and 32 GB on mains power; QEMU with HVF, 4 processors and 4 GiB. Other work ran on the Mac, for a part of the time a second VM.
Raw values: [`vm-1796452016.txt`](vm-1796452016.txt) and [`update-1796452014-to-1796452016.txt`](update-1796452014-to-1796452016.txt).

| | |
| --- | --- |
| First start | green, locked, encrypted |
| Watch of 10 minutes | no crash, no hang, no dialog; 21 pictures |
| Apps with an icon | 21 of 21 open without a crash. Yomiage and TalkBack have none |
| Restart | lock screen after about 16 s |
| Update from 1796452014, incremental | slot B, green. Two files, the device name, the display time and the finished setup are as before; 205 packages before, 208 after |

With Japanese chosen in the setup:

| | |
| --- | --- |
| Nyuryoku | is the keyboard without a setting. `にほんご` became `日本語` from a hardware keyboard, `はな` became `花` on the screen |
| Yomiage | is the speech engine without a setting. The VM has no sound, so the state of the audio system was read: an audio track of `network.awai.yomiage` ran while TalkBack spoke, and frames were written to the output. "Play" on Settings › Text-to-speech stays grey, so Settings cannot try the voice. The reason is not known |
| TalkBack | turned on in Settings, with Android's question about full control; turned off there again. In Settings it marks items and speaks |

After the update the system language was English, and Android kept its own keyboard. Whether a Japanese user of the old image gets Nyuryoku by the update alone was not tried.

![Kana to kanji on the screen](japanese-on-screen-keyboard.png)

### TalkBack on Home

On Home, TalkBack speaks, but no item of the page got its mark: not with its keys, and not by touch, in four tries over 25 seconds after a fresh
start of TalkBack. A new piece of speech began every 10.6 seconds, for several minutes, also after Home was left, and keys waited meanwhile. What it said is
not known: the VM has no sound. It may be the whole page of Home, or TalkBack's own notice at the top of the screen.

Home v26 in this image does not have [#1496](https://github.com/network-awai/awai-os/pull/1496), which stops TalkBack from reading the whole page at the start of Home. That is
the likely cause, not a shown one. It was not tried with the newer Home. The sitting does not depend on it.

The Meta key alone opens Home, so a TalkBack command that begins with Meta can leave the app.

## The rehearsal

With throw-away keys and a program in place of `op`. The two builds, both signatures and the packages ran on gad as they will in the sitting.

| Step | Result |
| --- | --- |
| 1 to 3 in one terminal tab, by one command | 7 s; the four commands ran in one session on one tty. 108 keys loaded. OTA and AVB are in both vaults, PK, KEK and db in the owner's only |
| 4 | the public files; the tests of the folders pass with them. This found tests that held only before the publisher keys exist; they are corrected |
| 5 | five APKs signed in 18 s, `app-layer` 3 s, the lock and the source record written |
| 6, 7 | 358 s and 336 s with the comparison of the source. Nothing waited for memory. [`comparison-short-build.json`](comparison-short-build.json): 13,524 files equal, 9 different, the five APKs and what is made from them. [`comparison-older-image.json`](comparison-older-image.json): the same and the files with number and date |
| 8 | 238 s and 235 s |
| 9 | profile 2 s, loader build 116 s, its signature 9 s |
| 10 | full package 262 s, incremental from the older image 87 s |
| 11 | the session closed; its keys were gone from memory |
| 12 | both images: no signer problem against the role table, and no public AOSP certificate in 269 packages. The firmware variables with PK, KEK and db were made |

This run also found that the two disk actions have to be started on gad; the runbook says so now.

The PC's lock with the three signed files passes its tests too.

## Not shown here

- 1Password itself: the prompt, its speed, and the titles of 99 items.
- Dougaka with Murakumo, which accepts only apps with its own signer.
- The signed image of this rehearsal in the VM. A signed image started and updated in the VM on [30 December](../awai-4885-arm64-signing-rehearsal-20261230/README.md).
- Audible sound.
