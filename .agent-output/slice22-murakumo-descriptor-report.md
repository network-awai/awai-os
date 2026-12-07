# Slice 22 Report — AWAI-4309 §2 Murakumo `app-descriptor.json` + Build-Time Scope Cross-Check & Live Awai VM Regression

- **Date**: 2026-12-07 (JST)
- **PR**: `network-awai/awai-os#701` (`organizer/awai-4309-real-ollama-uds-packaging`, Draft)
- **Canonical Descriptor**: `apps/murakumo/app-descriptor.json`
- **Descriptor SHA-256**: `d686f1be676ba0472acfe165027576f91b9d82987912ee152f86bd6dcfbf3af4`
- **OSDK 6-Gate Admissions / Leases**:
  - Edit: `adm-2026-12-07T03-04-25-233Z-7c4482fcc004` / `lease-2026-12-07T03-04-25-233Z-9e44f70ac56a`
  - Build/VM: `adm-2026-12-07T03-04-25-812Z-2612c3b9b383` / `lease-2026-12-07T03-04-25-812Z-5e44d12f4fbb`
- **Hard Boundaries Verified**: Zero production keys/1Password touched, zero new `.mjs` files, zero `.cljk`, zero `jp-go-dds`/`dads-`, zero `sparsebundle`, zero `/private/tmp`, zero host Ollama, zero `adb reverse`, no force-push, no merge, no `.png` binaries committed.

---

## 1. Summary of Changes (`AWAI-4309` §2 — Murakumo)

1. **Git-Tracked Canonical `apps/murakumo/app-descriptor.json`**:
   - Closed-world `kotoba.app.client-runtime.v1` descriptor (`target: "browser"`, `profile: "trusted-page-v1"`, `entry: "index.html"`, `local-state: {"adapter": "memory", "schema": "awai.murakumo.view.v1", "version": 1}`, `workers: []`, `operations: []`).
   - Preserves offline zero-network `operations: []` (`INTERNET=0`, `usesCleartextTraffic=false`, `allowBackup=false`).
   - Adds **zero VM metadata** to the closed `kotoba.app.client-runtime.v1` schema (`clientRuntimeProblems` returns `[]` for both `'https://tauri.localhost'` and `[]`).

2. **Build-Time Fail-Closed Cross-Check (`apps/murakumo/scripts/verify-app-descriptor.js`)**:
   - Wired into `apps/murakumo/scripts/build.mjs` (both pre-build canonical validation and post-build `dist/` parity verification, staging byte-identical `dist/app-descriptor.json` and `dist/descriptor.json` with SHA-256 `d686f1be676ba0472acfe165027576f91b9d82987912ee152f86bd6dcfbf3af4`) and into `apps/murakumo/scripts/check-release.py` (`descriptor_scope_failures` in `source_failures`).
   - Enforces 1:1 fail-closed parity (G1 FAIL on any missing file or drift) across:
     - **Canonical Descriptor**: closed-world keys, zero VM metadata, `operations: []`, `workers: []`, and `runtimeFor({models: []})` parity.
     - **Shipping Bundle & Offline Config**: `dist/app-descriptor.json`, `dist/descriptor.json`, `dist/index.html`, `dist/role.js` (`"murakumo"`), `dist/devices.js` (`[]`), `dist/disclosures.js` (`{}`), `src-tauri/tauri.conf.json` CSP (`connect-src ipc: http://ipc.localhost;`), `AndroidManifest.xml`, and `build.gradle.kts`.
     - **Murakumo Host / Native IPC Operations**: `src-tauri/src/lib.rs` (`inference_operation` only, zero `model_download_*`), `InferencePlugin.kt` (`@Command` `operation` + `generateViaBroker`, closed 10-action allowlist + fail-closed `unknown-operation`), `client/app.js` (every `murakumo`-role action covered by `InferencePlugin.kt`, `setupBroker()` gated strictly behind `NET`), and `InferenceStatusProvider.kt` (closed 4-method allowlist `admit`, `cancel`, `status`, `usage`).
     - **`packages/awai-inference-broker` Operation Scopes**: `InferenceOperation.java` (`MODELS_LIST -> inference.models.list`, `GENERATE -> inference.generate`, canonical dotted lowercase with zero hyphens), `IAwaiInferenceBroker.aidl` (`generate`, `getBrokerStatus`, `listModels`), `AwaiInferenceBrokerService.java` dispatch, `BinderBrokerBridge.kt` enum references + explicit per-operation consent (`InferenceOperation.GENERATE.wireName`), and Broker `AndroidManifest.xml` offline invariants (`INTERNET=0`, `usesCleartextTraffic=false`, `allowBackup=false`).

3. **Automated Negative-Control & Parity Tests**:
   - Added `apps/murakumo/test/app-descriptor.test.js` (9 tests covering canonical closed-world schema, 1:1 parity across descriptor/dist/host ops/Broker scopes, missing descriptor G1 FAIL, VM metadata injection refusal, non-empty external operations refusal, `dist/` drift refusal, host action drift refusal, Broker scope drift refusal, and `build.mjs` wiring).
   - Extended `apps/murakumo/test/release_check_test.py` and `apps/murakumo/test/binder_broker_contract_test.py` with missing/mutated `app-descriptor.json`, `usesCleartextTraffic="true"`, `dist/` drift, and Broker scope drift negative controls.

---

## 2. Automated Verification Results (100% PASS)

