# 7735HS product UEFI key enrollment (AWAI-4316)

Owner decision 2026-12-07: the 7735HS runs with Secure Boot enforced under the product keys, because the factory
GBL refuses Setup Mode (`AWAI_EFI_REFUSED=SECURE_BOOT_SETUP_MODE`). This replaces the 2026-12-06 plan to ship
with Secure Boot disabled.

| File | What it is |
| --- | --- |
| `certs/7735hs-{PK,KEK,db}-v1.pem` | Public certificates. SHA-256 of the DER: PK `0ef3e8bf…`, KEK `2af00756…`, db `f3cf86ca…` |
| `certs/7735hs-db-v2.pem` | db v2 certificate, DER SHA-256 `ab8a664b…` (replaces db v1, see below) |
| `gen-db-key.py` | Generates a db key in memory and stores key and certificate as one 1Password document (owner approval); writes only the certificate |
| `product-v2/` | `db-append.auth` (adds db v2) and `dbx-append-db-v1.auth` (revokes db v1), both APPEND_WRITE signed by KEK v1 |
| `append-autorun.sh`, fleet-ops `build-uefi-keys-uki mode=append` | UKI that appends those in User Mode and checks the certificate is in the variable afterwards ([`../osdk/README.md`](../osdk/README.md); replaces [`build-append-uki.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/pc-ab-device/uefi-keys/build-append-uki.sh), AWAI-4377) |
| fleet-ops `vm-uefi-keys-test scenario=append` | OVMF check of the append and the revocation (was `vm-append.sh`, AWAI-4375) |
| `uefi-auth.py` | Builds the signature lists and the bytes to sign, assembles and checks the `.auth` files. Reads no key |
| `sign-efi.py` | Signs one EFI image with the db key (`--key v2` by default) held in 1Password (owner approval each time), using osslsigncode; checks the input SHA-256 and verifies the result against the pinned certificate. Run it only through the `sign-efi` Action of [`../osdk/sign-publish.mts`](../osdk/sign-publish.mts): `validate` checks the input hash, the key version and that the output is new, and names the owner's step; `execute --approval REF` runs it, the owner approves the 1Password prompt, and the signed SHA-256 is recorded |
| `sign-request.py` | Signs requests with the PK or KEK held in 1Password (`op document get`, owner approval in 1Password each time). The key stays in the process |
| `product-v1/` | The signed `PK.auth`, `KEK.auth` (signed by PK) and `db.auth` (signed by KEK), with their signature lists. Public data |
| `efivar-write.c` | Static helper that writes one authenticated variable through efivarfs (clears the immutable flag) |
| `enroll-autorun.sh` | `/autorun.sh` of the enrollment UKI: prints the Secure Boot state, writes db, KEK, PK only in Setup Mode, reads each back, reboots |
| fleet-ops `build-uefi-keys-uki mode=enroll` | Builds the unsigned enrollment UKI on gad from the 6600H installer kernel (AWAI-4312; replaces [`build-enroll-uki.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/pc-ab-device/uefi-keys/build-enroll-uki.sh), AWAI-4377) |
| fleet-ops `vm-uefi-keys-test scenario=enroll` | OVMF check: enroll in Setup Mode, then the unsigned UKI is refused and a db-signed EFI starts (was `vm-enroll.sh`, AWAI-4375) |

dbx is not written. The timestamp of every `.auth` is 2026-12-07T00:00:00Z, so a later change needs a later one.

Checked on 2026-12-11 with fleet-ops `build-uefi-keys-uki` on gad (AWAI-4377, unsigned UKIs only, temporary `.efi` outputs removed after SHA-256 readback):
`op-2026-12-11-cc1d4162` (`mode=enroll`, `product-v1`, `serial=yes`: unsigned `259e2565c32b…`, 20609536 B) and
`op-2026-12-11-6157600d` (`mode=append`, `db` + `dbx` `product-v2`, `serial=yes`: unsigned `35162e289fa2…`, 20608512 B; `db-append.der` `ab8a664b…`, `dbx-append.der` `f3cf86ca…`).

## Re-creating the `.auth` files

