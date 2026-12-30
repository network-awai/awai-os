# Full source build 1796452010 of the arm64 VM product (AWAI-4878)

The first build of `lineage_Generic_arm64_awai_ab` whose whole source is one awai-os commit, `adac71b1`. It is a user
build with throwaway evaluation keys. It is not a release candidate and nothing was published.

| | |
| --- | --- |
| Action | `source-build-overlay`, operation `op-2026-12-30-871f8681`, 2026-12-30 07:51 to 10:30 UTC, 2 h 39 min |
| Before the build | every project compared with `source-record-vm-arm64.json`: 0 differences; new empty output directory |
| After the build | `compare-pc-source` ran again: 0 differences |
| target-files | 2,927,803,981 bytes, SHA-256 `9e27da51aaf3a357a85b4d2f6724e48b6f879fe4452f124fabd86f184ea23fad` |
| Kernel | `7.3.0-4k-gaef13bd66e42`, configuration `d55383b2…9b45` |
| Security patch, rollback index | 2026-11-01, 5 |

Nothing the PC product is built from changed between its build 1796452002 (`0ad9aedf`) and this commit. The digest of
its inputs is `77a48f5f…e8bff` at both, so the two builds can be in one release record.

## Is the VM on the Mac equivalent to the PC build?

Yes for the operating system: both come from the same source and patches. Not for five apps, and the hardware part
differs by design. [`pc-file-list-1796452002.json`](pc-file-list-1796452002.json) has every name.

| Only in the arm64 build | Reason |
| --- | --- |
| Apps Nyuryoku (keyboard), Yomiage (speech) and Talkback (screen reader) | The shared app list has them. The PC build leaves them out, because they have no APK with a publisher key; here they carry the AOSP test key |
| 1,316 kernel modules | Drivers of arm64 boards. Not drivers: DSA tags, QRTR over SMD, `rfkill-gpio`, SHA-3 and CRC-7 code |
| 10 files for arm64 debugging tools and system call filters | CPU |

| Only in the PC build | Reason |
| --- | --- |
| App Drive | Drive has no arm64 APK that a user build can take |
| 1,033 kernel modules | PC drivers; 20 of them are built into the arm64 kernel. Not drivers: `vboxsf`, `lapb`, NFC HCI, `vsock_vmci` |
| 31 firmware files with 5 licence and version files, and 6 graphics libraries for AMD and Intel | PC hardware |
| `cyclePerUid.bpf`, `libcycleperuid.so` | AOSP builds them for x86_64 only |
| 5 files for x86 debugging tools, system call filters and RenderScript | CPU |

The same name but other content, apart from compiled code:

- **Dougaka** is another APK. Its signer (`a90ff0c5…`) is not the Murakumo IPC publisher key that the PC's Dougaka has.
- **Launcher, setup wizard, Updater** name the device (`vm-arm64`) and the VM's own update feed.
- **SELinux**: the VM also lets the boot animation and SurfaceFlinger run generated code, which the software renderer
  needs. The label of the graphics device has the VM's address.
- **Properties** differ in product, device and CPU names only.

The other apps of both images are the same APK files.

## Compared with 1796450906

[`comparison-1796450906.json`](comparison-1796450906.json): `compare-target-files.20261230104116` against the
target-files `218ddd0a…71fffd8863`, the last arm64 build that was made in steps. It lists every file but the modules.

| | Files |
| --- | ---: |
| Equal | 7,677 |
| Only in 1796450906 | 3 |
| Only in this build | 0 |
| Different | 5,859 |

The three are the APK of MusicFX and its two compiled files. The product leaves AudioFX out, which
had let MusicFX back in; since #1540 neither is in the image, as in the release candidates of the PC.

| Cause of the difference | Files |
| --- | ---: |
| Kernel build path and date: the kernel and its modules | 5,148 |
| Not reproducible: 505 with only another build ID, 6 dex2oat images, 1 BTF | 512 |
| Build number, date or output directory. In 133 of them the code is the same and a longer path moved it | 164 |
| Made from other files: 7 images and 9 others | 16 |
| **Source difference** | **16** |
| List of files or projects | 2 |
| Order or comments only | 1 |
| Not classified | 0 |

The 16 files with a source difference:

| Files | What changed |
| --- | --- |
| `META/misc_info.txt` | Rollback index 5; it was 1 |
| `libgralloc_gm.so` and the APEX that holds it | The patch that keeps standard output open. The old build lacks it |
| `libhidlbase.so` (system and vendor), nine APEXes, `libsensorservice.so`, `surfaceflinger` | The optimisation profile, see below. The gralloc APEX in the row above has it too |

