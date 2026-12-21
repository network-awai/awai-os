# Misc-only Recovery (lab 7735HS, AWAI-4308)

Settings → "Erase all data" writes `boot-recovery` to the bootloader control block in `misc` and
restarts. The product GBL refuses a recovery boot on this device
(`android_boot/mod.rs`: `awai_partitions.is_some() && is_recovery` → `SecurityViolation`), panics and
restarts, and the command stays in `misc`, so the device never boots again on its own.

This Recovery clears `misc` and nothing else, then restarts. Android boots again with its data kept.
It needs no network and no image server, so it is small enough for a KVM's virtual media.

| File | What it is |
|---|---|
| `clear-misc.sh` | Checks the device (SMBIOS UUID, NVMe EUI, disk size, GPT disk GUID, partition 3 is `misc` at 25430016 for 2048 sectors), zeroes `misc`, reads it back against the SHA-256 of 1 MiB of zeros and prints `MISC_CLEARED_VERIFIED`. |
| `autorun.sh` | Runs `clear-misc.sh`, shows the last lines, restarts 10 seconds after success. On failure it stops and writes nothing more. |
| fleet-ops `build-misc-recovery` | Builds the unsigned UKI from the Recovery v12 kernel and initrd tree (only `.initrd` is replaced) and packs it into a UEFI El Torito ISO. Signs nothing ([`../../osdk`](../../osdk/README.md); replaces [`build.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/pc-ab-device/lab/misc-recovery/build.sh), AWAI-4377). |
| `rebuild-uki.py` | Replaces the last PE section (`.initrd`) of an unsigned UKI. Same tool as for Recovery v12. Run only through fleet-ops `build-misc-recovery` or the `rebuild-uki` Action ([`build-ops.mts`](../../osdk/build-ops.mts)), which pin its tree and the input digests. |
| fleet-ops `vm-misc-recovery-test` | The VM check on gad ([`../../osdk`](../../osdk/README.md); it replaces [`vm-repro.sh`](https://github.com/network-awai/awai-os/blob/fc97bdfd6f66742e50da46fb2dd5fba557308c46/android/desktop/pc-ab-device/lab/misc-recovery/vm-repro.sh), AWAI-4376). |

## What was checked (2026-12-06, VM on gad)

| Step | Result |
|---|---|
| Product boot | BCB Normal, AVB green, kernel started |
| `boot-recovery` written to the BCB | GBL panics with `SecurityViolation` and restarts; the BCB stays |
| Misc-only Recovery (VM-only build) | done in 14 s and restarted by itself; BCB empty; `userdata` SHA-256 the same before and after |
| Product boot | BCB Normal, AVB green, kernel started |

Checked again on 2026-12-09 with fleet-ops `vm-misc-recovery-test` (`op-2026-12-09-4110ace1`, AWAI-4376), with the build's own
`boot.img` (the `tf-1796450123` copy is gone): all seven checks passed, `userdata` `4aa123e90644b95a` before and after. The
Recovery prints its lines to the screen; on the serial port the sign that it finished is the kernel's clean restart.

The product build stops on the QEMU NVMe id (`NVME_EUI_MISMATCH`, `AWAI RECOVERY STOPPED`) and
writes nothing. The VM-only build differs only in that allow-list line. Booted as a CD from the ISO,
the product build stops the same way.

Not checked: the run on the device, and Android reaching the home screen after it (the VM check
stops at the kernel start). The ISO is unsigned; it boots only while Secure Boot is disabled, which is
the state the 2026-12 shipment keeps.

## Use through a Comet

As in [the remote OTA debug guide](../../../../../deploy/ota-feed/REMOTE-OTA-DEBUG.md#comet-での-install-と復旧),
but select this ISO instead of Recovery v12, and skip the gad server and the LAN cable.
