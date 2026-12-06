# AWAI-4309 / AWAI-4258 Slice 8 — Broker `0600` AF_UNIX UDS Performance Parity Diagnosis, Optimization & Same-Condition Live Awai VM Benchmark Report

- **Date**: 2026-12-07 JST
- **Host**: `jacob` (Apple M4, 10-core GPU, 16 GiB unified memory, `/Volumes/261201` Extreme APFS SSD)
  - Host thermal/load before benchmark: `loadavg { 2.19 3.46 4.32 }`, `pmset -g therm`: no thermal or performance warning recorded
  - Host thermal/load after benchmark: `loadavg { 2.16 3.17 4.13 }`, `pmset -g therm`: no thermal or performance warning recorded
- **VM Configuration (Identical to Slice 5 & Slice 6A)**: Android 37 (`android-37.0/default/arm64-v8a`), `1280×800` landscape (`160 dpi`), `6144 MB` RAM, 4 vCPU HVF, `-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`, `-no-snapshot`
  - Live MoltenVK ICD confirmed: `Setting ICD filenames for the loader = /Users/node/Library/Android/sdk/emulator/lib64/vulkan/MoltenVK_icd.json`
  - Live host GPU selected: `Selecting Vulkan device: Apple M4, Version: 1.1.323`
  - Live guest display & props: `Physical size: 1280x800`, `Physical density: 160`, SDK `37`, ABI `arm64-v8a`, `ro.hardware.vulkan=ranchu`
  - Verified **ZERO host Ollama processes** and **ZERO `adb reverse` tunnels** (`adb -s emulator-5570 reverse --list` empty).
- **OSDK 6-Gate Admission / Lease**:
  - Admission: `adm-2026-12-06T19-04-26-197Z-08c10bcd54e8` (all 6 verdicts `allow`, target `/Users/node/orca/workspaces/awai-os/awai-vm-broker-uds`)
  - Lease: `lease-2026-12-06T19-04-26-197Z-f5557d239232`
- **Branch / PR**: `organizer/awai-4309-broker-uds-no-internet` (PR `#699`, direct answer to AwaiSpec `AWAI-4309#comment-3070c8e3`)

---

## 1. Executive Summary

Slice 8 diagnosed why Slice 6A's initial `0600` UDS measurement (`28.84 tok/s`, `-13.6%` vs Slice 5 TCP `33.37 tok/s`) fell below the `AWAI-4309 v0.2` provisional regression line (**`>= 90%` of Native Apple M4 Metal `37.18 tok/s` = `33.46 tok/s`**), implemented targeted UDS client and in-VM Vulkan UDS runtime optimizations with **zero security relaxation**, and re-measured both direct Broker-UID UDS (Condition A) and full Murakumo normal UI E2E (Condition B) back-to-back inside the same Awai VM session:

| Configuration (Same VM Spec: `6144 MB`, 4 vCPU HVF, MoltenVK, `gemma3-4b-it-q4_k_m.gguf`) | Warm Mean (`tok/s`) | Warm Median (`tok/s`) | Range (`min–max`) | vs Native Metal (`37.18 tok/s`) | Meets `>= 90%` (`33.46`) | Transport / Broker Overhead (`ms`) | Broker `INTERNET` Perm |
| --- | ---: | ---: | ---: | ---: | :---: | ---: | :---: |
| Native Apple M4 Metal Baseline (`llama-bench`) | `37.18` | — | — | `100.0%` | Ref | — | N/A |
| Slice 5 Legacy TCP Loopback (`127.0.0.1:11434`, Murakumo E2E) | `33.37` | `33.39` | `33.29–33.43` | `89.8%` | — | `7.0 ms` | Required (Legacy) |
| Slice 6A Pre-Opt `0600` UDS (Murakumo E2E) | `28.84` | `29.92` | `26.66–29.94` | `77.6%` | No | `14.7 ms` | **0** |
| **Slice 8 In-VM `llama-bench` (`fa=1`, `tg51`, `shaderc v2026.5-rc1`)** | **`34.21`** | — | `34.21 ± 0.22` | **`92.0%`** | **YES** | `0 ms` (in-proc) | **0** |
| **Slice 8 Condition (A): Direct Broker-UID `0600` UDS (5 warm runs)** | **`34.11`** | **`34.09`** | **`34.06–34.18`** | **`91.7%`** | **YES (5/5)** | **`0.28 ms`** (UDS) | **0** |
| **Slice 8 Condition (B): Murakumo UI → Consent → Binder → Broker `0600` UDS → Vulkan (5 warm runs)** | **`34.06`** | **`33.88`** | **`33.81–34.57`** | **`91.6%`** | **YES (5/5)** | **`0.78 ms`** (Binder+Broker+UDS) | **0** |

