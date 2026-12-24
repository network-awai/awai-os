# Agent access (AWAI-4341)

A privileged system app that lets an AI agent operate a unit over the network. It turns on **paired**
wireless debugging only after the person at the screen agrees. It ships in the user build. adb over
TCP 5555 stays closed (AWAI-3682).

Owner decision, 2026-12-08: the app is separate from SetupWizard (option b), so the Awai platform key
is not needed. That key is not part of the delegated signer (AWAI-4298).

## How it appears

| Where | How |
|---|---|
| During setup | LineageOS SetupWizard's `device_specific` step starts any activity for `org.lineageos.settings.device.SUW_SETTINGS` and waits for its result (`DeviceSpecificActivity.kt`). SetupWizard is not changed. |
| Afterwards | Settings › System › Agent access (an injected Settings tile). |

## What it does

- **Not now / Close:** changes nothing. This is the default.
- **Turn on:**
  1. On Ethernet, it records the network as trusted with `allowWirelessDebugging(true, "awai-ethernet:<iface>", "Ethernet <iface>")`. This is the record the system's "always allow on this network" dialog writes. On Wi-Fi, the system dialog asks instead.
  2. It sets `development_settings_enabled=1` and `adb_wifi_enabled=1`.
  3. It opens the 30-minute lease and, once adbd's TLS server is up (`getAdbWirelessPort() > 0`), calls
     `enablePairingByPairingCode()`. The screen shows the 6-digit code, the pairing address, the connect address,
     and `adb pair <ip>:<pairing port> <code>` and `adb connect <ip>:<port>`.
- **Opening the screen while a lease is open** (Settings › System › Agent access, or the setup row) starts a new
  pairing session, and leaving the screen cancels it, like Settings' "Pair device with pairing code" dialog.
  **New code** starts another session. A successful pairing starts the next one on its own.
- **Turn off and forget agents:**
  1. Stops pairing.
  2. Unpairs every paired device.
  3. Clears the authorized adb keys.
  4. Sets `adb_wifi_enabled=0`.

  Do this before a unit goes to a customer: a paired key is a standing full-shell credential.
- **Protection against overlays:** the buttons ignore touches while another window covers them, and the
  consent window hides every non-system overlay while it is shown (`setHideOverlayWindows`, AWAI-4477).

## Why the code was missing (AWAI-4349, item 1328)

On the 7735HS (build 1796450132, 2026-12-18) the screen said "On. Agents can pair with the code below." with no
code, and no `_adb-tls-pairing._tcp` service was advertised. Two causes:

- `enablePairingByPairingCode()` ran right after `adb_wifi_enabled=1`. The framework's pairing thread reads
  `persist.adb.wifi.guid`, which adbd sets when its TLS server starts. Before that the thread logs
  "adbwifi guid was not set" and never starts the pairing server. The app now waits for the TLS port
  (`WIRELESS_DEBUG_STATE_CHANGED_ACTION`, polling every 0.5 s for up to 20 s) before starting the session.
- The code lived only in the screen that pressed Turn on. Settings opens a new screen, which had none.

Awai Home's setup step 8 also promised a "code below" that it never showed, and its `openAgentAccess` bridge was
missing from `HostActivity`. The step now says where the code is, offers "Show pairing code", and the Ready row
opens this screen.

## Lease and Layer B indicator (AWAI-4477)

"Turn on" opens a **30-minute lease**. The lease ends, and access is revoked exactly like
"Turn off and forget agents", when any of these happens:

- the lease alarm fires (exact `ELAPSED_REALTIME_WAKEUP`),
- the person presses **Stop** on the overlay bar or on the ongoing notification,
- the unit reboots (`LOCKED_BOOT_COMPLETED` / `BOOT_COMPLETED`).

