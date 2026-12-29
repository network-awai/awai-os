# Awai OS for an arm64 virtual machine (`vm-arm64`, AWAI-4098)

`lineage_virtio_arm64only`, built from the same pinned source as the 7735HS build, for QEMU on an Apple silicon Mac.
The target entry is in [`products.json`](../products.json) and its ship criteria in
[`ship-os-vm-arm64.json`](../pc-ab-device/osdk/ship-os-vm-arm64.json). Nothing is published for this target.

| Part | Where it comes from |
| --- | --- |
| Source | [`manifest/pinned-manifest.xml`](../manifest/README.md) and the two projects in [`manifest/vm-arm64.xml`](../manifest/vm-arm64.xml) |
| Shared patches | the 7735HS source patch profiles; `pc-ab-device-vm-arm64` leaves out PC drivers, firmware loading and labels |
| Apps | `stage-standard-apps.py --target vm-arm64`, the same app list with `arm64-v8a` APKs |
| arm64 parts | `stage-vm-arm64.py` in this directory |

## Order

Each step is an OSDK Action: validate, then execute.

1. `build-ops` `prepare-vm-arm64-source`: a private overlay on gad over the shared pinned checkout. It checks every
   project against `pinned-manifest.xml`, starts from unpatched projects and adds the two in `vm-arm64.xml`.
2. `fleet-ops` `apply-source-patches` with one ordered `profile` list: `graphics-mapper-labels`, `swcodec-seccomp`, `wifi-sta-overlay`,
   `pc-ab-device-vm-arm64`, `taskbar-default`, `itonami-launcher`, `setupwizard-welcome`, `agent-access`,
   `shipping-debug-lockdown`, `bootanimation` and `target-files`.
3. `build-ops` `stage-standard-apps-vm-arm64` with a lock of arm64 APKs.
4. `apply-source-patches` with the profile `vm-arm64`.
5. `build-ops` `unmount-vm-arm64-source`, then `source-build-overlay` with `lowerLayers=<root>/disk/upper`,
   `product=lineage_virtio_arm64only`, `variant=user`, a 10-digit `buildNumber` and
   `targets="target-files-package otatools diskimage-vda"`. It makes target-files and the system disk image (`vda`).
   User data is a second, empty disk (`vdb`).

## What `stage-vm-arm64.py` changes

- The product gets the standard apps, `AwaiAgentAccess`, the boot animation and the framework defaults overlay.
- AVB metadata and `vbmeta` slots, signed with the public AOSP test key until target-files are signed again.
- The device checks of the taskbar, the setup navigation page and the automatic Updater name this device.
- The Updater accepts a release manifest for the target `vm-arm64` only, so it refuses a PC update.

## Run it on a Mac

`build-ops` `vm-arm64-run` runs [`vm.py`](vm.py): `start`, `do` (taps, keys, screenshots), `status`, `stop` and `cut`. QEMU
runs headless with HVF and UEFI, and only the Mac itself can reach the VM.

## Limits

GRUB does not verify AVB, and the VM reports `orange`. The metadata is not a verified boot.
