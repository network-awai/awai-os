# 7735HS product UEFI key enrollment (AWAI-4316)

Owner decision 2026-12-07: the 7735HS runs with Secure Boot enforced under the product keys, because the factory
GBL refuses Setup Mode (`AWAI_EFI_REFUSED=SECURE_BOOT_SETUP_MODE`). This replaces the 2026-12-06 plan to ship
with Secure Boot disabled.

| File | What it is |
| --- | --- |
| `certs/7735hs-{PK,KEK,db}-v1.pem` | Public certificates. SHA-256 of the DER: PK `0ef3e8bf…`, KEK `2af00756…`, db `f3cf86ca…` |
| `uefi-auth.py` | Builds the signature lists and the bytes to sign, assembles and checks the `.auth` files. Reads no key |
| `sign-request.py` | Signs requests with the PK or KEK held in 1Password (`op document get`, owner approval in 1Password each time). The key stays in the process |
| `product-v1/` | The signed `PK.auth`, `KEK.auth` (signed by PK) and `db.auth` (signed by KEK), with their signature lists. Public data |
| `efivar-write.c` | Static helper that writes one authenticated variable through efivarfs (clears the immutable flag) |
| `enroll-autorun.sh` | `/autorun.sh` of the enrollment UKI: prints the Secure Boot state, writes db, KEK, PK only in Setup Mode, reads each back, reboots |
| `build-enroll-uki.sh` | Builds the enrollment UKI on gad from the 6600H installer kernel (AWAI-4312) |
| `vm-enroll.sh` | OVMF check: enroll in Setup Mode, then the unsigned UKI is refused and a db-signed EFI starts |

dbx is not written. The timestamp of every `.auth` is 2026-12-07T00:00:00Z, so a later change needs a later one.

## Re-creating the `.auth` files

```sh
for v in PK KEK db; do python3 uefi-auth.py request $v certs/7735hs-$v-v1.pem OUT; done
python3 sign-request.py PK OUT/PK.tosign SHA OUT/PK.p7 OUT/KEK.tosign SHA OUT/KEK.p7   # owner approves in 1Password
python3 sign-request.py KEK OUT/db.tosign SHA OUT/db.p7                                # owner approves in 1Password
python3 uefi-auth.py assemble PK certs/7735hs-PK-v1.pem OUT/PK.p7 certs/7735hs-PK-v1.pem OUT/PK.auth
python3 uefi-auth.py assemble KEK certs/7735hs-KEK-v1.pem OUT/KEK.p7 certs/7735hs-PK-v1.pem OUT/KEK.auth
python3 uefi-auth.py assemble db certs/7735hs-db-v1.pem OUT/db.p7 certs/7735hs-KEK-v1.pem OUT/db.auth
```

## What was checked

- **OVMF (2026-12-07, gad):** Secure Boot OVMF, empty variable store.
  - The product-v1 UKI wrote db, KEK and PK, and each read back equal. Afterwards `SetupMode=0`.
  - The unsigned UKI was then refused with Access Denied.
  - The factory V4 `BOOTX64.EFI` (`3050d8cf…`, signed with the product db key) was loaded.
- **7735HS #2 (2026-12-07, PXE from gad):** db, KEK and PK were written and read back (894, 896 and 915 bytes).
  - `SetupMode` still read 1 straight after the PK write. The script now reports that and reboots; the first version stopped there.
  - After a reset the BIOS showed System Mode User. Its Secure Boot option was Disabled, and GBL refused with `SECURE_BOOT_DISABLED`.
  - With the BIOS option set to Enabled, GBL passed its Secure Boot check. AVB reported green (`unlocked: false`), and GBL handed over to the kernel.
  - Nothing after the kernel handoff has been observed yet (AWAI-4316).

Enrolling the keys does not turn Secure Boot on by itself. On the 7735HS the BIOS Secure Boot option ships Disabled and has to be set to Enabled.
