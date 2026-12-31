# Build 150 of the PC, and one sitting for both products (AWAI-4953)

31 December 2026. Test keys and throw-away keys only. No product key was made, read or used, and nothing here is published.

| Asked | Shown |
| --- | --- |
| A short PC build on top of the full build 1796452002 | works: 7 to 11 min instead of a night. Every difference has a reason, [below](#the-builds) |
| The same for arm64 | works, 8 min |
| The image in use, in a virtual PC on gad | [below](#in-the-virtual-pc) |
| Both products signed in one sitting | rehearsed with throw-away keys, [below](#the-rehearsal). One sitting with one session per product scores 133, two sittings 118 |
| An update from 1796450147 that keeps the data | [below](#the-update-from-1796450147), and once more [with the last apps](#the-last-rehearsal) |
| The whole sitting in its final order | [below](#the-last-rehearsal) |

## The builds

Each is made in a new layer. The output of the full builds was only read.

| Build | Product | On top of | What is new | Time |
| --- | --- | --- | --- | --- |
| 1796452017 | PC | 1796452002 | Nyuryoku, Yomiage and TalkBack; a placeholder for Itonami | 183 s, and 216 s of waiting for memory; with the analysis |
| 1796452018 | arm64 | 1796452016 | a placeholder for Itonami | 507 s |
| 1796452020 | PC | 1796452017 | Itonami 1006 | 671 s on a busy host |
| 1796452022 | arm64 | 1796452018 | Itonami 1006 | 1,181 s on a busy host, and 121 s of waiting |
| 1796452023 | PC | 1796452020 | the last trial: Home 51, Store 21, Murakumo 1002, Murakumo Net 1001, Dougaka 1001, Drive 2001, Kagitaba 1001 and Burauza 1001 | 493 s, and 360 s of waiting; with the analysis |
| 1796452024 | arm64 | 1796452022 | the same eight apps | 693 s |

In 1796452023 and 1796452024, Home, Kagitaba and Burauza have their final signature. Itonami, Store, Murakumo, Murakumo Net, Dougaka, Drive, Nyuryoku, Yomiage
and TalkBack have the test signature and get theirs in the sitting.

The source of 1796452017 is that of 1796452002: 1,259 projects, none differs from its pin, the same kernel and patches.

| Compared | Equal | Different | Why |
| --- | ---: | ---: | --- |
| [1796452017 with 1796452002](comparison-1796452017-with-1796452002.json) | 12,748 | 19, and 3 new | the three apps are new. 1 is the placeholder, 7 hold the number and date, 2 list the files, 8 are made from these, and in `vendor_service_contexts` a label that stood there twice stands there once |
| 1796452017 with 1796450149 | 8,098 | 4,650, and 22 new | next table |
| [1796452020 with 1796452017](comparison-1796452020-with-1796452017.json) | 12,754 | 16 | Itonami, 7 with the number and date, 8 made from these |
| [1796452018 with 1796452016](comparison-1796452018-with-1796452016.json) | 13,517 | 16 | the same |
| [1796452022 with 1796452018](comparison-1796452022-with-1796452018.json) | 13,517 | 16 | the same |
| [1796452023 with 1796452020](comparison-1796452023-with-1796452020.json) | 12,747 | 23 | the eight apps, 7 with the number, the date and the new names of the build user and host, 8 made from these |
| [1796452024 with 1796452022](comparison-1796452024-with-1796452022.json) | 13,510 | 23 | the same |

1796450149 is the last PC image of December, signed with product keys:

| Files | Why they differ |
| ---: | --- |
| 4,342 | kernel and modules: another build path and date; same release, compiler and configuration |
| 194 | the signing key |
| 45 | made from other files of this list |
| 39 | not reproducible, checked in [AWAI-4866](../../../android/desktop/manifest/README.md) |
| 10 | the source: Itonami, `build.prop` of system and vendor, the overlay of the framework, Agent access and its permissions, the setup, Settings, and the graphics allocator with its APEX |
| 20 | number and date 7, order 7, lists of files 4, OTA tool 1, build environment 1 |
| 22 only in the new one | precompiled code of 7 system apps, 6 overlays with the Awai name, the start animation, the three new apps and their files |

## In the virtual PC

1796452017 and then 1796452020 on gad, in a VM with Secure Boot and a TPM, with the loader that trusts the test key.

| Looked at | Seen |
| --- | --- |
| Start | verified boot `green`, `locked`, SELinux enforcing; a restart takes less than 45 s |
| Apps | 21 in the list of apps, 20 open. The camera app is listed and closes without a word: the machine has no camera. The same on arm64 |
| Japanese | Nyuryoku converts kana to kanji with a hardware keyboard and with the one on the screen |
| Reading aloud | Yomiage is the default voice and its audio track runs; the VM has no sound card, so nobody heard it. Play in Settings stays grey |
| Screen reader | TalkBack turns on and speaks. In Home 26 the keys did not move it and Home was read as one page; Home 51 repairs this |

arm64 1796452022 on the Mac: `green`, 20 of 21 apps, restart works.

## The rehearsal

The owner's part and all later steps, for both products, with throw-away keys and a program in place of `op`.

| Step | PC, s | arm64, s |
| --- | ---: | ---: |
| Public files and tests | 46 | – |
| Signing the apps, layers | 158 | – |
| Short build | 354 | 867 |
| The older image | – | 637 |
| Signing the archive | 300 | 466, and 521 for the older one |
| Loader | – | about 180 |
| Full package | 248 | 406 |
| Incremental package | 429 | 236 |
| Reading the signers | 115 | 114 |

Every signer was the one of the table. A session whose publisher keys do not load ends after about 1 s without loading anything else, and the second try in the same tab took 13 s.

## The update from 1796450147

147 was signed again with the throw-away keys (493 s), started, and updated to 1796452020 with the incremental package.

- The restart took less than 30 s; slot `_b`, `green`, all user data there. Itonami went from 1004 to 1006 and Home from 25 to 26.
- The colour theme chosen in Itonami 1004 is not taken over.
- Nyuryoku is installed, but the keyboard of 147 stays the default, and no voice is chosen. A PC set up fresh has both. Left as it is for 150.
- The update screen of 147 names LineageOS.

## The last trial of the PC

1 January 2027, 1796452023 in the virtual PC, set up fresh and in Japanese.

| Looked at | Seen |
| --- | --- |
| Start, restart | SELinux enforcing; the lock screen is there less than 65 s after "Restart" was pressed |
| Apps | started one after the other: 20 stay open and none crashes. The camera app is listed and closes without a word |
| Opened by a person | the nine Awai apps Burauza, Dougaka, Drive, Gaka, Itonami, Kagitaba, Murakumo, Murakumo Net and Store stay closed until an account is linked and the age group is set. The list of apps shows one sentence; Home offers the link. This is the rule of AWAI-181. Without a network the account cannot be linked |
| Japanese | `nihongo` and the space bar give 日本語 with the hardware keyboard |
| Screen reader | in Home 51 the keys move TalkBack from button to button: 10 of 10 times within 3 s after Home came to the front. Touch works too. Yomiage speaks for it; the VM has no sound card |
| Store 21 | opens, its three pages work. The catalogue button names the address and asks first |
| Dangerous sites | off: no contact. On: one contact to yataverse.com |

### The update from 1796450147 to 1796452023

Signed with the throw-away keys (447 s, incremental package 399 s, 210 MB), started from a fresh 147 with a PIN, a file and a setting in it, no network.

| Looked at | Seen |
| --- | --- |
| Restart | the lock screen is there within 45 s; slot `_b`, `green`, SELinux enforcing, no crash |
| Data | the PIN opens the PC; the file, the setting and the finished setup are there |
| Apps | Store 18 to 21, Home 25 to 51, Itonami 1004 to 1006, Murakumo 1000 to 1002, Drive 1000 to 2001. Murakumo Net, Kagitaba, Burauza, Nyuryoku and Yomiage are new |
| Japanese, voice | as with 1796452020: the keyboard of 147 stays the default, no voice is chosen |
| Opened by a person | calculator and settings open. The Awai apps stay closed until an account is linked and the age group is set. **The rule came to main after 147, so it is new for a PC that updates** |

In the fresh 147, before its first restart, no app at all opened from the bar or the list of apps. The cause was not looked for; it does not happen in 1796452023.

### Not done yet

1796452024 has not been started in a virtual machine. That needs the Mac, whose battery was too low. 1796452022, the arm64 image before the eight apps, ran there.

### Contacts to the outside

The VM had a false internet that writes down every name and address (`pc-vm-run command=start network=recorded`). Only the connectivity check of
Android got an answer. From the first start, with every app opened once:

| Who | Address | Why |
| --- | --- | --- |
| Android | connectivitycheck.gstatic.com, www.google.com | is there an internet |
| Android | time.android.com | the clock |
| Android | www.gstatic.com | the list for Certificate Transparency, about 25 s after the network is up; again after a failure |
| Updater | ota.awai.network | the report after a start; again after a failure |
| Browser of LineageOS (Jelly) | google.com, www.google.com | its start page |
| Home | yataverse.com | the list of dangerous sites, only when it is turned on |
| Store | ota.awai.network | only after the button and a yes |

No contact came from Burauza, Dougaka, Drive, Gaka, Itonami, Kagitaba, Murakumo, Murakumo Net or Nyuryoku. Nobody was signed in, and an app that needs an
answer to go on may ask for more after it.

### Store 21 after its catalogue has ended

The built-in catalogue ends on 2027-01-24. The VM was started with the date of 1 February (`clock=2027-02-01T03:00:00`), once with the recorded network and once without one.
Both times the Store shows one page: adding is stopped, update the signed Store, and the catalogue button. The three pages are gone. The button asks, then says
that the catalogue could not be checked, and nothing changes. On 1 January the server answers 404 for that file. Not tried: a valid new catalogue on the server.

### Linking an account

1 January 2027, 1796452023 with the live account service. A browser on gad played the phone, with a software passkey made for this test only, without a name or an address.

- The link works on this image: Home shows the code, the browser approves it, Home asks for the age group. With "18 and over" the Store and the other Awai apps open.
- Three faults showed on the way, and are repaired in Home ([#1594](https://github.com/network-awai/awai-os/pull/1594)): the age group was not asked right after linking, saving gave up too early on a busy PC,
  and after a restart Home could say "not set" although a group was set.

## 1796452025: the repaired Home

1 January 2027. 1796452025 is 1796452023 with Home 52 and Store 22, made by swapping the apps in the finished image, without a build and without root. 12,753 files are equal and 17 differ, each with a reason.

- With an account and "18 and over": nine apps and the Store open, also after five restarts, and with a clock 31 days ahead after linking again.
- The PIN prompt that Home opens takes the mouse only; keys do nothing. It is Android's own window. Left as it is for 150.
- **A black bar over Home after every unlock** ([AWAI-5088](https://linear.app/kotobalabs/issue/AWAI-5088)): the launcher of 1796450147 has none. With the repaired Home it goes away within a second over Home, and stays about
  one second over Burauza ([#1610](https://github.com/network-awai/awai-os/pull/1610)). The launcher itself is unchanged.

## The last rehearsal

31 December 2026, in the final order of the [runbook](../../../android/release-signing/product/RUNBOOK.md): no build, the apps swapped, both products with the number 1796452027, everything on gad as `gad`. Throw-away keys, a program in place of `op`.
The line between the Mac and gad ran over a relay at 84 KB/s.

| Step | Both, s | PC, s | arm64, s |
| --- | ---: | ---: | ---: |
| 212 keys loaded into four sessions | 41 | – | – |
| The tests of the public files | 151 | – | – |
| Nine apps signed and back on gad | 141 | – | – |
| Drive over the published Drive, on Cuttlefish | 421 | – | – |
| Layers, tables | 24 | – | – |
| The swap and its comparison | – | 235 | 235 |
| Comparison with the full build, the record | – | about 80 | about 80 |
| The older image | – | – | 442 |
| Signing the archive | – | 427 | 562, and 432 for the older one |
| Loader | – | – | about 80, and 17 to sign it |
| Full package | – | 277, 1.43 GB | 385, 1.33 GB |
| Incremental package | – | 432, 188 MB | 131, 0.2 MB |
| The chain | – | 12 | 14 |
| Reading the signers | – | about 60 | 81 |
| F-Droid folder, index, signature | – | 26 | – |
| The two VM disks | – | – | 453 |

- **The chain is there for both:** the unsigned archive, the signed archive and both packages, each SHA-256 read from the file again and found in the receipt of its step. It stands in the build record as `signing`.
- **Every signer is the one of the table.** Home was under the public test key, because its real signature comes from a delegated key before the sitting. The check found exactly this file and nothing else.
- **The signed arm64 disk** differs from the unsigned one in most blocks, and is still a patch of 40 MB.
- **Drive, both failures,** with a false answer of the check: a lost file counts at once, no answer is tried three times. Then arm64 stops and the PC image is made with Drive 1000. The published Drive passed the check over itself;
  it contacts `content-autofill.googleapis.com` when a text field is used, and the new Drive does not.

### 1796450147 to 1796452027

147, signed again with the throw-away keys, with a PIN, a file, a setting, and Yotei added from its Store. The Store of 147 needs a clock before 27 December for that: its catalogue has ended since.

| Looked at | Seen |
| --- | --- |
| Installing, restart | installed within 50 s, the lock screen is there within 45 s; slot `_b`, `green`, SELinux enforcing |
| Data | the PIN, the file, the setting; Store 18 to 22 with the same data folder and its permission to add apps; Yotei is still installed and opens |
| The Store | opens, and its library is empty: without an account and an age group it shows no app. That is the rule of AWAI-181, new for a PC that updates |
| Crashes | only Bluetooth, six times after each start, in 147 as well: the VM has no controller |

### Not tried yet

- The arm64 image has not been started since 1796452022, and the arm64 update from 1796452026 to 1796452027 is made but not installed. Both need the Mac at 50% battery.
- The real keys, and how long `op` takes for them.
