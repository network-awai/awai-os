# Delegated OTA signing (AWAI-4298)

The owner sets this up once. After that an agent signs the digests a new OTA build needs (the
top-level vbmeta, the OTA payload, the OTA whole file) without an approval prompt, inside the rules in
[`delegated-sign.py`](delegated-sign.py), and every signature is recorded in a ledger.

**State: in use.** The owner did the setup on 2026-12-06. Builds 1796450119, 1796450120 and 1796450122
were signed through this path (ledger entries 1 to 10).

## What is delegated

| | |
| --- | --- |
| Delegated | `ota-release`: OTA payload digests and the OTA whole-file signature |
| Delegated | `avb-release`: the digest avbtool hands to its signing helper for the top-level vbmeta |
| Delegated | `agent-access-apk`: the APK signature of AwaiAgentAccess (`network.awai.agentaccess`), owner decision 2026-12-08 (AWAI-4349). The build number is the versionCode. |
| Delegated | `platform-apk`, `releasekey-apk`, `home-apk`: the APK keys RC 126 needs, owner decision 2026-12-08 (AWAI-4357). Each signs only the packages listed in `KEYS` (see below). |
| Delegated (`21mbp` Keychain) | `kagitaba-apk`, `burauza-apk`, `inference-broker-apk`: independent APK release keys stored in the `21mbp` macOS login Keychain (ADR-0093, no 1Password prompt), owner decision 2026-12-23 (`orca:item:1550#e30226`, AWAI-4683 / AWAI-4593). Each signs only its own package. |
| Not delegated | UEFI PK and KEK, the Ed25519 release manifest key, any other key |
| Not delegated, how it is signed | The release manifest key is in the owner's vault: `op read ... \| AwaiReleaseSigner sign`, with the owner's approval each time |
| Not part of signing | Publishing an OTA feed to customers. That stays a separate owner approval. |

A key is usable only when the owner copied its item into the delegated vault. Leaving the AVB
item out keeps vbmeta signing on the owner's own approval; the tool then refuses with
"1Password did not return the key document".

## Owner setup (once)

1. In 1Password, create a vault named `Awai Release Signing (delegated)`.
2. Copy the items for the keys you delegate from `Private` into it, keeping their titles:
   - OTA: `Awai OS OTA v0.1 — ota-release Keystore` and `Awai OS OTA v0.1 — ota-release Password`
   - AVB (optional): the document `Awai OS 7735HS Production AVB v2`
3. On 1password.com, create a service account with **read** access to that vault only. Copy the token.
4. Store the token in the macOS Keychain. This is the owner's own step (a HumanStep: an agent never runs it);
   the command asks for the value twice without showing it:

   ```text
   security add-generic-password -s awai-release-signing -a op-service-account -T /usr/bin/security -w
   ```

5. Check: `tokenInKeychain` should be `true`. The OSDK Function reads the ledger state (chain, STOP, 24 h count,
   limit, newest build per key) as `delegated-sign.py check` does; a test keeps the two in step.

   ```sh
   node android/desktop/pc-ab-device/osdk/sign-publish.mts function ledger-status
   ```

The token is typed by the owner. An agent does not create the service account, read the token, or
change Keychain settings.

## Signing

Signing runs only through the Ontology SDK Actions of
[`sign-publish.mts`](../../desktop/pc-ab-device/osdk/sign-publish.mts) (codex:osdk-sign-publish, item 1336).
`delegated-sign.py sign` is their implementation; do not call it directly. `validate` (VALIDATE_ONLY) checks
the ledger chain, the STOP file, the 24 h limit, that the key and use are delegated, that the build is not
older than one already signed, that the digest was not signed before and that the output does not exist, and
prints a receipt. `execute` (VALIDATE_AND_EXECUTE) re-checks the same facts, requires that receipt within
30 minutes, runs `delegated-sign.py sign` once and reads the new ledger line back. The rules below stay in
`delegated-sign.py` and are not changed by the Actions.

