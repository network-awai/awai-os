# TPM rollback policy and the firmware boot path (AWAI-4327, AWAI-4329)

The default is PCR 4 + 7 (option A), as in the shipped GBL (`fa58f262…`) and the units commissioned by it. Option C,
which the owner chose on 2026-12-07 (AWAI-4329), is implemented as an opt-in: a product qualification with
`"bindGblEpoch": true`, planned with `check-nv-index-plan.py --pcr-policy 7+13`. See "Option C as implemented" below;
it applies only to such a build.

## What happened with PCR 4 + 7

The rollback NV indexes are commissioned with a policy computed from the PCR 4 and PCR 7 values of the commissioning
boot (`derive_boot_policy` in `tpm-nv-rollback.c`, `BOOT_PCR_MASK 0x90`). Every later boot recomputes the policy
from its own PCR 4/7 and attaches only if it is identical.

PCR 4 does not record only the GBL. UEFI firmware extends it with an `EV_EFI_ACTION` event for each boot attempt
and with the Authenticode digest of every boot application it loads, in order. A boot that first tries PXE IPv4 and
IPv6 and then starts the NVMe therefore has a different PCR 4 from one that starts the NVMe first, even though the
same signed GBL runs.

On 7735hs-609cbf (2026-12-07) the unit was commissioned with the shipped order "PXE IPv4, PXE IPv6, UEFI OS". After
the order was changed to "UEFI OS" first, the next boot could not attach. The boot-state partition was already past
generation 1, so the factory path could not commission again. The GBL reported `AWAI_EFI_REFUSED=SLOT_STORAGE` and
the firmware restarted it in a loop. Putting the original order back recovered the unit.

Anything that changes what firmware measures before the GBL has the same effect: the boot order, an extra NIC or USB
boot device that is tried first, a PXE option ROM update, a BIOS update, or a different Secure Boot database (PCR 7).

## What this change does

When attachment fails on the factory path and the boot-state partition is readable but past factory state, the GBL
now refuses with `AWAI_EFI_REFUSED=TPM_POLICY_MISMATCH` and prints the PCR 4/7 values of the boot
(`AWAI_EFI_TPM2_PCR4_SHA256`, `AWAI_EFI_TPM2_PCR7_SHA256`). An unreadable boot-state partition still reports
`SLOT_STORAGE`. Nothing is written in either case. The binding itself is unchanged; it is an owner decision (below).

Until it is decided: **do not change the firmware boot order or boot devices of a commissioned unit.** A unit that
refuses with `TPM_POLICY_MISMATCH` recovers by restoring the boot path it was commissioned with.

## Options for the binding (owner decision)

| Option | What changes | Survives boot-order / PXE / firmware changes | What it gives up |
|---|---|---|---|
| A. Keep PCR 4 + 7 (the default) | nothing | no | field support needs the exact boot path; a BIOS update needs the migration path |
| B. PCR 7 only | `BOOT_PCR_MASK` 0x80; existing units migrate | boot order and PXE yes; Secure Boot db/dbx changes still break it (intended) | the policy no longer names the GBL: any EFI that boots under the same Secure Boot state (product db, current dbx) satisfies it and can write the rollback indexes. That is every EFI signed with a product db key and not revoked, including our own diagnostic or recovery EFIs |
| C. PCR 7 + a GBL self-measurement in a PCR the firmware does not touch (e.g. 12–15) | the GBL extends its own hash (or version) before attaching; policy on 7 + that PCR | yes | a design and a migration; the GBL must measure before any other code can extend that PCR |
| D. PolicyAuthorize with a product policy key | NV policy = `PolicyAuthorize(product key)`; each GBL release carries a signed approved policy (PCR 7 + its own measurement) | yes, and GBL updates no longer need the NV migration path | a new signing key and process; larger TPM code |

Recommendation (before the decision): C for the next GBL, with D as the longer-term shape if GBL updates become frequent. B is the
smallest change but trusts every EFI signed by the product db with the rollback indexes.

All options other than A need a migration for units already commissioned under PCR 4 + 7 (the existing
"Measured EFI replacement" path in `README.md` covers that shape).

## Option C as implemented (AWAI-4329, opt-in)

All but the return to firmware apply only with `bindGblEpoch`.

- Before it reads the policy PCRs, the linked backend extends PCR 13 once with
  SHA-256(`AWAI-GBL-TPM-POLICY-EPOCH:1`) = `cc1c6dae…a55aee` (`awai_tpm_measure_gbl_epoch` in `tpm-nv-rollback.c`).
  PCR 13 must then equal SHA-256(32 zero bytes || that digest) = `f2e74c40…5eab15`. PCR 13 already holding that
  value (a second start of the GBL in the same boot) is accepted without a second extend. Any other value, or a
  failed extend, refuses with `AWAI_EFI_REFUSED=GBL_MEASUREMENT` and writes nothing.
- The NV policy is PolicyPCR over PCR 7 and PCR 13 (selection `80 20 00`) in both command branches. PCR 4 is still
  read (`AWAI_EFI_TPM2_PCR4_SHA256`, now with `AWAI_EFI_TPM2_PCR13_SHA256`) for diagnostics only.
- A refusal no longer panics and resets: `efi_main` prints `AWAI_EFI_RETURN_TO_FIRMWARE` and calls
  `BootServices->Exit(image, EFI_SECURITY_VIOLATION)` (`verified-generic-handoff.patch`, `gbl/efi/app/main.rs`), so
  firmware tries its next boot option instead of starting the same image again.
- The epoch is a constant, not the hash of the GBL. A GBL release that keeps epoch 1 attaches to the same indexes
  without a migration; a release that must stop older GBLs from writing them raises the epoch and uses the
  migration path below.

