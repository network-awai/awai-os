# Mainline Generic GRUB A/B handoff

[ab-handoff.cfg](grub/ab-handoff.cfg) supplies slot selection and BootControl
state recording for the [preserved-disk layout](ab-migration.md). Use the
pinned LineageOS x86_64 EFI GRUB and its `android_bootimg_fs` module.

## Per-disk caller configuration

Supply `cmdpath` and the installed tail layout when calling
`awai_ab_prepare`:

| Argument | Source |
| --- | --- |
| 1 | GRUB `$cmdpath`, which identifies the EFI boot disk |
| 2 | Lower-case GPT partition GUID of the newly installed `persist` |
| 3–8 | Planned GPT partition numbers for `persist`, `misc`, `boot_a`, `boot_b`, `vendor_boot_a` and `vendor_boot_b`, in that order |

The helper verifies each GUID on that EFI disk and refuses reused partition
numbers or GUIDs among the EFI and configured handoff partitions. The install
receipt must verify GUID uniqueness across all entries on the disk. The GUIDs
for `misc` and the four slot partitions use the existing PC planner's contract.
Slot state is in `grubenv_abootctrl` on the new `persist` filesystem. The
normal GRUB BootControl APEX reads `/mnt/vendor/persist/grubenv_abootctrl`.
The recovery HAL reads `/mnt/vendor/_persist/grubenv_abootctrl`. A signed
recovery image must bind that path to the same selected, verified state
partition. The `misc` partition is available to the caller for
Android recovery commands.

A successful preparation exposes `awai_ab_boot` and `awai_ab_vendor_boot`
as GRUB devices, `awai_ab_slot_suffix` as `_a` or `_b`, and
`awai_ab_misc` as the recovery command device. An unbootable, exhausted,
or unreadable active slot can fall back to the other eligible slot. The
BootControl setting for automatic slot switching is honored.

The caller still needs to verify the chosen slot's AVB chain, read its boot
configuration, and prepare the kernel and ramdisk. The Android boot image
module exposes `kernel` and `ramdisk.img` on the boot device. The vendor
boot device supplies `vendor_boot-info.cfg`,
`vendor_boot-ramdisk-fragment-info.cfg` and `bootconfig.bin`.
`boot-info.cfg` is optional. Pass `androidboot.slot_suffix` using the
selected suffix. Pass a trusted GRUB function name to
`awai_ab_record_attempt`; the function must return success only after slot
verification and loader preparation. The helper writes the attempt only
after that success, once per preparation. A failed callback or state write
must abort the handoff so the existing recovery boot remains available.
The verified caller passes `awai_ab_persist_part_uuid` as
`androidboot.awai_ab_persist_part_uuid` with the rest of the v2 bootconfig.

## Verification

The handoff was checked with the pinned GRUB `grub-script-check` and run in
a QEMU OVMF guest with a private GPT NVMe fixture. The boot and vendor boot
files were synthetic Android v4 images made with the pinned `mkbootimg.py`.
Tests exercised direct A selection, exhausted A falling back to B, both
slots ineligible, and missing, mismatched or reused partition bindings.
State was read back from the new PERSIST filesystem after each attempt.
The verification callback fixture confirmed that an omitted or failed
callback leaves the boot control state unchanged.

The next integration steps are the Generic EFI caller's AVB and kernel
handoff, A/B-aware first-stage mounts, and Android BootControl. Validate
those components together with signed target-files, the physical hardware,
and retained Android data before enabling OTA on the 7735HS.

- [Pinned Android GRUB build tools](https://github.com/LineageOS/android_prebuilts_bootmgr/tree/811ba971e891b1f3e7412dfcaac633af5517892f)
- [Pinned GRUB BootControl HAL](https://github.com/LineageOS/android_hardware_mainline_common/tree/2856c8d4c52007add6f79480dba29987ec68c6b0/interfaces/boot/grub)
