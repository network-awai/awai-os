# Home and Yotei with the generated OSDK types, run on Cuttlefish on gad (codex:awaios-polyglot-osdk-vm-verify, 2026-12-18)

This run checks the Java changes from #1198 and #1201 on a running Android 17 guest, not only in javac. The changes are
`HostActivity.launchable()`, `snapshot()` (device fields and agenda), `persistEvents`, `HomeObjects`,
`SetupPlatform.pcSnapshot` and the generated `network.awai.osdk.*` classes under `android/shared/src`.

## What ran

- Guest: the AWAI-4413 UI Cuttlefish on gad (bare-metal KVM, crosvm, gfxstream_guest_angle, 1920x1080, 160 dpi),
  `generic/aosp_cf_x86_64_only_phone/vsoc_x86_64_only:17/CP4A.261205.010/eng:userdebug/test-keys`. Nothing was flashed.
  The system image was not rebuilt: the changed code ships in the Home and Yotei APKs, which were installed on this guest.
  Image files (`/dev/shm/awai4413/img`, SHA-256): `super.img`
  f1c2e9effa30c829f24a0cf1eb2667ce1971318591cd339c7cc9b634bcf91f3e, `boot.img`
  2e30ee36b607199d6439a47b79d96e686be7fc2a04b7a0a5412be19a3a8248f6, `vendor_boot.img`
  a0ce40334aea0e9981eea15da62b5fd2e74f7db368f644c11419bf65d1dc1480, `init_boot.img`
  0d69f0572fea3552916005d43115e1ed3597eb9b3d1502abd063c4e9c52e6180, `vbmeta.img`
  cdc525ae4a8be5eb4a861120ad73cbf39a43f9674993f2c17f1afa902f1fa265.
- APKs, built with `android/build.py --version 1 --skip-cljs` (`--home-only` for Home; Yotei from the full build with
  `--in-repo-yotei`, which is the `yotei` mode `HostActivity` that owns `persistEvents`). Signer: development identity
  `2507930b…9b29`, the same as the APKs already on the guest.

  | build | commit | Home SHA-256 | Yotei SHA-256 |
  | --- | --- | --- | --- |
  | base (before #1198) | 13aaad13 | 99085ff80c3dbfb1a91add444326426b38ee3b0139ba0976ee7b8ad0ecc20559 | 43dd7e2299575b5bf1561333eb53948ff60a65295deb96d0acbeef08a3daff59 |
  | head (main) | 85a2adff | 17df1f8c36fc051073ebe56aa031c70dcaa26a72fb2f6c9ea3d75af5c527999e | c38efbb967cfb2701961eab0bc6b8bc3b5a7437e57c525fd5399eb9f7bb59418 |

- `vm-verify.mts` installs one build, calls the `AwaiHost` bridge in the page over WebView DevTools (`cdp-probe.mts`,
  forwarded on port 19333), reads Yotei's agenda provider with `content query`, and records `snapshot()`,
  `pcSetupSnapshot()`, the Home page text and logcat. It runs Home twice: with the agenda `persistEvents` wrote
  ("clean"), and with raw entries written to Yotei's prefs that `persistEvents` would refuse ("edge": empty id,
  `at: "not-a-time"`, no id, numeric id). `compare.mts` compares base and head and reads the head wire snapshot back
  through `engine.ts rowsFromSnapshot` and through the Java port (`PolyglotJavaCheck --home-rows`).
- The guest's egress was off during the run (`iptables`/`ip6tables -I OUTPUT 1 ! -o lo -j DROP`; adb is on vsock).
  Afterwards the original Home (8e03bec8…8f98) and Yotei (bb8f179d…c628) APKs, the empty agenda and the firewall were
  put back.

## Results (`compare.json`)

| check | result |
| --- | --- |
| HomeApp rows: same ids, labels and paused flags as base (16 apps; only Yotei's icon URL changes, since it was reinstalled) | pass |
| Home does not list itself | pass |
| HomeDevice fields and the rest of `snapshot()` equal base (only key order differs) | pass |
| `pcSetupSnapshot()` has the same fields and values as base (`locale` now follows `timeZone` in key order) | pass |
| engine.ts rows from the head wire snapshot equal the rows from the base snapshot (clean agenda) | pass |
| Java `HomeObjects.fromSnapshot` equals engine.ts `rowsFromSnapshot` on the captured head wire | pass |
| Home page text is the same on base and head with the clean agenda (clock aside); "Next event: Standup" | pass |
| `persistEvents` writes and reads back valid events | pass |
| `persistEvents` refuses a set with an empty event id; the store is unchanged (base stored it) | pass (documented change) |
| `persistEvents` refuses `at <= 0`, as base | pass |
| Edge agenda: entries with an invalid time or an empty id are dropped from the wire; ids are strings, `at` ISO UTC | pass (documented change) |
| logcat: no FATAL, ClassNotFound, NoClassDefFound or VerifyError, base or head | pass |
| "edge: Home resumed" | fail, not caused by the build: another session opened `network.itonami.kaisha` on the shared guest during the run. The bridge calls and page text still came from Home's WebView. |

With the edge agenda the base Home page is blank: the base bridge passed `at: "not-a-time"` through and the page's
`rowsFromSnapshot` throws `RangeError: Invalid time value`. Head drops that entry and Home renders.

The fleet install step with a null sender (host side, `lab/fleet-server.py`, not in the guest) leaves `sender` out as
documented, but its stepId hashed `"None"` where `fleet-ops.mts` hashes JSON `"null"`; the same PR fixes that.

## Not verified

- A screenshot of Home: the guest has a secure PIN keyguard (set by an earlier setup run, PIN not recorded), so the
  composed frame is the keyguard (`head/display-keyguard.png`, from Cuttlefish's own `cvd display screenshot`;
  `adb screencap` is black under gfxstream). Home's rendering is shown by its page text in `*/record.json`.
- A rebuilt system image with these APKs preinstalled, and the PC (7735HS) or QEMU release image.

## Observed, unchanged by #1198/#1201

Home's "Next event" takes the first future event in object order, not the earliest. The index fallback id (`"3"` for
the fourth entry without an id) can collide with a numeric id 3. engine.ts did the same before.
