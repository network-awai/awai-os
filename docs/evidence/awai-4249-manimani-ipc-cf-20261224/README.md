# AWAI-4244 Stage 2b / AWAI-4249 / AWAI-4094: signed Itonami 1005 + Murakumo 1001 + Home 26 on Cuttlefish, 2026-12-24

Stage 2b of AWAI-4244. The owner provided signed pairing APKs (`orca:item:1051#e30350`) and Phase 4A of
item:1550 / AWAI-4683 signed them. This record covers two things:

- a read-only check of the staged signed APK bytes;
- the Home -> Itonami -> Murakumo turn on a disposable development Cuttlefish, run through OSDK
  `cuttlefish-manimani-ipc-qa` (`VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE`).

The evidence types are kept separate. Distribution evidence does not prove the image. VM evidence does not
prove the image or 7735HS. Nothing here is a release.

Files:

- [apk-verification.json](apk-verification.json): Distribution evidence for the staged bytes.
- [runs.json](runs.json): all eight runs, with the full checks and phases of the final run.
- Six screenshots from the final run, listed in `SHA256SUMS`.

## Distribution: staged signed APK bytes (read-only)

The source is `/Volumes/Extreme SSD/261201-development/awai-148-rc/`. It was only read: nothing there was
modified, moved, re-signed or deleted. The checks used Android SDK build-tools 36.1.0 and
`android/agent-home/design/session-apk.mts apk`.

| APK | Bytes | SHA-256 | Signer cert SHA-256 | Native ABIs | `INTERNET` | session-apk |
| --- | --- | --- | --- | --- | --- | --- |
| `AwaiHome-v26-signed.apk` (`network.awai.home` 26) | 5,030,127 | `f0110423fc70ddb353ba5f1729a17e67bd191a4e15845d968b81a4bda996b3b4` | `c1bb6041453636e7c872303e9d3bb7d5e35291b8de79582adc17ba37aedfecfb` (Home pin) | none | yes (Home; not part of the zero-`INTERNET` check) | `issues: []` x86_64 and arm64-v8a |
| `AwaiStandardItonami-v1005-signed.apk` (`network.itonami.app` 1005) | 94,525,534 | `ddfc3e903aa7cb46d9aeb2b0708a48915dffda6fd7c752963435c224e5a6189e` | `24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4` (Murakumo IPC) | arm64-v8a, x86_64 | **none** | `issues: []` both ABIs |
| `AwaiStandardMurakumo-v1001-signed.apk` (`network.awai.murakumo` 1001) | 37,083,664 | `69cde32b417f2867387094dd8c7392f92519b12754de493e1236a724c31018b5` | `24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4` (Murakumo IPC) | arm64-v8a, x86_64 | **none** | `issues: []` both ABIs (native pins match) |

All three results below match the Phase 4A record:

- `apksigner verify` passes for each APK, with one signer each.
- `zipalign -c -P 16 4` passes for each APK.
- Every native library is `ZIP_STORED` and starts at a 0x4000 (16 KiB) boundary: Itonami has 2 libraries and Murakumo has 14.
- Itonami and Murakumo set `extractNativeLibs=false`.
- None of the APKs is debuggable.

Itonami 1005 and Murakumo 1001 have the same signer, Murakumo IPC (`24cb7408…c67f4`). Home 26 has the pinned
Home signer.

Recorded separately and not part of the zero-`INTERNET` check: `AwaiStandardMurakumoNet-v1000-signed.apk`
(`network.awai.murakumo.net` 1000) has 24,630,331 B, SHA-256
`720728f84b9132173f81bcaa5c4a03bb6c3fcacf4faf219c58debd106c8da640` and the same Murakumo IPC signer. It holds
`INTERNET` by design.

Nothing was published. The F-Droid feed and the Store catalog were not touched.

## VM: Cuttlefish on gad (RC 148 signed APKs installed over the development image)

The final run:

- Run `cuttlefish-manimani-ipc-qa.20261224141739`.
- Validate receipt `5a0318a9986dd67608fe5f0eb8b1f619b72f98a39d11333975ecdfc94e5e8bcb`.
- Program `c373788ee98c524d2a1b6f6f032d2f07eb68bccd19171ef2ed90835445902f1a`.
- Evidence digest `dd31f6b410288c92e66ae8b63905fda5add78dfab50149ebcec0128b08b45571`.
- Approval `codex:AWAI-4244:item-1051:stage2b`.

