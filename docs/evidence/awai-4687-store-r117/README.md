# Store release r117: Torihiki Bot and Deai start on x86-64 (AWAI-4687)

## Before publication

Device: a throwaway Cuttlefish (Android 17, x86-64 only) on gad. Action: `cuttlefish-app-check`. Raw results: [`vm-before.json`](vm-before.json).
The APKs are the two files of `store/distribution/dev-20261225-r117`, named by SHA-256.

| Check | Torihiki Bot 0.2.1 | Deai 0.2.0 |
|---|---|---|
| First start on a clean device | starts, shows its screen | starts, shows its screen |
| Update over the published build, then start | starts, shows its screen | starts, shows its screen |
| Crashes | 0 | 0 |
| Connections to the internet | none | none |

The published builds install on this device but do not start (`no-x86-64-code`). When one of them is started,
Android shows a notice about its library (16 KB pages). The notice stays open during the update and covers the new app until
it is closed with OK; the new builds are aligned to 16 KB and cause no notice of their own. Neither app keeps entries: Torihiki Bot
only reads, and Deai says that its page is cleared when it is closed. So there is no saved data to compare.

The raw result of Torihiki Bot still says `unexpected-network`. Its traffic is 9 or 10 connection attempts of 60 bytes, each
answered by a 40 byte refusal, with no data and no host: the form service requests of the WebView, which the app now
sends to a closed port on the device. The Action no longer reports attempts that were only refused.

## Publication

| Step | Result |
|---|---|
| Artifacts | network-awai/awai-os#1498, merge `c6a8915b627a429cd5053712491140b1f1c16ff2`. Catalog r117 in `store/distribution/dev-20261225-r117`, signed by `awai-store-catalog-20261217` (`ff4460bb…`). |
| Files at the public address | All 21 pinned files (the catalog and 20 APKs) were downloaded before the pointer was published; size and SHA-256 match. |
| Decision | `evaluateKeystoreSignedRelease` for both keys: `agent-autonomous-execute`, `requiresOwner: false` ([`evaluation.json`](evaluation.json)). |
| Pointer | Sequence 8, signed by `awai-store-pointer-20261217` (`14c0686c…`), expires 2027-01-24. |
| Rollback | A Store that has accepted sequence 8 and r117 refuses lower numbers. For it the way back is a new catalog revision with other builds and a pointer with a higher sequence. |

The private keys stay in the keychain of the release host; only their names and public fingerprints are recorded.

## Held back: Hozon and Drive 0.2.1

[`hozon-held-back.json`](hozon-held-back.json): a folder was made in the published Hozon 0.2.0. After the update to
0.2.1 it is not in 「マイドライブ」. The new screen reads another store. These builds must not be published (AWAI-4697).

Not checked: ARM devices, physical devices, and the Store app itself fetching the pointer.

## After publication

Pointer: network-awai/awai-os#1499, merge `ff9dca6f0757c1214321ef8478d0cfd3ce90a03c` (2026-12-25T00:49:51Z).

| Check | Result |
|---|---|
| Public address ([`live-probe.json`](live-probe.json)) | Key list, pointer and catalog signatures are valid; all 21 files match size and SHA-256. |
| Same device checks with the APKs downloaded from the public address ([`vm-after.json`](vm-after.json)) | 4 of 4 without a problem: clean start and update over the published build for both apps, 0 crashes, no connection. |
| Use | Deai: a name typed into the profile form is shown. Torihiki Bot: only started; its three data buttons are switched off in this version, and 「Preview Order Draft」 on the empty form showed no message. |
| `store.itonami.app` | Still shows r109; the r117 page is uploaded and waits for the owner's DNS token. |
