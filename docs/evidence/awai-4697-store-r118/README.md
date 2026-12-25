# Store release r118: Hozon shows the files that 0.2.0 saved (AWAI-4697)

## Before publication

Device: one throwaway Cuttlefish (Android 17, x86-64 only) on gad. Action: `cuttlefish-app-check`. Raw results: [`vm-before.json`](vm-before.json).
All APKs carry the signature they have in the Store: the new one is the file of `store/distribution/dev-20261225-r118`
(`313e5cdf…`), the earlier ones are the published files `bb5dd5cb…` (Hozon 0.2.0) and `4f41f56a…` (Drive 0.2.0).

In the published build a folder, a text file and a text file inside the folder were saved. Then the new build was installed.

| Case | Folder and both files there, content the same ([screen](opened-note.png)) | New folder found after a forced stop |
|---|---|---|
| Over the published Hozon | yes | yes |
| From the published Drive, the old ID | yes | yes |
| Drive, then the published Hozon, then the new one | yes | yes |
| Over the published Hozon, stopped 0.7 s after the tap | yes | yes |

4 of 4 without a problem, 0 crashes.

Not carried over: an **empty** folder from the old ID (see `docs/evidence/awai-4697-update/`). It stays in the old app.
Not checked: ARM devices, physical devices, and the Store app itself fetching the pointer.

## Publication

| Step | Result |
|---|---|
| Artifacts | network-awai/awai-os#1505, merge `f928c44dd4176638696ccda05706fcd18e8714fd`. Catalog r118 in `store/distribution/dev-20261225-r118`, signed by `awai-store-catalog-20261217` (`ff4460bb…`). |
| Files at the public address | All 21 pinned files (the catalog and 20 APKs) were downloaded before the pointer was published; size and SHA-256 match. |
| Decision | `evaluateKeystoreSignedRelease` for both keys: `agent-autonomous-execute`, `requiresOwner: false` ([`evaluation.json`](evaluation.json)). |
| Pointer | Sequence 9, signed by `awai-store-pointer-20261217` (`14c0686c…`), expires 2027-01-24. |
| Way back | A Store that has accepted sequence 9 refuses lower numbers. The way back is catalog r119 with the entries of r117 (its files stay in place) and pointer 10. Android does not put 0.2.0 over an installed 0.2.1, so people who already updated need a newer build. For the page: the previous `SITE_ROOT` `bafybeifeqb65behwrfgbbkt5gky7pcp2ehnq4vevdp4drfs6wfatdpiuae` (r117). |

The private keys stay in the keychain of the release host; only their names and public fingerprints are recorded. The APK itself
is signed by the development identity `2507930b…`, which is not one of these keychain keys.

## After publication

Pointer: network-awai/awai-os#1506, merge `f7ff8672071c3f27dff6e954e947afbb43e30fc5` (2026-12-25T02:33:27Z).

| Check | Result |
|---|---|
| Public address ([`live-probe.json`](live-probe.json)) | Key list, pointer and catalog signatures are valid; all 21 files match size and SHA-256. One publisher name for 20 of 20 apps. |
| `store.itonami.app` ([`site-probe.json`](site-probe.json)) | Pointer 9, catalog 118, 20 apps; the page equals the upload byte for byte and all 20 download addresses answer. Worker `store-site`, version `b8af7926-0ed4-4022-8bc4-f5c164623b7f`, deployed from network-awai/app-itonami-yataverse#523. Before: `6fdead0d-a47b-421d-b1ca-a3d63f5084be` (r117). |

The published Hozon has the SHA-256 of the APK that was checked on the device before publication, so the check was not repeated.