A new build is admitted first (`sign-build`: room for its signatures in the limit, a build newer than any
signed with `avb-release` and `ota-release`); each signature then names that run with `--parent-run-id`.

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action sign-build --build 1796450142 --issue AWAI-4296 [--slots 4]
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action delegated-sign --parent-run-id "$BUILD_RUN" \
  --key ota-release --kind ota-payload --digest requests/0.digest \
  --build 1796450142 --issue AWAI-4296 --cert ota-release.x509.pem --out requests/0.sig
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

For the vbmeta use `--key avb-release --kind vbmeta` and `--cert avb-release-v2-public.pem`; the digest is the
SHA-256 inside the PKCS#1 block avbtool passes to its signing helper. For `--kind ota-whole-file` pass
`--artifact OTA.zip` instead of `--digest`: the digest is computed from the archive, so the ledger names the
file that was signed. For an APK pass `--kind apk --artifact unsigned.apk` and the versionCode as `--build`.

## Rules

A request is refused when:

- the key or the use is not in the table above;
- the build number is lower than one already signed with that key in the same stream (production or rehearsal);
- a production OTA or vbmeta build number is in the rehearsal range, or a rehearsal request is anything but the above;
- no Linear issue is named;
- 100 signatures were made in the last 24 hours (a new build needs four; owner decision 2026-12-19, was 12);
- the digest was signed before;
- the certificate or public key is not the pinned one, or the key in the vault does not match it;
- a file named `STOP` exists in the state directory;
- the ledger does not chain (a line was edited or removed).

The ledger line is written before the signature file. Each line carries the key, use, build,
issue, session, digest, signature hash and the hash of the line before it.

### Unshippable builds

Ledger lines are never edited, so a signed build that must not ship is recorded outside the ledger, in
`UNSHIPPABLE` in [`sign-publish.mts`](../../desktop/pc-ab-device/osdk/sign-publish.mts). For those builds the
make-ota-manifest, sign-ota-manifest, upload-release-asset and publish-index Actions refuse to run
(`build-unshippable:<build>`). A withdrawal and an OTA from such a build are still allowed.

| Builds | Reason |
| --- | --- |
| 1796450140, 1796450141, 1796450142 | Privapp boot loop (AWAI-4332): the Updater requests `SCHEDULE_EXACT_ALARM` without a privapp allowlist entry, so system_server crash-loops and the unit never finishes booting. Their GitHub releases are marked withdrawn. |

## Rehearsal builds (owner decision 2026-12-19, item 1341)

A rehearsal build is signed with the production AVB key (`avb-release`) in its own ledger stream. Its build number
is in the reserved range **1796450900 to 1796450999**. The rules:

- **A separate stream.** Rehearsal lines carry `"stream": "rehearsal"`; lines without it are production. Each stream
  has its own newest-build counter, so a rehearsal signature never makes a real RC (1796450142 and up) count as
  older. The production stream refuses any OTA or vbmeta build number in the rehearsal range.
- **Only a whole vbmeta image.** The rehearsal stream signs `--kind vbmeta-image` with `avb-release` and nothing
  else: no OTA payload, no whole file, no APK. The signer reads the image, computes the digest itself, and writes
  the image with the hash and signature in place.
- **The rollback index stays at the production value.** `--reference` names a production vbmeta image. Its digest
  must be a production `avb-release` `vbmeta` line in the ledger. The rehearsal image must not have a higher
  rollback index than the reference, must use rollback location 0, and must carry the same public key. Production
  rollback indexes only rise, so the rehearsal cannot raise a device's rollback floor.
- **Never published.** `make-ota-manifest` marks a rehearsal build's manifest `"rehearsal": true`, and
  `verify-ota` reports the field. `upload-release-asset`, `publish-index`, `feed-pr` and `deploy-feed-worker`
  refuse a rehearsal build number, a marked manifest, or bytes the audit recorded as a rehearsal artifact. Those
  Actions publish only to the pilot feed, and the customer feed is never configured from here. `publish-index.py`
  also refuses a marked manifest, or a `verify-ota` result that does not state the field.
- **Unchanged:** the STOP file, the shared 24 h limit (100), the chained ledger, the pinned public key, and the key
  staying in 1Password. Only the key role and public-key fingerprint are recorded.

