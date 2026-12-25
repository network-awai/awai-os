# Store keys (public only)

No private key belongs in this directory or anywhere in this repository.

How to issue, replace and withdraw keys, and what happens before a list ends: [OPERATIONS.md](OPERATIONS.md).

## Key list root (AWAI-3775)

`store-root.der` is the public key (X.509 SubjectPublicKeyInfo, DER) of the **development** root that signs the
Store's key list. Every Store built from this repository pins it; the list itself is published at
`store/latest/keys-envelope.json` and bundled into each build. Key IDs are the SHA-256 of the SubjectPublicKeyInfo.

| Role | Key ID | Keychain label (21mbp) | Since |
|---|---|---|---|
| root | `90e7742dee3d656ce4dbbd479089d5e2332c08894c65c8707e586dcf03803e29` | `awai-store-root-20261217` | list sequence 3, 2026-12-17 |
| catalog | `ff4460bb038c5c2fd126454e390dd791264593e46ac5eaab792762ef41d5b5e6` | `awai-store-catalog-20261217` | list sequence 3 |
| pointer | `14c0686c58dc284882057545ce4fa881b126f072d6ab806b0f6fcf32c035dbc8` | `awai-store-pointer-20261217` | list sequence 3 |

All three are RSA 3072 development keys. The owner default of 2026-11-22 still applies: development catalogs
and pointers use a development root and role keys, and development APKs stay signed by the Android debug key.
Since sequence 3, all three are non-extractable keys in the login keychain of the 21mbp host. Only their public
keys and signatures leave it (ADR-0093, `android/store-keychain/README.md`). Production Stores will pin a
different root. The list expires 2027-06-14 (sequence 3, 180 days); the root must sign a new list before then,
and at most every 190 days.

## Routine work (AWAI-3776)

Who signs: the release agent on 21mbp, through `android/desktop/pc-ab-device/osdk/sign-publish.mts`. The keys stay in the
login keychain. Write down key IDs, list and pointer numbers and dates; never a private key or a password.

| When | What to do |
|---|---|
| A new app version, or fewer than 7 days left on the catalog or pointer (each lasts 30 days) | A new catalog and pointer: `store.next-catalog`, `store.catalog-envelope` (its `--key-list DIR` comes from `node android/next-catalog.mts key-list --out DIR`), merge, `store.next-pins`, `store.latest-pointer`, merge. Hozon and Drive need `--checked results.json` of a `cuttlefish-app-check` of the signed APK over the published one (AWAI-4697). For a renewal without new apps only the pointer is signed again while the catalog is valid |
| Fewer than 30 days left on the key list (it expires 2027-06-14) | The root signs a list with the next number and the same keys (commands below) |
| A catalog or pointer key is replaced | The new key goes into the next list **beside** the old one. Sign with the new key from then on. The list after that, at least 31 days later, drops the old key: until then an older pointer or catalog can still be valid |
| A catalog or pointer key is lost or leaked | The next list leaves it out at once, with no overlap; then sign catalog and pointer again with the new key. A Store that is offline trusts the old key until its list expires |
| The root is lost or leaked | A new root. Installed Stores pin the old one and refuse the new list, so each device needs a new Store: `docs/otehon/store-rekey-device-resetup-20261217.md`. This is an owner decision |

Age classes: `store.next-catalog` copies them from `android/home/reviewed-age-classes.json`, the table that Home reads too.
After the owner approves the table (AWAI-181), put the link of that answer into `approval` of every row it covers, build Home
again, and run `store.next-catalog` without `--apk`. One answer opens the apps in the image and the Store.

What is left: `node android/next-catalog.mts expiry` prints the days left on the list, the catalog and the pointer, and ends
with status 1 when one of the limits above is reached. Both kinds of change were carried out with development keys: sequence 1 to 2 (2026-11-23, lost root) and
sequence 2 to 3 (2026-12-17, new keys, old ones dropped).

## Re-key (sequence 3, 2026-12-17)

The owner decided (2026-12-17, codex:awai-pkg-wamei) to move the Store trust keys into the 21mbp host keychain
and to replace the trusted root. The sequence-2 keys were p12 files on the development Mac and were never in a
keystore. Sequence 3 re-roots the Store on root `90e7742d…` and lists the new catalog key `ff4460bb…` and
pointer key `14c0686c…`. The sequence-2 root, catalog and pointer keys (`8707b4bb…`, `73e8cf0d…`,
`c1587368…`) are retired; `build.py` refuses the p12 files in `~/.android/awai-store-dev`. The sequence-2
public list, root and the last pointer it signed are kept in `retired/` for the tests.

