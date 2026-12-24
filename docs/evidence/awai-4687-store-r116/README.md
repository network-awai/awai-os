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
