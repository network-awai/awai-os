# AWAI-4249 / AWAI-4094: RC 147 Manimani IPC on Cuttlefish and APK inventory, 2026-12-22

Stage 2 of AWAI-4244. Two OSDK Actions were added to
`android/desktop/pc-ab-device/osdk/build-ops.mts`:

- `image-apk-inventory`, a read-only Action, lists the APKs inside a candidate super image.
- `cuttlefish-manimani-ipc-qa`, a read-only Action on a disposable guest, installs the candidate's Murakumo, Itonami and Home on a development Cuttlefish and checks the Home -> Itonami -> Murakumo route.

Every run went `VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE`. The runs are in [runs.json](runs.json).

The evidence types are kept separate. Source evidence does not prove the image, image evidence does not prove the VM, and none of it says anything about 7735HS.

## What had already landed

These changes are in the source and are not repeated here:

| Area | Landed in | Notes |
| --- | --- | --- |
| Lazy-load of the pinned default model on the first approved Itonami request | #625 (`62a3e259`, AWAI-4249) | No preload. With no model file the request ends in `model-not-loaded`. |
| Model lifecycle: broker `getLoadedModels` / `unloadModel`, `/api/chat` | #1189 (`b38dbc60`, AWAI-4361) | |
| Manimani Live phases 2-3 on Android: hierarchy snapshot, VAD barge-in, agent lease | #1230 (`87784112`, AWAI-4477 / item:1157) | Checked on Cuttlefish in `docs/evidence/awai-4477-manimani-live-android-20261218/` |

There is no standalone Manimani APK. Manimani is Itonami's `ManimaniTurnActivity` plus Home's composer and `ManimaniRoute`.

## Source

- Branch `claude/awai-4244-stage2-apk-inventory`.
- Both Actions have unit tests in `build-ops.test.mts` that use a synthetic LP super image and fake adb, aapt2 and apksigner.
- The Cuttlefish start and end are shared between `cuttlefish-launcher-qa` and the new scenario.
- The Manimani scenario skips the navigation/desktop restart, which it does not need.

## Image: RC 147 APK inventory (AWAI-4094)

Run `image-apk-inventory.20261222145917` read the factory super image `super-1796450147.raw.zst`:

- image SHA-256 `05007145bd623964abde9ef47b484380bd1592cc1fa15a7de38cff2f2b031073`, the same as `composition-summary.json` `p2_super_zst`;
- slot a, with `system` and `vendor` as erofs;
- system-as-root, so `product` and `system_ext` sit inside `system`;
- 100 APKs in total.

Each column below is a separate fact:

| Device path | Package | versionCode (name) | Native ABI | APK SHA-256 | Signer cert SHA-256 | Publisher key role (AGENTS.md) |
| --- | --- | --- | --- | --- | --- | --- |
| `/system/product/app/AwaiHome` | `network.awai.home` | 25 (0.1.24) | none | `dc4b7307…bf7201` | `c1bb6041…aedfecfb` | Home signer, pinned in `SessionPublishers` |
| `/system/product/app/AwaiStandardItonami` | `network.itonami.app` | 1004 (0.1.4) | arm64-v8a, x86_64 | `9ae3ae5a…5e9771` | `24cb7408…5d81c67f4` | Murakumo IPC |
| `/system/product/app/AwaiStandardMurakumo` | `network.awai.murakumo` | 1000 (0.1.0) | arm64-v8a, x86_64 | `92203413…0fcd36` | `24cb7408…5d81c67f4` | Murakumo IPC |
| `/system/product/app/AwaiStandardGaka` | `network.awai.gaka` | 1001 (0.1.1) | arm64-v8a, x86_64 | `c918c565…d23cc` | `24cb7408…5d81c67f4` | Murakumo IPC |
| `/system/product/app/AwaiStandardDougaka` | `network.itonami.dougaka` | 1000 (0.1.0) | x86_64 only | `aaaec712…975dff` | `24cb7408…5d81c67f4` | Murakumo IPC |
| `/system/product/app/AwaiStandardDrive` | `network.awai.drive` | 1000 (0.1.0) | x86_64 only | `714fb49e…0fad8774` | `0edfbeb6…c90c95a85` | network.awai.drive |
| `/system/product/app/AwaiStandardItonamiStore` | `network.awai.store` | 18 (0.1.17) | none | `23dd1e7d…cdb3b` | `424f814d…f849d5` | Store production signer |
| `/system/system_ext/priv-app/AwaiAgentAccess` | `network.awai.agentaccess` | 3 (1.2) | none | `c2c5a498…d8284` | `a27a93b0…ed819547` | not in the publisher table (priv-app) |

Notes on the table:

- All eight APKs verify with apksigner, and none is debuggable. Full digests are in `runs.json`.
- The APK digests match the earlier read-only target-files records for tf-1796450145, tf-1796450146 and tf-1796450147 in `ship-os-7735hs.json`. Itonami and Murakumo also match `session-versions.mts` `pilot143`.
- Dougaka and Drive carry only x86_64 libraries. That suits 7735HS (x86_64) but not an ARM64 image.

### Distribution

The production F-Droid repository `https://ota.awai.network/v1/pc/standard-apps/fdroid/repo/` returned 404 for `entry.jar`, `index-v1.jar`, `index-v1.json` and `index-v2.json` on 2026-12-23. No package is distributed through it yet. Nothing was published or changed, and the customer feed was not touched.

### Separate gates (not passed here)

| Gate | State |
| --- | --- |
| Inclusion in the RC 147 image | recorded above (image evidence) |
| Product build | not run in this stage |
| Signing | not done; owner/delegated 1Password signing is `requiresOwner: true` |
| Publication (F-Droid / Store feed) | not published; feed not live |
| 7735HS device | not run |

## VM: Cuttlefish on gad

Run `cuttlefish-manimani-ipc-qa.20261222152353`, validate receipt `ebaf5abf2e2c824ec9531f42fbec3165c6f85e04c23576efaf6a042d4d3138d3`.

Setup:

- Instance 7 with a private adb server. The other session's instance 1 was not touched.
- Product `lineage_cf_phone_x86_64` (`…/eng.gad:userdebug/test-keys`). This is the development image from AWAI-4244 stage 1c, not Awai OS.
- The RC 147 Murakumo, Itonami and Home were installed as user apps, Murakumo first, each after its inventory digest was checked. Home was then set as the `HOME` role holder.

| Check | Result |
| --- | --- |
| Same-signer Itonami gets Murakumo's `LOCAL_INFERENCE` signature permission | `granted=true` |
| Shell (uid 2000, after `adb unroot`) starts `InferenceRequestActivity` | refused: `SecurityException: Permission Denial … requires network.awai.permission.LOCAL_INFERENCE` |
| Shell calls `InferenceStatusProvider` (`network.awai.murakumo.engine`) | refused: `SecurityException: Permission Denial … requires LOCAL_INFERENCE` |
| Itonami re-signed with the public AOSP test key (cert `a40da80a…1bf5dc`), installed after uninstalling the original | installs; `LOCAL_INFERENCE` requested but **not granted** |
| Home composer and Murakumo confirmation (deny, back, approve) | **not reachable**: see the next section |
| Itonami `manimani.readiness` provider | not present in Itonami 1004 (`Could not find provider`) |

### Why the Home -> Itonami -> Murakumo turn was not exercised

The accessibility dump shows Home `HomeActivity` on its own first-run setup ("Welcome to Awai OS Meiji for PC.", "Step 1 of 9"). The development launcher's rail reads "Manimani is unavailable".

RC 147 Itonami 1004 requests `android.permission.INTERNET`, and Murakumo 1000 does not. Home's `ManimaniRoute` reports an Itonami with INTERNET as `networked`, and `canRequest` then offers no on-device turn. That is the intended behaviour, not a fault.

The pairing that provides the on-device turn is the open AWAI-4534 caveat "signed pairing Home>=25 / Store>=19 / Itonami>=1005 / Murakumo>=1001". It needs newly signed APKs, which is an owner/delegated signing gate.

As a result, none of the following has been seen on a VM with signed candidate bytes:

- Murakumo's confirmation;
- deny, back-key and approve;
- `model-not-loaded` -> `model-needed`;
- a positive model load and unload;
- cancel during generation.

The scenario covers all of these except the last two (positive load/unload and cancel during generation), and it is ready to run once a paired candidate exists. Those two also need the pinned `qwen3-0.6b-q8_0` admitted on the guest. Voice and approval in a standalone Manimani APK do not apply, because there is no such APK. Voice on a microphone needs a physical device.

Murakumo's own `trustedCaller` check (allowlist plus signature match) sits behind the platform's signature permission. An app signed by a different key cannot hold `LOCAL_INFERENCE`, so it cannot reach `trustedCaller` at all. The re-signed Itonami shows exactly that.

### Runs before the pass

| Run | Result | Fix |
| --- | --- | --- |
| `…20261222145901` (mm1) | the guest did not come back from the setup restart: crosvm `vcpu requested reset`, then no guest log; failed closed, runtime removed | the scenario skips the restart |
| `…20261222151729` (mm2) | LineageOS has no `su`, so the shell checks did not run as uid 2000 | `adb unroot` |
| `…20261222152123` (mm3) | the refusals were recorded, but only the stack tail was kept, so the verdict missed them | keep the head of the output |

Every run's `/dev/shm` runtime was removed, and no host setting was changed. The public AOSP test key was copied from the AOSP source tree on gad. It is not a release key, and no key was created.

## 7735HS

Not run. No 7735HS image was built, flashed or tested. Physical device acceptance and the mic/voice path remain separate gates.
