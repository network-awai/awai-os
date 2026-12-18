# Owner-internal Android provider host

`network.awai.providerhost` is the minimal separate Android host package for the Sanka
owner-internal provider slice. It is outside `network.awai.murakumo` and
`network.awai.sanka`; neither of those zero-`INTERNET` apps is changed or included in this
package.

## Boundary

- `AndroidManifest.xml` declares `INTERNET`, `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_DATA_SYNC`, and `network.awai.permission.LOCAL_INFERENCE` only.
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

The local-inference adapter does not directly open Murakumo's Activity or bind its Binder
broker. `network.awai.providerhost` is not in Murakumo's signature-matched caller allowlist,
and the checked-in Binder broker policy is fail-closed with an empty caller allowlist. The
native `Boundary` therefore remains an explicit build/device prerequisite: bind it to the
existing local `packages/awai-inference` Activity contract or to the independently signed
broker client, pin `network.awai.providerhost` by package and current signing-certificate
SHA-256 in that selected provider policy, and qualify that exact device build. No remote
endpoint is accepted as a substitute.

## Build and checks

```bash
python3 android/provider-host/build.py
mkdir -p .agent-output/provider-host/test-classes
javac --release 8 -encoding UTF-8 -d .agent-output/provider-host/test-classes \
  android/provider-host/src/network/awai/providerhost/ProviderHostConfig.java \
  android/provider-host/src/network/awai/providerhost/ProviderHostPorts.java \
  android/provider-host/src/network/awai/providerhost/ProviderMailboxTransport.java \
  android/provider-host/src/network/awai/providerhost/MurakumoLocalInference.java \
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
and injected seams only.

## Open real-device gates

No claim is made for Android Keystore hardware backing, a non-exportable P-256 node key,
the native Murakumo Activity/Binder `Boundary` binding, real HTTPS mailbox connectivity,
foreground notification acceptance, a visible consent tap by a person, Cuttlefish/device
installation, or end-to-end receipt delivery. Those require a later device-qualified
implementation and acceptance run.
