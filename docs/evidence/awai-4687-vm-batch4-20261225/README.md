# Four checks on one virtual device (AWAI-4412, 4160, 4121, 4139)

Date: 2026-12-25. One throwaway Cuttlefish (Android 17, `aosp_cf_x86_64_only_phone`, userdebug) on gad, deleted at the end.
All keys were made for this run, except for the Store v18, which was installed as it is. Nothing was signed with a product key.

## The Store after the expiry date of its catalogue (AWAI-4412)

The clock of this image can be moved as root. Two Stores were used:

- **v19 as staged for RC 148**, signed again with a test key, at 2027-01-23 20:00 UTC (its catalogue ends at 13:37). The screen
  says that adding is stopped and shows 「署名付きカタログを確認」. The button names the address it will ask. That address,
  `https://ota.awai.network/v1/pc/standard-apps/fdroid/repo/catalog-envelope.json`, answers **404 today**, so the Store stays stopped.
- **A Store of this branch with test keys** (`store.build-vm-trust`), 40 days later, against a test server ([values](expiry.json)):

| The server gives | Result |
|---|---|
| nothing (404) | stays stopped, says so |
| a catalogue signed with another key | refused, `catalog-signature` |
| a signed catalogue that is expired too | refused, `catalog-expired` |
| **a newer, valid signed catalogue** | **accepted; the Store works again, also after a restart** |

While it was expired ([screen](store-expired.png)), a request to install a bundled app was refused and nothing was installed.
Afterwards: [screen](store-recovered.png).

**Not shown:** that a Store takes the public r118. The product Store takes only a catalogue with its own 6 or 7 apps from `ota.awai.network`;
r118 has 20 apps and is for the general Store, of which no build with this code has been published.

## A fault found on the way, fixed here

**Turning automatic updates on breaks the product Store: it crashes, and again at every start.** Seen in v18 (RC 147) and v19 (staged for RC 148).
The product build has INTERNET but no `AutoUpdateJob`, and the Store tried to schedule it. Now a build without the job
does not show the switch and does not schedule anything. A Store that was already broken starts again after the update ([log](autoupdate.txt)).
The v20 of this check is a test build and is not staged for a release.

## Three apps moved to the shared library (AWAI-4160)

isco-1, isco-3333 and isic-6310, each built before and after the move and compared on a 1080x2400 screen
([values](apps-before-after.json), [label, version, permissions](badging.txt)). Same in both: colour and icons of the system bars in light
([screen](isco-1-after-light.png)) and dark ([screen](isco-1-after-dark.png)), no INTERNET permission, position after Home and return, Back,
offline start, recents, screenshots, label and version. The one difference is the expected digest line in 「この app について」.
The builds are x86_64 debug builds; the normal build of these apps is arm64.

## Drive serves only a named pair of app and certificate (AWAI-4121)

Hozon main `b8a3c22` with key A. For the test its table also names `network.awai.storageprobe` with certificate B ([log](signer.txt)).

| Caller | Result |
|---|---|
| the named app, certificate B | served: saved a block and read it back |
| the same app, certificate C | cannot connect |
| another app, certificate B | connects, every request refused |
| `network.itonami.app`, certificate B | connects, every request refused |

The named app could not read content that is not its own.

## Drive is not in the backup of the operating system (AWAI-4139)

`bmgr` with the local transport ([log](backup.txt)). A control app with one file is in the backup, also in a device-to-device transfer. Drive is in neither:
"Backup is not allowed", and for the transfer "Transport rejected package". Nothing in the first backup names Drive.