```sh
# from the repository root; each validate prints RUN_ID and RECEIPT; execute that run before the next step
export K=android/desktop/pc-ab-device/uefi-keys
for v in PK KEK db; do node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec uefi-auth.request -- $v $K/certs/7735hs-$v-v1.pem OUT; done
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec sign-request -- PK OUT/PK.tosign SHA OUT/PK.p7 OUT/KEK.tosign SHA OUT/KEK.p7
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT" --approval "$OWNER_APPROVAL"   # owner approves in 1Password
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec sign-request -- KEK OUT/db.tosign SHA OUT/db.p7
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT" --approval "$OWNER_APPROVAL"   # owner approves in 1Password
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec uefi-auth.assemble -- PK $K/certs/7735hs-PK-v1.pem OUT/PK.p7 $K/certs/7735hs-PK-v1.pem OUT/PK.auth
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec uefi-auth.assemble -- KEK $K/certs/7735hs-KEK-v1.pem OUT/KEK.p7 $K/certs/7735hs-PK-v1.pem OUT/KEK.auth
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec uefi-auth.assemble -- db $K/certs/7735hs-db-v1.pem OUT/db.p7 $K/certs/7735hs-KEK-v1.pem OUT/db.auth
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

## Signed with db v1 here

| Date | Subject | Unsigned SHA-256 | Signed SHA-256 | Approval |
| --- | --- | --- | --- | --- |
| 2026-12-07 | fleet installer UKI (`installer-fleet.efi`, gad `awai-4316-fleet`) | `fc68accc…4250` | `70a468f7…62ee` | owner, 1Password prompt |
| 2026-12-07 | db v2 append UKI (`append-db-v2`), for #2 which trusted only db v1 | `0f9cc1d8…` | `987148d0…` | owner, 1Password prompt |

The signed installer booted on 7735HS #2 with Secure Boot enforced. It rewrote the disk with the V4 factory image and
read the result back (2026-12-07 04:18–04:22Z). GBL then passed AVB. This was needed because GBL tries an Android slot
that has not been marked successful at most three times (`avb-platform.c`). After that it refuses to boot
(`UnificationError(InvalidInput)`), and only a reinstall resets the slot state.

## db v1 exposure and db v2 (2026-12-07)

While diagnosing a failed signing, an agent ran `op document get` for db v1 by hand and part of the private key
reached its session log. db v1 is treated as compromised. Never read a key document outside the signer's pipe.

- db v2 was generated with `gen-db-key.py v2` (owner approval in 1Password). The key never left 1Password and the
  process memory.
- `product-v2/db-append.auth` and `product-v2/dbx-append-db-v1.auth` were built with `uefi-auth.py` and signed by
  KEK v1 (`sign-request.py KEK`, owner approval).
- OVMF on gad (`vm-append.sh`, now fleet-ops `vm-uefi-keys-test scenario=append`; product PK/KEK/db v1 in User Mode). A v2-signed EFI is refused before the append.
  After the db append it starts, and a v1-signed EFI (factory V4 GBL) still starts. After the dbx append the
  v1-signed EFI is refused (Access Denied) and the v2-signed EFI still starts.
- Order on a unit: append db v2, re-sign and install everything it boots with db v2, and only then append dbx
  (revoking db v1 makes every v1-signed EFI, including the factory V4 GBL, refuse to load).
- A unit that trusts only db v1 needs the append UKI signed by db v1, or the append done in the firmware setup.

## Signed with db v2 here

| Date | Subject | Unsigned SHA-256 | Signed SHA-256 | Approval |
| --- | --- | --- | --- | --- |
| 2026-12-07 | TPM inventory v3 (`Awai-7735HS-TPM-Inventory-v3`) | `571ac334…0809` | `69d8df0a…5109` | owner, 1Password prompt |
| 2026-12-07 | TPM inventory v3 for unit 7735hs-609d34 (#2) | `3a4bab02…` | `69d40ad1…` | owner, 1Password prompt |
| 2026-12-07 | migration GBL `Awai-7735HS-609d34-GBL-V4mig` (Authenticode `518b4172…`) | `0f5fbe8b…2d6a` | `224dec9b…5b34` | owner, 1Password prompt |
| 2026-12-07 | `Awai-7735HS-609d34-Recovery-v13` | `12ad5f29…bc2f` | `71558e5a…cf7c` | owner, 1Password prompt |
| 2026-12-07 | `Awai-7735HS-609d34-Dbx-V4` append UKI | `289a5e44…d0b` | `527acfc9…5398` | owner, 1Password prompt |
| 2026-12-07 | `Awai-7735HS-609d34-ESP-Recovery` (embeds the signed GBL `224dec9b…`) | `2dade734…e952` | `4e1d58c9…4f6b` | owner, 1Password prompt (second request; first not returned) |
| 2026-12-07 | fresh-TPM fleet GBL `Awai-7735HS-GBL-V4p-v2key` (V4 TPM profile = `7735hs-shipment-1.factory-v4.c`, v2 AVB key), for the RC factory image | `adf5094b…288a` | `fa58f262…2645` | owner, 1Password prompt |
| 2026-12-07 | RC fleet installer UKI `installer-fleet-rc.efi` (`7735hs-fleet-1.autorun.sh` for RC 1796450117) | `4ff68bc8…fc8c` | `fc5651ce…f331` | owner, 1Password prompt |
| 2026-12-07 | RC fleet installer UKI, restarts itself 60 s after any stop (served as `installer-fleet-rc.efi`) | `18b7e3c7…c4c6` | `fcaed594…5d24` | owner, 1Password prompt |
| 2026-12-19 | userdata relocate installer UKI `installer-relocate-userdata.efi` (AWAI-4332; autorun `cf3f3d6f…`, moves or, on the fleet server's approval, rolls back p13) | `c19908eb…cc89` | `00ff3eaf…120a` | owner, 1Password prompt (item 1329) |

## Recovery chain for 7735hs-609d34 (#2), VM rehearsal (2026-12-07)

#2 is unit 7735hs-609d34 (SMBIOS `C918AE26-AFDD-61FE-9693-0C47A9609D34`, NVMe `eui.541d61c0310e2930`). Its TPM
holds NV 0x01500024/25 created by the V4 GBL (policy `f5fdb150…61bc`, read on the unit by inventory v3). Any other
GBL must migrate those indexes, and the migration GBL requires the V4 Authenticode hash `234f9573…5e69` in dbx.

Order on the unit, every EFI signed with db v2:

1. `Awai-7735HS-609d34-Dbx-V4` (append UKI, fleet-ops `build-uefi-keys-uki mode=append` with `dbxNeedle=…/v4-hash.bin` and `dbxAuth=…/production-dbx.auth`, then [`build-append-uki.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/pc-ab-device/uefi-keys/build-append-uki.sh)): appends
   the KEK-v1-signed `production-dbx.auth` (`a7b1bc4f…`, APPEND_WRITE; revokes `234f9573…` and `2010dafe…`) and checks
   that dbx then contains the V4 hash. After this V4 no longer starts.
