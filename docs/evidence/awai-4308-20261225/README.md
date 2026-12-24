# A recovery request no longer stops the PC, and what damage to `system` does (AWAI-4308, 3612, 3065)

25 December 2026, `gad`. Image: factory RC 1796450148 (raw SHA-256 `3b59ad9a…63ee`), read only. QEMU with OVMF Secure Boot and a
TPM of its own for each case. The repaired loader was built from the pinned GBL source with the profile of the factory image
and signed with a key made for the run. **These are VM results. No PC was started, and no product key was used.**

## Cause

GBL verified the image, found it good, and then refused the start because `misc` asked for recovery. This product has no
recovery image, so the refusal is right. But the request stayed in `misc`, so every later start was refused too.

## Repaired loader

| Case | Result |
| --- | --- |
| `reset-request` | request dropped, setup screen after 27 s; the next start is normal (32 s) and no longer reports a request |
| `reset-damaged` | a request without an end, then an unknown command: both start (28 s, 31 s) |
| `reset-twice` | both starts reach the setup screen (27 s, 29 s); `misc` is empty after each |
| `reset-power-cut` | power cut when the loader reads the request, when it has cleared it, and 3 s into the kernel; then a normal start (35 s) |
| `reset-wrong-key` | refused: "Public key rejected" |
| `reset-changed-kernel` | refused: "Verification failure" |
| `wrong-key`, `changed-kernel` | refused in the same way without a request |
| `bootloader-request` | starts; the next start is normal |
| `other-loader` | the shipped loader on a TPM set up by the repaired one: refused (`SLOT_STORAGE`) |

- The request is **dropped, not carried out**. No user data is erased, and "Erase all data" still does not work on this product.
- In the first power cut the request was already cleared: the loader needs about 10 ms from reading to clearing. A cut before the
  write leaves the request as it was, which is the `reset-request` case. The cut stops QEMU; writes the guest had finished
  survive, so a disk that loses finished writes is not covered.
- After a refusal the firmware tries the loader again. That second attempt ends with `TPM_POLICY_MISMATCH`, because the first
  one is already in PCR 4. The reason is the first message.
- `other-loader` shows that a PC already set up with one loader cannot simply take another. It needs the measured replacement in
  the [EFI README](../../../android/desktop/mainline-generic/efi/README.md#measured-efi-replacement).
- With the repair taken out, two of the three new `libgbl` tests fail. The third (changed image) holds either way, as it should.

## Damage to `system`

| Case | Loader | Result |
| --- | --- | --- |
| `system-one-byte` | shipped | starts; the kernel says `verity-fec: 254:0: FEC 0: corrected 1 errors`, and the same for 254:1 (`vendor`) |
| `system-beyond-repair` | shipped, 3 starts; repaired, 9 starts | never reaches the setup screen; `failed to correct`, `data block 71169 is corrupted`, `Restarting system with command 'dm-verity device corrupted'` |

- Small damage is repaired while reading, so the changed byte never reaches a program. Larger damage is refused.
- **Open: the PC then restarts without end and tells nobody.** The slot had been marked good at the first start, and the loader
  counts starts only for a slot that is not marked good yet. All nine starts used slot A. A factory image has nothing in slot B, so
  a change to the other slot cannot be shown with it.
- **Open: a repaired byte is written to the kernel log only.** No screen shows it.

## Encryption after a power cut

`ro.crypto.state` is `encrypted` and `ro.crypto.type` is `file` at the first start and again after a hard stop
(`second-start`, setup screen after 51 s). The metadata key is the same before and after.

Run again: `host-ops.mts plan boot-promises-vm`, then `run`; `--loader <unsigned.efi>` starts another loader. Every case: `result.json`.
