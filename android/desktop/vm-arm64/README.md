# Awai OS for an arm64 virtual machine (`vm-arm64`, AWAI-4098)

`lineage_Generic_arm64_awai_ab`: the 7735HS product, `lineage_Generic_x86_64_awai_ab`, for another architecture, to run in
QEMU on an Apple silicon Mac. The target entry is in [`products.json`](../products.json), its ship criteria in
[`ship-os-vm-arm64.json`](../pc-ab-device/osdk/ship-os-vm-arm64.json), and the choice of product with its scores in
[`vm-arm64-product-decision.mts`](../pc-ab-device/osdk/vm-arm64-product-decision.mts). Nothing is published for this target.

| Part | Where it comes from |
| --- | --- |
| Source | [`manifest/pinned-manifest.xml`](../manifest/README.md), and the kernel in [`kernel-manifest.xml`](../mainline-generic/ab/kernel-manifest.xml) |
| Shared patches | the 7735HS source patch profiles; `pc-ab-device-vm-arm64` leaves out PC drivers, firmware loading and labels |
| Apps | `stage-standard-apps.py --target vm-arm64`, the PC's app list with `arm64-v8a` APKs. Nyuryoku, Yomiage and TalkBack are in it since 31 December 2026 ([AWAI-168](https://linear.app/kotobalabs/issue/AWAI-168)); the PC gets them with its next build |
| Product and A/B layer | [`stage-build-candidate.py`](../mainline-generic/ab/stage-build-candidate.py) `--arch arm64`; it refuses the PC's firmware and GPU address, and labels the VM's display at the address `vm.py` gives it |
| Device name | `stage-vm-arm64.py`: the shared patches check for the 7735HS device, and the Updater for its release manifests |
| Model name, Bluetooth | `stage-vm-arm64.py`: the model is `Awai OS VM`, not the name in the device tree, and the image has no Bluetooth, because the VM has no adapter. The pages of Settings that expect one get a null check |

## Order

Each step is an OSDK Action: validate, then execute.

1. `build-ops` `prepare-source-layer`: a private overlay on gad over the shared pinned checkout. It checks every
   project against `pinned-manifest.xml`, starts from unpatched projects and adds the two kernel projects.
2. `fleet-ops` `apply-source-patches` with one ordered `profile` list: `graphics-mapper-labels`, `swcodec-seccomp`, `wifi-sta-overlay`,
   `gralloc-keep-stdio`, `pc-ab-device-vm-arm64`, `taskbar-default`, `itonami-launcher`, `setupwizard-welcome`,
   `agent-access`, `shipping-debug-lockdown` and `bootanimation`. The PC takes the same and `pc-graphics`.
3. `build-ops` `stage-standard-apps-vm-arm64` with the APKs of [`lock-vm-arm64.json`](../mainline-standard-apps/lock-vm-arm64.json).
4. `fleet-ops` `ab-packaging-check` with `profile=protected-v3` and `check=stage-boot-state-hal`.
5. `build-ops` `stage-build-candidate` with `arch=arm64`, `otaLayout`, `standardApps`, `protectedBoot` and the `vm-arm64` feed.
6. `apply-source-patches` with the profile `vm-arm64`. After this, `stage-build-candidate` in `check` mode reports the
   Updater patches as changed.
