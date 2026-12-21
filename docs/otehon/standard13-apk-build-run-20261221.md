# Standard-13 APK build run (AWAI-4600)

Date 2026-12-21. Bot item 1444. Parent inventory is docs/otehon/standard13-device-bridge-and-apks-20261221.md (PR #1357). All builds ran on gad as user gad from clones of origin/main staged on Extreme SSD and transferred as tarballs. The running Cuttlefish VM on 127.0.0.1:6520 was not touched. No APK was written to store/distribution/. Owned orgs only, zero secrets printed, zero .sh or .mjs scripts authored for this run.

## 1. gad Android SDK installation (pinned)

Host is x86_64 Ubuntu with JDK 21 JRE only (no javac in the system JRE), Rust 1.98 with the Android targets added for this run, Node v22.23.3 at /opt/itonami-node-v22.23.3, and /usr/lib/android-sdk/platform-tools preinstalled. User-level SDK installed at /home/gad/android-sdk.

- build-tools 37.0.0 (build-tools_r37_linux.zip, sha256 01af179347cbcd9c208b7f8171f7b21f6dd1d2f85bcd15e88caa51d5d7b86060): aapt2 0f1c0e560f99db510a76ebc99ad5c3e68438f62e8e8617018a716ca4a589a699 (aapt 2.20-15087165), apksigner b47549e373b895ce6ca620d0c7887e674d9615ffa837a86ac601dcfd04adb0f0
- platform platforms;android-37.0 rev 2 (platform-37.0_r02.zip, sha256 840b23e827f96e64aea4c89a1194aac3dc5f6bad37edb231c5c795d890330e8d, android.jar bf1b4387cc7ca94fc6ef684f040d9d16fbf16248e181819f020736ea2053f177)
- NDK 27.0.12077973 (matches every app ndkVersion)
- platform-tools from sdkmanager
- JDK Temurin 21.0.13.1+2 user-level at ~/aw4600/jdk (system JRE has no compiler)

device-procedures.mts aapt2Binary() discovers ANDROID_HOME roots, so gad validation runs with ANDROID_HOME=/home/gad/android-sdk and no AWAI_AAPT2 shim. Shim-free VALIDATE_ONLY for standard-app-install on serial 127.0.0.1:6520 returned allow-validate-only for the pinned r115 yotei APK (receipt cae44f6e87bbb71fb86bc02ca947809fe990f732cd7e0c620ac88aca5b852696) and for the new yotei 3001 APK below (receipt 4e69dfebb91d125d6def173f4daf26a22d7c169554a990550c3dc606ea97bf5a). No code change to device-procedures.mts was needed.

## 2. Signing key availability (ADR-0093)

The yotei signer 2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29 is the standard Android debug key. Repository evidence records it as the local Android debug key used as the development identity for the Store apps (for example docs/evidence/torihiki-bot-store-awai3292-20261118/README.md and docs/otehon/yotei-tauri-v3-closeout-20261116.md). Its public fingerprint was read back non-interactively on this Mac and on gad. It is available without any 1Password prompt. The store-pinned publisher keys in 1Password were not accessed. No private key material, password, or token value is recorded in this report.

## 3. Twelve APKs built on gad

Every APK below was zipaligned, signed with the debug key above, and verified with apksigner verify. All twelve carry signer SHA-256 2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29 and are not debuggable. Preserved copies are identical on gad (/home/gad/aw4600/apks/) and Extreme SSD (/Volumes/Extreme SSD/261201-development/aw4600/apks/, hashes re-read and matched after transfer).

| App | Package | Source HEAD | versionCode / versionName | APK SHA-256 |
| --- | --- | --- | --- | --- |
| yotei | network.awai.yotei | app-yotei f65d9c56bbe9c603400f1a0aad04cc2325ad335b | 3001 / 0.3.1 | 319d35f381ec7c720a92b5eaf303ec8d7e23d1ffc4de4a6d0b8d5b781f15dbcf |
| shashin | network.awai.shashin | app-shashin ba2c5d1d95dc3a009311832938b4c1acbdef8827 | 1000 / 0.1.0 | f875dd4ec6c84b8809d2ce30bb3d134b0c68723da958a66d4c5b70f6471e4181 |
| renrakusaki | network.awai.renrakusaki | app-renrakusaki 928d4fee299af87cca09edac3b079c92414b6cf8 | 1000 / 0.1.0 | 2f4820cdb31786df478c86532113a063a2d5ac455831a4b4be3289647cb9c2ea |
| burauza | network.awai.burauza | app-burauza 6b25d94d5502db1af15911afe4595fe49571fdad | 1000 / 0.1.0 | 1802b6671d3f957fa9f49470c87562cdd60e3f0728fd859118859b744e6c9ad1 |
| memo | network.awai.memo | app-memo 833e4ddb04f8641a5ba058eb1053ddc8f6e895d7 | 1000 / 0.1.0 | 3ece9865b9221e80fb4e6d50f16d6bc2caa318eb3452cae50244f80f9e411a3e |
| ongaku | network.awai.ongaku | app-ongaku fd7475664394bba1f9322e026bf5736f1f9e1ebe | 1000 / 0.1.0 | d71e14493ed4a8e61c6c6320521fe3642f0e34bf4a6f5930b549841fba8051a8 |
| chosei | network.awai.chosei | app-chosei 3b4e58a6dcbaadceec1cd681f52cdbe2d6c3c741 | 1000 / 0.1.0 | 5e0ab25986f38edecc72dc3d53474b90e742b997cd2f6e1b302313b441ad7cc9 |
| bunsho | network.awai.bunsho | app-itonami-bunsho 31bbeb13d7212f4f76fdcbd95c761acc378296da | 1000 / 0.1.0 | 929fc50042b71db521180ab61826ea0ddc9677608837c74db3d2f26e095031e6 |
| otegami | network.awai.otegami | app-otegami 6baf012be4694f47864245d03ce0131051f8538b | 1000 / 0.1.0 | 072e355752d5f2c7f40265a2c8e0fdee1a4cf545a441900b5dc9ca2453c1c9ba |
| yoro | network.awai.yoro | app-yoro 5e6d9b78430269aa40935cf708780f87ae619963 | 1000 / 0.1.0 | e533de6441ffe0c917beef38dc3bb7e645f6d34a0b1c813af5f8231229556492 |
| fairu | network.awai.fairu | app-fairu 44fa38b2dddc4222364923e7f78c5e365acb23ff | 1000 / 0.1.0 | cfcdd89ed19d39ed29608ee7a1c9561aa9bbd341130f52ceae2d06c278403873 |
| kensaku | network.awai.kensaku | app-kensaku 66f12dc41b30d1f446c76141678d9eccf16be42d | 1000 / 0.1.0 | bb31b1363f6080b207415a769acc38b00ebc39bdd30ee12e7867a35cb400c211 |

All 11 missing apps have complete Tauri Android scaffolding at main (src-tauri/gen/android, Cargo.toml, tauri.conf.json, and a build:android script; memo, ongaku, chosei, yoro, and bunsho keep the Tauri project under ui/).

## 4. Build adaptations recorded in the gad copies only

No owning-repository source was edited. The following were applied only inside the throwaway gad build copies and are the exact blockers a clean clone would hit.

1. gad shared cargo registry cache is root-owned, so CARGO_HOME was pointed at a gad-owned directory and the crates were re-downloaded.
2. Two path assumptions in committed build.gradle.kts files. app-yotei, app-renrakusaki, and app-otegami resolve awai-system-bars through a sibling awai-os checkout, and app-fairu at HEAD contains an absolute developer-machine path. A sibling symlink on gad satisfied the relative forms, and the fairu path was rewritten in the build copy only. app-shashin is self-contained once its srcDir depth is corrected in the copy.
3. Eight apps (otegami, fairu, kensaku, memo, ongaku, chosei, yoro, bunsho) failed Kotlin compilation with Unresolved reference TauriActivity because the generated TauriActivity.kt was absent in the fresh clone. The file was generated from the pinned tauri-3.0.0-alpha.6/mobile/android-codegen/TauriActivity.kt template with each app package substituted. After that, all eight built as release.
4. Renrakusaki and burauza first built as debug because their release attempts raced the generated-file step in the sequential queue. Both were rebuilt and re-signed as release afterwards (hashes above are the release artifacts).
5. The five ui apps (memo, ongaku, chosei, yoro, bunsho) declare build:android with --debug, but the release route (tauri android build --apk --target aarch64) succeeded for all five, so release artifacts were used.

## 5. yotei version bump

app-yotei derives versionCode as major*1000000 + minor*1000 + patch, so 0.3.0 yields 3000. The 3001 / 0.3.1 APK was built from main at f65d9c56 (includes PR #30, AWAI-4597) using a CLI config merge with version 0.3.1 and bundle.android.versionCode 3001. No repository version file was changed, so no app-yotei PR was opened. If 3001 is adopted for distribution, the owning repo should bump version to 0.3.1 in package.json, src-tauri/tauri.conf.json, and src-tauri/Cargo.toml through its own review.

## 6. Handan and TOC trees

itonami-toc.mts crt codex:AWAI-4600 and trees codex:AWAI-4600 on gad both report an empty scope (version 0, head empty, replan true, fresh false, every tree null). Handan and the four TOC trees are therefore unavailable for this scope and no Drum, Rope, or priority conclusion is drawn from them. Independent authorized work proceeded under the task scope.

## 7. What is not claimed

These APKs are signed with the development debug key that the current Store distribution already uses. They are build evidence, not a Store publication, not a device install, and not a device-backing claim for the bridge. Installing any of them on the running Cuttlefish VM remains a separate VALIDATE_AND_EXECUTE step.

