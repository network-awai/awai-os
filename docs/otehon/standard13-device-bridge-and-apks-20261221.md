# Standard-13 device bridge and APK procurement inventory (AWAI-4598 Phase 1)

Date 2026-12-21. Scope codex:AWAI-4598, Bot item 1442, parent AWAI-4389.
Ground truth is live MCP qualification 1401b on gad Cuttlefish serial
127.0.0.1:6520 (item 1401b). Owned orgs only. No GFTD or mithril development,
no port 8788, no secrets (ADR-0093). Handan vm report vm-1797832987 was
observed at 2026-12-21T06:03:07Z during this pass, about one hour old at
reading time (freshness limit 30 minutes), so it is recorded as unavailable
for this decision and no Handan run is claimed.

## 1. Ground truth restated

0/13 standard apps are device-backed in the stdio bridge today. File-backed
apps (yotei, shashin, burauza, chosei, hozon) read a host-local
operations-state.json the installed Android app never writes. In-memory apps
(memo, bunsho, ongaku, yoro, renrakusaki, otegami, fairu envelope, kensaku
without get_state) start empty in the bridge process and never read WebView
localStorage journals. Only Yotei has a signature-protected ContentProvider
(AgendaProvider, authority network.itonami.yotei.agenda, signature permission
network.awai.permission.READ_AGENDA, projected events only, shell denied).
Writes without elicitation return consent-declined with no state change
(verify-screens denied 348 in 1401b).

## 2. Thirteen-app inventory

Sipai. Signed APK location is store/distribution in this checkout plus
owning-repo releases and CI artifacts checked 2026-12-21 via gh. Every
app-* repo returned zero GitHub releases and zero CI artifacts in this pass,
so MISSING below means no signed APK was found in the inspected distribution
revisions, releases, CI artifacts, gad home, or Extreme SSD artifacts hint.
Build command shown is the Yotei-proven Tauri v3 Android route
(npm run build:android, tauri android build --apk --target aarch64,
@tauri-apps/cli 3.0.0-alpha.6 pinned in apps/yotei/package.json). Per-app
build scripts must be confirmed in each owning repo before signing. Signing
keys stay in 1Password per repository policy and signer equality with the
installed app is required; this inventory creates no key.