- Catalog r115 is the first catalog under sequence 3 (`store/distribution/dev-20261217-r115`).
- Pointer sequence 6 is the first pointer under sequence 3. The sequence numbers continue rather than restart,
  so a Store that saved sequence 2 or pointer sequence 5 does not refuse the new ones as a rollback.
- A Store built before this change pins the retired root, refuses the sequence-3 list (`keys-signature`) and stops
  updating until it is rebuilt and reinstalled. The owner accepted this. The steps are in
  `docs/otehon/store-rekey-device-resetup-20261217.md`.
- `android/tests/r115-keychain-rekey.test.mts` checks the new chain and the refusals of the old keys.

## Re-root (sequence 2, 2026-11-23, history)

The private key of the sequence-1 root (`c3ad794d52bdc3f79693a70b6b6b2a68ae2430f068b14c52851a6431b684c436`)
was never found — only the public key was kept — so new lists could not be signed. Sequence 2 re-roots the
Store on a new root generated on the development Mac: the old root is retired, and the sequence-1 catalog
(`82522d92…`) and pointer (`8250a122…`) keys are no longer listed. The new role keys are listed in the
sequence-2 list; the retired SPKI values stay in the test `android/tests/key-list-reroot.test.mjs`, which
asserts the published sequence-2 list verifies under the new root and is refused (`keys-signature`) under the
retired root.

Impact on already-built development Stores: the root is pinned in the build
(`store/keys/store-root.der`, bundled as `assets/store-root.der`). A Store built before this change verifies
the published list against the retired root, so the sequence-2 list fails there (`keys-signature`) and it keeps
trusting its bundled sequence-1 list. Until it is rebuilt and reinstalled (owner default 2026-11-22:
`adb install -r` of a fresh build keeps data), it will not follow the new catalog and pointer keys.
The same applies to every development app that bundles this root. Production Stores pin a different root
and are unaffected. The follow-up publication has now landed: catalog r114 (first catalog signed by the new
catalog key `73e8cf0d…`) and pointer sequence 5 (first pointer signed by the new pointer key `c1587368…`),
carrying forward the 17 pinned apps unchanged — so a new-root Store can update from it, while an old-root-pinned
Store still needs the rebuild above. Existing `store/distribution` revisions (r112/r113) are unchanged;
r114 only adds the new envelope.

Since sequence 3, the private keys are in the 21mbp login keychain and cannot be exported. `android/build.py` and
`android/publish-latest-pointer.py` sign with the keychain catalog and pointer keys by default
(`android/store_keychain.py`). A test list can still use `--key-list` with `--catalog-keystore` or `--keystore`.
The retired sequence-2 p12 files in `~/.android/awai-store-dev/` are refused. Signing a new list (on 21mbp):

```sh
python3 android/key-list.py export --keychain awai-store-catalog-20261217 --out catalog.der
python3 android/key-list.py export --keychain awai-store-pointer-20261217 --out pointer.der
python3 android/key-list.py prepare --sequence N --catalog-key catalog.der --pointer-key pointer.der --out keys.txt
python3 android/key-list.py sign --list keys.txt --expected-sha256 <from prepare> --keychain awai-store-root-20261217 \
  --expected-root 90e7742dee3d656ce4dbbd479089d5e2332c08894c65c8707e586dcf03803e29 --out-dir OUT
cp OUT/keys-envelope.json store/latest/keys-envelope.json
```

Sequence 2 history (2026-11-23 to 2026-12-17): the keys were p12 files in `~/.android/awai-store-dev/`
(`root.p12`, `catalog.p12`, `pointer.p12`).

## APK signer certificate

`dev-catalog-signer.pem` is the public X.509 certificate of the **development** identity that signs the
development APKs (and, before AWAI-3775, also signed the catalogs and the pointer). SHA-256 of the DER:
`2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29`. The entry page uses this fingerprint only to
label an APK as signed by the development key.

It was taken from the signature block of the published
`store/distribution/dev-20261121-r109/shirohan.apk` (AWAI-3730):

```sh
unzip -p store/distribution/dev-20261121-r109/shirohan.apk META-INF/ANDROIDD.RSA \
  | openssl pkcs7 -inform DER -print_certs
openssl x509 -in store/keys/dev-catalog-signer.pem -outform DER | shasum -a 256
```

This is an Android debug certificate. It is not a production publisher key.
