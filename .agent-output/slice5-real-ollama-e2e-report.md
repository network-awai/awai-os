# AWAI-4309 / AWAI-4258 Slice 5 — Murakumo Normal UI `Generate` → Authenticated Binder → Real In-VM `ollama serve` (`gemma3-4b-it-q4_k_m.gguf`) Full E2E & Resume Re-Verification / Disconnect Invalidation Report

- **Date**: 2026-12-07 JST
- **Host**: `jacob` (Apple M4, 16 GiB unified memory, `/Volumes/261201` Extreme APFS SSD)
- **VM Configuration**: Android 37 (`android-37.0/default/arm64-v8a`), `1280×800` landscape (`160 dpi`), `6144 MB` RAM, 4 vCPU HVF, `-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`, `-no-snapshot`
  - Live MoltenVK ICD confirmed: `Setting ICD filenames for the loader = /Users/node/Library/Android/sdk/emulator/lib64/vulkan/MoltenVK_icd.json`
  - Live host GPU selected: `Selecting Vulkan device: Apple M4, Version: 1.1.323` (`externalMemoryMode: Metal`)
  - Live guest display & props: `Physical size: 1280x800`, `Physical density: 160`, SDK `37`, ABI `arm64-v8a`, `ro.hardware.vulkan=ranchu`
  - Verified **ZERO host Ollama processes** and **ZERO `adb reverse` tunnels** (`adb -s emulator-5566 reverse --list` empty).
- **OSDK 6-Gate Admission / Lease**:
  - Admission: `adm-2026-12-06T17-08-40-308Z-fdb1108d9aa7` (all 6 verdicts `allow`, target `/Volumes/261201/archive/awai-drive-vm`)
  - Lease: `lease-2026-12-06T17-08-40-308Z-4972dfe55c26`
- **Branch / Base**: `organizer/awai-4309-murakumo-real-ollama-e2e` stacked on `origin/organizer/awai-4309-murakumo-generate-binder` (`5e5577b2`, PR `#696`, referencing `AWAI-4258`, `AWAI-4309`, PR `#686`, PR `#692`, PR `#695`, PR `#696`)

---

## 1. Root Cause & Implementation Summary

### 1.1 Murakumo GPU Resume Re-Verification & Immediate Disconnect Invalidation
- **Root cause identified in Slice 4A (`vm-murakumo-generate-result.png`)**:
  1. The `All devices` → `This device` card (`deviceCard()` in `apps/murakumo/client/app.js`) read only `usage['gpu-percent']` (always `null` on Android) instead of `describeGpuEngine(status, lang)`, causing `GPU: Unknown` to render right above the `What should it write?` / `Generate` / `Result` panel even while the authenticated Binder broker was active.
  2. `AwaiInferenceBrokerClient.java` lacked `onBindingDied` / `onNullBinding` handling, `isBinderAlive()` liveness verification, `applicationInfo.enabled` verification, and a disconnect listener callback, while `BinderBrokerBridge.kt` held its synchronization lock across blocking Binder RPCs.
  3. `InferencePlugin.kt` and `app.js` lacked `onResume` / `visibilitychange` / `awai-broker-resume` live re-verification hooks and immediate `awai-broker-disconnected` invalidation.
