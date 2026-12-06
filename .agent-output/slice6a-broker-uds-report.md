# AWAI-4309 / AWAI-4258 Slice 6A — Broker-Exclusive `0600` AF_UNIX UDS Transport (Zero `INTERNET` Even on Broker APK, Zero TCP Loopback) & Cross-UID Direct Access Refusal (`EACCES`) Live Awai VM Report

- **Date**: 2026-12-07 JST
- **Host**: `jacob` (Apple M4, 16 GiB unified memory, `/Volumes/261201` Extreme APFS SSD)
- **VM Configuration**: Android 37 (`android-37.0/default/arm64-v8a`), `1280×800` landscape (`160 dpi`), `6144 MB` RAM, 4 vCPU HVF, `-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`, `-no-snapshot`
  - Live MoltenVK ICD confirmed: `Setting ICD filenames for the loader = /Users/node/Library/Android/sdk/emulator/lib64/vulkan/MoltenVK_icd.json`
  - Live host GPU selected: `Selecting Vulkan device: Apple M4, Version: 1.1.323`
  - Live guest display & props: `Physical size: 1280x800`, `Physical density: 160`, SDK `37`, ABI `arm64-v8a`, `ro.hardware.vulkan=ranchu`
  - Verified **ZERO `adb reverse` tunnels** (`adb -s emulator-5568 reverse --list` empty).
- **OSDK 6-Gate Admission / Lease**:
  - Admission: `adm-2026-12-06T18-06-02-646Z-b87ed1f19ee9` (all 6 verdicts `allow`, target `/Volumes/261201/archive/awai-drive-vm`)
  - Lease: `lease-2026-12-06T18-06-02-646Z-8672cb00aea5`
- **Branch / Base**: `organizer/awai-4309-broker-uds-no-internet` stacked on `origin/organizer/awai-4309-murakumo-real-ollama-e2e` (`a1c44b77`, PR `#698`, referencing `AWAI-4258`, `AWAI-4309`, PR `#692`, PR `#695`, PR `#696`, PR `#698`)

---

## 1. Implementation Summary (AwaiSpec Security Requirements `AWAI-4309#comment-18da2d2c`)

### 1.1 Zero `INTERNET` Permission & Zero Cleartext Loopback Exception on Broker APK
- `packages/awai-inference-broker/android/AndroidManifest.xml`:
  - Removed `<uses-permission android:name="android.permission.INTERNET" />` completely from the Broker APK itself.
  - Removed `android:networkSecurityConfig="@xml/network_security_config"` and deleted `packages/awai-inference-broker/android/res/xml/network_security_config.xml`.
  - Preserved `android:usesCleartextTraffic="false"` and `android:allowBackup="false"` globally with zero exceptions.

### 1.2 Broker-Exclusive `0700`/`0600` AF_UNIX UDS HTTP/1.1 Transport (TCP Loopback Eliminated)
- `packages/awai-inference-broker/android/src/network/awai/inference/broker/InVmOllamaRuntimeClient.java`:
  - Removed all TCP / `127.0.0.1` / `HttpURLConnection` / `InetAddress` transport code completely.
  - Implemented zero-dependency HTTP/1.1 JSON client over filesystem `AF_UNIX` Unix Domain Sockets (`android.net.LocalSocket` with `LocalSocketAddress.Namespace.FILESYSTEM` on Android; `java.net.StandardProtocolFamily.UNIX` + `SocketChannel` on Host JDK 21 unit tests).
  - Enforces strict pre-connect filesystem security checks via non-following `lstat` (`android.system.Os.lstat` on Android; POSIX `"unix:mode,uid"` on host):
    - Parent directory MUST be a real directory (not a symlink), mode strictly `0700`, owned by the broker process UID.
    - Socket path MUST be a real `S_IFSOCK` socket (not a symlink), mode strictly `0600`, owned by the broker process UID.
    - Rejects `/data/local/tmp`, `/sdcard`, `/storage`, `/mnt`, `/proc`, `/sys`, `/dev`, `..`, control characters, paths outside `network.awai.inference.broker`'s private files dir, and HTTP 3xx redirects.
  - Supports both `Content-Length` and `Transfer-Encoding: chunked` with bounded header (`16 KiB`) and response (`128 KiB`) caps and zero prompt/response/token logging.
- `packages/awai-inference-broker/android/src/network/awai/inference/broker/android/AndroidLocalSocketConnector.java`:
  - Direct Android `LocalSocket` + `Os.lstat` + `Process.myUid()` connector compiled against `android.jar` (zero TCP sockets, zero `INTERNET` permission).
