# Build an installation image from signed Awai PC target-files

Use the stock disk from the same Android build as the signed target-files.
Take the archive SHA-256 from the Mac signing record and the stock disk
SHA-256 from the build record. On the Linux build host, with the matching
Android host tools, run:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action make-tf-disk \
  --param targetFiles="$SIGNED_TARGET_FILES" --param targetFilesSha256="$SIGNED_TARGET_FILES_SHA256" \
  --param stockDisk="$STOCK_DISK" --param stockDiskSha256="$STOCK_DISK_SHA256" \
  --param output="$INSTALL_IMAGE" --param androidRoot="$ANDROID_ROOT" --param androidHostOut="$ANDROID_HOST_OUT"
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

The Action runs fleet-ops `make-tf-disk` on gad, which ships `make-tf-disk.py` (with `install-product-efi.py`)
digest-pinned and records every partition and output SHA-256 ([`osdk/README.md`](osdk/README.md); replaces
[`make-tf-disk.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/pc-ab-device/make-tf-disk.sh), AWAI-4377).
`make-tf-disk.py` is not run directly.

Set `ANDROID_HOST_OUT` to this build's host output directory
(`$OUT_DIR/host/linux-x86`) or to the verified extraction of its
`otatools.tar`. The directory contains `bin/` and `lib64/`.
When omitted, the assembler uses `$ANDROID_ROOT/out/host/linux-x86`.

The output path must be new. The tool reads back the populated bytes of both
boot slots, both vendor boot slots, and the reconstructed super partition.
Keep its log and the final image SHA-256 with the signing record. The stock
disk supplies the GPT and all regions outside the assembled partitions. The
legacy layout retains its stock EFI.

For a protected v3 target, set `AWAI_PROTECTED_PC=1`. The assembler then requires identical vendor and vendor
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
node android/desktop/pc-ab-device/osdk/gates.mts plan verify-uefi-enrollment -- \
  --pk-sha256 "$AWAI_UEFI_PK_SHA256" \
  --kek-sha256 "$AWAI_UEFI_KEK_SHA256" \
  --db-sha256 "$AWAI_PRODUCT_EFI_CERT_SHA256"
# then: node android/desktop/pc-ab-device/osdk/gates.mts run verify-uefi-enrollment --receipt <receiptDigest from plan> -- <the same arguments>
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

## Customer screen and installer diagnostics

The USB installer presents disk selection, confirmation, progress, and
instructions after success or failure. The graphical and text paths keep raw
errors in the installer work directory. USB boot entries limit boot console
messages to errors. The installation record and the latest state remain in
`/run/awai-pc-installer`. The `diagnostics.jsonl` file contains milestones
and refusal codes. Detailed troubleshooting files such as `x.out`,
`text.out`, and `worker.log` stay with the operator.

Choose a collection path before the restart:

- **USB and serial.** Add `awai.installer.diagnostics=serial` at boot when an
  operator-controlled UART or virtual serial collector is attached to
  `ttyS0` at 115200 8N1. Save the receiver's output to a private file.
- **USB offline.** On the live installer, use a maintenance console to export
  diagnostics to a separate mounted support volume, or set
  `AWAI_DIAGNOSTICS_DIR` to a private directory on that volume when launching
  `start.sh` from the maintenance console. Use an empty directory per boot.
  The normal USB boot and target SSD keep their original write policy.
  The work directory is volatile until export.
- **PXE.** Capture the installer event stream on the existing direct
  maintenance link from an approved target. See the
  [PXE operator instructions](../pxe-install/README.md). Serial can also be
  enabled in a lab boot configuration.

On the live USB installer, the console steps run as one device-procedures
Action. Validate it, then execute it with the receipt; it prints the exact
console commands as a HumanStep, waits for `diagnostics.json` to appear on the
support volume mounted on the operator host, and checks the export with
`agent.py`'s own event schema:

```sh
cd android/desktop/pc-ab-device/osdk
node device-procedures.mts validate --procedure installer-console-diagnostics --target-disk nvme1n1 \
  --support-mount /Volumes/awai-support --issue <AWAI-ID> --history /absolute/path/history
node device-procedures.mts execute --run <run> --receipt <digest> --approval <ref> --history /absolute/path/history
```

The console commands it shows are: set `installer` to the `agent.py` on the
boot media, run its `targets` and `review` commands for the chosen NVMe
device, set `umask 077`, and run its `export` command into `diagnostics.json`
on the approved support volume. Do not move the support volume to the host
until the export has finished. To check an export that is already on the host,
run the Function `node device-procedures.mts function installer-diagnostics-verify --file /absolute/path/diagnostics.json`.

`review` reports the target checks and identifies the media pins. Image
verification and the fresh disk checks are performed by the installer before
it writes. Confirm the approved target on the installer itself. After boot,
compare the collected events and install record with the release digest,
target, and observed cold boot.

### MCP and ACP operator access

`python3 agent.py mcp` uses [MCP stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
on the live USB installer. On an operator host, add `--capture /absolute/path/boot.log`
before `mcp` to interpret an existing serial or PXE capture. The tools report
status and events, list eligible USB targets or the recorded PXE target, and
prepare a review. Historical capture status is marked as `live: false`.
Treat the capture as an observation and confirm the active console and the
approved SSD identity before acting. The tool transport exposes these
operations only.

For an existing ACP v1 agent supporting MCP stdio, use the following
`session/new` parameters with absolute paths on the machine where the agent
runs. The ACP client handles the conversation and the operator's confirmation.
[ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup)

```json
{
  "cwd": "/absolute/private/installer-run",
  "mcpServers": [
    {
      "name": "awai-installer",
      "command": "/absolute/path/to/python3",
      "args": ["/absolute/path/to/installer/agent.py", "--capture", "/absolute/private/installer-run/boot.log", "mcp"],
      "env": []
    }
  ]
}
```

For live USB inspection, start the stdio server on the live installer through
the approved operator connection and omit `--capture`. The underlying
connection controls access to the root-owned work directory. Keep the
capture and install record in the private acceptance run with its image
digest, timestamps, and SHA-256.

## Check the source bytes for incremental OTA

Before an incremental OTA is qualified, compare the verified installation
image and the source target-files for the slot from which the update starts.
Use a regular disk-image file and the independently recorded hashes. Select
the slot explicitly and supply a matching Android host `lpunpack` plus a
private scratch directory for logical partition extraction.

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function check-ota-source \
  --param disk="$INSTALL_IMAGE" --param diskSha256="$INSTALL_IMAGE_SHA256" \
  --param targetFiles="$SOURCE_TARGET_FILES" --param targetSha256="$SOURCE_TARGET_FILES_SHA256" \
  --param slot=a --param scratch="$SCRATCH" \
  --param lpunpack="$ANDROID_HOST_OUT/bin/lpunpack" --param lpunpackSha256="$LPUNPACK_SHA256"
```

`check-ota-source.py` is the implementation of this read-only Function.

The command compares every entry in `META/ab_partitions.txt`. For a physical
slot partition, it reads the byte count declared by the target-files image
from the start of the partition. For a logical partition, it checks the full
raw image from the selected super metadata slot. A physical mismatch skips
logical extraction and blocks the source parity check. The verifier stages
super as a sparse file and extracts one logical partition at a time. Use
`--param reserveBytes=` to leave the release filesystem's operating reserve available
while allocating scratch. For example, use `--param reserveBytes=37580963840` on a
release filesystem with a 35 GiB reserve. Keep the JSON beside the OTA
qualification record. Source parity establishes
the file input for subsequent signed incremental apply and recovery tests.
