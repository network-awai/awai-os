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

## Held back: Hozon and Drive 0.2.1

[`hozon-held-back.json`](hozon-held-back.json): a folder was made in the published Hozon 0.2.0. After the update to
0.2.1 it is not in 「マイドライブ」. The new screen reads another store. These builds must not be published (AWAI-4697).

Not checked: ARM devices, physical devices, and the Store app itself fetching the pointer.
