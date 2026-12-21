# Standard-13 Tauri bridge plugin rollout (AWAI-4599 Phase 2)

Date 2026-12-21. Scope codex:AWAI-4599, Bot item 1443, parent AWAI-4389.
Phase 1 contract is packages/itonami-mcp-app/device-bridge.mts (PR #1357)
and docs/otehon/standard13-device-bridge-and-apks-20261221.md.
Ground truth stays 0/13 device-backed until real APKs are built, installed
and verified on gad Cuttlefish. This rollout adds the shared plugin only;
it does not claim any app device-backed.

Owned orgs only (network-awai/awai-os, plus cloud-itonami/app-itonami-bunsho).
No GFTD or mithril development (reading and using released CLIs and APIs is
allowed), no port 8788, zero secrets (ADR-0093), egress-off by default.

## What ships in this PR

| Piece | Path | Role |
| --- | --- | --- |
| Rust plugin crate | packages/tauri-plugin-awai-bridge/ | bridge_read, bridge_write (expectedRevision CAS), bridge_status; atomic store at app-local-data/awai-bridge-state.json (on Android app_local_data_dir() == ctx.filesDir, so Rust and Kotlin share the canonical File(ctx.filesDir, "awai-bridge-state.json")) with .tmp rename, 128 KiB bound, preserve-bytes fail-closed on malformed or foreign state. |
| Android provider | android/src/main/java/network/awai/bridge/AwaiBridgeProvider.kt | Per-app appId.bridge ContentProvider; query returns full journal plus revision; call performs CAS write; signature permission plus explicit checkSignatures guard; SecurityException on mismatch or shell caller. |
| Manifest fragment | android/AndroidManifest.xml | appId.permission.BRIDGE_READ / BRIDGE_WRITE, both protectionLevel=signature. |
| TS adapter | packages/awai-shell/bridge.js | Routes through native when awai.bridge.v1 is advertised; Web stays pilot-local; a detected native host without the advertisement fails closed. |
| Binding check | packages/itonami-mcp-app/device-bridge.mts | verifyProviderBinding / bindVerifiedProvider: full-journal only, appId.bridge authority, signer and receipt digests, fresh non-expired receipt, VALIDATE_ONLY to VALIDATE_AND_EXECUTE chain. |

Desktop Tauri uses the same native store through local IPC. Web standalone
stays pilot-local on localStorage. Write consent stays fail-closed in
guardDeviceBridgeWrite; the plugin never grants write authority by itself.

## Per-app integration checklist

Apply in each owning repo. App ids and owning repos are the Phase 1 table.

1. Add the crate dependency tauri-plugin-awai-bridge (path or vendored per repo layout decision in the owning repo).
2. Register the plugin in src-tauri/src/lib.rs next to the existing awai-shell builder, and merge its commands where the app uses a commands() pattern. Yotei keeps its existing awai_shell plugin untouched.
3. Copy AwaiBridgeProvider.kt and AwaiBridgePlugin.kt into src-tauri/gen/android/app/src/main/java/network/awai/bridge/ (package network.awai.bridge).
4. Merge android/AndroidManifest.xml into the app manifest. Authority becomes applicationId.bridge. Permissions are app-scoped signature permissions.
5. Add capability permissions allow-bridge-read, allow-bridge-write, allow-bridge-status to the app capability JSON (pattern Yotei capabilities/main.json).
6. Route app state through createBridgeAdapter from @awai/shell bridge.js, or keep createHost and add the plugin beside it. Never silently downgrade a detected native host.
7. Build the signed APK with the Yotei-proven route (npm run build:android, tauri android build --apk --target aarch64, @tauri-apps/cli 3.0.0-alpha.6), signing keys only from 1Password per repository policy.
8. On gad Cuttlefish, install the APK, run a read/write CAS cycle through the provider, record signer SHA-256 plus a fresh receipt digest, then call verifyProviderBinding / bindVerifiedProvider with a VALIDATE_ONLY then VALIDATE_AND_EXECUTE receipt chain. Only then does the app count toward device-backed.

## Thirteen-app manifest

| # | App (applicationId) | Owning repo | Bridge authority after rollout | Notes |
| --- | --- | --- | --- | --- |
| 1 | shashin network.awai.shashin | network-awai/app-shashin | network.awai.shashin.bridge | ontology-records shape; confirm device host key in app build. |
| 2 | renrakusaki network.awai.renrakusaki | network-awai/app-renrakusaki | network.awai.renrakusaki.bridge | ontology-journal; expose LocalOsdkEngine journal. |
| 3 | burauza network.awai.burauza | network-awai/app-burauza | network.awai.burauza.bridge | snapshot schema awai.ontology.snapshot.v1. |
| 4 | memo network.awai.memo | network-awai/app-memo | network.awai.memo.bridge | ontology-journal CAS write. |
| 5 | ongaku network.awai.ongaku | network-awai/app-ongaku | network.awai.ongaku.bridge | ontology-journal CAS write. |
| 6 | yotei network.awai.yotei | network-awai/app-yotei (in-tree apps/yotei) | network.awai.yotei.bridge | Co-exists with AgendaProvider (network.itonami.yotei.agenda, projected events only). The bridge provider is the full-journal path; AgendaProvider stays partial-projection-only. |
| 7 | chosei network.awai.chosei | network-awai/app-chosei | network.awai.chosei.bridge | journal schema awai.ontology-journal.v1. |
| 8 | bunsho network.awai.bunsho | cloud-itonami/app-itonami-bunsho | network.awai.bunsho.bridge | ontology-journal CAS write. Owning-repo build required. |
| 9 | otegami network.awai.otegami | network-awai/app-otegami | network.awai.otegami.bridge | LocalOsdkEngine journal. |
| 10 | hozon network.awai.hozon | network-awai/app-hozon (in-tree apps/hozon) | network.awai.hozon.bridge | AwaiShell host storage bridge. Signed APK presence alone is not a binding. |
| 11 | yoro network.awai.yoro | network-awai/app-yoro | network.awai.yoro.bridge | ontology-journal CAS write. |
| 12 | fairu network.awai.fairu | network-awai/app-fairu | network.awai.fairu.bridge | host-supplied records; empty envelope is not device data. |
| 13 | kensaku network.awai.kensaku | network-awai/app-kensaku | network.awai.kensaku.bridge | needs a get_state-equivalent read beside the CAS write. |

## Yotei AgendaProvider co-existence

AgendaProvider (authority network.itonami.yotei.agenda, signature permission
network.awai.permission.READ_AGENDA) is a read-only HOME-widget projection
over SharedPreferences. It stays in place. AwaiBridgeProvider is a separate
provider with a separate signature permission and the full journal.
verifyProviderBinding rejects the agenda authority for device-backed
classification because coverage is not full-journal and the authority is
not appId.bridge.

## Verification gaps (honest)

- Rust cargo test for tauri-plugin-awai-bridge runs on the host toolchain.
- TypeScript tests: node --test for device-bridge, protocol adapters, protocol bridge, server, awai-shell host and bridge adapter suites, plus node packages/itonami-mcp-app/verify-screens.mts.
- Android Gradle/Kotlin compilation and on-device CAS cycles require an Android SDK host or gad and are not claimed by this PR. The Kotlin provider compiles against the same API 26+ surface as AgendaProvider; aapt2 and apksigner availability on gad remains the Phase 1 gap.
- No app in the manifest above is device-backed by this PR alone. Each app needs its own signed APK, install, signer verification and fresh receipt on gad before classifyAppDataSource reports device-backed.