Setup:

- Instance 7 with a private adb server, port 15007.
- Runtime in `/dev/shm/awai-qa-awai-4244-stage2b-202612241417`. It was removed at the end (`runtimeRemoved: true`).
- The headroom guard passed: `/dev/shm` had 26.2 GiB free and MemAvailable was 71.2 GiB. The minimums are 6 GiB and 8 GiB.
- These were never touched: instance 1 (`awai4413`), instance 8 (item:1553), every item:1550 Phase 4B process,
  `awai-4244-arm64-avd`, and `layer4/out/cf`. The images were only read.
- Product `lineage_cf_phone_x86_64`, fingerprint `…/eng.gad:userdebug/test-keys`. This is the AWAI-4244 development image, not Awai OS.
- The APKs are copies of the staged bytes, checked by SHA-256 before install. Murakumo was installed first, then Itonami, then Home.
- Home was reinstalled once. That is its v26 upgrade path, which completes the PC setup without a screen lock.
- Home was made the `HOME` role holder.

### Case matrix (final run)

| # | Case | Result |
| --- | --- | --- |
| 1 | Same-signer Itonami 1005 holds `LOCAL_INFERENCE` | **pass**: `granted=true` |
| 1a | Itonami 1005 and Murakumo 1001 request `INTERNET` | **pass**: neither does |
| 2 | Shell uid 2000 (after `adb unroot`, `id -u` = 2000) starts `InferenceRequestActivity` | **pass**: refused (`SecurityException … requires network.awai.permission.LOCAL_INFERENCE`) |
| 2a | Shell calls `InferenceStatusProvider` | **pass**: refused (`Permission Denial … requires LOCAL_INFERENCE`) |
| 2b | Shell calls Itonami `manimani.readiness` | refused (`SecurityException: readiness denied`). Itonami 1004 had no such provider. |
| 3 | Itonami 1005 re-signed with the public AOSP test key (cert `a40da80a…1bf5dc`, copy in the run directory) | **pass**: `LOCAL_INFERENCE` requested but not granted. Home offers no Manimani review and no Murakumo confirmation. Home lists Itonami as removed and switches to on-device-only mode (`端末内の操作のみ · 営の会話サービスは未接続`). |
| 4a | Home review `営の Manimani に渡しますか？` (FLAG_SECURE) shows before Murakumo, with buttons `やめる` and `今回のみ` | **pass**: shown on every same-signer send |
| 4b | Home `やめる` | **pass**: Home shows `質問を送信しませんでした。` and Murakumo opens nothing |
| 4c | Home `今回のみ` -> Murakumo `Itonami からの生成`, then `キャンセル` | **pass**: Home shows `Murakumo で生成をキャンセルしました。` |
| 4d | Home `今回のみ` -> Murakumo, then the back key | **pass**: confirmation closed, same message |
| 4e | Home `今回のみ` -> Murakumo `生成する` with no model | **pass** (`model-not-loaded`): Home shows `端末にモデルが用意されていません。…` |
| 4f | Lazy load of the pinned `qwen3-0.6b-q8_0` on the first approved request | **pass**: reply `こんにちは。` with `qwen3-0.6b-q8_0 · llama.cpp · 出力 2 トークン`. Murakumo PSS went from 23 MB to 689 MB. |
| 4g | Cancel during generation: back key on Murakumo's running page 1.6 s after `生成する` | **pass**: `Murakumo で生成をキャンセルしました。`, and the model stayed loaded (PSS 689 MB) |
| 4h | Unload, then reload | **pass**: `am force-stop` left no Murakumo process (pid 4997 -> none). The next approved request lazy-loaded the model again in pid 6638 (PSS 681 MB) and replied. |
| 5 | uid after `adb root` | read, not assumed. It was 2000 at first: LineageOS reported `ADB Root access is disabled by system setting`, and `adbroot_service` refused shell (`Caller must be system`). The run turned on Developer options > Rooted debugging on this guest (switch verified `checked`) and retried `adb root`, after which `id -u` was 0. Root was used only to place the pinned GGUF in Murakumo's `files/models/`; every shell refusal ran after `adb unroot` as uid 2000. |
| 7 | Cleanup | Instance 7 was stopped and its runtime removed. Instance 8 was never touched. |

