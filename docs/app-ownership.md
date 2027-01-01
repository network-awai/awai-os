# App ownership and Awai OS integration

Product repositories own source, Android hosts, builds, tests, package
identities, and release artifacts. Awai OS owns AOSP integration, Home, app
discovery, Store catalog and signature verification. Apps can consume shared
packages at immutable revisions and verify their digests.

| App | Source and Android build |
| --- | --- |
| Drive | [app-hozon/tauri](https://github.com/network-awai/app-hozon/tree/main/tauri), moved from Awai OS main at `540674c` |
| Bunsho | [app-itonami-bunsho](https://github.com/network-awai/app-itonami-bunsho), Android packaging in [PR #14](https://github.com/network-awai/app-itonami-bunsho/pull/14) |
| Hyokeisan | [app-itonami-hyokeisan](https://github.com/network-awai/app-itonami-hyokeisan), Android packaging in [PR #11](https://github.com/network-awai/app-itonami-hyokeisan/pull/11) |
| Zuhyo | [app-itonami-zuhyo](https://github.com/network-awai/app-itonami-zuhyo), Android packaging in [PR #13](https://github.com/network-awai/app-itonami-zuhyo/pull/13) |
| Yotei | [app-yotei](https://github.com/network-awai/app-yotei), Android ID `network.itonami.yotei`. Os-side consumer migration is tracked in [AWAI-3559](https://linear.app/kotobalabs/issue/AWAI-3559). |
| Awai 日本語入力 | [app-nyuryoku](https://github.com/network-awai/app-nyuryoku) (private), Android ID `network.awai.nyuryoku`: the Japanese keyboard, built from pinned Mozc sources. Its CI makes an unsigned APK; it is not in an image yet ([AWAI-168](https://linear.app/kotobalabs/issue/AWAI-168)). |
| Awai 読み上げ and TalkBack | [app-yomiage](https://github.com/network-awai/app-yomiage) (private), Android IDs `network.awai.yomiage` (offline speech in Japanese and English) and `com.android.talkback` (the screen reader), built from pinned sources as two packages. Its CI makes unsigned APKs; they are not in an image yet ([AWAI-168](https://linear.app/kotobalabs/issue/AWAI-168)). |
| Hataraku | [app-hataraku](https://github.com/network-awai/app-hataraku) (public): the screen to lend a machine's spare resources and to stop ([AWAI-196](https://linear.app/kotobalabs/issue/AWAI-196)). The node on that machine serves it on `localhost`; the node is in [network-awai-apex](https://github.com/network-awai/network-awai-apex). The Android build, ID `network.awai.hataraku`, is a separate app in [`android/hataraku`](../android/hataraku) that also runs the AI model ([AWAI-4961](https://linear.app/kotobalabs/issue/AWAI-4961)). It is not in an image or in the Store yet. |
| Mail | Android app and owner are pending. [Mail Relay](https://github.com/network-awai/app-itonami-mail-relay) owns its relay service. |

The Office apps consume [app-itonami-office/android-host](https://github.com/network-awai/app-itonami-office/tree/main/android-host)
as shared build tooling. Each editor uses its own browser build receipt and
pins the host revision. Package IDs and snapshot formats are preserved.

For each remaining in-tree product app, establish the owner repo and verify
its standalone build first. Preserve the package ID, signer and storage schema
across upgrades. Awai OS consumes signed, digest-pinned APKs through its usual
distribution path. Track source migration, signed artifact publication,
Store readback and device upgrade verification separately.

Drive's [WNFS proposal](https://github.com/network-awai/app-hozon/blob/main/tauri/docs/scalable-sync-design.md)
travels with the client. AwaiFS codec and storage contracts stay with their
owning repositories. The bounded owner-store path remains available while
the WNFS path is verified.

## Every directory in `apps/`

Checked against the repositories on 2026-12-24. `app-ownership.test.mts` fails when a directory is missing here.

**Shared copy.** The product repository owns the app and its Android build. The copy here holds the operations and
screens that the [Itonami MCP app](../packages/itonami-mcp-app/apps.json) loads. It builds no APK.

| Directory | Owner |
| --- | --- |
| `apps/bunsho` | [cloud-itonami/app-itonami-bunsho](https://github.com/cloud-itonami/app-itonami-bunsho) |
| `apps/burauza` | [app-burauza](https://github.com/network-awai/app-burauza) |
| `apps/chosei` | [app-chosei](https://github.com/network-awai/app-chosei) |
| `apps/fairu` | [app-fairu](https://github.com/network-awai/app-fairu) |
| `apps/hozon` | [app-hozon](https://github.com/network-awai/app-hozon) |
| `apps/kensaku` | [app-kensaku](https://github.com/network-awai/app-kensaku) |
| `apps/memo` | [app-memo](https://github.com/network-awai/app-memo) |
| `apps/ongaku` | [app-ongaku](https://github.com/network-awai/app-ongaku) |
| `apps/otegami` | [app-otegami](https://github.com/network-awai/app-otegami) |
| `apps/renrakusaki` | [app-renrakusaki](https://github.com/network-awai/app-renrakusaki) |
| `apps/shashin` | [app-shashin](https://github.com/network-awai/app-shashin) |
| `apps/yoro` | [app-yoro](https://github.com/network-awai/app-yoro) |
| `apps/drive` | [app-hozon/tauri](https://github.com/network-awai/app-hozon/tree/main/tauri); only a pointer is left here |

**Two Android builds with one package ID.** Do not release from both.

| Directory | Other build | What has to happen before one is removed |
| --- | --- | --- |
| `apps/yotei` | [app-yotei](https://github.com/network-awai/app-yotei), `network.itonami.yotei` | The signed product APK updates an existing install and keeps its agenda (AWAI-2990). |
| `apps/itonami` | [cloud-itonami/itonami](https://github.com/cloud-itonami/itonami), `network.itonami.app` | RC 148 ships `network.itonami.app` 1005 built for the OS image. Confirm the inference and IPC contracts first. |

**Built only here.** Awai OS owns these until a product repository can build and sign them.

| Directory | Note |
| --- | --- |
| `apps/murakumo`, `apps/murakumo-net` | Part of the OS image. `app-murakumo` has no Android build. |
| `apps/horei` | [app-itonami-horei](https://github.com/cloud-itonami/app-itonami-horei) uses the same package ID, but it is a different app without an Android project or a licence. |
| `apps/isekai` | [app-itonami-isekai](https://github.com/cloud-itonami/app-itonami-isekai) has no app build. |
| `apps/bengoshi`, `apps/data-contribution`, `apps/payment-drafts`, `apps/public-funds`, `apps/securities-drafts`, `apps/soudan`, `apps/x402` | No product repository exists. |
| `apps/dapp-carrier`, `apps/tanaoroshi` | No Android project here and no product repository. |

## Remaining ownership transfers

| Source | Boundary and migration check |
| --- | --- |
| `apps/yotei`, `android/yotei`, `android/build.py` | The product owns UI, migration and package release. Awai OS owns the Home agenda consumer and Store verification. Retire each in-tree build after the product's compatible signed APK passes Store readback and a same-signer update preserves the existing agenda and Home projection. The shared UI port is in [app-yotei #3](https://github.com/network-awai/app-yotei/pull/3). |
| `apps/horei`, `apps/isekai`, `apps/soudan`, `apps/x402`, `apps/data-contribution`, `apps/payment-drafts`, `apps/public-funds`, `apps/securities-drafts` | Each directory contains product code and an independent Tauri target. Confirm the owner repo and its signed artifact for each app while retaining shared Awai Shell, Awai UI and catalog verification in Awai OS. |
| `apps/itonami`, `apps/murakumo` | Preserve the Awai Shell host and the OS integration APIs. Identify the product-owned package entrypoints and confirm the native inference and IPC contracts before moving packaging. |
| apex `otehon/wnfs-cljc`, `otehon/owner-store`, `otehon/legacy-awaivol`, `otehon/macos-*` | Treat AwaiFS/WNFS SDK, legacy macOS volume lifecycle and Finder, and Drive product UI as separate ownership boundaries. Keep Awai Network protocol and retention contracts in apex. Preserve deployed AwaiVol data and service state while extracting the SDK or tooling. Check and update revision pins in [Drive](https://github.com/network-awai/app-hozon), [Yataverse](https://github.com/network-awai/app-itonami-yataverse) and [Itonami](https://github.com/network-awai/app-itonami) before retiring the old source path. |
| apex `apps/civic-workspace`, `apps/node-console`, `apps/matsuri`, `apps/shakai-kaisha` | Check standalone entrypoints and consumers. Product onboarding/consoles belong with their app owners after confirming the protocol and deployment boundaries. |
