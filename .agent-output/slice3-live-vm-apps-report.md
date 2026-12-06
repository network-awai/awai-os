# AWAI-4309 / AWAI-4258 Slice 3 — Live Awai VM Screen & ADB Debug Report

- **Date**: 2026-12-07 JST
- **Host**: `jacob` (Apple M4, 16 GiB unified memory, `/Volumes/261201` Extreme SSD)
- **VM Configuration**: Android 37 (`android-37.0/default/arm64-v8a`), `1280×800` landscape (`160 dpi`), `4096 MB` RAM, `-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`, `-no-snapshot`
  - Confirmed live `SurfaceFlinger`: `GLES: Google (Apple), Android Emulator OpenGL ES Translator (Apple M4), OpenGL ES 3.0 (4.1 Metal - 90.5)` + `ANDROID_EMU_vulkan`
  - Confirmed live display: `Physical size: 1280x800`, `Physical density: 160`, SDK `37`, ABI `arm64-v8a`
- **OSDK 6-Gate Admission / Lease**:
  - Admission: `adm-2026-12-06T16-03-01-678Z-56f6edd61719` (all 6 verdicts `allow`, target `/Volumes/261201/archive/awai-drive-vm`)
  - Lease: `lease-2026-12-06T16-03-01-678Z-19c6555710ae`
- **Branch / Base**: `organizer/awai-4309-murakumo-binder-vm-qa` based on `origin/organizer/awai-4309-guest-ollama-binder` (`6861318c`, PR `#692`, related to PR `#686`)

---

## 1. Murakumo Normal Entrypoint → Authenticated Binder Broker + 1280×800 Reachability

### Root Causes Fixed
1. **Hardcoded GPU readout**: `apps/murakumo/client/app.js` previously passed hardcoded `L.gpuNone` (`Unknown · CPU engine`) to the `GPU` meter in `renderDevice()`, and `apps/murakumo` was not wired to `AwaiInferenceBrokerClient`.
2. **1280×800 landscape clipping**: Large vertical spacing (`header` margin `2.5rem`, `section` padding `1.75rem`, `.generate-actions` bottom margin `3.5rem`, `.model-row button` `min-width: 176px`) and missing explicit scroll clearance caused lower controls to clip at `1280×800`.

### Implementation Summary
- **`packages/awai-inference-broker/`**:
  - Added `getBrokerStatusJson()`, `isBound()`, `ACTION_BIND`, and verified-component explicit resolution (`resolveVerifiedBrokerComponent()`, strictly requiring `packageName == network.awai.inference.broker`, `permission == network.awai.permission.INFERENCE_BROKER`, `exported == true`, and `PackageManager.SIGNATURE_MATCH`) to `AwaiInferenceBrokerClient.java` (zero dependency on `AwaiInferenceBrokerService` or `InVmOllamaRuntimeClient`).
  - Added optional `getAcceleratorLabel()` to `InferenceRuntimeClient` (default `""`, `InVmOllamaRuntimeClient` returns `"In-VM Vulkan (Ollama)"`, QA broker returns `"In-VM Vulkan (Apple M4 via Binder)"`) and exposed `transport: "android-binder"` and `accelerator` in `InferenceBrokerEngine.getBrokerStatusJson()`.
- **`apps/murakumo/`**:
  - Added signature-level `<uses-permission android:name="network.awai.permission.INFERENCE_BROKER" />` and `<queries><package android:name="network.awai.inference.broker" /></queries>` to `AndroidManifest.xml` while strictly preserving **zero `android.permission.INTERNET`**, `android:allowBackup="false"`, and `android:usesCleartextTraffic="false"`.
  - Wired Gradle `aidl = true` and `syncBrokerClientSources` to compile **only** the 7 network-free Binder client classes (excluding `InVmOllamaRuntimeClient.java` and `AwaiInferenceBrokerService.java`).
  - Added `BinderBrokerBridge.kt` (PHI-lint clean: zero logging, zero printing, zero `java.net.*`, zero exception text, fixed `ErrorCodes.kt` codes only) running status probes on a dedicated executor so UI threads never block.
  - Added pure UI status mapper `apps/murakumo/client/broker-status.js` (EN + JA) and wired `renderDevice()` to display truthful Binder GPU status (`In-VM Vulkan (Apple M4 via Binder)` / `In-VM Vulkan ready · gemma3-4b-local`) when authenticated and reachable, or honest `Local CPU engine (Broker unavailable)` when absent — refusing any `remote: true` spoof and never fabricating GPU utilization percentages.
  - Added `1280×800` landscape CSS rules and bottom scroll clearance (`overflow-y: auto`, `scroll-padding-bottom: 4rem`, `padding-block-end: max(3.5rem, ...)`, compact `@media (min-width:761px) and (max-height:860px)`).