About the pinned model:

- `Qwen3-0.6B-Q8_0.gguf` was already on gad, at `…/codex/awai-4244-native-N3A38x/vm-qa/apps/`. It is 639,446,688 B with SHA-256 `9465e63a…bb031`, equal to `apps/murakumo/pins.json`.
- Nothing was downloaded.
- The Action accepts only that digest as `modelSha256`.
- The copy on the guest had the same SHA-256, owner `u0_a159` and `app_data_file` label.
- Murakumo admitted the file again by size and SHA-256 when it loaded it.

The verdict `homeShowsUntrusted` was false. Home 26 does not show the literal `署名が一致しません` for the
re-signed Itonami. It removes the app and falls back to on-device mode, as row 3 says. The check is informational.
The security verdicts (`resignedGrantDenied`, `resignedTurnNotOffered`, `resignedNoConfirmation`) all pass.

### 6. Standalone Manimani handoff, voice and microphone (separate from the composer turn)

- No standalone Manimani APK exists in the RC 148 staging directory, or anywhere else. Manimani is Itonami's
  `ManimaniTurnActivity` together with Home's composer and `ManimaniRoute`. This is unchanged from Stage 2.
- Voice and microphone were **not verified**. Cuttlefish has no microphone input here, and voice on a microphone needs a physical device.
- The composer turn above is the only Manimani route this record exercises.

### Runs before the final run

Every run went `VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE` and removed its runtime. The receipts are in
[runs.json](runs.json).

| Run | Result | Change made after it |
| --- | --- | --- |
| s2b1 `…130845` | The composer field was not found: the WebView exposes it without its aria-label. Root stayed at uid 2000. | Find the field by its row next to `送信`; wait for Home to render. |
| s2b2 `…131325` | Text never reached the field. SystemUI restarted and the keyguard covered the later phases. | Stay awake, wake and dismiss the keyguard every turn, answer a SystemUI ANR with **Wait**, keep the crash/ANR log. |
| s2b3 `…132454` | Text still did not reach the field. `adbroot_service` refuses shell. | Check focus and retry typing. Turn on Rooted debugging in Settings. |
| s2b4 `…133539` | Everything except cancel was seen. The 2-token reply ended before the running page could be read. | Cancel uses a long fixed prompt and the running page's back callback. |
| s2b5 `…134604` | `adb root` returned empty right after the toggle, so the model phases were skipped. | Retry `adb root` a bounded number of times. |
| s2b6 `…135839` | Cancel was seen on screen, but the label-set verdict could not tell it from phase 4c. | The verdict reads the reply that follows each prompt. |
| s2b7 `…141001` | The Rooted debugging tap landed during scroll momentum, so the model phases were skipped. | Let the list settle, tap the switch, verify `checked`, retry. |
| s2b8 `…141739` | All verdicts pass except the informational `homeShowsUntrusted`. | n/a |

## Image (not covered here)

The full RC `1796450148` image build and the inclusion of these APKs in it are tracked separately, in item:1550 /
AWAI-4683 Phase 4B. This record installed the staged signed APKs over the development Cuttlefish image. It
says nothing about the RC 148 image, its target-files, OTA or AVB.

## 7735HS (not covered here)

Nothing was run on 7735HS or any other physical device.

## Source

- `android/desktop/pc-ab-device/osdk/build-ops.mts` `cuttlefish-manimani-ipc-qa`:
  - Home's FLAG_SECURE review, declined once;
  - the composer found by its row;
  - typing retries;
  - ANR **Wait**, keyguard dismissal and stay-awake;
  - the uid read after `adb root`, with the Rooted debugging toggle and bounded retries when a model is staged;
  - the optional pinned-GGUF lazy-load, cancel, unload and reload phases;
  - the `/dev/shm` and RAM headroom guard, shared by the Cuttlefish QA start.
- Tests are in `build-ops.test.mts`.
