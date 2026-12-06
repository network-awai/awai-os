# AWAI-4309 / AWAI-4258 Slice 10 — Real `ollama` (`v0.40.21`) Native `0600` AF_UNIX UDS Bundling, Production Signer Pin Injection Guard & Live Awai VM Parity/Security Verification Report

- **Date**: 2026-12-07 JST
- **Host**: `jacob` (Apple M4, 10-core GPU, 16 GiB unified memory, `/Volumes/261201` Extreme APFS SSD)
  - Host thermal/load before Condition (A): `loadavg { 3.12 4.52 4.49 }`, `pmset -g therm`: no thermal or performance warning recorded
  - Host thermal/load before Condition (B): `loadavg { 2.18 3.77 4.20 }`
  - Host thermal/load after Condition (B): `loadavg { 2.52 3.65 4.13 }`, `pmset -g therm`: no thermal or performance warning recorded
- **VM Configuration (Identical to Slice 5, Slice 6A & Slice 8)**: Android 37 (`android-37.0/default/arm64-v8a`), `1280×800` landscape (`160 dpi`), `6144 MB` RAM, 4 vCPU HVF, `-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`, `-no-snapshot`
  - Live MoltenVK ICD confirmed: `Setting ICD filenames for the loader = /Users/node/Library/Android/sdk/emulator/lib64/vulkan/MoltenVK_icd.json`
  - Live host GPU selected: `Selecting Vulkan device: Apple M4, Version: 1.1.323` (`externalMemoryMode: Metal`)
  - Live guest display & props: `Physical size: 1280x800`, `Physical density: 160`, SDK `37`, ABI `arm64-v8a`, `ro.hardware.vulkan=ranchu`
  - Verified **ZERO host Ollama daemon** and **ZERO `adb reverse` tunnels** (`adb -s emulator-5572 reverse --list` empty).
- **OSDK 6-Gate Admission / Lease**:
  - Admission: `adm-2026-12-06T20-02-02-769Z-33a79af12065` (all 6 verdicts `allow`, target `/Users/node/orca/workspaces/awai-os/awai-vm-in-vm-vulkan`)
  - Lease: `lease-2026-12-06T20-02-02-769Z-9ae7d6d39f77`
- **Branch / Base**: `organizer/awai-4309-real-ollama-uds-packaging` stacked on PR `#699` (`origin/organizer/awai-4309-broker-uds-no-internet`, HEAD `1b5595b6`), direct answer to AwaiSpec `AWAI-4309#comment-7aa0798d-04de-436e-8118-716830445d88`.

---

## 1. Executive Summary

Slice 10 resolves all three remaining AwaiSpec acceptance items from `AWAI-4309#comment-7aa0798d`:

