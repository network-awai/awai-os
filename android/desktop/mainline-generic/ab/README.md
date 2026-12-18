# Generic x86_64 A/B first-stage mount

The candidate fstab uses the pinned Generic image split. System contains
product and system_ext. Vendor contains odm and odm_dlkm. The two DLKM
images are separate, along with system and vendor. All four are read-only
EROFS logical partitions. Their AVB hashtree descriptors must be available
from the selected slot's verified vbmeta chain. Adjust the fstab alongside
the partition list if the product splits out additional images.

The physical first-stage metadata entry uses the append planner's
`awai_ab_metadata` GPT label. Preformat that partition during provisioning.
The same fstab is installed in the vendor ramdisk and under `/vendor/etc`.
Android mounts ext4 `userdata` at `/data` during late-fs with file-based
encryption and metadata encryption. Provision both filesystems during
installation. The fstab does not enable formatting in Android init.

On Linux with the pinned build's host artifacts, verify the candidate with
the platform's own libfstab parser via fleet-ops `ab-packaging-check` ([`../../pc-ab-device/osdk/README.md`](../../pc-ab-device/osdk/README.md); replaces [`check-first-stage-fstab.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/mainline-generic/ab/check-first-stage-fstab.sh), AWAI-4377):

```sh
node fleet-ops.mts plan --kind ab-packaging-check --param profile=standard --param check=first-stage-fstab --param lineageRoot="$LINEAGE_SRC" --param out=/path/to/task/.agent-output
```

The test supplies the boot slot and checks the parsed mount targets and flags
for both slots. It verifies rejection of a missing slot, missing or malformed
handoff, legacy metadata, wrong-slot mappings, and an unexpected or unencrypted
userdata configuration.

Stage the opt-in first-stage init patch with fleet-ops `ab-packaging-check`
(`profile=standard`, `check=stage-first-stage`, `lineageRoot="$LINEAGE_SRC"`; replaces [`stage-first-stage-candidate.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/mainline-generic/ab/stage-first-stage-candidate.sh), AWAI-4377) on a separate checkout.
The patch activates Generic init's previously unused fs_mgr path only when
the candidate ramdisk contains the dedicated fstab at
`/system/etc/fstab.generic_awai_ab` or
`/first_stage_ramdisk/system/etc/fstab.generic_awai_ab` and the handoff
includes the following values:

- `androidboot.awai_ab_handoff=generic_x86_64_v2`
- `androidboot.fstab_suffix=generic_awai_ab`
- `androidboot.slot_suffix=_a` or `_b`
- `androidboot.boot_part_uuid` set to the selected slot's fixed boot GPT
  PARTUUID from the [EFI handoff](../ab-boot-handoff.md)
- `androidboot.awai_ab_persist_part_uuid` set to the persist GPT PARTUUID
  authenticated and selected by the same loader
- `androidboot.verifiedbootstate=green` and the bootloader's
  `androidboot.vbmeta.hash_alg=sha256`, `androidboot.vbmeta.size`,
  and `androidboot.vbmeta.digest` values

The patched init keeps the legacy path when both the candidate fstab and
A/B handoff are absent. It checks the actual fstab selected by libfstab
before discovering storage devices and refuses per-partition trust overrides.
A trusted bootloader must authenticate
the root key, rollback index, boot and vendor_boot and derive the digest
from the verified vbmeta chain. Init checks the handoff format and fstab.
For boot control it resolves the boot and persist UUIDs through kernel
block events, requires them to be on the same NVMe namespace and creates
a dedicated root-owned device node. Android mounts the VFAT state
partition at `/mnt/vendor/persist` after loading SELinux and before
starting the early HAL class. The installer must provision the state
file. BootControl receives file read and write access through the mount
label and cannot recreate missing state. Signed recovery, enrollment
and power-loss protection need independent acceptance checks.

The factory A/B layout uses the GPT labels `awai_ab_metadata` and `userdata`.
Provision userdata after both boot slots. Init requires a single observed
NVMe userdata label, on the boot namespace and after the selected boot partition.
For an existing 7735HS disk, rehearse the GPT label transition that preserves
legacy bytes, GUIDs and explicit legacy recovery.
The pinned `system/apex/apexd/apex_constants.h` and
`system/fs/fs_mgr/libfiemap/utility.cpp` retain hard-coded references to
`/dev/block/by-name/userdata`. Changing only the A/B fstab to
`awai_ab_userdata` leaves the old partition under that conventional path.
Verify the runtime data path and encrypted-data backup and restore before
enabling the migration path on the 7735HS.

## Protected v3 boot (opt-in)

`protected-v3/` holds the variant for the signed product EFI in
[`../efi`](../efi/README.md). Nothing stages it by default. Pass
`--protected-boot` to `stage-build-candidate.py` on stage, check and unstage.
That also needs `system/sepolicy` and `system/core` in the checkout, at the
revisions the script pins.

The protected EFI hands off with `generic_x86_64_v3` and
`androidboot.awai_boot_state_part_uuid`. Generic init accepts this UUID only
on the verified normal boot path. It binds the named `awai_boot_state` partition
on the selected boot slot's NVMe namespace and creates
`/dev/block/awai_boot_state` before mounting the system. A duplicate UUID,
a mismatched GPT label or a different NVMe namespace aborts the handoff.
A protected build still accepts the v2 handoff. The default build accepts only
v2, so its boot images do not start under the protected EFI.

Also stage the matching BootControl HAL before invoking Soong. Pass the
shared-persistence header from the pinned GBL checkout via fleet-ops `ab-packaging-check` (replaces [`protected-v3/stage-boot-state-hal.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/mainline-generic/ab/protected-v3/stage-boot-state-hal.sh), AWAI-4377). The operation checks its
digest and the Android hardware revision.

```sh
node fleet-ops.mts plan --kind ab-packaging-check --param profile=protected-v3 --param check=stage-boot-state-hal \
  --param hardwareRoot="$ANDROID_SOURCE/hardware/mainline/common" \
  --param sharedPersistHeader="$GBL_CHECKOUT/gbl/efi/awai/shared-persist.h"
```

The HAL opens the raw alias only when `ro.boot.awai_ab_handoff` is v3.
Init labels the node separately from other block devices, and the vendor
policy grants it only to the BootControl HAL. Multi-field HAL mutations
run serially and share the record's compare-and-commit operation. Missing
or unreadable shared state stops the v3 HAL rather than using the legacy
GRUB environment.
