# Rehearsal of the arm64 product signing (AWAI-4885)

30 December 2026. The whole way from key creation to an updated VM, with throw-away keys and a program in place of the 1Password
CLI. No real key was read, made or used, and nothing was published. The rehearsal keys say REHEARSAL in their names; they were
deleted afterwards. The steps of the real run are in the [runbook](../../../android/release-signing/product/RUNBOOK.md).

## What was signed

| Build | Input target-files | Signed target-files | Time |
| --- | --- | --- | --- |
| 1796450905 | `53398797…4580d964` | `4100c0e22f76d53ad71cd3ea4a2f807b1f5c759f890440aa88d0bffe21f12535` | 6 min 16 s |
| 1796450906 | `218ddd0a…fffd8863` | `6fc8138c76fffcaeea83b26bf080771b3e4b51d275afeab3023aa21e9b24c9da` | 9 min 38 s, busy host |
| 1796452010, the full build of AWAI-4878 | `9e27da51…84ea23fad` | `f4f0a496b593c9479ae430f4e27786933d0eb30d8158831f7af4b5698a76db51` | 5 min 49 s |

About 965 signatures by 101 roles for each. The tools ran on gad; each signature came from the session on the Mac. `sign-target-files`
accepted each output only after reading back every signer, the certificates in the SELinux policies, `otacerts.zip`, the build tags
and AVB with rollback index 1.

The archives stay on gad in the signing image of this task until it is removed; they can be made again, but not byte for byte, because
the keys are gone.

These three runs used the role table before the review: it signed Nyuryoku, Yomiage and Talkback with `releasekey` and set rollback index 1. The
table no longer has these apps, and the index is the one of the archive. See "After the review".

## Steps and times

| Step | Result | Time |
| --- | --- | --- |
| Create OTA, AVB, PK, KEK and db | 5 keys in the stand-in vault, public files only outside it | about 10 s |
| Open the session | 103 keys, each equal to its pinned public key | 3 s |
| Disk profile, loader with the new AVB key | unsigned loader `41c71b36…` | 1 s; 1 min 58 s |
| Loader signature with the new db key | `c1b5d65c…` | under 1 s |
| Firmware variables that trust only the new PK, KEK and db | read back | 3 s |
| Update 1796450905 → 906 | 168,771 bytes, `d9513982…596e8ccc` | 1 min 50 s |
| Update 906 → 1796452010 | 54,017,688 bytes, `668d83d8…2d727b4` | 3 min 44 s |
| Disk | 64 GiB sparse | 6 min |
| Disk to the Mac, as a difference to one that was there | 156 MB | 3 min |
| Read the signers of a signed image | 178 APK, 59 APEX | 15 s |
| Publisher signature of an unsigned app | Dougaka, Drive | 2 s each |

Actions with their times: [`runs.json`](runs.json). The runs from 12:04 UTC on belong to "After the review".

## On the Mac

QEMU with Secure Boot on, a TPM of its own, and firmware variables that trust only the rehearsal keys.

| Check | Result |
| --- | --- |
| Start of 1796450905 | `AVB verification passed. Device is unlocked: false … Color: green`; on the device `green`, `locked`, `user`, `release-keys`, verity `enforcing`, SELinux `Enforcing` |
| Update to 906 in the Updater app | verified and installed in under 12 s, then started from slot B, green |
| User data | a 20 MB file, a text file, a contact, a setting, the Android ID and the PIN are the same ([before](user-data-before-update.txt), [after](user-data-after-update.txt)) |
| After setup | Home and the Awai apps start ([screen](home-after-update.jpg)). The only crashes are those of Bluetooth without an adapter, known from the test-key builds (AWAI-4861) |
| Update 906 to 1796452010, the full build, in the Updater app | verified and installed in under 30 s, then started from slot A: `green`, `locked`, `user`, `release-keys`, verity `enforcing`, SELinux `Enforcing`; the same user data and PIN, setup still finished ([after](user-data-after-update-1796452010.txt), [screen](home-after-update-1796452010.jpg), [log](serial-signed-906-then-1796452010.txt)). Only the two Bluetooth processes crash |

Setup was not finished before the first update: its last tap was missing. So the setup screen came again after the update. The setting was never
written before; it was not lost.

## Refusals

| Case | What refused it |
| --- | --- |
| Loader signed with another db key | The firmware: `failed to load Boot0001 … Access Denied` ([log](serial-otherdb.txt)) |
| `vbmeta` with the same content, signed with another AVB key | The loader: `vbmeta_a: Public key used to sign data rejected … Color: red. Cannot continue boot` ([log](serial-otheravb.txt)). The firmware then tries the loader once more, which reports `TPM_POLICY_MISMATCH` |
| Update signed with another OTA key | The Updater app: `Verification failed, file has been deleted` ([screen](update-other-key-refused.jpg)). `generate-signed-ota` had refused to make it, because the image does not hold that certificate; it was made with the AOSP tool directly |

