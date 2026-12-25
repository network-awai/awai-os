# A lost device comes back without a file carried by hand (AWAI-4117)

Date: 2026-12-24 and 25 (UTC). Two throwaway Cuttlefish devices (Android 17, `aosp_cf_x86_64_only_phone`) on gad, one after the other. The
first was deleted before the second started. How: the Action `cuttlefish-storage-check`, roles `sync-write` and
`sync-restore`. The server is the live yataverse.com with its Backblaze B2 store: a Worker version at 0 percent of the
traffic, with one made-up account on its list. Everybody else kept the released version, where this route is off.

The apps are debug builds of network-awai/app-hozon#60 and network-awai/app-memo#19, signed with a key made for the run.
Notes, account and keys are made up. The keys are not in these files.

## First device, [`first-device.json`](first-device.json), 34 of 34

- **Nothing goes out before a person agrees** ([screen](consent.png)), and nothing after a cancel. An account that the
  server does not know is told so.
- A saved note is sent without Drive being opened.
- **Breaks:** without a network, with a connection cut in the middle and with a lost answer, Drive says that it is not sent and is kept here. The
  next run goes on. What had arrived is not committed twice.
- **Limit:** above it Drive says so and sends nothing ([screen](limit.png)). After it is raised, the same note goes through.
- **Withdrawal:** after 「同期を止める」 there was no request in the 60 seconds after a new note. After a new consent it goes on.
- 47 requests in all, 25.9 kB sent ([list](first-device-requests.json)). None held a note, a key or the name of an app.

## Second device, [`second-device.json`](second-device.json), 24 of 24

- A missing block, a changed block and a break while restoring are each said, and leave nothing behind.
- With the account key the encrypted data comes back. Memo shows nothing until it gets its recovery key, and somebody
  else's key opens nothing. **With the right key all five notes are there** ([screen](restored.png)).
- **Two writers:** the device goes on and syncs. Then its earlier state is put back: that is another device of the same person that was
  away. Both have changed, so it sends nothing and says so. It loads the other version only after a warning that its own
  change is lost ([screen](both-changed.png)), and Memo asks once more.

## Release build of Drive, [`release-write.json`](release-write.json) and [`release-restore.json`](release-restore.json), 29 of 29

The same checks as for the debug build (18 while writing, 11 on the second device), with a Drive that is shrunk and not debuggable. It was
signed with a key made for the run. Here the data goes by backup file, because a released build does not show the sync.

## A second app: a bot's timer in Itonami, [`bot.json`](bot.json), 18 of 18

The build is cloud-itonami/itonami#523. The timer of the bot 'Watch PR' is paused without Drive. Then Drive is installed, and the switch is
turned on and off again. The last position is there after SIGKILL and after a restart of the device ([screen](bot-restart.png)), and
Drive holds none of it readable. This is about the stored setting: on Android Itonami does not run the timer.
It cannot be brought to another device yet, because Itonami does not show its recovery key.

## What earlier runs found

- Drive kept 32 zero bytes instead of the account key. Its own check of the account refused to use them, and nothing was
  sent. No test on a computer had shown it. Fixed in network-awai/app-hozon#60.
- Two runs of the second device failed through the Action's own fault: to play the device that was away it put back only
  the files next to the app, and not Memo's WebView copy, and it expected one commit for each note. The server had taken every commit in order. Now
  it puts back that copy too and checks the order of the commits.
- Three runs stopped at faults of the Action itself: it looked for a text that the screen reader joins with another, it
  did not wait for the end of a sync, and it could not read a folder.

## Not shown

Memo still keeps a readable copy of the notes in its own WebView storage, for older versions; Drive and the server hold none.

A phone, and two devices running at the same time. The apps had one test signer; the product keys of Drive and Itonami are separate, and
Memo has none yet, so product builds cannot use this until Drive accepts named certificates (AWAI-4121).