- `packages/awai-inference-broker/android/src/network/awai/inference/broker/android/AwaiInferenceBrokerService.java`:
  - Wired `createRuntimeClient()` to `ensurePrivateRuntimeDir()` (`files/runtime`, `0700`) + `ollama.sock` (`0600`) via `AndroidLocalSocketConnector`.

---

## 2. Rebuilt APK Security Verification (`aapt2` / `check-release.py` / `apksigner`)

Both the freshly rebuilt **Broker APK** AND the freshly rebuilt **Murakumo APK** carry **ZERO `android.permission.INTERNET`**, **ZERO `networkSecurityConfig`**, `allowBackup=false`, and `usesCleartextTraffic=false` (`.agent-output/vm-uds-security-proof.txt`):

```text
=== Broker APK (awai-inference-broker.apk, 49,579 B) ===
aapt2 dump permissions:
  package: network.awai.inference.broker
  permission: network.awai.permission.INFERENCE_BROKER
  (ZERO android.permission.INTERNET)
aapt2 dump xmltree AndroidManifest.xml:
  allowBackup=false
  usesCleartextTraffic=false
  (ZERO networkSecurityConfig)
apksigner verify --print-certs:
  V3.0 Signer SHA-256: 1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061

=== Murakumo APK (app-universal-debug.apk) ===
python3 apps/murakumo/scripts/check-release.py --no-internet app-universal-debug.apk
-> release check passed: --no-internet
aapt2 dump permissions:
  package: network.awai.murakumo
  permission: network.awai.permission.LOCAL_INFERENCE
  uses-permission: name='network.awai.permission.INFERENCE_BROKER'
  permission: network.awai.murakumo.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION
  uses-permission: name='network.awai.murakumo.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'
  (ZERO android.permission.INTERNET)
aapt2 dump xmltree AndroidManifest.xml:
  allowBackup=false
  usesCleartextTraffic=false
apksigner verify --print-certs:
  V2 Signer SHA-256: 1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061
```

---

## 3. Live Android 37 ARM64 Awai VM Verification (`emulator-5568`, `1280×800`, MoltenVK)

### 3.1 Single-Process In-VM Vulkan `0600` UDS Runtime (Running as Broker UID `u0_a156`, Zero TCP Sockets)
- Cross-compiled `llama.cpp` (`libllama.so`, `libggml.so`, `libggml-vulkan.so` `20M` stripped, NDK `27.0.12077973` API 35) + single-process `AF_UNIX` `0600` UDS HTTP/1.1 server (`awai-vulkan-uds-server`, `54 KB` stripped ARM64 PIE, zero `AF_INET`/`AF_INET6` sockets) strictly inside `/Volumes/261201/archive/awai-drive-vm/vm-slice6a-uds/`.
- Launched **as Broker app UID `u0_a156` (`10156:10156`, zero `AID_INET`)** loading `/data/user/0/network.awai.inference.broker/files/models/gemma3-4b-it-q4_k_m.gguf` onto `Vulkan0 (Goldfish GFXStream (Apple M4))` (`11827 MiB free`, full GPU offload):
  - `700 10156:10156 directory /data/user/0/network.awai.inference.broker/files/runtime` (`u:object_r:app_data_file:s0:c156,c256,c512,c768`)
  - `600 10156:10156 socket /data/user/0/network.awai.inference.broker/files/runtime/ollama.sock` (`u:object_r:app_data_file:s0:c156,c256,c512,c768`)

### 3.2 Proof 1 — Zero TCP Listener on Port 11434 (`2C4A`)
From `.agent-output/vm-uds-security-proof.txt`:
```text
=== /proc/net/tcp ===
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
  (EMPTY — ZERO IPv4 TCP listeners)
=== /proc/net/tcp6 ===
  0: 00000000000000000000000000000000:15B3 ... (adbd port 5555 only)
=== grep -i 2C4A /proc/net/tcp /proc/net/tcp6 ===
ZERO_MATCHES_PORT_11434
```

### 3.3 Proof 2 — Cross-UID Direct Access Refusal (`EACCES` + Android Sandbox Isolation, 0 Executions)
From `.agent-output/vm-uds-security-proof.txt` and `.agent-output/vm-broker-qa.png`:
- **Layer 1 (Android App Data Mount Namespace Isolation inside `network.awai.inference.broker.qa`, `uid=10157`)**:
  - `LocalSocket.connect("/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock")` refused with `No such file or directory` (`ENOENT`) because Android 11+ per-app mount isolation completely hides other apps' `/data/user/0/<pkg>` trees (`verify_vm_apk.py --runtime ollama`: **12/12 PASS**).
