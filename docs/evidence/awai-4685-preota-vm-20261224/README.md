# Pre-OTA Cuttlefish VM Verification (2026-12-24, AWAI-4685)

Parent issue: `AWAI-4683` (`item 1550`). Base commit: `e12cd6d4f331dd786e0222f56fffe7061f29b98d`.
Machine-readable run records, receipts, verdicts, and digests live in [runs.json](runs.json).
No private key material, tokens, or `store/site/` modifications are included.

## Environment & Isolation

- Host: `gad` bare-metal KVM, unused disposable Cuttlefish `baseInstanceNum=8` (`lineage_cf_phone_x86_64:17/CP2A.260605.016/eng.gad:userdebug/test-keys`).
- Active Cuttlefish instance 1 (`127.0.0.1:6520`, `/dev/shm/awai4413/run/awai-vm-os`) was not touched.
- Every run ran through the new OSDK Action `cuttlefish-preota-rc-qa` (`VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE`) in `android/desktop/pc-ab-device/osdk/build-ops.mts` and returned `runtimeRemoved: true` (instance 8 stopped and `/dev/shm` cleaned).
- Canonical APKs under `/Volumes/Extreme SSD/261201-development/awai-148-rc/` were read-only inputs and were not modified.

## Runs Summary

| Run | Mode | GPU | Validate Receipt | Outcome | Crashes (`all` / `app`) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `awai-4685-preota-1` | pre-fix Burauza `fa546612…` + testkey trio | `gfxstream_guest_angle` | `bf20e257fcb5eb6ecd9848cb17e131ae64fbbed3407a87791f9852ae209c6105` | `done` | `2` / n/a | Caught real cold-launch crash in pre-fix `AwaiStandardBurauza-v1000-signed.apk` (`fa546612…`); OOBE & Store v18/v19 screens checked |
| `awai-4685-preota-2` | pre-fix harness (`uid 0` assert) | `gfxstream_guest_angle` | `a59dc47c5f3b96718f8b75c16db41002af066b5bef7f096a24190e33d08e3e3c` | `failed` | n/a / n/a | Stopped on `expected uid 0 before Pass 3 GGUF staging, got 2000`; exposed Home `FLAG_SECURE` two-dialog confirm (`今回のみ` -> `からの生成`) |
| `awai-4685-preota-3` | testkey-resigned trio | `guest_swiftshader` | `6bbe084c007e2ca75fc029e73309702eb2cbd26ab4ba8634a21cf16e3c133e28` | `done` | non-zero / n/a | All Pass 1/2/3/5 verdicts `true`; Document Picker GGUF import verified; clock verdicts `false` (`uid 2000`) |
| `awai-4685-preota-4` | **all 6 production-signed RC 148 APKs** (`useSignedTrio: true`) | `guest_swiftshader` | `2393aafb5d61f5c8ae4f00868a0c981902b77d257e86b0cd742d8165efd93866` | `done` | **`0` / `0`** | `logcat-crash.txt` empty (0 bytes); all non-clock verdicts `true`; live `llama.cpp` inference confirmed |

## Results by Track

### 1. Immediate Post-Install `Murakumo` / `Manimani` / `MurakumoNet` (Run 4, Production-Signed)

- **Signer & permissions boundary**: `network.awai.murakumo` (`v1001`), `network.itonami.app` (`v1005`), and `network.awai.murakumo.net` (`v1000`) all share the `Murakumo IPC` signer `24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4`. `INTERNET` requested: `murakumo=false`, `itonami=false`, `murakumoNet=true`. `network.awai.permission.LOCAL_INFERENCE` is granted to `itonami` and `murakumoNet`.
- **Two-dialog consent & zero-GGUF path**: `Home` displays `営の Manimani に渡しますか？` (`今回のみ` / `やめる`), followed by `Murakumo` `Itonami からの生成` (`生成する` / `キャンセル`). Deny/back return `Murakumo で生成をキャンセルしました。`; approve with no `.gguf` fails gracefully with `端末にモデルが用意されていません。`.
- **Model import & live inference**: Imported `qwen3-0.6b-q8_0.gguf` (`639446688` B, SHA-256 `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031`) via Document Picker (`ggufGuestShaMatches: true`, `Q8_0 · 609.8 MiB · est. 1.1 GiB · imported`, `Load`, `Ready`, `Disk 6.1 GiB free of 8 GiB`). Sending `hello` from `AwaiHome` produced `こんにちは。` (`qwen3-0.6b-q8_0 · llama.cpp · 出力 2 トークン`).
- **Fail-closed untrusted downgrade & shell refusal**: Replacing `Itonami` with a testkey re-signed copy caused `Home` to downgrade to `端末内ガイド` / `端末内の操作のみ · 営の会話サービスは未接続`. All 5 unrooted `uid 2000` shell probes (`InferenceRequestActivity`, `network.awai.murakumo.engine` status/readiness, `network.itonami.app.manimani.readiness`, `network.awai.yotei.agenda`) failed with `SecurityException`.

