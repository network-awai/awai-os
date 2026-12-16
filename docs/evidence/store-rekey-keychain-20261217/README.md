# Store re-key to keychain-held keys: audit record (2026-12-17, codex:awai-pkg-wamei)

The owner decided on 2026-12-17 to create new Store signing keys in the 21mbp host keystore and to replace the
trust anchor that devices check. This record holds the publication and its checks. It contains no key
material: only key references (keychain labels), SPKI SHA-256 fingerprints, artifact digests and results.

## Keys (21mbp login keychain, non-extractable RSA 3072)

| Role | Key reference | Public fingerprint (SHA-256 of the SPKI) |
|---|---|---|
| root | `awai-store-root-20261217` | `90e7742dee3d656ce4dbbd479089d5e2332c08894c65c8707e586dcf03803e29` |
| catalog | `awai-store-catalog-20261217` | `ff4460bb038c5c2fd126454e390dd791264593e46ac5eaab792762ef41d5b5e6` |
| pointer | `awai-store-pointer-20261217` | `14c0686c58dc284882057545ce4fa881b126f072d6ab806b0f6fcf32c035dbc8` |

- `awai-store-keychain inspect` reports `extractable: false` and `exportRefused: true` for each key.
- They are registered in KeyCustody (`REGISTERED_RELEASE_KEYS`, scheme `rsa-pkcs1v15-sha256`,
  com-junkawasaki/west-manifest#398).
- A first attempt created three keys that the keychain marked exportable. The signer refused to use them and
  they were deleted unused; they signed nothing, and no private key bytes were read.
- `~/.android/awai-store-dev/catalog.p12` was not used.

## Publication

| Step | Result |
|---|---|
| Artifacts | network-awai/awai-os#1208, merge `2590326abdb850a4b2764c9825126afe0a8061a1`. Key list sequence 3 and catalog r115 in `store/distribution/dev-20261217-r115`. |
| Pre-release verification | `node --test`: r115-keychain-rekey, r114, key-list-reroot, latest-pointer, online and moto-g05-runbook, all pass. `build.py --store-only` builds with `trust` sequence 3 and root `90e7742d…`. |
| Decision | `evaluateKeystoreSignedRelease` (production-deploy, rollback `restore-previous-deploy-version`) for each key: `agent-autonomous-execute`, `requiresOwner: false` (`evaluation.json`; digests `1569b260…`, `0aec2c2c…`, `d76d3abb…`). |
| Publish | network-awai/awai-os#1209, merge `c9e18854e4d7e636c7c30049da93cc798e689a3c`: `store/keys/store-root.der`, `store/latest/keys-envelope.json` (sequence 3), `store/latest/pointer-envelope.json` (sequence 6). The existing `raw.githubusercontent.com` path; no DNS or route change. |
| Live probe | `live-probe.json`: 24 of 24 files match (root, key list, pointer, r115 envelope, 20 APKs). The pointer and catalog signatures verify under root `90e7742d…`. |
| VM | `vm-result.json` (gad, Android 17 Cuttlefish), 17 of 17 steps pass. See below. |
| Rollback | Revert `store/latest/` and `store/keys/store-root.der` to `2590326a`. The sequence-2 public files are kept in `store/keys/retired/`. A Store that already accepted sequence 3 does not go back to sequence 2; it is re-pointed by a new sequence signed with the keychain root. |

## VM check (`android/tests/store-rekey-vm.e2e.mts`)

A Store built from the merged `main` was installed for a throwaway user on the gad Android 17 VM. The user was
removed afterwards; user 0 was not touched, and no Store was installed there.

- The Store trusts key list sequence 3 under root `90e7742d…`.
- "Check online catalog", with Allow pressed in the consent dialog, fetched the published r115 over HTTPS and
  admitted it. The host saved revision 115, and the trusted catalog lists `network.awai.yotei`,
  `network.awai.hozon`, `network.itonami.yotei` and `network.awai.drive` (20 apps).
- `admitOnlineCatalog` refuses the r114 catalog, signed by the sequence-2 catalog key, with
  `refused:catalog-signature`. It refuses a tampered r115 the same way.
- The Store's pointer key accepts pointer sequence 6 and refuses sequence 5, which was signed by the
  sequence-2 pointer key.

## Existing devices

Stores built before this change refuse the sequence-3 list and stop updating until they are re-set up. The
owner accepted this. The steps are in `docs/otehon/store-rekey-device-resetup-20261217.md`.