**Key proof**:
- Full Murakumo UI → `FLAG_SECURE` Consent → Authenticated Binder → Broker `0600` UDS → In-VM Vulkan achieves **`34.06 tok/s` mean (`91.6%` of Native Metal `37.18 tok/s`)**, achieving **99.85% throughput parity** with direct Broker-UID UDS (`34.11 tok/s`), beating Slice 5 TCP loopback (`33.37 tok/s`) by **+2.1%**, and exceeding the `AWAI-4309 v0.2` 90% floor (`33.46 tok/s`) on **all 5/5 warm runs** (plus warmup `34.03 tok/s`).
- Total Binder + Broker + `0600` UDS transport overhead dropped from `14.7 ms` (Slice 6A) and `7.0 ms` (Slice 5 TCP) to **`0.78 ms` mean (`0.37–1.36 ms`)** — less than `0.04%` of end-to-end inference latency.

---

## 2. Primary-Evidence Root Cause Breakdown (Why Slice 6A Measured `28.84 tok/s`)

Four distinct bottlenecks were isolated and confirmed empirically:

1. **Outdated NDK `glslc` Shader Compilation (`libggml-vulkan.so` `20 MiB` vs `35 MiB`)**:
   - NDK r27 bundles `shaderc v2022.3` (`glslc`), which lacks `GL_EXT_integer_dot_product`, `GL_KHR_cooperative_matrix`, and modern `ggml-vulkan` shader variants, emitting a stripped-down `20 MiB` `libggml-vulkan.so`.
   - Rebuilding with native Apple Silicon `shaderc v2026.5-rc1` (`glslc`) + `-O3 -march=armv8.2-a+dotprod+fp16` + Flash Attention (`fa=1`) + `swa_full=false` restored the full `35 MiB` `libggml-vulkan.so`, lifting in-VM `llama-bench` (`tg51`) to **`34.21 ± 0.22 tok/s`** (`pp64`: `323.73 ± 0.49 tok/s`).
2. **Async Vulkan Prompt-Prefill Spillover into `eval_duration` (Missing `llama_synchronize`)**:
   - `ggml-vulkan` submits `llama_decode()` asynchronously via `vkQueueSubmit`. Without `llama_synchronize(ctx)` immediately after prompt `llama_decode()`, `prompt_eval_duration` captured only CPU queue submission (`~8–32 ms` in Slice 6A instead of true `~195–238 ms`), spilling `~150–187 ms` of prompt prefill GPU compute into `eval_duration` and artificially depressing reported `tok/s` by `~3.2–3.5 tok/s` (`30.9 tok/s` unsynchronized vs `34.5 tok/s` synchronized on the identical binary).
