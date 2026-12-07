# AWAI-4309 Slice 17 — Independent-Signer Mutual-Authentication IPC Addendum (`463ffb14`) Report

- **Date**: 2026-12-07 JST
- **Branch / Draft PR**: `organizer/awai-4309-real-ollama-uds-packaging` (`network-awai/awai-os#701`, Draft maintained; stacked on `c5389e77`)
- **Spec Reference**: `AWAI-4309#comment-463ffb14-2bb3-4506-b921-39b47b244f0c` / Home Chat handoff `msg_102aa0b646c4` (`Item #1030`)
- **Production Signing Separation (`Item #1028`)**: **STRICTLY PRESERVED** — ZERO production keys generated, ZERO Home/Store keys reused, ZERO 1Password access, ZERO production signing, ZERO distribution/release/deploy/upload.
- **OSDK 6-Gate Admission / Lease**:
  - Admission: `adm-2026-12-07T00-02-33-903Z-1affd1a2865a` (all 6 verdicts `allow`, target `/Users/node/orca/workspaces/awai-os/awai-vm-in-vm-vulkan`)
  - Lease: `lease-2026-12-07T00-02-33-903Z-b523956d2685`

---

## 1. Independent-Signer Mutual-Authentication IPC Implementation Summary

Because Broker (`network.awai.inference.broker`) and Murakumo (`network.awai.murakumo`) use **independent, role-separated signing keys** (`cert_A != cert_B`), all same-signature-only IPC assumptions have been eliminated and replaced with strict mutual certificate-pin authentication:

1. **Same-Signature-Only Dependencies Removed**:
   - `packages/awai-inference-broker/android/AndroidManifest.xml`: removed same-signature-only `android:protectionLevel="signature"` and `android:permission="network.awai.permission.INFERENCE_BROKER"` on `<service>` and `<activity>` so base manifests never block independently signed clients; retained `INTERNET=0`, `usesCleartextTraffic="false"`, `allowBackup="false"`, and `excludeFromRecents="true"` on `AwaiInferenceConsentActivity`.
   - Release Broker packaging (`packages/awai-inference-broker/scripts/build_android_ollama_uds.py` and `packages/awai-inference-broker/test/verify_vm_apk.py`) layers optional `android:protectionLevel="signature|knownSigner"` (`0x08000002`) with build-time injected `android:knownCerts="@array/awai_inference_broker_known_signers"` (uppercase SHA-256 of allowed independent caller pins), never relying on manifest permission alone and never emitting same-signature-only `signature` (`0x2`).
   - `AwaiInferenceBrokerClient.java`: completely removed `PackageManager.checkSignatures()` equality and `PermissionInfo.PROTECTION_SIGNATURE` checks.
2. **Client-Side (Murakumo) Verification & Invalidation**:
   - `AwaiInferenceBrokerClient.java` + `BrokerTrustState.java` + `SigningCertValidator.java`:
     - Explicit fixed Broker package (`network.awai.inference.broker`) and fixed `ComponentName` (`AwaiInferenceBrokerService` for bind, `AwaiInferenceConsentActivity` for consent) validated via `getServiceInfo()`/`getActivityInfo()` — **zero implicit intent resolution** (`resolveService()`/`resolveActivity()` removed).
     - Extracts current APK signing certificate SHA-256 strictly via `SigningInfo.getApkContentsSigners()` (`!hasMultipleSigners()` and `signers.length == 1`), **strictly NOT `getSigningCertificateHistory()`**, rejecting multi-signer, past-cert-only, empty, malformed, placeholder, dev-QA (in release), or mismatched pins **both pre-bind (`recordPreBind`) and on-connect (`verifyOnConnect`)**.
     - `SignerPinConfig.isValidBrokerSignerPin()` now requires an explicit non-empty 64-hex pin in BOTH `RELEASE` and `DEV_QA` (removing the former empty-pin `SIGNATURE_MATCH` fallback).
     - Tracks installed `(packageName, uid, longVersionCode, currentSignerSha256)` via `verifyConnectedUnchanged()` on every IPC call and `isBound()`.
     - Invalidates cached connection and bumps a monotonic `invalidationEpoch` / `connectionEpoch` on `onServiceDisconnected`, `onBindingDied`, `onNullBinding`, `RemoteException`, and Broker package update/change (`ACTION_PACKAGE_REPLACED` / `CHANGED` / `REMOVED` / `FULLY_REMOVED` / `RESTARTED` monitor in `BinderBrokerBridge.kt`, plus `onResume` verification).
     - `InferencePlugin.kt` binds `PendingBrokerRequest` to `brokerEpoch` and clears/rejects pending consent with `broker-session-expired` if Broker disconnects or updates before `brokerConsentResult` completes.
