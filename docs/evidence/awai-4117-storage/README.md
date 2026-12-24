# Memo keeps its notes in Awai Drive and gets them back on another device (AWAI-4117)

Date: 2026-12-24. Devices: two throwaway Cuttlefish (Android 17, `aosp_cf_x86_64_only_phone`) on gad, one after the other,
each deleted after its run. How: the Action `cuttlefish-storage-check`. The apps are the CI debug builds of
network-awai/app-hozon#58 (`31dd1b53…`) and network-awai/app-memo#16 (`e9b397e2…`), signed with a key made for the run.
The digests in the results are those of the signed copies. Notes and keys are made up; the key is not in these files.

First device, [`write.json`](write.json), 18 of 18:

- The note is there after every process was killed with SIGKILL right after saving.
- Drive holds no readable note. Another app with the same signer sees an empty namespace and cannot read a block of Memo.
  An app with another signer cannot bind.
- An older volume, an older copy of all of Drive and changed blocks are each refused with a sentence
  ([screen](older-volume-refused.png)). With the right files the notes are back.

Second device, [`restore.json`](restore.json), 11 of 11:

- A changed backup, a mistyped key and the key of somebody else are refused, and nothing is written.
- The right key brings the note back ([screen](restored-on-second-device.png)). It survives a kill, and Memo goes on saving.

What earlier runs found, and where it was fixed:

- A stopped storage host answered "nothing saved here": network-awai/awai-fs#63.
- A screen reader could not read the recovery key: network-awai/app-memo#16.
- The first restore run failed its log check. The key was in the device log. The check now excludes only adbd's own record
  of the command that types the key; no other process wrote it.

After the first device's run, only that log check and the removal of the key from the files changed in the Action.

Not shown: a phone, a product-signed or release build, sync. The backup file was carried by hand; without it nothing comes back.