- **Fixes implemented**:
  - `packages/awai-inference-broker/android/src/network/awai/inference/broker/android/AwaiInferenceBrokerClient.java`:
    - Added `setOnDisconnectedListener(Runnable)` invoked immediately on `onServiceDisconnected`, `onBindingDied`, `onNullBinding`, dead binder (`!isBinderAlive()`), or any `RemoteException` across `getBrokerStatusJson`, `listModelsJson`, and `generateJson`.
    - Tightened `isBrokerTrustedAndInstalled()` to verify `pkgInfo.applicationInfo.enabled == true` so disabling the broker package fails closed immediately.
  - `apps/murakumo/src-tauri/gen/android/app/src/main/java/network/awai/murakumo/BinderBrokerBridge.kt`:
    - Added `setDisconnectListener` and `invalidateConnection()`; scoped `lock` solely to client lifecycle (`ensureBound`/`invalidateIfSame`) so live `probeStatus` on Activity resume never blocks behind ongoing generation and Binder disconnect callbacks never block the Android main thread.
    - Enforced live Binder status verification on every `probeStatus` call (zero stale GPU cache; zero logging; 100% PHI-path lint clean).
  - `apps/murakumo/src-tauri/gen/android/app/src/main/java/network/awai/murakumo/InferencePlugin.kt`:
    - Wired `load(webView)` to register `BinderBrokerBridge.setDisconnectListener` emitting `awai-broker-disconnected`, `onResume(activity)` + `brokerConsentResult` emitting `awai-broker-resume`, and `onDestroy(activity)` cleanup.
  - `apps/murakumo/client/broker-status.js` & `apps/murakumo/client/app.js`:
    - Added pure state reconciler (`unavailableBrokerSnapshot`, `invalidateBrokerStatus`, `reconcileBrokerStatus`, `describeThisDeviceCard`, `createBrokerStatusController` with monotonic sequence counter so a stale in-flight positive probe can never resurrect GPU status after a disconnect).
    - Updated `deviceCard()` for `This device` to render truthful Binder Vulkan status (`In-VM Vulkan ...` when verified, `Local CPU engine (Broker unavailable)` when disconnected — never `Unknown`).
    - Wired `awai-broker-disconnected` (immediate synchronous invalidation), `awai-broker-resume`, `visibilitychange`, and `focus` (live broker re-verification without flashing `Unknown`).

### 1.2 Real In-VM `ollama serve` Wiring (`packages/awai-inference-broker/`)
- Added `packages/awai-inference-broker/android/res/xml/network_security_config.xml` setting `<base-config cleartextTrafficPermitted="false" />` globally and permitting cleartext strictly for guest loopback `127.0.0.1` (`includeSubdomains="false"`).
- Updated `packages/awai-inference-broker/android/AndroidManifest.xml` to wire `networkSecurityConfig="@xml/network_security_config"` and broker-only `android.permission.INTERNET` (required by Android kernel `AID_INET` strictly for guest-local `127.0.0.1:11434` loopback to in-VM `ollama serve`) while retaining `usesCleartextTraffic="false"` and keeping client apps (`network.awai.murakumo`, `network.awai.inference.broker.qa`) strictly at **ZERO `android.permission.INTERNET`**.
- Extended `InVmOllamaRuntimeClient` with `localLoopback(int port, String acceleratorLabel)` and `60000 ms` read timeout headroom for cold Gemma 3 4B load + 128-token generation, extracted `AwaiInferenceBrokerService.createRuntimeClient()`, and added `--runtime ollama` / `--broker-only` support to `packages/awai-inference-broker/test/verify_vm_apk.py`.

---

## 2. Rebuilt APK Security Verification (`check-release.py` / `aapt2` / `apksigner`)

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
  queries intent action=network.awai.inference.broker.ACTION_BIND
  queries intent action=network.awai.inference.broker.ACTION_REQUEST_CONSENT

apksigner verify --print-certs:
  V2 Signer SHA-256: 1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061 (matches Broker APK)