The gad path, all through Actions:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action add-img-to-target-files \
  --param tree=... --param otatools=... --param outZip=... \
  --param vbmeta=rehearsal-placeholder --param rollbackIndex=5 --param vbmetaOut=/path/placeholder-vbmeta.img
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action sign-build --stream rehearsal --build 1796450901 --issue AWAI-1336
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action delegated-sign --stream rehearsal --parent-run-id "$BUILD_RUN" \
  --key avb-release --kind vbmeta-image --artifact placeholder-vbmeta.img --reference product-vbmeta-1796450139.img \
  --build 1796450901 --issue AWAI-1336 --cert android/release-signing/delegated/avb-release-v2-public.pem --out signed-vbmeta.img
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action pack-target-files \
  --param tree=... --param outZip=... --param signedVbmeta=signed-vbmeta.img --param signedVbmetaSha256=...
```

`add-img-to-target-files` with `vbmeta=rehearsal-placeholder` gives avbtool the committed production public key
(`avb-release-v2-public.pem`) and a helper that returns 512 zero bytes, so no key is read or made on gad. It restores
`META/misc_info.txt` afterwards. `pack-target-files` accepts only the signed form of the placeholder in that tree.

## Stopping and revoking

| Goal | Action |
| --- | --- |
| Pause | `touch ~/github/workspaces/claude/awai-signing-ledger/STOP` |
| Revoke on this Mac | `security delete-generic-password -s awai-release-signing -a op-service-account` |
| Revoke everywhere | Delete the service account on 1password.com |

## Limits

- The rules run in the caller's own process. They prevent mistakes and leave a record; they do not
  stop a process that already has the token. The boundary is the service account's vault scope,
  1Password's usage report for the service account, and revocation.
- Any process running as the owner on this Mac can read the Keychain item through `security`.
- A payload or vbmeta digest is recorded as given; this tool cannot tell what it came from, and
  it does not see the vbmeta rollback index. Record the artifact's SHA-256 and the rollback index
  on the issue when requesting the signature.
- Compare the ledger with 1Password's service account usage report when reviewing a release.

## Tests

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts function script --spec delegated-sign.tests
```

No key and no 1Password access are needed: the signing path runs with a throwaway key.

## AwaiAgentAccess APK key (AWAI-4349)

The owner decided on 2026-12-08 that this key is kept in 1Password and delegated. It is created once with
`create-apk-key.py`. The key is generated in memory and is never written to disk or printed. Only the public
certificate is written.

The script stores the key as a PEM document in both vaults, the owner's `Private` and the delegated vault.
1Password asks the owner to approve. The script refuses to run if 1Password is not signed in, or if the item
or the certificate already exists.

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec create-apk-key -- \
  --cert-out android/release-signing/delegated/agent-access-apk.x509.pem \
  --vault Private --vault "Awai Release Signing (delegated)"
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT" --approval "$OWNER_APPROVAL"   # owner approves in 1Password
```

After that, pin the printed `certificate_sha256` in `KEYS["agent-access-apk"]` and commit the certificate.
Until then, `delegated-sign.py` refuses every signature with this key, because the certificate differs
from the pinned value.

To sign, the key is passed to apksigner through a pipe (`--key /dev/fd/N`), so it never reaches disk. The
ledger records the SHA-256 of the unsigned APK and of the signed APK. The signed APK is moved into place
only after its ledger line is written, and only if it verifies against the pinned certificate.

## RC 126 APK keys (AWAI-4357)

The owner decided on 2026-12-08 to delegate the three APK keys RC 126 needs: a rebuilt Launcher3 with the
-1 HOME priority, a rebuilt LineageSetupWizard and AwaiHome. Each key is pinned to a certificate that RC 125
already ships, and each signs only the listed packages. The tool reads the package name and versionCode
from the APK with aapt2, refuses another package before loading the key, and requires `--build` to equal the
versionCode. A key that signs several packages keeps one versionCode counter per package.

| Key | Certificate (SHA-256, file) | Packages | Items in the delegated vault (copied from `Private`, same titles) |
| --- | --- | --- | --- |
| `platform-apk` | `f4387023…ac819`, `platform-apk.x509.pem` (CN=platform, O=Awai OS; LineageSetupWizard and Settings in RC 125) | `org.lineageos.setupwizard`, `org.lineageos.updater` (AWAI-4296, owner decision 2026-12-19), `com.android.documentsui` (AWAI-3595 / AWAI-4605, owner decision 2026-12-21, `orca:item:1473#e25388`), `org.lineageos.lineagesettings` (AWAI-4683 / AWAI-4694 / AWAI-3563, owner decision 2026-12-29, `orca:item:1550#e31437`) | `Awai OS Production Signing Keystore — platform (2026-11-28)` (`awai-os-platform-release.p12`) and `Awai OS Production Signing Password — platform (2026-11-28)` |
| `releasekey-apk` | `614bd915…8a467`, `releasekey-apk.x509.pem` (CN=releasekey, O=Awai OS; Launcher3QuickStep in RC 125) | `com.android.launcher3` | `Awai OS Production Signing Keystore — releasekey (2026-11-28)` (`awai-os-releasekey-release.p12`) and its Password item |
| `home-apk` | `c1bb6041…ecfb`, `home-apk.x509.pem` (CN=Awai OS Production Home Release) | `network.awai.home` | `Awai OS Production Signing Keystore — Home APK Release (2026-11-27)` (`awai-home-apk-release.p12`) and its Password item |

