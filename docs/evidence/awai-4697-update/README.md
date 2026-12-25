# After the update Hozon shows the files that 0.2.0 saved (AWAI-4697)

Date: 2026-12-25 (UTC). Device: one throwaway Cuttlefish (Android 17) on gad. How: the Action `cuttlefish-app-check` with the
entries `network.awai.hozon/…` of `app-check-plan.json`. Raw results: [`results.json`](results.json).

The published builds are the APKs of the Store (`bb5dd5cb…` Hozon 0.2.0, `4f41f56a…` Drive 0.2.0). The new one is a release build of
network-awai/app-hozon#61. All three were signed again with one key made for the run, because an update needs the same signer.
So this is not yet the check of a Store APK. The release step asks for that one.

In the published build a folder, a text file and a text file inside the folder were saved. Then the new build was installed over it.

| Case | Folder and both files there, content the same | New folder found after a forced stop |
|---|---|---|
| Over the published Hozon ([screen](files.png), [content](content.png)) | yes | yes |
| Over the published Drive, the old ID | yes | yes |
| Drive, then the published Hozon, then the new one | yes | yes |
| Over the published Hozon, stopped 0.7 s after the tap | yes | yes |

No crash, and no packet left the device.

**So the old data had been on the device all the time.** The new screens had not read it, and they had kept only the name and the size of new files.

Not carried over: an **empty** folder from the old ID `network.awai.drive`. The published Drive hands over files, and a folder only with
what is in it. The folder stays in the old app. An empty folder saved in Hozon itself does appear.
