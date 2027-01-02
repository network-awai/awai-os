# The owner's sitting: signatures for the PC and for arm64

What the owner approves, in which order, and what to do when a step fails. How the tools work is in the [README](README.md); the tasks are
[AWAI-4885](https://linear.app/kotobalabs/issue/AWAI-4885) (arm64) and [AWAI-4953](https://linear.app/kotobalabs/issue/AWAI-4953) (the PC, and both in one sitting).
All steps were rehearsed for both products on 2026-12-31, the last time in the order below, with throw-away keys and a program in place of `op`
([results](../../../docs/evidence/awai-4953-one-sitting-20261231/README.md)).

**The keys exist.** The eight new ones were made on 31 December 2026, 13:20 to 13:24 UTC, and are pinned in `roles.json`. The same tab found an item for every role of both products.
So the sitting that is left finds the titles again (step 1) and loads the keys (step 3). It makes no key.

**No image is built in the sitting.** The images are ready before it, with every app under a test key. The signed apps take their places (`stage-target-files` and `add-img-to-target-files`), and the comparison has to show that nothing else changed.
So the sitting needs no mount and no root step: everything on gad runs as `gad`. Both products have the number 1796452027.
Not tried yet: loading the real keys, and how long `op` takes for all of them.

## What the owner does

One sitting for both products. The owner has to be at the Mac for the first part only, until the tab says `KEYS LOADED`.

| | What 1Password shows | How often |
| --- | --- | --- |
| Approve the 1Password CLI for one terminal tab | "allow … to get CLI access" (Touch ID) | once |
| The same prompt again | only if the 1Password app locks, or if more than 10 minutes pass between two commands that use it | not expected |

An approval of the 1Password CLI holds for one account and one terminal tab. It ends after 10 minutes without use, after 12
hours, or when the app locks ([1Password](https://www.1password.dev/cli/app-integration-security/)). So every command that
uses 1Password runs in the **same terminal tab**, one after the other. An agent's shell call without a terminal may count as a
new session each time and prompt again.

Decided by the owner on 31 December 2026:

- **OTA and AVB of arm64 get a copy in the delegated vault** (Orca item 1731, event e32597), as on the PC. PK, KEK and db are never copied. Step 2 runs with `--delegated-copy`.
- **Nyuryoku, Yomiage and TalkBack get publisher keys and go into both products** (item 1737, event e32605; [AWAI-168](https://linear.app/kotobalabs/issue/AWAI-168)).
- **The Store is signed in the sitting**, with its own publisher key, for `network.awai.store` only. Home, Kagitaba and Burauza have their signatures already, from delegated keys.

**Still to be said by the owner:** yes to signing the PC image in this sitting. The driver loads the PC's keys only with a reference to it (`--pc-approval`).

## One session for each product, never two products in one

The keys are read at the start, with one prompt, into four processes on the Mac:

| Session | Keys | Answers gad | Ends |
| --- | --- | --- | --- |
| `apps-DATE` | the publishers' (`apps`) | never: an APK is signed on the Mac | after step 5, a few minutes later |
| `pc-DATE` | OS, and the PC's OTA and AVB (`os,ota,avb`) | from step 7 of the PC on | after the PC's packages |
| `arm64-DATE` | OS, and the arm64 OTA, AVB and db (`os,ota,avb,db`) | from step 7 of arm64 on | after the arm64 packages |
| `index-DATE` | one: the F-Droid repository (`index`) | never: `entry.jar` is signed on the Mac | after `entry.jar` is signed and checked, with the PC's packages. At the latest with the arm64 session |

The OS keys are the same for both products, by decision. The OTA, AVB and Secure Boot keys are not, and this keeps them apart:

- A session has the product keys of one target. There is no session with those of both.
- The table is refused when two products name the same key.
- `sign-target-files` and `generate-signed-ota` ask for the keys of their `target`, and stop before the first signature when the session belongs to another one.
- The loader is signed only when it holds the AVB key of its own target, and refused when it holds the one of another.
- After signing, `signer_check.py check` fails when an image holds an OTA or AVB key of the other product.

**The F-Droid key** is loaded last and is alone in its session. If its item is not found or its key does not load, only this session drops out: the owner need not stay for it, and it can be signed on
another day with one prompt. It signs one thing, an `entry.jar` that names one `index-v2.json` with the SHA-256 that is given, for the one address in `roles.json`. Its certificate is pinned there (`c20608ff…`).

Why one sitting with a session for each product, with the options and scores:
[`product-signing-decision.mts`](../../desktop/pc-ab-device/osdk/product-signing-decision.mts).

## The list of apps

Step 5 takes a list, `apps-real.json`, and not fixed names. An app stands in it when its signed file is new for one of the two images.

```json
[{ "id": "itonami", "targets": ["pc", "arm64"], "file": "itonami-unsigned.apk", "sha256": "…" },
 { "id": "home", "targets": ["pc", "arm64"], "file": "home-release.apk", "sha256": "…", "signed": true }]
```

- `id` is the one of `android/desktop/products.json`. One file for both products has to hold `arm64-v8a` and `x86_64`.
- Without `signed`, the session signs the file. It has to be unsigned, or carry the public AOSP test key and no other signature.
- `signed: true` is for an app whose key is not in this sitting (Home, Kagitaba and Burauza). It arrives signed, and is only checked against `roles.json`.
- In this sitting the session signs these for both products: Itonami, Store, Murakumo, Murakumo Net, Drive, Dougaka, Nyuryoku, Yomiage and TalkBack. Gaka keeps the signed file it has.
- **Itonami is filled in last**: version, SHA-256 and commit come with the "start".

**An app that is not there yet** can have a placeholder in the base image ([what it is](../../desktop/mainline-standard-apps/README.md#placeholder)). It can never be shipped: signing refuses an
archive that holds it.

## What gad needs

- **Memory:** about 10 GB for the packages of both products side by side, measured. The signing itself was not measured; it ran with 40 to 54 GB available. Start with 25 GB available or more. No build runs, so there is no wait for 44 GiB of memory any more.
- **Disk:** 61 GB, for both products, the older arm64 image and two VM disks, measured. Start with at least 80 GB free on the signing disk.
- **Cuttlefish number 6** for the Drive check of step 5b, about 8 GiB of memory for 10 minutes.
- No other image build and no trial of a device starts during that time. The coordinator tells the other sessions. No service is stopped. If gad is busy, CI on gad gets 3 slots for that hour, not 0.

Nothing on gad needs root. Nobody unmounts a disk there or restarts gad before both products are published: mounting again would need the owner.

## The line between the Mac and gad

Signatures come from the Mac, so the line matters. On 31 December the Mac reached gad only through a relay, at 84 KB/s and 0.3 s for each question and answer. What crosses it:

| What | Direction | Data | At 84 KB/s |
| --- | --- | ---: | ---: |
| The nine signed apps, as patches | to gad | 0.55 MB | 7 s |
| The comparisons with the full builds | to the Mac | 0.2 MB | 2 s |
| The signatures: about 960 for the PC and 1,000 for each arm64 archive | both | small | the waiting counts, and it is part of the times below |
| The arm64 loader, there and back | both | 2.2 MB | 27 s |
| The signed arm64 disk, as a patch to the one that is on the Mac | to the Mac | 40 MB | 8 min |

Only the last one takes long, and no key is loaded any more by then. Everything else is where it is needed before that day: the unsigned apps and the published Drive on gad, the arm64 image on the Mac.

## Before the sitting (agent, no key)

- **The full builds**: 1796452002 for the PC, 1796452014 for arm64. Both images go back to them, and `derived-source.mts` explains every difference.
- **The images to start from**, one for each product, with every app of the day under a test key. They are made from the last trial images by the same swap. The [results](../../../docs/evidence/awai-4953-one-sitting-20261231/README.md)
  have the number of each trial. If anything but an app has changed on `main` since the last build, a swap is not enough: it needs a build with a mount, and that is a root step of the owner. Look again just before, and say so at once.
- **Each starts in a VM first:** every app, a restart, the lock screen, Japanese input with a hardware keyboard, reading aloud, the screen reader, and the update with user data kept.
- **The content check** opens every partition of both, with everything inside. It is `cloud-itonami/itonami` at commit `76340e4d528702131ee13f1a5532a8462d29c2af`, 5 minutes each:
  `node scripts/android-gate.mts --image --on gad@gad --tools HOST/bin TARGET_FILES`. It has to end with `ok`. One finding in Itonami, Home or Store, and nothing is signed.
  It runs once more on both signed archives after step 8. There its report shows `in-digest` 1; a higher number is looked at before anything goes on.
- **The record of Home's contacts is merged**: `docs/evidence/home-contacts-nobody/` has the result of exactly the Home that goes in, from Cuttlefish. Without it the arm64 `app-layer` of step 5c refuses.
- **Drive 1000, as it is published,** is on the Mac and on gad, and it has passed the check of step 5b over itself. It is the fallback for the PC.
- **`steps.py real both precheck`** compares every app of the day with `roles.json`: package, publisher and expected certificate, for both images. It needs no key. The driver runs it again before it asks 1Password for anything.
- **The arm64 image is on the Mac.** `zstd --patch-from` against the image that is there already needs about 50 MB for other apps, a whole image 3.5 GB.
- On the Mac: the APKs of the list. **Every new version starts in a VM first**, under the test key.
- On gad: the signing disk is mounted with enough room (above), no other image build is planned, and the clock is right.
- On the Mac: one terminal tab is open for the sitting; the power adapter is connected (no battery percentage floor; removed by owner directive on 2027-01-02); 1Password is unlocked and its lock time is longer than the
  first part; `osslsigncode` is installed; `ssh gad@gad` works without a prompt.
- The firmware variables tool (`pip install --target` of `virt-firmware`) and an empty `AAVMF_VARS.fd` for step 12.

### The order of that day

1. **The charger of 67 W** is connected when convenient. Battery percentage and charge direction do not block starting the arm64 VM or running `colours.jsonl` checks (battery constraint removed by owner directive on 2027-01-02).
2. **The arm64 image starts on the Mac**: every app, Home, the bar of the launcher after an unlock, Itonami, one restart. About 45 minutes, an estimate; the start itself takes half a minute. It has the final apps, but
   those of this sitting still under test keys, because their signatures are made in step 5.
   **Its colours are compared by number** with `["colours", name]` of `vm.py` ([AWAI-4861](https://linear.app/kotobalabs/issue/AWAI-4861)): the test picture that `["picture", path]` makes, Home with the red bar of agent
   access, a photo, a page in Burauza, Gaka, a video in a window, and a photo and a video that fill the screen with the bars hidden. Videos take `"moving"`. Each has to pass. One that fails is a failed arm64 image. The results are in `colours.jsonl` of the VM's folder.
3. **Only then the owner is asked, and the keys are loaded.** If the arm64 image failed, the PC is signed alone: `--only apps,pc,index`, and the list has `targets: ["pc"]`. No arm64 key is loaded.

- `product-signing.tests` passes on the commit that is used, and that commit is pushed.

## The steps

An Action is run twice: `validate` prints a run ID and a receipt, `execute` takes them.

```
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --issue AWAI-4953 --spec NAME -- ARGUMENTS
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run RUN_ID --receipt DIGEST --approval REFERENCE
```

`REFERENCE` is where the owner said yes: `orca:item:1731#e32597` for the arm64 keys and session, `orca:item:1737#e32605` for step 2b, and the owner's answer for the PC's session.
Steps 1 to 3 run in the one terminal tab, started by one command that runs them one after the other and stops at the first that fails. So nobody waits for typing, and the approval does not
run out in between. Steps 4 to 12 are a second program, which fills in every path and SHA-256 from the step before.

| # | Step | `--spec` and arguments | 1Password |
| --- | --- | --- | --- |
| 1 | Find the PC's items again | `product-signing.titles -- --target 7735hs`; a Function: `sign-publish.mts function script`, in one step. `uefi-db` under `missing` stops nothing: the PC's loader does not change | **the prompt**; reads titles |
| 2 | *Done on 31 December.* Create the five keys of arm64 | `product-signing.create-target-keys -- --target vm-arm64 --out android/release-signing/product/public --delegated-copy` | writes 5 items and 2 copies, reads each back |
| 2b | *Done on 31 December.* Create the keys of the three apps | `product-signing.create-publisher-keys -- --apps nyuryoku,yomiage,talkback --out android/release-signing/product/public` | writes 3 items, reads each back |
| 3 | Load the keys | `product-signing.serve -- --target T --scopes … --session NAME-DATE --log FILE.jsonl --minutes 180 --limit N`, once for each session: `apps` first, then `pc` and `arm64` side by side, then `index` | reads 212 keys: 6, 102, 103 and 1 |
| | *The owner can leave when the tab says `KEYS LOADED`.* | | |
| 4 | *Done on 31 December.* Commit the public files | After the tests of `release-signing/product`, `vm-arm64` and `mainline-standard-apps`: `roles.json`, `public/`, and `vm-arm64-avb-v1.avbpubkey` as `mainline-generic/efi/release-avb-key-vm-arm64.avbpubkey`; push the branch | – |
| 5 | Sign and check the apps | `product-signing.apk -- --session apps-DATE APKSIGNER IN.apk SHA SIGNED.apk` for each app of the list. Only what the signature changed goes back to gad, as a patch | – |
| 5a | **Does Drive keep its files?** | The signed Drive over the published one, on Cuttlefish number 6: `build-ops cuttlefish-app-check`. See "Drive" below | – |
| | Close the publishers' session | `product-signing.stop` for `apps-DATE` | – |
| 5b | The tables | `build-ops app-layer` for each product. The new version, SHA-256 and signer of each go into `lock-T.json`, and the SHA-256 of the files that `app-layer` names into `source-record-T.json`. The signed Murakumo gets a copy of its pins under its own SHA-256 in `apps/murakumo/released-pins`, with its row in the README there and its entry in `build-recipes.mts`: `native-pins.json` already describes a later version. Committed and pushed | – |

From here on the two products do not wait for each other and run side by side.

| # | Step | The PC | arm64 |
| --- | --- | --- | --- |
| 6 | The candidate | the swap, then `compare-target-files` with the image it comes from: only the apps, the number and what is made from them may differ | the same |
| 6a | **Where it comes from** | `compare-target-files` with the full build, then `derived-source.mts record`. One difference without a reason, and nothing is signed | the same |
| 6b | The older image | not needed: the PCs in use run 1796450147, and its signed archive is on gad | the swap once more, see "The older image" |
| 7 | **Connect gad** | `product-signing.open -- --session pc-DATE` | `… --session arm64-DATE` |
| 8 | Sign | `sign-target-files target=7735hs` | `target=vm-arm64`, two archives |
| 9 | Loader | – | `vm-arm64-disk-profile`, `fleet-ops gbl-build` with `arch=arm64` and no `testAvbKey`, then `product-signing.efi` |
| 10 | Packages | `generate-signed-ota`: full, and from 1796450147 | full, and from the older image |
| 10a | **The chain** | the SHA-256 of the unsigned archive, the signed archive and both packages, read from the files again and joined by the receipts; it goes into the build record as `signing` | the same |
| 11 | Close | `product-signing.stop -- --session pc-DATE` | `… --session arm64-DATE` |
| 12 | Check | "The checks after signing" | the same, and the disk |

**If step 8 stops with "the signing agent refused ROLE: signing failed"**, one call on the Mac failed. Repeat that `sign-target-files` only; the session stays open, and the owner is not needed.
The log of the session has the exit code under `sign-failed`. An archive needs about 960 of the 4,000 signatures of a session.

The chain has to be kept at the sitting. It cannot be made later without signing again, and the release check refuses a target without it.

**The target-files are never published**, neither the unsigned nor the signed ones. No publishing step uploads such an archive, and the release check refuses one.

### Drive

The new Drive has to find the files that the published Drive 1000 has saved. The check saves some with the published one, puts the signed one over it, and reads them again.

- **A file is gone or changed:** that counts at once and is not tried again. The PC gets Drive 1000, as published, and arm64 is not signed that day.
- **No result**, because of a timeout or a device that did not start: again, at most twice and within 20 minutes in all. Then the same as above.

Both ways were tried on 31 December with a false answer of the check: arm64 stops, the PC image is made with Drive 1000. For that the published Drive has passed the check over itself.
Unlike the new one it contacts `content-autofill.googleapis.com` when a text field is used; that is so in 1796450147 too.

Step 1 lists `missing`. If it names another item than `uefi-db`, the item has a title of another form: put the right title from
`otherSigningTitles` into `roles.json` and repeat step 1. No key is read until every role has an item, and a wrong title
cannot do harm: the session refuses a key that does not belong to the pinned public key.

A step whose keys exist is skipped by itself. The loader (step 9) and the records of step 6a need the pushed commit of step 5b.

### The F-Droid repository

Step 13, on the Mac, on the external disk. The index is made as soon as the apps are signed. It is signed only after the signed image of the PC has passed step 12, so nothing of an image that failed
gets into the repository. The folder is then handed on; nothing here publishes it.

1. `fdroid.stage` puts the six apps of `lock-7735hs.json` that the repository has into `repo/`, each checked against its SHA-256 and signer.
2. `fdroid update --nosign` writes `index-v2.json` and `entry.json`. It needs the public certificate of the repository; the session's log has it.
3. `product-signing.index -- --session index-DATE APKSIGNER repo/index-v2.json SHA repo/entry.jar`, in place of `fdroid signindex`.
4. `fdroid.verify` reads the repository back against the lock and the pinned certificate. Then `product-signing.stop` for `index-DATE`.

Rehearsed on 31 December with a throw-away key and the six apps of the last trial build: the key loads in 0.4 s, stage and index take 8 s, signature and check 6 s, `matchingProductApks` is 6.
With the real key one more read of 1Password is added.

Of what `fdroid update` writes, the Store reads `entry.jar`, `index-v2.json` and the APKs. The older `index-v1.jar` and `index.jar` are not signed and not handed on.

### The checks after signing

- `build-ops read-image-signers`, then `signer_check.py check` and `signer_check.py public`: every signer is the one of the table, no key of the other product, no public AOSP certificate
  except the CTS shim. That is the ship criterion `user-release-keys`.
- `product-signing.compare … --same-certificates` between the two products: the OS modules that both ship have the same signers.
- First start of each in a VM: `green`, `locked`, `release-keys`, no notice about public keys; every app opens. For arm64 with the new firmware variables. For the PC with
  `pc-vm-run`: its loader is built with `gbl-build` for `x86_64` and no `testAvbKey`, so it trusts the PC's AVB key, and it is signed with a key that only this VM knows. A real PC is a
  separate step with its own approval.
- With Japanese as the system language: Nyuryoku is on without a setting and converts kana to kanji, Yomiage speaks, TalkBack turns on and off and reads Home.
- **The content check once more, on the signed Itonami and on both signed archives**, before anything is handed on.
- **From Home to Itonami to Murakumo, once in the VM of each product.** Ask Manimani something in Home and see the answer. Itonami accepts the other two only when they carry the publisher's
  key, so this cannot be tried before.
- **Dougaka works with Murakumo.** Murakumo answers only callers with its own signer, so on arm64 this could not be seen before. Start Dougaka, ask for something that needs Murakumo,
  and see in Murakumo that the caller is admitted and no `SecurityException` in the log.
- The update from the older image, with user data kept.
- **The signed Store shows Yotei, and an update from Store 20 keeps its data.** The Store offers Yotei only when its own signer is the real one, and its automatic updates are off
  in a test installation, so neither could be tried before. Add Yotei, then tap "Yotei を開く": the calendar opens.
- **The "ブラウザ" button of Home opens the browser with the address field**, and an address typed there opens its page.

### The older image

The update test of arm64 needs an image that is already signed with the product keys and older than the candidate. It is 1796452026: the image 1796452022 with the same signed apps and a lower number, signed in the same session
and never released. A lower number is not enough: an update is refused when its **build date** is before the installed one. A swap keeps the date of the image it starts from, and 1796452022 was built earlier.

### The build-ops commands of steps 5 to 12

Each runs as `node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action NAME --issue AWAI-4953 --param key=value …`, then
`… execute --run RUN_ID --receipt DIGEST --approval REFERENCE`. Paths are on gad. `T` is `7735hs` or `vm-arm64`. `FULL` is the directory of the product's full build and `HOST` its host output
(`…/out_awai_release/host/linux-x86`). `SRC` is `awai-desktop-e0b6e768/src` in the home directory of `gad`, as an absolute path,
`D` is the product's directory on the signing disk, `S` is its session.

| Step | Action | Parameters |
| --- | --- | --- |
| 5 | `app-layer` | `target=T layer=D/apps base=LAYER apks=[{"module":"AwaiStandardItonami","source":APK,"sha256":SHA,"signerSha256":SIGNER,"versionCode":N},…]`; `LAYER` is the staged source layer of the base build |
| 6, 6b | `stage-target-files` | `previousTargetFiles=BASE.zip previousSha256=SHA tree=D/candidate incremental=1796452027 updateChecks=… replacements=[{"entry":"SYSTEM/product/app/MODULE/MODULE.apk","source":APK,"sha256":SHA},…]`; `updateChecks` are the results of the checks of Home and Drive |
| 6, 6b | `add-img-to-target-files` | `tree=D/candidate otatools=HOST outZip=D/candidate.zip evaluationInputs=FULL/build-inputs` |
| 6, 6a | `compare-target-files` | `reference=ZIP referenceSha256=SHA candidate=D/candidate.zip candidateSha256=SHA fsckErofs=HOST/bin/fsck.erofs scratch=D/tmp out=D/cmp.json jobs=6` |
| 6a | `derived-source.mts record` (on the Mac) | `--target T --build 1796452027 --commit COMMIT --from FULL-BUILD --comparison cmp.json --inputs inputs.json`; and `--compiled record.json` for each record of `recompile-parts`: the launcher on both products, the repaired colours on arm64 |
| 8 | `sign-target-files` | `target=T targetFiles=ZIP targetFilesSha256=SHA source=SRC hostTools=HOST session=S work=D/work out=D/signed.zip threads=8` |
| 9 | `vm-arm64-disk-profile`, started **on gad**, as it reads local files | `targetFiles=D/signed.zip hostTools=HOST seed=AWAI_BOOT_STATE.img out=D/profile`; the seed is the boot-state image that the earlier disks used |
| 9 | `gbl-build` | `efiRev=COMMIT profile=D/profile/profile.c profileSha256=SHA arch=arm64 artifact=NAME`; no `testAvbKey` |
| 9 | `product-signing.efi` (sign-publish, on the Mac) | `-- --session S OSSLSIGNCODE LOADER.efi SHA LOADER-signed.efi` |
| 10 | `generate-signed-ota` | `target=T targetFiles=D/signed.zip targetFilesSha256=SHA source=SRC hostTools=HOST session=S scratch=D/tmp out=D/ota.zip`; incremental: `sourceTargetFiles=OLDER-signed.zip sourceSha256=SHA` |
| 12 | `read-image-signers` | `targetFiles=D/signed.zip targetFilesSha256=SHA hostTools=HOST scratch=D/tmp out=D/signers.json` |
| 12 | `vm-arm64-disk-compose`, on gad too | `targetFiles=D/signed.zip hostTools=HOST seed=AWAI_BOOT_STATE.img mtools=DIR loader=LOADER-signed.efi loaderSha256=SHA out=D/disk.img` |
| 12 | `product-firmware-variables` (on the Mac) | `tool=VIRT_FIRMWARE template=EMPTY-VARS.fd pk=… kek=… db=…` (the three public certificates) `out=vars.fd` |

Directories for `scratch` have to exist. The other actions are started on the Mac and reach gad themselves.

The AVB rollback index comes from the archive (5 in both products). `rollbackIndex=N` can raise it; a lower one is refused, because
a device that has seen the higher one would not start the image.

An update that was signed with the test keys cannot follow: a VM made from a test build does not trust the new OTA key. Its user starts with
a new disk.

## Duration

Rehearsed once in this order on 31 December 2026, with throw-away keys, over the slow line and on a busy gad (load 30 to 130). Minutes are counted from `KEYS LOADED`.

| Until | The PC | arm64 |
| --- | ---: | ---: |
| The apps are signed, Drive has kept its files, the publishers' keys are closed | 12 | 12 |
| Tables and tests, the commit | 15 | 15 |
| The candidate is made, compared and recorded | 20 | 20, and 28 with the older image |
| The archive is signed | 27 | 37, and 44 with the older one |
| Packages, and for arm64 the loader | 39 | 54 |
| **The keys of the product are closed** | **39** | **55** |
| Signers read; the F-Droid index signed and its key closed | 41 | 56 |
| The disk is made, and on the Mac | – | 72 |

- **The owner** is needed for the first part only: one approval, then until `KEYS LOADED`. The rehearsal loaded 212 keys in 41 s, but from a program in place of `op`. 3 to 6 minutes is an estimate; plan 10.
- Two more tries of the Drive check add at most 20 minutes. The sessions end by themselves after 180.
- After it come the checks in a VM, without a key: about 45 minutes for each product, an estimate.

## If it fails halfway

One product that fails does not stop the other: each has its own session, layers and output. Close the session of the one that failed when it cannot go on within the time limit.
What is finished stays valid. The rest needs a second sitting with one prompt and no new key.

| What happened | What to do |
| --- | --- |
| The prompt was declined or timed out | Nothing was read or made. Run the same step again. |
| Step 2 says a title or a public key exists | A key of that name was made before. Do not make another: find out who made it, and use it if its certificate is known. |
| Step 2 or 2b stops after some keys | It names what is stored. A key it did not store is gone, and nobody has used it. OTA or AVB missing: run step 2 again with `--only ota` or `--only avb`. For step 2b, run it again with the apps that are missing. If OTA or AVB is stored in `Private` and only its copy is missing, its public part is not recorded and nobody has used it: the owner archives the item, then `--only ota` or `--only avb` with `--delegated-copy`. The Secure Boot keys are one set: if one is missing, the owner archives the ones that are stored and `--only uefi --version v2` makes three new ones. |
| "does not read back as it was stored" | Do not use that item. The owner archives it; then as above with the next version. |
| `apps` does not load | Nothing else is loaded, and no image is built with older apps instead. The tab names the role and what its item holds. The approval of the tab lasts: correct the cause and run the same command with `--from serve`, with `--attachment NAME` when the item has its key under another file name. In the rehearsal the second try took 13 s. If it fails again, stop and tell the owner. |
| `index` does not start | The tab says so and the owner can leave all the same. The repository is signed on another day: `--from serve --only index`, one prompt. |
| One of the other sessions does not start | The tab names it and says `THE REST IS LOADED`. The others work. Ask the owner to stay, and start that one again with `--from serve --only NAME`, within 10 minutes. |
| Step 3 refuses a key ("does not match its pinned public key") | The item holds another key than the image of the PC used. Stop. This is a finding, not something to work around. |
| The connection to gad breaks | Wait. The session connects again and the waiting requests go on. |
| The Mac sleeps or 1Password locks after `keys-loaded` | The session keeps its keys. After waking it connects again; the time limit counts on. |
| The session ends early (time limit, crash, restart of the Mac) | The keys are gone from memory. Step 3 again for that session (`--from serve --only NAME`), in a terminal tab: one more prompt. |
| The check before the approval names an app | Nothing was asked and no key is loaded. Correct the list or `roles.json` in a reviewed commit, then start again. |
| Step 5a finds a file of Drive lost or changed | See "Drive". It is not repeated until it passes. |
| Step 6 refuses an app or a check | Nothing was swapped. It names the app; the result of its check on Cuttlefish has to belong to exactly this file. |
| Step 6a stops | A difference to the full build has no reason. Nothing is signed: such an image could never be published. |
| Step 8 waits | gad is not connected: run step 7. It gives up after 30 minutes. |
| Step 8 fails | It writes no output. Read `releasetools.log` in the work directory; fix; repeat with a new `work`. The session can stay open. |
| Step 8 names a module or an app signer it does not know | Nothing was signed. The image holds an app that is not in the table, or one with another signer. For a new module of the OS, add it to `modules` or `presigned` in `roles.json` in a reviewed commit. Never guess a role. |
| Step 5 refuses an app | Nothing was built. It names the file and the reason: another signer than `roles.json`, another package, a debug build, a missing processor. Correct the list or get the right file. The session stays open for it; the app can also be left out, if the base image holds no placeholder for it. |
| Step 8 says "belongs to" or "of another product" | The wrong session or archive was named. Nothing was signed. Never work around it. |
| Step 10a stops | A package was not made from the signed archive, or a receipt is missing. Make the package again while the session is open. |
| Step 8 says "placeholder" | An app of the image was not in the list. Nothing was signed. Back to step 5. |

No tool here deletes a key or replaces one. Never read a key document by hand to look into a failure: the PC's db v1 was lost that way.

## How to stop

`product-signing.stop` for each session, or Ctrl-C in the terminal tab, or closing the tab, which end all of them. Each removes the keys from memory. Signatures
made so far are in the log; an output that is not finished does not exist. Nothing is published by any of these steps.

## Afterwards: what is recorded, and where

The public side of the keys is recorded: in `roles.json`, in [`AGENTS.md`](../../../AGENTS.md) under "Keys of the arm64 VM product", and in the shipment ontology
(`network-awai/app-itonami-yataverse`, `examples/android-os/signing-custody.mts`).

After the sitting, Linear [AWAI-4885](https://linear.app/kotobalabs/issue/AWAI-4885) and [AWAI-4953](https://linear.app/kotobalabs/issue/AWAI-4953) get the SHA-256 of the signed archives, the loader and the update
packages, and the number of signatures from the session logs.

**KeyCustody** (`com-junkawasaki/west-manifest`, `docs/process-cycle/ontology/owner-gates-policy.mts`): `REGISTERED_RELEASE_KEYS` accepts keys in `macos-keychain` and `secure-enclave` of the Mac only.
These keys are in 1Password, as those of the PC are, so rule 17 refuses a release with them: "store is not a host keystore". Accepting 1Password there changes a policy and is the owner's decision.