3. **Broker-Side Verification & Build-Time Fail-Closed Guards**:
   - `AwaiInferenceBrokerService.java` captures `Binder.getCallingUid()` strictly before `Binder.clearCallingIdentity()`, delegates default pin resolution to checked-in fail-closed `BrokerBuildConfig.java` (`RELEASE`, empty pin spec -> 0 callers admitted) while keeping the fixed canonical `AwaiInferenceBrokerService` component name across all builds.
   - `AndroidCallerVerifier.java` + `CallerIdentityResolver.java` + `SigningCertValidator.java`:
     - Verifies same Android user via `UserHandle.getUserHandleForUid(callingUid).equals(Process.myUserHandle())`.
     - Resolves packages via `PackageManager.getPackagesForUid(callingUid)` and **unconditionally rejects shared UIDs (`packages.length != 1`)** and unresolvable UIDs (`null` or empty), even when a caller supplies a matching `declaredPackageHint`.
     - Verifies `(allowedPackage, currentSignerPin)` using ONLY `SigningInfo.getApkContentsSigners()` (`!hasMultipleSigners()`, `length == 1`, zero `getSigningCertificateHistory()`).
   - `InferenceBrokerEngine.handleJsonRequest()` authenticates `callingUid` BEFORE parsing untrusted request JSON, and `validateConsentPreconditions()`/`issuePerOperationConsent()`/`getBrokerStatusJson()` authenticate caller identity BEFORE consent issuance, model listing, or inference execution (`0` backend executions on refusal).
   - Murakumo `apps/murakumo/src-tauri/gen/android/app/build.gradle.kts` (`:app:verifyReleaseBrokerSignerPin` accepting `-PawaiBrokerSignerSha256` / `AWAI_BROKER_SIGNER_SHA256` or fallback `AWAI_RELEASE_SIGNER_SHA256`) and Broker `build_android_ollama_uds.py` (`--caller-pins` / `AWAI_BROKER_ALLOWED_CALLER_PINS`) both fail closed on missing, empty, malformed, placeholder, or dev-QA (`1c73b625...`) pins in release builds.

---

## 2. Unit & Contract Test Results (100% PASS)

| Suite | Command | Result |
| --- | --- | --- |
| Broker manifest/contract checks | `python3 packages/awai-inference-broker/test/run_tests.py` | **15/15 PASS** |
| Broker host JVM unit tests (`-Xlint:all -Werror`, incl. `indep-1..17`) | `python3 packages/awai-inference-broker/test/run_tests.py` | **75/75 PASS** |
| Broker Android AIDL + Service/Client compile (`android-37.0`) | `python3 packages/awai-inference-broker/test/run_tests.py` | **PASS (0 warnings)** |
| Murakumo Gradle JVM unit tests (`BrokerIndependentSignerTest`, `ImageHashTest`, `RunningJobTest`) | `./gradlew :app:testArm64DebugUnitTest --rerun-tasks` | **PASS (`BUILD SUCCESSFUL`, Gradle 9.6.1 config cache clean)** |
| Murakumo Python contract & release tests | `python3 -m unittest discover -s apps/murakumo/test -p '*_test.py' -v` | **24 PASS, 0 FAIL** (`1` skipped: `NativePins.test_negative_controls` requires local pre-staged C++ `jniLibs`) |
| Murakumo JS + CLJC/CLJS + PHI path lint tests | `cd apps/murakumo && npm test` | **114/114 PASS** |
| Unified benchmark comparator unit tests | `python3 -m unittest packages/awai-inference-broker/test/compare_unified_benchmark_test.py -v` | **6/6 PASS** |

---

## 3. Fail-Closed Release Pin Guard Proofs & Unsigned Release Candidate APKs

### 3.1 Fail-Closed Release Guard Verification

- **Murakumo Gradle (`:app:verifyReleaseBrokerSignerPin`)**:
  - Empty pin (`AWAI_BROKER_SIGNER_SHA256="" AWAI_RELEASE_SIGNER_SHA256=""`): **BUILD FAILED** (`AWAI_BROKER_SIGNER_SHA256 (-PawaiBrokerSignerSha256) or AWAI_RELEASE_SIGNER_SHA256 (-PawaiReleaseSignerSha256) must be a valid 64-hex independent Broker publisher certificate SHA-256 ... refused fail-closed for release builds`).
  - Malformed pin (`-PawaiBrokerSignerSha256=not-hex`): **BUILD FAILED** (same fail-closed exception).
  - Dev-QA pin (`-PawaiBrokerSignerSha256=1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061`): **BUILD FAILED** (same fail-closed exception).
  - Synthetic non-production Broker pin A (`3a7f9c12e4b85d06a12f4c89e7b35d12a6c8e0f123456789abcdef0123456789`): **BUILD SUCCESSFUL**.