| Test Suite | Command | Result |
| --- | --- | --- |
| Murakumo Build & Descriptor Cross-Check | `npm --prefix apps/murakumo run build && node apps/murakumo/scripts/verify-app-descriptor.js --check-dist` | **PASS** (`sha256=d686f1be...`, `operations=0`, `hostActions=10`, `brokerOps=inference.models.list,inference.generate`) |
| Murakumo Release Source Check | `python3 apps/murakumo/scripts/check-release.py --source` | **PASS** |
| Murakumo Node Test Suite | `npm --prefix apps/murakumo test` | **123/123 PASS** (`0 fail`, `0 skipped`; includes 9 new `app-descriptor.test.js` tests) |
| Murakumo Python Unittest Suite | `python3 -m unittest discover -s apps/murakumo/test -p '*_test.py' -v` | **26/26 PASS** (`0 fail`; 1 pre-existing skip in `NativePins.test_negative_controls` when local `jniLibs` absent) |
| Murakumo Gradle JVM Unit Tests | `./apps/murakumo/src-tauri/gen/android/gradlew :app:testArm64DebugUnitTest` | **14/14 PASS** (`BrokerIndependentSignerTest` 3, `ImageHashTest` 2, `RunningJobTest` 9) |
| Inference Broker Test Suite | `python3 packages/awai-inference-broker/test/run_tests.py` | **75/75 PASS** + Android AIDL/Binder compile cleanly against `android-37.0` |
| Unified Benchmark Comparator Tests | `python3 -m unittest packages/awai-inference-broker/test/compare_unified_benchmark_test.py -v` | **6/6 PASS** |

---

## 3. Live Android 37 ARM64 Awai VM Co-Install Regression (`Itonami 9e5564bc` + `Murakumo #701`)

### Dev-QA Signed ARM64 APKs (Built on Isolated SSD Scratch, `~/.android/debug.keystore`)

| Package | Source | Version | `targetSdk` | Offline / Manifest Invariants | Dev-QA Signer SHA-256 | APK SHA-256 |
| --- | --- | --- | --- | --- | --- | --- |
| `network.itonami.app` | Read-only clone of `awai-vm-web-download` (`9e5564bc`, Slice 21C `app-descriptor.json` + 25-op `noun.verb`) | `0.1.3` (`1003`) | `37` | `arm64-v8a` | `1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061` | `8112cb182ef8e4fbcc0638cf0a7ce3cfecb485e6f311748bf334082b39b90a68` |
| `network.awai.murakumo` | Updated `PR #701` checkout (with canonical `app-descriptor.json`) | `0.1.0` (`1000`) | `37` | `arm64-v8a`, **`INTERNET=0`**, **`usesCleartextTraffic=false`**, **`allowBackup=false`**, `check-release.py --no-internet` **PASS** | `1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061` | `9351d44a3e744f621c69a6b41e67abf675c2657dc5a30807463836e586ff276e` |

### Live VM Configuration & Verdicts
- **VM**: Single Android 37 ARM64 Awai VM (`android-37.0/default/arm64-v8a`, `1280×800`, `160 dpi`, `6144 MB` RAM, `-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk` -> `Apple M4, Version: 1.1.323`, `-no-snapshot`).
- **Itonami (`9e5564bc`, Slice 21C `noun.verb`) — PASS (`G6 PASS`)**:
  - Cold launch (`222 ms`) in `en-US` rendered cleanly (`Connection status unavailable`, `Asa / Hiru / Yoru`, `On-device conversation`, `Murakumo`, `Prepare a supported model in Murakumo.`, **`Open Murakumo`** confirming co-installed Murakumo detection).
  - Tapped `Yoru` theme button (`[1211,41][1261,93]`) → ran `am force-stop network.itonami.app` → cold relaunched (`348 ms`) → visually verified **`Yoru` dark theme persisted** (`G6 PASS`) with `Open Murakumo` intact in `.agent-output/vm-slice22-itonami-nounverb.png` (untracked).
  - Logcat check: **`0 FATAL / 0 ANR / 0 WebView console errors`**.
- **Murakumo (updated `#701` with `app-descriptor.json`) — PASS**:
  - Cold launch (`220 ms`) in `en-US` rendered crisp landscape UI (`Murakumo · Inference on this device`, `Models` with `Qwen3 · 0.6B Recommended` / `Comfortable`, `This device` with `No model loaded`, `RAM 1.3 GiB / 5.8 GiB`, honest fail-closed `GPU: Local CPU engine (Broker unavailable)`, `Disk 5.5 GiB free of 5.8 GiB`, and `All devices`) verified visually in `.agent-output/vm-slice22-murakumo-descriptor.png` (untracked).
  - Logcat check: **`0 FATAL / 0 ANR / 0 WebView console errors`**.
- **Runtime Isolation Proof**:
  - `pgrep -fl ollama`: empty (`0` host Ollama processes).
  - `adb reverse --list`: empty (`0` reverse forwards).

---

## 4. Cleanup & Disk Hygiene

- Emulator (`emulator-5576`) stopped cleanly (`0` `qemu-system`/`emulator`/`adb`/`ollama` processes remaining).
- Isolated SSD scratch `/Volumes/261201/archive/awai-drive-vm/slice22-murakumo-descriptor/` deleted completely.
- `/Volumes/261201/` top-level contains strictly `archive/` and `worktrees/`.
- `df -h / /Volumes/261201`:
  - `/`: `21Gi` available (`45%` capacity, `>= 20 GiB` free)
  - `/Volumes/261201`: `922Gi` available (`1%` capacity)