### 2. `Burauza` / `Kagitaba` / `AwaiHome` & OOBE / Factory

- **Ship-stopper caught in Run 1 (now fixed externally)**: The initial `AwaiStandardBurauza-v1000-signed.apk` (`fa546612ddd95a0718a68a472e31503ac1e776a05e5d0c8bc870885befb04aea`) crashed immediately on launch with `java.lang.IllegalArgumentException: allowedOriginRules https://* is invalid` in `WV.kj1.addDocumentStartJavaScript` (`network.awai.burauza.MainActivity.q`). Fixed by `network-awai/app-burauza#18` (`503cee0d`) and restaged as `172f159fa76ad7868cb25d6b7ed1ece9fc574025e6ce8672e012be8f1beb1051`.
- **Fixed Burauza verification (Run 4)**: `ACTION_VIEW https://auth.awai.network/` resolved to `network.awai.burauza/.MainActivity`, cold-started in `122ms` (`WaitTime: 126ms`), stayed resumed, and recorded `0` fatal crashes (`logcat-crash.txt` 0 bytes). **Caveat**: screenshot `13-burauza-auth.png` rendered Burauza's `履歴` (History, 0 items) screen rather than remote page content; live `https://auth.awai.network/` loading and passkey handoff remain unverified on offline Cuttlefish.
- **Kagitaba, AwaiHome & OOBE**: `Kagitaba v1000` cold-started in `191ms` with `KagitabaCredentialProviderService` registered. `AwaiHome v26` completed Option B 2-step setup cleanly. `org.lineageos.setupwizard` was present, disabled cleanly with `0` SetupWizard crashes.
- **Factory bug fixed in this branch**: `android/desktop/pc-ab-device/apply.py:24` carried stale wagara marker `"AWAI-3595: Awai OS RC 146+ wagara mon launcher icon RRO overlays"` instead of `"AWAI-3595: Awai OS RC 148+ wagara mon launcher icon RRO overlays"` (matching `virtio-common-awai-wagara-icon-overlays.patch:2630`). Updated; Python unittest suites pass `57/57`.

### 3. `Itonami Store` & Installed Apps on Awai OS VM

- **Remaining RC 148 ship-stopper — `AwaiStandardItonamiStore` v18**:
  - RC 147 `AwaiStandardItonamiStore.apk` (`23dd1e7d99372e3526b84610d2f2eeeb1b12df249e65db9fd9c6022fd3bcdb3b`, `vc=18`) is not replaced in `awai-148-rc/`.
  - It bundles `catalog.json` revision `16` expiring **`2026-12-27T07:09:13Z` (`2026-12-27 16:09:13 JST`)**, fails `session-apk.mts` (`pilot-apk:1796450143`), lacks `Catalog.verifyBundledFloor` / `revisionFloor`, and points `fdroid-update.json` at `https://ota.awai.network/v1/pc/standard-apps/fdroid/repo/`.
  - Live HTTP probes at `2026-12-24T12:36:45Z` confirmed `https://store.itonami.app/fdroid/repo/index-v2.json` and `https://ota.awai.network/v1/pc/standard-apps/fdroid/repo/{index-v2.json,catalog-envelope.json,entry.jar}` all returned `404` (`store.itonami.app/` `200`, `auth.awai.network/` `302`, `raw.githubusercontent.com/network-awai/awai-os/main/store/latest/pointer-envelope.json` `200`).
  - Before RC 148 ships, rebuild and sign Store `v19+` with a renewed catalog (`expiresAt > 2026-12-27`) and/or publish the live F-Droid feed. Note: `--unsigned-store-update` keeps the base `assets/catalog.json` and does not extend expiry by itself.
- **Installed apps**: `shirohan.apk` (`290ms` cold) rendered cleanly (`4 版を生成しました。` in Run 1 screenshot); `awai-yotei.apk` (`352ms` cold) rendered `予定一覧 (0)` with `0` Java crashes (`logcat-crash.txt` empty) but shows fallback error banner `処理を完了できませんでした。入力・バックアップの形式と保存領域を確認してください。` after `render()` (`apps/yotei/src/app.js:37`). Note that in Run 4 JSON, `yoteiLabels` / `shirohanLabels` / `storeV18NowLabels` / `storeV19NowLabels` captured taskbar/launcher labels rather than app body nodes; rendered views were checked directly from screenshots.
- **Clock-expiry limitation**: `lineage_cf_phone_x86_64:17` refuses root (`service.adb.root=""`, `su` inaccessible, stays `uid 2000`), so Store expired-catalog UI transitions (`pass4StoreV18Expired*`, `pass4StoreV19Expired*`, `pass4StoreV19RecoveryButtonShown`) could not be exercised by advancing the guest clock on Cuttlefish.

