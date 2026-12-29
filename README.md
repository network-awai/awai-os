# Awai OS

Awai OS is the operating system of the Awai network for phones and desktop PCs.
It is built on Android AOSP. The current release is **Awai OS Meiji**
([`release.json`](release.json)).

- [Platform decision](docs/otehon/aosp-platform-decision-20261117.md): what AOSP
  owns, what Awai adds, and the gates before a production release.
- [Android implementation](android/README.md): Awai Home, Itonami Store and
  Yotei, first-run setup, and the [desktop PC architecture](android/desktop/aosp-architecture.md).
- [Shared setup design](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=241-3)
  in Figma, and the [UI design rules](docs/design/interface-principles.md).
- [7735HS 工厂安装指南（简体中文）](android/desktop/pc-ab-device/factory-setup.zh-CN.md)

## Quiet by design (静けさ)

Awai OS, the Awai network and Murakumo share one product principle: quiet.

- **Encrypted end to end.** Private messages, mail, private posts and files are
  encrypted on the sending device and decrypted only on the recipient's devices.
- **No advertising, no ad tracking.** The OS and its default apps show no ads,
  carry no advertising identifier and do not profile use to sell attention.
  Google Play services are not required.
- **Not identifiable to other people.** Other members see a pseudonym, and peers
  do not learn the home IP address. Accepted actions stay traceable to a
  verified responsible party through a bounded case process; this is not
  anonymity without responsibility.
- **Decentralized.** Apps run on the device with local state, Murakumo inference
  is local by default, and each external operation asks for consent first.

These are directions with evidence gates, not released guarantees. The
[public roadmap](https://awai.network/network/roadmap/#quiet-by-design-静けさ)
lists the current position and the open gates for each point.

## Status

As of 2026-12-29:

- **7735HS desktop PC.** Awai OS is built from source as a `user` build and signed
  with Awai release keys. Build 1796450147 is the newest one that passes every
  [ship criterion](android/desktop/pc-ab-device/osdk/ship-os-7735hs.json): it is
  installed on a test unit, starts under verified boot and keeps user data over
  an OTA. Signed A/B OTA updates are served to installed units, up to that build.
  The GitHub releases are still marked pre-release, and there is no general
  public release.
- **Phones, other PCs and arm64.** No signed Awai OS image is released. There,
  Awai OS runs as Android apps and system overlays on test devices, and as VM and
  live images.

Every target has to pass the same [common criteria](android/desktop/pc-ab-device/osdk/ship-common.json).
A release that covers several targets has one tag and one [release record](releases/README.md),
and can be published only when each of its targets passes. The
[platform decision](docs/otehon/aosp-platform-decision-20261117.md) lists the other gates.

## Repository layout

| Path | Contents |
| --- | --- |
| [`android/`](android) | Awai OS on Android: Home, Store, setup, SystemUI overlays, desktop PC work |
| [`apps/`](apps) | Existing in-tree integrations and pointers to independent app repositories |
| [`dapps/`](dapps) | Otehon dapps: D1, reward loop, Saifu, Sanka, Wellbecoming |
| [`otehon/`](otehon) | Itonami shell UI shared with Android, and Otehon fleet sources (Meiji, Bot fleet, Soshiki, storage) |
| [`packages/`](packages) | Shared Awai inference and shell packages |
| [`store/`](store), [`distribution/`](distribution) | Signed app catalog and its distribution Worker |
| [`deploy/awai-link`](deploy/awai-link) | awai.link account-link relay |
| [`ci/`](ci), [`scripts/`](scripts), [`tests/`](tests) | Checks and operator tools |
| [`releases/`](releases) | Release records: targets, artifacts and criteria results of each common release |
| [`docs/`](docs) | Decisions, design and dated evidence |
| [`archive/`](archive) | Deprecated material kept for history |

## Boot, build and test

**[Booting Awai OS on Android](android/BOOT.md)** lists every way to run Awai OS
today (emulator, PC LAN Live, PC NVMe persistence, phone) and what is still
missing for a real Awai OS image. Android builds, emulator and device checks are
described in [android/README.md](android/README.md) and [android/test/README.md](android/test/README.md).
Independent app repositories own their source, build, tests and releases. See
[app ownership](docs/app-ownership.md) for the active split. Source, VM, device and
release evidence are recorded separately; a passing build is not a released
device image.

## Deprecated

The NixOS desktop install route and Otehon NixOS profiles, the Murakumo NixOS
installer, the native NixOS preview and the old Awai Node setup are deprecated. They are kept in
[`archive/nixos/`](archive/nixos/README.md) for history and are not an Awai OS
install path. Device cleanup of the old NixOS installation follows the
[deprecation runbook](docs/otehon/nixos-route-deprecation-20261117.md).

## For agents

See [AGENTS.md](AGENTS.md).

## License

[Apache License 2.0](LICENSE).