- **Broker Packager (`build_android_ollama_uds.py --build-unsigned-broker-apk ... --profile release`)**:
  - Empty `--caller-pins ""`: **exit 1** (`FAIL: unsigned broker APK refused fail-closed for profile=release reason=release-pin-missing`).
  - Malformed `--caller-pins "network.awai.murakumo=badhex"`: **exit 1** (`reason=release-pin-invalid-format`).
  - Dev-QA `--caller-pins "network.awai.murakumo=1c73b625..."`: **exit 1** (`reason=release-pin-dev-qa-forbidden`).
  - Synthetic non-production Murakumo pin B (`network.awai.murakumo=8d4e2b91c5a70f34e91b6d28c4f7a305b1d9e2c4680ace13579bdf24680ace13`, `B != A`): **PASS**.

### 3.2 Unsigned Release Candidate APKs & Static Inspection

Built into `/Volumes/261201/archive/awai-drive-vm/slice17-ipc/unsigned/` using distinct synthetic non-production test pins (`Broker pin A != Murakumo pin B`, zero signing keys touched; scratch directory deleted after recording digests):

| Artifact (UNSIGNED) | Byte Size | SHA-256 Digest | `INTERNET` Perm | `usesCleartextTraffic` / `allowBackup` / `debuggable` | Same-Sig-Only `signature` (`0x2`) | Signing State |
| --- | ---: | --- | :---: | :---: | :---: | :---: |
| `awai-inference-broker-arm64-release-unsigned.apk` (with real `ollama v0.40.21` + `llama-server b12973` + `libggml-vulkan.so` in `lib/arm64-v8a/`) | `97,632,391` | `84a6957f0e5bb482981739dbb9aec31b1d335e7aa99bacb25f7c2e67a804ec35` | **0** | `false` / `false` / `false` | **NO** (`protectionLevel=0x08000002` = `signature\|knownSigner`, `knownCerts=@0x7f010000` -> `[8D4E2B91...0ACE13]`) | **UNSIGNED** (`apksigner`: `Missing META-INF/MANIFEST.MF`) |
| `murakumo-arm64-release-unsigned.apk` (`:app:assembleArm64Release -x rustBuildArm64Release`, R8 minified + `lintVitalArm64Release` PASS, `-PawaiBrokerSignerSha256=<pinA>`) | `2,297,071` | `b8d003e7d2688c5dc09a73e72c7973a4c3f524588e0ff4e9b82256f2c4e49901` | **0** | `false` / `false` / `false` | **N/A** (`uses-permission INFERENCE_BROKER` + explicit `<queries>` for `network.awai.inference.broker`) | **UNSIGNED** (`apksigner`: `Missing META-INF/MANIFEST.MF`) |

