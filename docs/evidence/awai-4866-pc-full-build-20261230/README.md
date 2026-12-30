# Full source build 1796452002 of the 7735HS product (AWAI-4866)

The first build of `lineage_Generic_x86_64_awai_ab` whose whole source is one awai-os commit, `0ad9aedf`. It is a user
build with throwaway evaluation keys. It is not a release candidate and nothing was published. The release candidates
up to 1796450149 are a chain: a build of 3 December and partial replacements on it.

| | |
| --- | --- |
| Action | `source-build-overlay.20261230032956`, 2026-12-30 03:30 to 06:03 UTC, 2 h 33 min |
| Before the build | 1,263 projects compared with `source-record-7735hs.json`: 0 differences; checkout clean and on main; new empty output directory; no reused output |
| Targets | `target-files-package otatools`, kernel and 4,341 modules included |
| target-files | 2,936,417,029 bytes, SHA-256 `bd346de2…2e38daa` |
| Kernel | `7.3.0-gaef13bd66e42`, configuration `6d1c8a7f…e42cef50`, the same as RC 149 |

A trial, 1796452001, ran first. It showed two differences from the RC: MusicFX was in the image, and one DRM label was
missing. #1540 fixed both, and this build started again from the new commit with a new output directory.

## Compared with RC 1796450149

[`comparison-1796450149.json`](comparison-1796450149.json): `compare-target-files.20261230060328` against the
target-files `d036a7e3…71527e4`, then one cause for each file by path and kind of difference.

| | Files |
| --- | ---: |
| Equal | 8,099 |
| Only in the RC | 0 |
| Only in this build | 19 |
| Different | 4,649 |

| Cause of the difference | Files |
| --- | ---: |
| Kernel and modules: build path, date, build id and BTF; no code section of a module differs | 4,342 |
| Signing key: 189 APK and APEX with equal content, 6 files that hold or name certificates | 195 |
| Not reproducible: dex2oat output 63, build id only 5, and `bootanimation.zip`, `empty_erofs.img`, `dmabufIter.bpf`, `com.android.virt.apex` | 72 |
| Source in awai-os is newer than the RC | 15 |
| Build number or date | 11 |
| Partition images, made from the files above | 7 |
| Lists made from the other files (`NOTICE`, `care_map`, file contexts, build manifest) | 6 |
| Written when an OTA is made (`disable_ublk`) | 1 |
| No cause found | 0 |

No app version differs except Agent Access. The 15 files with newer source are Agent Access 1.3 (the RC has 1.2) with its permission file, the
framework defaults overlay, the setup wizard (time zone follows the region), Settings (screen reader and internet panel
focus) with its two compiled files, `libgralloc_gm.so` and the APEX that holds it (the RC lacks the patch that keeps
standard output), five files of the vendor SELinux policy, and the order of the kernel arguments. The SELinux rules
are the same: 42 policy and 34 contexts files are equal once comments and order are left out.

The 19 extra files are the compiled code of six apps, which the RC dropped when it replaced their APKs, six
`AwaiBrandOverlay*` and `awai-bootanimation.zip`.

## In the RC, without source in awai-os

No operating system file of the RC has unknown source. What awai-os cannot rebuild:

1. **The ten signed app APKs.** `lock-7735hs.json` pins them by SHA-256 and signer, not by source.

   | APK | What awai-os says about its source |
   | --- | --- |
   | Murakumo 1001 | commit `1ada25d2` of this repository (`apps/murakumo/released-pins`) |
   | Burauza 1000 | pull request `app-burauza#19`; no commit |
   | Dougaka 1000 | `mainline-standard-apps/README.md` names `app-itonami-dougaka` at `ef90276b` for an unsigned 1000; nothing ties that build to this APK |
   | Home 26, Store 20, Itonami 1005, MurakumoNet 1000, Gaka 1001, Drive 1000, Kagitaba 1000 | no commit |

2. **PC firmware**, from linux-firmware at the pinned commit `a2dcb924`. It has no public source.
3. **The release certificates** for APK, APEX, OTA and AVB. Their keys are not in Git by design.
4. **`shared-persist.h`**, from the pinned GBL checkout.

So the operating system comes from one commit, and the apps are fixed inputs whose own source is mostly not recorded.

## Patches

[`build-record-1796452002.json`](build-record-1796452002.json): `build-record.20261230060419`, run while the source layer
was there. All 85 patches of awai-os are accounted for.

| | Patches |
| --- | ---: |
| In the source, found as they are | 47 |
| In the source, changed again by a later patch | 6 |
| In the source, but the text search of `build-record` does not see them | 12 |
| Not part of this product, with the reason in `source-record-7735hs.json` | 20 |

One of the 20, `generic-init-first-stage.patch`, still shows as found, because the patch used in its place holds the same lines.

The 12 only remove lines, or a later patch rewrote part of them. Their lines were counted in the source that was built:

| Patch | Added lines there | Note |
| --- | ---: | --- |
| `setupwizard-itonami-taskbar-navigation` | 11 of 11 | |
| `build-exclude-musicfx`, `build-no-trade-in-mode-trigger`, `vendor-lineage-no-ota-downgrade` | none to add | the lines they remove are gone |
| `vendor-lineage-stats-default-off` | 2 of 2 | |
| `virtio-userdata-block-checkpoint` | 1 of 2 | the ext4 line was changed again |
| `updater-ab-auto-resume` | 261 of 265 | |
| `updater-generic-auto-maintenance` | 7 of 7 | |
| `updater-pc-maintenance` | 299 of 320 | |
| `updater-restart-deadline` | 405 of 407 | |
| `updater-serialize-ab-preparation` | 48 of 49 | |
| `updater-signed-release-manifest` | 303 of 308 | |

`compare-pc-source` also builds the expected source from the pins and all 65 patches, and found no difference from it.

## Boot in the VM on gad

`vm-boot-test`, operation `op-2026-12-30-ee1bb1b6`, passed. The loader was `gbl-vm-pc-eval-1-vm`, which trusts the
test AVB key and has no product signature.

| | |
| --- | --- |
| Secure Boot and TPM | loader started, TPM commissioned |
| AVB | passed, green, locked, no missing partition |
| Android | `sys.boot_completed` in at most 123 s |
| Update check | scheduled every 7 days |
| Boot failures, app or Updater crashes | none found |

Two earlier runs of the same image also reached `boot_completed`, in at most 960 s and 1,418 s, and did not show the
scheduled update check. Their scratch folder was on the external disk, and the test writes the 6 GB memory of the VM
there at each poll. With the scratch folder in RAM the same image gave the result above.

## Ship checks that need neither a device nor production keys

| Criterion of `ship-common.json` | This build |
| --- | --- |
| `user-release-keys` | `ro.build.type=user`; `ro.build.tags=test-keys`, so not met, as expected with evaluation keys |
| `avb-ab` | met: `avb_enable=true`, `ab_update=true`, rollback index 5 |
| `standard-apps` | met: all six, and Burauza, Kagitaba and MurakumoNet; same digests as RC 149 |
| `agent-access` | met |
| `product-signed-ota`, `boots-on-target`, `ota-from-installed`, `data-full-disk` | not measured: they need production keys or the PC |

## Not shown here

- A boot on the PC, an OTA from an installed build, and real graphics, Wi-Fi or firmware loading.
- A second build of the same commit. "Not reproducible" is a cause by file type and by what differs inside the file.
- The kernel image is compressed. Its version string, configuration and unpacked size equal the RC; its code was not compared.

The full list of 4,649 files (SHA-256 `7f67898d…7c0d5179`), the target-files, the source layer and the build disk stay on gad.
