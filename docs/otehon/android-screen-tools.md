# Itonami screen controls on Awai Android

Open **画面操作** from Manimani or Itonami Agent. Android asks which screen or
app to share before each recording. The recorder captures video for up to
five minutes and publishes a finished MP4 through Android MediaStore in
**Movies/Awai**. Stop from Itonami, the recording notification, or the Android
screen-sharing indicator. The OS applies its existing protected-content
and capture policies.

Home and Android Settings open after an Android confirmation. Recent Apps
also needs the optional Itonami screen navigation service enabled in Android
accessibility settings. The service has no window-content or gesture capability.

The Manimani composer recognizes exact text commands on Android:

| Command | Action |
| --- | --- |
| `/screen record` | Open the Android screen-sharing prompt |
| `/screen stop` | Stop the recording and finalize the MP4 |
| `/screen home` | Open Home |
| `/screen recents` | Open Recent Apps |
| `/screen settings` | Open Android Settings |

A typed command stays on the device. The latest Bot reply can offer the same
exact command as a button. The reply has no execution authority. The host
accepts allowlisted actions and handles confirmation locally.
Recordings contain video only and stay on the device. Screen controls do not
expose Android view contents, credential fields, gesture injection, or a
recording attachment to Agent history.

Design: [editable Awai panel](https://www.figma.com/design/umqCqP5KSjLWh9fhCI1HaN?node-id=337-751).
Tracking: [AWAI-3499](https://linear.app/kotobalabs/issue/AWAI-3499).

## Capture protection during authentication

Itonami waits for its Android window to commit a secure frame before mounting
sign-in. This covers first and returning sign-in, phone-link QR and confirmation
code, and local wallet address, challenge and signature fields. Local wallet
provider signing also holds its own guard until the request settles. When the
last sensitive surface leaves, Android commits the updated WebView before
clearing the flag. A replacement WebView document retires the previous
document’s guards after drawing, including during reload.

Entering the first sensitive surface stops capture and discards unpublished
output. The screen tools return `stopped-sensitive-surface` when this interrupts
a starting, recording or saving session. A previously completed recording stays
in Movies/Awai. Android permission results that arrive after a protected
transition are canceled, even if the view has already closed.

### Shipped boundaries

| Category | Itonami Android call site at baseline `08152f4a3b66415351d591c5d8bc4a84aba33e76` |
| --- | --- |
| Authentication | `shell/main.cljs` enters `shell/setup.cljs` sign-in from Account Connect and returning sign-in. Phone approval renders its QR and comparison code in that view. `use-host-account` reads a verified Awai Home session via `readHostAccount` without an Itonami credential prompt. |
| Passkey and WebAuthn signing | `src/link/main.cljs` uses `navigator.credentials.create/get` in the phone-browser ceremony at the canonical `https://awai.network/link/`. Itonami protects its local link UI and verifies the signed response in `src/identity/link.js`. The phone browser owns the remote ceremony. |
| Wallet and recovery seed | `local-wallet` displays the signing challenge and accepts the resulting signature. Its provider path calls `signWithProvider` (`eth_requestAccounts`, `eth_chainId`, `personal_sign`). The enrolled wallet or external provider owns its own UI. No recovery-seed disclosure view is present in Itonami Android at this baseline. |
| API key or token management | No shipped Itonami Android view or user action at this baseline. |
| RESET-04 reauthentication | No shipped Itonami Android RESET-04 action at this baseline. Returning sign-in covers Itonami entry after expiration or sign-out. |

### Isolated Android recording admission

Use an unlocked, interactive test device with working SystemUI screen-sharing
consent and video encoding. Open Manimani or Itonami Agent with an authorized
disposable account. The unauthenticated local conversation does not mount the
recording panel or dispatch the typed recording command. Use normal app
authentication, such as a disposable wallet signing the local challenge if the
test must stay offline. Leave sign-in before starting the recording control.

Start from the resumed app and approve the real Android sharing picker for
each capture. The service may start only after a successful activity result.
It enters the `mediaProjection` foreground service type before redeeming the
grant and uses each grant for one virtual display. Keep the display unlocked.
Confirm `recording` status and an active Itonami projection before triggering
the sensitive transition. A null projection before that transition means the
recording prerequisite was unobserved. Retain picker, activity result,
foreground-service and recording status evidence as applicable. Use a
separate normal stop and playback control. Keep platform capture protection
and consent enforced throughout.

[Android media projection guidance](https://developer.android.com/media/grow/media-projection)

### Android evidence for AWAI-3510 P23-N25

Use disposable accounts and synthetic markers only. Keep the raw run private
until the capture and marker checks pass. Bind the run to the full Git SHA from
a clean tracked checkout, the embedded `itonami-bundle.json` revision and shell
tree in that build, the APK SHA-256, package and version, compiled APK ABI
(from ZIP `lib/<abi>/` entries), device ABI, and the APK certificate SHA-256
from `apksigner verify --print-certs`. Verify the installed base APK digest
against the tested artifact. Keep the build log, test logs, inventory queries and
any captures under the same run identifier and checksum the evidence files.

1. In normal Manimani or Itonami Agent conversation, record a distinct public
   test marker and stop. Verify a playable MP4 in Movies/Awai whose frames show
   that marker. Keep this recording as a control and record the current MediaStore
   and directory inventories, including pending rows.
2. Start another capture with a disposable authenticated account. Keep capture
   active, sign out, and open Account Connect to enter sign-in. With test
   instrumentation or a trusted local WebView test harness, read
   `awai_screen_tools` status at entry and after late callbacks. Expect
   `stopped-sensitive-surface`, the recording notification gone, and no active
   Itonami projection. Test approval pending, active recording and asynchronous
   saving separately. For approval pending, deliver the old approval after exit
   and verify no projection starts. For saving, hold the copy before publication
   and release it after sensitive entry.
3. While protected, put a unique synthetic marker in the local-wallet signature
   field without submitting. Exercise system screenshot, Recents and an
   independent authorized screen capture. Confirm the secure window and zero
   exposed marker frames through visual inspection or OCR. Compare MediaStore
   including pending rows, Movies/Awai and app-private `screen-*.mp4` cache
   inventory before and after sensitive entry and late callbacks. Expect no new
   published or pending item and no leftover temporary MP4. Scan evidence logs
   and extracted images or video frames for the marker before sharing.
4. Leave sign-in for normal content, verify secure-window release, and repeat
   the normal recording and playback control. When signing overlaps sign-in
   exit, verify the window stays protected until the signing request settles.
   Reload from protected sign-in and verify normal capture is usable once the
   replacement document shows ordinary content.

Node and compiled shell tests provide simulated bridge and rendering evidence.
The Android build binds the native sources to an APK. Runtime capture claims
require the Android observations above. Record the result under
`gates.g5.noPlaintextPiiOrSecrets` in the existing quality gate schema, with
`null` for an unmeasured run and `false` for a failed run. This change is
independent of the v1003 → v1004 update approval.

[AWAI-3510 P23-N25 draft](https://linear.app/kotobalabs/issue/AWAI-3510#comment-7d21d447)
