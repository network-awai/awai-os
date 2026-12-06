# AWAI-4309 / AWAI-4258 Slice 4A — Murakumo `Generate` Authenticated Binder E2E & Live Awai VM QA Report

- **Date**: 2026-12-07 JST
- **Host**: `jacob` (Apple M4, 16 GiB unified memory, `/Volumes/261201` Extreme SSD)
- **VM Configuration**: Android 37 (`android-37.0/default/arm64-v8a`), `1280×800` landscape (`160 dpi`), `4096 MB` RAM, `-gpu host -feature Vulkan`, `ANDROID_EMU_VK_SELECT_ICD=moltenvk`, `-no-snapshot`
  - Confirmed live Vulkan / MoltenVK: `Selecting Vulkan device: Apple M4, Version: 1.1.323` (`Metal` externalMemoryMode)
  - Confirmed live `SurfaceFlinger`: `GLES: Google (Apple), Android Emulator OpenGL ES Translator (Apple M4), OpenGL ES 3.0 (4.1 Metal - 90.5)`
  - Confirmed live display: `Physical size: 1280x800`, `Physical density: 160`, SDK `37`, ABI `arm64-v8a`
- **OSDK 6-Gate Admission / Lease**:
  - Admission: `adm-2026-12-06T16-37-28-030Z-bb525f8c6731` (all 6 verdicts `allow`, target `/Volumes/261201/archive/awai-drive-vm`)
  - Lease: `lease-2026-12-06T16-37-28-030Z-a57d01a29fbf`
- **Branch / Base**: `organizer/awai-4309-murakumo-generate-binder` stacked on `origin/organizer/awai-4309-murakumo-binder-vm-qa` (`1314d362`, PR `#695`, related to PR `#692`, `AWAI-4258`, `AWAI-4309`)

---

## 1. Implementation Summary

### `packages/awai-inference-broker/`
- Added `getActiveSessionId(long nowEpochMs)` to `VmSessionVerifier` / `InMemoryVmSessionVerifier` and exposed non-sensitive `activeSessionId` in `InferenceBrokerEngine.getBrokerStatusJson(int callingUid)` (only to OS-attested allowlisted callers; zero tokens or secrets returned).
- Added single-use (`oneTime`) support to `ConsentRecord` and atomic consumption on first match in `InMemoryConsentStore` so per-operation consent tokens cannot be replayed (`CONSENT_REQUIRED`, `0` extra backend executions on replay).
- Added broker-process-internal `validateConsentPreconditions(...)` and `issuePerOperationConsent(...)` on `InferenceBrokerEngine` (never exposed over AIDL; uses `SecureRandom`, binds strictly to `(callerPackage, operation, pinnedModel, activeSessionId)`, and never logs `consentId`).
- Added signature-protected, `FLAG_SECURE`, `excludeFromRecents="true"` `AwaiInferenceConsentActivity` (`ACTION_REQUEST_CONSENT`) so the broker itself obtains explicit human confirmation before minting a one-time consent token (zero prompt text is passed to or shown in the consent dialog).
- Added `AwaiInferenceBrokerClient.createVerifiedConsentIntent(...)` requiring `isBrokerTrustedAndInstalled()` + `PackageManager.SIGNATURE_MATCH` + `network.awai.permission.INFERENCE_BROKER` + explicit `ComponentName`.

### `apps/murakumo/`
- **`BinderBrokerBridge.kt`**:
  - Added dedicated `inferenceExecutor` background executor (UI thread never blocks / ANRs).
  - Implemented `generateViaBroker(context, prompt, maxTokens, consentToken, modelId, vmSessionId)` with lowercase UUID `requestId` (fixing the Slice 3 `"murakumo-" + UUID` format mismatch against `InferenceRequest.UUID_PATTERN`), strict fail-closed error mapping to fixed `ErrorCodes.kt` codes (`broker-unavailable`, `runtime-unavailable`, `broker-consent-required`, `broker-session-expired`, `model-not-allowed`, `caller-denied`, `invalid-request`, `empty-result`, `inference-failed`), and zero logging/printing/network APIs.
- **`InferencePlugin.kt` & `ErrorCodes.kt` & `AndroidManifest.xml`**:
  - Added `@Command fun generateViaBroker(invoke)` and routed `action == "generate"` with `route == "broker"` / `action == "generate-via-broker"` through `startBrokerGenerate(...)` + `@ActivityCallback fun brokerConsentResult(...)`.
  - Added `ACTION_BIND` and `ACTION_REQUEST_CONSENT` `<queries>` entries while strictly preserving **zero `android.permission.INTERNET`**, `allowBackup="false"`, and `usesCleartextTraffic="false"`.
- **`client/broker-status.js`, `client/app.js`, `client/index.html`, `client/app.css`**:
  - Added pure routing & presentation helpers `selectGenerationRoute`, `describeGenerationEngine`, and `describeBrokerError` (EN + JA).
  - When no local in-process GGUF model is loaded and the authenticated Binder Broker reports a ready pinned model (`gemma3-4b-local`), clicking `Generate` invokes the authenticated Binder Broker and renders the returned text + truthful engine badge (`Generated via In-VM Vulkan (Apple M4 via Binder)`) in `Result` (`#result-engine`).
  - When the broker refuses (`CONSENT_REQUIRED`, `UNAUTHORIZED_CALLER`, `SESSION_EXPIRED`, `MODEL_NOT_ALLOWED`, `RUNTIME_UNAVAILABLE`) or is disabled, clears stale output/badge and displays an honest, localized high-contrast (`var(--awai-error)`) error with zero stack traces and zero cloud fallback.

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
  queries intent action=network.awai.inference.broker.ACTION_REQUEST_CONSENT

