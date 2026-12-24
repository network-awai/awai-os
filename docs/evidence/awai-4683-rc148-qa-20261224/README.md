# AWAI-4683 / AWAI-4593 RC `1796450148` Build & QA Evidence (2026-12-24)

Pre-pilot production build, AVB/OTA delegated signing (zero interactive 1Password prompts), factory composition, QEMU verification, and disposable Cuttlefish 4-bug QA for `RC 1796450148`. Stops strictly before `release-2026-12` Ed25519 manifest signing and any `ota.awai.network` pilot/customer feed deployment.

## Key Artifacts (`gad`)

| Artifact | Path | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `tf-1796450148.zip` | `scratch/awai-148/tf-1796450148.zip` | `3,506,824,468` | `2b17d79b33f59f4680d2becb4ee41587a5ed9fbfded91404425e24c833821c8c` |
| `product-vbmeta-1796450148.img` | `scratch/awai-148/product-vbmeta-1796450148.img` | `8,192` | `27189b5519ed58690fd4770cb629e4d0d1f1c9a0ce1a652ca3107f9010b16488` |
| `super-1796450148.raw.zst` | `awai-4683-rc148-factory/super-1796450148.raw.zst` | — | `520adbf4372a65959268476fd355c32097e545bf0ac6091bce01f3e8e7c9af18` |
| `Awai-7735HS-1796450148-Factory-RC.raw.zst` | `awai-4683-rc148-factory/Awai-7735HS-1796450148-Factory-RC.raw.zst` | `1,472,898,609` | `f414a962a2120418eddc0f8ed4904c42398ce91196aa99b555508ad501c081af` |
| `ota-1796450148-full.zip` | `scratch/awai-148/ota-1796450148-full.zip` | `1,336,791,278` | `f28abec41208e738daee43927e22a43956ef1b29d1ad486edd6e2fddd1f57ae9` |
| `ota-1796450148-inc147.zip` | `scratch/awai-148/ota-1796450148-inc147.zip` | `61,374,718` | `5161acfedefd398f6a5e1aab0672ada4dc68a55e6fc571a0042b7eeabb8160ea` |

- `AwaiStandardBurauza-v1000-signed.apk`: `b48451c2ed8a645007763a8a273bd7fab209ff45d2aeddd7cd975f46ae584a5f` (`network-awai/app-burauza#19` `PendingBrowse.kt` cold-start fix; supersedes `172f159f…` and `fa546612…`).
- `AwaiStandardItonamiStore`: retained at `v18` (`23dd1e7d…`); `Store v19` remains out of this build pending sibling QA/signing.
- Delegated signing ledger lines: `#130` `DocumentsUI v37`, `#131` `LineageSetupWizard v5`, `#132` rehearsal `vbmeta-image` `1796450908`, `#133` production `vbmeta` `1796450148`, `#134–#136` full OTA `ota-release`, `#137–#139` incremental `147 -> 148` OTA `ota-release`.
- Both OTAs passed `updater-feed.py verify-ota --require-streaming` (`payloadVerified: true`, `streamingVerified: true`, cert `7e0b9ffd7f423b8967ceadd810fdcd85c8ff908e25c23d1c7a6663667f946327`).

## Verification Summary

- **AVB**: 7/7 partitions verified GREEN via `avbtool verify_image --follow_chain_partitions` (`rollbackIndex=5`).
- **`image-apk-inventory` (`rc148-inventory-02`)**: 13/13 key APKs matched exact SHA-256, versionCode, and signer (`signatureVerified: true`, `debuggable: false`); 23 Awai RROs (`22` classical kamon + `AwaiFrameworkDefaultsOverlay`); `AudioFX` absent; `DocumentsUI/oat` removed.
- **QEMU**:
  - `rc148-reh-qemu-fresh-02` (`op-2026-12-24-5d0efa33`): `1796450908` `AWAI_EFI_TPM2_NV=COMMISSIONED`, `AVB green`, `BOOT_COMPLETED=yes` (`226s`).
  - `rc148-reh-qemu-upg147-01` (`op-2026-12-24-cb8af311`): `147 -> 1796450908` `AVB green`, `BOOT_COMPLETED=yes` (`223s` -> `228s`); identical `platform-apk` signer `f4387023…` on `DocumentsUI` across `147 -> 148`.
  - `fac148disk` (`op-2026-12-24-2fe343bb`): unmodified `Awai-7735HS-1796450148-Factory-RC.raw` `AWAI_EFI_TPM2_NV=COMMISSIONED`, `AVB green`, kernel handoff clean; raw removed after check (`89G` free on `/`).
  - `gate148prod` (`op-2026-12-24-2106367d`): `tf-1796450148.zip` `AWAI_EFI_TPM2_NV=COMMISSIONED`, `AVB green`, `BOOT_COMPLETED=yes` (`174s`), `UPDATER_PERIODIC_SCHEDULED=yes` (`7d`), `UPDATER_HANDLED_BOOT=1`, `KagitabaCredentialProviderService`.
- **Cuttlefish `instance 9`** (`rc148-cf-ipc-09`, `rc148-cf-4bug-09`, `runtimeRemoved: true`, `/dev/shm` clean):
  - Bug #1 IPC security: `itonami` & `murakumo` offline (`INTERNET=false`), `LOCAL_INFERENCE granted=true` for `itonami v1005` & `murakumoNet v1000`, unrooted shell refused (including `ManimaniReadinessProvider`), re-signed testkey denied (`AWAI-4685` `PR #1409` separately proved live `Qwen3-0.6B-Q8_0` inference on the same 6 APKs).
  - Bug #2: visually verified `Murakumo v1001` (`Get with Murakumo Net`, `Qwen3 · 0.6B Recommended`, `Disk 7.3 GiB free of 8 GiB`) and `MurakumoNet v1000` (`Download` for `0.6B`, `Doesn't fit` for `1.7B–30B-A3B`).
  - Bug #3: visually verified `AwaiHome v26` `Step 1 of 2` Option B (`Continue on this device` / `Set up later`, zero 9-step repeat).
  - Bug #4: visually verified patched `Burauza b48451c2…` cold `ACTION_VIEW https://auth.awai.network/sign-in` navigates to `https://auth.awai.network/sign-in` (`net::ERR_NAME_NOT_RESOLVED` only due to offline Cuttlefish; zero `履歴` overwrite, zero crash; `burauzaCrashDetected` was a false positive from `adbd` echoing the `grep` command string). `bug4BurauzaResolves: true`, `bug4KagitabaPrimary: true`.
- **Note**: `installer-fleet-rc147.efi` hardcodes `1796450147` hashes/URL, so PXE factory installs of RC 148 require a future `db-v2`-signed `installer-fleet-rc148.efi`. Pilot/customer OTA `147 -> 148` does not require a new installer EFI.
- **Pilot `7735hs-609cbf` read-only status**: `control-paths-available` `available: []`, `stale: ["wifi-adb", "comet-hid"]`, `unavailable: ["wired-adb", "comet-atx", "pxe"]`; `adb-mdns` `seen: false`; `10.10.10.98` ping unreachable.