1. **Real `ollama` (`v0.40.21`) Native `0600` AF_UNIX UDS & Broker APK Bundling (Zero Compatibility Shim, Zero TCP)**:
   - Patched upstream `ollama v0.40.21` (`packages/awai-inference-broker/patches/ollama-v0.40.21-broker-uds.patch`) and added reproducible build/APK staging script (`packages/awai-inference-broker/scripts/build_android_ollama_uds.py`) compiling real Android ARM64 `ollama v0.40.21` + pinned `llama.cpp b12973` (`llama-server` + `libggml-vulkan.so` `35 MiB` compiled with native Apple Silicon `shaderc v2026.5-rc1` + `-O3 -march=armv8.2-a+dotprod+fp16`).
   - When `OLLAMA_HOST=unix:///data/user/0/network.awai.inference.broker/files/runtime/ollama.sock` is set:
     - `ollama serve` enforces `0700` parent dir, `umask(0077)`, `net.Listen("unix", path)` + `os.Chmod(path, 0600)` (refusing non-socket/symlink/traversal paths fail-closed), disables the external Codex desktop proxy, and opens **ZERO TCP sockets**.
     - Both GPU discovery (`discover/llama_server.go`) and model inference (`llm/llama_server.go`) launch upstream `llama-server` with `--host <broker_runtime_dir>/runner-<pid>-<seq>.sock` (leveraging `llama-server b12973`'s native `AF_UNIX` listener + persistent keep-alive Go `http.Transport` over `AF_UNIX`), eliminating ephemeral loopback TCP ports entirely.
     - Added Android `nativeLibraryDir` fallback (`libllama_server.so` alongside `libollama.so` and `libggml-vulkan.so` in APK `lib/arm64-v8a/` with `android:extractNativeLibs="true"` and `-Wl,-rpath,$ORIGIN`) so Android 10+/API 35–37 W^X executes real `ollama` directly out of the signed Broker APK's own `nativeLibraryDir`.
2. **Production Signer Certificate Pin Injection & Fail-Closed Release Guard (L4 Owner Keys Untouched)**:
   - Added `SignerPinConfig.java` (`DEV_QA` vs `RELEASE` profile, per-package or shared SHA-256 certificate pin injection, explicit fail-closed refusal of empty, malformed, wildcard, placeholder, or dev-QA debug SHA-256 `1c73b625...` pins in `RELEASE` builds).
   - Wired `AwaiInferenceBrokerService.resolveSignerPinConfig()` (default `RELEASE` fail-closed -> 0 callers admitted), `AwaiInferenceBrokerClient.isBrokerTrustedAndInstalled()` (verifying `GET_SIGNING_CERTIFICATES` SHA-256 against the injected pin in `RELEASE` mode), `verify_vm_apk.py --profile release` build-time refusal, and Murakumo's Gradle 9 configuration-cache-safe `verifyReleaseBrokerSignerPin` task + `BuildConfig.AWAI_BROKER_SIGNER_SHA256` injection in `apps/murakumo/src-tauri/gen/android/app/build.gradle.kts` & `BinderBrokerBridge.kt`.
   - Zero production keys or secrets were generated, read, or output (L4 owner custody strictly respected).
3. **Live Android 37 ARM64 Awai VM Benchmark & Security Verification with Real `ollama v0.40.21` over `0600` UDS**:

| Configuration (Same VM Spec: `6144 MB`, 4 vCPU HVF, MoltenVK, `gemma3-4b-it-q4_k_m.gguf`) | Warm Mean (`tok/s`) | Warm Median (`tok/s`) | Range (`min–max`) | vs Native Metal (`37.18 tok/s`) | Meets `>= 90%` (`33.46`) | Transport / Broker Overhead (`ms`) | Broker & Murakumo `INTERNET` |
| --- | ---: | ---: | ---: | ---: | :---: | ---: | :---: |
| Native Apple M4 Metal Baseline (`llama-bench`) | `37.18` | — | — | `100.0%` | Ref | — | N/A |
| Slice 5 Legacy TCP (`127.0.0.1:11434`, real `ollama`, Murakumo E2E) | `33.37` | `33.39` | `33.29–33.43` | `89.8%` | — | `7.0 ms` | Broker Required (Legacy) |
| Slice 8 UDS Compat Server (`0600` UDS, Murakumo E2E) | `34.06` | `33.88` | `33.81–34.57` | `91.6%` | YES (5/5) | `0.78 ms` | **0 / 0** |
| **Slice 10 Condition (A): Broker UID Direct `0600` UDS → Real `ollama v0.40.21` Vulkan (5 warm runs)** | **`33.90`** | **`33.89`** | **`33.83–33.98`** | **`91.2%`** | **YES (5/5)** | **`0.33 ms`** (UDS) | **0 / 0** |
| **Slice 10 Condition (B): Murakumo UI → Consent → Binder → Broker `0600` UDS → Real `ollama v0.40.21` Vulkan (5 warm runs)** | **`33.74`** | **`33.65`** | **`33.47–34.23`** | **`90.8%`** | **YES (5/5)** | **`2.76 ms`** (Binder+Broker+UDS+Ollama) | **0 / 0** |

*(Note: throughput above uses the standard Ollama API metric `eval_count / eval_duration` — `59` tokens / `eval_duration`. For complete transparency, `llama-server`'s internal `print_timing` line reports `(eval_count - 1) / eval_duration`, which measured `33.17 tok/s` mean / `33.65 tok/s` peak on Condition B. Both metrics are reported per run below.)*

---

## 2. Security & Zero-Regression Proof on Live `emulator-5572`

Primary evidence captured in `.agent-output/vm-slice10-security-proof.txt` and `.agent-output/vm-broker-qa.png`:

1. **Both Rebuilt APKs Retain ZERO `android.permission.INTERNET` & `usesCleartextTraffic=false`**:
   - **Broker APK bundled with real `ollama v0.40.21`** (`awai-inference-broker-ollama-uds.apk`, `93 MiB`, carrying 11 stripped ARM64 binaries in `lib/arm64-v8a/`: `libollama.so` `40 MiB`, `libggml-vulkan.so` `35 MiB`, `libllama_server.so`, `libllama.so`, `libllama-common.so`, `libllama-server-impl.so`, `libmtmd.so`, `libggml*.so`, `libc++_shared.so`):
     - `aapt2 dump permissions`: `package: network.awai.inference.broker`, `permission: network.awai.permission.INFERENCE_BROKER` (**ZERO `android.permission.INTERNET`**).
     - `aapt2 dump xmltree`: `allowBackup=false`, `extractNativeLibs=true`, `usesCleartextTraffic=false`, **ZERO `networkSecurityConfig`**.
     - `apksigner`: `V3.0 Signer SHA-256: 1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061`.
   - **Murakumo APK rebuilt with `SignerPinConfig` + Gradle release guard** (`murakumo-slice10-debug.apk`):
     - `python3 apps/murakumo/scripts/check-release.py --no-internet`: **PASSED**.
     - `aapt2 dump permissions`: **ZERO `android.permission.INTERNET`**, `allowBackup=false`, `usesCleartextTraffic=false`, matching V2 Signer SHA-256.
2. **Real `ollama v0.40.21` + `llama-server b12973` Running Strictly as Non-`AID_INET` Broker UID `10156`, Zero TCP Listeners**:
   - `libollama.so --version` (over `0600` UDS as UID `10156`): **`ollama version is 0.40.21`**.
   - `libollama.so ps` (over `0600` UDS as UID `10156`): **`gemma3-4b-local:latest | 8c9377a05545 | 2.8 GB | 100% GPU | 2048 | llamacpp | Forever`**.
   - `/proc/2815/status` (`libollama.so`): `Uid: 10156`, `Gid: 10156`, **`Groups: 10156`** (**ZERO `3003(inet)`**).
   - `/proc/2852/status` (`libllama_server.so`): `Uid: 10156`, `Gid: 10156`, **`Groups: 10156`** (**ZERO `3003(inet)`**).
   - `stat`:
     - `700 10156:10156 directory /data/user/0/network.awai.inference.broker/files/runtime`
     - `600 10156:10156 socket /data/user/0/network.awai.inference.broker/files/runtime/ollama.sock`
     - Internal runner socket: `srwx------ u0_a156 u0_a156 runner-2815-1.sock` (owner-only inside `0700` dir).
   - `/proc/net/tcp` (before AND after full model load & Condition B): **EMPTY** (zero IPv4 TCP listeners).
   - `/proc/net/tcp6`: ONLY `0000...0000:15B3` (`adbd` port `5555`).
   - `grep -i 2C4A /proc/net/tcp /proc/net/tcp6`: **`ZERO_MATCHES_PORT_11434`**.
3. **Cross-UID Direct `connect(AF_UNIX)` Refusal (`EACCES`, 0 Executions) & 12/12 Broker QA Suite**:
   - `verify_vm_apk.py --serial emulator-5572 --runtime ollama --skip-broker-install`: **12/12 PASS** (`.agent-output/vm-broker-qa.png`).
   - Native global-namespace `connect(AF_UNIX)` probe (`uid_tool`):
     - `[Murakumo UID 10157] REFUSED errno=13 (Permission denied)`
     - `[QA_Client UID 10158] REFUSED errno=13 (Permission denied)`
     - `[Shell UID 2000] REFUSED errno=13 (Permission denied)`
     - Ollama `/api/generate` count before/after probes: **`4 -> 4 (delta=0)`**.
     - `[Control Broker UID 10156] ALLOWED connect_ms=0.021`.
4. **Release Signer Pin Guard Verified Fail-Closed (Both Broker & Murakumo)**:
   - `verify_vm_apk.py --profile release` without pin or with dev-QA SHA-256 `1c73b625...`: **REFUSED fail-closed (exit 1)**.
   - Murakumo `./gradlew :app:verifyReleaseBrokerSignerPin`:
     - Empty `AWAI_RELEASE_SIGNER_SHA256`: **BUILD FAILED** (`AWAI_RELEASE_SIGNER_SHA256 ... refused fail-closed`).
     - Dev-QA `AWAI_RELEASE_SIGNER_SHA256=1c73b625...`: **BUILD FAILED** (`AWAI_RELEASE_SIGNER_SHA256 ... refused fail-closed`).
     - Valid synthetic production SHA-256: **`BUILD SUCCESSFUL`** (Gradle 9 configuration-cache clean).

---

## 3. Same-Session Parity Benchmark (`emulator-5572`, Real `ollama v0.40.21` Vulkan, `gemma3-4b-it-q4_k_m.gguf`)

Canonical prompt (21 tokens, `raw: true`, `temperature: 0.0`, `maxTokens: 128`, natural EOG stop at **59 output tokens**; **`load_tensors: offloaded 35/35 layers to GPU`** on `Vulkan0 (Goldfish GFXStream (Apple M4))`, `Vulkan0 model buffer size = 2368.18 MiB`, KV cache `214.00 MiB`, compute `88.52 MiB`, `--flash-attn on`):
> `"Explain in two concise sentences how Vulkan compute shaders accelerate local LLM inference inside a virtual machine."`

### 3.1 Condition (A) — Direct Broker-UID `0600` UDS → Real `ollama v0.40.21` Vulkan (`uid=10156`)

| Run | Prompt Tokens (Cached) | Eval Tokens | Prompt Eval / TTFT (ms) | Eval Duration (ms) | Ollama Total (ms) | UDS Connect (ms) | UDS Wall (ms) | UDS Overhead (ms) | Throughput (`tok/s`) | vs Native (`37.18`) |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Warmup | `21 (16)` | `59` | `228.16` | `1746.44` | `1976.60` | `0.019` | `1976.91` | `0.31` | `33.78` | `90.9%` |
| Run 1 | `21 (16)` | `59` | `175.63` | `1740.85` | `1918.27` | `0.020` | `1918.64` | `0.37` | **`33.89`** | `91.2%` |
| Run 2 | `21 (16)` | `59` | `176.05` | `1736.43` | `1914.20` | `0.019` | `1914.55` | `0.35` | **`33.98`** | `91.4%` |
| Run 3 | `21 (16)` | `59` | `176.07` | `1740.11` | `1917.71` | `0.021` | `1918.08` | `0.37` | **`33.91`** | `91.2%` |
| Run 4 | `21 (16)` | `59` | `175.99` | `1741.22` | `1918.64` | `0.022` | `1918.95` | `0.31` | **`33.88`** | `91.1%` |
| Run 5 | `21 (16)` | `59` | `175.25` | `1743.82` | `1920.64` | `0.019` | `1920.91` | `0.26` | **`33.83`** | `91.0%` |
| **Warm 5-Run Mean** | **`21 (16)`** | **`59`** | **`175.80`** | **`1740.49`** | **`1917.89`** | **`0.020`** | **`1918.23`** | **`0.33`** | **`33.90`** | **`91.2%`** |
| **Warm 5-Run Median** | **`21 (16)`** | **`59`** | **`175.99`** | **`1740.85`** | **`1918.27`** | **`0.020`** | **`1918.64`** | **`0.35`** | **`33.89`** | **`91.2%`** |

- **Host Apple M4 Metal GPU Utilization (`IOAccelerator`)**: **Peak `100%`** (`top5=[100, 100, 98, 97, 97]`, `98/98` samples > 0%).

### 3.2 Condition (B) — Murakumo Normal UI `Generate` → `FLAG_SECURE` Consent `ALLOW` → Authenticated Binder → Broker `0600` UDS → Real `ollama v0.40.21` Vulkan (Product Path)

| Run | Eval Tokens | Prompt Eval / TTFT (ms) | Eval Duration (ms) | `llama-server` Total (ms) | Ollama `[GIN]` (ms) | Broker Audit (`ms`) | Binder + Broker + UDS + Ollama Overhead (ms) | Ollama API Throughput (`tok/s`) | vs Native (`37.18`) | `llama.cpp` `(n-1)/eval` (`tok/s`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Warmup | `59` | `231.33` | `1752.15` | `1983.48` | `1980.0` | `1985` | `1.52` | `33.67` | `90.6%` | `33.10` |
| Run 1 | `59` | `239.42` | `1760.69` | `2000.11` | `2000.0` | `2003` | `2.89` | **`33.51`** | `90.1%` | `32.94` |
| Run 2 | `59` | `241.95` | `1723.61` | `1965.56` | `1960.0` | `1968` | `2.44` | **`34.23`** | `92.1%` | `33.65` |
| Run 3 | `59` | `235.23` | `1763.02` | `1998.25` | `1990.0` | `2000` | `1.75` | **`33.47`** | `90.0%` | `32.90` |
| Run 4 | `59` | `237.05` | `1753.32` | `1990.37` | `1990.0` | `1992` | `1.63` | **`33.65`** | `90.5%` | `33.08` |
| Run 5 | `59` | `240.87` | `1742.02` | `1982.89` | `1980.0` | `1988` | `5.11` | **`33.87`** | `91.1%` | `33.29` |
| **Warm 5-Run Mean** | **`59`** | **`238.90`** | **`1748.53`** | **`1987.44`** | **`1984.0`** | **`1990.2`** | **`2.76`** | **`33.74`** | **`90.8%`** | **`33.17`** |
| **Warm 5-Run Median** | **`59`** | **`239.42`** | **`1753.32`** | **`1990.37`** | **`1990.0`** | **`1992`** | **`2.44`** | **`33.65`** | **`90.5%`** | **`33.08`** |

- **Host Apple M4 Metal GPU Utilization (`IOAccelerator`)**: **Peak `100%`** (`top5=[100, 100, 98, 98, 97]`, `109/345` samples > 0%).

---

## 4. Visual UI, Logcat Audit & Automated Test Verification

- **Visual Screenshots Inspected**:
  - `.agent-output/vm-broker-qa.png`: `ALL CHECKS PASSED (Cross-Process Binder IPC Verified)`, `Neg-UDS cross-UID direct connect refused`, `backend=in-vm-ollama-vulkan-uds`, `zeroExecOnRefusals=true`.
  - `.agent-output/vm-murakumo-slice10-top.png` & `.agent-output/vm-murakumo-slice10-top-ui.xml`: `In-VM Vulkan ready · gemma3-4b-local`, `Authenticated Binder · in-vm-ollama-vulkan-uds`, `GPU: In-VM Vulkan (Ollama · Apple M4 via Binder)` (zero `GPU: Unknown`).
  - `.agent-output/vm-murakumo-slice10-result.png` & `.agent-output/vm-murakumo-slice10-result-ui.xml`: `Done`, badge `Generated via In-VM Vulkan (Ollama · Apple M4 via Binder)`, full Gemma 3 4B two-sentence output rendered cleanly.
- **Logcat Audit** (`.agent-output/vm-murakumo-slice10-logcat.txt`, `.agent-output/vm-murakumo-slice10-services.txt`):
  - **`0` `FATAL EXCEPTION`**, **`0` `ANR in`**, **`0` `RemoteException`**
  - **`0` prompt leaks**, **`0` output leaks**, **`0` consent token leaks**
  - Verified redacted `AwaiInferenceBroker` audit trail (`op=consent.grant`, `op=inference.generate`, `uid=10157 pkg=network.awai.murakumo model=gemma3-4b-local outcome=OK backendCalls=3..8 ms=1968..2003`).
- **Automated Tests**:
  - Ollama Go unit tests (`envconfig` `TestHost`, `cmd` `TestListenUnix`, `llm` `TestLlamaCppBinaryCandidates`): **ALL PASS**
  - `JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-inference-broker/test/run_tests.py`: **12/12 manifest & pin checks PASS**, **57 passed, 0 failed**, Android AIDL/Binder compile OK against `android-37.0`
  - `node apps/murakumo/scripts/phi-path-lint.mjs`: **clean**
  - `npm test --prefix apps/murakumo`: **114 passed, 0 failed**
  - `python3 -m unittest apps/murakumo/test/release_check_test.py apps/murakumo/test/binder_broker_contract_test.py`: **25 tests OK**
  - `python3 scripts/check-system-bars.py`: **OK**
  - `JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-system-bars/test/run_tests.py`: **38 passed, 0 failed**
- **Cleanup & Disk Hygiene**:
  - `emulator-5572` stopped cleanly (`0` running emulator processes), `/Volumes/261201/archive/awai-drive-vm/vm-slice10-ollama/` deleted completely, `/Volumes/261201` top-level strictly `archive/` and `worktrees/`, `jacob:/` free space maintained >= `25 GiB`.