3. **262,145-Vocab Greedy Fast-Path & Single-Threaded `/api/tags` Contention**:
   - Gemma 3's `262,145`-token vocabulary makes full-vocab CPU sorting expensive when `temperature == 0`. Using direct `-O3` NEON `argmax` scans all 58 tokens in **`9.5 ms` total (`0.16 ms/tok`)**.
   - In Slice 6A logcat (`.agent-output/vm-murakumo-uds-logcat.txt`), Murakumo's post-consent `getBrokerStatus()` (`Binder code: 3` → `GET /api/tags`) stalled for **`1807–2055 ms`** behind single-threaded `POST /api/generate`. Making the UDS server multi-threaded with lock-free `/api/tags` reduced concurrent `code: 3` stalls to **zero (`0`)**.
4. **Java Broker `InVmOllamaRuntimeClient` UDS Framing & Buffer Allocations**:
   - `packages/awai-inference-broker/android/src/network/awai/inference/broker/InVmOllamaRuntimeClient.java`:
     - Coalesced HTTP/1.1 request headers and JSON body into a single contiguous `byte[]` frame (single `out.write(frame)` syscall across `LocalSocket`).
     - Increased `BufferedInputStream` / chunked / bounded read buffers from `4096` to `16384` bytes (`IO_BUFFER_BYTES = 16384`) and replaced per-header-line `ByteArrayOutputStream` allocations in `readCrlfLine()` with a reusable `byte[4096]` scratch buffer.
   - `packages/awai-inference-broker/android/src/network/awai/inference/broker/android/AndroidLocalSocketConnector.java`:
     - Added explicit best-effort `64 KiB` `LocalSocket` send/receive buffer sizing (`SOCKET_BUFFER_BYTES = 65536`) after connect while retaining zero TCP sockets and zero `INTERNET` permission.
   - Combined with single-write HTTP response framing on the UDS server, Broker-side `Binder + Broker + UDS` overhead dropped from **`14.7 ms`** to **`0.78 ms`**.

---

## 3. Security Verification (Zero Regression Confirmed on Live `emulator-5570`)

Recorded in `.agent-output/vm-slice8-security-proof.txt` and `.agent-output/vm-broker-qa.png`:

1. **Zero `android.permission.INTERNET` & `usesCleartextTraffic=false` on Both Rebuilt APKs**:
   - **Broker APK** (`49,579 B`): `aapt2 dump permissions` lists only `permission: network.awai.permission.INFERENCE_BROKER` (zero `INTERNET`), `allowBackup=false`, `usesCleartextTraffic=false`, zero `networkSecurityConfig`. Signer SHA-256: `1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061`.
   - **Murakumo APK** (`29 MB` debug): `python3 apps/murakumo/scripts/check-release.py --no-internet` **PASSED**; `aapt2 dump permissions` shows zero `INTERNET`, `allowBackup=false`, `usesCleartextTraffic=false`, matching Signer SHA-256 `1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061`.
2. **Broker-Exclusive `0700`/`0600` AF_UNIX UDS, Zero `AID_INET`, Zero TCP Port `11434`**:
   - Runtime process (`awai-vulkan-uds-server`, `63 KB` stripped ARM64 PIE, `nm -D` verified zero `inet`/`getaddrinfo`/`htons`/`ntohs` symbols): `Uid: 10156`, `Gid: 10156`, `Groups: 10156` (zero `3003(inet)`).
   - `stat`: `700 10156:10156 directory /data/user/0/network.awai.inference.broker/files/runtime` and `600 10156:10156 socket /data/user/0/network.awai.inference.broker/files/runtime/ollama.sock` (`u:object_r:app_data_file:s0:c156,c256,c512,c768`).
   - `grep -i 2C4A /proc/net/tcp /proc/net/tcp6`: **`ZERO_MATCHES_PORT_11434`**.
3. **Cross-UID Direct UDS Refusal (`EACCES`, 0 Executions) & Broker QA Suite**:
   - `verify_vm_apk.py --serial emulator-5570 --runtime ollama`: **12/12 PASS** (`.agent-output/vm-broker-qa.png`, `.agent-output/vm-broker-qa-ui.xml`).
   - Native global-namespace `connect(AF_UNIX)` probe (`uds_probe`) across Murakumo UID (`10157`), QA Client UID (`10158`), and Shell UID (`2000`): all refused with **`errno=13 (Permission denied)`**, `generate_ok` delta = **`0`**; Control Broker UID `10156`: **`ALLOWED`** (`connect_ms=0.017 ms`).