### Rebuilt APK Security Verification (`aapt2` / `apksigner` / `check-release.py`)
```text
python3 apps/murakumo/scripts/check-release.py --no-internet app-universal-debug.apk
-> release check passed: --no-internet

aapt2 dump permissions app-universal-debug.apk:
  package: network.awai.murakumo
  permission: network.awai.permission.LOCAL_INFERENCE
  uses-permission: name='network.awai.permission.INFERENCE_BROKER'
  uses-permission: name='network.awai.murakumo.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'
  (ZERO android.permission.INTERNET)

aapt2 dump xmltree AndroidManifest.xml:
  allowBackup=false
  usesCleartextTraffic=false

apksigner verify --print-certs:
  V2 Signer SHA-256: 1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061 (matches QA Binder Broker)
```

### Live Awai VM Cross-Process Binder & Layout Proof (`emulator-5562`, `1280×800`)
- **Live cross-process binding (`dumpsys activity services network.awai.inference.broker`)**:
  - `Client AppBindRecord{25107b ProcessRecord{c2d9ba 2886:network.awai.murakumo/u0a159}}`
  - `binding=AppBindRecord{25107b network.awai.inference.broker/.qa.QaAwaiInferenceBrokerService:network.awai.murakumo}`
- **Broker active (`.agent-output/vm-murakumo-after.png`, `.agent-output/vm-murakumo-after-ui.xml`)**:
  - `Loaded`: `In-VM Vulkan ready · gemma3-4b-local` / `Authenticated Binder · in-vm-ollama-vulkan-qa`
  - `GPU`: `In-VM Vulkan (Apple M4 via Binder)` (no longer `GPU: Unknown · CPU engine`)
  - All 6 model rows + `Get with Murakumo Net` (`[491,173][680,226]`), `Import from file` (`[691,173][828,226]`), `Can’t load` (`[727,258..650][828,...]`), and `Release memory` (`[904,502][1220,550]`) fit completely inside `1280×800` with zero clipping.
- **Scrolled bottom reachability (`.agent-output/vm-murakumo-after-scrolled.png`, `.agent-output/vm-murakumo-after-scrolled-ui.xml`)**:
  - Prompt `EditText`: `[60,308][1220,455]`
  - `Generate` button: `[60,470][169,523]`
  - `Result` heading + capability note cleanly visible with generous bottom clearance (`y=573..800`).
- **Broker stopped / honest fallback (`.agent-output/vm-murakumo-broker-stopped.png`)**:
  - After `adb shell pm disable-user --user 0 network.awai.inference.broker` and relaunching Murakumo:
  - `Loaded`: `No model loaded`
  - `GPU`: `Local CPU engine (Broker unavailable)` (dashed unknown track; zero faked GPU status, zero cloud fallback).
- **Logcat audit (`.agent-output/vm-murakumo-after-logcat.txt`)**:
  - `0` `FATAL EXCEPTION`, `0` `ANR`, `0` Binder errors, `0` secret/prompt/consent leaks.

---

## 2. Awai Drive Save & Cold-Boot Readback Proof (`network.awai.drive`)

