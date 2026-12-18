# Generic x86_64 boot image packaging

The candidate uses the existing `boot_a/b` and `vendor_boot_a/b` planned
GPT slots. Android boot header v4 carries the Generic kernel and its
generic ramdisk in `boot`; the vendor ramdisk carries
`/system/etc/fstab.generic_awai_ab`. This layout keeps the generic ramdisk
in `boot` and has no separate `init_boot` partition.

For an isolated source-build candidate, place this directory at
`device/mainline/generic/awai-ab` and include `boot-image-board.mk` after the existing
Generic x86_64 BoardConfig. Set `AWAI_GENERIC_AB_BOOT_PACKAGING=true`,
provide the planned boot and vendor_boot partition sizes, and supply the
candidate's source-relative AVB key path through `AWAI_GENERIC_AB_AVB_KEY_PATH`,
SHA256 RSA
signing algorithm and rollback index.
Include `boot-image-product.mk` after the Generic device product so the
vendor ramdisk contains the fstab. Pair it with the opt-in Generic init
patch. These two fragments configure boot packaging and leave product
registration, A/B OTA partition configuration, recovery and device
provisioning to their own integration.

On Linux with the pinned checkout and built host tools, run fleet-ops `ab-packaging-check` ([`../../pc-ab-device/osdk/README.md`](../../pc-ab-device/osdk/README.md); replaces [`check-boot-packaging.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/mainline-generic/ab/check-boot-packaging.sh) and [`protected-v3/check-boot-packaging.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/mainline-generic/ab/protected-v3/check-boot-packaging.sh), AWAI-4377):

```sh
node fleet-ops.mts plan --kind ab-packaging-check --param profile=standard --param check=boot-packaging --param lineageRoot="$LINEAGE_SRC" --param out=/path/to/task/.agent-output
```

This fixture exercises Make variables and the genuine pack/unpack and
AVB tools with small synthetic kernel/ramdisk payloads. It reads back both
ramdisks and proves that the expected root public key and boot/vendor_boot
hash descriptors accept the fixture images and reject altered images. It
uses a temporary test key and never boots the images.

## Verified loader handoff

The UEFI loader must bind its libavb operations to the enrolled disk and
the selected GPT slot. Pass `boot` and `vendor_boot` as requested
partitions to `avb_slot_verify()`, anchor the root public key in the
loader's trusted configuration, and enforce rollback using its protected
storage. Boot only the verified bytes. Root vbmeta for a full image must
also cover the EROFS Android partitions.

Use the AVB metadata from `AvbSlotVerifyData.cmdline` for Android's
`androidboot.vbmeta.{hash_alg,size,digest}`. The loader provides the
selected slot suffix, the boot partition's actual GPT PARTUUID and
verified boot state, together with the Generic A/B marker. The immutable
vendor bootconfig carries only the fstab suffix among those handoff values.
The board fragment uses the filterable `BOARD_BOOTCONFIG` variable and
rejects an additional `BOARD_BOOTCONFIG_FILE`. Keep rollback index
writes tied to the platform's successful-boot policy. The fixture
checks the signed rollback index in vbmeta and does not exercise protected
storage, UEFI verification or Android's success/rollback flow.