### What C protects against, and what it does not

The policy trusts any code that can put the epoch value into PCR 13 under the same PCR 7. PCR 13 is not touched by
the firmware, and an honest other or older EFI (a diagnostic or recovery EFI, the shipped PCR 4 + 7 GBL, a GBL with
another epoch) does not extend it with this value, so it cannot write the indexes. But the extend is a public
constant: **an EFI that is signed with a product db key and written to replay the same extend satisfies the policy.**
C therefore relies on the product db signing process to sign only GBLs (and never an EFI that extends PCR 13 with
the epoch for another purpose). Removing that reliance needs option D (PolicyAuthorize with a product policy key),
or revoking any such EFI in dbx, which changes PCR 7.

## Units commissioned under PCR 4 + 7 (#2, 7735hs-609cbf)

A unit commissioned by the shipped GBL has its rollback indexes bound to PCR 4 + 7. A default build uses the same
selection, but PCR 4 includes the digest of the EFI image, so a different GBL build still needs the migration path.
A `bindGblEpoch` GBL ("the new GBL" below) computes a PCR 7 + 13
policy, so it cannot attach to them; on the factory path the boot-state partition is past factory state, so it
refuses with `TPM_POLICY_MISMATCH` and now returns to firmware. **Do not install the new GBL on these units without
one of the paths below**; it would not boot them (it no longer loops, but it also does not boot Android).

1. Migration (existing "Measured EFI replacement" path, `awai_tpm_nv_migrate_enrolled_policy`). The new GBL reads
   the predecessor indexes (pinned with their policy digest in a device-bound migration profile), copies the exact
   rollback floor and managed-verity state to new indexes under PCR 7 + 13, and verifies attachment; the old indexes
   are kept. It requires the predecessor GBL hashes in the authenticated `dbx` first, or the old GBL could still
   boot and enforce the old floor. A dbx update is an owner-gated firmware change, and it changes PCR 7, which the
   new policy then records. Needed for each unit: the migration profile build (index pair, predecessor policy digest,
   predecessor Authenticode hashes), the signed successor and the ESP recovery medium, owner approval for db signing
   and the dbx append.
2. Re-commissioning for lab units whose rollback state need not be kept: owner approval to clear or undefine the
   two NV indexes (owner hierarchy) and reset the boot-state partition to factory state, then the factory path of the
   new GBL commissions under PCR 7 + 13. That build also needs `allowRecommission` if the unit has already started a
   GBL that records commissioning (README, "A unit is commissioned once"). This discards the rollback floor, so it is not a field path.

Until one of them is approved, keep both units on the shipped GBL and on the boot order they were commissioned with.

## Reproduction

The `vm-boot-test` operation of `android/desktop/pc-ab-device/osdk/fleet-ops.mts` (until AWAI-4373 the script `vm-gbl-bootorder.sh`) boots the RC factory image under OVMF with Secure Boot enforced
and a fresh swtpm, once per word of a sequence. `pxe pxe disk pxe` commissions behind a PXE attempt (as the 7735HS
does) and then boots the NVMe first.

Results on gad, 2026-12-07 (OVMF with Secure Boot enforced, fresh swtpm, the RC factory image
`Awai-7735HS-1796450117-Factory-RC.raw`, 120–420 s per boot):

| GBL on the ESP | Sequence | Result |
|---|---|---|
| shipped `fa58f262…` (db v2) | `pxe pxe disk pxe` | 1 commissioned, green; 2 green; **3 `AWAI_EFI_REFUSED=SLOT_STORAGE`, panic**; 4 green again |
| this source without the change, VM-signed | `pxe disk` | 1 commissioned, green; **2 `SLOT_STORAGE`, panic** |
| AWAI-4327 change, VM-signed | `pxe disk` | 1 commissioned, green; **2 PCR 4/7 report, `AWAI_EFI_REFUSED=TPM_POLICY_MISMATCH`, panic** |
| AWAI-4329 (PCR 7 + 13 unconditional, return to firmware), VM-signed `a2974db9…` | `pxe disk pxe disk` | 1 commissioned, green; **2 green; 3 green** (boot order changed twice); 4 the first start stops in Android slot selection without a marker (no `AWAI_EFI_REFUSED`), returns to firmware; firmware starts the image once more, which finds PCR 13 already at the epoch value and refuses `PROTOCOL_PUBLISH`, then firmware shows its boot menu. No reset loop |
| AWAI-4329, then the ESP replaced by the same source with epoch 2, VM-signed `ec45f750…` | `pxe disk swap disk pxe` | 1 commissioned, green; 2 green; 4 PCR 4/7/13 report, **`TPM_POLICY_MISMATCH`, `AWAI_EFI_RETURN_TO_FIRMWARE`**, one more start by firmware with the same refusal, boot menu; 5 the same. Nothing written |

Boot 4 of the first AWAI-4329 run is the fourth kernel boot of that disk: the VM never lets Android mark a slot
successful, so the A/B tries are probably used up, which the shipped GBL also shows as its third kernel boot
(row 1, boot 4 was green, one boot earlier). It is not caused by the PCR change, but it shows that any `app_main`
error now returns to firmware. The second start of the same image in one boot refuses `PROTOCOL_PUBLISH`, so the
firmware's retry ends at its boot menu instead of looping. Host checks: `check-host.sh` (now `check_host.py`) on gad and
`check-tpm-nv-policy.py` against swtpm (macOS, Homebrew swtpm) both pass.

In the AWAI-4327 rows the refusal ends in the GBL app's panic (`efi/app/main.rs`), which resets the machine, so
firmware keeps retrying the same boot option (`-no-reboot` stops the VM at the first reset). AWAI-4329 returns to
firmware instead.
