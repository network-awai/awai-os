# Awai In-VM Binder Inference Broker (`AWAI-4309 v0.2`)

Authenticated Android Binder IPC broker mediating access from allowlisted Awai guest apps (e.g. `network.awai.murakumo`, `network.itonami.app`) to the **in-VM** guest Vulkan inference engine (`ollama serve` with `OLLAMA_VULKAN=1` on `Goldfish GFXStream (Apple M4)` / MoltenVK).

## Architecture & Security Invariants

1. **In-VM Execution Only (No Host Inference, No `adb reverse`)**:
   - The inference runtime runs strictly inside the Awai Android VM using Vulkan GPU paravirtualization (`-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`).
   - `InVmOllamaRuntimeClient` talks exclusively to guest-local loopback (`127.0.0.1` / `::1`) on a broker-pinned port (or a broker-private Unix domain socket outside `/data/local/tmp`) with `Proxy.NO_PROXY`, no HTTP redirects, and **zero cloud fallback**.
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
   - `android:usesCleartextTraffic="false"` is preserved globally.
   - Client apps bind via signature-protected `network.awai.permission.INFERENCE_BROKER` and require **zero `android.permission.INTERNET`** permission and zero WebView loopback CSP.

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
