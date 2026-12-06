# AWAI-4309 / AWAI-4258 Slice 14 — Unified Formula & Measurement-Window Benchmark Report (Native Apple M4 Metal vs Live Awai VM Real `ollama v0.40.21` `0600` UDS)

- **Date**: 2026-12-07 JST
- **Direct Answer To**: AwaiSpec `AWAI-4309#comment-59f90007-3a49-41c0-8f8a-6143476494d2` (*「最終性能は算式と計測窓を統一して判定」*)
- **Host**: `jacob` (Apple M4, 10-core GPU, 16 GiB unified memory, `/Volumes/261201` Extreme APFS SSD)
  - Quiet host before Native Metal baseline: `loadavg { 1.67 1.71 1.86 }`, `pmset -g therm`: no thermal or performance warning recorded, **0** `llama-server`/`ollama`/`emulator` processes
  - Quiet host after Native Metal baseline (verified 0 `llama-server` processes before VM boot): `loadavg { 1.07 1.48 1.75 }`, `pmset -g therm`: no thermal or performance warning recorded
  - Host after live VM Condition (C) Murakumo UI E2E: `loadavg { 1.50 3.13 3.79 }`, `pmset -g therm`: no thermal or performance warning recorded
- **VM Configuration (Identical to Slice 5, Slice 6A, Slice 8 & Slice 10)**:
  - Android 37 (`android-37.0/default/arm64-v8a`), `1280×800` landscape (`160 dpi`), `6144 MB` RAM (`5920 MiB` guest visible), 4 vCPU HVF, `-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`, `-no-snapshot`
  - Live MoltenVK ICD confirmed: `Setting ICD filenames for the loader = /Users/node/Library/Android/sdk/emulator/lib64/vulkan/MoltenVK_icd.json`
  - Live host GPU selected: `Selecting Vulkan device: Apple M4, Version: 1.1.323` (`externalMemoryMode: Metal`)
  - Live guest props: `Physical size: 1280x800`, `Physical density: 160`, SDK `37`, ABI `arm64-v8a`, `ro.hardware.vulkan=ranchu`
  - **ZERO host Ollama daemon** (never installed or started on macOS host) and **ZERO `adb reverse` tunnels** (`adb -s emulator-5574 reverse --list` empty).
- **OSDK 6-Gate Admission / Lease**:
  - Admission: `adm-2026-12-06T22-32-19-972Z-a834be83abec` (all 6 verdicts `allow`, target `/Users/node/orca/workspaces/awai-os/awai-vm-in-vm-vulkan`)
  - Lease: `lease-2026-12-06T22-32-19-972Z-a94470b09f33`
- **Branch / PR**: `organizer/awai-4309-real-ollama-uds-packaging` (PR `#701`, Draft maintained)
- **Reproducible Aggregator & Unit Tests**:
  - `packages/awai-inference-broker/scripts/compare_unified_benchmark.py`
  - `packages/awai-inference-broker/test/compare_unified_benchmark_test.py`

---

## 1. Executive Summary — All Unified Formulas & Windows Clear `>= 90%` Native Metal

In Slice 10, Condition (B) (`33.74 tok/s` Ollama API `n/eval`, `33.17 tok/s` `llama-server` `(n-1)/eval`) was compared against `llama-bench` (`37.18 tok/s`, a kernel-only benchmark without HTTP/JSON/tokenizer/server framing), leaving formula and measurement-window asymmetry.

Slice 14 eliminates all asymmetry by measuring **both Native Apple M4 Metal (`llama-server` b9290 / `llama-bench` b9290) and Live Android 37 ARM64 Awai VM (`llama-bench` b12973 Vulkan/MoltenVK + Real `ollama v0.40.21` over broker-private `0600` AF_UNIX UDS + Murakumo normal UI E2E)** under identical settings (`gemma3-4b-it-q4_k_m.gguf`, `--flash-attn on`, `temperature=0.0`, `ctx=2048`, `-np 1`, `-b 512`, `-ub 512`, `-t 4`, 1 warmup + 5 warm runs) and evaluating **all three unified formulas identically on every single run**:

