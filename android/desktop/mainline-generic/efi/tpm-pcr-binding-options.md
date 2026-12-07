# TPM rollback policy and the firmware boot path (AWAI-4327)

## What happens today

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
| A. Keep PCR 4 + 7 (today) | nothing | no | field support needs the exact boot path; a BIOS update needs the migration path |
| B. PCR 7 only | `BOOT_PCR_MASK` 0x80; existing units migrate | boot order and PXE yes; Secure Boot db/dbx changes still break it (intended) | the policy no longer names the GBL: any EFI that boots under the same Secure Boot state (product db, current dbx) satisfies it and can write the rollback indexes. That is every EFI signed with a product db key and not revoked, including our own diagnostic or recovery EFIs |
| C. PCR 7 + a GBL self-measurement in a PCR the firmware does not touch (e.g. 12–15) | the GBL extends its own hash (or version) before attaching; policy on 7 + that PCR | yes | a design and a migration; the GBL must measure before any other code can extend that PCR |
| D. PolicyAuthorize with a product policy key | NV policy = `PolicyAuthorize(product key)`; each GBL release carries a signed approved policy (PCR 7 + its own measurement) | yes, and GBL updates no longer need the NV migration path | a new signing key and process; larger TPM code |

Recommendation: C for the next GBL, with D as the longer-term shape if GBL updates become frequent. B is the
smallest change but trusts every EFI signed by the product db with the rollback indexes.

All options other than A need a migration for units already commissioned under PCR 4 + 7 (the existing
"Measured EFI replacement" path in `README.md` covers that shape).

## Reproduction

`android/desktop/pc-ab-device/vm-gbl-bootorder.sh` boots the RC factory image under OVMF with Secure Boot enforced
and a fresh swtpm, once per word of a sequence. `pxe pxe disk pxe` commissions behind a PXE attempt (as the 7735HS
does) and then boots the NVMe first.

Results on gad, 2026-12-07 (OVMF with Secure Boot enforced, fresh swtpm, the RC factory image
`Awai-7735HS-1796450117-Factory-RC.raw`, 120–420 s per boot):

| GBL on the ESP | Sequence | Result |
|---|---|---|
| shipped `fa58f262…` (db v2) | `pxe pxe disk pxe` | 1 commissioned, green; 2 green; **3 `AWAI_EFI_REFUSED=SLOT_STORAGE`, panic**; 4 green again |
| this source without the change, VM-signed | `pxe disk` | 1 commissioned, green; **2 `SLOT_STORAGE`, panic** |
| this change, VM-signed | `pxe disk` | 1 commissioned, green; **2 PCR 4/7 report, `AWAI_EFI_REFUSED=TPM_POLICY_MISMATCH`, panic** |

The refusal still ends in the GBL app's panic (`efi/app/main.rs`), which resets the machine, so firmware keeps
retrying the same boot option. Returning to firmware instead, so that it can fall through to the next boot option,
is a change to the upstream app and is not part of this change.
