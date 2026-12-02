# Stage the Generic x86_64 A/B build candidate

Use a dedicated Repo checkout at the pinned manifest. Store candidate
inputs in a separate file with an absolute path containing no whitespace
or Make special characters. Keep the AVB key outside the source checkout.
The input file needs values for these five variables:

```make
BOARD_BOOTIMAGE_PARTITION_SIZE := <planned GPT boot slot size in bytes>
BOARD_VENDOR_BOOTIMAGE_PARTITION_SIZE := <planned GPT vendor_boot slot size in bytes>
AWAI_GENERIC_AB_AVB_KEY_PATH := <absolute candidate signing key path>
BOARD_AVB_ALGORITHM := SHA256_RSA4096
BOARD_AVB_ROLLBACK_INDEX := <candidate rollback index>
```

Configure signing in the authorized build environment. The stage script
can read the path to the input file and never handles key bytes.

```sh
./stage-build-candidate.py stage "$LINEAGE_SRC" "$CANDIDATE_CONFIG"
./stage-build-candidate.py check "$LINEAGE_SRC" "$CANDIDATE_CONFIG"
```

The script adds the separate `lineage_Generic_x86_64_awai_ab` product while
retaining the `Generic_x86_64` Android device identity. Its BoardConfig
only applies to that product. The pinned source still has its legacy
Generic product and board path. The common init patch requires the
candidate fstab and explicit verified-loader inputs before taking the A/B
path. The loader selects `_a` or `_b`, supplies the corresponding boot
PARTUUID, and publishes the verified handoff defined in [the first-stage
contract](README.md). These values are runtime inputs from the trusted
loader and excluded from the candidate config file.

In a complete build checkout, use the candidate lunch with a separate
`OUT_DIR`. Dump `PRODUCT_BUILD_BOOT_IMAGE`,
`PRODUCT_BUILD_VENDOR_BOOT_IMAGE`, `PRODUCT_BUILD_INIT_BOOT_IMAGE`,
`BOARD_BOOT_HEADER_VERSION`, and `BOARD_AVB_ENABLE` to check for
`true`, `true`, `false`, `4` and `true`, respectively, before
building `bootimage vendorbootimage`. This product config stages the boot
slice. Dynamic-partition geometry, A/B OTA packages, trusted UEFI
activation and device migration require their corresponding integration.

To undo staging, pass the same config path:

```sh
./stage-build-candidate.py unstage "$LINEAGE_SRC" "$CANDIDATE_CONFIG"
```

The script checks all managed files before applying changes. It leaves
unrelated files alone and stops when managed content differs from the
pinned source and staged content.