Extending a lease needs the consent screen again. While a lease is open, `LeaseOverlayService` shows an
ongoing notification and, when the `SYSTEM_ALERT_WINDOW` app-op is allowed, a red bar at the top of the
screen ("Agent access is on · Ends in N min · Stop"). The bar is not focusable and is hidden on the
consent screen. System consent dialogs hide it on their own.

Readback without UI (no keys, codes or addresses):

```
node android/desktop/pc-ab-device/osdk/device-procedures.mts function agent-access-lease-overlay --serial "$SERIAL"
```

Lease state is kept in device-protected preferences: the end time, a flag, the boot count and the last
end reason. `default-permissions_network.awai.agentaccess.xml` pre-grants `POST_NOTIFICATIONS` at first
boot. `SYSTEM_ALERT_WINDOW` is a special app-op (not grantable via `default-permissions/*.xml`); on
shipping images `../patches/frameworks-base-agent-access-overlay.patch` promotes `OP_SYSTEM_ALERT_WINDOW`
from `MODE_DEFAULT` to `MODE_ALLOWED` solely for privileged `system_ext` `network.awai.agentaccess`
(respecting explicit user revocation), and OSDK `grant-agent-access-overlay` provides the explicit
`VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE` fallback after verifying the `system_ext/priv-app/AwaiAgentAccess/`
path. Without it, the notification is the indicator. Cuttlefish evidence:
`docs/evidence/awai-4477-manimani-live-android-20261218/`.

## Ethernet

AOSP wireless debugging needs a Wi-Fi connection: `AdbDebuggingManager.getCurrentWifiApInfo()` returns null
without one. Android marks this as an open TODO (b/373819573).

`../patches/frameworks-base-adb-ethernet.patch` falls back to the first Ethernet network that has an
address and names it `awai-ethernet:<iface>`. That network is still checked against the trusted networks,
so it needs the same consent.

This build has `allow_adb_wifi_reconnect` enabled (cp2a). Its network monitor only watches Wi-Fi networks,
so an Ethernet-only unit is not stopped by it. If Wi-Fi is lost later, the TLS service stops, as it does
in AOSP.

## Permissions

`privapp_allowlist_network.awai.agentaccess.xml` grants `MANAGE_DEBUGGING` (signature|privileged) and
`WRITE_SECURE_SETTINGS`.

AWAI-4477 adds only normal and runtime permissions (`USE_EXACT_ALARM`, `RECEIVE_BOOT_COMPLETED`,
`FOREGROUND_SERVICE_SPECIAL_USE`, `POST_NOTIFICATIONS`, `HIDE_OVERLAY_WINDOWS`, `SYSTEM_ALERT_WINDOW` as an app-op);
the privileged allowlist is unchanged.

`platform_apis: true` marks the app `usesNonSdkApi`. A system app that is not platform-signed needs that
mark to reach the hidden `IAdbManager`.

## Building and staging

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action apply-source-patches --param profile=agent-access --param srcRoot=<tree> --param checkOnly=1   # then without checkOnly
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

`apply-agent-access.py` is the profile's implementation; it is not run directly.

Then add `AwaiAgentAccess` to the product's `PRODUCT_PACKAGES`, and run `m AwaiAgentAccess services`.

For an RC staged from target files, the steps are:
1. Copy the APK into `SYSTEM/system_ext/priv-app/AwaiAgentAccess/`.
2. Copy the allowlist into `SYSTEM/system_ext/etc/permissions/`, and the default-permissions file into
   `SYSTEM/system_ext/etc/default-permissions/`.
3. Swap in `services.jar` built with the patch, and drop its stale odex.
4. Add `filesystem_config.txt` entries, and an `apkcerts.txt` line marked `PRESIGNED`.

## State (2026-12-08)

- **Source:** the app compiles with javac against the SDK `android.jar` and stubs of the hidden
  `IAdbManager`, `AdbManager` and `ServiceManager`. The framework patch passes `git apply --check` at
  tree `e0b6e7689b9e`.