The unit tests cover the failures of the tools: a declined prompt, an item that reads back differently, a key that does not match, a
missing item, and that no message or log holds key bytes.

## After the review

The same day, with a new set of throw-away keys. The VM was not started again.

| Check | Result |
| --- | --- |
| Keys of the target and publisher keys for Nyuryoku, Yomiage and Talkback | 1.6 s and 1.4 s; the session then loaded 108 keys in 2 s |
| gad before `open` | no socket, no request possible; `open` connected it in under 2 s |
| Publisher signature of the three apps of the arm64 image, before `open` | 1 to 3 s each. `apksigner` verifies the new signer as the only one, and every other file in the APK is the same. Each holds `arm64-v8a` and `x86_64`, so the PC can take the same file |
| 1796452010 with a table that does not have the signers in the image | refused in 18 s, before the first request: Dougaka, Nyuryoku, Talkback and Yomiage are named |
| 1796452010 with `rollbackIndex=4` | refused in 21 s: `The archive has rollback index 5; 4 is lower` |
| 1796452010 without `rollbackIndex` | signed in 7 min 7 s with index 5, read back from `vbmeta`; 956 signatures; `d7ec41af0a7c3e55830fdde0d77f87cff12ef71972d51f220c19b0456d6aac50`. The rehearsal table took the four apps with the signers they have |
| The older image for the update test: 1796452009, on top of the output of 1796452010 | built in 13 min 22 s with `buildDateTime=1798613491`, one hour before the candidate's date; 0 source differences; archive `1d337ba06e6d963c29ff158e68b22a0f3629aeeb230ad56e27d1b0609ff698d2`. Signed in 5 min 33 s, index 5: `3b1dc74241dbc22b06b4f33bf28819e9823fb36804be5b51bfa3785189125a04` |
| Update 1796452009 → 1796452010 | made in 1 min 49 s without a downgrade error, 164,708 bytes, signature of the payload verified: `6222366d723a352fe90708701faf7f6466d4648c3c9315a0132f30c300f382e0`. Not installed in a VM |

An older image needs an earlier build date, not only a lower number: AOSP's `ota_from_target_files` refuses an incremental package whose
target has an earlier `ro.build.date.utc` than its source, and `update_engine` refuses such an update on the device.

## The same signers as on the PC

[`signer-comparison.json`](signer-comparison.json) compares the PC candidate 1796450149 with the signed build 1796452010 by role: 318 common
modules, 294 with the same role. With real keys the same role means the same certificate, because each role has one pinned public key.

| Difference | Modules |
| --- | --- |
| Dougaka: Murakumo IPC (`24cb7408…`) on the PC, `a90ff0c5…` on arm64 | 1 |
| Resource overlays: **the PC candidate has them with the public AOSP test key** (`a40da80a…`), arm64 gets `releasekey` | 23 |
| Only on the PC: Drive (`0edfbeb6…`) | 1 |
| Only on arm64: six `AwaiBrandOverlay*`, and Nyuryoku, Talkback and Yomiage, which come with the AOSP test key and got `releasekey` in this run | 9 |

`a90ff0c5…` is `CN=AWAI Release, O=AWAI, C=JP`: the release key of seven creator apps in the Store development catalog of 23 November
(AWAI-3115, #473). AWAI-4696 could not find it on the release Mac. It is not a publisher role of the 7735HS apps.

## The two unsigned arm64 apps

Built by the Action `build-tauri-apk`, release, not debuggable, only `arm64-v8a`, aligned to 16 KiB.

| | Drive | Dougaka |
| --- | --- | --- |
| Package, versionCode | `network.awai.drive`, 1000 | `network.itonami.dougaka`, 1000 |
| Source | `network-awai/app-hozon` `f7b7e3d65c0b0672404575016150591b0ba60acd` | `cloud-itonami/app-itonami-dougaka` `ef90276bef2940fb94db9dc32ca1bb0db8675bf9` |
| SHA-256, unsigned | `63fe67e7cb2f44e6917d8ad4b7ff1b385f965b3a682eb0dd3b34c707a7080d87` | `c778d9202848b3873e956bb7b8330607e9aea796ebbf1a152ee56ef13684771a` |
| Against the APK in the PC candidate | 683 files equal, 0 different; only the native library is of the other processor | 675 files equal, 0 different; the same |

`AWAI_PACKAGE_ROLE=legacy` was set for Drive but has no effect in this commit: the switch came later, with `114b08a` (app-hozon#45). So the Drive
that the PC ships is the original app and not a handover build.

## Not shown here

- The 1Password prompts, the speed of `op`, and the titles of 97 OS items and two publisher items, which no record names.
- Real hardware. The VM draws with software and has no Bluetooth.
- A start of the archives signed after the review, and the update 1796452009 → 1796452010 in a VM. The first set was started and updated.
- A full update package signed this way; only incremental ones were made.
- Signing the PC's image: the table and the Action take `7735hs`, but only its signers were read, nothing was signed for it.
