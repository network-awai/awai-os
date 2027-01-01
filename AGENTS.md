# Awai OS

Follow the workspace-level AGENTS.md architecture and Linear tracking rules.

## Repository layout

| Path | Contents |
| --- | --- |
| `android/` | Awai OS on Android AOSP: Home, Store, setup, SystemUI overlays, desktop PC work |
| `apps/` | Existing in-tree integrations and pointers to independent app repositories |
| `dapps/` | Otehon dapps (D1, reward loop, Saifu, Sanka, Wellbecoming) |
| `otehon/` | Itonami shell UI shared with Android, and Otehon fleet sources: Meiji, Bot fleet, Soshiki, storage |
| `packages/`, `store/`, `distribution/`, `deploy/` | Shared packages, signed catalog, distribution Worker, awai.link relay |
| `ci/`, `scripts/`, `tests/` | Active checks and operator tools |
| `docs/` | Decisions, design and dated evidence (`docs/evidence/` is a record; never rewrite it) |
| `archive/` | Deprecated material kept for history; not built, not an install path |

## Product app ownership

Keep each product app in its owning repository. Its source, native host, tests,
package identity and releases are owned there. Awai OS owns AOSP integration,
Home, package discovery, Store catalog and distribution verification. Use
pinned, signed artifacts for OS integrations that need an app binary. See
[app ownership](docs/app-ownership.md) for the migration and consumer contract.

## 7735HS standard APK publisher signing (owner decision 2026-12-03)

