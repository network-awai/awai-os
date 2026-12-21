# Store trust keys in the host keychain

Since key list sequence 3 (2026-12-17, codex:awai-pkg-wamei), the Store's root, catalog and pointer keys are
RSA 3072 keys in the login keychain of the 21mbp host. They are created non-extractable: the private key is
generated in the keychain, and no program can read it back out (ADR-0093). Only public keys (X.509
SubjectPublicKeyInfo DER) and signatures leave the keychain. They are RSA keys because the Store verifies
SHA256withRSA (`KeyList.java`), and the Secure Enclave holds only P-256 keys.

| Role | Keychain label (key reference) | Key ID (SHA-256 of the SPKI) |
|---|---|---|
| root | `awai-store-root-20261217` | `90e7742dee3d656ce4dbbd479089d5e2332c08894c65c8707e586dcf03803e29` |
| catalog | `awai-store-catalog-20261217` | `ff4460bb038c5c2fd126454e390dd791264593e46ac5eaab792762ef41d5b5e6` |
| pointer | `awai-store-pointer-20261217` | `14c0686c58dc284882057545ce4fa881b126f072d6ab806b0f6fcf32c035dbc8` |

The same references and fingerprints are registered in KeyCustody (`REGISTERED_RELEASE_KEYS` in
com-junkawasaki/west-manifest `owner-gates-policy.mts`, scheme `rsa-pkcs1v15-sha256`). A publication signed
with them goes through `evaluateKeystoreSignedRelease`.

Build the signer once, to a fixed path. The keychain's access list names the program that created the keys,
so a rebuilt binary has to be approved again on the host:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action build-store-keychain \
  --param out=$HOME/.local/libexec/awai-store-keychain
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

| Task | Command |
|---|---|
| Key list | `android/key-list.py export --keychain LABEL` and `sign --keychain awai-store-root-20261217` |
| Catalog | `android/sign-catalog-envelope.py --keychain awai-store-catalog-20261217` |
| Pointer | `android/publish-latest-pointer.py` (the default is `--keychain awai-store-pointer-20261217`) |
| Store build | `android/build.py` (the default catalog key is `awai-store-catalog-20261217`) |

`awai-store-keychain inspect LABEL` prints the custody facts: bits, `extractable: false` and
`exportRefused: true`.

The p12 files in `~/.android/awai-store-dev` (the sequence-2 keys) are retired, and `build.py` refuses them.
