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
  and visible native consent. No network, model, key, sealing, admission, CID, signature,
  or replay implementation lives in this host.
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
  decisions.

## Build and checks

```bash
python3 android/provider-host/build.py
python3 -m unittest -v android/provider-host/test/contract_test.py
python3 -m unittest -v dapps/sanka/test/android_bridge_contract_test.py
cd dapps/sanka
nbb -cp src:host:test/host test/host/host_test.cljs
nbb -cp src:host:test/host test/host/bridge_test.cljs
nbb -cp src:host:test/host test/host/provider_test.cljs
```

The build script uses installed SDK build tools and signs a debug APK under
`.agent-output/provider-host/`; it never installs, connects to a device, or deploys.
Host/static tests prove the package boundary and injected seams only.

## Open real-device gates

No claim is made for Android Keystore hardware backing, a non-exportable P-256 node key,
real HTTPS mailbox connectivity, foreground notification acceptance, a visible consent
tap by a person, Cuttlefish/device installation, or end-to-end receipt delivery. Those
require a later device-qualified implementation and acceptance run.