[AWAI-4094](https://linear.app/kotobalabs/issue/AWAI-4094#comment-5a2cda13-24a1-4f6d-9a24-8f3beb4c028d)
records approval to create new publisher keys for the first release of these
five Android packages. Use the following stable key roles in the approved
1Password release vault. Keep one custody record per role and record the
certificate and first release version separately for each package.

| Android package | Publisher key role |
| --- | --- |
| `network.awai.murakumo` | `Awai Android Publisher — Murakumo IPC` |
| `network.awai.murakumo.net` | `Awai Android Publisher — Murakumo IPC` |
| `network.itonami.app` | `Awai Android Publisher — Murakumo IPC` |
| `network.awai.gaka` | `Awai Android Publisher — Murakumo IPC` |
| `network.itonami.dougaka` | `Awai Android Publisher — Murakumo IPC` |
| `network.awai.drive` | `Awai Android Publisher — network.awai.drive` |
| `network.itonami.syachi` | `Awai Android Publisher — network.itonami.syachi` |
| `network.awai.nyuryoku` | `Awai Android Publisher — network.awai.nyuryoku` |
| `network.awai.yomiage` | `Awai Android Publisher — network.awai.yomiage` |
| `com.android.talkback` | `Awai Android Publisher — com.android.talkback` |
| `network.awai.kagitaba` | `kagitaba-apk` (`21mbp` macOS Keychain, delegated) |
| `network.awai.burauza` | `burauza-apk` (`21mbp` macOS Keychain, delegated) |
| `network.awai.inference.broker` | `inference-broker-apk` (`21mbp` macOS Keychain, delegated) |

The five Murakumo IPC packages currently share a signer. The
[Murakumo Android caller check](apps/murakumo/src-tauri/gen/android/app/src/main/java/network/awai/murakumo/Models.kt)
requires both an allowlisted package and an Android signature match.
Owner decision 2026-12-23 (`orca:item:1550#e29067`, AWAI-4683) approved adding
`network.awai.murakumo.net` to the shared `Murakumo IPC` signer for
`InferenceStatusProvider` `"admit"` handoff.
Use a separate role for Drive. Revisit the shared role only after a
reviewed per-package certificate policy is implemented and tested.

Owner decision 2026-12-23 (`orca:item:1550#e30226`, AWAI-4683 / AWAI-4593) approved
three mutually independent RSA-4096 delegated APK release keys stored strictly in
the `21mbp` macOS login Keychain (`ADR-0093`, zero private key material on disk or in Git),
with public X.509 certificates committed under `android/release-signing/delegated/` and
registered in `delegated-sign.py` and `KeyCustody` (`REGISTERED_RELEASE_KEYS`):
- `kagitaba-apk` (`network.awai.kagitaba`, Keychain `awai-apk-kagitaba-20261223` / `apk-rsa4096-pkcs8-der-b64`): `829764328c3acf28373e13014db6986a4c7d4e321f7cd5ee63f8d3788349be5c`
- `burauza-apk` (`network.awai.burauza`, Keychain `awai-apk-burauza-20261223` / `apk-rsa4096-pkcs8-der-b64`): `3c60dcdb0ab81fa02591b410f28b73ae3b841e2d337380e450b58f30bc973bb2`
- `inference-broker-apk` (`network.awai.inference.broker`, Keychain `awai-apk-inference-broker-20261223` / `apk-rsa4096-pkcs8-der-b64`): `9d2f70b6d26aa0fefbbbc30edd6165cdc60e1a1bbda514edef9c68bb80a6e009`

The keys for Nyuryoku, Yomiage and TalkBack were created on 2026-12-31 with the owner's approval (`orca:item:1737#e32605`).
Their certificates are in `android/release-signing/product/public/` (SHA-256 of the certificate):
- `network.awai.nyuryoku`: `c46702f2b579fd091e1dcc85878c80867e7c778de998b7e0af0e94dbf3491bdb`
- `network.awai.yomiage`: `c15624535b9c8cea18c6bf1e6f10bdb5f1a97689d940d8d5bc045221ff24dc02`
- `com.android.talkback`: `26de0ba55c91e89c3d21a0c421894f7dd214cb528f70dfb7bb16a6cf09df3e29`

The owner approved the Syachi role on 2026-12-05
([AWAI-4282](https://linear.app/kotobalabs/issue/AWAI-4282)). Syachi has its own
role, separate from Drive and the Murakumo IPC packages. The owner creates the
key and signs the APK with the release script in the Syachi repository.

Approval precedes key creation. Before signing, look up the exact role and
check the existing release record. Do not generate a replacement just because
a lookup failed. After key creation, record the role, public certificate
SHA-256, package ID and first versionCode under AWAI-4094 and in the shipment
ontology. Keep private material and 1Password item identifiers out of Git,
Linear and Ontology. Verify the same app signer in the product APK lock,
the signed F-Droid index and the final product image.

Awai Store (`network.awai.store`) retains its current production APK signer,
with certificate SHA-256
`424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5`.
Keep app publisher signing separate from the F-Droid repository certificate,
Awai catalog and pointer keys, the OS APK/APEX signer, the 7735HS OTA signing
certificate and the 7735HS AVB key.

For later updates, use the recorded signer for the exact Android package.

An APK signed by a different key cannot update an old installation without
a supported, verified signing lineage. Treat any signer rotation or reinstall
as a separate decision and verify data retention on the affected device.

## 7735HS production F-Droid repository signing (owner decision 2026-12-03)

Use the dedicated `Awai F-Droid Repository — 7735HS Production` role for the signed
F-Droid v2 index at `https://ota.awai.network/v1/pc/standard-apps/fdroid/repo/`.
The approved release vault holds the encrypted repository keystore, with alias
`repository`. The vault readback verified the public certificate SHA-256
`c20608ffac16c5aacbdb014586b1b9f406c1ff29b2739c1d1f1085ea8f087e4c`.
Pin this certificate and exact URL in both the production Store and the OS
privileged AIDL installer. Compare both APK configurations with the signed
repository and the final 7735HS target-files before activating the feed.

Keep this key separate from the APK publisher keys, the signed Awai catalog
and pointer, OS APK/APEX, OTA, AVB, and UEFI signing. Keep private material,
vault item IDs, and build secrets in the approved release custody.
Preserve the entry for future updates. Lifecycle changes must be reviewed
against the pins in installed clients before changing repository trust.
See [the owner decision](https://linear.app/kotobalabs/issue/AWAI-4261#comment-ea510e8d-1d71-467b-87f4-daee5f0b9694).

## Signing keys live in 1Password (owner decision 2026-12-06)

Every Awai signing key is kept in the owner's 1Password: the release manifest
key (Ed25519), OTA, AVB, UEFI, APK and APEX, F-Droid repository, catalog and
pointer keys. Do not create or keep a signing key in macOS Keychain, in a file
or on a build host. The first release manifest key (`release-2026-11`) existed
only in one Mac's Keychain and could not be found on 2026-12-06
([AWAI-4304](https://linear.app/kotobalabs/issue/AWAI-4304)); a release was
blocked on it.

- **Creation.** Owner approval comes first. Let 1Password generate the key
  (`op item create --category "SSH Key" --ssh-generate-key Ed25519` for an
  Ed25519 key), so no tool holds the private key at creation. Then record the
  role, the public key or certificate SHA-256 and the date in Linear and in
  the shipment ontology.
- **Use.** A signing command reads the key from 1Password for that one command
  and pipes it to the signer (`op read ... | <signer> sign <file>`). Never put a
  private key in a file, an environment variable, a command argument or a log.
- **Approval.** The release manifest key and the UEFI keys stay in the owner's
  vault, so each use needs the owner's own 1Password approval. Only the keys the
  owner copied into the delegated vault are used without a prompt, inside the
  rules of [delegated signing](android/release-signing/delegated/README.md).
- **Lookup failure.** Report it. Do not generate a replacement because a
  lookup failed; a new key is a new owner decision.
- **Exception.** The 1Password service-account token for delegated signing is
  kept in macOS Keychain. It is a credential for reaching 1Password, not a
  signing key, and the owner types it.

`release-2026-11.pub` stays in the repository so that manifests signed in
November 2026 can still be verified. New manifests use `release-2026-12`,
issued in the owner's vault on 2026-12-06 (public key
`android/release-signing/keys/release-2026-12.pub`).

## Keys of the arm64 VM product (owner decision 2026-12-30)

The arm64 VM (`vm-arm64`, `lineage_Generic_arm64_awai_ab`) gets its own update, verified boot and Secure Boot keys. It takes
the APK and APEX keys of the OS from the 7735HS PC, so a module that both products ship has the same signer
([AWAI-4885](https://linear.app/kotobalabs/issue/AWAI-4885), `orca:item:1731#e32470`).

| Use | 1Password item | Shared with the PC |
| --- | --- | --- |
| OTA packages and `otacerts.zip` | `Awai OS VM arm64 OTA v1` | no |
| AVB: `vbmeta` and the key in the loader | `Awai OS VM arm64 Production AVB v1` | no |
| Secure Boot | `Awai OS VM arm64 UEFI Secure Boot PK v1`, `… KEK v1`, `… db v1` | no |
| APKs, APEX containers and payloads | the PC's items, listed in [`roles.json`](android/release-signing/product/roles.json) | yes |
| Apps under "publisher signing" above | the publisher's own key | yes |

Created on 2026-12-31 with the owner's approval (`orca:item:1731#e32597`, date in `#e32832`), in one sitting. OTA and AVB have a copy in the delegated vault; PK, KEK and db do not.

| Key | Public fingerprint (SHA-256) |
| --- | --- |
| OTA v1, certificate | `ec0166df82775bc5c53cca256dbe5b6b27d03955cc4a3258ba38bb01abbcf83b` |
| AVB v1, key in the AVB format | `0748679ab9f161aa1618555f441aa4792873d70c380cd3d972c4f805dd32433e` |
| Secure Boot PK v1, certificate | `28298fdc7a6aa7ed0beec20fbb899889668e6df2b9e8b92decbe882b85d7637c` |
| Secure Boot KEK v1, certificate | `e775a218833fea5ee96f5e2795e6ace59d3b73783461c6ce5bd08e58f7a237d2` |
| Secure Boot db v1, certificate | `12333ab26ce4ec453b9179d4d05f8e38d2055ef2d3110aa4f317f866d34f97d2` |

- The approval covers making these five keys and using the PC's OS keys for arm64. A copy in the delegated vault, publishing,
  a replacement or a further key is a new owner decision. PK, KEK and db are never delegated.
- Create the keys only with `product-signing.create-target-keys`. It refuses a name that exists, and it pins the public keys
  in `roles.json`. A role without a public key there has no key yet.
- Sign with a session on the owner's Mac ([how it works](android/release-signing/product/README.md),
  [the owner's sitting](android/release-signing/product/RUNBOOK.md)). gad sends digests and gets signatures; it never has a key.
- Never put the PC's OTA, AVB or Secure Boot key into an arm64 image or loader, nor an arm64 one into a PC build.

## Product OS direction — Android AOSP (owner decision 2026-11-17)

Awai OS uses Android AOSP as its product OS for phones and desktop PCs.
See [the accepted platform decision](docs/otehon/aosp-platform-decision-20261117.md)
and [AWAI-3007](https://linear.app/kotobalabs/issue/AWAI-3007). It does not change
Kotoba/Amu/AIUEOS Native qualification rules.

- Present the product only as **Awai OS** (release name `Awai OS Meiji`). Upstream
  community device trees may supply device bring-up and patches, but their
  distribution names and logos are not product branding, UI copy or
  architecture. Keep upstream license notices and pinned source references
  intact. Never relabel a third-party prebuilt image as an Awai ROM: Awai
  branding ships only in Awai's own source-built, signed release. Google Play
  services and third-party PC images are not required architecture.
- AOSP owns the OS lifecycle, permissions, connectivity, locale, screen lock,
  Keystore/storage protection and update integration.
- Phone and desktop share the Android setup state model and Figma-first UX.
  Adapt layout, keyboard/mouse/touch and hardware capabilities. Itonami remains
  an app: retain account authentication but omit repeated OS setup steps.
- Itonami is the bot runtime and its bots; Manimani is its default bot. Awai Home
  is the entry and centres on the conversation with Manimani; a swipe reaches the
  classic home. The earlier rule to preserve the Itonami Core / Apps / System
  composition is withdrawn (owner decision 2026-11-22, AWAI-3770): OS state and
  settings belong to Android and Awai OS, and apps are separate APKs reached
  through Home and Store. See
  [the responsibilities record](docs/otehon/home-itonami-manimani-responsibilities-20261122.md);
  its open items stay proposals until decided.
  Keep shared domain/policy in `.cljc`/CLJS Otehon code; native Android and pinned
  Tauri v3 adapters expose bounded platform operations. A Rust/Java adapter is
  not a new authority, consent broker or second application shell.
- Device PIN, Awai account, wallet, phone enrollment and encrypted profile
  restore are distinct. Never infer signed enrollment from connectivity or a
  completed screen; never import private keys to reproduce a design fixture.
  AOSP alone does not establish PC hardware-backed key custody or FBE recovery.
- Test source/build, Android VM, each actual device and persistent reboot
  separately. Privileged SetupWizard/SystemUI, signed ROM/OTA, rollback and
  recovery require their own evidence. An APK or RAM Live boot is not a ROM,
  persistent install, encryption qualification or accepted device release.

## UI checks run on Cuttlefish (owner decision 2026-12-11, AWAI-4413)

Run the daily screen and input checks of the Awai apps on Cuttlefish on `gad`,
at 1920x1080 and 160 dpi, with the WebView of the RC under test. The decision is
recorded in OSDK: `node emulators.mts use --role ui` in
`android/desktop/pc-ab-device/osdk`. How to start and reach it, and the measured
comparison, are in [the research record](docs/research/emulator-comparison-20261211.md).

- Use the Android Emulator only for a check that cannot run on Cuttlefish yet,
  and name that check in the result. Never report its pass as a Cuttlefish pass.
- Give check scripts their adb serial (`ANDROID_SERIAL`); do not write
  `emulator-5554` into new ones.
- The present Cuttlefish image is AOSP 17 with the Awai apps installed, not Awai
  OS. It does not qualify system settings, the setup wizard, the built-in Store,
  Secure Boot, OTA or real hardware.
- Keep QEMU for booting the release image, and check the PC before shipping.
- On `gad`, change no host settings, leave other sessions' VMs alone, and delete
  each run's files in `/dev/shm`: one run can leave 10 to 20 GB there.

## Deprecated: NixOS install route and Murakumo installer

The NixOS desktop boot/install route, the Murakumo NixOS installer, the native
NixOS preview and the old Awai Node setup are deprecated (owner decision
2026-11-17) and live in [`archive/nixos/`](archive/nixos/README.md) with their
[former agent rules](archive/nixos/AGENTS.md). Do not offer them for new
installs, wire active code to `archive/`, or re-add their workflows.

- Cleanup of the old 6600H Nix files on devices follows the
  [deprecation runbook](docs/otehon/nixos-route-deprecation-20261117.md): inventory,
  encrypted preservation and dependency checks first. Preserve credentials,
  keys, profiles and active Android images. The old Nix p2 filesystem also holds
  Android's live image directory; never infer permission to wipe it.
- The Otehon NixOS profiles and modules (desktop, installer, netboot, media,
  update, backup, Bot/Meiji guest VMs, k3s, component NixOS modules and their
  VM checks) are archived in [`archive/nixos/otehon/`](archive/nixos/otehon).
  Their path references were rewritten and resolve, but they are not evaluated
  or built here. Any redeploy of an existing Nix host or guest from them is a
  deliberate maintenance action on archived code; running hosts, guests and
  fleets are unaffected by the move, and no service shutdown or repartition
  follows from it. `otehon/` keeps the shell, fleet and component sources and
  their non-NixOS Nix package checks.
- Use Android SDK/build and emulator/device checks for Android; a NixOS VM gate
  does not qualify Android. The Otehon fleet may use `.cljc`, clj/JVM, cljs,
  nbb and Babashka pinned with Nix (ADR 0026 D18); keep them out of Native.

## Awai Otehon UI: Figma design first (AWAI-538)

For Awai OS and Otehon UI work, follow [the design-first contract](docs/otehon/design-first.md).
Design affected states in Figma before changing UI code, then compare rendered
screens and verify on the target Android device or Cuttlefish. The earlier
requirement to preserve the Core / Apps / System navigation, Manimani workspace
and docks, and to implement only within the existing shell, is withdrawn (owner
decision 2026-11-22, AWAI-3770; see Product OS direction above). The
[pinned baseline](docs/otehon/ui-baseline.json) records the former Otehon
desktop composition as history; it does not constrain new screens. Do not treat
a fixture as physical acceptance.
This owner-selected Figma contract controls visual composition; source code and
tests remain evidence of actual behavior, not proof that the design is accepted.

## Otehon dapp intake (AWAI-155)

Screen-bearing apps (kaisha/kaikei class) are taken in as MCP Apps-style
iframes, not as vendored code (ADR 0026 D12; owner decision 2026-11-15,
AWAI-155): `itonami.dapp.v1` operations with `ui://` screens in a sandboxed
iframe over postMessage JSON-RPC, CSP derived from `remoteOperations`, and the
shared `each-operation` consent. No `window.openai`, no server-held business
state, no ChatGPT approval. The Hermes `mcp_servers` route (D14) is for
agent-invoked tools, not for apps with a screen. Implementation is still open;
this records only the intake choice.

## Terms: Itonami dapp and Awai app (owner decision 2026-11-21, JUN-1416)

Both follow the Awai OS specification. An **Itonami dapp** also follows the
Itonami Agent bot specification: it has an AI agent bot profile, has a
decentralized wallet and a DID, and operates autonomously. An **Awai app**
(Awai OS app) is a Tauri app without a bot; it may still expose MCP, API and
similar interfaces. Classify by whether a bot profile exists: a Tauri app that
gains one becomes an Itonami dapp and must then meet the wallet, DID and
autonomy requirements. Use these names in new documents, issues and lists. Do
not rename existing identifiers (Itonami Store, `itonami.dapp.v1`, dapp carrier,
repository names) for this reason alone. The distinction changes no permission,
consent, distribution or key-custody contract. Canonical text:
`network-awai/network-awai-apex` `docs/itonami-dapp-distribution-index.md` §0.

## In-app storage on Awai Android and Itonami dapps (AWAI-3386)

Follow [the shared app storage contract](docs/otehon/app-storage.md). Use
AwaiFS/WNFS for private snapshots, Kotobase for basis-bound graph queries,
and Yataverse for verified ciphertext blocks over the applicable Awai
Network transport. Reuse the owning SDKs and app-scoped host capabilities.
Keep private indexing and key custody within the authorized client. Route
external browser operations through the canonical Kotoba broker and fresh
per-operation consent. The current bounded Drive owner-store profile and the
WNFS migration have separate readback and release evidence.

## Meiji desktop entry (AWAI-195, owner direction 2026-11-16)

Owner direction 2026-11-16, AWAI-2820: if former execution keys cannot be
restored, rotate them and persist recovery material encrypted in AwaiVol.
Preserve the existing cluster/member identities, enrollment, cursors and guest
disks. Stage authenticated encryption and restore verification before a
quorum-preserving trust update. New credential issuance does not prove old
credential revocation. Keep wrapping keys in the OS credential store; never
put plaintext keys, prompts or transcripts in WebDAV/Git/telemetry.

VM lifecycle controls and the dense Bot/Circle workspace must mount separately
in the desktop entry. Qualify lifecycle UI on a disposable guest first; record
production guest shutdown/drain and Bot work separately. A blank fixture's
QMP stop request is not evidence of a guest acknowledging clean shutdown.

- Awai Otehon OS codename is **Meiji**. Use **Tauri v3** as the desktop entry
  managing Meiji VMs; do not silently select v2. v3 is Alpha at implementation
  time: pin exact published crate versions and keep release qualification open.
- Implement lifecycle policy, resource validation, persistence, inference
  adapters in `.cljc` under `otehon/meiji/src/`; desktop views and the
  local IPC client live in `otehon/shell/src/meiji/` so the existing Nix
  shell source closure remains self-contained.
  Rust is the thin Tauri IPC/process adapter. The Babashka Otehon development
  controller does not establish the ADR 0031 `cljrs` AOT target as completed.
- Soshiki displays Bot observations and controls VM start/stop and vCPU/guest
  RAM allocation. A running hypervisor is not guest health or Bot liveness.
  Missing/stale reports and unmeasured GPU use remain unknown.
- Permit only locally configured VM IDs, signed image digests, executable
  paths, resource ceilings and selected inference providers. No shell or
  arbitrary command/path/endpoint arguments from WebViews. Never adopt or stop
  an unrelated existing VM. Require a stopped VM for resource changes.
- Keep UI/operation approval, Bot executor grants, and VM administration
  distinct. Tauri capabilities do not replace the shared Kotoba external
  operation consent contract. Keep UI/workflows in the local WebView; no BFF.
- Local GPU worker connections (Metal/CUDA/ROCm/Vulkan/DirectML) are explicit
  host inference routes, not evidence of VM GPU passthrough. No remote/CPU
  fallback. Test each actual OS/device/model separately before qualification.
- Owner selected Kapitsa with Qwen3.6-35B-A3B for the Mac route. Pin the
  engine release and model/drafter revisions and verify artifact digests.
  Kapitsa is Apple-Silicon-only; never claim Linux/Windows support for it.
  Force private/local execution, no discovery or model switching, and pass
  API credentials over private files/stdin, never argv or environment.
- Owner clarification (2026-11-16): **do not start Kapitsa on this local owner
  workstation**. Do not run its serve, pull, probe or benchmark commands here.
  The local worker configuration is disabled and its provider was removed.
  A different Awai execution node must be explicitly identified before any
  deployment there. Pure configuration/protocol tests do not launch Kapitsa.
- Owner selected **jacob** as the execution node. Its verified account is
  `node` and it has 16 GiB unified memory; deploy the explicitly pinned
  Qwen3.6-35B-A3B `16gb` variant there, not the 22 GB 4-bit pack. Treat this
  quantization as a separate measured configuration. Keep its worker private
  to jacob and use a strict-host-key SSH forward for the desktop connection.
  No public port, unknown-host-key acceptance, node failover or local engine
  startup is implied by that forward.
- Preserve working disks and AwaiFS/Kotobase state across launcher updates.
  VM snapshots do not undo external operations or prove distributed backups.
  Do not replace or disable live cron, fleet or authentication services when
  testing the desktop entry. Record source/build/hypervisor/guest/GPU/installer
  evidence separately in Linear. Packaging the app does not qualify its worker.

## UI design and writing

Apply [the shared UI rules](docs/design/interface-principles.md) and the
[Awai design system](docs/design/awai-design-system.md) (tokens, components and
shared rules, AWAI-3402) to Awai OS and its bundled apps. Prefer recognizable controls, hierarchy, selection feedback
and concise status labels over explanatory paragraphs. Keep implementation
notes, measurement caveats and design rationale in engineering documentation;
show optional technical facts through named disclosure controls. If an action
needs a paragraph to explain it, simplify the interaction first.

Keep actionable errors, stale/unknown states, destructive consequences and the
canonical operation-consent disclosures visible when relevant. Moving a note
out of the main view never grants capabilities or changes what a metric means.
For every finding-9 disclosure, the recipient is limited to the entity that operates the endpoint processing logic AND decides the purpose of data use (データの利用目的を決める主体); hosting, line, CDN and transport providers that merely carry the request are processors and are never named as the recipient, and a country value stays provisional (marked as such in code) until the operator's registration country is independently confirmed, with `frequency: "one-time"` for each-operation consent as in all precedents (AWAI-3883). Under the Personal Information Protection Act (個人情報保護法), that handling is 委託 (entrustment), confirmed — the former undecided both-constructions position is abolished: 利用目的の特定・通知は第17条・第18条・第21条、安全管理措置は第23条、委託先の監督は第25条、委託は第27条第5項第1号、第三者提供の制限は第27条第1項、外国にある第三者への提供は第28条 (https://laws.e-gov.go.jp/law/415AC0000000057), and a switch to 共同利用 (第27条第5項第3号) is kept only for the case where co-decision of the purpose becomes evident.

Use stable translation keys, complete messages with named placeholders, and
locale-aware formatting. Do not assemble sentences from translated fragments,
hard-code layout widths to Japanese text, or use color/motion as the only
status cue. Check Japanese and English at phone and tablet widths, keyboard
focus and reduced-motion behavior. Imported profile names and user-authored
content are not UI copy and must not be silently translated.

## Shared Agent sessions and peer dialogue

Keep Itonami and Soshiki on the same Agent conversation component and pinned
canonical Itonami session contract. Authoritative messages belong to the Agent's
Kotobase/AwaiFS store; browser navigation, drafts and rendered messages are
transient. Participant views of a peer dialogue resolve the same canonical
session; unrelated scopes stay isolated. Preserve legacy histories until an
explicit migration is qualified.

Show observed processing, residence, source-cron waiting and on-demand support
as separate states. A loaded shared service or a registered profile does not
prove an individual Bot is resident. Use current matched heartbeat evidence;
unknown coverage stays unknown. Keep large catalogs searchable and paged.

Peer output is proposal data, never tool authority. Bind each approved dialogue
to its goal, named participants, source hashes, owning Issue, model and turn
bound. Preserve original cron and the original distributed occurrence claim;
uncertain results do not authorize replay or another cycle. Keep public presence
and progress metadata free of transcripts, private identities and session IDs.

## Landing a change: squash merge (owner decision 2026-11-23)

- 着地は PR 経由の **squash merge** に統一する: `gh pr merge --squash --delete-branch`。merge commit と rebase merge は使わない。
- `main` への直接 push、`gh api .../merges`、ローカルの `git merge` で着地しない。
- `main` にマージできるのは、`awai-vm/osdk-cicscd-toc` と `awai-vm/apk` の両方が、その PR の最新の commit で通ったときだけ (owner decision 2026-12-31, AWAI-5033)。結果が出るまで待つ。gad の CI が回ってこないときは、`awai-repo-ci.mts run --pr <n> --execute --publish` で頼む。
- `gh pr merge --admin` と、API での直接のマージは使わない。使ってよいのは、gad の CI が止まっていて、オーナーがその PR について認めたときだけ。使ったら、理由と、あとで通した検査の結果を Linear に書く。
- **branch は remote にも local にも残さない。** squash merge では local branch が `main` の ancestry に残らないため `git branch -d` は拒否される。`gh pr view <n> --json headRefOid` の値と `git rev-parse <branch>` が一致することを確かめてから `git branch -D` で消す。
- 消す前に必ず `gh pr list --head <branch> --state all` を見る。open の PR がある branch、未マージの branch は消さない。
- 終わりの状態: `git branch -a` に自分の作業 branch が 1 本も無いこと。

## Current release codename — Meiji

Owner decision 2026-11-15: the current Awai OS release codename is **Meiji**.
Manage the product name, version number and release codename separately, following
macOS Tahoe's naming concept. Use `Awai OS Meiji` when a release name is needed.
The source of the current codename is `release.json`; tracking is
[AWAI-2925](https://linear.app/kotobalabs/issue/AWAI-2925).
Future names and any sequence rule require a separate owner decision; do not
infer an era-based sequence or change package versions/runtime architecture IDs
as a side effect of the codename. Record source metadata and deployed UI/image
branding separately.

## Private mail aliases (AWAI-328)

Keep durable principal IDs, verified DID/key bindings, mailbox storage and public
mail addresses separate. For awai.network, issue independent random aliases per
purpose/counterparty, retain the same alias through replies and keep stopped
aliases as permanent tombstones. Do not derive public addresses from profile
names, DIDs or their hashes. Existing bot-* reservations are compatibility data,
not live mailboxes or a grant. Keep the private mapping only in Agent-owned
encrypted Kotobase/AwaiFS; never publish it in fleet artifacts, telemetry or
Linear. Soshiki reads and mutations use fresh canonical broker consent to the
independent owner-authenticated Agent service. Its digest-pinned owner config
must enable identity enrollment for its verified catalog and owner namespace.
CLJC owns principal/profile/DID/epoch binding, structured signature verification,
macOS Keychain custody, recovery and alias policy. Existing MJS is an HTTP/process
transport only; do not reintroduce the removed mail domain implementation there.
Browser/profile/model text cannot create that authority.
Key rotation preserves the principal; replacing a did:key is a new key binding,
not an in-place update to that DID. Address reservation/stop, SMTP routing,
decryption and send grants are separate states and acceptance claims.

For AWAI-2933, the owner service enrolls its verified catalog at startup and
resumes newly registered profiles on reconciliation. Pin the approved Bot ID
allowlist in owner configuration from the digest-verified private manifest;
unsigned reports and request fields cannot widen it. Reuse committed principal
IDs and the existing D7 per-profile/epoch derivation. Scope registration CAS to
`/itonami/identity/v1/`; never reuse occurrence grants or funding keys. Keep the
root secret and recovery credential in owner Keychain items; encrypted seed,
private registry and aliases belong to the owner store. A missing/invalid key
or marker in an initialized namespace is recovery-required, never new identity.
Fixture credential/ledger ports must be explicit and may not be a production
fallback. Native recovery export requires an explicit owner command and a new
target, excludes live credentials, and produces a separate private owner key;
never expose that operation through the browser API. Preserve previous roots,
histories, service configs and recovery evidence. Same-UID host compromise,
independent hardware recovery, portable key import and distributed alias writes
require their own qualification; a local/keychain test does not prove them.

### Meiji recovered production execution (AWAI-2820)

Keep the recovered ledger, original cron phase, node identities and read-only
history disks intact. The recovered owner-side coordinator only wakes the
original ledger schedule; computation runs on enrolled Meiji guests. Do not
describe this as autonomous guest scheduling or fleet-wide liveness. Routine
recording uses its read-only etcd identity; root credentials are maintenance only.
The jacob Kapitsa public-result reviewer is a separate scoped service, not an
expansion of deterministic physics Bot grants. Model text is an artifact, never
a command or capability. Unknown HTTP outcomes stay held. A known pre-HTTP
failure may resume only its original owner/input using explicit reviewed
evidence and a one-time CAS recovery marker; never reset the claim to retry.
Persist model counters with their exact run binding; missing counters remain
unknown. Show output-limited or unqualified review text as a draft. Stale
observations must not imply current execution. Keep private custody backups
encrypted in AwaiVol; a Keychain-dependent decrypt check is not independent
disaster recovery.