- **APK tested**: `/Volumes/261201/archive/awai-drive-vm/apks/awai-drive-v1000-qa.apk` (`versionCode=1000`, SDK 37, `arm64-v8a` + `x86_64`)
- **Procedure & Primary Evidence**:
  1. **Boot #1**: Launched `network.awai.drive/.MainActivity` (`.agent-output/vm-drive-initial.png`), tapped `Save text` (`.agent-output/vm-drive-savetext-modal.png`), saved filename `slice3-coldboot-note.txt` with text `AwaiDriveColdBoot4309`.
  2. Verified saved entry in UI + XML (`.agent-output/vm-drive-saved.png`, `.agent-output/vm-drive-saved.xml`): `text="slice3-coldboot-note.txt 21 byte · Saved on this device"`.
  3. **Full Cold Reboot**: Synced filesystem (`adb shell sync`), stopped VM completely (`adb emu kill`, verified emulator process exited cleanly), and cold-booted the same AVD without `-wipe-data` and with `-no-snapshot`.
  4. **Boot #2 Readback**: Relaunched `network.awai.drive/.MainActivity`. Confirmed `slice3-coldboot-note.txt` persisted in the file list (`.agent-output/vm-drive-after-coldboot.png`), tapped it to open, and confirmed exact content readback in screenshot + XML (`.agent-output/vm-drive-opened-after-coldboot.png`, `.agent-output/vm-drive-opened-after-coldboot-ui.xml`):
     - `text="slice3-coldboot-note.txt"`
     - `text="AwaiDriveColdBoot4309"`
  5. Logcat audit (`.agent-output/vm-drive-coldboot-logcat.txt`): `0` `FATAL EXCEPTION`, `0` `ANR`.
- **`Devices` Sidebar Icon Location (Owning Repo)**:
  - `apps/drive/` in `network-awai/awai-os` is a pointer README only (`apps/drive/README.md`).
  - The owning repository is **`network-awai/app-drive`**, file **`tauri/src/index.html` line 1**:
    ```html
    <a href="#device-panel"><img src="icons/phone.svg" alt=""><span data-i18n="nav.devices">端末</span></a>
    ```
  - It renders `tauri/src/icons/phone.svg` (telephone handset icon) for `nav.devices` (`Devices` / `端末`). Replace `icons/phone.svg` with an appropriate device/laptop/storage SVG in `network-awai/app-drive`.

---

## 3. Multi-App Live Awai VM Screen & `adb logcat` Sweep (`1280×800`, ARM64 API 37)