```

---

## 3. Live Android 37 ARM64 Awai VM End-to-End Verification (`emulator-5566`, `1280×800`)

### 3.1 In-VM `ollama serve` (`OLLAMA_VULKAN=1`, `OLLAMA_NO_CLOUD=1`, `127.0.0.1:11434`)
- Cross-compiled `ollama v0.40.21` (Android ARM64 PIE `/system/bin/linker64`, `40M` stripped) + Ollama's pinned `llama.cpp b12973` (`llama-server` + `libggml-vulkan.so` `35M` stripped, compiled with NDK `27.0.12077973` API 35 + native Apple Silicon `shaderc v2026.5-rc1` `glslc`) strictly inside `/Volumes/261201/archive/awai-drive-vm/vm-slice5-e2e/`.
- Staged `/Volumes/261201/archive/awai-drive-vm/Awai Drive/models/gemma3-4b-it-q4_k_m.gguf` (`sha256:f06e91e18fc74295d0c781bf91622508c75655e2c18ed869d52447ffe1e667e1`) inside the guest VM as `gemma3-4b-local:latest`.
- Confirmed guest `ollama serve` logs & `ollama ps`:
  - `msg="Ollama cloud disabled: true"`
  - `msg="Listening on 127.0.0.1:11434"`
  - `load_backend: loaded Vulkan backend from /data/local/tmp/ollama-vk/lib/ollama/vulkan/libggml-vulkan.so`
  - `llama_prepare_model_devices: using device Vulkan0 (Goldfish GFXStream (Apple M4)) (unknown id) - 11782 MiB free`
  - **`load_tensors: offloaded 35/35 layers to GPU`** (`Vulkan0 model buffer size = 2368.18 MiB`, KV cache `214.00 MiB`, compute `88.52 MiB`)
  - `ollama ps`: `gemma3-4b-local:latest | 8c9377a05545 | 2.8 GB | 100% GPU | 2048 | llamacpp`
- Real-Ollama Broker QA suite (`verify_vm_apk.py --serial emulator-5566 --runtime ollama`): **10/10 PASS** (real cross-process Binder IPC into live `InVmOllamaRuntimeClient`, 0 backend calls on all negative refusals, 0 `INTERNET` on QA client, 0 secret leaks).

### 3.2 Normal Murakumo UI `Generate` → `FLAG_SECURE` Consent `Allow` → Real Gemma 3 4B Output (Warm 3-Run Benchmark)
Canonical prompt entered into Murakumo's `What should it write?` `EditText` (21 tokens):
> `"Explain in two concise sentences how Vulkan compute shaders accelerate local LLM inference inside a virtual machine."`

| Warm Run (via Murakumo UI `Generate` → Consent `Allow`) | Prompt Eval / TTFT (ms) | Eval Time (ms, 59 tok) | Generation Speed (tok/s) | Ollama `/api/generate` (`[GIN]`, ms) | Broker End-to-End Audit (`ms`) | Binder + Broker Overhead (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Run 1 | `291.42` | `1734.96` | **`33.43`** | `2020.0` | `2030` | `10.0` |
| Run 2 | `243.81` | `1737.26` | **`33.39`** | `1980.0` | `1986` | `6.0` |
| Run 3 | `237.77` | `1742.42` | **`33.29`** | `1980.0` | `1985` | `5.0` |
| **Warm 3-Run Mean** | **`257.67`** | **`1738.21`** | **`33.37`** | **`1993.3`** | **`2000.3`** | **`7.0`** |

*(Note: Ollama's prompt cache hit 16/21 prefix tokens on warm runs; `ui_wall_ms` including `uiautomator` 250 ms polling + Activity resume transition was `4476–4528 ms`, while true cross-process Binder + Broker + Ollama inference latency measured directly at `AwaiInferenceBroker` was **`1985–2030 ms`**, adding only **`5–10 ms`** overhead over raw in-VM Ollama.)*

- **Host Apple M4 Metal GPU Utilization (`ioreg -r -d 1 -c IOAccelerator`, `"Device Utilization %"`)**:
  - **Peak `98%`**, sustained **`97%–98%`** during the 3 warm Murakumo UI runs (`top5=[98, 97, 97, 97, 97]`, `54/199` samples > 0%; peaked at `100%` in initial verification pass), proving paravirtualized MoltenVK Metal compute executed directly from inside the Android VM through Murakumo → Binder → in-VM `ollama serve`.
- **Real Gemma 3 4B output rendered inside Murakumo `#result`** (`.agent-output/vm-murakumo-real-ollama-result.png`, `.agent-output/vm-murakumo-real-ollama-result-ui.xml`):
  - Status: `Done`
  - Truthful engine badge (`#result-engine`): **`Generated via In-VM Vulkan (Ollama · Apple M4 via Binder)`**
  - Output text:
    > `"Vulkan compute shaders enable parallel execution of matrix multiplications and other linear algebra operations, which are the core computations in LLM inference. By offloading these intensive calculations to the GPU, Vulkan significantly reduces the latency and increases the throughput of local LLM inference within the virtual machine."`