- **Layer 2 (Linux Kernel DAC `0700`/`0600` in global mount namespace via native `connect(AF_UNIX)` probe)**:
  ```text
  Server generate_ok count BEFORE cross-UID probes: 2
  [Murakumo UID 10158] uid=10158 gid=10158 connect(/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock) REFUSED errno=13 (Permission denied)
  [QA Client UID 10157] uid=10157 gid=10157 connect(/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock) REFUSED errno=13 (Permission denied)
  [Shell UID 2000]     uid=2000  gid=2000  connect(/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock) REFUSED errno=13 (Permission denied)
  Server generate_ok count AFTER cross-UID probes: 2 (delta=0)
  [Control: Broker UID 10156] uid=10156 gid=10156 connect(/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock) ALLOWED
  ```

### 3.4 Proof 3 — Full Positive E2E through Murakumo UI (`1280×800`)
Canonical prompt entered into Murakumo `#prompt`:
> `"Explain in two concise sentences how Vulkan compute shaders accelerate local LLM inference inside a virtual machine."`

| Warm Run (Murakumo UI `Generate` → `FLAG_SECURE` `ALLOW` → Binder → `0600` UDS → Vulkan Gemma 3 4B) | Prompt Eval (ms, 30 tok) | Eval Time (ms, 53 tok) | Generation Speed (tok/s) | Broker End-to-End Audit (`ms`) | Binder + Broker + UDS Overhead (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Run 1 | `45.41` | `1988.24` | **`26.66`** | `2056` | `22.3` |
| Run 2 | `28.64` | `1771.67` | **`29.92`** | `1811` | `10.7` |
| Run 3 | `32.42` | `1770.38` | **`29.94`** | `1814` | `11.2` |
| **Warm 3-Run Mean** | **`35.49`** | **`1843.43`** | **`28.84`** | **`1893.7`** | **`14.7`** |

- **Host Apple M4 Metal GPU Utilization (`ioreg -r -d 1 -c IOAccelerator`)**: **Peak `100%`** (`top5=[100, 100, 100, 100, 100]`, `82/322` samples > 0%).
- **Rendered UI Screenshots**:
  - `.agent-output/vm-murakumo-uds-top.png`: `In-VM Vulkan ready · gemma3-4b-local` / `Authenticated Binder · in-vm-ollama-vulkan-uds` / `GPU: In-VM Vulkan (Ollama · Apple M4 via Binder)` (zero `GPU: Unknown`).
  - `.agent-output/vm-murakumo-uds-result.png` & `.agent-output/vm-murakumo-uds-result-ui.xml`:
    - Status: `Done`, badge: `Generated via In-VM Vulkan (Ollama · Apple M4 via Binder)`
    - Output: `"Vulkan compute shaders offload the heavy lifting of matrix multiplications and other computations within an LLM’s inference process directly onto the GPU. This parallel processing dramatically reduces the time it takes to generate text, significantly accelerating local LLM inference performance inside a virtual machine."`
- **`adb logcat -d` Audit** (`.agent-output/vm-murakumo-uds-logcat.txt`, `.agent-output/vm-murakumo-uds-services.txt`):
  - **`0` `FATAL EXCEPTION`**, **`0` `ANR in`**, **`0` `RemoteException`**, **`0` Binder errors** during the Murakumo + Broker + UDS session (the single `WindowManager` `DeadObjectException` at `03:26:11.512` occurred during pre-launch `am force-stop`).
  - **`0` prompt leaks**, **`0` model output leaks**, **`0` consent token leaks** (`consent-[0-9a-f]{16,}`).
  - Redacted `AwaiInferenceBroker` audit lines verified (`op=consent.grant`, `op=inference.generate`, `uid=10158 pkg=network.awai.murakumo model=gemma3-4b-local outcome=OK`, `backendCalls=3..5`).

---

## 4. Automated Tests & Cleanup Verification

- `JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-inference-broker/test/run_tests.py`: **10/10 manifest & static invariants PASS**, **47 passed, 0 failed** (including real `AF_UNIX` `0600` UDS `Content-Length` + `chunked` round-trip, `0644`/`0755`/symlink/redirect refusals), Android AIDL/Binder compile OK against `android-37.0`
- `node apps/murakumo/scripts/phi-path-lint.mjs`: **clean**
- `npm test --prefix apps/murakumo`: **114 passed, 0 failed**
- `python3 -m unittest apps/murakumo/test/release_check_test.py apps/murakumo/test/binder_broker_contract_test.py`: **25 tests OK** (1 skipped for unbuilt native-pins dir)
- `python3 scripts/check-system-bars.py`: **OK**
- `JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-system-bars/test/run_tests.py`: **38 passed, 0 failed**
- Cleanup verified: `emulator-5568` stopped cleanly (`0` running emulator processes), `/Volumes/261201/archive/awai-drive-vm/vm-slice6a-uds/` deleted completely, `/Volumes/261201` top-level strictly `archive/` and `worktrees/`.