| App | Package / Activity | APK Source | Launch | FATAL / ANR | Screenshots | Observed Defects / Findings |
| --- | --- | --- | --- | --- | --- | --- |
| **Murakumo** (rebuilt) | `network.awai.murakumo/.MainActivity` | Rebuilt from this branch (`app-universal-debug.apk`) | PASS (259 ms) | 0 / 0 | `.agent-output/vm-murakumo-after.png`, `vm-murakumo-after-scrolled.png`, `vm-murakumo-broker-stopped.png` | **Fixed**: Truthful `GPU: In-VM Vulkan (Apple M4 via Binder)` when broker active, honest `Local CPU engine (Broker unavailable)` when stopped, zero `INTERNET`, `usesCleartextTraffic=false`, clean `1280×800` scroll reachability. |
| **Binder Broker + QA Client** | `network.awai.inference.broker/.qa.QaAwaiInferenceBrokerService` & `network.awai.inference.broker.qa/.BrokerQaActivity` | Built via `packages/awai-inference-broker/test/verify_vm_apk.py` | PASS | 0 / 0 | `.agent-output/vm-broker-qa.png` | **10/10 PASS**: Real cross-process Binder IPC, all 5 AWAI-4309 negative cases with `0` backend executions, `0` secret leaks. |
| **Awai Drive** | `network.awai.drive/.MainActivity` | `/Volumes/261201/archive/awai-drive-vm/apks/awai-drive-v1000-qa.apk` | PASS (82 ms / 88 ms cold) | 0 / 0 | `.agent-output/vm-drive-initial.png`, `vm-drive-savetext-modal.png`, `vm-drive-saved.png`, `vm-drive-after-coldboot.png`, `vm-drive-opened-after-coldboot.png` | **Cold-boot readback PASS**. **Defect D1** (`network-awai/app-drive` `tauri/src/index.html:1`): `Devices` sidebar uses `icons/phone.svg` telephone handset. **Defect D2**: `Save text` modal styles `Save` and `Cancel` with identical solid primary-blue fills. |
| **Awai Home** | `network.awai.home/.HomeActivity` | `/Users/node/github/workspaces/claude/awai-vm-arm64-image/home-v1-691f69d8.apk` | PASS (265 ms) | 0 / 0 | `.agent-output/vm-app-home.png` | Clean `1280×800` Welcome layout. **Defect H1**: All 3 rows (`Language`, `Accessibility`, `Wallpaper & screensaver`) share the same gear icon, and the left Awai logo image has a visible square edge tint against the wallpaper gradient. |
| **Awai Store** | `network.awai.store/.StoreActivity` | `/Users/node/orca/workspaces/awai-os/tubeworm/.agent-output/android/store-v5.apk` | PASS (241 ms) | 0 / 0 | `.agent-output/vm-app-store-catalog.png`, `vm-app-store.png` | Catalog + `Yotei` detail render cleanly. **Defect S1**: Ignores Android `en-US` system locale and renders hardcoded Japanese (`アプリの詳細`, `見つける`, `ライブラリ`, `更新`). |
| **Itonami** | `network.itonami.app/.MainActivity` | `/Users/node/github/workspaces/codex/awai-vm-jacob/.agent-output/acceptance/itonami-v1002-debug.apk` | PASS (209 ms) | 0 / 0 | `.agent-output/vm-app-itonami.png` | Clean Sign-In layout. **Defect I1**: Mixed locale on `en-US` VM — main copy is English (`Sign In`, `Sign In with a Wallet`, `Link with Phone`), while top-right status pill is hardcoded Japanese (`● 接続状態を確認できません`). |
| **Gaka** | `network.awai.gaka/.MainActivity` | `store/distribution/dev-20261123-r112/gaka.apk` | PASS (123 ms) | 0 / 0 | `.agent-output/vm-app-gaka.png` | Clean layout, fail-closed Murakumo signature check works as designed (`署名が一致する Murakumo をこの端末で利用できません。` against dev-QA Murakumo signer). **Defect G1**: Hardcoded Japanese copy on `en-US` VM. |
| **Dougaka** | `network.itonami.dougaka/.MainActivity` | `store/distribution/dev-20261123-r113/dougaka.apk` | PASS (62 ms) | 0 / 0 | `.agent-output/vm-app-dougaka.png` | **Defect DG1 (System bar contrast)**: Dark UI background with dark/black status-bar clock and icons (nearly invisible; needs `packages/awai-system-bars` light-icon dark mode). **Defect DG2 (1280×800 clipping)**: Bottom form controls (`画面比`, `長さ (秒)`, `seed`) clip at `y=800`. **Defect DG3**: Hardcoded Japanese on `en-US` VM and still exposes legacy manual `Murakumo access token` input (`0 候補モデル`) rather than Binder broker. |

---

## 4. Automated Test & Verification Summary

- `JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-inference-broker/test/run_tests.py`: **34 passed, 0 failed** + Android AIDL/Java compile OK
- `npm test --prefix apps/murakumo`: **109 passed, 0 failed** (including `broker-status.test.js`, CLJS domain, and `phi-path.test.mjs`)
- `python3 -m unittest apps/murakumo/test/release_check_test.py apps/murakumo/test/binder_broker_contract_test.py`: **23 tests OK** (1 skipped for unbuilt native-pins dir)
- `python3 scripts/check-system-bars.py`: **OK** (14 Tauri apps, 3 Java hosts)
- `python3 packages/awai-system-bars/test/run_tests.py`: **38 passed, 0 failed**
- Temporary VM/toolchain scratch `/Volumes/261201/archive/awai-drive-vm/vm-slice3-qa/` cleanly removed after stopping emulator (`0` running emulator processes).