7. `build-ops` `unmount-source-layer`, then `source-build-overlay` with `lowerLayers=<root>/disk/upper`,
   `binds=.awai-qa-inputs=<root>/build-inputs`, `product=lineage_Generic_arm64_awai_ab`, `variant=user`, a new `layerRoot`
   and a 10-digit `buildNumber` that no record uses. `jobs` and `highmemJobs` set how much memory it needs;
   [the PC build's README](../pc-ab-device/README.md) has the limits.
   `prepare-source-layer` has emptied the two `vendor/motorola` projects: their `Android.bp` needs sources this tree
   does not have, but `build-manifest.xml` asks Git for their revisions, so `hide` would fail at the end.

The build starts only when the layer equals `manifest/source-record-vm-arm64.json`; see [the manifest README](../manifest/README.md#the-source-of-one-product-awai-4866).

### Changing or adding an app

1. Put the APK's entry in `lock-vm-arm64.json`. An app that the PC ships too gets the same entry, with its `arm64-v8a` APK.
2. Repeat steps 1 to 6 in a new layer.
3. Let `compare-pc-source` propose the new `source-record-vm-arm64.json`, and check that only the files of that app differ.

No other file changes for an app that is already in the list.

A new app makes Soong repeat its analysis, so the build runs without `reuseAnalysis` and needs 60 GiB of memory to start. The three apps of AWAI-168 took 9 minutes this way.

When only the signature of an app changes, step 2 is not needed. `build-ops` `app-layer` puts the new APK files into a layer of
their own, with the `SHA256SUMS` and `receipt.json` of the apps brought up to date, and names the SHA-256 of each file. Then `source-build-overlay` builds over the finished output: `lowerLayers=APP-LAYER,BUILD/upper,<root>/disk/upper`.
A build sees its source at `/srv/awai`. An output of before
2026-12-31 names `BUILD/source`: `mergedAt=BUILD/source` goes over it and keeps its kernel, and without `mergedAt` everything
is built again. The output below is only read. Commit the new entries first: SHA-256 and signer of each app in
the lock, and these files in the source record; the build
starts only when the source equals them.

### The colours of a screen without 3D (AWAI-4861)

The VM's screen has no 3D. There, the kernel creates every simple buffer as BGRX, and Android writes RGBA into it, so red and blue
were swapped. Two [patches](patches) repair it: the graphics library creates the buffer with its real format, and the composer
waits for a frame and sends it before it is shown, which the kernel then no longer does by itself. Nothing changes with 3D or
with another driver. The profile `vm-arm64` applies both, and only the arm64 source record has them. The PC image was built
without them; its next full build takes them too.

Full build 1796452014 is older than the patches. `build-ops` `recompile-parts` makes its files again without a mount and without a new build:

1. It runs the 164 recorded commands of the two projects as they are. All 346 outputs, and the four files in the archive, have to be the same files. The archive is checked against its SHA-256 first.
2. It applies the patches and runs the commands again. Three files change: the two graphics APEX files and `libminigbm_gralloc_upstream.so`.
3. `stage-target-files` takes them as `partFiles`, each only in place of the file it was made for.
4. `derived-source.mts record --compiled record.json` accepts these files for their commit, patch, compiler and proof. Any other difference is still refused.

The same step makes the launcher again with a newer `ItonamiTaskbar.java`
([AWAI-5088](https://linear.app/kotobalabs/issue/AWAI-5088)), as `launcher-7735hs` and `launcher-vm-arm64`. Instead of a patch its
record names the file of this repository, with the SHA-256 of the full build's version and of the new one. Three files of the image
change: `Launcher3QuickStep.apk` and its `.odex` and `.vdex`. Kotlin writes the folder of the build into its work files. These may
differ in that folder and in nothing else; every jar, the APK and the two compiled files have to be the same before the new file goes
in. An image with both parts names both records: `--compiled A --compiled B`. Another changed file of the launcher is refused.

## Loader and disk

The VM starts as the PC does: Secure Boot, the Awai GBL, its slot state and TPM rollback counters, then the verified slot.

1. `build-ops` `vm-arm64-disk-profile`: the loader profile of this disk, from the build's root vbmeta.
2. `fleet-ops` `gbl-build` with `arch=arm64`, that profile and `testAvbKey`; then `vm-sign` with the VM-only certificate.
3. `build-ops` `vm-arm64-disk-compose`: a 64 GiB disk with the partitions of the factory disk. `/data` takes the rest.
4. On the Mac, `vm-arm64-run`: `start` with the disk, a Secure Boot build of AAVMF and variables that trust the VM-only
   certificate, then `do`, `status`, `stop` and `cut`. The VM has no window; screens come from `["shot", name]`.
   Each VM gets its own adb port when it pairs, so two of them can run at the same time.
   `["colours", name]` compares the VM's screen, read from QEMU, with a picture taken inside Android. It fails when red
   and blue are swapped (AWAI-4861). The VM has to be paired for it.
   `["esc"]` fails when the keyboard table does not make ESCAPE of the Esc key. `["esc", "twice"]` also presses it twice
   on the Agent access screen and fails when adb still answers (AWAI-5170). `pc-vm-run` has both steps too.

What the arm64 loader does differently is in [`arm64-handoff.patch`](../mainline-generic/efi/arm64-handoff.patch): the
kernel gets the firmware's device tree, without its command line, because the images carry none. QEMU therefore runs
with `acpi=off`. The handoff marker stays `generic_x86_64_v3`; it names the protocol, not the processor.

## Limits

QEMU on the Mac offers no 3D, so SwiftShader draws the screen. That needs one permission the PC does not give:
SurfaceFlinger and the boot animation may run code they generate (`execmem`).

The disk and the loader above are made with test keys, so nothing built this way can be shipped. The product's own keys and the
signing of a whole build are prepared and rehearsed, but no real key exists yet
([AWAI-4885](../../release-signing/product/RUNBOOK.md)).

Dougaka, Drive, Nyuryoku, Yomiage and TalkBack carry the public AOSP test key in `lock-vm-arm64.json`; their publishers' signatures replace it after the
build. Until then Dougaka cannot use Murakumo, which accepts only apps with its own signer. The measured state of each build against the
common ship criteria is in [`ship-os-vm-arm64.json`](../pc-ab-device/osdk/ship-os-vm-arm64.json).

A new slot that fails verification sends the loader back to the firmware, which stops there. The old slot starts at the
third power cycle, once the new slot has no tries left.