apksigner verify --print-certs:
  V2 Signer SHA-256: 1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061 (matches QA Binder Broker)
```

---

## 3. Live Awai VM End-to-End Verification (`emulator-5564`, `1280×800`)

> **Qualification honesty note**: This live VM verification exercised real cross-process Android Binder IPC between the rebuilt `network.awai.murakumo` APK and the signed QA Binder Broker APK (`network.awai.inference.broker/.qa.QaAwaiInferenceBrokerService` + `AwaiInferenceConsentActivity`) with real OS-attested UID/signature verification, real per-operation consent UI, and deterministic sentinel runtime `in-vm-ollama-vulkan-qa` (to assert zero prompt/response leakage in `logcat`). Full GGUF model inference via a live in-VM `ollama serve` daemon (`InVmOllamaRuntimeClient`) remains tracked separately.

### Broker QA Suite (`verify_vm_apk.py --serial emulator-5564`)
- **10/10 PASS**: Real cross-process Binder IPC, all 5 `AWAI-4309` negative cases with `0` backend executions, `0` FATAL/ANR, `0` secret leaks.

### Murakumo Normal UI Interactive `Generate` Flow (17/17 Live Assertions PASS)
1. **Explicit Consent Denial (`Cancel` on `AwaiInferenceConsentActivity`)**:
   - Prompt entered: `AwaiBinderGenPrompt4309` -> tapped `Generate` -> broker `FLAG_SECURE` `AwaiInferenceConsentActivity` appeared with `Allow Murakumo to generate text locally using In-VM Vulkan (gemma3-4b-local)? Nothing leaves this device.` (zero prompt text on dialog).
   - Tapped `CANCEL` -> Murakumo displayed high-contrast error `Consent required. Generation was cancelled and nothing was executed.` (`.agent-output/vm-murakumo-generate-consent-denied.png`) with `0` backend executions.
2. **Explicit Consent Grant (`Allow`) -> Live Cross-Process Binder Generation**:
   - Tapped `Generate` -> tapped `ALLOW` -> Broker minted a one-time consent token and executed `inference.generate` over cross-process Binder (`dumpsys activity services` confirmed `Client AppBindRecord{... network.awai.murakumo}` bound to `QaAwaiInferenceBrokerService`).
   - Screenshot & UI XML (`.agent-output/vm-murakumo-generate-result.png`, `.agent-output/vm-murakumo-generate-result-ui.xml`) confirmed:
     - Status: `Done`
     - Truthful engine badge: `Generated via In-VM Vulkan (Apple M4 via Binder)`
     - Rendered output in `Result`: `SENSITIVE-VM-OUTPUT-DO-NOT-LOG-9900 [calls=4]`
   - Logcat audit (`.agent-output/vm-murakumo-generate-logcat.txt`):
     - `0` `FATAL EXCEPTION`, `0` `ANR`, `0` `DeadObjectException` / `RemoteException`
     - **`0` occurrences of prompt `AwaiBinderGenPrompt4309`**
     - **`0` occurrences of response `SENSITIVE-VM-OUTPUT-DO-NOT-LOG-9900`**
     - **`0` occurrences of consent token (`consent-`)**
     - Confirmed redacted `AwaiInferenceBroker` audit lines: `op=consent.grant pkg=network.awai.murakumo model=gemma3-4b-local outcome=OK` and `op=inference.generate pkg=network.awai.murakumo model=gemma3-4b-local outcome=OK`.
3. **Broker Disabled (`pm disable-user --user 0 network.awai.inference.broker`)**:
   - Tapped `Generate` -> Murakumo cleared stale result & badge and displayed honest high-contrast error `Broker unavailable. No local model is loaded, and cloud fallback is disabled.` (`.agent-output/vm-murakumo-generate-unavailable.png`, `.agent-output/vm-murakumo-generate-unavailable-ui.xml`).
   - Logcat audit (`.agent-output/vm-murakumo-generate-unavailable-logcat.txt`): `0` `FATAL EXCEPTION`, `0` `ANR`, `0` prompt leaks, `0` backend executions.

---

## 4. Automated Verification Summary

- `JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-inference-broker/test/run_tests.py`: **41 passed, 0 failed** + Android AIDL/Java/ConsentActivity compile OK against `android-37.0`
- `node apps/murakumo/scripts/phi-path-lint.mjs`: **clean** (`17` Murakumo files, `5` Murakumo Net files)
- `npm test --prefix apps/murakumo`: **112 passed, 0 failed**
- `python3 -m unittest apps/murakumo/test/release_check_test.py apps/murakumo/test/binder_broker_contract_test.py`: **25 tests OK** (1 skipped for unbuilt native-pins dir)
- `python3 scripts/check-system-bars.py`: **OK** (14 Tauri apps, 3 Java hosts)
- `python3 packages/awai-system-bars/test/run_tests.py`: **38 passed, 0 failed**
- Emulator stopped cleanly (`0` running emulator processes) and temporary scratch `/Volumes/261201/archive/awai-drive-vm/vm-slice4a-qa/` removed cleanly.
