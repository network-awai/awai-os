# The owner's sitting: keys and signatures for arm64 Awai OS

What the owner approves, in which order, and what to do when a step fails. How the tools work is in the [README](README.md);
the task is [AWAI-4885](https://linear.app/kotobalabs/issue/AWAI-4885). Every step was rehearsed on 2026-12-30 with throw-away keys and a
program in place of `op` ([results](../../../docs/evidence/awai-4885-arm64-signing-rehearsal-20261230/README.md)). Not rehearsed, because it needs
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

The owner decides three things before the start:

1. **A copy of OTA and AVB in the delegated vault?** The PC has one, so that agents can sign a release without a prompt, inside
   the ledger's rules. Without the copy, every later arm64 release needs a sitting like this one. PK, KEK and db are never copied.
2. **Three apps only arm64 re-signs.** Nyuryoku, Talkback and Yomiage carry the public AOSP test key today. The table signs them with the
   PC's `releasekey`. The owner's decision of 30 December covers this only if these apps count as part of the OS.
3. **Which publisher signs which app of the arm64 image?** An app carries its publisher's signature before the build starts.
   - *Dougaka* now has the signer `a90ff0c5…` of an old development catalog. The recorded signer is `Awai Android Publisher — Murakumo IPC`
     (`24cb7408…`), as on the PC. The unsigned arm64 APK of the PC's version is ready.
   - *Drive* is not in the arm64 image. The unsigned arm64 APK of the PC's version is ready for `Awai Android Publisher — network.awai.drive`,
     if Drive is to ship there at all.

   Both keys exist and were approved for these packages; this uses them for one more APK each. With either app, the image has to be
   **built again after the signature**, about 2 h 35 min. See "One sitting or two".

## One sitting or two

| | Prompts | The owner is at the Mac | What it costs |
| --- | --- | --- | --- |
| **A. No new app signature.** The image that is built already gets signed | 1 | once, 5 to 10 min | Dougaka keeps its old signer, Drive stays out |
| **B. Apps first, one session** (recommended when an app is signed) | 1 | once, 5 to 10 min | The session stays open during the build, about 3 h 30 min: 105 keys in the memory of one process on the Mac, which must not sleep. If it ends early, one more prompt |
| C. Apps first, then a second sitting after the build | 2 | twice: 2 min, then 5 to 10 min | No open session during the build. The owner has to come back at a time that depends on the build |

B needs no second prompt because the keys stay loaded: `--scopes os,ota,avb,db,apps --minutes 360`. gad could ask for OS, OTA and AVB
signatures during the build; the log would show it, and `--limit 2000` bounds it (one archive takes 968). C is the choice if that is not wanted.

## Before the sitting (agent, no key)

- The build to sign: `target-files` of one recorded commit, with its SHA-256, and the APKs of the publishers in it.
- On gad: the signing disk is mounted with 60 GB free, no other heavy job runs, and the clock is right.
- On the Mac: power adapter connected, sleep off for the session (`caffeinate -s`), 1Password unlocked and its lock time longer than the
  first part, `osslsigncode` installed, `ssh gad` works without a prompt.
- `android/release-signing/product/public/` exists and is empty, and `product-signing.tests` passes on the commit that is used.

## The steps

An Action is run twice: `validate` prints a run ID and a receipt,
`execute` takes them.

```
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --issue AWAI-4885 --spec NAME -- ARGUMENTS
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run RUN_ID --receipt DIGEST --approval REFERENCE
```

`REFERENCE` is where the owner said yes, such as an Orca item. Steps 1 to 3 run in the one terminal tab.

| # | Step | `--spec` and arguments | 1Password |
| --- | --- | --- | --- |
| 1 | Find the PC's items | `product-signing.titles -- --target 7735hs`; a Function: `sign-publish.mts function script`, in one step | **the prompt**; reads titles |
| 2 | Create the five keys | `product-signing.create-target-keys -- --target vm-arm64 --out android/release-signing/product/public` and, if decided, `--delegated-copy` | writes 5 items (7 with the copy), reads each back |
| 3 | Open the session | `product-signing.serve -- --target vm-arm64 --scopes os,ota,avb,db --session arm64-DATE --log FILE.jsonl --minutes 180 --limit 2000`; for B `--scopes os,ota,avb,db,apps --minutes 360` | reads 103 keys, for B 105 |
| | *The owner can leave when the log shows `keys-loaded`.* | | |
| 4 | Commit the public files | `roles.json`, `public/`, and `vm-arm64-avb-v1.avbpubkey` as `mainline-generic/efi/release-avb-key-vm-arm64.avbpubkey`; push the branch | – |
| 4a | B and C only: sign the apps, pin them, build | `product-signing.apk -- --session arm64-DATE APKSIGNER UNSIGNED.apk SHA SIGNED.apk` for each app; new SHA-256 and signer in `lock-vm-arm64.json`; the full build of that commit | – |
| 5 | Sign the archive | `build-ops sign-target-files` with `target=vm-arm64` | – |
| 6 | Loader | `build-ops vm-arm64-disk-profile`, `fleet-ops gbl-build` with `arch=arm64` and no `testAvbKey`, then `product-signing.efi` | – |
| 7 | Update package | `build-ops generate-signed-ota` | – |
| 8 | Close the session | `product-signing.stop -- --session arm64-DATE` | – |
| 9 | Check | `build-ops read-image-signers`, `product-signing.compare … --same-certificates` with the PC's reading; firmware variables, disk, boot, update | – |

Step 1 lists `missing`. If it is empty, go on; without app signatures, the two `publisher-…` roles may stay there. If not, the item has a title of another form: put the right title from
`otherSigningTitles` into `roles.json` and repeat step 1. No key is read until every role has an item, and a wrong title
cannot do harm: the session refuses a key that does not belong to the pinned public key.

Step 5 may start before step 4 is pushed. Only the loader needs the pushed commit.

### The build-ops commands of steps 5 to 9

Each runs as `node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action NAME --issue AWAI-4885 --param key=value …`, then
`… execute --run RUN_ID --receipt DIGEST --approval REFERENCE`. Paths are on gad. `HOST` is the host output of a build
(`…/out_awai_release/host/linux-x86`), `SRC` is `/home/gad/awai-desktop-e0b6e768/src`, `D` is the signing disk, `S` is the session name.

| Step | Action | Parameters |
| --- | --- | --- |
| 5 | `sign-target-files` | `target=vm-arm64 targetFiles=ZIP targetFilesSha256=SHA rollbackIndex=1 source=SRC hostTools=HOST session=S work=D/work out=D/signed.zip threads=8` |
| 6 | `vm-arm64-disk-profile` | `targetFiles=D/signed.zip hostTools=HOST seed=AWAI_BOOT_STATE.img out=D/profile`; the seed is the boot-state image that the earlier disks used |
| 6 | `gbl-build` | `efiRev=COMMIT profile=D/profile/profile.c profileSha256=SHA arch=arm64 artifact=NAME`; no `testAvbKey` |
| 6 | `product-signing.efi` (sign-publish, on the Mac) | `-- --session S OSSLSIGNCODE LOADER.efi SHA LOADER-signed.efi` |
| 7 | `generate-signed-ota` | `target=vm-arm64 targetFiles=D/signed.zip targetFilesSha256=SHA source=SRC hostTools=HOST session=S scratch=D/tmp out=D/ota.zip`; incremental: `sourceTargetFiles=D/previous-signed.zip sourceSha256=SHA` |
| 9 | `read-image-signers` | `targetFiles=D/signed.zip targetFilesSha256=SHA hostTools=HOST scratch=D/tmp out=D/signers.json` |
| 9 | `vm-arm64-disk-compose` | `targetFiles=D/signed.zip hostTools=HOST seed=AWAI_BOOT_STATE.img mtools=DIR loader=LOADER-signed.efi loaderSha256=SHA out=D/disk.img` |
| 9 | `product-firmware-variables` (on the Mac) | `tool=VIRT_FIRMWARE template=EMPTY-VARS.fd pk=… kek=… db=…` (the three public certificates) `out=vars.fd` |

An update that was signed with the test keys cannot follow: a VM made from a test build does not trust the new OTA key. Its user starts with
a new disk.

## Duration

| Part | Time | Basis |
| --- | --- | --- |
| Steps 1 to 3, **the owner is present** | 5 to 10 min | Estimate. In December `op` read the keys of 99 roles in 2 min 5 s; here it reads 103 and makes 5. Without `op`, the three steps took under 1 min |
| Step 4 | a few minutes | Estimate |
| Step 4a, apps and build | about 2 h 40 min | A signature takes seconds; build 1796452010 took 2 h 34 min |
| Step 5 | 6 to 10 min | Measured three times: 5 min 49 s, 6 min 16 s, 9 min 38 s, the last on a busy host |
| Step 6 | 3 min | Measured: profile 1 s, loader build 2 min, signature under 1 s |
| Step 7 | 2 to 4 min, incremental (1 min 50 s for 169 KB, 3 min 44 s for 54 MB) | Measured |
| Step 9, signers | 15 s for each image | Measured |
| Step 9, disk, transfer to the Mac, first boot, update | 45 to 60 min | Disk 6 min, transfer 3 min as a difference to a disk the Mac has, up to 30 min without one; boot and update 15 min |

The session is open for steps 3 to 7: about 30 minutes in A, about 3 h 30 min in B. The limits above leave room to repeat step 5.

## If it fails halfway

| What happened | What to do |
| --- | --- |
| The prompt was declined or timed out | Nothing was read or made. Run the same step again. |
| Step 2 says a title or a public key exists | A key of that name was made before. Do not make another: find out who made it, and use it if its certificate is known. |
| Step 2 stops after some keys | It names what is stored. A key it did not store is gone, and nobody has used it. OTA or AVB missing: run step 2 again with `--only ota` or `--only avb`. The Secure Boot keys are one set: if one is missing, the owner archives the ones that are stored and `--only uefi --version v2` makes three new ones. |
| "does not read back as it was stored" | Do not use that item. The owner archives it; then as above with the next version. |
| Step 3 refuses a key ("does not match its pinned public key") | The item holds another key than the image of the PC used. Stop. This is a finding, not something to work around. |
| The connection to gad breaks | Wait. The session connects again and the waiting requests go on. |
| The Mac sleeps or 1Password locks after `keys-loaded` | The session keeps its keys. After waking it connects again; the time limit counts on. |
| The session ends early (time limit, crash, restart of the Mac) | The keys are gone from memory. Step 3 again, in a terminal tab: one more prompt. |
| Step 5 fails | It writes no output. Read `releasetools.log` in the work directory; fix; repeat with a new `work`. The session can stay open. |
| Step 5 names a module it does not know | Add it to `modules` or `presigned` in `roles.json` in a reviewed commit. Never guess a role. |

No tool here deletes a key or replaces one. Never read a key document by hand to look into a failure: the PC's db v1 was lost that way.

## How to stop

`product-signing.stop`, Ctrl-C in the terminal tab, or closing the tab. Each ends the session and removes the keys from memory. Signatures
made so far are in the log; an output that is not finished does not exist. Nothing is published by any of these steps.

## Afterwards: what is recorded, and where

The fingerprints come from the output of step 2 and from `roles.json`; replace each `<…>`. Merge these only then.

**awai-os `AGENTS.md`**, section "Keys of the arm64 VM product", after the table:

```markdown
Created on <DATE> with the owner's approval (<REFERENCE>), in one sitting; copy in the delegated vault: <yes|no>.

| Key | Public fingerprint (SHA-256) |
| --- | --- |
| OTA v1, certificate | `<ota certificate>` |
| AVB v1, key in the AVB format | `<avb key>` |
| Secure Boot PK v1, certificate | `<PK certificate>` |
| Secure Boot KEK v1, certificate | `<KEK certificate>` |
| Secure Boot db v1, certificate | `<db certificate>` |
```

**Shipment ontology**, `network-awai/app-itonami-yataverse`, `examples/android-os/signing-custody.mts`, `signingKeys`; with the
delegated copy, `ota` and `avb` take `storeId: 'op-delegated-vault'` and `approval: 'delegated'`, as the PC's do:

```ts
  { keyId: 'vm-arm64-ota-v1', label: 'OTA の署名鍵（arm64 の VM）', storeId: 'op-owner-vault', algorithm: 'rsa-4096',
    approval: 'owner-each-time', status: 'active', publicFingerprint: 'x509-sha256:<ota certificate>', issuedOn: '<DATE>', tracker: 'AWAI-4885', note: '' },
  { keyId: 'vm-arm64-avb-v1', label: 'AVB の署名鍵（arm64 の VM）', storeId: 'op-owner-vault', algorithm: 'rsa-4096',
    approval: 'owner-each-time', status: 'active', publicFingerprint: 'avb-sha256:<avb key>', issuedOn: '<DATE>', tracker: 'AWAI-4885', note: '' },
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