- **Not built:** no Soong build, APK or services.jar yet. The build was **refused** by the disk admission
  gate (AWAI-4348): gad had 55.7 GiB free against a 40 GiB floor and an estimated 60 GiB build.
- **Not tested:** the VM acceptance (with consent, without consent, revoke) has not run.
- **Signing key for the shipping RC:** owner decision pending. A VM test can use a throwaway key.

## Shipping-image agent operations update (AWAI-4581, v3 / versionName 1.2)

- **Pairing endpoint race fixed (`item:1328`)**: `PairingSessionState.java` no longer resets `mPairingPort` to `0` on duplicate or late `WIRELESS_STATUS_PAIRING_CODE` broadcasts; invalid ports (`<= 0` or `> 65535`) never overwrite a valid port. Both EN and JA templates are tested directly on JVM.
- **Dual-tier controller separation (`dango/caveat-wire-v1`)**: `EnrolledControllerPolicy.java` separates owner-enrolled controller fingerprints (revoked only by explicit `forget-enrolled-controller` / `Forget enrolled controllers`) from 30-minute ephemeral `AgentLease` keys. Ephemeral Stop / `Esc ×2` / expiry / reboot unpairs only non-enrolled keys when a valid enrolled controller remains paired, and fails closed to `clearDebuggingKeys()` + `adb_wifi_enabled=0` when zero valid enrolled controllers remain.
- **Layer B overlay app-op & `Esc ×2` safe stop (`item:1317`)**: `patches/frameworks-base-agent-access-overlay.patch` (`AdbService.java`) promotes `OP_SYSTEM_ALERT_WINDOW` from `MODE_DEFAULT` to `MODE_ALLOWED` only for privileged `system_ext` `network.awai.agentaccess` (respecting user revocation; `privapp_allowlist_network.awai.agentaccess.xml` remains unchanged with 0 violations). `LeaseOverlayService` keeps `FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCH_MODAL`; `EscDoubleTapDetector.java` handles `Esc ×2` inside `AgentAccessActivity` and globally via `network.itonami.app/.ScreenNavigationService` (`capabilities=137`) → stop-only `EscStopReceiver`, recording a bounded SHA-256 hash-chained `LeaseAuditLedger.java` entry (ADR-0093 redacted).
- **MCP server & Agent Plugin (`AWAI-4143`)**: see `../mcp/README.md` (`android/desktop/pc-ab-device/mcp/`).
- **Future RC `146+` staging**: include `AwaiAgentAccess` v4 (`1.3`) + both `frameworks/base` patches (`apply-source-patches --param profile=agent-access`), `network.itonami.app` built with `capabilities=137` (`android/desktop/mainline-standard-apps/stage-standard-apps.py` `"itonami"` / `stage-target-files`), and verify upgraded `android.app.role.HOME` via `device-procedures.mts function home-role` / `migrate-home-role`. TCP `5555` stays strictly closed on `user/release-keys` (`AWAI-3682`).
- **Software-gap hardening (`AWAI-4477` / Bot item `1317`, v4 / `versionName 1.3`)**:
  - `LeaseOverlayService.update()` dynamically re-checks `Settings.canDrawOverlays(this)` on ticks (attaching if newly allowed, detaching if revoked mid-lease) and checks `!leaseActive` before `isEscStop` so expired leases are never misattributed to `esc-x2`.
  - `EscStopPolicy.java` verifies broadcast sender identity (`getSentFromPackage()` / `getSentFromUid()`: `network.itonami.app`, self, root, system, or shell only; fail-closed against arbitrary third-party callers) and resets stale pending Esc taps whenever no lease is active.
  - `apps/itonami/src-tauri/gen/android/app/src/main/AndroidManifest.xml` declares `<queries>` visibility for `network.awai.agentaccess` and `ESC_X2_STOP`, and `ScreenNavigationService.kt` dispatches an explicit component broadcast with `BroadcastOptions.makeBasic().setShareIdentityEnabled(true)`.
