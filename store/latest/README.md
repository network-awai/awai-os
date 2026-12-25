# Latest Store catalog pointer (AWAI-3662)

`pointer-envelope.json` is the one mutable file the Store reads to find the newest signed catalog:
`https://raw.githubusercontent.com/network-awai/awai-os/main/store/latest/pointer-envelope.json`.

- Format `itonami.store.latest.v1`: `{raw, signature}`. `raw` holds `sequence`, `issuedAt`, `expiresAt` and `pins`. The pins have the same shape as `android/online-pins.dev.json`: commit-pinned URLs, SHA-256 and byte ceilings for the catalog and for each APK.
- Signed SHA256withRSA with a **pointer key** listed in the Store's key list (AWAI-3775): `keys-envelope.json`, signed by the development root `90e7742d…` since key list sequence 3 (see `store/keys/README.md`). From sequence 6 on, the pointer key `14c0686c…` in the 21mbp host keychain (key list sequence 3, 2026-12-17). From sequence 5 on, the development pointer key `c1587368…` (key list sequence 2); from sequence 4 on (key list sequence 1) the development pointer key `8250a122…`; sequences 1 to 3 were signed by the debug key `2507930b…`, which Stores built since the key list no longer trust. There is no production key yet. The key list was re-rooted at sequence 2 (2026-11-23, new root `8707b4bb…`): the sequence-4 pointer was still signed by the retired pointer key, so a Store trusting the new root refused it. Sequence 5 (2026-11-23) re-signs the pointer with the new pointer key and pins catalog r114; after merge, the pins revision is re-pointed at the merge head in a follow-up.
- The Store trusts it only after `LatestPointer.java` checks:
  - the signature against a pointer key in its key list (the bundled one, or a newer `keys-envelope.json` that verifies against the same root);
  - the schema;
  - that `sequence` is not below the highest sequence it has accepted;
  - that it has not expired, with a lifetime of at most 31 days;
  - that every URL is under `network-awai/awai-os/<commit>/store/distribution/` with no query or fragment;
  - that every app id is known and each byte ceiling is within that app's budget.

## Publishing a new pointer

1. Update `android/online-pins.dev.json` to the new catalog and APKs, or pass `--pins FILE`.
2. On 21mbp, run `python3 android/publish-latest-pointer.py --sequence N`, with N above the published value. By default it signs with the pointer key in the host keychain (`awai-store-pointer-20261217`, key `14c0686c…`; the key never leaves the keychain). It refuses a key that the published list does not list for the pointer role, and checks the signature with openssl.
3. Commit `store/latest/pointer-envelope.json` to `main`.

A pointer lasts 30 days. **Re-sign it before it expires**; otherwise automatic updates stop.

Published:
- sequence 1 (2026-11-21, catalog r107 at `ed429b4`).
- sequence 2 (2026-11-21, catalog r108 at `89aeb54`, which declares the Torihiki operations). Expires 2026-12-21.
- sequence 3 (2026-11-21, catalog r109, which adds Shirohan 白版). Expires 2026-12-21.
- sequence 4 (2026-11-22, catalog r110 at `60c5e04`, signed by the development catalog key). First pointer signed by the development pointer key of the key list. Expires 2026-12-22.
- sequence 6 (2026-12-17, catalog r115 at `2590326a`; first pointer under key list sequence 3, signed by the keychain pointer key `14c0686c…`). r115 adds `network.awai.yotei`, `network.awai.hozon` and the handover builds under `network.itonami.yotei` and `network.awai.drive`; 20 apps pinned. Expires 2027-01-15. Stores built before key list sequence 3 refuse it until re-set up (`docs/otehon/store-rekey-device-resetup-20261217.md`).
- sequence 7 (2026-12-25, catalog r116 at `53fa85a5`, same keys as sequence 6). r116 replaces both Yotei builds by 0.4.0, because the builds of r115 cannot save; the other 18 apps are unchanged. Expires 2027-01-23.
- sequence 8 (2026-12-25, catalog r117 at `c6a8915b`, same keys as sequence 6). r117 replaces Torihiki Bot and Deai by builds that also run on x86-64; the other 18 apps are unchanged. Expires 2027-01-24.
- sequence 9 (2026-12-25, catalog r118 at `f928c44d`, same keys as sequence 6). r118 replaces Hozon 0.2.0 by 0.2.1, which shows the files saved before, and names one publisher for all 20 apps; the other 19 APKs are unchanged. Expires 2027-01-24.
- sequence 5 (2026-11-23, catalog r114; first catalog and pointer under key list sequence 2, signed by the new development catalog `73e8cf0d…` and pointer `c1587368…` keys). Carries forward the 17 apps pinned since r112/r113 unchanged. Expires 2026-12-23. The pins revision names the r114 artifacts commit; after the squash merge it is re-pointed at the merge head in a follow-up (same as #474), then the pointer is re-signed once more if the merge owner republishes.

## Key list

Since 2026-12-17 the published list is sequence 3 under root `90e7742d…` (keychain-held keys, `store/keys/README.md`). A Store that pins the sequence-2 root `8707b4bb…` refuses it (`keys-signature`) and stays on its bundled sequence-2 list until it is re-set up (`docs/otehon/store-rekey-device-resetup-20261217.md`).

`keys-envelope.json` (`{raw, signature}`) is the root-signed list of catalog and pointer keys, read by the Store
from `https://raw.githubusercontent.com/network-awai/awai-os/main/store/latest/keys-envelope.json` before the
pointer, under the same standing update approval. A Store keeps the highest list sequence it has accepted and
refuses a lower one. Replacing or withdrawing a key is a new list with a higher sequence
(`android/key-list.py`). The list was re-rooted at sequence 2 (2026-11-23, new root `8707b4bb…`): a Store built
before the re-root pins the retired root (`c3ad794d…`), so the sequence-2 list fails against its pinned root
(`keys-signature`) and it stays on its bundled sequence-1 list. Until it is rebuilt and reinstalled
(`adb install -r` of a fresh build, data kept), it will not follow the new catalog and pointer keys.

**Stores built before the key list stop updating.** They trust only the debug key, so they refuse sequence 4 and
later. They are reinstalled (owner default 2026-11-22) by installing a current build over them with
`adb install -r`, which keeps their data and every other app (`docs/otehon/itonami-store-key-list-moto-g05-20261122.md`).

## Publisher (AWAI-3882)

The pointer carries no publisher of its own: each app's publisher comes from the signed catalog
it pins, and production catalogs write the single publisher defined once in
`store/catalog-source/series-apps.json` (`Awai Network LLC`). Since r118 the development
catalogs write that one publisher too (`android/next-catalog.mts`); up to r117 an entry kept the name it was signed with. See `store/README.md` for the key custody rule (production key
stays with the owner; this repository holds only the public key and chain), the Store-then-Play
order, and the `rel-YYYYMMDD-rNNN` one-file release record.
