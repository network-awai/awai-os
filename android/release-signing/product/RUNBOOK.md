# The owner's sitting: keys and signatures for arm64 Awai OS

What the owner approves, in which order, and what to do when a step fails. How the tools work is in the [README](README.md);
the task is [AWAI-4885](https://linear.app/kotobalabs/issue/AWAI-4885). The steps were rehearsed with throw-away keys and a program in place of `op`: all of
them on 2026-12-30 ([results](../../../docs/evidence/awai-4885-arm64-signing-rehearsal-20261230/README.md)), and again on 2026-12-31 with the two decisions below, 108 keys and five apps
([results](../../../docs/evidence/awai-4885-sitting-ready-20261231/README.md)). Not rehearsed, because it needs
1Password: the prompts themselves, how fast `op` answers, and whether the 97 OS items and the two publisher items, whose titles no record names, have the expected form.
A folder on the owner's Mac from the creation of the OS keys, `~/.awai-signing` (28 November), may name them. It counts as a secret path, so no agent opened it.

## What the owner does

One sitting. The owner has to be at the Mac for the first part only, until the session reports that the keys are loaded.

| | What 1Password shows | How often |
| --- | --- | --- |
| Approve the 1Password CLI for one terminal tab | "allow … to get CLI access" (Touch ID) | once |
| The same prompt again | only if the 1Password app locks, or if more than 10 minutes pass between two commands that use it | not expected |

An approval of the 1Password CLI holds for one account and one terminal tab. It ends after 10 minutes without use, after 12
hours, or when the app locks ([1Password](https://www.1password.dev/cli/app-integration-security/)). So every command that
uses 1Password runs in the **same terminal tab**, one after the other. An agent's shell call without a terminal may count as a
new session each time and prompt again.

Decided by the owner on 31 December 2026:

- **OTA and AVB get a copy in the delegated vault** (Orca item 1731, event e32597), as on the PC. Agents can then sign a later arm64 release without a prompt,
  inside the ledger's rules. PK, KEK and db are never copied. Step 2 runs with `--delegated-copy`.
- **Nyuryoku, Yomiage and TalkBack get publisher keys and go into both products** (item 1737, event e32605; [AWAI-168](https://linear.app/kotobalabs/issue/AWAI-168)). Step 2b
  runs, and step 5 signs five apps.

Dougaka gets the signature of `Awai Android Publisher — Murakumo IPC` (`24cb7408…`) and Drive that of
`Awai Android Publisher — network.awai.drive`, as on the PC. The build does not wait for any of the five: it is made and checked **before** the
sitting, with these apps under the public AOSP test key. In the sitting only their signatures change, and a short build puts them in.

## One sitting

All keys are read at the start, with one prompt, and stay in the memory of one process on the Mac. gad cannot ask for a signature until
`product-signing.open` connects it, after both short builds. So it can ask during steps 8 to 10 only, and not during a build. The log
shows when it was connected and every request.

The session is open for about an hour, and for up to two hours if the builds wait for memory. The Mac must stay on power and awake for that time. If the session ends early, one more prompt
loads the keys again.

### The memory on gad for the two short builds

Both builds keep the analysis of the base build, so they run with `reuseAnalysis=true`: 24 GiB for the build, and a start as soon as gad has 44 GiB
of memory and 12 GiB of swap free and no other image build runs. With `waitMinutes=30` the build waits for that moment by itself. In the
rehearsal of 2026-12-31, with the usual CI jobs running, gad had 44 GiB free in 203 of 214 readings, and the second build did not have to wait.

1. Before the sitting, the agent makes sure that no other image build is planned on gad for that time.
2. The owner is asked to start when gad has 44 GiB free.
3. If step 6 or 7 has not started after 30 minutes (the build then ends by itself), or was stopped twice, close the session. The signed apps stay valid and need no key again.
   Build when there is room, and open a second session for steps 8 to 11: one more prompt.

The last resort is fewer CI jobs on gad for that hour: 3 slots, not 0. The coordinator agrees it with the other sessions before the
sitting. It costs them more than half of their CI while it lasts: on 31 December 7 jobs ran and 14 waited, so pull requests would wait
more than twice as long. No service is stopped.

### If it takes longer than two hours

Split it at the same place. The first session signs the apps with `--scopes apps`, a few minutes after the keys are made, and is closed. The two
short builds run with no session open and no time limit. The second session loads `os,ota,avb,db` and does steps 8 to 11. The owner is needed
twice, for one prompt each time, and the keys are in memory for less than an hour in all.

## Before the sitting (agent, no key)

- **The full build**, from one commit of `main` into an empty output directory, about 4 h 30 min, and its checks. This was 1796452014.
- **The base build**: a short build on top of it with everything that is new since then, here the three apps under the test key (1796452016, 9 min). With new
  apps Soong repeats its analysis, so it needs 60 GiB of memory to start. That is why it is made before the sitting and not in it. Its checks are the comparison with the build
  before, the start in the VM, ten minutes without a crash, every app, the restart, and the update with user data kept. They stay valid for the signed image, because
  the short build changes only the signed apps and what contains them ([shown with a throw-away key](../../../docs/evidence/awai-4901-arm64-full-build-20261231/README.md)). The output and layers of both stay on gad.
- On the Mac: the five APKs to sign, with their SHA-256. Dougaka and Drive are unsigned. Nyuryoku, Yomiage and TalkBack are the files of the
  base build, which carry the public AOSP test key; the session replaces that signature and no other. Each of them holds `arm64-v8a` and
  `x86_64`, so the PC takes the same signed file.
- On gad: the signing disk is mounted with 100 GB free, no other image build is planned (above), and the clock is right.
- On the Mac: one terminal tab is open for the sitting, and a harmless command has shown that its commands stay in one session (`tty`, `ps -o sess`).
- On the Mac: power adapter connected, sleep off for the session (`caffeinate -s`), 1Password unlocked and its lock time longer than the
  first part, `osslsigncode` installed, `ssh gad@gad` works without a prompt.
- The firmware variables tool (`pip install --target` of `virt-firmware`) and an empty `AAVMF_VARS.fd` for step 12.
- `android/release-signing/product/public/` exists and is empty, and `product-signing.tests` passes on the commit that is used.

## The steps

An Action is run twice: `validate` prints a run ID and a receipt,
`execute` takes them.

```
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --issue AWAI-4885 --spec NAME -- ARGUMENTS
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run RUN_ID --receipt DIGEST --approval REFERENCE
```

`REFERENCE` is where the owner said yes: `orca:item:1731#e32597` for the keys and the session, `orca:item:1737#e32605` for step 2b. Steps 1 to 3 run in the one
terminal tab, started by one command that runs them one after the other and stops at the first that fails. So nobody waits for typing, and the approval does not run out in between.
Nothing of step 3 shows in the tab until the session ends; the driver reads `keys-loaded` from the log and says so.

| # | Step | `--spec` and arguments | 1Password |
| --- | --- | --- | --- |
| 1 | Find the PC's items | `product-signing.titles -- --target 7735hs`; a Function: `sign-publish.mts function script`, in one step. `ota`, `avb` and `uefi-db` under `missing` stop nothing: they are the PC's own keys, which this product does not use | **the prompt**; reads titles |
| 2 | Create the five keys | `product-signing.create-target-keys -- --target vm-arm64 --out android/release-signing/product/public --delegated-copy` | writes 5 items and 2 copies, reads each back |
| 2b | Create the keys of the three apps | `product-signing.create-publisher-keys -- --apps nyuryoku,yomiage,talkback --out android/release-signing/product/public` | writes 3 items, reads each back |
| 3 | Load the keys | `product-signing.serve -- --target vm-arm64 --scopes os,ota,avb,db,apps --session arm64-DATE --log FILE.jsonl --minutes 180 --limit 4000` | reads 108 keys |
| | *The owner can leave when the log shows `keys-loaded`.* | | |
| 4 | Commit the public files | After the tests of `release-signing/product`, `vm-arm64` and `mainline-standard-apps`: `roles.json`, `public/`, and `vm-arm64-avb-v1.avbpubkey` as `mainline-generic/efi/release-avb-key-vm-arm64.avbpubkey`; push the branch | – |
| 5 | Sign the apps | `product-signing.apk -- --session arm64-DATE APKSIGNER IN.apk SHA SIGNED.apk` for Dougaka, Drive, Nyuryoku, Yomiage and TalkBack; then `build-ops app-layer` with the signed files. The new SHA-256 and signer of each go into `lock-vm-arm64.json`, and the SHA-256 of the files that `app-layer` names (the APKs, `SHA256SUMS`, `receipt.json`) into `source-record-vm-arm64.json`; committed and pushed | – |
| 6 | The short build: the candidate | `source-build-overlay` over the output of the base build, `reuseAnalysis=true`; `compare-target-files` against the base build | – |
| 7 | The older image | `source-build-overlay` once more on top, see "The older image" | – |
| 7b | **Connect gad** | `product-signing.open -- --session arm64-DATE` | – |
| 8 | Sign both archives | `build-ops sign-target-files` with `target=vm-arm64` | – |
| 9 | Loader | `build-ops vm-arm64-disk-profile`, `fleet-ops gbl-build` with `arch=arm64` and no `testAvbKey`, then `product-signing.efi` | – |
| 10 | Update packages | `build-ops generate-signed-ota`: a full one, and one from the older image | – |
| 11 | Close the session | `product-signing.stop -- --session arm64-DATE` | – |
| 12 | Check | See "The checks after signing" | – |

Step 1 lists `missing`. If it names nothing but the three keys of the PC, go on. If it names another one, the item has a title of another form: put the right title from
`otherSigningTitles` into `roles.json` and repeat step 1. No key is read until every role has an item, and a wrong title
cannot do harm: the session refuses a key that does not belong to the pinned public key.

The loader (step 9) needs the pushed commit of step 4, the short build the one of step 5.

### The PC takes the same three apps

The signed files of step 5 also go into `lock-7735hs.json`, and `test_stage_vm_arm64.py` then expects the same apps in both locks again. The new entries of
`source-record-7735hs.json` come from staging the PC's layer with that lock. The next PC candidate is built from it after the sitting (item 1732, event e32601).

### The checks after signing

- `build-ops read-image-signers`, then `signer_check.py public`: no public AOSP certificate except the CTS shim. That is the ship criterion `user-release-keys`.
- `product-signing.compare … --same-certificates` with the PC's reading.
- Firmware variables, disk, first start: `green`, `locked`, `release-keys`.
- With Japanese as the system language: Nyuryoku is on without a setting and converts kana to kanji, Yomiage speaks, TalkBack turns on and off and reads Home.
- **Dougaka works with Murakumo.** Murakumo answers only callers with its own signer, so this could not be seen before: in the base build Dougaka has
  another one. Start Dougaka, ask for something that needs Murakumo, and see in Murakumo that the caller is admitted and no `SecurityException` in the log.
- Drive opens and keeps a file over a restart.
- The update from the older image, with user data kept.

### The older image

The update test needs an image that is already signed with the product keys and older than the candidate. It is the same commit, built once
more on top of the finished output with a lower build number, signed in the same session and never released. A lower number is not
enough: an update is refused when its **build date** is before the installed one, and this image is built later. So it also gets
an earlier date: `buildDateTime` = `ro.build.date.utc` of the candidate minus 3600.

### The build-ops commands of steps 5 to 12

Each runs as `node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action NAME --issue AWAI-4885 --param key=value …`, then
`… execute --run RUN_ID --receipt DIGEST --approval REFERENCE`. Paths are on gad. `HOST` is the host output of the **full** build
(`…/out_awai_release/host/linux-x86`); that of a short build holds only the host tools that it built again. `SRC` is `awai-desktop-e0b6e768/src` in the home directory of `gad`, as an absolute path, `D` is the signing disk, `S` is the session name.

| Step | Action | Parameters |
| --- | --- | --- |
| 5 | `app-layer` | `target=vm-arm64 layer=D/apps base=LAYER apks=[{"module":"AwaiStandardDougaka","source":APK,"sha256":SHA,"signerSha256":SIGNER},…]` for `AwaiStandardDougaka`, `AwaiStandardDrive`, `AwaiStandardNyuryoku`, `AwaiStandardYomiage` and `AwaiStandardTalkback`; `LAYER` is the staged source layer of the base build |
| 6 | `source-build-overlay`, the candidate | the parameters of the base build, and `lowerLayers=D/apps,BASE/upper,…` before the layers it had, `layerRoot=D/candidate mergedAt=FULL/source reuseAnalysis=true waitMinutes=30`, and the number and date of the base build: `buildNumber`, `buildDateTime` = its `ro.build.date.utc`. The day in `ro.lineage.version` still comes from the clock |
| 7 | `source-build-overlay`, the older image | the same, with `lowerLayers=D/candidate/upper,D/apps,BASE/upper,…`, `layerRoot=D/older mergedAt=FULL/source buildNumber=LOWER buildDateTime=DATE` |
| 8 | `sign-target-files` | `target=vm-arm64 targetFiles=ZIP targetFilesSha256=SHA source=SRC hostTools=HOST session=S work=D/work out=D/signed.zip threads=8` |
| 9 | `vm-arm64-disk-profile`, started **on gad**, as it reads local files | `targetFiles=D/signed.zip hostTools=HOST seed=AWAI_BOOT_STATE.img out=D/profile`; the seed is the boot-state image that the earlier disks used |
| 9 | `gbl-build` | `efiRev=COMMIT profile=D/profile/profile.c profileSha256=SHA arch=arm64 artifact=NAME`; no `testAvbKey` |
| 9 | `product-signing.efi` (sign-publish, on the Mac) | `-- --session S OSSLSIGNCODE LOADER.efi SHA LOADER-signed.efi` |
| 10 | `generate-signed-ota` | `target=vm-arm64 targetFiles=D/signed.zip targetFilesSha256=SHA source=SRC hostTools=HOST session=S scratch=D/tmp out=D/ota.zip`; incremental: `sourceTargetFiles=D/older-signed.zip sourceSha256=SHA` |
| 12 | `read-image-signers` | `targetFiles=D/signed.zip targetFilesSha256=SHA hostTools=HOST scratch=D/tmp out=D/signers.json` |
| 12 | `vm-arm64-disk-compose`, on gad too | `targetFiles=D/signed.zip hostTools=HOST seed=AWAI_BOOT_STATE.img mtools=DIR loader=LOADER-signed.efi loaderSha256=SHA out=D/disk.img` |
| 12 | `product-firmware-variables` (on the Mac) | `tool=VIRT_FIRMWARE template=EMPTY-VARS.fd pk=… kek=… db=…` (the three public certificates) `out=vars.fd` |

Directories for `scratch` have to exist. The other actions are started on the Mac and reach gad themselves. For 1796452016 all of these are filled in: `BASE` is 1796452016, `FULL` is 1796452014, the older image is 1796452015, and the session is `arm64-20261231`.

The AVB rollback index comes from the archive (5 in 1796452010, as in the PC's). `rollbackIndex=N` can raise it; a lower one is refused, because
a device that has seen the higher one would not start the image.

An update that was signed with the test keys cannot follow: a VM made from a test build does not trust the new OTA key. Its user starts with
a new disk.

## Duration

| Part | Time | Basis |
| --- | --- | --- |
| Steps 1 to 3, **the owner is present** | 5 to 10 min | Estimate. In December `op` read the keys of 99 roles in 2 min 5 s; here it reads 108, makes 8 and copies 2. With the stand-in for `op`, all four steps took 7 s |
| Steps 4 and 5 | 5 to 10 min | Estimate. Measured: 18 s for the five signatures, 3 s for the layer, 25 s for the tests before each commit; the rest is the copy to gad and the push |
| Step 6, the short build | 6 to 9 min, and the wait for memory | Measured with five apps: 5 min 58 s with the comparison of the source, and no wait. With two apps on 30 December it was 7 min 24 s for the build alone, after a wait of 4 min |
| Step 7, the older image | 6 to 10 min | Measured: 5 min 36 s; on 30 December 8 min 9 s for the build alone |
| Step 8 | 4 to 10 min for each archive | Measured: 3 min 58 s and 3 min 55 s; up to 10 min on 30 December |
| Step 9 | 3 min | Measured: profile 1 s, loader build 2 min, signature under 1 s |
| Step 10 | 4 min for the full package, 2 to 4 min for an incremental one | Measured: 4 min 22 s for the full one, 1 min 27 s for the one from the older image; 3 min 44 s for a larger difference of 54 MB |
| Step 12, signers | 15 s for each image | Measured |
| Step 12, disk, transfer to the Mac, first boot, update | 45 to 60 min | Disk 6 min, transfer 3 min as a difference to a disk the Mac has, up to 30 min without one; boot and update 15 min |

The session is open for steps 3 to 11, together 45 to 75 minutes without a wait for memory. `--minutes 180` and `--limit 4000` leave room to repeat step 8: one archive takes 968 signatures.

## If it fails halfway

| What happened | What to do |
| --- | --- |
| The prompt was declined or timed out | Nothing was read or made. Run the same step again. |
| Step 2 says a title or a public key exists | A key of that name was made before. Do not make another: find out who made it, and use it if its certificate is known. |
| Step 2 or 2b stops after some keys | It names what is stored. A key it did not store is gone, and nobody has used it. OTA or AVB missing: run step 2 again with `--only ota` or `--only avb`. For step 2b, run it again with the apps that are missing. If OTA or AVB is stored in `Private` and only its copy is missing, its public part is not recorded and nobody has used it: the owner archives the item, then `--only ota` or `--only avb` with `--delegated-copy`. The Secure Boot keys are one set: if one is missing, the owner archives the ones that are stored and `--only uefi --version v2` makes three new ones. |
| "does not read back as it was stored" | Do not use that item. The owner archives it; then as above with the next version. |
| Step 3 refuses a key ("does not match its pinned public key") | The item holds another key than the image of the PC used. Stop. This is a finding, not something to work around. |
| The connection to gad breaks | Wait. The session connects again and the waiting requests go on. |
| The Mac sleeps or 1Password locks after `keys-loaded` | The session keeps its keys. After waking it connects again; the time limit counts on. |
| The session ends early (time limit, crash, restart of the Mac) | The keys are gone from memory. Step 3 again, in a terminal tab: one more prompt. |
| Step 6 or 7 does not start, or is stopped | Memory on gad: see "The memory on gad for the two short builds". A stopped build goes on when its `upper` is named first in `lowerLayers`. |
| Step 8 waits | gad is not connected: run step 7b. It gives up after 30 minutes. |
| Step 8 fails | It writes no output. Read `releasetools.log` in the work directory; fix; repeat with a new `work`. The session can stay open. |
| Step 8 names a module or an app signer it does not know | Nothing was signed. The image holds an app that is not in the table, or one with another signer. For a new module of the OS, add it to `modules` or `presigned` in `roles.json` in a reviewed commit. Never guess a role. |

No tool here deletes a key or replaces one. Never read a key document by hand to look into a failure: the PC's db v1 was lost that way.

## How to stop

`product-signing.stop`, Ctrl-C in the terminal tab, or closing the tab. Each ends the session and removes the keys from memory. Signatures
made so far are in the log; an output that is not finished does not exist. Nothing is published by any of these steps.

## Afterwards: what is recorded, and where

The fingerprints come from the output of step 2 and from `roles.json`; replace each `<…>`. Merge these only then.

**awai-os `AGENTS.md`**, section "Keys of the arm64 VM product", after the table:

```markdown
Created on <DATE> with the owner's approval (`orca:item:1731#e32597`), in one sitting. OTA and AVB have a copy in the delegated vault; PK, KEK and db do not.

| Key | Public fingerprint (SHA-256) |
| --- | --- |
| OTA v1, certificate | `<ota certificate>` |
| AVB v1, key in the AVB format | `<avb key>` |
| Secure Boot PK v1, certificate | `<PK certificate>` |
| Secure Boot KEK v1, certificate | `<KEK certificate>` |
| Secure Boot db v1, certificate | `<db certificate>` |
```

In the table of "7735HS standard APK publisher signing":

```markdown
| `network.awai.nyuryoku` | `Awai Android Publisher — network.awai.nyuryoku` |
| `network.awai.yomiage` | `Awai Android Publisher — network.awai.yomiage` |
| `com.android.talkback` | `Awai Android Publisher — com.android.talkback` |
```

**Shipment ontology**, `network-awai/app-itonami-yataverse`, `examples/android-os/signing-custody.mts`, `signingKeys`; `ota` and `avb` have
the delegated copy, as the PC's do:

```ts
  { keyId: 'vm-arm64-ota-v1', label: 'OTA の署名鍵（arm64 の VM）', storeId: 'op-delegated-vault', algorithm: 'rsa-4096',
    approval: 'delegated', status: 'active', publicFingerprint: 'x509-sha256:<ota certificate>', issuedOn: '<DATE>', tracker: 'AWAI-4885', note: '' },
  { keyId: 'vm-arm64-avb-v1', label: 'AVB の署名鍵（arm64 の VM）', storeId: 'op-delegated-vault', algorithm: 'rsa-4096',
    approval: 'delegated', status: 'active', publicFingerprint: 'avb-sha256:<avb key>', issuedOn: '<DATE>', tracker: 'AWAI-4885', note: '' },
  { keyId: 'vm-arm64-uefi-pk-v1', label: 'UEFI Secure Boot の PK（arm64 の VM）', storeId: 'op-owner-vault', algorithm: 'rsa-2048',
    approval: 'owner-each-time', status: 'active', publicFingerprint: 'x509-sha256:<PK certificate>', issuedOn: '<DATE>', tracker: 'AWAI-4885', note: '' },
  { keyId: 'vm-arm64-uefi-kek-v1', label: 'UEFI Secure Boot の KEK（arm64 の VM）', storeId: 'op-owner-vault', algorithm: 'rsa-2048',
    approval: 'owner-each-time', status: 'active', publicFingerprint: 'x509-sha256:<KEK certificate>', issuedOn: '<DATE>', tracker: 'AWAI-4885', note: '' },
  { keyId: 'vm-arm64-uefi-db-v1', label: 'UEFI Secure Boot の db（arm64 の VM）', storeId: 'op-owner-vault', algorithm: 'rsa-2048',
    approval: 'owner-each-time', status: 'active', publicFingerprint: 'x509-sha256:<db certificate>', issuedOn: '<DATE>', tracker: 'AWAI-4885', note: '' },
```

**KeyCustody**, `com-junkawasaki/west-manifest`, `docs/process-cycle/ontology/owner-gates-policy.mts`: `REGISTERED_RELEASE_KEYS` accepts keys in
`macos-keychain` and `secure-enclave` of the Mac only, so these five cannot be entered as they are, and neither are the PC's
keys. A release of arm64 under rule 17 will therefore be refused with "store is not a host keystore". Accepting
1Password there changes a policy and is the owner's decision. If it is made, the entries are:

```ts
  "awai-vm-arm64-ota-v1": { host: "21mbp", store: "<store name of that decision>", publicKeySha256: "<ota certificate>", schemes: ["rsa-pkcs1v15-sha256"], registeredAt: "<DATE-TIME>" },
  "awai-vm-arm64-avb-v1": { host: "21mbp", store: "<store name of that decision>", publicKeySha256: "<avb key>", schemes: ["rsa-pkcs1v15-sha256"], registeredAt: "<DATE-TIME>" },
  "awai-vm-arm64-uefi-db-v1": { host: "21mbp", store: "<store name of that decision>", publicKeySha256: "<db certificate>", schemes: ["rsa-pkcs1v15-sha256"], registeredAt: "<DATE-TIME>" },
```

**Linear AWAI-4885**: the same table, the SHA-256 of the signed archive, loader and update package, and the number of signatures
from the session log.
