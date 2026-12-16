# Awai OS eSIM / NTN Abstraction & Android 17 Cuttlefish Harness (`AWAI-3898`)

Self-contained, fail-closed AOSP telephony boundary layer and Android 17 Cuttlefish virtual verification harness for:

- **`EuiccManager` / System LPA (`GSMA SGP.22`)** (`src/euicc-lpa.mts`): profile download, enable, disable, delete, and MEP (Multiple Enabled Profiles) port switching with mandatory fresh `OwnerConsentReceipt` and reviewed SM-DP+ host/SPKI pinning.
- **`CarrierConfig` NTN Overlay & UICC Carrier Privileges** (`src/carrier-config.mts`, `android/res/xml/carrier_config_ntn_cuttlefish.xml`): ARA-M/ARF signing certificate SHA-256 verification and strict epistemic separation between Cuttlefish test PLMN (`00101`) and unverified commercial MNO descriptors.
- **`SatelliteManager` / `ISatellite` AIDL Abstraction (`3GPP Rel-17 NTN`)** (`src/satellite-aidl.mts`, `android/aidl/network/awai/esim/IAwaiEsimNtnBridge.aidl`): availability, `NtnSignalStrength` (`0..4`), state machine, and bounded (`<= 300 B`) datagram transfer.
- **Device Inventory Real-Device Acceptance Gate (`owner-gates-2` #8)** (`src/device-inventory-gate.mts`): validates against `android/desktop/pc-ab-device/osdk/device-inventory.json` and requires Comet Q or Lab LAN confirmation of `serialSha256`, `abi`, `imageSha256`, and real eUICC hardware.
- **Android 17 Cuttlefish Virtual Harness (`ADR-0011`)** (`src/cuttlefish-harness.mts`): deterministic offline (`externalEgressBytes = 0`) positive & negative conformance runner.

## Fail-Closed Invariants

1. **`:spacex/moto-g05-no-native-esim-claim`**: `moto g05 (lamul_gjpn)` has physical nano-SIM × 2 ONLY (zero built-in eUICC, zero 5G, zero 3GPP Rel-17 NTN). Every eSIM or NTN operation on `moto-g05-lamul` fails closed immediately with `HARDWARE_EUICC_UNSUPPORTED` / `HARDWARE_NTN_UNSUPPORTED` and `0` backend invocations.
2. **Green-Cross (`ADR-2608130100`)**: `egressPermitted` defaults to `false`; unreviewed, SSRF/IP, or `*.gftd.*` SM-DP+ hosts are rejected fail-closed (`UNREVIEWED_SMDP_HOST`); live satellite enable/transmit fails closed (`EGRESS_DENIED_BY_DEFAULT`) outside Cuttlefish local loopback demo mode.
3. **Owner-Gate Isolation (`AWAI-3896` / `item:1052`)**: autonomous external operator registration is unconditionally blocked (`EXTERNAL_REGISTRATION_FORBIDDEN`, `requiresOwner: true`).
4. **Credential Cards (`ADR-0093`)**: raw `LPA:1$` activation codes, matching IDs, confirmation codes, ICCIDs, and datagram plaintext are never logged or retained in audit receipts (SHA-256 digests only).
5. **Real-Device vs Virtual Separation (`owner-gates-2` #8)**: `gad-cuttlefish` (`kind: "android-virtual"`) passes virtual harness verification ONLY and is rejected for `real-device-acceptance` (`VIRTUAL_DEVICE_NOT_REAL_ACCEPTANCE`). Real eUICC/NTN handset acceptance awaits a Comet Q or Lab LAN inventoried eUICC-capable device (e.g., Pixel 9/10 or removable eUICC card).

## Running Tests & Harness

```
node --test packages/awai-esim-ntn/test/esim-ntn.test.mts
node packages/awai-esim-ntn/src/cuttlefish-harness.mts --check
```

Zero `.sh` and zero `.mjs` files; executed automatically inside `.awai/ci.json` (`awai-vm/osdk-cicscd-toc`) with `--network=none`.