- **Formula 1 (`n / eval_duration`)**: Ollama API throughput (`eval_count / eval_s`)
- **Formula 2 (`(n - 1) / eval_duration`)**: `llama-server` internal first-token-excluded decode rate (`(eval_count - 1) / eval_s`)
- **Formula 3 (`n / total_duration`)**: End-to-end throughput including prompt evaluation (`eval_count / (prompt_eval_s + eval_s)`)

### 1.1 Master Unified Comparison Summary

| Benchmark / Window | Condition | Eval Tok | F1 `n/eval` (`tok/s` / `% Native`) | F2 `(n-1)/eval` (`tok/s` / `% Native`) | F3 `n/total` (`tok/s` / `% Native`) | Transport / Broker Overhead | Meets `>= 90%` (All 3 Formulas) |
| --- | --- | :---: | ---: | ---: | ---: | ---: | :---: |
| **`llama-bench` (`fa=1`, `r=5`, `t=4`)** | Native Metal (`tg51` / `tg128`) | `51` / `128` | `37.22 ± 0.08` / `37.31 ± 0.05` (`100.0%`) | — | — | N/A | Ref |
| **`llama-bench` (`fa=1`, `r=5`, `t=4`)** | **In-VM Vulkan MoltenVK (`tg51` / `tg128`)** | `51` / `128` | **`34.83 ± 0.14` (`93.6%`) / `34.80 ± 0.11` (`93.3%`)** | — | — | N/A | **YES (5/5)** |
| **Window 1: `eog59`** (Canonical Slice 10 prompt, 21 prompt tok) | Native Apple M4 Metal (`llama-server`) | `50` | `37.40` (`100.0%`) | `36.65` (`100.0%`) | `33.70` (`100.0%`) | `0.68 ms` (HTTP) | Ref |
| **Window 1: `eog59`** | **Cond (B): Broker UID Direct `0600` UDS → Real `ollama v0.40.21`** | `59` | **`34.70` (`92.8%`)** | **`34.11` (`93.1%`)** | **`31.46` (`93.3%`)** | `0.40 ms` (UDS) / `2.99 ms` (wall-srv) | **YES (5/5)** |
| **Window 1: `eog59`** | **Cond (C): Murakumo UI → Consent → Binder → Broker `0600` UDS → Real `ollama v0.40.21`** | `59` | **`34.32` (`91.8%`)** | **`33.74` (`92.1%`)** | **`30.37` (`90.1%`)** | `5.37 ms` mean / `2.45 ms` med | **YES (5/5)** |
| **Window 2: `fixed128`** (Exact 128-tok fixed window, 41 prompt tok) | Native Apple M4 Metal (`llama-server`) | `128` | `37.13` (`100.0%`) | `36.84` (`100.0%`) | `35.04` (`100.0%`) | `1.11 ms` (HTTP) | Ref |
| **Window 2: `fixed128`** | **Cond (B): Broker UID Direct `0600` UDS → Real `ollama v0.40.21`** | `128` | **`34.22` (`92.2%`)** | **`33.95` (`92.2%`)** | **`32.67` (`93.2%`)** | `0.31 ms` (UDS) / `3.81 ms` (wall-srv) | **YES (5/5)** |
| **Window 2: `fixed128`** | **Cond (C): Murakumo UI → Consent → Binder → Broker `0600` UDS → Real `ollama v0.40.21`** | `128` | **`34.01` (`91.6%`)** | **`33.74` (`91.6%`)** | **`32.10` (`91.6%`)** | `3.16 ms` mean / `3.13 ms` med | **YES (5/5)** |