- **Resume Re-Verification Proof** (`.agent-output/vm-murakumo-real-ollama-top-after-resume.png`, `.agent-output/vm-murakumo-real-ollama-top-after-resume-ui.xml`):
  - Immediately after returning from `AwaiInferenceConsentActivity` and completing generation (zero app restart), both the primary `This device` panel AND `All devices → This device` card displayed **`In-VM Vulkan (Ollama · Apple M4 via Binder)`** (active blue bar) and **`In-VM Vulkan ready · gemma3-4b-local`** — **ZERO `GPU: Unknown`**.
- **Immediate Live Disconnect Invalidation Proof** (`.agent-output/vm-murakumo-disconnect-invalidated.png`, `.agent-output/vm-murakumo-disconnect-invalidated-ui.xml`):
  - Stopping in-VM `ollama serve` (while broker stayed running) live-invalidated Murakumo's GPU meter on both panels to **`Local CPU engine (In-VM Vulkan runtime unavailable)`** and `Loaded: No model loaded` without restarting Murakumo.
  - Disabling the broker (`pm disable-user --user 0 network.awai.inference.broker`) while Murakumo stayed open in the foreground triggered immediate `onServiceDisconnected`/`onBindingDied` invalidation (within 1.5s, **zero app restart**) back to **`Local CPU engine (Broker unavailable)`** (dashed track) and `Loaded: No model loaded` with **ZERO stale GPU claims**.
- **`adb logcat -d` Security & Stability Audit** (`.agent-output/vm-murakumo-real-ollama-logcat.txt`, `.agent-output/vm-murakumo-real-ollama-services.txt`):
  - **`0` `FATAL EXCEPTION`**, **`0` `ANR in`**, **`0` `DeadObjectException`**, **`0` `RemoteException`**
  - **`0` occurrences of prompt text** (`Explain in two concise sentences`, `Vulkan compute shaders accelerate`)
  - **`0` occurrences of model response text**
  - **`0` occurrences of consent tokens** (`consent-[0-9a-f]{16,}`)
  - Confirmed redacted `AwaiInferenceBroker` audit lines (`op=consent.grant`, `op=inference.generate`, `uid=10158 pkg=network.awai.murakumo model=gemma3-4b-local outcome=OK`, `backendCalls=6..8`).

---

## 4. Automated Test & Cleanup Verification

- `JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-inference-broker/test/run_tests.py`: **43 passed, 0 failed**, **8/8 manifest checks PASS** (including loopback-only `network_security_config.xml`), Android AIDL/Binder compile OK against `android-37.0`
- `node apps/murakumo/scripts/phi-path-lint.mjs`: **clean** (`17` Murakumo files, `5` Murakumo Net files)
- `npm test --prefix apps/murakumo`: **114 passed, 0 failed** (including new consent-resume re-verification and immediate disconnect invalidation unit tests)
- `python3 -m unittest apps/murakumo/test/release_check_test.py apps/murakumo/test/binder_broker_contract_test.py`: **25 tests OK** (1 skipped for unbuilt native-pins dir)
- `python3 scripts/check-system-bars.py`: **OK** (14 Tauri apps, 3 Java hosts)
- `python3 packages/awai-system-bars/test/run_tests.py`: **38 passed, 0 failed**
- Cleanup verified: guest `/data/local/tmp/ollama-vk` deleted, emulator `emulator-5566` stopped cleanly (`0` running emulator processes), `/Volumes/261201/archive/awai-drive-vm/vm-slice5-e2e/` deleted completely, `/Volumes/261201` top-level strictly `archive/` and `worktrees/`.