**The optimisation profile.** The compiler names a file-local function after a hash of its source path. For generated
source the path starts with the output directory. The profiles of AOSP hold the names for `out/`; this build writes to
`out_awai_release/`, so those functions do not find their profile and are optimised in another way. The hash of
`libart` was computed for both paths and matches both builds. All 121 names of `libhidlbase`, 58 of
`libsensorservice` and the one of `libart` are in the profiles under the old path, and none under the new one. For
`surfaceflinger` one generated function has its blocks in another order; which profile entry causes it is not shown.
The PC builds use the same output directory, so this is no difference between the two products.

In 133 files a longer path moved the code. The check follows the moved addresses to their targets. It could not follow
90 of them, in files where everything else is equal; the comparison names those files.

## Patches

[`build-record-1796452010.json`](build-record-1796452010.json): `build-record.20261230105110`, 1,259 projects, 0 differ
from their pin, 178 apps. Of the 85 patches 57 are part of this product and 28 are not, each with its reason in
`source-record-vm-arm64.json`. The text search finds 43 of the 57, 6 of them changed again by a later patch. It
misses 14, the same 12 as in the PC build plus `launcher3-show-pinned-taskbar-on-home` and
`setupwizard-close-factory-reset`; `compare-pc-source` builds the source from all 57 and found no difference.
`generic-init-first-stage.patch` shows as found although it is not used, because the patch used in its place holds the
same lines.

## Start in the VM on the Mac

`vm-arm64-run` on an Apple silicon Mac: QEMU 11.1.3 with HVF, UEFI Secure Boot with the VM-only certificate, TPM 2.0, a
64 GiB disk. The loader is `gbl-vm-arm64-1796452010`, signed SHA-256 `409aee70…625d44f2a21`; the disk image is
`d209a512…d4c150`, the same on gad and on the Mac.

| | |
| --- | --- |
| Start | `sys.boot_completed=1`, incremental 1796452010, slot `_a` |
| Verified boot | green, `device_state=locked`, encrypted `/data` |
| `/data` | 50 GB; the partition ends at the last 1 MiB boundary before the backup GPT |
| Apps | 207 packages. Murakumo, Murakumo Net, Itonami, Gaka, Dougaka, Store, Burauza and Kagitaba were opened; none crashed |
| Crashes | Bluetooth only: its service and its app six times each, then Android leaves it off. The VM has no Bluetooth adapter; the earlier arm64 builds do the same |

![Start screen](start-screen.png)

After the setup: [`home.png`](home.png).

## Update from 1796450906

A second VM started with 1796450906. It got a 20 MB random file, a note, a device name and a screen timeout. Then the full
OTA of this build (1,309,089,282 bytes, SHA-256 `72f41465…eacde636`) was installed with "Install local update" in the
Updater. Both builds and the OTA carry the public AOSP test key.

| | |
| --- | --- |
| Install | about 80 s, then a restart into slot `_b` |
| After it | 1796452010, green, locked, `sys.boot_completed=1` |
| User data | both files have the same SHA-256; device name, timeout and finished setup are kept |
| Packages | 207 of 208; MusicFX is gone, as in the comparison |
| `/data` partition | unchanged |
| Crashes after it | Bluetooth only |

## Ship criteria and a common release

The results are in `ship-os-vm-arm64.json`: five pass, three fail. Two of the three need release keys
(`user-release-keys`, `product-signed-ota`), one needs an arm64 APK of Drive (`standard-apps`).

[`releases/awai-meiji-1796452010.json`](../../../releases/awai-meiji-1796452010.json) is a dry run of one release for the
PC (1796452002) and the VM (1796452010). Both name their commit, and the check accepts the two commits together. The
answer is **not publishable**:

- VM: the three criteria above.
- PC: all eight are unknown, because the ship profile of the PC has no entry for 1796452002. The evidence of that build
  shows `avb-ab`, `standard-apps` and `agent-access` met and `user-release-keys` not met.
- Neither has a published OTA with a signed manifest.

No tag and no release was made.

## Not shown here

- A second build of the same commit, so "not reproducible" is a cause by what differs inside the file.
- The code of the kernel image. Its version, configuration and size were compared.
- An update over the network, a refused or damaged update, and a fall back to the old slot. They were tested between 1796450905 and
  1796450906, not again here.
- 3D graphics, sound and real hardware.

The target-files, the full comparison (SHA-256 `2c09f463…afc91d`), the source layer, the build disk, the OTA and the VM disk stay on gad.

