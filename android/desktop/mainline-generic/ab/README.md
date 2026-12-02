# Generic x86_64 A/B first-stage mount

The candidate fstab uses the pinned Generic image split. System contains
product and system_ext. Vendor contains odm and odm_dlkm. The two DLKM
images are separate, along with system and vendor. All four are read-only
EROFS logical partitions. Their AVB hashtree descriptors must be available
from the selected slot's verified vbmeta chain. Adjust the fstab alongside
the partition list if the product splits out additional images.

The physical first-stage metadata entry uses the append planner's
`awai_ab_metadata` GPT label. Preformat that partition during provisioning.
The fstab has no data entry and does not enable formatting in Android init.

On Linux with the pinned build's host artifacts, verify the candidate with
the platform's own libfstab parser:

```sh
./check-first-stage-fstab.sh "$LINEAGE_SRC" /path/to/task/.agent-output
```

The test supplies the boot slot and checks the parsed mount targets and flags
for both slots. It also checks that parsing fails if the slot is missing.

The installed Generic image runs `generic_init`. In the pinned
`vendor/mainline` revision `a3baa61e40ab74294ca0063b81155f259c855e6b`,
`services/generic_init/first_stage_init.cpp` leaves `use_first_stage_mount`
false. The standard fs_mgr path needs to be enabled for a dedicated A/B
product with a versioned boot and vendor_boot. Verify those images and
the selected boot chain before handing off to Linux. The fstab only
governs mounts after Linux starts.

A factory A/B layout on an empty disk can give the new data partitions
the conventional GPT labels `metadata` and `userdata` and use a matching
fstab. For the existing 7735HS disk, choose and rehearse a GPT label
transition that preserves legacy bytes, GUIDs and explicit legacy recovery.
The pinned `system/apex/apexd/apex_constants.h` and
`system/fs/fs_mgr/libfiemap/utility.cpp` retain hard-coded references to
`/dev/block/by-name/userdata`. Changing only the A/B fstab to
`awai_ab_userdata` leaves the old partition under that conventional path.
Verify the runtime data path and encrypted-data backup and restore before
enabling the migration path on the 7735HS.
