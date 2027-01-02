# Fleet and bootloader operations as OSDK actions

`ontology.mts` defines the `awai-7735hs-fleet` ontology with `@osdk/maker`: fleet units, EFI artifacts and their signing ledger, factory images, fleet operations with guarded state transitions, install steps and boot observations. `fleet-ops.mts` is its executor. Every change it makes goes through one of the ontology's actions.

```bash
pnpm install
pnpm compile                      # ontology.mts -> ontology.json
export ONTOLOGY_OSDK_MODE=off
pnpm test
```

## Device operations only through Actions and Functions (codex:device-ops-ontology)

Owner directive 2026-12-19: device debug steps, commands and operations run only through Ontology SDK Actions and Functions. The canonical rule is `com-junkawasaki/west-manifest` `docs/process-cycle/ontology/device-operations-policy.mts`. `device-ops-ontology.mts` (`awai-device-ops`) holds `Device`, `ControlPath`, `HumanStep` and `DeviceActionRun`; `device-ops.mts` is its executor.

```bash
node device-ops.mts seed                                           # device-ops.json facts (serial as sha256 only)
node device-ops.mts function control-paths-available --device 7735hs-609cbf
node device-ops.mts validate --action relocate-userdata --device 7735hs-609cbf --issue AWAI-4332   # VALIDATE_ONLY
node device-ops.mts execute --run RUN_ID --receipt DIGEST --approval REF --gate PATH/gate.mts         # VALIDATE_AND_EXECUTE
node device-ops.mts human-next --run RUN_ID                         # the one step to tell the owner, or the signal awaited
```

- Actions: `arm-pxe-relocate`, `disarm-pxe`, `reboot-device`, `relocate-userdata`, `readback-device`, `trigger-ota-check`, `adb-connect`. Validation checks a fresh (30 min) readback, `update_engine` idle where it matters, the OTA window for `trigger-ota-check`, and a confirmed control path. Execute needs the receipt digest of the validate run; any change of facts or plan needs a new validate run.
- An Action that removes the agent's last control path (for example the Ethernet plug of `relocate-userdata`, which stops Wireless debugging on a user build) carries the `HumanStep` that restores it; without one it is refused.
- `arm-pxe-install`, `arm-pxe-relocate` and `disarm-pxe` in `fleet-ops.mts run` now need `--device-action-run` naming a `DeviceActionRun` admitted for exactly that operation (`DEVICE_ACTION_REQUIRED` otherwise).
- `human-next` shows one step at a time. A step completes only on its own signal observed after it was shown: `dhcp-lease` (fleet dnsmasq lease, read only), `fleet-server-event` (events.jsonl, by event time), `adb-mdns` (the adb-tls service whose serial hashes to the device's `serialSha256`). For the relocate, the cable stays in until the fleet server reports `done`; the TFTP load is not a completion signal.
- Functions: `device-state`, `control-paths-available`, `fleet-server-events`, `ship-os-assess`.
- `readback-device` reads the build, slot, verified boot state, user 0 state, the block device behind `by-name/userdata` and `df -k /data`. The shell cannot read a partition's start and size on a user build (`/sys/block` and `/proc/partitions` are denied), so the p13 range comes from the fleet server's `userdata-relocated-<last LBA>` event and the grown `/data` size. It also records `otaWindow`, computed dynamically as ±1 hour around the live periodic `UpdatesCheckWorker` job's `earliest` run time from `updater-jobs` when unlocked (`source: "dynamic:updater-jobs"`), falling back fail-closed to the static 23:20–01:20 UTC window (`source: "static-fallback"`) when `updater-jobs` is unavailable, empty, or locked.
- `uninstall-updater-update` removes a `/data/app` overlay for `org.lineageos.updater` via `pm uninstall-system-updates`. On Android 17 it tolerates a non-zero `pm` exit only when post-state verification (retried once after 1.5 s) proves the APK is clean on `/system_ext`, `/system`, or `/product` with `versionCode > 0` and consistent signer certificate (`toleratedNonZeroExit: true`).
- `uninstall-legacy-osdk-app` removes only the 4 owner-approved legacy `/data/app` `*.osdk` packages (`network.awai.gaka.osdk`, `network.awai.murakumo.osdk`, `network.itonami.app.osdk`, `network.itonami.dougaka.osdk`, `orca:item:1473#e25388`). It requires `requiresOwner: true` with matching `--approval <ref>`, fails closed on any non-allowlisted package or non-`/data/app/` path, and verifies absence after uninstall.
- `update_engine` has no shell-readable status on a user build. `sys.awai.update_engine.status` is used when the Updater publishes it. Otherwise the status is derived and `updateEngineSource` says so (`indirect:...`). It is `UPDATE_STATUS_IDLE` only when the Updater runs no foreground service and has posted no notification other than its "new updates" notice. Its screen alone starts UpdaterService outside the foreground, which does not count. Download, install and "restart to finish" each post a notification. Anything else is `unknown`, and Actions that need an idle update_engine fail closed.
- `trigger-ota-check` force-runs the Updater's own periodic `UpdatesCheckWorker` job once, as a hand-started run (`cmd jobscheduler run -f`). Download, install and restart then follow the same unattended path as the daily run. The job id comes from WorkManager's diagnostics broadcast. Exactly one enqueued periodic check job must exist, otherwise the action is refused, and the follow-up work is never forced. The action needs user 0 `RUNNING_UNLOCKED`, because the Updater keeps its schedule in credential-encrypted storage and has no job before the first unlock after a boot.
  On 138 (2026-12-19) WorkManager answered the forced run with "Delaying execution ... before schedule": a periodic work is not run before its schedule, so the action now reads the WorkManager log after the run and fails in that case.
- `updater-install --expect-bytes N` is a hand-started install through the Updater's own screen. It wakes the screen and is refused while the keyguard shows. It opens `UpdatesActivity`, presses **Check for updates**, opens **See N more** and opens every row. For each row it reads the shown size ("Update size: 1.3 GB", formatShortFileSize) and opens the row's overflow menu only to read where the row comes from: a feed offer lists **View on … Downloads**, a local import lists **Delete**. BACK closes the menu. It installs only when exactly one row is a feed offer whose shown size fits `N` within the displayed precision. Otherwise it fails closed with the screen texts. Then it presses the Updater's **OK**, waits for "Update pending reboot" and presses the Updater's **Reboot**. It matches the Updater's English and Japanese strings and never presses Delete, Cancel, Pause or a menu item. It fails on an install or check error and stops after 24 taps. It needs user 0 unlocked, an idle update_engine and the OTA window, and plans the Wireless debugging step for after the restart. `updater-jobs` also reports each Updater job's earliest run time. Function `updater-ui` reads a redacted summary of the current Updater screen nodes, rows and next UI decision (failing closed under ADR-0093 if Agent access / pairing markers are visible). Action `updater-reboot` taps the Updater's own **Reboot** button only when the screen explicitly reports pending reboot with an enabled **Reboot** button (tolerating `adb` dropping mid-tap as the device restarts; accepts `updateEngine: "any"` for user-build `indirect:updater-notifications=1` states).

- Comet Q (`comet.mts`, GL-RMQ1 at `glkvm.local`, wired to `7735hs-609cbf`): keyboard reliable, mouse `usb_touch` with an offset (never used), ATX not wired. Backend: `kvm-pilot-keychain.py` (Keychain credentials, no 1Password, no MCP HID gate; output with credential-shaped text is withheld). Functions `comet-info` (kvmd hid / atx events; records the `comet-hid` observation) and `comet-snapshot`; Actions `comet-wake`, `comet-key`, `comet-type`, validated for target, procedure and allowlist (`COMET_PROCEDURES`), each with a snapshot before and after in its receipt (recorded as unavailable when the GL encoder gives no frame, for example while the display sleeps).
- Procedures built from those Actions: `unlock-device` (wake, Space, the test PIN by `TestCredential` reference `7735hs-609cbf.test-pin`, Enter; one PIN attempt; completion `user-state` = `RUNNING_UNLOCKED` over Wi-Fi adb) and `enable-wireless-debugging` (does nothing when adb mDNS already lists the serial and only runs `adb-connect`; otherwise wakes and asks for keyboard navigation under the procedure). Functions `user-state` (`dumpsys user`) and `adb-mdns` (endpoint for the serial, compared by SHA-256). Function `boot-reports` lists the newest reports the unit sent to the feed Worker's `POST /v1/report` (`BOOT_REPORTS` KV, `boot/<unit>/<receivedAt>`, read with `wrangler kv key list/get --remote`; `--limit N`, default 5). A report is an unauthenticated claim of the unit, read after an unattended restart before adb is back (AWAI-4332).
- `unlock-device` prefers the adb control path whenever Wi-Fi or wired adb is confirmed (`--via adb|comet` overrides): Function `window-state` (`dumpsys window`) must show the keyguard, then child Actions `adb-key` `KEYCODE_WAKEUP` (the PIN is not sent unless the screen is then on with the keyguard showing), `adb-key` `KEYCODE_MENU`, `adb-type` with the `TestCredential` reference, `adb-key` `KEYCODE_ENTER`. `adb-key` accepts only the keycodes in `ADB_PROCEDURES`; `adb-type` accepts only a credential reference (no free text), and each records `window-state` before and after.
- Function `agent-access-state` reads `network.awai.agentaccess` package/component/permission/Settings-tile state, `adb_wifi_enabled`, `LeaseOverlayService`, and mDNS connect/pairing presence (matched by `serialSha256` only). Function `agent-access-diagnostics` returns ADR-0093-redacted `AwaiAgentAccess` / `AwaiAgentLease` / `AdbDebuggingManager` / `AdbService` / `AndroidRuntime:E` logcat lines (6-digit codes, IPv4 addresses, non-zero ports, hex digests and long tokens redacted). Action `verify-agent-access-pairing` (AWAI-4349, item 1328) opens `AgentAccessActivity` twice while unlocked and `update_engine` is idle, verifies UI and mDNS state with strict ADR-0093 redaction (no pairing code, code hash, IP, port or serial recorded), closes cleanly and returns Home; it never taps **Turn on** or **Turn off and forget agents** because both revoke `wifi-adb` (immediately or on 30-minute `AgentLease` expiry).
- Action `adb-pair-from-comet` (AWAI-4349) captures ephemeral Comet Q frames into a temp directory deleted in `finally`, reads any 6-digit pairing code in memory only via macOS Vision OCR, pairs via stdin-only `adb pair`, checks `_adb-tls-connect` mDNS, and records zero literal codes, code hashes, IPs, ports, serials or screenshots (`AWAI_ADB` overrides the `adb` binary path).
- Function `screen-nav-state` (AWAI-4477) reads `ScreenNavigationService` accessibility enablement/binding/capabilities, an ADR-0093-safe hierarchy summary (node count, clickable count, unique package names only; redacts completely on Agent access / pairing screens), and `RECORD_AUDIO`, `POST_NOTIFICATIONS`, and `SYSTEM_ALERT_WINDOW` permission/app-op state for `network.itonami.app` and `network.awai.agentaccess`.
- Action `verify-agent-access-lease-window` (AWAI-4349 / AWAI-4477, items 1328 & 1317) is owner-approval-gated (`requiresOwner: true`; requires `--allow-lease-window true` and matching `--approval <ref>` on both validate and execute). It taps **Turn on** once, records only ADR-0093-redacted flags (`codeShown`, `digitCount`, `pairEndpointPresent`, `mdnsPairingPresent`), checks Layer B `LeaseOverlayService` bar/notification on Home, optionally stops/revokes the lease (`--stop-after-verify true`, default), records `wifi-adb` unavailable when revoked, and carries a `HumanStep` to restore `wifi-adb` locally without logging any pairing code.
- Comet keys and text are sent only after a live frame (`comet-key` / `comet-type` / `adb-pair-from-comet` fail with nothing sent when the before-snapshot has no frame; only `comet-wake` may be sent blind). `comet-snapshot` goes through the launcher's read-only `warm-snapshot` mode, which holds a kvmd stream client open while the frame is read so GL's on-demand encoder is running; a missing HDMI signal is reported as the reason. When GL encodes H.264 at the target's resolution (1920x1080 on the 7735HS, kvm_pilot #107) the JPEG snapshot fails with `SnapshotFormatError`, and when an H.264/WebRTC client holds GL-RMQ1's RV1126-H264 encoder `/api/streamer/snapshot` returns HTTP 503 `UnavailableError`; in both cases the Function falls back to the launcher's read-only `h264-snapshot` mode: kvmd's `/api/media/ws` H.264 from the first key frame with its SPS, decoded to one JPEG by ffmpeg on the Mac. No HID input is sent and no Comet setting changes.

## OSDK coverage (item 1336, codex:osdk-coverage)

`osdk-coverage.mts` is a read-only Function that measures, per area, how much of Awai OS development is
reachable solely through an OSDK Action or Function. It reads the source tree and runs nothing.

```sh
node maturity.mts osdk-coverage                    # per-area numbers
node maturity.mts osdk-coverage --items            # and every uncovered path with the reason
node maturity.mts osdk-coverage --objects          # OsdkCoverageArea / OsdkCoverageItem objects
node maturity.mts osdk-coverage --check osdk-coverage-baseline.json
```

- Denominators. `script-wrapping`: every operation script under `android/` (each `.sh`, a `.py` with a
  `__main__` block, a `.mjs` that reads `process.argv`; tests and libraries excluded). `decisions-gates`:
  every `.awai/ci.json` step and `.github/workflows` run command, and scripts named as gates. `signing`,
  `ota-publish`, `device-ops` and `build-rc`: operation scripts and the command lines in shell code blocks
  of `android/**/*.md` and `docs/**/*runbook*.md`, each in one area (`AREA_BASIS` has the exact rule).
- Covered. A script counts when an Action module (an osdk `.mts` with `VALIDATE_ONLY`, or one it imports)
  names it and no doc block, CI step, workflow or non-test program outside osdk/ invokes it directly; a
  script called only by covered scripts counts as part of their Action. A runbook or CI command counts when
  it enters through an osdk program, an osdk package script or the osdk workdir.
- CI. The `osdk-coverage` step of `.awai/ci.json` fails when any area falls below
  `osdk-coverage-baseline.json`, and holds an area at 0.95 once its baseline reaches it. Setting
  `enforceTarget: true` holds every area at 0.95. After covering more, raise the baseline with
  `--write-baseline osdk-coverage-baseline.json`; it keeps `enforceTarget`.

## Build and RC Actions (build-ops.mts)

`build-ops.mts` (ontology `awai-build-ops`, `build-ops-ontology.mts`; scope codex:osdk-build, item 1336) is the
only way to run the build and RC path: source staging and patching, the Soong build on gad (agent workspaces or
the Extreme scratch mounts `/mnt/awai-*`), the RC target-files derivation, `add_img_to_target_files`, disk and
factory image composition, QEMU / Cuttlefish boot checks, installer UKI and USB builds, and the device-file
generators. Every Action is VALIDATE_ONLY first (a `BuildActionRun` with a receipt digest over the action, the run,
the parameters, the implementation digests and the policy version), then VALIDATE_AND_EXECUTE with that receipt
within 30 minutes and an approval reference; the run ends with an evidence SHA-256.

```sh
node build-ops.mts actions                                   # the Actions, their parameters and what each replaces
node build-ops.mts validate --action stage-target-files --param previousTargetFiles=/home/gad/github/workspaces/... \
  --param previousSha256=... --param tree=/home/gad/github/workspaces/.../rc-tree --param incremental=1796450141 \
  --param replacements='[{"entry":"PRODUCT/app/X/X.apk","source":"/home/gad/github/workspaces/.../X.apk","sha256":"..."}]'
node build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
node build-ops.mts function coverage                         # before/after of every .py / .sh under pc-ab-device
```

- Implementations. A hosted Action (`source-build`, `stage-build-candidate`, `stage-target-files`,
  `add-img-to-target-files`, `cuttlefish-dev-image` (test keys only, for virtual devices), `cuttlefish-boot-check`, `rebuild-uki`, `build-installer-usb`) sends a fixed Python
  step, and for repo code a `git archive` of a pinned 40-character `repoRev` checked by SHA-256, to the build host
  through fleet-ops' `HOSTED_PROGRAM` (transient systemd unit, no shell). A fleet Action (`make-tf-disk`,
  `compose-rc-factory`, `qemu-boot-check`, `installer-vm-check`, `apply-source-patches`, ...) plans and runs the
  fleet-ops kind of the same name. A local Action (`gen-device-json`, `gen-installer-autorun`, `gen-efi-profile`,
  `axml-home-priority`, `pc-firmware-prepare`) runs one repo script with `python3 -I` and validated arguments.
