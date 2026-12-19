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
- the build number is lower than one already signed with that key;
- no Linear issue is named;
- 100 signatures were made in the last 24 hours (a new build needs four; owner decision 2026-12-19, was 12);
- the digest was signed before;
- the certificate or public key is not the pinned one, or the key in the vault does not match it;
- a file named `STOP` exists in the state directory;
- the ledger does not chain (a line was edited or removed).

The ledger line is written before the signature file. Each line carries the key, use, build,
issue, session, digest, signature hash and the hash of the line before it.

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
| `platform-apk` | `f4387023…ac819`, `platform-apk.x509.pem` (CN=platform, O=Awai OS; LineageSetupWizard and Settings in RC 125) | `org.lineageos.setupwizard`, `org.lineageos.updater` (AWAI-4296, owner decision 2026-12-19) | `Awai OS Production Signing Keystore — platform (2026-11-28)` (`awai-os-platform-release.p12`) and `Awai OS Production Signing Password — platform (2026-11-28)` |
| `releasekey-apk` | `614bd915…8a467`, `releasekey-apk.x509.pem` (CN=releasekey, O=Awai OS; Launcher3QuickStep in RC 125) | `com.android.launcher3` | `Awai OS Production Signing Keystore — releasekey (2026-11-28)` (`awai-os-releasekey-release.p12`) and its Password item |
| `home-apk` | `c1bb6041…ecfb`, `home-apk.x509.pem` (CN=Awai OS Production Home Release) | `network.awai.home` | `Awai OS Production Signing Keystore — Home APK Release (2026-11-27)` (`awai-home-apk-release.p12`) and its Password item |

The owner approved the copy on 2026-12-08: the agent ran `op document get … | op document create -` and
`op item get … | op item create -` under the owner's 1Password session, so the values passed through pipes only.
The Store release key is not delegated.

Until an item is in the delegated vault, the tool refuses with "1Password did not return …". The service
account keeps read access to that vault only. The platform key signs code that runs as the system user,
so its package list stays as narrow as above; widening it is an owner decision. The owner added
`org.lineageos.updater` on 2026-12-19 (AWAI-4296): the Updater installs A/B updates and must share the
platform signature of the image it updates.