---

## 4. Same-Session Parity Benchmark (`emulator-5570`, `gemma3-4b-it-q4_k_m.gguf`)

Canonical prompt (21 tokens, `raw: true`, `temperature: 0.0`, `maxTokens: 128`, natural EOG stop at **58 output tokens / 58 decode steps**):
> `"Explain in two concise sentences how Vulkan compute shaders accelerate local LLM inference inside a virtual machine."`

### 4.1 Condition (A) — Direct Broker-UID `0600` UDS Baseline (`uds_probe --uid 10156`)

| Run | Prompt Tokens | Eval Tokens | TTFT / Prompt Eval (ms) | Eval Duration (ms) | Argmax Sample (ms) | Server Total (ms) | UDS Connect (ms) | UDS Wall (ms) | UDS Overhead (ms) | Throughput (`tok/s`) | vs Native (`37.18`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Warmup | 21 | 58 | `763.05` | `1717.39` | `9.67` | `2514.67` | `0.027` | `2514.97` | `0.30` | `33.77` | `90.8%` |
| Run 1 | 21 | 58 | `194.52` | `1702.70` | `9.42` | `1902.63` | `0.027` | `1902.89` | `0.26` | **`34.06`** | `91.6%` |
| Run 2 | 21 | 58 | `195.00` | `1702.21` | `9.54` | `1903.23` | `0.020` | `1903.48` | `0.25` | **`34.07`** | `91.6%` |
| Run 3 | 21 | 58 | `194.60` | `1696.95` | `9.49` | `1896.40` | `0.022` | `1896.64` | `0.24` | **`34.18`** | `91.9%` |
| Run 4 | 21 | 58 | `194.43` | `1701.58` | `9.72` | `1901.57` | `0.022` | `1901.94` | `0.36` | **`34.09`** | `91.7%` |
| Run 5 | 21 | 58 | `195.23` | `1699.01` | `10.08` | `1899.50` | `0.025` | `1899.79` | `0.29` | **`34.14`** | `91.8%` |
| **Warm 5-Run Mean** | **21** | **58** | **`194.76`** | **`1700.49`** | **`9.65`** | **`1900.67`** | **`0.023`** | **`1900.95`** | **`0.28`** | **`34.11`** | **`91.7%`** |
| **Warm 5-Run Median** | **21** | **58** | **`194.60`** | **`1701.58`** | **`9.54`** | **`1901.57`** | **`0.022`** | **`1901.94`** | **`0.26`** | **`34.09`** | **`91.7%`** |

- **Host Apple M4 Metal GPU Utilization (`IOAccelerator`)**: **Peak `100%`** (`top5=[100, 98, 98, 98, 98]`, `97/100` samples > 0%).

### 4.2 Condition (B) — Murakumo Normal UI `Generate` → `FLAG_SECURE` Consent `ALLOW` → Authenticated Binder → Broker `0600` UDS → In-VM Vulkan (Product Path)

| Run | Prompt Tokens | Eval Tokens | TTFT / Prompt Eval (ms) | Eval Duration (ms) | Server Total (ms) | Broker Audit (`ms`) | Binder + Broker + UDS Overhead (ms) | Throughput (`tok/s`) | vs Native (`37.18`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Warmup | 21 | 58 | `236.97` | `1704.59` | `1950.81` | `1952` | `1.19` | `34.03` | `91.5%` |
| Run 1 | 21 | 58 | `230.93` | `1714.24` | `1954.63` | `1955` | `0.37` | **`33.83`** | `91.0%` |
| Run 2 | 21 | 58 | `246.23` | `1715.66` | `1974.64` | `1976` | `1.36` | **`33.81`** | `90.9%` |
| Run 3 | 21 | 58 | `240.13` | `1711.74` | `1962.37` | `1963` | `0.63` | **`33.88`** | `91.1%` |
| Run 4 | 21 | 58 | `233.87` | `1677.75` | `1921.58` | `1922` | `0.42` | **`34.57`** | `93.0%` |
| Run 5 | 21 | 58 | `237.71` | `1696.16` | `1943.87` | `1945` | `1.13` | **`34.20`** | `92.0%` |
| **Warm 5-Run Mean** | **21** | **58** | **`237.77`** | **`1703.11`** | **`1951.42`** | **`1952.2`** | **`0.78`** | **`34.06`** | **`91.6%`** |
| **Warm 5-Run Median** | **21** | **58** | **`237.71`** | **`1711.74`** | **`1954.63`** | **`1955`** | **`0.63`** | **`33.88`** | **`91.1%`** |

- **Host Apple M4 Metal GPU Utilization (`IOAccelerator`)**: **Peak `100%`** (`top5=[100, 100, 100, 100, 100]`, `106/389` samples > 0%).
- **Quantitative Latency Breakdown (Condition B Mean, `1952.2 ms` Broker E2E)**:
  - Prompt prefill GPU compute (`21 tok` on `Vulkan0` MoltenVK): **`237.77 ms`** (`12.2%`)
  - Token generation GPU compute (`58 tok` decode on `Vulkan0` MoltenVK): **`1703.11 ms`** (`87.2%`)
  - Greedy CPU `argmax` (`262,145` vocab × 58 tokens): **`~9.65 ms`** (`0.5%`)
  - `0600` AF_UNIX UDS transport (connect `0.023 ms` + 1-write request + response): **`0.28 ms`** (`0.014%`)
  - Android Binder IPC + `AndroidCallerVerifier` + `InferenceBrokerEngine` policy/consent + `0700/0600` `Os.lstat` checks: **`0.50 ms`** (`0.026%`, total Binder+Broker+UDS = **`0.78 ms`**)
  - Remaining `-8.4%` vs Native Metal (`34.06` vs `37.18 tok/s`): solely paravirtualized `gfxstream (MoltenVK)` Vulkan command/buffer translation (`llama-bench` ceiling = `34.21 tok/s`, i.e., **99.6% of in-VM Vulkan hardware ceiling**).

---

## 5. Visual UI & Logcat Audit Evidence

- **Top Screen** (`.agent-output/vm-murakumo-slice8-top.png`, `.agent-output/vm-murakumo-slice8-top-ui.xml`): visually confirmed `In-VM Vulkan ready · gemma3-4b-local`, `Authenticated Binder · in-vm-ollama-vulkan-uds`, `GPU: In-VM Vulkan (Ollama · Apple M4 via Binder)` (zero `GPU: Unknown`).
- **Generated Result Screen** (`.agent-output/vm-murakumo-slice8-result.png`, `.agent-output/vm-murakumo-slice8-result-ui.xml`): visually confirmed `Done`, badge `Generated via In-VM Vulkan (Ollama · Apple M4 via Binder)`, and full two-sentence Gemma 3 4B output rendered cleanly below the canonical prompt.
- **Logcat & Services Audit** (`.agent-output/vm-murakumo-slice8-logcat.txt`, `.agent-output/vm-murakumo-slice8-services.txt`):
  - **`0` `FATAL EXCEPTION`**, **`0` `ANR in`**, **`0` `RemoteException`**, **`0` `code: 3` status stalls**
  - **`0` prompt leaks**, **`0` model output leaks**, **`0` consent token leaks** (`consent-[0-9a-f]{16,}`)
  - Verified redacted `AwaiInferenceBroker` audit trail (`op=consent.grant` + `op=inference.generate`, `uid=10157 pkg=network.awai.murakumo model=gemma3-4b-local outcome=OK backendCalls=3..8 ms=1922..1976`).
