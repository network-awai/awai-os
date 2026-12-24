# Device files (`awai.pc.device.v1`)

One JSON file per physical PC that Awai OS is installed on (AWAI-4313). The 7735HS is the main
product; other units (the lab 6600H, future models) differ in disk, firmware and keys, so the
per-unit values live here instead of in hand-edited copies.

| Field | Meaning |
|---|---|
| `deviceId` | Same as the file name. |
| `model` | CPU, BIOS, NVMe model, LAN MAC as read from the unit; `product` and `abi` for the OSDK record. `unknown` when not read. |
| `identity` | SMBIOS UUID, NVMe EUIs, disk size: what an installer or recovery tool must check before writing. |
| `gpt` | The disk GUID and every partition (name, first LBA, sectors, unique GUID, type GUID). |
| `uefiKeys` | Which UEFI db the unit trusts: `product`, `lab`, or `undecided`. |
| `efiProfiles` | Named GBL EFI backend profiles for this unit (see below). |
| `installers` | Named factory LAN installers for this unit (see below). Optional. |
| `recovery` | `miscScript`: the misc-only Recovery script written for this unit. `espPreserving`: the ESP digest, TPM indexes and partitions that Recovery must keep. Optional. |
| `status` | One line about the unit's state. |

## EFI backend profile

The `gen-efi-profile` Action (`build-ops.mts`, params `device`, `profile`, `out`; implementation `gen-efi-profile.py`) writes the GBL backend profile.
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

## Factory LAN installer

The `gen-installer-autorun` Action (`--param mode=device --param input=DEVICE.json --param installer=NAME --param out=...`;
implementation `gen-installer-autorun.py`) writes the `/autorun.sh` that the factory
installer UKI's initrd runs. It checks the unit's SMBIOS UUID, NVMe EUI and disk size (when known) and its
LAN MAC, writes only to a blank disk or one that already carries the unit's disk GUID, fetches the pinned
image, checks both SHA-256 values, reads the disk back, and sets the unit's disk GUID when it differs from
the image's. An installer entry gives:

- `banner`: the first line on the screen.
- `image`: `url`, `diskGuid` (the GUID inside the image), `zstSha256`, `rawSha256`, `rawBytes`.
- `lan`: `address` (CIDR) taken on the NIC with `model.lanMac` after a duplicate-address probe.
- `reportServer`: optional; progress goes there as `GET /report/<step>`.
- `notes`: optional lines printed at the end; `rebootAfterSeconds`: optional reboot.

`golden/DEVICE.INSTALLER.autorun.sh` holds the reviewed output; `test_gen_installer_autorun.py` checks it
regenerates byte for byte. Building the UKI (replacing its `.initrd`) is outside this generator.

## Recovery and the OSDK record

`osdk/device-profile.mts` derives the rest from the same files:

- `lab/misc-recovery/clear-misc.sh`, for the unit whose file has `recovery.miscScript`;
- the target of `osdk/esp-preserving-recovery.mts`, from `recovery.espPreserving`;
- `deviceId`, `unitId`, `model`, `abi` and `wiredMac` of every Device in `osdk/device-ops.json`
  (`model.product`, `model.abi` and `model.lanMac` here).

After changing a device file run `node device-profile.mts --write` in `osdk/`. CI runs the same comparison
(`device-profile.test.mts`) and also checks the partition numbers typed into the host programs. A file whose
SMBIOS UUID, NVMe EUI or disk size is not known gives no tool that writes to a disk.

## Adding a unit

A fleet unit of a model that already has a device file (AWAI-4316):

1. Run `probe-unit.sh > <id>.probe.json` on the unit (any Linux live or installer environment). It only
   reads sysfs, `/proc/cpuinfo` and `sgdisk -p`.
2. Run the `gen-device-json` Action (`osdk/build-ops.mts validate --action gen-device-json --param probe=<abs path>/<id>.probe.json
   --param id=<id> --param reference=android/desktop/pc-ab-device/devices/<same-model>.json
   --param installerFrom=android/desktop/pc-ab-device/devices/<device>.json:<installer> --param lan=10.10.10.N/24
   --param out=android/desktop/pc-ab-device/devices/<id>.json`, then `execute` with the receipt). `gen-device-json.py` is its implementation.
   The unit takes the reference's partition table and disk GUID (one EFI for the fleet), its own identity
   from the probe, and `uefiKeys: undecided`. The script refuses another CPU, a small disk, a sector size
   other than 512, zero or several wired NICs, the reference unit itself, and a reused LAN address.
3. Render the installer into `golden/` with the `gen-installer-autorun` Action, review it, and run the tests.

A new model, or a unit whose layout differs:

1. Read the unit's identity and GPT (`sgdisk -p`, `sgdisk -i N` per partition, SMBIOS, NVMe EUI).
2. Write `devices/<id>.json`; leave values you could not read as `unknown` or `null`.
3. Generate each profile into `golden/` with the `gen-efi-profile` Action, review the diff, and run the test.

## Fleet installer (`awai.pc.fleet.v1`)

For a batch of identical units (AWAI-4316) one installer image serves every unit, so nothing is built per
unit. `devices/fleets/FLEET.json` gives the reference device, the image (`url`, `diskGuid`, both SHA-256,
`rawBytes`), the fleet server, the LAN pool handed to units, and a separate range of temporary probe
addresses. The `gen-installer-autorun` Action with `--param mode=fleet --param input=.../devices/fleets/FLEET.json` writes the one `/autorun.sh`
(golden in `fleets/golden/`); the UKI's initrd also needs `/bin/probe-unit.sh`.

On a unit the script takes a probe address (duplicate-checked), sends the probe to the fleet server
(`lab/fleet-server.py`), and receives `id=` and `address=` lines, which it checks against the LAN pool's
network. It never runs text from the server. It then writes the image only to a blank disk or one that
already carries the fleet disk GUID, verifies it and reads it back, as the per-unit script does. The
server keeps each unit's probe and generated device file for review.