2. ESP recovery (`build-esp-recovery.py`, EUI `541d61c0310e2930`, ESP `622834EC-24EA-4836-8754-89340ED29701`,
   predecessor `234f9573…`): refuses unless the hash is in dbx; after R writes the signed migration GBL
   (`v4mig-609d34`, source 24/25 + `f5fdb150…`, enrolled 28/29, v2 AVB key) to `AWAI-NVME-V4.EFI` and `BOOTX64.EFI`
   and reads both back. It embeds the signed GBL, so it is built after the GBL is signed.
3. `Awai-7735HS-609d34-Recovery-v13`: Recovery v12 with the identity check set to this unit and its asset server on
   10.10.10.22:8779. Writes RC 1796450117 (v2 AVB) and reads every partition back.
4. Restart from the NVMe: the migration GBL migrates 24/25 to 28/29 and boots.

`vm-chain-609d34.sh` runs all of it on one VM and one swtpm (product PK/KEK/db v1 plus a VM key standing in for
db v2, the unit's SMBIOS UUID and EUI, a 256060514304-byte disk). Result (run `vm-chain-609d34.Ihbmkp` on gad):
V4 commissions and boots green; inventory reads the VM policy; the ESP recovery refuses before the dbx append;
the real `production-dbx.auth` appends and reads back; V4 is then refused (Access Denied); the ESP recovery
writes and verifies the GBL; Recovery v13 reads back `NVME_RELEASE_1796450117_READBACK_VERIFIED`; the next boot
prints `AWAI_EFI_TPM_NV_MIGRATED`, AVB green and the kernel handoff, and the boot after that is green again.
Recovery v13 alone also stopped before any write with the wrong SMBIOS UUID and with a wwid it does not accept.

What the VM run does not cover: the VM migration GBL carries the VM policy digest instead of `f5fdb150…`; the
VM recovery accepts the QEMU wwid instead of the EUI; the unit commissioned V4 under db v1 alone; PXE, the real
firmware and the real TPM are not exercised. In the VM, the second NVMe start of V4 panicked
with `AWAI_EFI_REFUSED=SLOT_STORAGE`; the chain does not depend on V4 starting again, and the cause is unknown.

### On the unit (2026-12-07 08:29–08:45Z)

The chain ran on #2 over PXE from gad, driven through the GLKVM console:

- Dbx-V4: `appended-dbx`, dbx 0 → 152 bytes.
- The firmware then refused the disk entries ("Secure Boot Violation") and opened Setup. The next boots used
  Setup › Save & Exit › Boot Override › PXE IPv4, a one-time override that saves nothing.
- ESP recovery: `AWAI_ESP_RECOVERY_VERIFIED` after R. Leave it with Esc, not Enter; Enter restarts into the new GBL
  before Recovery v13 has run.
- A second override PXE in the same firmware session reuses the cached boot filename and size without a new DHCP
  request, so it cannot pick up a newly armed tag. "Discard Changes and Reset" gives a fresh PXE (PXE is before the disk).
- Recovery v13: `NVME_RELEASE_1796450117_READBACK_VERIFIED`.
- First boot from the disk: `AWAI_EFI_TPM_NV_MIGRATED`, AVB green, kernel, Android setup wizard. Second boot
  (Ctrl-Alt-Del): AVB green, kernel, setup wizard. No TPM clear was needed.

Not yet done: an inventory read of NV 28/29, and the db v1 revocation (`product-v2/dbx-append-db-v1.auth`).

## RC factory image (2026-12-07)

Owner decision 2026-12-07: RC 1796450117 is the 7735HS factory image, in place of factory V4 1796368467.
Fleet-ops `compose-rc-factory` ([`../osdk/README.md`](../osdk/README.md); replaces [`compose-rc-factory.sh`](https://github.com/network-awai/awai-os/blob/e73d317ad071e94b0190bec1f328483884d06c90/android/desktop/pc-ab-device/compose-rc-factory.sh), AWAI-4377) builds it on gad:

- It starts from the factory V4 raw (same GPT, disk GUID `DE8E770F-…`).
- It writes what Recovery v12/v13 writes on a unit, at the same offsets: super, vendor_boot_a/b, vbmeta_a/b, a zeroed misc, factory metadata and userdata, and the boot-state seed.
- It puts the db-v2-signed fresh-TPM GBL `fa58f262…` on the ESP as `BOOTX64.EFI` and `AWAI-NVME-V4.EFI`.
- Every input is checked against its pinned SHA-256, and every written partition is read back.

| Output | SHA-256 |
| --- | --- |
| `Awai-7735HS-1796450117-Factory-RC.raw` (34359738368 bytes) | `912fcca0d1be07738e9d46d65f0c41f74520b7178b97f4b37492abfb7fdde221` |
| `Awai-7735HS-1796450117-Factory-RC.raw.zst` (1383009301 bytes) | `da85ce32e7e07093dfc92be9e916a8a3b73f1020fb329804a1c0894fac0bc158` |

The first build stopped at the super read-back, which was correct. `dd conv=sparse` skips zero blocks, so it had
left V4 bytes under the RC super. The script now writes without `sparse`. The earlier VM rehearsal disk of
`vm-v4p-rc.sh` (gad `awai-4316-uefi-enroll/src`) was built the same way, so it held V4 bytes under the RC super.

`../vm-rc-factory.sh`, now fleet-ops `vm-boot-test` with `cert` and `sequence=disk disk` (OVMF with Secure Boot enforced, a fresh swtpm, VM-only PK/KEK, two boots):

- **db = `certs/7735hs-db-v2.pem`** (run `vm-v2.hwVXQ4`):
  - First boot: `AWAI_EFI_TPM2_NV=COMMISSIONED`, AVB green (`unlocked: false`), kernel handoff.
  - Second boot: AVB green and kernel handoff again.
- **db = `certs/7735hs-db-v1.pem` only, the negative control** (run `vm-neg-v1.URMFe1`): OVMF refuses the disk's
  GBL on both boots with `Access Denied`.

`devices/fleets/7735hs-fleet-1.json` now names this image. The RC fleet installer is `installer-fleet-rc.efi`
(signed with db v2, `fc5651ce…`); its `/autorun.sh` is the regenerated golden.

New units take this path:
1. In Setup Mode, the product-v1 enrollment UKI writes PK, KEK and db v1.
2. The db v2 append UKI (`987148d0…`, signed with db v1) adds db v2.
3. The RC fleet installer writes the image.

Under the owner's standing approval (2026-12-07), a unit listed in the fleet JSON and `pxe.hosts` needs no approval
for each enrollment or installer write. Signing with a product key still asks in 1Password every time. db v1 is
not revoked on these units yet; that stays the owner gate for the whole fleet.
