# Delegated OTA signing (AWAI-4298)

The owner sets this up once. After that an agent signs OTA payload and whole-file digests with the
`ota-release` key without an approval prompt, inside the rules in
[`delegated-sign.py`](delegated-sign.py), and every signature is recorded in a ledger.

**State: tooling and tests only.** The owner setup below has not been done, and no signature has
been made through this path.

## What is delegated

| | |
| --- | --- |
| Delegated | `ota-release`: OTA payload digests and the OTA whole-file signature |
| Not delegated | UEFI PK and KEK, the Ed25519 release manifest key, the AVB key, any other key |
| Not part of signing | Publishing an OTA feed to customers. That stays a separate owner approval. |

The AVB key is left out until its signing step and vault items are written down here.

## Owner setup (once)

1. In 1Password, create a vault named `Awai Release Signing (delegated)`.
2. Copy these two items from `Private` into it, keeping their titles:
   `Awai OS OTA v0.1 — ota-release Keystore` and `Awai OS OTA v0.1 — ota-release Password`.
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

For `--kind ota-whole-file` pass `--artifact OTA.zip` instead of `--digest`: the digest is computed
from the archive here, so the ledger names the file that was signed.

## Rules

A request is refused when:

- the key or the use is not in the table above;
- the build number is lower than one already signed with that key;
- no Linear issue is named;
- 12 signatures were made in the last 24 hours (a full OTA needs three);
- the digest was signed before;
- the certificate is not the pinned `ota-release` certificate, or the key in the vault does not match it;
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
- A payload digest is recorded as given; this tool cannot tell which payload it came from.
  Record the payload's SHA-256 on the issue when requesting the signature.
- Compare the ledger with 1Password's service account usage report when reviewing a release.

## Tests

```sh
python3 -m unittest android/release-signing/delegated/test_delegated_sign.py
```

No key and no 1Password access are needed: the signing path runs with a throwaway key.