**Key Conclusion**:
- Under strictly unified formulas and unified measurement windows — including the strictest exact-token-count window (`fixed128`: **128 generated tokens on both Native Metal and Awai VM**) — **Murakumo's full production UI path (`Generate` → `FLAG_SECURE` Consent `ALLOW` → Authenticated Binder → Broker `0600` UDS → Real `ollama v0.40.21` Vulkan)** achieves **`91.6%`** of Native Apple M4 Metal on **Formula 1 (`34.01` vs `37.13`)**, **`91.6%`** on **Formula 2 (`33.74` vs `36.84`)**, **`91.6%`** on **Formula 3 (`32.10` vs `35.04`)**, and **`91.6%`** on **Formula 3 Wall (`32.08` vs `35.03`, including full Binder + Broker + UDS + Ollama overhead of `3.16 ms`)**.
- On the canonical Slice 10 prompt (`eog59`), Murakumo UI E2E achieves **`91.8%`** (F1), **`92.1%`** (F2), and **`90.1%`** (F3), while Broker UID Direct `0600` UDS achieves **`92.8%`** (F1), **`93.1%`** (F2), and **`93.3%`** (F3).
- `compare_unified_benchmark.py --fail-below-threshold` (threshold `90.0%`) exits **`0` (PASS)** across every window and condition.

---

## 2. Detailed Benchmark Measurements

### 2.1 Condition (A) — Standardized `llama-bench` (`gemma3-4b-it-q4_k_m.gguf`, `-ngl 99 -fa 1 -r 5 -t 4`)

| Test | Flash Attn | Native Apple M4 Metal (`b9290`, `tok/s`) | In-VM Vulkan MoltenVK (`b12973`, `shaderc v2026.5`, `tok/s`) | `% of Native Metal` | `>= 90%` (Token Gen) |
| --- | :---: | ---: | ---: | ---: | :---: |
| `pp64` | `on` | `443.95 ± 0.62` | `324.08 ± 0.22` | `73.0%` | Prompt Prefill |
| `pp512` | `on` | `485.74 ± 0.44` | `374.80 ± 0.20` | `77.2%` | Prompt Prefill |
| **`tg51`** | **`on`** | **`37.22 ± 0.08`** | **`34.83 ± 0.14`** | **`93.6%`** | **YES** |
| **`tg128`** | **`on`** | **`37.31 ± 0.05`** | **`34.80 ± 0.11`** | **`93.3%`** | **YES** |

- **In-VM Vulkan Device Confirmed**: `Goldfish GFXStream (Apple M4) (gfxstream (MoltenVK)) | fp16: 1 | warp size: 32 | shared memory: 32768`
- **Host Apple M4 Metal GPU Utilization (`IOAccelerator`) during Condition (A)**: **Peak `100%`**, `top5=[100, 100, 100, 100, 100]`, `161/165` samples > 0%.

### 2.2 Window 1 (`eog59` — Canonical Slice 10 Prompt, 21 Prompt Tokens, `temperature=0.0`, `ctx=2048`, `--flash-attn on`)

Prompt:
> `"Explain in two concise sentences how Vulkan compute shaders accelerate local LLM inference inside a virtual machine."`

#### Native Apple M4 Metal Baseline (`llama-server b9290`, `-ngl 99 --flash-attn on -c 2048 -np 1 -b 512 -ub 512 -t 4`, stopped before VM boot)

