# Awai In-VM Binder Inference Broker (`AWAI-4309 v0.2`)

Authenticated Android Binder IPC broker mediating access from allowlisted Awai guest apps (e.g. `network.awai.murakumo`, `network.itonami.app`) to the **in-VM** guest Vulkan inference engine (`ollama serve` with `OLLAMA_VULKAN=1` on `Goldfish GFXStream (Apple M4)` / MoltenVK).

## Architecture & Security Invariants

1. **In-VM Execution Only over Broker-Exclusive 0600 UDS (No TCP Loopback, No Host Inference, No `adb reverse`)**:
   - The inference runtime runs strictly inside the Awai Android VM using Vulkan GPU paravirtualization (`-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`).
   - `InVmOllamaRuntimeClient` talks exclusively over a broker-owned filesystem `AF_UNIX` Unix Domain Socket (`files/runtime/ollama.sock`, `0700` parent directory, `0600` socket owned strictly by the broker app UID) using `android.net.LocalSocket` on Android and NIO `StandardProtocolFamily.UNIX` on host JDK tests — **zero TCP sockets, zero listening port 11434, zero HTTP redirects, zero cloud fallback**.
   - Rejects `/data/local/tmp`, `/sdcard`, `/storage`, `/mnt`, `..`, symlinks, non-`0700` parent directories, non-`0600` sockets, and UID mismatches fail-closed before connect.
   - Any other guest app UID attempting to connect directly to the broker's private UDS path is rejected by the OS kernel with `EACCES` (`Permission denied`).
2. **OS-Attested Caller Enforcement (Fail-Closed)**:
   - `AwaiInferenceBrokerService` captures `Binder.getCallingUid()` before `Binder.clearCallingIdentity()`.
   - `AndroidCallerVerifier` resolves calling packages via `PackageManager.getPackagesForUid(uid)` and computes the SHA-256 of the active APK signing certificate (`GET_SIGNING_CERTIFICATES`), rejecting spoofed `declaredPackage` strings, wrong signers, unapproved packages, and shared-UID ambiguity.
   - `/data/local/tmp` discovery metadata is never read or trusted.
3. **Fixed Operations, Pinned Models, Session & Consent Binding**:
   - Fixed operation allowlist: `inference.models.list` and `inference.generate`.
   - Fixed pinned model allowlist (`PinnedModel`): rejects arbitrary URLs, path traversal, unpinned models, and unknown JSON fields before touching the backend.
   - Requires an active, non-expired `VmSession` bound to the current VM instance ID.
   - Requires an explicit, non-revoked, non-expired `ConsentRecord` bound to `(callerPackage, operation, modelId, vmSessionId)`.
4. **Explicit Fail-Closed Error Codes & Zero Secret Logging**:
   - Error codes: `UNAUTHORIZED_CALLER`, `CONSENT_REQUIRED`, `SESSION_EXPIRED`, `MODEL_NOT_ALLOWED`, `INVALID_REQUEST`, `RUNTIME_UNAVAILABLE`.
   - Every policy/auth/session/consent/input refusal terminates with **0 backend inference invocations**.
   - `AuditLogger` and `toString()` never record prompts, generated text, tokens, or consent IDs.
5. **Manifest & Permission Invariants**:
   - **ZERO `android.permission.INTERNET`** on **BOTH** the Binder Broker APK AND all client apps (`network.awai.murakumo`, `network.itonami.app`, etc.).
   - `android:usesCleartextTraffic="false"` and `android:allowBackup="false"` are strictly enforced globally with **zero `network_security_config` loopback cleartext exceptions**.
   - Client apps bind via signature-protected `network.awai.permission.INFERENCE_BROKER` with zero WebView loopback CSP.

## Running Tests

Host JDK unit tests, all 5 `AWAI-4309` negative cases, manifest invariants, and Android AIDL/Binder compilation:

```sh
python3 packages/awai-inference-broker/test/run_tests.py
```

Live end-to-end verification inside a booted Awai VM running in-VM Ollama (`OLLAMA_VULKAN=1`):

```sh
python3 packages/awai-inference-broker/test/run_tests.py --live-emulator emulator-5562
```

Live cross-process signed APK + screen + ADB debug verification (`screencap`, `uiautomator dump`, `dumpsys activity services`, `logcat` audit check):

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-inference-broker/test/verify_vm_apk.py \
  --serial emulator-5562 --out-dir .agent-output
```

## Real Ollama `v0.40.21` Native `0600` UDS Build & Production Signer Pin Injection (Slice 10)

- **Patch**: `patches/ollama-v0.40.21-broker-uds.patch` enables native `OLLAMA_HOST=unix://<broker_private_dir>/ollama.sock` (`0700` parent dir, `0600` socket, `umask(0077)`), routes internal `llama-server` discovery and inference over broker-private `AF_UNIX` sockets (zero TCP port `11434`, zero ephemeral TCP ports, zero `AID_INET` required), disables the external Codex desktop proxy in UDS mode, and adds Android `nativeLibraryDir` (`libllama_server.so`) lookup for APK bundling.
- **Reproducible Builder & APK Packager**:
  ```sh
  python3 packages/awai-inference-broker/scripts/build_android_ollama_uds.py \
    --work-dir /Volumes/261201/archive/awai-drive-vm/ollama-build \
    --stage-apk-libs /Volumes/261201/archive/awai-drive-vm/ollama-jniLibs
  ```
- **Fail-Closed Release Signer Pin Injection**:
  - `SignerPinConfig` (`DEV_QA` vs `RELEASE`), `AwaiInferenceBrokerService.resolveSignerPinConfig()`, `AwaiInferenceBrokerClient`, `verify_vm_apk.py --profile release`, and Murakumo's Gradle task `:app:verifyReleaseBrokerSignerPin` all require an injected 64-hex production publisher SHA-256 (`AWAI_RELEASE_SIGNER_SHA256`) for `release` builds and refuse empty, malformed, placeholder, or dev-QA debug keystore pins fail-closed.
  - Validate pins without building:
    ```sh
    python3 packages/awai-inference-broker/scripts/build_android_ollama_uds.py \
      --validate-pin --profile release --signer-sha256 "$AWAI_RELEASE_SIGNER_SHA256"
    ```
