# AWAI-4683 / AWAI-4412 RC `1796450149` Build & QA Evidence (2026-12-29)

Pre-pilot production build, AVB/OTA delegated signing (zero interactive 1Password prompts), factory composition, QEMU verification, and disposable Cuttlefish QA for `RC 1796450149` (`orca:item:1550#e31437`, Option A approved). Stops strictly before `release-2026-12` Ed25519 manifest signing and any `ota.awai.network` pilot feed deployment; `customer` OTA feed remains untouched.

## Key Artifacts (`gad` build workspace)

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `tf-1796450149.zip` | `3,469,416,559` | `d036a7e3c716f42f24037d4316c3d33327b1ec4d34ddf08d073783b0271527e4` |
| `product-vbmeta-1796450149.img` | `8,192` | `1a2d8fa0a51b64a185210a3968585a576947a01788a7b9c561edc49ede3fce30` |
| `super-1796450149.raw.zst` | `1,365,074,085` | `16bb147ea17f96efb60530155f4b0046c0f71d2092b458444451df45f775a765` |
| `Awai-7735HS-1796450149-Factory-RC.raw.zst` | `1,455,658,677` | `89eb74776c2b664a7db887ad6a54c088237d205c2b6f6ae7b778c097fb07aa40` |
| `ota-1796450149-inc148.zip` | `17,476,841` | `c2e8fa7574e309dadb02e51cdf38f9bd1e997547ea1e9b5e6425cf809940d9b6` |
| `ota-1796450149-inc147.zip` | `66,099,813` | `d1ff84ed9984d58a490f844267dce2a69fbfc6b454131ab3ea54f8aaf204c120` |

- `ota-1796450149-full.zip`: payload digests signed (`#149–#150`), `unsigned.zip` (`1,320,090,546 B`) staged on `gad`. Whole-file signing and release upload are deferred until a direct LAN (non-DERP) link is available; `pilot` offers only `inc147` and `inc148`.
- Delegated signing ledger lines: `#140` `Launcher3QuickStep` (`releasekey-apk` `614bd915…`), `#141` `LineageSettingsProvider` (`platform-apk` `f4387023…`, enabled by PR `#1511`), `#142` production `vbmeta` `1796450149` (`avb-release`), `#143–#145` `inc148` (`ota-release`), `#146–#148` `inc147` (`ota-release`), `#149–#150` `full` payload digests (`ota-release`).
- Both `inc148` and `inc147` passed `updater-feed.py verify-ota --require-streaming` (`payloadVerified: true`, `streamingVerified: true`, cert `7e0b9ffd7f423b8967ceadd810fdcd85c8ff908e25c23d1c7a6663667f946327`).
- Staging `sourceRepairs: [true, true]` passed with NO `acceptMissingRepairs=yes` override.

## Verification Summary

- **AVB**: 7/7 partitions verified GREEN via `avbtool verify_image --follow_chain_partitions` (`rollbackIndex=5`).
- **`image-apk-inventory.20261229062139`**: 103 APKs scanned; 15/15 key APKs matched exact SHA-256, `versionCode`, and signer (`signatureVerified: true`, `debuggable: false`); `AudioFX` absent; `Store v20` has zero `AutoUpdateJob` services in `AndroidManifest.xml`; `LineageSettingsProvider` `#1475` (`trust_interface_hinted`) and `Launcher3QuickStep` `#1483`/`#1412` (`ItonamiTaskbar`, `overlapsRailFreeform`) dex markers present.
- **QEMU (4/4 PASS)**:
  - `fac149disk` (`op-2026-12-29-e18c7c0f`): unmodified `Awai-7735HS-1796450149-Factory-RC.raw` `AWAI_EFI_TPM2_NV=COMMISSIONED`, `AWAI_EFI_BOOT_PROVIDERS=REGISTERED`, `AVB green`; 32 GiB raw removed afterward.
  - `gate149prod` (`op-2026-12-29-64bf2fab`, `BootObservation` `op-2026-12-29-64bf2fab.boot1`): `tf-1796450149.zip` `AVB green`, `BOOT_COMPLETED=yes` (`223s`), `UPDATER_PERIODIC_SCHEDULED=yes` (`7d`).
  - `upg147to149` (`op-2026-12-29-4b99033c`): `147` (`219s` green) -> `149` (`111s` green), `UPDATER_PERIODIC_SCHEDULED=yes`.
  - `upg148to149` (`op-2026-12-29-d4fc6689`): `148` (`214s` green) -> `149` (`113s` green), `UPDATER_PERIODIC_SCHEDULED=yes`.
- **Cuttlefish `instance 9`** (`cuttlefish-rc149-qa.20261229064107`, PRs `#1512` & `#1513`, `/dev/shm` clean, `cf-dev-149` cleaned):
  - `LineageSettingsProvider` `#1475`: `trust_interface_hinted` `value=1`, zero `"Say hello to Trust"` welcome notification on fresh DB boot.
  - Production-signed `Store v20` (`dc587534…`, signer `424f814d…`, NOT re-signed): `Yotei` visible JA/EN, `Torihiki` absent, `revision 20` valid until `2027-01-24`, auto-update toggle hidden on Updates screen in JA/EN (zero crashes), recovery dialog (`カタログの取得を確認`) opens naming `catalog-envelope.json`. Clock expiry itself was not re-triggered here because `lineage_cf_phone_x86_64` kept `adbd` at `rootUid=2000` (clock-expiry recovery was separately verified in PR `#1508` on rootable AOSP 17).
  - `Launcher3QuickStep` (`#1483`/`#554`/`#1412`) with `AwaiHome v26` as active `HOME` role: `Gallery` launched from taskbar, `Files` (`com.android.documentsui`) and `Settings` (`com.android.settings`) launched from All Apps drawer (`アプリのリスト`) with zero silent return.
  - RC 147 Bugs #1–#4: `itonami`/`murakumo` offline (`INTERNET=false`), `LOCAL_INFERENCE granted=true` for `itonami`/`murakumoNet`, `Murakumo` & `MurakumoNet` launch cleanly, `AwaiHome v26` shows `ステップ 1 / 2` (no 9-step repeat), `Burauza b48451c2…` cold `ACTION_VIEW` opens `auth.awai.network/sign-in` (not empty history), `Kagitaba` primary, `shell` (`uid=2000`) refused on protected providers and `InferenceRequestActivity`.
  - Crash log: zero app crashes (1 `FATAL EXCEPTION: UiAutomation` `Bad file descriptor` during `uiautomator dump` race; `rc149-qa-01` had 0 lines).
