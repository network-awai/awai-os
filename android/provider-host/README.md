# Owner-internal Android provider host

`network.awai.providerhost` is the minimal separate Android host package for the Sanka
owner-internal provider slice. It is outside `network.awai.murakumo` and
`network.awai.sanka`; neither of those zero-`INTERNET` apps is changed or included in this
package.

## Boundary

- `AndroidManifest.xml` declares `INTERNET`, `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_DATA_SYNC`, and `network.awai.permission.INFERENCE_BROKER` only.
- The host is fixed to `https://mailbox.awai.network`. `network_security_config.xml`
  refuses cleartext and limits the domain to that mailbox host. There is no remote
  inference endpoint or model download in this package.
- `ProviderHostPorts` defines injected interfaces for outbound mailbox transport,
  device-local inference, non-exportable signing, seal-key access, foreground control,
  and visible native consent. `ProviderMailboxTransport` implements the transport port
  using only the fixed `https://mailbox.awai.network` origin, HTTPS, `Proxy.NO_PROXY`,
  no redirects, a 32-lowercase-hex topic, a 64-byte to 64-KiB base64url ciphertext body,
  and a 30-second maximum poll timeout. It sends one outbound pull and has no alternate
  origin or remote inference path. It never logs or persists a prompt, output, key, topic,
  or body. `MurakumoLocalInference` implements the inference port over an injected
  local-only `Boundary`; it accepts only `llama.cpp`, 8192 prompt bytes, 256 output tokens,
  65536 output bytes, and has no URL, socket, proxy, or remote-provider argument.
- `ProviderConsentActivity` shows the mailbox, topic, and expiry. Only a tap on its
  Offer button passes a visible consent ticket to the injected controller. No file,
  network message, model result, lifecycle callback, or default state can publish an
  Offer.
- `ProviderForegroundService` is a `dataSync` foreground shell. Pause, withdraw, stop,
  and service destruction call the injected controller's `stopPolling()` and remove the
  foreground notification. `ProviderControlReceiver` is not exported.
- `dapps/sanka/host/sanka/host.cljs` is the host-side lifecycle adapter. It requires a
  one-use native consent ticket, delegates publish/pause/withdraw/poll to `sanka.bridge`,
  and exposes no transport, inference, signer, or seal-key function. `sanka.bridge` and
  `sanka.provider` retain all admission, consent, CID, signature, sealing, and replay
  decisions. Pause, withdraw, and service stop call the transport's `cancel()` before
  stopping the foreground controller, so an active outbound pull is disconnected and the
  next poll cannot run. `bridge-adapters` is the narrow map builder that gives the reviewed
  bridge only `post!`, `subscribe!`, `infer`, `sign`, and `did` callbacks; signer and seal
  key material remain explicitly injected.

The native local-inference boundary is the existing independently signed Binder broker, not
Murakumo's same-signature Activity allowlist. `AndroidBrokerBoundary` reuses
`packages/awai-inference-broker`'s `AwaiInferenceBrokerClient` directly. That client verifies
the broker package and current APK signer SHA-256 before bind and on connect, rejects past and
multi-signer certificates, and invalidates consent state on disconnect or package change.
`ProviderHostInferenceActivity` launches the broker-owned person-tap consent Activity directly
through a broker-verified explicit intent, because the broker binds its single-use grant to
its OS-attested calling package. `ProviderHostInferenceActivity` is non-exported, keeps prompts in
memory, refuses before generation without an explicit consent grant, and makes at most one
broker generation call with fixed error codes. `MurakumoLocalInference` validates prompt,
token, output, engine, and session bounds around that boundary. There is no remote fallback.

The checked-in `ProviderHostBuildConfig` is fail-closed with an empty broker certificate pin.
`android/provider-host/build.py` requires a 64-hex current broker certificate SHA-256 and
generates the build config only inside `.agent-output/provider-host/stage/`; a missing or
malformed pin stops the build. The broker's `BrokerBuildConfig.PROVIDER_HOST_SIGNER_SHA256`
and `SignerPinConfig.forProviderHostSpec` require the exact `network.awai.providerhost` package
pin alongside the existing caller allowlist. Existing Rodo/Karute/Murakumo entries are not
widened or changed. No private key or keystore identifier is stored in either config.

## Build and checks

```bash
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action provider-host-build
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
# javac + java HostAdapterTest, the two contract unittests, then the four nbb host tests in dapps/sanka
node android/desktop/pc-ab-device/osdk/build-ops.mts function run-tests \
  --param suite=provider-host
# Direct local equivalents used for the boundary-pin evidence run:
python3 android/provider-host/build.py --broker-signer-sha256 <64-hex-current-broker-cert>
mkdir -p .agent-output/provider-host/test-classes
javac --release 8 -encoding UTF-8 -d .agent-output/provider-host/test-classes \
  packages/awai-inference-broker/android/src/network/awai/inference/broker/{BrokerJson,BrokerTrustState,CallerIdentity,InferenceError,InferenceErrorCode,InferenceOperation,InferenceRequest,InferenceResponse,SignerPinConfig,SigningCertValidator}.java \
  android/provider-host/src/network/awai/providerhost/{ProviderHostConfig,ProviderHostPorts,ProviderMailboxTransport,MurakumoBrokerBoundary,MurakumoLocalInference}.java \
  android/provider-host/test/HostAdapterTest.java
java -cp .agent-output/provider-host/test-classes network.awai.providerhost.HostAdapterTest
python3 -m unittest -v android/provider-host/test/contract_test.py
python3 -m unittest -v dapps/sanka/test/android_bridge_contract_test.py
cd dapps/sanka
nbb -cp src:host:test/host test/host/host_test.cljs
nbb -cp src:host:test/host test/host/bridge_test.cljs
nbb -cp src:host:test/host test/host/provider_test.cljs
nbb -cp src:host:test/host test/host/adapter_test.cljs
```

The build script uses installed SDK build tools and signs a debug APK under
`.agent-output/provider-host/`; it never installs, connects to a device, or deploys.
Host/static and pure-JVM tests prove the package boundary, adapter limits, cancellation,
caller/pin contract, exact-once local generation, fixed refusal codes, and injected seams.
The Android source also compiles against the broker AIDL and Android 37 SDK without an install.

## Open real-device gates

No claim is made for Android Keystore hardware backing, a non-exportable P-256 node key,
real HTTPS mailbox connectivity, foreground notification acceptance, a visible consent tap by
a person, Cuttlefish/physical-device installation, negative device controls, or end-to-end
receipt delivery. Those require a later device-qualified implementation and acceptance run.
