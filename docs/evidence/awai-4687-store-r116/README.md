# Store release r116: Yotei can be used again (AWAI-4687)

## Before publication

Device: a throwaway Cuttlefish (Android 17) on gad. Action: `cuttlefish-app-check`. Raw results: [`vm-before.json`](vm-before.json).
The APKs are the two files of `store/distribution/dev-20261225-r116`, named by SHA-256.

| Check | New ID `network.awai.yotei` | Old ID `network.itonami.yotei` |
|---|---|---|
| First start on a clean device, save, forced stop, start again | entry found | entry found |
| Forced stop 0.7 seconds after the tap on "save" | entry found | entry found |
| Update over r114 with an entry in it | entry handed over from the old ID | entry imported |
| r114, then r115, then r116 with an entry from r114 | entry handed over | (part of the same run) |
| Save a new entry right after the import | works | works |
| Crashes | 0 | 0 |

r115 itself cannot save, so there is no data that was made in r115.

## Publication

| Step | Result |
|---|---|
| Artifacts | network-awai/awai-os#1473, merge `53fa85a5953d40781fda0136a9c409c379d37a5b`. Catalog r116 in `store/distribution/dev-20261225-r116`, signed by `awai-store-catalog-20261217` (`ff4460bb…`). |
| Files at the public address | All 21 pinned files (the catalog and 20 APKs) were downloaded before the pointer was published; size and SHA-256 match. |
| Decision | `evaluateKeystoreSignedRelease` for both keys: `agent-autonomous-execute`, `requiresOwner: false` ([`evaluation.json`](evaluation.json)). |
| Pointer | Sequence 7, signed by `awai-store-pointer-20261217` (`14c0686c…`), expires 2027-01-23. |
| Rollback | Reverting `store/latest/` stops the offer for Stores that have not seen it. A Store that has accepted sequence 7 and r116 refuses lower numbers, so for it the way back is a new catalog revision with other builds and a pointer with a higher sequence. |

The private keys stay in the keychain of the release host; only their names and public fingerprints are recorded.