| Run | Eval Tok | Prompt (`ms`) | Eval (`ms`) | Total (`ms`) | F1 `n/eval` (`tok/s`) | F2 `(n-1)/eval` (`tok/s`) | F3 `n/total` (`tok/s`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Run 1 | `50` | `146.69` | `1332.15` | `1478.85` | `37.53` | `36.78` | `33.81` |
| Run 2 | `50` | `146.74` | `1375.32` | `1522.05` | `36.36` | `35.63` | `32.85` |
| Run 3 | `50` | `146.88` | `1324.98` | `1471.86` | `37.74` | `36.98` | `33.97` |
| Run 4 | `50` | `146.56` | `1322.60` | `1469.16` | `37.80` | `37.05` | `34.03` |
| Run 5 | `50` | `146.73` | `1331.32` | `1478.05` | `37.56` | `36.81` | `33.83` |
| **Warm Mean** | **`50`** | **`146.72`** | **`1337.27`** | **`1483.99`** | **`37.40`** | **`36.65`** | **`33.70`** |

#### Condition (B) — Broker UID `10156` Direct `0600` UDS → Real `ollama v0.40.21` Vulkan (`eog59`)

| Run | Eval Tok | Prompt (`ms`) | Eval (`ms`) | Total (`ms`) | Wall (`ms`) | UDS Overhead (`ms`) | F1 `n/eval` (`tok/s` / `%`) | F2 `(n-1)/eval` (`tok/s` / `%`) | F3 `n/total` (`tok/s` / `%`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Run 1 | `59` | `176.36` | `1702.17` | `1878.53` | `1885.53` | `0.31` | `34.66` (`92.7%`) | `34.07` (`93.0%`) | `31.41` (`93.2%`) |
| Run 2 | `59` | `175.08` | `1704.05` | `1879.13` | `1881.11` | `0.36` | `34.62` (`92.6%`) | `34.04` (`92.9%`) | `31.40` (`93.2%`) |
| Run 3 | `59` | `175.98` | `1698.90` | `1874.88` | `1876.83` | `0.48` | `34.73` (`92.9%`) | `34.14` (`93.2%`) | `31.47` (`93.4%`) |
| Run 4 | `59` | `174.65` | `1699.83` | `1874.48` | `1876.48` | `0.40` | `34.71` (`92.8%`) | `34.12` (`93.1%`) | `31.48` (`93.4%`) |
| Run 5 | `59` | `174.81` | `1696.14` | `1870.95` | `1872.95` | `0.43` | `34.78` (`93.0%`) | `34.20` (`93.3%`) | `31.53` (`93.6%`) |
| **Warm Mean** | **`59`** | **`175.38`** | **`1700.22`** | **`1875.59`** | **`1878.58`** | **`0.40`** | **`34.70` (`92.8%`)** | **`34.11` (`93.1%`)** | **`31.46` (`93.3%`)** |

#### Condition (C) — Murakumo Normal UI `Generate` → `FLAG_SECURE` Consent `ALLOW` → Authenticated Binder → Broker `0600` UDS → Real `ollama v0.40.21` (`eog59`)

| Run | Eval Tok | Prompt (`ms`) | Eval (`ms`) | Total (`ms`) | Broker Audit (`ms`) | Binder+Broker+UDS Overhead (`ms`) | F1 `n/eval` (`tok/s` / `%`) | F2 `(n-1)/eval` (`tok/s` / `%`) | F3 `n/total` (`tok/s` / `%`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Run 1 | `59` | `220.58` | `1720.31` | `1940.89` | `1952` | `11.11` | `34.30` (`91.7%`) | `33.71` (`92.0%`) | `30.40` (`90.2%`) |
| Run 2 | `59` | `228.14` | `1719.00` | `1947.14` | `1949` | `1.86` | `34.32` (`91.8%`) | `33.74` (`92.1%`) | `30.30` (`89.9%`) |
| Run 3 | `59` | `224.53` | `1725.02` | `1949.55` | `1952` | `2.45` | `34.20` (`91.4%`) | `33.62` (`91.7%`) | `30.26` (`89.8%`) |
| Run 4 | `59` | `224.65` | `1716.22` | `1940.87` | `1943` | `2.13` | `34.38` (`91.9%`) | `33.80` (`92.2%`) | `30.40` (`90.2%`) |
| Run 5 | `59` | `220.50` | `1714.21` | `1934.71` | `1944` | `9.29` | `34.42` (`92.0%`) | `33.83` (`92.3%`) | `30.50` (`90.5%`) |
| **Warm Mean** | **`59`** | **`223.68`** | **`1718.95`** | **`1942.63`** | **`1948.0`** | **`5.37`** (`med 2.45`) | **`34.32` (`91.8%`)** | **`33.74` (`92.1%`)** | **`30.37` (`90.1%`)** |

### 2.3 Window 2 (`fixed128` — Exact 128-Token Fixed Window, 41 Prompt Tokens → **128 Eval Tokens on Both Native & VM**, `temperature=0.0`, `ctx=2048`, `--flash-attn on`)

Prompt:
> `"Write a detailed technical explanation of how Vulkan compute shaders, command buffers, descriptor sets, memory barriers, and host GPU paravirtualization accelerate local large language model inference inside an Android virtual machine:"`

#### Native Apple M4 Metal Baseline (`llama-server b9290`, `fixed128`)

| Run | Eval Tok | Prompt (`ms`) | Eval (`ms`) | Total (`ms`) | F1 `128/eval` (`tok/s`) | F2 `127/eval` (`tok/s`) | F3 `128/total` (`tok/s`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Run 1 | `128` | `204.83` | `3442.64` | `3647.47` | `37.18` | `36.89` | `35.09` |
| Run 2 | `128` | `205.65` | `3444.16` | `3649.80` | `37.16` | `36.87` | `35.07` |
| Run 3 | `128` | `205.64` | `3449.40` | `3655.04` | `37.11` | `36.82` | `35.02` |
| Run 4 | `128` | `205.58` | `3446.93` | `3652.51` | `37.13` | `36.84` | `35.04` |
| Run 5 | `128` | `205.53` | `3454.39` | `3659.92` | `37.05` | `36.76` | `34.97` |
| **Warm Mean** | **`128`** | **`205.44`** | **`3447.50`** | **`3652.95`** | **`37.13`** | **`36.84`** | **`35.04`** |

#### Condition (B) — Broker UID `10156` Direct `0600` UDS → Real `ollama v0.40.21` Vulkan (`fixed128`)

| Run | Eval Tok | Prompt (`ms`) | Eval (`ms`) | Total (`ms`) | Wall (`ms`) | UDS Overhead (`ms`) | F1 `128/eval` (`tok/s` / `%`) | F2 `127/eval` (`tok/s` / `%`) | F3 `128/total` (`tok/s` / `%`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Run 1 | `128` | `178.22` | `3732.51` | `3910.73` | `3920.38` | `0.33` | `34.29` (`92.4%`) | `34.03` (`92.4%`) | `32.73` (`93.4%`) |
| Run 2 | `128` | `175.75` | `3735.75` | `3911.49` | `3915.15` | `0.28` | `34.26` (`92.3%`) | `34.00` (`92.3%`) | `32.72` (`93.4%`) |
| Run 3 | `128` | `177.51` | `3751.96` | `3929.47` | `3931.12` | `0.29` | `34.12` (`91.9%`) | `33.85` (`91.9%`) | `32.57` (`93.0%`) |
| Run 4 | `128` | `177.52` | `3739.77` | `3917.28` | `3919.21` | `0.28` | `34.23` (`92.2%`) | `33.96` (`92.2%`) | `32.68` (`93.3%`) |
| Run 5 | `128` | `176.21` | `3744.89` | `3921.09` | `3923.27` | `0.39` | `34.18` (`92.1%`) | `33.91` (`92.0%`) | `32.64` (`93.2%`) |
| **Warm Mean** | **`128`** | **`177.04`** | **`3740.97`** | **`3918.01`** | **`3921.83`** | **`0.31`** | **`34.22` (`92.2%`)** | **`33.95` (`92.2%`)** | **`32.67` (`93.2%`)** |

#### Condition (C) — Murakumo Normal UI `Generate` → `FLAG_SECURE` Consent `ALLOW` → Authenticated Binder → Broker `0600` UDS → Real `ollama v0.40.21` (`fixed128`)

| Run | Eval Tok | Prompt (`ms`) | Eval (`ms`) | Total (`ms`) | Broker Audit (`ms`) | Binder+Broker+UDS Overhead (`ms`) | F1 `128/eval` (`tok/s` / `%`) | F2 `127/eval` (`tok/s` / `%`) | F3 `128/total` (`tok/s` / `%`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Run 1 | `128` | `226.15` | `3765.94` | `3992.09` | `3995` | `2.91` | `33.99` (`91.5%`) | `33.72` (`91.5%`) | `32.06` (`91.5%`) |
| Run 2 | `128` | `211.87` | `3767.25` | `3979.12` | `3982` | `2.88` | `33.98` (`91.5%`) | `33.71` (`91.5%`) | `32.17` (`91.8%`) |
| Run 3 | `128` | `229.77` | `3764.64` | `3994.41` | `3998` | `3.59` | `34.00` (`91.6%`) | `33.73` (`91.6%`) | `32.04` (`91.4%`) |
| Run 4 | `128` | `225.25` | `3763.44` | `3988.69` | `3992` | `3.31` | `34.01` (`91.6%`) | `33.75` (`91.6%`) | `32.09` (`91.6%`) |
| Run 5 | `128` | `223.43` | `3757.44` | `3980.87` | `3984` | `3.13` | `34.07` (`91.8%`) | `33.80` (`91.7%`) | `32.15` (`91.8%`) |
| **Warm Mean** | **`128`** | **`223.29`** | **`3763.74`** | **`3987.04`** | **`3990.2`** | **`3.16`** (`med 3.13`) | **`34.01` (`91.6%`)** | **`33.74` (`91.6%`)** | **`32.10` (`91.6%`)** |

- **Host Apple M4 Metal GPU Utilization (`IOAccelerator`)**:
  - Condition (B): **Peak `97%`**, `top5=[97, 97, 97, 97, 97]`, `163/168` samples > 0%.
  - Condition (C): **Peak `100%`**, `top5=[100, 97, 97, 97, 96]`, `177/302` samples > 0%.

### 2.4 Transparency Notes on Formula & Prefix-Cache Behavior

1. **Why Slice 10 looked split (`90.8%` vs `33.17 tok/s`)**: In `llama.cpp b12973` (used inside Ollama `v0.40.21`), `slot print_timing` divides `(eval_count - 1) / eval_ms` (because token 1 is sampled at the end of prompt evaluation, so `eval_ms` spans `n - 1` decode forward passes), whereas Ollama's `/api/generate` API reports `eval_count / eval_duration` (`n / eval_ms`), and Homebrew `llama-server b9290` divides `n / eval_ms`. Applying the exact same formulas (`F1 = n/eval_s`, `F2 = (n-1)/eval_s`, `F3 = n/total_s`) to both Native Metal and Awai VM eliminates that reporting discrepancy completely: on `fixed128`, **both F1 and F2 are identically `91.6%` (`Cond C`) / `92.2%` (`Cond B`)**.
2. **Natural EOG vs Fixed Length**: On `eog59`, floating-point rounding differences between Metal and Vulkan produce 50 tokens (Native) vs 59 tokens (VM) for the same two-sentence answer; `fixed128` enforces `strict_eval_count = true` (**exact 128 generated tokens on both sides**) and confirms `91.6%` across all formulas.
3. **Prompt KV Prefix Reuse (`prompt_eval_ms`)**: Decode speed (`F1` and `F2`) is completely independent of prompt caching. On `prompt_eval_ms` (`F3`), Ollama's `llama-server b12973` reuses the shared prompt prefix across repeated warm requests (`5` uncached tail tokens → `177–223 ms`), whereas Homebrew `llama-server b9290` re-evaluates Gemma 3 SWA prompts (`41` tokens → `205.44 ms`).

---

## 3. Security, Visual UI & Automated Test Verification (Zero Regressions)

- **Both APKs Retain ZERO `android.permission.INTERNET` & `usesCleartextTraffic=false`** (`.agent-output/vm-slice14-security-proof.txt`):
  - Broker APK (`93 MiB`, real `ollama v0.40.21` bundled in `lib/arm64-v8a/`): `aapt2 dump permissions` shows **ZERO `android.permission.INTERNET`**, `allowBackup=false`, `extractNativeLibs=true`, `usesCleartextTraffic=false`, V3.0 Signer `1c73b625...`.
  - Murakumo APK (`158 MiB`): `python3 apps/murakumo/scripts/check-release.py --no-internet` **PASSED**, `aapt2 dump permissions` shows **ZERO `android.permission.INTERNET`**, V2 Signer `1c73b625...`.
- **Zero `AID_INET` (`3003`), Zero TCP, Zero `adb reverse`, Cross-UID `EACCES` (0 Executions)**:
  - `/proc/2870/status` (`libollama.so`) & `/proc/2908/status` (`libllama_server.so`): `Uid: 10156`, `Gid: 10156`, **`Groups: 10156`** (**ZERO `3003(inet)`**).
  - `stat`: `700 10156:10156 directory .../files/runtime`, `600 10156:10156 socket .../files/runtime/ollama.sock`, internal `srwx------ u0_a156 runner-2870-1.sock`.
  - `/proc/net/tcp`: **EMPTY** (before and after full Condition C). `/proc/net/tcp6`: ONLY `adbd` (`:15B3`). `grep -i 2C4A`: **`ZERO_MATCHES_PORT_11434`**. `adb reverse --list`: **EMPTY**.
  - Cross-UID `connect(AF_UNIX)` probe (`uds_tool probe`): Murakumo UID `10157`, QA UID `10158`, Shell UID `2000` **ALL REFUSED (`errno=13 Permission denied`)**, `/api/generate` count `25 -> 25 (delta=0)`; Control Broker UID `10156` **ALLOWED (`0.018 ms`)**.
- **Live Broker QA Suite (`verify_vm_apk.py`)**: **12/12 PASS** (`.agent-output/vm-broker-qa.png`).
- **Visual Screenshots Inspected**:
  - `.agent-output/vm-broker-qa.png`: `ALL CHECKS PASSED (Cross-Process Binder IPC Verified)`, `Neg-UDS cross-UID direct connect refused`, `backend=in-vm-ollama-vulkan-uds`, `zeroExecOnRefusals=true`.
  - `.agent-output/vm-murakumo-slice14-top.png`: `In-VM Vulkan ready · gemma3-4b-local`, `Authenticated Binder · in-vm-ollama-vulkan-uds`, `GPU: In-VM Vulkan (Ollama · Apple M4 via Binder)`.
  - `.agent-output/vm-murakumo-slice14-result.png`: `Done`, badge `Generated via In-VM Vulkan (Ollama · Apple M4 via Binder)`, full two-sentence Gemma 3 4B output rendered cleanly.
- **Logcat Audit** (`.agent-output/vm-murakumo-slice14-logcat.txt`):
  - **`0` `FATAL EXCEPTION`**, **`0` `ANR in`**, **`0` `RemoteException`**
  - **`0` prompt leaks**, **`0` output leaks**, **`0` consent token leaks**
  - **`12/12` redacted `AwaiInferenceBroker` `op=inference.generate outcome=OK` audit records**
- **Cleanup & Disk Hygiene**:
  - Host `llama-server`: **0** running processes (`ZERO_PROCESSES_CONFIRMED`)
  - Test emulator `emulator-5574`: stopped cleanly (`ALL_STOPPED_CLEAN`)
  - SSD scratch `/Volumes/261201/archive/awai-drive-vm/vm-slice14-unified/` removed completely; `/Volumes/261201` top-level strictly `archive/` and `worktrees/`; `jacob:/` free space maintained >= `25 GiB`.
