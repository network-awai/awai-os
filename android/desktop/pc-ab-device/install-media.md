# Build an installation image from signed Awai PC target-files

Use the stock disk from the same Android build as the signed target-files.
Take the archive SHA-256 from the Mac signing record and the stock disk
SHA-256 from the build record. On the Linux build host, with the matching
Android host tools, run:

```sh
AWAI_ANDROID_ROOT="$ANDROID_ROOT" \
AWAI_ANDROID_HOST_OUT="$ANDROID_HOST_OUT" \
AWAI_TARGET_FILES_SHA256="$SIGNED_TARGET_FILES_SHA256" \
AWAI_STOCK_DISK_SHA256="$STOCK_DISK_SHA256" \
bash android/desktop/pc-ab-device/make-tf-disk.sh \
  "$SIGNED_TARGET_FILES" "$STOCK_DISK" "$INSTALL_IMAGE" > "$ASSEMBLY_LOG"
```

Set `ANDROID_HOST_OUT` to this build's host output directory
(`$OUT_DIR/host/linux-x86`) or to the verified extraction of its
`otatools.tar`. The directory contains `bin/` and `lib64/`.
When omitted, the assembler uses `$ANDROID_ROOT/out/host/linux-x86`.

The output path must be new. The tool reads back the populated bytes of both
boot slots, both vendor boot slots, and the reconstructed super partition.
Keep its log and the final image SHA-256 with the signing record. The stock
disk supplies the GPT and all regions outside the assembled partitions. The
legacy layout retains its stock EFI.

For a protected v3 target, the assembler requires identical vendor and vendor
ramdisk fstab files that name the physical root with avb=vbmeta for each
of the four protected logical mounts. It also requires the Generic hardware
detector and its `system_ext` init override so the graphics APEX can be
selected during bootstrap. The stock GPT must include `awai_boot_state` and
`EFI`. Both input digests shown above are required. Set `AWAI_PRODUCT_EFI` and
`AWAI_PRODUCT_EFI_CERT` to the signed x86-64 EFI and the approved PEM signing
certificate. Set `AWAI_PRODUCT_EFI_SHA256` from the EFI signing record and
`AWAI_PRODUCT_EFI_CERT_SHA256` from the independent SHA-256 of the certificate's
DER form. Set `AWAI_BOOT_STATE_SEED` to the 1 MiB image from the
[factory boot-state seeder](../mainline-generic/efi/README.md#factory-partition)
and `AWAI_BOOT_STATE_SEED_SHA256` to its recorded SHA-256. The assembler
writes and reads back the whole seed in the aligned `awai_boot_state`
partition. The Linux host needs `sbverify`, `openssl`, `avbtool`, and `mcopy`.

From a trusted, booted Linux environment on the enrolled PC, read the
firmware's Secure Boot state and check the independently approved public
certificate fingerprints against `PK`, `KEK`, and `db`. This command reads
efivarfs without changing firmware variables.

```sh
python3 android/desktop/pc-ab-device/verify-uefi-enrollment.py \
  --pk-sha256 "$AWAI_UEFI_PK_SHA256" \
  --kek-sha256 "$AWAI_UEFI_KEK_SHA256" \
  --db-sha256 "$AWAI_PRODUCT_EFI_CERT_SHA256"
```

Retain the optional `dbx` digest with the device receipt. Confirm firmware
acceptance by cold-booting the exact signed EFI. Use the
[UEFI signature database format](https://uefi.org/specs/UEFI/2.11/32_Secure_Boot_and_Driver_Signing.html#signature-database)
and [Linux efivarfs layout](https://docs.kernel.org/filesystems/efivarfs.html)
when interpreting the receipt.
The assembler verifies and reads back `EFI/BOOT/BOOTX64.EFI` inside the existing
ESP and refuses the upstream GBL test-key footer. Record the firmware's trust
configuration separately when qualifying the device.

Verify the installation image against its release manifest before boot or
installation. Pass that same image into the PC installer in plan mode on the
target hardware. Confirm the selected disk and GPT layout before applying the
plan. Record the image digest, machine configuration, first setup, cold boot,
and update and recovery results in AWAI-3600.

## Check the source bytes for incremental OTA

Before an incremental OTA is qualified, compare the verified installation
image and the source target-files for the slot from which the update starts.
Use a regular disk-image file and the independently recorded hashes. Select
the slot explicitly and supply a matching Android host `lpunpack` plus a
private scratch directory for logical partition extraction.

```sh
python3 android/desktop/pc-ab-device/check-ota-source.py \
  --disk "$INSTALL_IMAGE" --disk-sha256 "$INSTALL_IMAGE_SHA256" \
  --target-files "$SOURCE_TARGET_FILES" --target-sha256 "$SOURCE_TARGET_FILES_SHA256" \
  --slot a --scratch "$SCRATCH" \
  --lpunpack "$ANDROID_HOST_OUT/bin/lpunpack" --lpunpack-sha256 "$LPUNPACK_SHA256"
```

The command compares every entry in `META/ab_partitions.txt`. For a physical
slot partition, it reads the byte count declared by the target-files image
from the start of the partition. For a logical partition, it checks the full
raw image from the selected super metadata slot. A physical mismatch skips
logical extraction and blocks the source parity check. The verifier stages
super as a sparse file and extracts one logical partition at a time. Use
`--reserve-bytes` to leave the release filesystem's operating reserve available
while allocating scratch. For example, use `--reserve-bytes 37580963840` on a
release filesystem with a 35 GiB reserve. Keep the JSON beside the OTA
qualification record. Source parity establishes
the file input for subsequent signed incremental apply and recovery tests.
