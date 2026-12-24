# Attestation keys: no request leaves the device (AWAI-4345)

Date: 2026-12-25. Device: disposable Cuttlefish on `gad` (AOSP 17, x86_64, test keys) with the Awai packages of this branch.
No real device was used.

## The setting

AOSP has a service, `com.android.rkpdapp`, that fetches attestation keys from a server. The server name is the property
`remote_provisioning.hostname`. When it is empty, the service stops before it opens a connection. Some device trees set a
Google server; Cuttlefish's does (`preprod-remoteprovisioning.googleapis.com`). The 7735HS image RC 148 has no such property.
`framework-defaults-overlay.mk` now sets the empty value in the product, so that a later device tree cannot bring one in
unnoticed, and `test_brand_overlay.py` fails when somebody fills it.

## What was measured

The virtual device had a network, and everything it sent was read on the host's side of its network card for 25 seconds while
both jobs of the service were started by hand (`cmd jobscheduler run -f`).

| Server name | What the service logged | Names it looked up |
| --- | --- | --- |
| empty (the product setting) | `Stopping periodic provisioner: system has no configured server endpoint` | none |
| `keys.control.test` (control, a name that does not exist) | `Requesting data from server. Attempt 1` … `Unable to resolve host "keys.control.test"` | `keys.control.test`, twice |

- The control shows that the measurement would have seen a request.
- The second job of the service, for Widevine certificates, logged `Widevine not supported` both times and sent nothing.
- An independent record of the first start of build 1796450148 (RC 148) on a recorded network lists no key server either:
  [`exposure.json`](../awai-3684-20261224/exposure.json).

Other traffic in the same window went to `connectivitycheck.gstatic.com`, `www.google.com` and `play.googleapis.com`. That is
Android's own check whether the network reaches the internet, not the key service. The product does the same. Replacing it is
a separate change and is not part of this record.

## What still works

An attestation signed by a key that is already in the device. With the empty setting and `rkp_only=0`, a new key with an
attestation challenge gave a chain of three certificates, the first one with the attestation extension. On this virtual device
that key is AOSP's public software test key. `StrongBox` answers "not available", as before.

What does not work: a proof that a third party accepts. That needs a certificate from a source the third party trusts.

## An own source: design, no code

1. **What it would prove.** That a key was made inside a given Awai device, for Awai's own services (pairing, Drive, account
   linking). It would not satisfy apps that only trust Google's root.
2. **What it needs first.** Protected hardware for the keys. RC 148 keeps them in software (`rust_nonsecure`), so an Awai
   certificate would state more than the device can keep. Until that changes, services read the chain and show "software".
3. **How it would work.** One root key, one intermediate per device model and year, and one key per device, written once during
   installation on the owner's bench. The device never fetches keys from a network, so there is no server to run and no list
   of devices that connect. Awai's services check the chain with the reader in `awai-services` (#1458) against the root.
   A lost device is entered in a signed list that ships with the Store catalogue.
4. **The one owner step, when point 2 is met.** Approve the key role `Awai Attestation Root` and let 1Password create it, as
   for the other signing roles in `AGENTS.md`. Nothing is needed from the owner before that.
