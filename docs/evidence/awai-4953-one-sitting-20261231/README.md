# Build 150 of the PC, and one sitting for both products (AWAI-4953)

31 December 2026. Test keys and throw-away keys only. No product key was made, read or used, and nothing here is published.

| Asked | Shown |
| --- | --- |
| A short PC build on top of the full build 1796452002 | works: 7 to 11 min instead of a night. Every difference has a reason, [below](#the-builds) |
| The same for arm64 | works, 8 min |
| The image in use, in a virtual PC on gad | [below](#in-the-virtual-pc) |
| Both products signed in one sitting | rehearsed with throw-away keys, [below](#the-rehearsal). One sitting with one session per product scores 133, two sittings 118 |
| An update from 1796450147 that keeps the data | [below](#the-update-from-1796450147) |

## The builds

Each is made in a new layer. The output of the full builds was only read.

| Build | Product | On top of | What is new | Time |
| --- | --- | --- | --- | --- |
| 1796452017 | PC | 1796452002 | Nyuryoku, Yomiage and TalkBack; a placeholder for Itonami | 183 s, and 216 s of waiting for memory; with the analysis |
| 1796452018 | arm64 | 1796452016 | a placeholder for Itonami | 507 s |
| 1796452020 | PC | 1796452017 | Itonami 1006 | 671 s on a busy host |
| 1796452022 | arm64 | 1796452018 | Itonami 1006 | 1,181 s on a busy host, and 121 s of waiting |

The source of 1796452017 is that of 1796452002: 1,259 projects, none differs from its pin, the same kernel and patches.

| Compared | Equal | Different | Why |
| --- | ---: | ---: | --- |
| [1796452017 with 1796452002](comparison-1796452017-with-1796452002.json) | 12,748 | 19, and 3 new | the three apps are new. 1 is the placeholder, 7 hold the number and date, 2 list the files, 8 are made from these, and in `vendor_service_contexts` a label that stood there twice stands there once |
| 1796452017 with 1796450149 | 8,098 | 4,650, and 22 new | next table |
| [1796452020 with 1796452017](comparison-1796452020-with-1796452017.json) | 12,754 | 16 | Itonami, 7 with the number and date, 8 made from these |
| [1796452018 with 1796452016](comparison-1796452018-with-1796452016.json) | 13,517 | 16 | the same |
| [1796452022 with 1796452018](comparison-1796452022-with-1796452018.json) | 13,517 | 16 | the same |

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
