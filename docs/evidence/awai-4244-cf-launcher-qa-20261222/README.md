# AWAI-4244: Awai Launcher rail on development Cuttlefish (gad), 2026-12-22

Stage 1c of AWAI-4244. The rail gate in `ItonamiTaskbar.isSupported()` now also
admits `lineage_cf_phone_x86_64`, a development Cuttlefish product that is never
shipped. The product was built on gad with the OSDK `source-build-overlay` Action,
and the virtual-display QA ran with the OSDK `cuttlefish-launcher-qa` Action.
Every state change went `VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE`. The runs are
in [runs.json](runs.json).

The evidence types are kept separate. Source evidence does not prove the image,
image evidence does not prove the VM, and none of it says anything about 7735HS.

## Source

- PR network-awai/awai-os#1392, branch `claude/awai-4244-cf-rail-gate`.
- Gate: `Generic_x86_64` (7735HS) and `lineage_sdk_awai_arm64` (ARM64 AVD) are
  unchanged. `lineage_cf_phone_x86_64` is added; no production product is added.
- Patch profiles applied through `apply-source-patches`: `taskbar-default` and
  `itonami-launcher` at `ce579d01`, and `cf-dev-product` at `6e9d06d8`.
  `cf-dev-product` changes only `lineage_cf_phone_x86_64.mk`:
  - `TRUSTY_SYSTEM_VM := disabled`, because nsjail cannot create namespaces in
    the gad build unit;
  - `PRODUCT_SOURCE_ROOT_DIRS += -vendor/motorola`, because `repo manifest`
    needs the tree on disk, so it is not hidden;
  - `WITH_ADB_INSECURE := true`, which gives the AOSP Cuttlefish
    `ro.adb.secure=0` for the QA host.

## Image

- Build `source-build-overlay.20261222123823`: `droid hosttar`, userdebug,
  `cp2a`. Incremental over the earlier failed layers; 24979 steps.
- Build `source-build-overlay.20261222141936`: incremental, 113 steps, after the
  adb change. The QA ran on this build.
- `Launcher3QuickStep.apk` SHA-256 `ff54541f779dff450766ce7719ee34c1921dd8eb157a6e56d6bad2cbaf339e68`.
  It has 11 `ItonamiTaskbar` references and the `lineage_cf_phone_x86_64` gate string.
- `super.img` `4881a4f622893c431f386f566051533bd94eaad727656a67c3948642f4fb1624`,
  `boot.img` `12b188814ff1426eaa9820ef1eff3b40d3af9686640f5d4cdd3868886cc5bffe`,
  host package `1979d07c2f022f3737c1c4c44fd5e9ddeecb29e7710b4da743425244ca7d21fc`.
  The other images are listed in `runs.json`.

## VM (Cuttlefish on gad)

Run `cuttlefish-launcher-qa.20261222143533`, validate receipt
`1cbcc2107e0de86e1053c40aafeecb31f5522c918607f9fb52106398bca20e4a`.

- Instance 7: free host taps and a private adb server. crosvm used
  `gfxstream_guest_angle` at 1920x1080 and 160 dpi, as in the AWAI-4413 UI
  decision. The other session's instance 1 was not touched.
- `sys.boot_completed=1` before and after the setup restart. Product
  `lineage_cf_phone_x86_64`, fingerprint
  `generic/lineage_cf_phone_x86_64/vsoc_x86_64:17/CP2A.260605.016/eng.gad:userdebug/test-keys`.
- The installed `Launcher3QuickStep.apk` matches the build digest.
- Setup on the disposable guest: provisioned, setup wizard disabled, three-button
  navigation, freeform and desktop-mode overrides.

| Step | Rail window | Result |
| --- | --- | --- |
| 01 HOME | yes | QuickstepLauncher resumed |
| 02 Recents | yes | no recent items yet |
| 03 standard app launch (`am start` Settings) | no | fullscreen Settings; the rail hides for a fullscreen task |
| 04 HOME with rail ([png](04-home-rail.png)) | yes | rail: Awai Launcher, All apps, Open apps, Apps (Settings), "Manimani is unavailable" |
| 05 launch from the rail ([png](05-rail-launch.png)) | yes | Settings in a freeform desk window, bounds (236,40)-(1908,1012), right of the rail |
| 06 HOME again | yes | same frame as 04 |
| 07 Recents history ([png](07-recents-history.png)) | yes | Desktop with the Settings window |
| 08 history restore ([png](08-history-restore.png)) | yes | Settings window restored, rail kept |

Screenshot SHA-256: 04 `5586fd3c…1e051`, 05 `351911c3…9b0e`, 07 `0f625ca8…ff99fd8`,
08 `693d1be9…2b744`. All eight are in `runs.json`.

Not shown: "Manimani is unavailable", because this image has no Itonami app.
Only Settings appears under Apps. This is a development Cuttlefish, not Awai OS. It
does not qualify the setup wizard, the built-in Store, Secure Boot, OTA or real
hardware.

### Runs before the pass

| Run | Failure | Fix in #1392 |
| --- | --- | --- |
| qa1 | `assemble_cvd` could not create its unpack dir in `/tmp` (0755 root on gad) | per-run `TMPDIR` |
| qa2 | `extract-ikconfig` writes to `/tmp` whatever `TMPDIR` says | `PrivateTmp=yes` for `gad-cvd` units |
| qa3, qa4 | instance 44 has no host taps; crosvm cannot create them | taps checked before launch; instance 7 |
| qa5 | crosvm `EMFILE` at the unit's 1024 soft limit | `LimitNOFILE=524288` for `gad-cvd` units |
| qa6 | adb unauthorized (Lineage `ro.adb.secure=1`) | `WITH_ADB_INSECURE` in the dev product |
| qa7, qa8 | LineageOS setup wizard in front; disable not written before the restart | provisioning, then wait for the package restrictions write |
| qa9 | the rail app is an icon (`content-desc`) | match `content-desc` |

The host was not changed: `/tmp`, taps and limits are per unit or per run.
Every run's `/dev/shm` runtime was removed.

## 7735HS

Not affected. The 7735HS candidates 137-147 still carry Quickstep `7b8284b5…`
with 0 `ItonamiTaskbar` references (AWAI-4244 stage 1b record). No 7735HS image
was built, flashed or tested here.