| App (package) | Owning repo and HEAD 2026-12-21 | Storage shape and device key | Bridge state today | Signed APK | Android provider | Bridge migration step |
| --- | --- | --- | --- | --- | --- | --- |
| shashin network.awai.shashin | network-awai/app-shashin ba2c5d1d95dc | ontology records; device host key to confirm in app build | pilot-local operations-state.json | MISSING. No APK in any store/distribution revision inspected, no release, no CI artifact. Build with Tauri v3 Android on gad or Robotnix, sign with the recorded publisher signer, pin SHA-256 in the catalog. | none found | Add signature-protected full-journal provider or Awai Shell host IPC with revision CAS, then bind with same-signer receipt. |
| renrakusaki network.awai.renrakusaki | network-awai/app-renrakusaki 928d4fee299a | ontology-journal network.awai.renrakusaki.ontology.v1 | unconfigured in-memory LocalOsdkEngine | MISSING, same inspection result. Build as above. | none found | Expose device journal through signature provider or host IPC with revision CAS, then bind. |
| burauza network.awai.burauza | network-awai/app-burauza 6b25d94d5502 | ontology records network.awai.burauza:ontology-react (schema awai.ontology.snapshot.v1) | pilot-local operations-state.json | MISSING, same inspection result. Build as above. | none found | Bridge snapshot schema through signature provider or host IPC with revision CAS, then bind. |
| memo network.awai.memo | network-awai/app-memo 833e4ddb04f8 | ontology-journal network.awai.memo:ontology-journal | unconfigured in-memory engine | MISSING, same inspection result. Build as above. | none found | Load and CAS-write device journal through signature provider or host IPC, then bind. |
| ongaku network.awai.ongaku | network-awai/app-ongaku fd7475664394 | ontology-journal network.awai.ongaku:ontology-journal | unconfigured in-memory engine | MISSING, same inspection result. r112 ongakuka.apk is a different karaoke app and must not be counted. | none found | Load and CAS-write device journal through signature provider or host IPC, then bind. |
| yotei network.awai.yotei | network-awai/app-yotei 7939149a1ad6 (in-tree apps/yotei) | awai.shell.host.v1 envelope key awai.shell.host.v1:network.itonami.yotei | pilot-local operations-state.json | PRESENT store/distribution/dev-20261217-r115/awai-yotei.apk SHA-256 2127f38f613ea96cf3002cfc561a1791ea33e429fc396085619767ec1e6f5b8d, version 0.3.0 (3000), signer SHA-256 2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29 (catalog-rev115-raw.json). Legacy network.itonami.yotei yotei.apk SHA-256 bdd8d01dba52af852372b8cb3424419efd772cf9e00fd700887e3fe464df71cd. | AgendaProvider partial-projection-only | Extend provider to full journal with revision CAS, or use host IPC, before claiming device-backed. APK presence alone is not a binding. |
| chosei network.awai.chosei | network-awai/app-chosei 3b4e58a6dcba | ontology-journal network.awai.chosei:ontology-journal (schema awai.ontology-journal.v1) | pilot-local operations-state.json | MISSING, same inspection result. Build as above. | none found | Bridge device journal through signature provider or host IPC with revision CAS, then bind. |
| bunsho network.awai.bunsho | cloud-itonami/app-itonami-bunsho 31bbeb13d721 (confirmed in protocol-evidence.json line 242; in-tree mirror apps/bunsho) | ontology-journal network.awai.bunsho:ontology-journal | unconfigured in-memory engine | MISSING, same inspection result. Releases 0 and CI artifacts 0 verified 2026-12-21. Build owning-repo app with Tauri v3 Android route. | none found | Load and CAS-write device journal through signature provider or host IPC, then bind. |
| otegami network.awai.otegami | network-awai/app-otegami 6baf012be469 | ontology-journal network.awai.otegami.ontology.v1 | unconfigured in-memory LocalOsdkEngine | MISSING, same inspection result. Build as above. | none found | Expose device journal through signature provider or host IPC with revision CAS, then bind. |
| hozon network.awai.hozon | network-awai/app-hozon 5d1887e14bdc (in-tree apps/hozon) | awai.shell.host.v1 via AwaiShell host storage | pilot-local operations-state.json | PRESENT store/distribution/dev-20261217-r115/awai-hozon.apk SHA-256 bb5dd5cb9de713e0eb4b3ef82a4806d70d3bf2f4be1cf22586dd9ee9130ef2d6, version 0.2.0 (2000). Legacy network.awai.drive awai-drive.apk SHA-256 4f41f56a95ee73cc7d7dc1b51ce5c655f065c91016005510742fea19f0b8322c (same bytes size, different digest). | none found | Bridge AwaiShell host storage through signature provider or host IPC with revision CAS, then bind. |
| yoro network.awai.yoro | network-awai/app-yoro 5e6d9b784302 | ontology-journal network.awai.yoro:ontology-journal | unconfigured in-memory engine | MISSING, same inspection result. Build as above. | none found | Load and CAS-write device journal through signature provider or host IPC, then bind. |
| fairu network.awai.fairu | network-awai/app-fairu 44fa38b2dddc | awai.shell.host.v1 envelope over awai.ontology.records.v1, host-supplied records | unconfigured empty envelope | MISSING, same inspection result. Build as above. | none found | Supply host records through signature provider or host IPC with revision CAS, then bind. Empty envelope is not device data. |
| kensaku network.awai.kensaku | network-awai/app-kensaku 66f12dc41b30 | ontology-journal network.awai.kensaku:ontology | unconfigured in-memory engine, no get_state tool | MISSING, same inspection result. Build as above. | none found | Bridge device journal through signature provider or host IPC with revision CAS and add a get_state-equivalent read, then bind. |

Distribution revisions inspected in checkout are dev-20261116 through
dev-20261217-r115. Only r115 carries standard-13 APKs (yotei, hozon, drive).
r112 carries animeka, dougaka, gaka, gameka, mangaka, ongakuka, isco2641,
none of which is a standard-13 app. gad probes were read-only (which and ls,
submission state untouched, Cuttlefish VM state not modified). Extreme SSD
Orca-Awai-artifacts contained no standard-13 APK hint in the bounded listing.