- Recipes (`build-recipes.mts`) are the README command blocks of the build area as Actions and Functions:
  app builders (Store / Home builds are the `sign-publish.mts` spec `store.build`), Lineage source sync, the EFI
  pieces, the Awai VM launcher, `awai-pc-install` on an image file; a signing argument is refused. Each is a fixed list of argv steps with `{param}` values and an `args` JSON array of plain
  arguments, run in order without a shell; the receipt binds the steps and the SHA-256 of every repo file they
  name. `function run-tests --param suite=NAME` runs one named test suite (`pc-ab-device`, `installer`,
  `provider-host`, `android-domain`, ...).
- Function `compare-pc-source` (AWAI-4863) compares the shared PC source tree with the pinned revisions plus the
  patches in [`../../manifest/pc-source-record.json`](../../manifest/README.md#changes-on-top-of-the-pins-awai-4863).
  With `product`, `lowerLayers`, `binds` and `hide` it compares what a build with these parameters would read with
  [`source-record-<target>.json`](../../manifest/README.md#the-source-of-one-product-awai-4866). `source-build-overlay`
  runs it first and stops at any difference.
- `source-build-overlay` gives way before other services on the shared host ([`build-guard.mts`](build-guard.mts), AWAI-4889).
  It starts only with 60 GiB of memory and 12 GiB of swap free and no other image build running. With
  `waitMinutes` (up to 120) it waits for that after the comparison of the source, reading the host every 3 seconds, and
  the result has `waitedSeconds`. `reuseAnalysis=true` is for a build over a finished output that keeps Soong's analysis, such as one
  with two APKs signed again (`app-layer`): its unit gets 24 GiB, so it starts with 44 GiB free, and it stops if Soong starts an analysis. Otherwise the unit may use 40 GiB
  and 4 GiB of swap. Below 16 GiB of memory or 8 GiB of swap on the host it asks siso to save the finished steps and stops;
  after 4 minutes, or 4 minutes after a failed step, it kills the rest. The result has the peak memory and swap, and
  `highmemJobs` says how many memory-heavy steps may run at once. The heap of Soong's analysis is limited to 30 GiB (AWAI-4902):
  Soong starts it with an empty environment, so a source without the edit that passes the limit on gets the edited file bound
  over the original, in the private view of this build only. The result says which. `targets=nothing` runs the analysis alone. To go on, name the `upper` of the stopped run first in `lowerLayers`.
- `build-installer-usb` checks that every on-device installer file (`INSTALLER_PAYLOAD`: `start.sh`, `gui.py`,
  `core.py`, ...) is in the shipped tree and records its SHA-256; the unit runs them from the medium.
- Refused: any parameter that names key material (`op://`, `.pk8`, keystores) or a block device, an Updater feed
  outside `https://ota.awai.network/v1/pc/pilot/`, an unknown parameter, `..` in a path, and an execute whose
  receipt is stale (parameters, script or pinned tree changed) or older than 30 minutes. Nothing here signs,
  publishes or touches a device: signing stays with the delegated signer (ledger, STOP file and limits
  unchanged), device operations with `device-ops.mts`.
- `build-scripts.json` classifies every `.py` / `.sh` under `android/desktop/pc-ab-device` (action, function,
  fleet operation, shipped helper, on-device payload, generated, test, retired, other scope) with how it was reached
  before 2026-12-19; `build-ops.test.mts` fails when a new script is not listed or a doc runs a wrapped script
  directly. `kvm/con.py` is retired (removed).
- History: `--history DIR` or `AWAI_BUILD_HISTORY`; fleet Actions also need `AWAI_FLEET_HISTORY`.

### Does an app really work: `cuttlefish-app-check` (AWAI-4687)

One Action checks every app that has an APK, on a throwaway Cuttlefish device. Per app it installs the APK named by its
SHA-256, starts it, does the steps of `app-check-plan.json`, stops it by force directly after the last step, starts it
again and looks for what was saved. It also records crashes, open connections, looked-up hosts and traffic of the app.
The result is `results.json` in the evidence folder: `complete` only with steps done, data found and no `problems`.

- An app's failure never fails the run; it is written down as that app's result.
- `network: "none"` in the plan means the app must not connect to anything during these steps. `packetsLeft` counts its packets
  that leave the device; the byte counters also hold loopback, where WebView's form service is answered by a closed port.
- An APK without x86_64 code cannot run there; its result says `no-x86-64-code`.
- `maturity.json` on awai.network reads the committed `docs/evidence/awai-4687-app-check/results.json`.
- An entry with `web` and `id` is a page instead of an APK. `web-check-shell/` (built by its `build.mts`, pinned by SHA-256)
  opens the address in the device's WebView. The result says whether it loads without an error, what the first screen
  offers to use, and which hosts it asks. Problems: `page-did-not-load`, `first-screen-empty`, `still-loading` (the page still says so 25 s
  after it finished), `nothing-to-use` (no field
  and no button), `page-errors`, `undeclared-hosts`. Steps and the forced stop work as for an app.
- `over` lists earlier builds that are installed and used first, for example the published build or the old package of a
  handover. `carried` is the entry saved there; if the new build does not show it, the problem is `data-lost-on-update`.
- Hozon and Drive hold a person's files. `android/next-catalog.mts` refuses a new APK of either one unless `--checked results.json`
  shows that this very APK was installed over the published build and the files were found again (AWAI-4697). For Hozon that
  is needed twice: over the published Hozon and over the published Drive (its old ID). The entries of the plan are
  `network.awai.hozon/over-published`, `…/from-old-id`, `…/from-old-id-through-published` and `…/over-published-700ms`.
  An OS image asks for the same: `stage-target-files` takes these results as `updateChecks`.
- `netLog: true` turns on WebView's own network log for the app. `webLog` has one record per start: every request with its
  address, the servers looked up, and `typedSent`, the typed texts found in the bytes sent (plain, UTF-16 or base64). No log: `no-web-log`.
- `network.otherHosts` lists what everybody else on the device connected to in the same time, for example the system.
- `open` starts the app with a web address, as a link from another app does. `screenLock: true` sets a screen lock for that app.
- `into` names the field a text goes into. `beside` names a button in the same row: an older WebView gives the field no label, and then the
  field left of that button is taken.
- Each run has its device for itself (`cuttlefish-own.mts`, AWAI-5076). It takes a lock for its number, keeps the sockets of the device in
  its own folder and at the end stops only what it started. A number that another run or another session uses is refused. gad has taps
  for the numbers 1 to 10.
- `filler` names a service of an app in `over` that fills in forms, and sets it for that app. `fill-check-service/` (built by its
  `build.mts`) fills forms with made-up values; the result's `filler` lists what WebView told it about each field.
- **Home contacts nobody (AWAI-4999).** `home-check-plan.json` (`network.awai.home/contacts-nobody`) opens Home, types a question, sends it to
  the Manimani on the device, leaves Home and starts it again. A single packet that leaves the device is `unexpected-network`.
  - When it runs: for every new AwaiHome.apk before it goes into an image. `stage-target-files` refuses an AwaiHome.apk without this
    result in `updateChecks`. Home 26 is excepted by its SHA-256, because it was in images before the check existed.
  - To run it for a new build, put its SHA-256 into a copy of that plan. The Murakumo and Itonami in `over` have to be signed with
    the publishers that this Home accepts.
  - The app locks `lock-7735hs.json` and `lock-vm-arm64.json` ask for the same: the gate `webview-privacy` fails on a pull request that
    puts a new Home there without its `results.json` as `docs/evidence/home-contacts-nobody/<SHA-256>.json`.
  - On each pull request, `packages/awai-webview-privacy/test/form-service-off.test.mts` checks the source: no app in this repository
    creates a WebView before the rule that turns the form service off.

### Does an app's data come back: `cuttlefish-storage-check` (AWAI-4117)

One Action checks that Memo keeps its notes in the storage host of Awai Drive. It takes two runs on two throwaway
Cuttlefish devices and four APKs named by their SHA-256: Drive, Memo and a probe app signed with one test key, and the
same probe signed with another key (`tauri/test/host-probe/build.mts` in network-awai/app-hozon makes them).

- `role: "write"`: save a note, kill every process with SIGKILL, read the note again. The probe apps try to reach it.
  Then a backup is made, and an older volume, an older copy of all of Drive and changed blocks must each be refused.
- `role: "restore"`: on an empty device, a changed backup, a mistyped key and somebody else's key must be refused.
  The right key brings the note back, and Memo goes on saving.
- `carry` is a directory on the host that holds the backup and its key between the runs. The notes and the key are made
  up. The key is removed from the evidence. Delete `carry` afterwards.
- `role: "sync-write"` and `role: "sync-restore"`: the same two devices, but the content goes through yataverse.com, with no
  file carried by hand. `serverVersion` names a Worker version at 0 percent whose allow list has one made-up account.
  `carry` holds the key of that account and three signed plan events. The device reaches the server only through a relay in the step, which
  can cut a connection, lose an answer, leave out a block or change one. An account works for one pair of runs. To use it
  again, make a new one: the server keeps what it was sent.
- `role: "bot"`: one device, Drive and Itonami. The pause button of a bot's timer is pressed without Drive, then with it. After
  a kill and after a reboot of the device the timer must be as it was left, and Drive must hold nothing readable.
- Every check is one entry in `results.json`; one that fails makes the run fail.

## Gates: every check through one Action (item 1336, decisions-gates)

`gates.mts` holds every CI gate, verifier and audit program as a gate with a fixed program list.
`.awai/ci.json` steps and the GitHub workflows call `node gates.mts ci <gate>`; runbooks call a verifier
with `plan`, then `run` with the receipt digest `plan` printed:

```sh
node gates.mts list
node gates.mts plan verify-pc-image -- /absolute/path/candidate.iso         # VALIDATE_ONLY: argv and program digests
node gates.mts run verify-pc-image --receipt <receiptDigest> -- /absolute/path/candidate.iso   # VALIDATE_AND_EXECUTE
node gates.mts ci bengoshi                                                  # both phases, fixed gates only
```

- No shell: each step runs with execFile semantics. A verifier passes its own arguments after `--`;
  a `ci` gate takes none, and named parameters must match the gate's pattern.
- The receipt binds the gate, the resolved argv and the SHA-256 of each program, so a changed program
  or other arguments need a new `plan`. Receipts go to stderr (`--ledger FILE` appends them as JSONL).
- Payload gates (`persistence-*-initrd`) are programs that run inside a device initrd. The host never
  runs them; `plan` reports their digests for the image that carries them.
- `runsOn` says where a gate can run. Gates for a Nix, KVM or Android SDK host run on demand there;
  GitHub Actions is disabled for this repository, so the workflows only record the same gate calls.

## Host operations (host-ops.mts, item 1336, script-wrapping)

`host-ops.mts` reaches the operator programs of the persistence and PXE install route
(`android/desktop/persistence`), the LAN netboot, and a few repository and SDK tools that no other
module owns, with the same engine as `gates.mts`: `plan <op> -- <program arguments>` (VALIDATE_ONLY,
receipt over the argv and the program digests), then `run <op> --receipt <digest> -- <same arguments>`.
`list` shows each operation, whether it is an action or a read-only verifier, and where it runs. The
initrd programs (`netboot/init.sh`, `init-install.sh`, `stream-boot-log.sh`) are payload operations:
the host never runs them, and `plan` reports their digests.

## How a change is made

1. `fleet-ops.mts` checks the action locally: primary keys, argument patterns, the operation state machine (`planned → admitted → running → done|failed`, `refused`), sequence numbers.
2. It appends the action to the local journal (`--history DIR` or `AWAI_FLEET_HISTORY`). The journal is authoritative, as in the bot-execution gate.
3. When `YATAVERSE_OSDK_URL` is set, it applies the same action to the Yataverse loopback OSDK server with the official `@osdk/client` (`osdk-client.mts`, a copy of the shared bot-execution client: loopback only, token from the environment or the Keychain). The server applies the same validation rules. A rejection makes the exit code 4 and is never written back into the journal.

`run` executes a planned operation:

- It asks the bot-execution gate for an admission (`--gate PATH/gate.mts` or `AWAI_FLEET_GATE`). The actor is the worker `fleet-ops`, the authority basis is the `--approval` reference, and the target is the local journal, because the gate judges local folders.
- It moves the operation to `admitted` with the gate admission and the approval reference, then to `running`.
- It runs a fixed Python program on the factory host over ssh (`AWAI_FLEET_HOST`, default `gad`), with arguments validated on both sides. No shell script is involved.
- It finishes in `done` or `failed`, with the SHA-256 of the evidence and the gate receipt.
- A gate refusal moves the operation to `refused` before anything touches the host.

| kind | what runs on the factory host |
| --- | --- |
| `arm-pxe-install` | rewrites the unit's existing PXE hosts line to `<mac>,set:installrc,<address>`, keeps a `.bak-*` copy, sends SIGHUP to the fleet dnsmasq (found by its exact command line) |
| `disarm-pxe` | the same line becomes `<mac>,ignore` |
| `approve-wipe` | adds a wipe approval only when the fleet server's own probe of the unit read exactly the given disk GUID |
| `sync-install-steps` | read only: copies the unit's fleet-server events as `FleetInstallStep` rows, once each |
| `vm-boot-test` | copies the raw image, puts the VM-signed `--artifact` on the copy's ESP, boots it under OVMF (Secure Boot, VM-only PK/KEK) and a fresh swtpm once per word of `sequence` (`disk`, `pxe`, `android`, or `swap`, which places `swapArtifact` instead), removes the copy, and records one `BootObservation` per boot, including `returnedToFirmware` and `gblStarts`. With `targetFiles`, `targetSha256`, `vbmeta` and `vbmetaSha256` it first writes that build onto both slots of the copy. An `android` boot puts a virtio GPU at the 7735HS iGPU PCI path, so the vendor graphics HALs start as on the unit. It passes only when guest memory shows init processing `sys.boot_completed=1`, and it records `bootCompleted`, `bootSeconds`, `bootFailure` and `targetFilesSha256` (AWAI-4332) |
| `gbl-build` | as user gad: unpacks the `android/desktop/mainline-generic/efi` tree of `efiRev` (sent by `git archive`), stages it into the pinned GBL with `stage_pinned_gbl.py` (with `profile` and `profileSha256` for a product backend), runs `check_host.py` and the bazel product build, stores the EFI under its SHA-256 and records the `EfiArtifact`. `arch=arm64` builds the loader of the arm64 VM instead. `testAvbKey` (a file on gad, as `avbtool extract_public_key` writes it) stands in for the release AVB key, so that a VM can boot an image with evaluation keys; the artifact's source reference names it, and `sign-efi.py` refuses to give such a loader the product signature |
| `vm-sign` | signs the `--artifact` EFI with the VM-only db key (`sbsign`, `sbverify`) into the new artifact `as`, recorded with signer key `vm-only` |
| `vm-uefi-keys-test` | OVMF boots of UEFI key UKIs from a USB stick, each checked against an expected verdict (`runs`: printed `AWAI_UEFI done`; `refused`; `starts`). `scenario=enroll` (`uki`, optional `signed`): empty store, enroll, the same UKI refused, the signed EFI starts. `scenario=append` (`dbUki`, `dbxUki`, `v2`, `v1`): product PK/KEK/db v1 plus a VM-only db key that signs the two UKIs; v2 refused, db append, v2 and v1 start, dbx append, v1 refused, v2 starts. Replaces `uefi-keys/vm-enroll.sh` and `vm-append.sh` (AWAI-4375) |
| `vm-live-iso-check` | the Live ISO netboot path under KVM: `dir` (`kernel`, `initrd`, `live.iso`, `cmdline.txt`), `gpu` (`std` or `virgl`); the ISO over read-only NBD `awai2992`, trade-in mode lifted and the host adb key written over the serial console (VM only), then adb `id`, build props and a screenshot. Refuses while its ports are in use and stops only its own qemu and qemu-nbd (pid files). Replaces `vm-boot-check/bm-boot-check.sh` (AWAI-4376) |
| `vm-misc-recovery-test` | builds a product VM disk from the factory set (defaults: the AWAI-4308 inputs of 2026-12-06, each overridable) and checks: normal boot; BCB `boot-recovery` refused by GBL (`SecurityViolation`); the VM-only misc Recovery clears the BCB and keeps `userdata`; normal boot again. Refuses below `minFreeGb` (20) free; removes the disk copy. Replaces `lab/misc-recovery/vm-repro.sh` (AWAI-4376) |
| `vm-installer-test` | the USB installer `iso` under KVM/OVMF with a blank 128 GiB NVMe and a used 8 GiB NVMe that must stay unchanged; `installerRev` sends that commit's `installer/` tree (`git archive`); `actions` are `qmp.py` tokens (`wait:`, `shot:`, `key:`, `type:`, `move:`, `click:`); `size` (`1280x720`), `overlay=yes` rebuilds the ISO with that tree's overlay (needs xorriso), `compare=yes` runs `cmp.py` on the written disk. Replaces `installer/tests/vm/mkiso.sh` and `runvm.sh` (AWAI-4376) |
| `build-derived-images` | mounts pinned erofs `system.img`/`vendor.img` read-only (`base`, `apks`, optional `out`), adds AwaiHome and AwaiStore under `/system/product/app` with `security.selinux` xattrs, appends `vendor.hwc.drm.primary_display=DP-1`, rebuilds erofs images with base UUIDs, diffs trees and records SHA-256s. Replaces `derived-image/build-images.sh` (AWAI-4377) |
| `compose-rc-factory` | pinned historical `1796450117` (AWAI-4316) Action: composes `Awai-7735HS-1796450117-Factory-RC.raw` and `.raw.zst` from pinned V4 + recovery inputs and an independently signed `gbl` (`gblSha256`, optional `v4`, `rec`, `out`, `minFreeGb=40`), reads back every partition SHA-256 and checks the GPT disk GUID. Superseded for RC 147/148+ by `compose-fleet-factory` (while `assets-1796450117/{metadata,userdata}-factory.raw.zst` remain the shared immutable empty factory partition templates). Replaces `compose-rc-factory.sh` (AWAI-4377) |
| `compose-fleet-factory` | dynamic RC 147/148+ factory composition Action (`#1408`): accepts `--param build=<id>` (e.g. `1796450148`), `--param targetFiles=...`, `--param vbmeta=...`, `--param gbl=...` alongside the immutable V4 base and `assets-1796450117/{metadata,userdata}-factory.raw.zst` templates, verifies pins and disk GUID, and writes `composition-summary.json` (AWAI-4683) |
| `make-tf-disk` | assembles and reads back a disk image from `targetFiles` and `stockDisk` (optional `output`, `androidRoot`, `androidHostOut`, `targetFilesSha256`, `stockDiskSha256`, `protectedPc=yes` with product EFI & boot-state seed pins) via `make-tf-disk.py`, recording partition and image SHA-256s. Replaces `make-tf-disk.sh` (AWAI-4377) |
| `build-uefi-keys-uki` | `mode=enroll` (`keysDir`) or `mode=append` (`dbNeedle`/`dbAuth`, `dbxNeedle`/`dbxAuth`), optional `base`, `out`, `serial=yes`: compiles `efivar-write.c` statically, packs the initrd with `SHA256SUMS` and attaches `.initrd` via `objcopy`. Outputs an unsigned UKI and SHA-256; never signs. Replaces `uefi-keys/build-{append,enroll}-uki.sh` (AWAI-4377) |
| `build-misc-recovery` | builds the unsigned misc-only Recovery UKI and UEFI El Torito ISO from `ramBase`, `baseEfi`, `espTemplate` (optional `out`) using `rebuild-uki.py`, `mcopy` and `xorriso`, returning both SHA-256s; signs nothing. Replaces `lab/misc-recovery/build.sh` (AWAI-4377) |
| `stage-brave-apk` | verifies the pinned LineageOS Mainline Generic revision (`lineageRoot`), verifies the signed Brave x86_64 `apk` (`buildTools`: SHA-256, `apksigner`, `aapt2`, `zipalign`), stages `vendor/awai/brave-dev` atomically and applies `product.patch`. Replaces `mainline-generic/brave/stage.sh` (AWAI-4377) |
| `stage-setupwizard-apk` | verifies a signed `LineageSetupWizard` `apk` (`apkSha256`, platform key, package name, `FactoryResetReceiver`) with `toolsBin`, replaces the directory in `targetFilesDir` without writing through hard links, updates `META/apkcerts.txt` to `PRESIGNED` and records SHA-256s. Replaces `mainline-generic/stage-setupwizard.sh` (AWAI-4377) |
| `ab-packaging-check` | `profile=standard\|protected-v3`, `check=boot-packaging\|first-stage-fstab\|stage-first-stage\|stage-boot-state-hal` against `lineageRoot` (or `hardwareRoot` + `sharedPersistHeader` for `stage-boot-state-hal`): runs Makefile/init/mkbootimg/avbtool checks, compiles & runs the `libfstab` C++ check, or stages the first-stage / boot-state HAL sources, recording SHA-256s. Replaces the 5 scripts under `mainline-generic/ab/` (AWAI-4377) |
| `ota-reference-build` | `mode=ab-build\|ab-ota` on `buildRoot` (optional `jobs=16`, `variant=userdebug`, `buildNumber`, `wrongKey`, `targetRelease`): runs Android Soong (`build/soong/soong_ui.bash --make-mode`, no shell) for `lineage_virtio_x86_64` v1 and v2 + testkey/wrongkey OTA packages, recording SHA-256s; never uses product keys. Replaces `ota-reference-check/{ab-build,ab-ota}.sh` (AWAI-4377) |
| `create-persistence-images` | copies and verifies the 5 regular base images from `sourceDir` into a new `outDir` and creates/formats regular ext4 files `userdata.img`, `metadata.img`, `cache.img` (never a block device or symlink), recording every SHA-256 and `blkid`. Replaces `persistence/create-images.sh` (AWAI-4377) |
| `collect-ota-readback` | read-only ADB check (`serial`, `expectedIncremental`, optional `previousSlot`, `retainedFile` + `retainedSha256`) verifying `Generic_x86_64`, verified boot green, slot switch, HOME role/resolver, setup state, focus, boot mark and optional retained marker SHA-256. Replaces `collect-ota-readback.sh` (AWAI-4377) |
| `apply-source-patches` | applies or dry-run checks (`checkOnly=yes\|no`) any of the named source patch profiles (`gralloc-keep-stdio`, `graphics-mapper-labels`, `itonami-launcher`, `setupwizard-welcome`, `swcodec-seccomp`, `taskbar-default`, `wifi-sta-overlay`, `bootanimation`, `agent-access`, `pc-avb-build`, `pc-avb-disk`, `pc-graphics`, `shipping-debug-lockdown`, `pc-ab-device`, `target-files`, `pc-ab-device-vm-arm64`, `vm-arm64`) on `srcRoot` using SHA-256-verified Python appliers with no shell. Replaces the 14 host patch applier `.sh` scripts under `android/desktop` (AWAI-4378) |
| `relocate-userdata` | relocates `p13 userdata` (`26877952..60432383`, 16 GiB) after `p14 awai_boot_state` (`60432384..60434431`) to aligned LBA `60434432..end` on `target` via `relocate_userdata.py`, zeroing the new 16 MiB head and old 1 MiB head, pre-formatting Android-compatible ext4 (`encrypt,quota,metadata_csum,64bit`, 4 KiB blocks, 256 B inodes; opt-out via `noFormat=yes`), and verifying Disk GUID, `p1..p12`, ext4 superblock, and `p14` SHA-256 invariance (AWAI-4332, `4332-relocate`) |

None of these runs a shell (owner instruction 2026-12-09, AWAI-4373). All unitless build, VM, staging, patching and readback kinds (`gbl-build`, `vm-sign`, `vm-boot-test`, `vm-uefi-keys-test`, `vm-live-iso-check`, `vm-misc-recovery-test`, `vm-installer-test`, and the 12 AWAI-4377/AWAI-4378 builders in `fleet-builders.mts`) run as transient systemd units on the factory host (`HOSTED_PROGRAM`), so a long build or VM run survives the ssh session; the operation's workdir is `/home/gad/.local/state/awai-fleet-ops/<operationId>` (runs before 2027-01-01 and the EFI files, `efi/<sha256>.efi`, stay in `/home/gad/github/workspaces/claude/awai-fleet-ops`). A test checks that every host program is valid Python and starts no shell.

The GBL pipeline of AWAI-4329, as operations:

```bash
node fleet-ops.mts plan --kind gbl-build --artifact gbl-v4p-<rev> --issue AWAI-4373 --param efiRev=<awai-os commit> \
  --param profile=<host path of v4-profile.c> --param profileSha256=<sha256>
node fleet-ops.mts plan --kind vm-sign --artifact gbl-v4p-<rev> --param as=gbl-v4p-<rev>-vm
node fleet-ops.mts plan --kind vm-boot-test --artifact gbl-v4p-<rev>-vm --param raw=<host path of the RC raw> --param sequence="pxe disk pxe disk"
# Before any OTA offer: boot the build to sys.boot_completed (AWAI-4332).
node fleet-ops.mts plan --kind vm-boot-test --param raw=<host path of the RC raw> --param sequence=android --param secs=900 \
  --param targetFiles=<host path of the target-files ZIP> --param targetSha256=<its SHA-256> \
  --param vbmeta=<host path of the signed product vbmeta> --param vbmetaSha256=<its SHA-256>
node fleet-ops.mts run --operation <id> --approval <reference> --gate <bot-execution-ontology>/gate.mts   # for each
```

## Local OSDK server

Until the resident Yataverse server carries `awai-7735hs-fleet` (AWAI-4331), run it on a local loopback server. `local-server.mts` starts Yataverse's own server (`src/osdk/server.mts`) with this folder's `ontology.json`, through Yataverse's maker IR loader, on 127.0.0.1 only, with no synthetic rows:

```bash
export AWAI_FLEET_YATAVERSE=<app-itonami-yataverse checkout with node_modules>
pnpm serve --data <absolute dir> --port 8790
YATAVERSE_OSDK_URL=http://127.0.0.1:8790 YATAVERSE_OSDK_TOKEN="$(cat <dir>/token)" ONTOLOGY_OSDK_MODE=require node fleet-ops.mts ...
pnpm test:e2e                     # AWAI_FLEET_YATAVERSE as above
```

The token is `YATAVERSE_OSDK_TOKEN`, or one generated into `<dir>/token` (mode 0600) on the first start. It is never printed. `fleet-ops.e2e.test.mts` checks two things through `@osdk/client`:

- Every action fleet-ops takes is applied, and reads back equal to the journal.
- The server itself refuses a stale or terminal transition and a malformed signing record.

## Signing stays outside

Product signing is not a fleet operation (`vm-sign` uses only the VM-only db key, for OVMF). It runs through the `sign-efi` Action of `sign-publish.mts` (below): the owner still approves the 1Password prompt. `record-signing` then records the signed hash, the key and an approval reference in the fleet journal. It refuses `op://` paths, so vault paths never enter the ledger.

## Signing and OTA publish (awai-sign-publish, item 1336)

`sign-publish-ontology.mts` defines SignPublishRun and SignedArtifact; `sign-publish.mts` holds the Actions and Functions. Each Action runs `validate` (VALIDATE_ONLY, prints a receipt) and then `execute --run RUN_ID --receipt DIGEST` (VALIDATE_AND_EXECUTE: the same facts, the same receipt, within 30 minutes). Runs and artifacts are appended to a hash-chained audit (`--audit DIR`, `AWAI_SIGN_PUBLISH_AUDIT`, default `~/github/workspaces/claude/awai-sign-publish-audit/runs.jsonl`) as `record-sign-publish-run`, `complete-sign-publish-run` and `record-signed-artifact`.

| Action | Implementation | Validate checks |
| --- | --- | --- |
| `sign-build` | admission of one build's delegated signatures | ledger chain, STOP, room for `--slots` in the 24 h limit, build newer than any signed with `avb-release` and `ota-release` |
| `delegated-sign` | `delegated-sign.py sign` (apk, vbmeta, ota-payload, ota-whole-file; `--stream rehearsal`: vbmeta-image only, item 1341) | ledger chain, STOP, limit, key and use delegated, build not older, digest not signed before, output new; reads the new ledger line back |
| `make-ota-manifest` | `manifest.mts make-ota` | asset named `<sha256>.zip` with that hash, under 2 GiB, revision on `origin/main`, output new |
| `sign-ota-manifest` | Ed25519 with `release-2026-12` from the Keychain | manifest kind and key id, one `<sha256>.zip` file, signature new, Keychain item present; refuses a key that does not match `release-2026-12.pub`; `verify-ota` after |
| `sign-efi` | `sign-efi.py` (owner approves 1Password) | input SHA-256, key version, output new; `requiresOwner: true`, a HumanStep, `--approval` needed |
| `upload-release-asset` | `gh release create/upload`, prerelease | pilot tag `awai-meiji-*-<build>-os-ota`, `<sha256>.zip` or the manifest files, under 2 GiB, no name with other bytes; reads the asset back |
| `publish-common-release` | `publish-common-release.mts`: GitHub draft, upload, readback, then visible, then a PR for the record | tag `awai-<codename>-<build>`; the record as merged on `main` passes `requirePublishable` (again at execute and just before the release becomes visible); files match the size and SHA-256 of the record; OTA manifests verify; `requiresOwner: true`, `--approval` needed. Steps: [releases/README.md](../../../../releases/README.md) |
| `publish-index` | `publish-index.py` (OTA or `--iso`, offer or `--withdraw`) | pilot device, pilot release-asset URL, manifest signature, input hashes, clean checkout; an OTA offer also needs a fleet `BootObservation` (from `AWAI_FLEET_HISTORY`) of a `vm-boot-test` `android` boot of the same target-files with `bootCompleted` (AWAI-4332); keeps the result only if the two index files and the one key changed |
| `feed-pr` | branch, commit, PR; it never merges | checkout at `origin/main`, only pilot index files and pilot keys changed |
| `merge-feed-pr` | squash merge of that PR (`--pr N`), only at the commit that was checked | `awai-vm/osdk-cicscd-toc` and `awai-vm/apk` are both green on the head commit (a missing, running, red or unreadable check refuses); PR open, mergeable, from a branch here to `main`, only pilot index files and pilot keys changed |
| `deploy-feed-worker` | `wrangler deploy` of `awai-ota-feed` | clean checkout at `origin/main`, Worker checks pass, owned account, every `deploy/ota-feed` change since the last deploy is a pilot index change; records the rollback version and reads each changed key back live. With `--worker-change true` a merged Worker code change may ship too: the whole `deploy/ota-feed/test` suite must pass, each route in `WORKER_PROBES` is read back live after the deploy (AWAI-4332: `GET /v1/report` gets 405 with `allow: POST`), and a failed probe rolls the Worker back to the recorded version. A change to `customer-indexes.json` / `src/customer-indexes.js` requires `--customer-change true` and explicit owner approval (`requiresOwner: true`, `--approval`), validates every customer offer against `ship-os-7735hs.json` (`8/8` `ship`, non-`UNSHIPPABLE`, non-rehearsal, `release-2026-12` signed manifest), probes customer keys + pilot health keys + negative 404 probe, and rolls back automatically on failure |

| `sign-manifest-owner` | `op read` (owner approves) piped to `AwaiReleaseSigner sign` | manifest and signer present, signature new, the key reference set in the named env var (only its SHA-256 is recorded); `requiresOwner: true`; verifies after |
| `script` | one entry of `SCRIPT_SPECS` in `script-actions.mts` | fixed program and subcommand; only the flags the script's own `--help` declares (or a fixed list); stated SHA-256 of inputs; outputs new; pilot feed values only; no key material or `op://` reference in an argument; owner gate per spec |

Functions (read only): `ledger-status`, `manifest-verify`, `release-asset-readback`, `feed-readback`, `customer-feed-readback`, `common-release-agreement` (whether each release record on `main` says what GitHub shows), `manifest-key-present` (attributes only; the key value is read only inside `sign-ota-manifest` execute), and `script` for the read-only specs (the verify/check scripts).

`SCRIPT_SPECS` covers the Updater feed and OTA steps (`updater-feed.py`, `lab/ota_cycle.py`; staging, `check-ota-source.py`, `make-tf-disk.py` and `pc-firmware.py` are `build-ops.mts` Actions), the release-signing checks and preparation (`prepare-target-files.py`, `reuse-lz4-ramdisk.py`; the policy and payload verifiers are `gates.mts` work, `manifest.mts`, the signer build, the delegated signer tests, `create-apk-key.py`), the UEFI keys (`uefi-auth.py`, `sign-request.py`, `gen-db-key.py`, `vm-chain-609d34.sh`), the EFI profile (`render-product-profile.py`), the Store (`build.py`, `build-tests.py`, `key-list.py`, `sign-catalog-envelope.py`, `series-catalog.py`, `isco-source-add.py`, `publish-latest-pointer.py`) and the ARM64 VM catalog (`export-orca-catalog.py`, the Awai VM app). Example:

```sh
node sign-publish.mts validate --action script --spec updater-feed.generate-ota --stdout record.json -- \
  "$SIGNED_TARGET_FILES" "$OTA_ZIP" --key "$OTA_KEY_BASENAME" \
  --certificate-sha256 "$OTA_CERTIFICATE_SHA256" --target-sha256 "$SIGNED_TARGET_FILES_SHA256"
node sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

No key material passes through arguments, files, logs or the audit. The delegated ledger, its STOP file and its limits stay in `delegated-sign.py` and are unchanged. Pilot publish Actions (`upload-release-asset`, `publish-index`, `feed-pr`) refuse any device, URL, tag, key or file outside the pilot feed; customer feed promotion deploys only via `deploy-feed-worker --customer-change true` with owner approval (`--approval`). `pnpm sign-publish`; tests in `sign-publish.test.mts` (no key, network, gh or wrangler).

## Apps that live in this repository (AWAI-4687)

`android/{home,store,shirohan,torihiki,yotei}` and `apps/{itonami,murakumo,murakumo-net}` each have `osdk/ontology.mts` and the generated `osdk/ontology.json`. They import `app-ontology-kit.mts`, so `@osdk/maker` resolves from this package. State-changing operations are maker actions; reads, hand-offs to another screen and external operations are typed lists in the same file, each with the source symbol that implements it. After an edit run `pnpm app-ontologies`; `app-ontologies.test.mts` fails on a stale JSON, a missing symbol or an external operation in an app without INTERNET.

## Why actions record and do not trigger

The resident Yataverse server has one bearer token and no users. Its acceptance rule (AWAI-4003) allows only shared data and previews without side effects there. So the OSDK actions record what was decided and observed, and the executor runs the operation locally under the gate. Running operations from the server itself needs a server with per-user authorization, which is an owner decision.

## Ship decisions (awai-7735hs-decisions, AWAI-4335)

`decision-ontology.mts` defines DecisionQuestion, DecisionOption and PlanTask. `decisions-7735hs.json` holds the facts (each with where it was read), the plan tasks (three-point estimates, each with its basis and confidence) and the options. `pnpm decide` prints the ranking; `--json` and `--objects` (rows for the ontology) are machine-readable.

The rule, in this order:

1. An option that breaks a hard requirement ranks last.
2. Theory of constraints: the owner's approvals are the ship line's constraint, so fewer `owner-approval` tasks rank first. Batching work through one approval exploits the constraint.
3. Critical path (CPM over PERT means `(o + 4m + p) / 6`) plus failure probability × rework is the expected lead time. Two lead times within the larger critical-path standard deviation tie.
4. Expected cost: the task means, the expected rework and the per-unit time × the likely unit count.
5. A reusable investment off the ship path (`break-even`) is ranked by `fixed + perUse × n` at the likely forecast, with the break-even count and the low/high forecasts reported.

The estimates are priors with low confidence unless a task names a measured run. When a measured time arrives, change the task and run it again. The output is a recommendation for the owner. It approves nothing.

### Owner choices and measure-first (AWAI-4339)

Every question keeps all of its options, including the ones not taken, so a later comparison can re-run them.
A question records the owner's choice next to the computed recommendation (`choice`: option, who, when, source).
The choice may differ from the recommendation; `decide.mts` then says so. Status is `decided`, `open`, or
`awaiting-measurement`.

`measure-first` is for questions whose ranking depends on device measurements that do not exist yet (adb route,
proximity transports). It drops options that break a hard requirement, ranks the rest by expected cost, and labels
the ranking provisional, listing `measurementsNeeded`. Re-run it with measured values once they exist.

Questions recorded on 2026-12-07: q-eth-ipv4, q-pxe-first (break-even over fleet boots), q-adb-path, q-dev-flavor
(break-even over dev iterations), q-proximity, q-gms-equivalent, plus the owner choices for q-4333, q-4332 and q-4331.

## Before asking the owner about a unit (AWAI-4336)

Owner instruction 2026-12-07: check the network and try Comet Q or adb before asking.

```sh
node fleet-ops.mts plan --kind network-check --unit 7735hs-609d34 --issue AWAI-4336
node fleet-ops.mts run --operation op-… --approval "read-only network check"
node fleet-ops.mts escalate --unit 7735hs-609d34 --tried "adb: …; comet: …" --question "…"
```

`network-check` is read-only. From the factory host it looks for the unit's wired MAC with a ping sweep and ARP, then scans every TCP port and lists adb mDNS services. It records `networkState` (`unreachable`, `lan-no-adb` or `adb-ready`), `lanAddress` and `adbEndpoint` on the FleetUnit.

`escalate` refuses in these cases:

- the unit has no network-check from the last 30 minutes;
- the check found adb (use it instead of asking);
- `--tried` does not say what was done over Comet Q or adb.

When it passes, it records the question and what was tried on the unit. The agent never types a Wi-Fi PSK or another password: that is the point where it asks.

### Why a score changed (AWAI-4347)

`pnpm explain <before.json> [after.json]` compares two versions of the decision data. For every option, it splits the
change in each score (expected cost, expected lead time, owner approvals, feasibility) across the inputs that changed:
task fields, tasks added or removed, option fields, forecasts, and a change of method. The split uses Shapley values:
an input's share is the average change it causes over every order of applying the changes, so the shares add up to
the whole change. A replay check fails if a changed input is not modelled. `basisFacts` on a task or option names
the fact a field's value rests on, and that fact becomes the contribution's cause.

`--objects` prints rows for ScoreFunction, DecisionFact, ScoreSnapshot, ScoreChange and ScoreContribution. These are
linked as option -> snapshots, snapshot -> changes (from and to), change -> contributions, and fact -> contributions.
The score functions are TypeScript (`SCORE_FUNCTIONS`); maker's `defineFunction` needs Foundry function discovery,
so each function is a ScoreFunction row with its formula and source path.

Example, comparing #723 with #724:

```bash
git show 5a1aa414:android/desktop/pc-ab-device/osdk/decisions-7735hs.json > /path/to/before.json
pnpm explain /path/to/before.json
# q-dev-flavor dev-userdebug-devkey: expectedCostHours 20.5 -> 35.5 ...
#   option:dev-userdebug-devkey.perUseHours 0.3 -> 0.8: +15 h (because variant-double-build)
```

## Build-host disk as a constraint (AWAI-4348)

gad's root volume limits what can be built. `disk-ontology.mts` (`HostVolume`, `DiskConsumer`,
`DiskAdmission`) and `disk-control.mts` put it under the same record-then-act model as the fleet.

```sh
node disk-control.mts measure --host gad --out gad-disk.json   # read-only: df, du per task dir, mounts, process cwds
node disk-control.mts admit --in gad-disk.json --job awai-4341-framework --issue AWAI-4341 --projected-gb 60
node disk-control.mts objects --in gad-disk.json               # OSDK objects
```

- **Admission.** A job is admitted only if `free - projected >= floor`. The floor is 40 GiB, the value gad's
  build scripts already stop at. A refusal reports the shortfall and how much the collectable consumers hold.
- **Verdicts.** Each directory gets `collectable`, `held` or `unknown`, by the AGENTS.md worktree GC rules:
  - Anything with a mount or a live process inside is held.
  - A directory whose owner is not given by the path (`github/{workspaces,wt}/<owner>/<task>`) is held.
  - A worktree is collectable only when it is clean and its HEAD equals the head of a merged PR, or is an
    ancestor of the default branch.
  - A workspace is collectable only after its owner session released it (JUN-1302 `forest-storage release`).
    Until that is known, it is `unknown`, not collectable.
- **Nothing is removed.** The tool deletes nothing. Freeing space stays with the session that owns the
  files, or with the owner.
- **Sizes are upper bounds.** du runs per directory with `-l`, so hard links shared between RC directories
  are counted in each.

## Who owns each disk consumer (AWAI-4350)

`disk-control.mts` leaves a workspace `unknown` until its owner declares it released. `ownership.mts` names that owner instead of leaving it unknown. It joins:

- **AgentSession / Agent**: Claude Code and Codex transcripts that mention the path. The agent is `claude-code`, `codex`, `orca-bot:<name>`, `orca-worker:<repo>` or `wt:<agent>`. Only metadata is recorded, no message text.
- **LinearIssue**: the issue key in the directory name, with its state measured through `orca linear`.
- **PullRequest / GitBranch**: PRs whose title or head branch names that key, from `gh pr list` in `PR_REPOS`.
- **OrcaWorktree**: Orca's own worktree list with its linked issue and PR.

`judge()` gives each consumer one verdict. The rules are checked in this order:

1. In use: `held`.
2. Open PR: `held`.
3. Issue state not measured: `held`.
4. Issue not completed or canceled: `held`.
5. A session (other than the measuring one) was active within 48 h: `held`.
6. AOSP tree, container store or system: `held` for an owner decision.
7. Issue done and an owner session exists: `release-candidate`, which names the session that must release it.
8. No issue but an owner session exists: `held`.
9. Otherwise: `unknown`.

The owner is the earliest session of the agent family that the path names. A `release-candidate` is never deleted here: the named owner session (or the owner) releases it through `forest-storage release`.

```sh
node ownership.mts keys --disk gad-disk.json            # issue keys to measure
node ownership.mts collect --disk gad-disk.json --issues issues.json --measuring-session claude:<id> --out ownership.json
node ownership.mts report --in ownership.json
```

## Blockers as measured constraints (AWAI-4351)

`blockers.mts` treats each ship-path blocker as a metric with a threshold, measured by a probe. The probe is one of: `ssh df`, a TCP port or port range, `gh pr` state, or manual.

- **Gap:** the difference between the measured value and the threshold.
- **Actions:** each action records its TOC step (exploit, subordinate, redefine, elevate, wait), whether the owner must act, its cost, and the change it is expected to make to the metric or the new threshold it sets.
- **Picking the next action:** an action that closes the gap comes first, then one that needs no owner, then the earlier TOC step, then the cheaper one.
- **Redefinition:** a redefine action changes the threshold and appends a line to the blocker's `history`. Earlier values are never edited.
- **Policy blockers:** a policy blocker (for example a command-interceptor rule) is measured the same way. Its action is always the owner's, because agents do not weaken their own safety hooks.

```sh
node blockers.mts measure --in blockers-7735hs.json --out blockers-7735hs.json
node blockers.mts report --in blockers-7735hs.json
```

## Flow control: drum-buffer-rope (AWAI-4352)

`flow.mts` measures the whole work system as a queue.

- **WIP:** issues In Progress.
- **Stock:** Todo and Backlog issues, plus open PRs.
- **Throughput:** issues completed per day. This is a proxy: completed issues updated within the window.
- **Lead time:** WIP / throughput, by Little's law.

It enforces a WIP limit equal to throughput × the target lead time.

- **The rope (`admit`):** a new issue may start only while WIP is under the limit, or when it feeds the drum (the current constraint).
- **Putting work back:** the longest-idle In Progress issues are listed for putting back, but only as many as the excess and only those idle for more than 7 days. Nothing is changed automatically; bulk state changes to other sessions' issues need the owner's go-ahead.

```sh
node flow.mts snapshot --team "Awai Network" --drum AWAI-4349 --target-lead-days 3 --out flow-snapshot-awai.json
node flow.mts admit --in flow-snapshot-awai.json --issue AWAI-1234 [--feeds-drum]
```

## Shipping OS profile (AWAI-4349)

`ship-os.mts` decides which build is fit to ship. `ship-common.json` lists the criteria every Awai OS target must satisfy (AWAI-4808). A target profile such as `ship-os-7735hs.json` names that file and adds only what differs on its hardware: `restated` wording or probes, and criteria of its own. One of those can replace a common criterion with a stricter one (`specializes`); 7735HS does this for the boot under its GBL and TPM policy. A target cannot drop a common criterion or make it optional. The profile holds one measurement per criterion for every candidate build: pass, fail or unknown, each with its source. A candidate ships only when every required criterion is measured pass, and unknown never counts as pass. A measurement is not rewritten: a new one of the same build goes into the candidate's `later` list with its own date, and the last one counts. The profile also records platform constraints every candidate has to live with. One example is the firmware boot order the TPM policy was sealed under.

```bash
node ship-os.mts assess --in ship-os-7735hs.json   # add --json for machine-readable output
```

`user-release-keys` also reads the signers (AWAI-4890). No APK, APEX or APK inside an APEX may have a certificate that AOSP publishes with its private key, except the CTS shim APEX. A pass needs the `signers` of such a reading in its measurement; without them it counts as unknown, whatever the build tags say:

```bash
node build-ops.mts validate --action read-image-signers …   # on gad; then execute. READING.json has public certificates only
node sign-publish.mts function script --spec product-signing.public -- READING.json TARGET_FILES_SHA256   # its `signers` go into the measurement
```

`release-record.mts` applies this to a release with several targets: it is publishable only when every required criterion of every target passes. See [`releases/README.md`](../../../../releases/README.md).

## TOC thinking process and KVM playbooks (AWAI-4381)

- `toc-unit-readback.json`: the post-OTA unit readback as a TOC thinking process (UDE, CRT, Evaporating Cloud, FRT with NBR and trims, PRT, TT). `node toc.mts check` fails on any broken link; `node toc.mts report` prints owner touches per cycle (baseline, now, after the TT) and the one-time owner steps.
- `kvm-playbooks.json`: screen operations on the unit through the GL.iNet KVM, cut at checkpoints. `node kvm.mts compile --playbook ID` emits the PiKVM API calls per segment. Secret steps hold a name only. Run them only in the owner's logged-in KVM tab.
- Blocker `b-owner-touches-unit-readback` (blockers-7735hs.json) tracks the same metric.
- Recording an owner choice: `node decide.mts record decisions-7735hs.json --question Q --option O --by "Name (owner)" --quote "the decision words"`. A quote holding a PIN-like number is refused.
- Standing policies (`standingPolicies` in decisions-7735hs.json): a choice recorded `--by policy:<id>` meets `unit-debug-owner-gate` only when the policy is approved by the owner, unexpired, and covers the kind, unit and option. `unit-debug-609cbf-v1` is a draft until the owner approves it.

## What waits for the owner

`decision-tree.mts` routes every question in `decision-queue.json`: to the agent, to a measurement, to nothing, or to the owner.
A question that ends at the owner says what happens without an answer, which is never the thing being asked for, so other work
goes on. Run `node decision-tree.mts check` when a blocker gains a `needsOwner` action (the test fails until the queue has it),
`ask` for the few dated questions worth an interruption, and `list` for all of them. It grants nothing: delegated work still
goes through `delegate.mts`, and a missing fact sends the question to the owner.

The agent judges each question (owner, 2026-12-11). `judge()` compares its options, the constraint first and then the Linear
initiative named in the queue. An option that breaks a standing rule is out, and with no measured gain things stay as they are,
which needs nobody. Only a change of a `RESERVED` kind goes to the owner, together with the agent's choice.

## Test environments (awai-test-environments, AWAI-4413)

`emulators.json` holds ten emulators considered for testing Awai OS, each value with its basis. `emulators.mts` ranks them for two jobs, the daily UI checks and booting the PC image, and reads how far the one in use is from the PC:

```bash
node emulators.mts check
node emulators.mts use --role ui           # the environment decided for the job
node emulators.mts rank --role ui          # or pc-image
node emulators.mts fidelity --test <adb serial> --target <adb serial of the PC>   # read only
```

A hard criterion that is "no" drops an environment. "unknown" is never counted as yes. The reading feeds the blocker `b-ui-test-fidelity`. `emulator-ontology.mts` has the OSDK objects; `emulators.mts objects` prints the rows. The owner chose Cuttlefish for the UI checks on 2026-12-11 (`policies`). The comparison itself is `docs/research/emulator-comparison-20261211.md`.

## Awai VM PR CI execution plane (AWAI-4352 / `codex:awai-ci-execution-plane`)

Owned-org CI / CS / CD runs on the Awai VM / Awai network / Awai OS execution plane, not on
GitHub-hosted Actions runners (billing/availability dependent, never canonical). The rule is
`evaluateCiExecutionPlane` in `pipeline-functions.mts` (`github-actions` / `github-hosted` =>
`fail-closed`), the policy fields are `PipelinePolicyContract.canonicalCiExecutionPlanesCsv` /
`forbidGithubHostedCanonicalExecution`, and each run is recorded as an `AwaiPrCheckReceipt`.

`awai-pr-ci.mts` (21mbp thin client -> gad) streams the PR head tarball to gad `/dev/shm`, runs the
osdk-check gates in a `docker --network=none --cap-drop ALL --read-only --user 1000:1000` sandbox
after 6-gate admission (Murakumo headroom preserved), appends the receipt to the gad ledger with
readback, and posts commit status `awai-vm/osdk-check` on the PR head.

```text
node awai-pr-ci.mts plan  --pr cloud-itonami/app-x#3                  # VALIDATE_ONLY
node awai-pr-ci.mts cycle --pr cloud-itonami/app-x#3 --execute [--merge]
node awai-pr-ci.mts batch --prs-file prs.json --execute [--merge]
```

## Owner-gates evaluators at run time (owner decisions 2026-12-16, prt-runtime-adoption)

The owner decisions of 2026-12-16 are deterministic evaluators in west-manifest
`docs/process-cycle/ontology/owner-gates-policy.mts`. west-manifest is private,
so this repository keeps only their sha256 pin (`owner-gates-pin.json`).
`owner-gates-runtime.mts` loads them from a west-manifest checkout
(`OWNER_GATES_POLICY_DIR`, default `~/github/com-junkawasaki/west-manifest/...`).
If that checkout's branch has moved on, it reads the pinned commit's files with
`git show` instead. It refuses any file that differs from the pin. When the
evaluators cannot be loaded, every caller stays in VALIDATE_ONLY.

- **Owned-device runner.** `awai-pr-ci.mts` and `awai-repo-ci.mts` run on gad
  only after admission gate `g7-owned-device-verification` passes. That gate
  passes when `evaluateOwnedDeviceVerification` returns
  `agent-autonomous-execute` for gad. It checks:
  - gad is a registered owned device;
  - the CI image is listed for gad, and the toolchain probe passed;
  - the image id and stop conditions are set;
  - device access is on the Lab LAN (an address in 10.10.10.0/24);
  - the serial sha256 of `/etc/machine-id`, the ABI and the image hash equal
    gad's inventory record.

  The inventory record is kept on gad only (`~/.local/state/itonami-vm/device-inventory.json`).
  `node awai-pr-ci.mts inventory-gad [--execute]` writes it, and
  `node awai-pr-ci.mts device-decision` prints the current decision. A changed CI
  image or machine fails closed until gad is inventoried again.
- **CI tiers (AWAI-117).** A job in a repository's `.awai/ci.json` may set
  `"tier": "pr"` (the default) or `"tier": "main"`. `awai-repo-ci watch` owes a
  PR head only its `pr` jobs. It owes the default-branch head every job, so
  slow suites run once per merge instead of on every PR. `run --job ID` runs
  any job explicitly. Every tier runs on gad, and owner-gates
  `evaluatePqCiTestVectors` (ci-tiering) accepts that plane.
- **Jobs a pull request does not need (AWAI-4687).** A job may name in `paths` what it depends on: a folder (`src/`), a file,
  or names in one folder (`ontology/lib/kansei-*`). `run --pr` compares them with the files that differ from the default
  branch. A job with no changed file under its paths takes no ticket. Its check is green and reads `not needed: no changed
  file under …`, and `~/.local/state/itonami-vm/awai-repo-ci-not-needed.jsonl` on gad keeps one line for it. Every job runs
  when `.awai/`, a lock file or a build file in the root changes, when GitHub does not list the change completely (300
  files or more, or a refusal), and on the default branch. A job without `paths` always runs, and so does one asked for with
  `--job`. Leave a path in when it is not clear that the job is independent of it.
- **CI images and kept files (AWAI-3834).** `awai-ci-android` builds debug APKs. It holds the Android SDK, the NDK,
  JDK 21 and Rust, and no signing key. A job may name `artifacts`: when every step passed, `gad` keeps each file under
  `/home/gad/awai-ci-artifacts/<sha256>/`, reads it back, and the receipt and the commit status carry its SHA-256.
  All Android jobs sign with one debug key kept on gad, so two builds of one commit give the same file.
  `node awai-repo-ci-b2.mts publish --repo R --sha S --job apk` copies the kept files to the private B2 bucket, reads
  them back and links them from the commit status; it runs on 21mbp, and gad holds no B2 key.
- **Source (AWAI-4687, AWAI-5172).** A run brings its commit to gad first and asks for a slot only when it is there
  (`awai-repo-ci-source.mts`); its place in the queue counts from when the run was asked for. A private commit: 21mbp
  fetches it from GitHub and pushes it to a bare repository on gad, which sends only what gad does not have yet. Fetch and
  push end when nothing moves for 10 minutes, and after 6 hours at the latest. A public
  commit is fetched by gad itself, also by git, and when that fails gad downloads its archive to disk, which the slot only
  unpacks. A commit that cannot be brought ends the run with state `error` and the reason, without a slot. While it is on
  its way for more than a minute the run says so once a minute on stderr, and every fifth minute it asks for a newer head of
  the pull request, which ends it. It has no ticket while it is on its way, so `queue` does not list it. gad has no GitHub
  credential.
- **Dead runs (AWAI-4687).** Before admission, the first waiting run sweeps gad (`awai-repo-ci-gad.mts`; alone:
  `node awai-repo-ci.mts sweep`). It removes an `rci-*` folder and its `.store` in `/dev/shm/awai-pr-ci` only when the
  run has no container, no process uses the folder and nothing in it was written for 60 minutes. It also removes an
  `rci-*` container older than 2 hours, because no step may run longer than one. Each removal is one line in
  `~/.local/state/itonami-vm/awai-repo-ci-sweep.jsonl` on gad. When a check cannot be made, nothing is removed.
- **Tickets and slots (AWAI-4687).** `run --execute` takes a ticket on gad and waits for its turn (`--wait-min`, default
  120). The shortest job goes first, by the median of its last nine successful runs in the ledger (5 minutes when there is
  none). A request that waited 25 minutes goes before all of them, the oldest first, so no job starves. While it waits it says on stderr which gate it waits for, and
  `node awai-repo-ci.mts queue` lists who runs and who waits. The jobs of one repository run side by side, each with its
  own ticket. The holder process on gad lives as long as the client's ssh session. When the client ends or is killed, the
  holder ends the run's containers, removes its folders and frees the slot; a client that was still waiting keeps its
  place for 10 minutes. The slot is taken under one lock file.
  - At most 7 jobs run at once (`DesignDecision` `awai-4687.ci-order-paths-and-slots`, criteria set `design-default@2026-12-18.2`). The
    Murakumo reserve (8 GiB), the memory floor (1 GiB) and the shared-memory (8 GiB) and disk (30 GiB) floors are those of
    `SANDBOX_LIMITS`. Memory and shared memory must also hold what the admitted jobs are still expected to take.
  - What is kept for a job comes from its last nine successful runs in the ledger, and the failed ones between them: the
    most any of them took and a quarter more, at least 1.5 GiB of memory (`reserveOf`). A receipt notes it as `peak`: the
    largest step (of parallel steps the largest three together) and the run's folders in `/dev/shm`. A job without a
    record is kept the limit of its containers, and 3 GiB for the folder until one run has measured it. The limit itself
    (`memoryMiB` in `.awai/ci.json`, 1024 to 6144) does not change, so a run that needs more once is not killed.
  - At most two Android builds (`apk` in the job's name) run at once, so short jobs always have a way through. The builds
    that wait step back behind all others, and go in the usual order when one ends.
  - While the first job does not fit into memory or storage, one job at a time may go past it that takes at most 4 minutes
    and 4 GiB (memory and folder together, both from the ledger) and fits by itself. After 10 minutes nobody passes any
    more, so the first job gets what the running ones free (`passer`).
  - A refusal for memory or storage names the three largest consumers: processes by resident memory, folders of
    `/dev/shm` by size, and for the root disk the processes of the last 24 hours by bytes written.
  - When its turn comes, a run gives the slot back at once in two cases (`awai-repo-ci-settled.mts`): the pull request has a
    newer commit (result `outdated`, nothing is published), or another run finished the same job of the same commit with
    success while this one waited (its receipt is used, `reused`). A red result is never reused, and a job asked for again
    after a result always runs. When GitHub or the ledger gives no clear answer, the job runs.
  - When a request for another commit of the same pull request arrives, a run that still waits asks GitHub which commit is
    the head, and leaves the queue as `outdated` when it is not its own. A run that has started ends normally.
  - Clients from before the order by length only know "the oldest first". New clients pass them by until such a client is the
    oldest of all and waited 25 minutes; then they wait for it. So neither waits for the other.
  - Steps with `"parallel": true` in `.awai/ci.json` run three at a time with their marked neighbours. Mark a step only when it
    needs nothing from those neighbours and changes no file they read. Each gets a third of the job's memory, so the
    reservation stays the same. All of them run to their end; the first failure in order is shown.
  - One client uses one ssh connection for all its calls. A new connection takes about 2 s on the busy Mac, and each step
    used to open one.
  - Each step in a receipt carries `use`: the highest memory of its container, with page cache, and its CPU seconds. A
    smaller `memoryMiB` or more slots should be decided from these numbers.
  - Only GitHub's 404 means that a commit has no `.awai/ci.json`. Any other refusal is asked again for a minute and then
    reported as `GITHUB_REFUSED`.
  - A client from before the queue keeps working: its runs count in all gates, and the two top slots carry the
    label it counts, so both kinds together never plan more than 7.
  - To go back at once: `echo 2 > ~/.local/state/itonami-vm/awai-repo-ci-queue-v1/max` on gad lowers the number for every
    client that uses tickets (`0` lets the running jobs end and admits none). Then revert the commit.
- **Watch agent (retired in favor of `awai-pr-check-agent` / `awai-unchecked-merges`).**
  `awai-repo-ci-watch.json` lists the repositories shared by the active
  precheck-driven watchers (`awai-pr-check-agent.mts`, AWAI-4952;
  `awai-unchecked-merges.mts`, AWAI-5054). The legacy resident LaunchAgent
  `network.awai.repo-ci-watch` is retired (AWAI-5085): do not install or load
  it alongside `awai-pr-check-agent` on 21mbp. `awai-repo-ci-watch.mts` still
  provides `validateWatchList` and the `gad@gad` benchmark contention guard
  (`checkBenchmarkContention`, checking `k1124-list.service` and
  `k1139-list.service` only, never `k1124-disk`/`k1124-proxy`), used by
  `awai-repo-ci.mts watch`. `kotoba-lang/kotoba` is deferred until a PR-only
  or dedicated PQ lane avoids flooding `gad@gad` with 3600s PQ suites on `main`.
- **Merges without checks (AWAI-5054).** `awai-unchecked-merges.mts` asks GitHub for the newest merges of the watched
  repositories, awai-os and app-itonami-yataverse, and lists each one whose commit had no green result for every check it names
  at the time of the merge: missing, running, red or late. It then runs all checks on the newest commit of the default branch,
  one repository at a time. A message goes out only when a default branch ends red, with the merges since the last green commit, or gets no
  result; `daily` writes the numbers of a day. `look` only shows, `pass` works, `status` lists what was found, `off` and `on` stop and
  start it. It blocks no merge. A commit pushed straight to the default branch is not found.
- **No merge without checks (AWAI-5054).** `awai-merge-guard.mts` refuses `gh pr merge` and the merge calls of `gh api` for
  cloud-itonami/itonami while an official check of the commit is missing, running or red, in one line that names the checks and the
  command that starts them. `check --pr <org/repo#N>` answers by hand; `awai-merge-guard-hook.mts` answers an agent program before a
  shell command and asks GitHub only for such a merge. A merge in a command that also pushes is refused, unless `--match-head-commit`
  names the commit whose checks were seen. When GitHub does not answer, only this merge is refused. While the check machine does not
  answer, `except --pr <org/repo#N> --reason "<why>"` lets one commit through for two hours and writes the reason down, never past a
  red check. It is a net against forgetting, not a lock. It does not see: a merge on the website or through another program; `gh`
  called by a script file, python, node, `ssh` or `cat <<E | bash`; `gh` from a variable, `$(which gh)` or with arguments from an
  array; `curl`; graphql with `query=@file`, `--input` or an id nobody can read; an ssh address after `-R`, `${R:-…}` or a `readonly`
  variable; `gh api repos/…/merges` and a change of the default branch itself. When the guard itself cannot run, the command goes on.
  It works only where a person has added it to the settings of the agent program. `line` prints that line. It names a folder with the
  commit in its name, not `current`, waits 120 seconds, and ends with `exit 0`; a new version needs a new line.
- **Boot promises in a VM.** `host-ops.mts plan|run boot-promises-vm` starts a factory image on gad with Secure Boot and a TPM,
  and shows that a changed loader, a wrong key, changed bytes and an older image are refused, and that userdata is encrypted.
  Two VMs at most, no product key. First results: `docs/evidence/awai-3612-20261225/`. A pass there is not a pass on a PC.
- **ADR state.** `docs/adr/adr-state.json` holds each ADR's state (proposed,
  accepted, superseded or rejected) and its history. In that history every
  decision keeps its digest and the sha256 of the text decided.
  `node adr-state.mts transition ... [--execute]` applies a step only when
  `evaluateAdrTransition` returns `agent-autonomous-execute`. Owner-reserved
  topics return `requires-owner-gate` and are not applied. `register` checks ADR
  identity (`repo:path`, numbers never change) with `evaluateAdrRegistry`.
  `check` fails if a state does not follow its history, or if an ADR file
  changed after its last decision.

## Shared governance interfaces (codex:awai-network-oac-wave3)

`decision-ontology` results (`decide.mts` `Result`) implement west-manifest `gov/GovernorDecision`, declared once in
`oac/governance-core.kotoba` (`kotoba/oac/v1`). west-manifest is private, so `governance-core-pin.json` keeps only the
commit and SHA-256 of each file, like `owner-gates-pin.json`. `governance-core-runtime.mts` reads the module from a
west-manifest checkout (or the pinned commit from that checkout's repository) and refuses to load on any mismatch.
`toGovernorDecision()` sets `requiresOwner: true` while owner approvals are pending or a rule blocks the question;
`authority` is always `assessment-only`. On the sandboxed CI plane there is no checkout, so the test that reads the
module is skipped there and the pin format and adapter are tested directly.