The owner approved the copy on 2026-12-08: the agent ran `op document get … | op document create -` and
`op item get … | op item create -` under the owner's 1Password session, so the values passed through pipes only.
The Store release key is not delegated.

Until an item is in the delegated vault, the tool refuses with "1Password did not return …". The service
account keeps read access to that vault only. The platform key signs code that runs as the system user,
so its package list stays as narrow as above; widening it is an owner decision. The owner added
`org.lineageos.updater` on 2026-12-19 (AWAI-4296): the Updater installs A/B updates and must share the
platform signature of the image it updates. The owner added `com.android.documentsui` on 2026-12-21
(AWAI-3595 / AWAI-4605, `orca:item:1473#e25388`) so RC `1796450148`+ can ship a platform-signed DocumentsUI
for wagara icon overlay support. Before shipping RC `1796450148`, verify `com.android.documentsui`
signer-change upgrade safety over existing `/data` in QEMU. The owner added `org.lineageos.lineagesettings`
on 2026-12-29 (AWAI-4683 / AWAI-4694 / AWAI-3563, `orca:item:1550#e31437`) so RC `1796450149`+ can ship a
platform-signed `LineageSettingsProvider` carrying the `#1475` Trust welcome removal patch.

## RC 148 independent Keychain APK keys (AWAI-4683 / AWAI-4593)

Owner decision 2026-12-23 (`orca:item:1550#e30226`): three mutually independent RSA-4096 APK release signing
keys live in the `21mbp` macOS login Keychain (`ADR-0093`, PKCS#8 DER base64, `-T /usr/bin/security`, zero private
key material on disk or in Git). `delegated-sign.py` reads them directly from Keychain without invoking `op`.
The same references and public fingerprints are registered in `KeyCustody` (`REGISTERED_RELEASE_KEYS` in
`com-junkawasaki/west-manifest` `docs/process-cycle/ontology/owner-gates-policy.mts`, scheme `android-apksigner`).

| Key | Public certificate (SHA-256, file) | Package | Keychain `(service, account)` |
| --- | --- | --- | --- |
| `kagitaba-apk` | `829764328c3acf28373e13014db6986a4c7d4e321f7cd5ee63f8d3788349be5c`, `kagitaba-apk.x509.pem` | `network.awai.kagitaba` | `("awai-apk-kagitaba-20261223", "apk-rsa4096-pkcs8-der-b64")` |
| `burauza-apk` | `3c60dcdb0ab81fa02591b410f28b73ae3b841e2d337380e450b58f30bc973bb2`, `burauza-apk.x509.pem` | `network.awai.burauza` | `("awai-apk-burauza-20261223", "apk-rsa4096-pkcs8-der-b64")` |
| `inference-broker-apk` | `9d2f70b6d26aa0fefbbbc30edd6165cdc60e1a1bbda514edef9c68bb80a6e009`, `inference-broker-apk.x509.pem` | `network.awai.inference.broker` | `("awai-apk-inference-broker-20261223", "apk-rsa4096-pkcs8-der-b64")` |
