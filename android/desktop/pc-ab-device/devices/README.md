# Device files (`awai.pc.device.v1`)

One JSON file per physical PC that Awai OS is installed on (AWAI-4313). The 7735HS is the main
product; other units (the lab 6600H, future models) differ in disk, firmware and keys, so the
per-unit values live here instead of in hand-edited copies.

| Field | Meaning |
|---|---|
| `deviceId` | Same as the file name. |
| `model` | CPU, BIOS, NVMe model, LAN MAC as read from the unit. `unknown` when not read. |
| `identity` | SMBIOS UUID, NVMe EUIs, disk size: what an installer or recovery tool must check before writing. |
| `gpt` | The disk GUID and every partition (name, first LBA, sectors, unique GUID, type GUID). |
| `uefiKeys` | Which UEFI db the unit trusts: `product`, `lab`, or `undecided`. |
| `efiProfiles` | Named GBL EFI backend profiles for this unit (see below). |
| `status` | One line about the unit's state. |

## EFI backend profile

`gen-efi-profile.py DEVICE.json PROFILE > linked-backend-profile.c` writes the GBL backend profile.
The disk GUID and the `persist` / `awai_boot_state` identities come from `gpt`; a profile entry gives:

- `enrolled`: `rootIndex`, `verityIndex`, `minimumRootValue`, optional `defineFactoryIndexes`
  (factory commissioning of the TPM NV indexes).
- `factoryEnvironmentFile`: the GRUB environment written at commissioning (padded to 1024 bytes).
- `migration`: `rootIndex`, `verityIndex`, `policyDigest`, `revokedImageSha256` of the source indexes.
- `comment`: the comment line at the top of the file.

`golden/DEVICE.PROFILE.c` holds the reviewed output for every profile. `test_gen_efi_profile.py`
checks that each one regenerates byte for byte, so a changed device value shows up as a golden diff.
The robotnix flake builds the same profiles as Nix packages and runs the same comparison as the check
`efi-profiles-golden` (see `../../mainline-generic/README.md`, section "Robotnix").

The generator writes source only. It signs nothing and reads no key; signing and key enrollment
stay owner-approved steps.

## Adding a unit

1. Read the unit's identity and GPT (`sgdisk -p`, `sgdisk -i N` per partition, SMBIOS, NVMe EUI).
2. Write `devices/<id>.json`; leave values you could not read as `unknown` or `null`.
3. Generate each profile into `golden/`, review the diff, and run the test.