## RC 148 APK Readiness Table

| Artifact | Package | vc | SHA-256 | Signer SHA-256 | Verdict |
| --- | --- | --- | --- | --- | --- |
| `AwaiHome-v26-signed.apk` | `network.awai.home` | 26 | `f0110423fc70ddb353ba5f1729a17e67bd191a4e15845d968b81a4bda996b3b4` | `c1bb6041453636e7c872303e9d3bb7d5e35291b8de79582adc17ba37aedfecfb` | **Ready** (`session-apk.mts` `x86_64`/`arm64-v8a` ok) |
| `AwaiStandardBurauza-v1000-signed.apk` | `network.awai.burauza` | 1000 | `172f159fa76ad7868cb25d6b7ed1ece9fc574025e6ce8672e012be8f1beb1051` | `3c60dcdb0ab81fa02591b410f28b73ae3b841e2d337380e450b58f30bc973bb2` | **Ready with caveat** (0 crashes; live `auth.awai.network` load unverified offline) |
| `AwaiStandardKagitaba-v1000-signed.apk` | `network.awai.kagitaba` | 1000 | `1a3d64919d7883ddcb38ef20343cbad09d9e91edb50dcd6e9a927041307f085b` | `829764328c3acf28373e13014db6986a4c7d4e321f7cd5ee63f8d3788349be5c` | **Ready** |
| `AwaiStandardItonami-v1005-signed.apk` | `network.itonami.app` | 1005 | `ddfc3e903aa7cb46d9aeb2b0708a48915dffda6fd7c752963435c224e5a6189e` | `24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4` | **Ready** (`session-apk.mts` `x86_64`/`arm64-v8a` ok) |
| `AwaiStandardMurakumo-v1001-signed.apk` | `network.awai.murakumo` | 1001 | `69cde32b417f2867387094dd8c7392f92519b12754de493e1236a724c31018b5` | `24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4` | **Ready** (`session-apk.mts` `x86_64`/`arm64-v8a` ok) |
| `AwaiStandardMurakumoNet-v1000-signed.apk` | `network.awai.murakumo.net` | 1000 | `720728f84b9132173f81bcaa5c4a03bb6c3fcacf4faf219c58debd106c8da640` | `24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4` | **Ready** |
| `AwaiStandardItonamiStore.apk` (RC 147 baseline) | `network.awai.store` | 18 | `23dd1e7d99372e3526b84610d2f2eeeb1b12df249e65db9fd9c6022fd3bcdb3b` | not in `awai-148-rc/` | **Blocked — must rebuild & sign v19+** (expires 2026-12-27 16:09:13 JST; F-Droid feed 404) |

## Follow-Ups

- Verify live `https://auth.awai.network/` loading and passkey handoff in Burauza on an online device/VM (`13-burauza-auth.png` showed History view offline).
- Verify Store v18 expired vs v19 recovery UI on a rootable host or real device where clock advance is permitted.
- Investigate `apps/yotei/src/app.js:37` fallback banner (`host.legacyAgenda()` in `app-yotei` / legacy URI in `AwaiShellPlugin.kt:38`).
- Track `AwaiLauncher` left rail overlap over `AwaiHome` and `Kagitaba` on dev Cuttlefish.
- Reconcile `fleet-builders.mts` `compose-rc-factory` pin (`1796450117`) vs `fleet-factory-rc.mts` (`1796450147`).
- Reconcile `Catalog.java` `admitFdroidCatalog` `apps.length() != 6` vs 7 IDs in `isFdroidProductApp` (incl. `hozon`) and missing `network.awai.burauza` in `assetFor` / `onlineFileFor` / `maxApkBytes`.

## Local Checks

- `build-ops.test.mts`: `43/43` pass.
- `osdk-coverage` + `run-guard` + `gates` + `host-ops`: `31/31` pass; maturity `decisions-gates` `50/50`, `build-rc` `243/243`, `signing` `75/75`, `ota-publish` `17/17`, `device-ops` `30/30`, `script-wrapping` `122/122`.
- `gates.mts ci android-qa-scope`: `7/7` pass.
- `fleet-factory-rc` + `fleet-ops`: `34/34` pass; `android/agent-home`: `336/336` pass; 5 Python unittest suites (incl. `test_source_appliers.py`): `57/57` pass.
