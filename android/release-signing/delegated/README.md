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
4. Store the token in the macOS Keychain. The command asks for the value twice without showing it:

   ```sh
   security add-generic-password -s awai-release-signing -a op-service-account -T /usr/bin/security -w
   ```

5. Check: `tokenInKeychain` should be `true`.

   ```sh
   python3 android/release-signing/delegated/delegated-sign.py check --state ~/github/workspaces/claude/awai-signing-ledger
   ```

The token is typed by the owner. An agent does not create the service account, read the token, or
change Keychain settings.

## Signing

```sh
python3 android/release-signing/delegated/delegated-sign.py sign \
  --state ~/github/workspaces/claude/awai-signing-ledger \
  --key ota-release --kind ota-payload --digest requests/0.digest \
  --build 1796450120 --issue AWAI-4296 --cert ota-release.x509.pem --out requests/0.sig
```

For the vbmeta, call it from the avbtool signing helper with `--key avb-release --kind vbmeta`
and `--cert avb-release-v2-public.pem`; the digest is the SHA-256 inside the PKCS#1 block avbtool
passes to the helper.

For `--kind ota-whole-file` pass `--artifact OTA.zip` instead of `--digest`: the digest is computed
from the archive here, so the ledger names the file that was signed.

## Rules

A request is refused when:

- the key or the use is not in the table above;
- the build number is lower than one already signed with that key;
- no Linear issue is named;
- 12 signatures were made in the last 24 hours (a new build needs four);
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
python3 -m unittest android/release-signing/delegated/test_delegated_sign.py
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
python3 android/release-signing/delegated/create-apk-key.py \
  --cert-out android/release-signing/delegated/agent-access-apk.x509.pem \
  --vault Private --vault "Awai Release Signing (delegated)"
```

After that, pin the printed `certificate_sha256` in `KEYS["agent-access-apk"]` and commit the certificate.
Until then, `delegated-sign.py` refuses every signature with this key, because the certificate differs
from the pinned value.

To sign, the key is passed to apksigner through a pipe (`--key /dev/fd/N`), so it never reaches disk. The
ledger records the SHA-256 of the unsigned APK and of the signed APK. The signed APK is moved into place
only after its ledger line is written, and only if it verifies against the pinned certificate.
