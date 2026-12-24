# Boot promises of the PC image, in a VM (AWAI-3612, 4296, 3065, 4308, 4316)

25 December 2026, `gad`. Image: factory RC 1796450147 (raw SHA-256 `0853ab1c…71d6`), read only. QEMU with OVMF Secure Boot, a
TPM of its own for each case, and the PC's public PK, KEK and db certificates. No product key was used.
**These are VM results. No PC was started for them.**

| Case | What was changed | Result |
| --- | --- | --- |
| `first-start` | nothing; empty TPM | setup screen after 53 s |
| `second-start` | nothing; power cut after the first start | setup screen after 41 s |
| `same-bytes` | control: the bytes of the cases below, written again unchanged | setup screen after 43 s |
| `changed-loader` | one byte of the EFI loader | firmware: Access Denied |
| `wrong-key` | vbmeta signed with a key made for the run | loader: "Public key rejected" |
| `changed-vbmeta` | one byte | loader: hash mismatch |
| `changed-kernel` | one byte in both slots | loader: "Verification failure" |
| `older-image` | the TPM had already accepted index 6; the image has 5 | loader: "Rollback index violation" |
| `counter-below-floor` | the TPM holds 4 | loader refuses; it is built with a floor of 5 |
| `changed-system` | first 32 MiB of `system_a` | the kernel starts and resets; no setup screen |
| `system-one-byte` | one byte each of `system_a` and `vendor_a` | **starts** (37 s) |
| `reset-request` | `misc` asks for recovery with `--wipe_data` | loader panics at every start until `misc` is cleared |

- **One byte in `system` does not stop the start.** The image carries parity for its system partitions (`FEC num roots: 2`), so
  dm-verity can repair small damage while it reads. That is the likely reason; the repair itself was not observed.
- **Encryption.** Before the first start, userdata is a plain ext4 volume. After it, the volume has no file system header and
  Android has stored a metadata key. The key was the same after the power cut. `ro.crypto.state` was not read, and no file of a
  user was followed across the restart.
- **Factory reset.** RC 147 has no guard in Settings, so this state is reachable there. RC 148 closes that way in. The loader itself
  still stops on any recovery request, whoever writes it.
- **Older image.** No product-signed image with a lower index exists, so the stored counter was raised instead.
- **Time.** 53 s covers power-on to the first setup screen only. Enrolment and installation are not in it.

Run again: `host-ops.mts plan boot-promises-vm`, then `run`. Details of every case: `result.json`.