Additional static verification details:
- **Broker APK bundled ARM64 binaries (`lib/arm64-v8a/`, 11 stripped ELF files)**: `libollama.so` (`41,616,288` B, SHA-256 `4a994edb73d3e832a27c93a8ca9e0309c2f14a98fc8b507d758657c2bce823ca`), `libllama_server.so` (`4,728` B, SHA-256 `1736790ff794e231ace2a86aec98f81353c30a0fae4fcab818eab581932bcc31`), `libggml-vulkan.so` (`37,113,504` B, SHA-256 `34c8da76111910628a2fddc8c55d2dae70791e53d84154979d4565aac35917f6`), plus `libllama.so`, `libllama-common.so`, `libllama-server-impl.so`, `libmtmd.so`, `libggml.so`, `libggml-base.so`, `libggml-cpu.so`, `libc++_shared.so`.
- **16 KB page alignment**: `zipalign -c -P 16 -v 4 awai-inference-broker-arm64-release-unsigned.apk` -> **Verification successful** (every `.so` offset is 16 KB aligned).
- **Murakumo release checks**: `python3 apps/murakumo/scripts/check-release.py --source` -> **PASS**; `python3 apps/murakumo/scripts/check-release.py --no-internet` -> **PASS**. *(Note: Murakumo's unsigned APK above was assembled with `-x rustBuildArm64Release` to statically verify the Kotlin/Java/AIDL/R8/manifest/pin-guard release artifact because `rustup` Android cross-targets and C++ `libawai_llama.so` were not staged on this host; full production Murakumo release signing integrates CI-built pinned native libraries per `apps/murakumo/native-pins.json`.)*

---

## 4. Synthetic Independent-Signer Fixture Search & Isolated Live VM Gate Verdict (**CASE B — HELD**)

Per Home Chat handoff `msg_102aa0b646c4`:
> *"承認済み既存の独立合成署名fixtureが確認できた場合のみ隔離VM正負対照を実施し、AWAI-4309に候補head・両SHA・試験結果・残件を記録してください。fixture未確認時はVM署名試験を保留し静的検査の可否を別記。重複起動、製品鍵生成・流用・署名・配信なし。"*

### Exhaustive Fixture Search Performed (Metadata Only, Zero Secrets Read)
1. **Repository (`network-awai/awai-os`)**:
   - `find . -name '*.p12' -o -name '*.keystore' -o -name '*.jks'`: **0** files found.
   - `android/test/sign-qa.mjs`: only creates a single same-signer `qa.p12` (`itonami == murakumo`), and `.agent-output/qa-signing/qa.p12` does not exist.
   - `android/release-signing/keys/`: public Ed25519 manifest keys only (`release-2026-11.pub`, `release-2026-12.pub`).
2. **Host `~/.android/`**:
   - `~/.android/debug.keystore`: **1** standard Android SDK dev-QA debug keystore (`1c73b625...`).
   - `~/.android/awai-store-dev/`: Store catalog/pointer/root dev keys (`catalog.p12`, `pointer.p12`, `root.p12`) — NOT an approved Broker/Murakumo APK synthetic signing fixture pair (untouched).
3. **External SSD `/Volumes/261201/archive/awai-drive-vm/` & Shared Workspace**:
   - **0** approved independent synthetic signing keystores found; `memory/release-artifacts/` is not present on this host.

### Verdict
- **Case B — Isolated Live VM Independent-Signer Signing Matrix HELD**: Only `1` existing non-production Android APK keystore (`~/.android/debug.keystore`) exists on this host; no approved second synthetic signing fixture (`A != B`) is confirmed. In strict compliance with `msg_102aa0b646c4`, no unapproved synthetic keystore was fabricated, no Store/Home key was reused, and no production key was touched.
- **Static & Unit Verification Verdict**: **ALL PASS** (full independent-signer `A != B` positive/negative verification executed in host JVM unit tests + full static inspection and fail-closed pin-guard verification on both unsigned release candidate APKs).

---

## 5. Remaining Items / Next Actions for `AWAI-4309` & `Item #1028`

1. **Live Isolated VM Independent-Signer Positive/Negative Matrix (Held on Fixture Availability)**:
   - Unblock by providing either (a) an owner/AwaiSpec-approved second non-production synthetic QA keystore (`Fixture B != ~/.android/debug.keystore`), OR (b) the approved public certificate SHA-256 pins and signed test APKs from `Item #1028`.
   - Once available, execute the 6-case live isolated Android 37 ARM64 Awai VM matrix (positive `B -> A` end-to-end Vulkan generation + wrong Broker pin, wrong Murakumo pin, unauthorized signer `A` for `network.awai.murakumo`, valid signer `B` on non-allowlisted package, direct cross-UID `0600` UDS `EACCES`, and consent denied -> 0 backend executions).
2. **Production Public Certificate SHA-256 Pin Injection (`Item #1028`)**:
   - Once production publisher roles for `network.awai.inference.broker` (Broker public SHA-256 `A`) and `network.awai.murakumo` (Murakumo IPC public SHA-256 `B`) are finalized under `Item #1028`, inject `-PawaiBrokerSignerSha256=<prod_A>` into Murakumo release builds (with pinned `native-pins.json` + Rust arm64 libs) and `--caller-pins "network.awai.murakumo=<prod_B>"` into `build_android_ollama_uds.py --build-unsigned-broker-apk --profile release`, then sign each APK with its respective 1Password release key.
3. **PR `#701` Status**: Draft maintained; clean regular commit pushed (no force-push, no merge).

---

## 6. Post-Run Host & Disk Hygiene

- `/Volumes/261201/archive/awai-drive-vm/slice17-ipc/`: **deleted cleanly** (`SSD_SCRATCH_CLEAN`).
- `/Volumes/261201/` top-level: strictly `archive/` and `worktrees/`.
- Disk free space: `jacob:/` = **`24 GiB`** free (`> 15 GiB` and `59%` free), `/Volumes/261201` = **`922 GiB`** free (`2%` used).
- Processes: **`0`** running emulators, **`0`** host `ollama` / `llama-server` processes.
