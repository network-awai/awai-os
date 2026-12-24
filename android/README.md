# Awai Home and Itonami Store — Otehon Android host

Implementation of Figma native UX v2 for Awai OS on Android AOSP, with a shared browser UI/domain. Device bring-up may reuse upstream community device trees; the product is presented only as Awai OS. This is a development build, separate from the Native selfhost profile.

To run Awai OS on an emulator, a PC or a phone, start with [BOOT.md](BOOT.md).

- `network.awai.home`: reversible Android HOME-role launcher, real installed-app drawer/launch, clock, local agenda projection and system-settings entry.
- `network.awai.store`: signed bundled catalog, library/update state, independent native confirmation, bounded APK digest/package/version/signer checks and Android PackageInstaller user action. Automatic updates (AWAI-3653, contract amendment kotoba-lang/kotoba#1365) are being added in steps; so far only the eligibility decision exists (`shared/src/network/awai/platform/UpdatePolicy.java`, tests `bash android/tests/update-policy.sh`). Nothing calls it yet, and every install still asks the person.
- `network.itonami.yotei`: (retired ID; Yotei moves to `network.awai.yotei` from network-awai/app-yotei with a same-signer package handover, codex:awai-app-android-pkg-wamei. Home reads `network.awai.yotei.agenda` first, then this ID's provider.) Actual bundled calendar application; shared browser UI and local event model, persistent local storage, signature-permission protected read-only agenda projection. No sync, remote inference or notification scheduling is claimed.
- `network.itonami.torihiki`: Torihiki devnet client listed in the bundled Store catalog (not preinstalled). UI (AWAI-3415, Figma `315:2`): 取引 / チャート / 口座 tabs and an order ticket. Reads: `/head`, `/market?id=1`, `/book?market=1&depth=15`, `/trades?market=1`, `/candles?market=1&span=1|10|50` and `/account?id=<own derived id>`. Devnet orders (AWAI-491): an Ed25519 session key generated in the WebView with a non-extractable private half, kept in IndexedDB; the account id is `torihiki.address/derive` of the raw base64 public key; transactions (`deposit` faucet, `order`, `cancel-all` on market 1) are signed over `torihiki.auth/signing-payload` and sent as `POST /tx`. The field count follows the node's `/head` code-version (`NODE_PROTOCOLS`): the deployed devnet (code-version 12) signs f0..f15 and has no cancel-all; unknown versions are refused (AWAI-3442, `docs/evidence/torihiki-devnet-trade-awai3442-20261118/`). The 50-field engine vectors stay as the reference. Nothing is signed unless this session's `/head` chain id names a devnet. Every request goes through the canonical broker with its own each-operation consent; the host allows only those routes (POST only for `/tx`) and the page CSP only that origin. Golden vectors from the engine: `android/tests/torihiki-vectors.json`. The live node is a single sequencer with unbacked devnet collateral; no real assets.
- `network.itonami.torihiki.bot`: Torihiki Bot (AWAI-3292), the Tauri v3 read-only monitor for the ISIC 6611 market-administration bot, built from network-awai/app-itonami-torihiki `app/`. Listed in the bundled Store catalog only when `build.py --torihiki-bot-apk <apk>` is given; the build refuses an APK whose package is not `network.itonami.torihiki.bot` or whose single signer is not the development identity, and lists the APK's own versionCode/versionName. Byte budget 40 MiB. The app itself declares GET reads of `bots.itonami.cloud` and the devnet node, each with each-operation consent; it has no orders, keys, faucet or bot launch.
- `network.itonami.tabimikake`: Tabi Mikake (AWAI-3301/3302), the Tauri v3 travel metasearch app (ADR 0046) built from network-awai/app-tabi-mikake. Listed in the bundled Store catalog only when `build.py --tabi-mikake-apk <apk>` is given; the build refuses an APK whose package is not `network.itonami.tabimikake`, whose single signer is not the development identity, or that requests `android.permission.INTERNET`, and lists the APK's own versionCode/versionName. Byte budget 40 MiB. The app compares fictional fares and stays on the device, declares no external operation, and does not book, pay or ticket.
- `network.itonami.deai`: Deai (AWAI-3373/3374), the Tauri v3 meeting-preparation app built from network-awai/app-deai `awai/`. Listed in the bundled Store catalog only when `build.py --deai-apk <apk>` is given; the build refuses an APK whose package is not `network.itonami.deai`, whose single signer is not the development identity, or that requests `android.permission.INTERNET`, and lists the APK's own versionCode/versionName. Byte budget 40 MiB. The app keeps a profile draft and a ranking of candidates the user typed in on the device, declares no external operation, and offers no contact between users.
- `network.itonami.hiring`: Hiring (AWAI-3175/3176), the Tauri v3 app for the user's own job search and own company's hiring (network-awai-apex ADR 0043 S1) built from network-awai/app-itonami-hiring. Listed in the bundled Store catalog only when `build.py --hiring-apk <apk>` is given; the build refuses an APK whose package is not `network.itonami.hiring`, whose single signer is not the development identity, or that requests `android.permission.INTERNET`, and lists the APK's own versionCode/versionName. Byte budget 40 MiB. The app reviews the drafts of the `awai-job-seeker-ops` / `awai-hiring-ops` itonami agents on the device (body SHA-256 check, approve or send back with a reason, own application steps), declares no external operation, and never applies, posts or sends.
- `network.itonami.kumade`: Kumade (AWAI-3165/3166/3167), the Tauri v3 public-web capture and on-device search app (network-awai-apex ADR 0043) built from network-awai/app-itonami-kumade. Listed in the bundled Store catalog only when `build.py --kumade-apk <apk>` is given; the build refuses an APK whose package is not `network.itonami.kumade`, whose single signer is not the development identity, or whose permissions are not exactly `INTERNET` (plus AndroidX's own non-exported receiver permission), and lists the APK's own versionCode/versionName. Byte budget 40 MiB. INTERNET serves only the app's declared Common Crawl reads (`index.commoncrawl.org`, `data.commoncrawl.org`), each with each-operation consent; its index and search stay on the device. Arbitrary URL fetch and crawl are disabled while the capture service is stopped (AWAI-367/430).
- `network.itonami.paymentdrafts`: Payment Drafts (AWAI-3157/3159), the Tauri v3 ISO 20022 pain.001.001.09 payment-instruction draft app built from `apps/payment-drafts` in this repository. Listed in the bundled Store catalog only when `build.py --payment-drafts-apk <apk>` is given (or via `--local-apps-dir` as a local app); the build refuses an APK whose package is not `network.itonami.paymentdrafts`, whose single signer is not the development identity, that requests `android.permission.INTERNET` or any permission besides AndroidX's own non-exported receiver permission, or that exceeds 40 MiB, and lists the APK's own versionCode/versionName. Byte budget 40 MiB. The app drafts the holder's own transfer on the device, declares no external operation, and never sends, signs or pays.
- `network.itonami.securitiesdrafts`: Securities Drafts (AWAI-3158/3159), the Tauri v3 ISO 20022 sese.023.001.09 settlement-draft and semt.002.001.10 holdings-check app built from `apps/securities-drafts` in this repository. Listed in the bundled Store catalog only when `build.py --securities-drafts-apk <apk>` is given (or via `--local-apps-dir` as a local app); the build refuses an APK whose package is not `network.itonami.securitiesdrafts`, whose single signer is not the development identity, that requests `android.permission.INTERNET` or any permission besides AndroidX's own non-exported receiver permission, or that exceeds 40 MiB, and lists the APK's own versionCode/versionName. Byte budget 40 MiB. The app drafts the holder's own settlement instruction and reconciles holdings on the device, declares no external operation, and never sends, orders or moves assets.
- `network.itonami.publicfunds`: Public Funds (AWAI-3296/3889), the Tauri v3 viewer of the records the `awai-public-funds` bot profile makes from public budget data, built from `apps/public-funds` in this repository. Its Store text is in `android/local-apps.json`; it is listed only when `build.py --local-apps-dir <dir>` holds `publicfunds.apk`, under the same refusals as the other local apps. No released catalog lists it yet. The steps to a `rel-` release: `store/README.md`, "Public Funds".
- AWAI-3502 local itonami apps: 28 Tauri v3 apps (network-awai/app-itonami-*), each `network.itonami.<suffix>`, listed only when `build.py --local-apps-dir <dir>` holds `<suffix>.apk` for a suffix in `android/local-apps.json`. The build refuses an unlisted APK, a package other than `network.itonami.<suffix>`, a signer other than the development identity, any permission besides AndroidX's non-exported receiver permission (so no INTERNET), or more than 40 MiB. `Catalog.java` admits the same suffixes (`LOCAL_APPS`, asset `packages/<suffix>.apk`, 40 MiB) and `tests/local-apps.test.mjs` checks that the table, the host allowlist and the Store presentation agree. Emulator evidence: `docs/evidence/itonami-local-apps-store-awai3502-20261118/`.
- Home has INTERNET permission for the fixed Awai account-link relay route. Store has INTERNET only in its explicit online build; Yotei remains offline. No ROM, SystemUI, Keyguard or existing launcher is replaced/uninstalled.
- Browser UI/state/domain use local JavaScript and compiled shared `.cljc`; Java contains platform operations and an independent installer trust boundary. Browser consent never grants host install authority.
- Canonical Kotoba runtime is copied unchanged from the existing revision/digest-pinned source bundle. Home declares one bounded relay GET with fresh operation consent; offline Store/Yotei declare no external operations. Strict CSP and the native request filter retain the fixed local asset origin and reject arbitrary file/content URLs or remote navigation.
- Catalog signatures use the local Android debug identity for this development build. This is not a production publisher/key-rotation release.

## Build

Installed macOS SDK prerequisites: platform37.0, build-tools36.1.0, OpenJDK27.0.1, Clojure CLI1.12.5.1654. The shared compiler dependencies are pinned in `client/deps.edn` (Clojure1.12.1/ClojureScript1.12.145). Local Babashka1.12.218 tests are additional evidence, not a fallback.

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function run-tests \
  --param suite=android-domain
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action store-client-cljs
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec store.build -- \
  --version 1 --skip-cljs
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec store.build-tests -- \
  --version 1
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

Account linking also requires the owning shell’s lockfile-pinned npm dependencies: run `npm ci` inside `otehon/shell` before building. `android/build-identity.mts` bundles the existing awai.link.v1 verifier, device-key custody and QR renderer; the canonical runtime stays an external, digest-checked module. `--home-only` builds Home without rebuilding Store/Yotei.

### Yotei from app-yotei (codex:awai-app-android-pkg-wamei)

The Store bundles Yotei from [network-awai/app-yotei](https://github.com/network-awai/app-yotei). A full or `--store-only` build needs both APKs:

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec store.build -- \
  --version 3 --skip-cljs \
  --yotei-apk <app-yotei network.awai.yotei APK> \
  --yotei-handover-apk <app-yotei AWAI_PACKAGE_ROLE=legacy network.itonami.yotei APK>
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

The catalog lists `network.awai.yotei` (`packages/awai-yotei.apk`) and the final `network.itonami.yotei` handover build (`packages/yotei.apk`), which moves an existing install's data to the new ID. Each APK must have exactly the expected package, the development identity as its only signer, no `INTERNET` permission, the package-handover wiring for its role (`network.awai.permission.PACKAGE_HANDOVER`, `<package>.agenda`, and for the old ID `network.itonami.yotei.handover`), and at most 40 MiB. The listed version is read from the APK. The in-repo `android/yotei` build is now only the closed-QA fixture and an explicit development fallback (`--in-repo-yotei`).

The published Store catalog lists the new IDs since r115 (2026-12-17, `store/distribution/dev-20261217-r115`, pointer sequence 6). r115 also carries the final handover builds under `network.itonami.yotei` and `network.awai.drive`. It is signed by the catalog key in the 21mbp host keychain, under key list sequence 3 (`store/keys/README.md`). On 2026-12-16, before the re-key, the catalog key was a PKCS#12 file and `evaluateKeystoreSignedRelease` returned `fail-closed-block`.

### Signing key and release builds (AWAI-3761)

By default `build.py` signs the APKs and the catalog with the local Android debug identity and builds debuggable APKs, as before (`signing: local-android-debug-only`). Another key is given with three options together:

```sh
export STORE_KS_PASS=...   # set it without echoing; the value is never put on a command line or in a report
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec store.build -- \
  --version 1 --skip-cljs --release \
  --keystore /path/to/keystore.p12 --key-alias <alias> --keystore-pass-env STORE_KS_PASS
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

`--release` builds non-debuggable APKs (`signing: release-key`, `debuggable: false`) and refuses the Android debug identity, a missing password variable, an APK whose single signer is not the given key, and a debuggable result. The keystore may be JKS or PKCS12; the keystore and the key use the same password. `python3 android/tests/release-signing.py` checks all of this with a throwaway key (about two minutes; nothing is installed or published).

Key list (AWAI-3775, design `docs/otehon/itonami-store-key-list-design-20261122.md`): the Store pins a root public key and a root-signed list of catalog and pointer keys. `python3 android/key-list.py` exports a key's public key (`export`), writes the list text and the facts for a sign request (`prepare`: SHA-256, sequence, validity, key IDs per role), signs exactly that text with the root (`sign --expected-sha256 … --expected-root …`), and checks a result with the Store's rules (`verify`). Key IDs are the SHA-256 of the SubjectPublicKeyInfo. `build.py --key-list DIR --catalog-keystore K --catalog-key-alias A --catalog-pass-env NAME` bundles the root and the list into the Store, signs the bundled catalog with that catalog key (refused unless it is listed, and never the APK key) and reports `trust`. By default the build uses the published development list (`store/keys/store-root.der`, `store/latest/keys-envelope.json`) and the catalog key in the 21mbp host keychain (`--catalog-keychain`, default `awai-store-catalog-20261217`; see `android/store-keychain/README.md`). The retired p12 keys in `~/.android/awai-store-dev` are refused. `publish-latest-pointer.py` signs with a listed pointer key (default: the keychain pointer key) and refuses a key the list does not list for the pointer role; `android/sign-catalog-envelope.py` signs a distribution catalog of any number of apps with a listed catalog key. `python3 android/tests/key-list-signing.py` checks all of this with throwaway keys (about ten minutes with the full build; nothing is installed or published).

Release boundary: no production key or production rotation/revocation operation is qualified here. The current key-list profile separates APK, catalog and pointer signing roles: `build.py` refuses configuring the same resolved keystore path and alias for the APK and catalog roles and requires the catalog key to be listed for that role. Trust in development catalogs and pointers follows the configured root-signed key list, separately from the Store APK identity. A Store APK signed by a different signer cannot update a development Store in place. The ordinary supplied `--*-apk` inputs are checked against the configured APK signer (not the catalog key), so a development-signed input is refused when a different release APK signer is configured. Dedicated pinned-signer inputs, such as Registry Assoc, have their own admission path. `build-tests.py` still signs the instrumentation APK with the debug identity.

Build outputs, signed APKs, public fingerprint/digests and tool logs stay in `.agent-output/android`. The existing debug key stays in Android's credential directory and is never copied to source or reports. `build.py` never connects to or installs on a device.

### Store scheduler QA (AWAI-3668)

Build the test APK against the exact online QA Store classes, using `--target-classes` when the online build uses a separate class directory. The aligned output can be signed by the same approved QA identity as the target Store.

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec store.build-tests -- \
  --target-classes /path/to/store-classes-online \
  --out /path/to/qa-output --unsigned
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

Install the matched QA Store and signed test APK on an approved disposable guest with its network disconnected. Verify the SDK version on that serial, then run the test with the matching API argument.

The run is the OSDK Action `store-scheduler-instrumentation` (`$SERIAL` must be an `emulator-NNNN` or loopback guest). `validate` prints the run ID and receipt; `execute` needs both.

```sh
node android/desktop/pc-ab-device/osdk/device-procedures.mts validate --procedure store-scheduler-instrumentation --serial "$SERIAL" --api 33
node android/desktop/pc-ab-device/osdk/device-procedures.mts execute --run "$RUN_ID" --receipt "$RECEIPT" --approval "$APPROVAL_REF"
```

The test requires a debuggable online Store with no standing approval or pending job. It verifies that approval schedules job 3668 with the expected network constraint, changing the approval changes the constraint, and revocation removes the job. It restores the prior approval on exit. Capture the result and the target APK digest together. The test covers scheduler registration and revocation. Use the closed-feed QA to measure connection cancellation and PackageInstaller outcomes.

For the AWAI-3653 closed-feed Store, build against its exact `classes-online` directory:

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec store.build-tests -- \
  --target-package network.awai.store.qa \
  --target-classes "$QA_STORE_OUTPUT/store-v$QA_VERSION/classes-online" \
  --out "$QA_TEST_OUTPUT" --unsigned
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

Sign the aligned test APK with the approved QA Store APK identity. Its separate instrumentation package is `network.awai.tests.store.qa`. Use `network.awai.tests.store.qa/network.awai.tests.StoreSchedulerInstrumentation` as the component in the disconnected-guest command above.

The build generates tokens/CSS/resources from one shared palette, compiles shared domain functions once for both browser clients, and packages original Figma assets. Raw SVG dimensions are retained:24px controls,28px Store header source and64px featured calendar source. API-supplied installed app icons remain dynamic. Design-time Aozora/Murakumo/Itonami placeholders are not advertised as installable without actual release artifacts.

For a Store code update that carries forward the existing catalog, build from
the exact previous signed Store APK and the pins in its release record:

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec store.build -- \
  --version "$STORE_VERSION" --out "$STORE_BUILD_DIR" \
  --unsigned-store-update "$SIGNED_STORE_BASE" \
  --store-base-sha256 "$STORE_BASE_SHA256" \
  --store-base-signer-sha256 "$STORE_SIGNER_SHA256"
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

This produces one aligned, non-debuggable Store APK and a digest receipt.
The version must be higher than the base APK's version. The build preserves
the base catalog, bundled APKs, and trust material byte for byte. Sign the
result with the same Store APK identity in the local signing environment and
verify the signer before distributing it.

The launcher remains an ordinary app. Before default-HOME selection, record the previous component/role. Use Android's role selection UI to opt in; keep the existing launcher installed as rollback. Never assume adb selects the right phone: all device commands require an explicit serial.

### Closed QA feed (AWAI-3653)

The Store-only build can target the debuggable `network.awai.store.qa` package with its own trust material. It uses the fixed `https://awai-store-qa.invalid` origin for the background updater. Keep the guest in the approved closed network and resolve that name only there. Use a leaf certificate for that name issued by the supplied QA CA. The package trusts that CA for the closed domain. Public Store packages keep their existing feed.

Build into an empty output directory with the approved QA APK signer, catalog signer, verified key-list directory, independent QA root SPKI SHA-256 and DER HTTPS CA certificate. The feed uses the same `/network-awai/awai-os/main/store/latest/` key-list and pointer paths and revision-pinned `/network-awai/awai-os/<revision>/store/distribution/` layout as the regular verifier.

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec store.build -- \
  --store-only --store-package network.awai.store.qa \
  --out "$QA_OUT" --version 16 \
  --keystore "$QA_APK_KEYSTORE" --key-alias "$QA_APK_ALIAS" --keystore-pass-env QA_APK_PASS \
  --key-list "$QA_KEY_LIST" --catalog-keystore "$QA_CATALOG_KEYSTORE" \
  --catalog-key-alias "$QA_CATALOG_ALIAS" --catalog-pass-env QA_CATALOG_PASS \
  --closed-qa-root-sha256 "$QA_ROOT_SHA256" --closed-qa-tls-ca "$QA_TLS_CA_DER"
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

The bundle contains Yotei as the update fixture. Supply a higher-version Yotei APK signed by the same QA APK signer. Sign the key list, latest pointer and catalog with their QA keys. For `publish-latest-pointer.py`, pass explicit QA pins, key list, pointer signer and the output path inside the closed feed tree. Use QA URLs in every pin. The WebView's manual online pins remain disabled. A mismatched key, signature, origin, expired pointer or rollback fails the updater checks. The build receipt records the closed origin and HTTPS CA digest.

## Qualification boundary

Initial source unit:4 shared tests/20 assertions,3 compiled-browser tests, APK compilation/signature verification and instrumentation APK compilation. On-device integrity, UI, app acquisition/update/restart and NixOS packaging evidence are subsequent units; source/build alone do not prove these.

The first Store is deliberately **bundled/offline**, not an online marketplace. Google Play compatibility remains AWAI-2978/2981. Remote catalogs, production key rotation/revocation, anti-rollback release policy and NixOS platform installers remain planned, not silently delegated to a native host or app-origin backend.

Sources: [v2 home](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=194-2439), [v2 Store](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=194-2956), [Android HOME role](https://developer.android.com/reference/android/app/role/RoleManager), [PackageInstaller](https://developer.android.com/reference/android/content/pm/PackageInstaller). Figma high-fidelity context/screenshot was used; React/Tailwind output was translated to the existing Otehon browser approach. Available Compose-only icon mappings are not applicable to this browser client; exact exported SVG/image assets are used instead.

Tracking: [AWAI-2977](https://linear.app/kotobalabs/issue/AWAI-2977), parent[AWAI-2975](https://linear.app/kotobalabs/issue/AWAI-2975). Issue/run binding: chat01a1e187-0e12-7813-b500-73aa77f2a03e, branch codex/awai-2977-android-store-device-20261116, base3a0e46a. Forecast/estimate units/attributed counters/cost/active-wait are unknown; current session-context model gpt-6.1-sol/medium is not complete billing telemetry.

## Shared browser client

`export-web.py` copies the exact build's browser UI, compiled domain, signed catalog and pinned runtime without Android APK payloads. [`otehon/itonami-store/README.md`](../otehon/itonami-store/README.md) describes its static Nix module for the existing Otehon hosts and its digest checks. The NixOS desktop install route is deprecated and archived; this export is not an Awai OS install path.

## Explicit online development build

The limits, the offline state and the reasons a download is refused: [STORE-LIMITS.md](STORE-LIMITS.md).

Store is offline by default. Home’s separately declared account-link relay is available in either build. `python3 android/build.py --version 5 --skip-cljs --online-pins android/online-pins.dev.json` includes a fixed immutable catalog source plus one APK pin per app id (`apks`, AWAI-3313) and additionally grants INTERNET to Store. Each pinned app gets its own consented download operation (`download-apk-<app id>`); each pin is capped at 64 MiB in the browser and again by that app's `Catalog` budget on the host. The host admits an online catalog only when every pinned app is listed with exactly the pinned android digest. The canonical runtime broker handles each real browser download, with exact paths, no credentials/referrer, no redirects, byte bounds and expected digest. Browser signature/expiry/revision verification is followed by independent Android catalog/identity verification and OS install confirmation. Denial sends no request; an app/bot must not synthesize the trusted user's approval.

The public development payload is under `store/distribution/dev-20261116` at commit `2cbd32f31b3053fd148e04dda25cbfd8e2f0b726`. Pins are immutable and must not be changed to `main` or an arbitrary URL. The signed catalog is revision100 and expires30 days after packaging. `store/distribution/dev-20261118` adds revision102 (Yotei, Itonami, Torihiki Bot) and the Torihiki Bot APK; Revision103 (`store/distribution/dev-20261118-r103`, AWAI-3320) adds the Torihiki devnet viewer. `android/online-pins.dev.json` now pins commit `30d2f1543aacdb585d460c0cf2dbf5ecbed4fb08`: revision104 (`store/distribution/dev-20261118-r104`, AWAI-3397), which adds Deai, and APK pins for all five apps. Revision102 was verified on an emulator (`docs/evidence/torihiki-bot-online-awai3313-20261118/`). The revision103 pins were then installed on an emulator (Torihiki, `docs/evidence/torihiki-online-awai3320-20261118/`). Revision 105 adds the release-signed arm64 Itonami Registry Assoc APK. It requires the updated Store host, which pins the Assoc release certificate independently of the development catalog key. A pin must name a commit that already contains the files, so new artifacts land first and the pins follow in a separate change. No production key rotation/revocation or automatic mutable latest channel is claimed. Browser-state and host-state failures remain visible; cached signed APKs can be installed offline with fresh native/OS confirmation.

Use `--bundle-registry-assoc` to include the exact release-signed Assoc APK
from revision 105 in a development Store build. This works alongside an
older accepted online catalog. A newer online Assoc version uses the online
path. Store verifies the local APK against its catalog and release
certificate and requests Android installation confirmation. A bundled
install makes no GitHub request.

`node --test android/tests/domain.test.mjs android/tests/online.test.mjs` checks compiled domain behavior, exact URL scope, signature alteration, metadata expiry and revision floor. Build/runtime/online/NixOS evidence remain separate. See `docs/otehon/itonami-store-shared-install-sync-20261116.md` for the common auth/permission/sync recommendation and current native-Nix/sync boundaries.

## Android setup and account linking

Home follows the existing Figma Android setup composition. Android Settings owns the actual language, networking and screen lock; Awai never receives the PIN. The account step uses the existing `awai.link.v1` phone/wallet/Passkey protocol through `https://relay.awai.network/v1/<32-hex-topic>/json`. Each attempt requires the canonical broker’s direct user consent before its GET; native filtering and CSP independently restrict the route. No approval or private key is imported from a fixture.

A saved signed link is reverified for expiry, device binding and the non-exportable device key’s possession before it can restore an authenticated account. The native setup preference is only a flow marker, not an identity credential. Invalid or missing proof returns to account linking while retaining saved evidence. Explicit account deferral remains available. Home’s WebView and Itonami’s WebView have separate stores: shared sign-in, encrypted profile transfer and sync are not implemented by this change.

See [the qualification record](setup-qualification-20261117.md) for current VM, real-account and physical-device gates. An ordinary Home APK is not privileged SetupWizard integration or a qualified persistent PC ROM.

## 営トレース development APK

Build the standalone [営トレース](https://github.com/network-awai/app-itonami-agent-trace)
app and read the SHA-256 printed by its build. Add it to the signed bundled catalog
with `--agent-trace-apk <apk> --agent-trace-sha256 <digest>`.
Store admits only the `network.itonami.agenttrace` package with the development signer,
the pinned digest, zero requested permissions, and an APK of at most 2 MiB.
OpenTelemetry and Langfuse trace files are reviewed and exported on the device.

For an APK built with a pinned trace feed origin, include `--agent-trace-online`.
The Store then requires exactly INTERNET in addition to the APK identity and
digest checks. This flag only configures the signed bundled catalog.
