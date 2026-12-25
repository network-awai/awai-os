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