## 3. gad aapt2 gap in device-procedures.mts

Cause. android/desktop/pc-ab-device/osdk/device-procedures.mts resolves
aapt2Binary() at line 598 from AWAI_AAPT2, ANDROID_HOME or ANDROID_SDK_ROOT,
Library/Android/sdk, or /opt/android-sdk, else the bare name aapt2 at line
610. apkPackage() at line 576 runs fixed argv dump badging and returns
undefined on any failure. validateProcedure at lines 730-732 then fails
closed with apk-package-unreadable when the declared package cannot be read,
and apk-package-mismatch when it differs. gad has no aapt2, aapt, or
apksigner on PATH and no Android SDK build-tools directory (verified
2026-12-21 read-only), so VALIDATE_ONLY fails closed unless AWAI_AAPT2 is
supplied, exactly as 1401b recorded. The SHA-256 artifact pin is checked
before the package read, so the digest check is unaffected.

Minimal safe handling, no code change in Phase 1. Keep fail-closed. Do not
add a binary-XML parser fallback, because a second package reader creates a
parser-differential risk against aapt2 and could weaken the package binding.
Supply a real aapt2 on gad under AWAI_AAPT2 (installed from the Android SDK
build-tools pinned for the image) or run validation on a host that has one.
The 1401b workaround (a read-only binary-XML reader supplied via AWAI_AAPT2
for validation only, against pinned SHA-256) is acceptable for a bounded
qualification run with the digest pin intact, and must be recorded as a
fallback in the run evidence. Changing device-procedures.mts is out of this
Phase 1 slice because the task requires strict scoping and no weakening of
signature or package fail-closed checks. Recommended follow-up is installing
pinned build-tools on gad and adding a preflight that reports
aapt2-missing as its own reason instead of apk-package-unreadable.

## 4. DesignDecision options (un-weighted, owner decision)

No weights are invented here. Per JUN-1841 and design-decision-policy.mts,
weights come only from canonical policy, and requiresOwner comes from gate
classification, never from a score. The three options are presented with
trade-offs for owner selection. Fail-closed invariants for every option are
ADR-0093 zero secrets, Green-Cross default egress-off, signature-level
caller authentication, explicit consent for every write, and VALIDATE_ONLY
then VALIDATE_AND_EXECUTE with a digest-bound receipt.

Option A. Per-app signature-protected Android ContentProvider with full
journal and revision CAS, plus a same-signer bridge service inside Awai OS
and Itonami. Strengths are the smallest attack surface per app, reuse of the
proven AgendaProvider permission pattern, and per-app signer checks already
required by the repository signing policy. Costs are nine-plus provider
implementations, keeping journal schemas and CAS in sync across two storage
shapes, and a same-signer bridge caller that must ship inside the OS or
Itonami signer boundary.

Option B. Shared Awai Shell host IPC, a companion binder service inside
Awai OS that proxies AwaiShell host storage and ontology journals for all
13 apps behind one signature permission. Strengths are one implementation
for both storage shapes, one CAS and consent path to audit, and no per-app
native code. Costs are a larger blast radius if the companion is
compromised, and the need to bind each app identity and signer inside the
service so one app cannot read another app journal.

Option C. Direct WebView LevelDB file read from the host. Strengths are no
app changes. Costs dominate. Reading another process cache files bypasses
Android app sandboxing, races the WebView writer, risks LevelDB and SQLite
corruption on concurrent access, has no signature or consent enforcement,
and couples the bridge to Chromium internals that change without notice.
Option C is recorded for completeness and is not recommended.

Phase 1 implements only the honest contract in
packages/itonami-mcp-app/device-bridge.mts, which classifies every app as
pilot-local or unconfigured today and refuses device-backed without a fresh
verified binding. Selecting A or B is the owner decision that starts Phase 2.

## 5. Handan note

The vm-scope Handan report was readable but stale by the 30 minute freshness
rule at reading time, so this pass records Handan as unavailable and draws
no Drum, Rope, or priority conclusion from it. Independent authorized work
proceeded under the task scope.
