# AWAI-4477: Manimani Live Phase 2–3, Android side (Cuttlefish, 2026-12-18)

What this record shows, and what it does not. Everything here ran on a **Cuttlefish VM**, not on a
7735HS or any other physical unit. No real-device acceptance is claimed.

## Environment

| Item | Value |
|---|---|
| Host | `gad` (bare-metal KVM), own instance: `base_instance_num=4`, `vsock_guest_cid=48`, own adb server port, files under `/dev/shm/awai4477` |
| Guest | AOSP 17 `aosp_cf_x86_64_only_phone` userdebug, `CP4A.261205.010`, API 37, 1920×1080 @ 160 dpi, `gpu_mode=guest_swiftshader` |
| Image | copy of the AOSP 17 image used by AWAI-4413 runs. It is **not Awai OS**: no Awai Home, Store, setup wizard, signed ROM or OTA |
| Source | awai-os `origin/main` `57ac500a` plus this change; device-tested sources match the committed files byte for byte (sha256 below) |
| Other VMs | the two Cuttlefish instances of other sessions on gad were not touched |

Device-tested source digests (sha256):

```
8def2e6c1973ce46a1e67c0b43496164315d031e71e0c01a9f60a7c6e72aff83  ScreenHierarchyPolicy.kt
478492ce0ad5d70f1872f597d4b5ee6133116f7fc6b5fc6a22c6522dbf8f273a  ScreenNavigationService.kt
da198bc20799bcf17d6cc900a2f92f5c8a3b752957f7c4013041615ea11fdc8c  VoiceActivity.kt
c86d27f07d6ce874819c7e65c5dcfa8d5b75927752a568a1355f46b554964d67  BargeInMonitor.kt
9d1264c4e63ac8b9cb2510e5dc493f017c6886434cb298b12d172cee587a6892  AwaiAgentAccess-4477-test.apk (throwaway test key, not a release signer)
```

## 1. ScreenNavigationService hierarchy (Phase 2)

Harness: `tests/manimani-live-android` (`HarnessActivity` = plain text, password field, typed field;
`SecureActivity` = the same with `FLAG_SECURE`). The service was enabled in accessibility settings
(`capabilities=129`: retrieve window content + take screenshot, the latter used only as a FLAG_SECURE probe).

| Check | Result |
|---|---|
| Normal window | `secure: not-secure`; `PUBLIC-LABEL-4477 hello` present; password and typed text absent (`redactedCount: 2`) — `hierarchy-normal.json` |
| **FLAG_SECURE negative test** | harness window `secure: secure`; `SECURE-SECRET-4477`, `PASSWORD-4477`, `TYPED-4477` all absent; structure kept (`redactedCount: 4`) — `hierarchy-secure.json`; `screencap` of the same screen is black — `screen-secure.png` |
| Bounds | normalized to Layer A `viewBox 0 0 1000 1000` |
| Egress | snapshot carries `egressPermitted: false`; nothing is sent off the device |

## 2. awai-speech parallel VAD / barge-in (Phase 2)

`bargein-runs.jsonl`, 5 runs each, 3 s TTS-like tone through `AudioTrack` (USAGE_ASSISTANT) with
`BargeInMonitor` capturing in parallel (VOICE_COMMUNICATION, input type 15 = Cuttlefish built-in mic).

| Check | Result |
|---|---|
| Forced interrupt at 1 s: time from interrupt to track paused + flushed | 1.30, 1.39, 1.45, 1.30, 1.49 ms (all < 30 ms target) |
| No interrupt: false onset from our own playback | 0 / 5 (all 132 300 frames played) |
| Platform AEC / NS | enabled on all 10 runs |

Not shown: the stop time is the API-call latency (pause + flush), **not** acoustic latency at a speaker,
and the onset was injected, not detected from a person's voice. Cuttlefish has no physical microphone;
real-voice onset, AEC quality and speaker-to-silence latency need a physical unit with a microphone.

## 3. AgentAccess lease + Layer B overlay (Phase 3)

Installed as a privileged system_ext app (`adb remount` on this VM only) with its privapp and hidden-API
allowlists. `MANAGE_DEBUGGING`, `WRITE_SECURE_SETTINGS`, `USE_EXACT_ALARM`, `FOREGROUND_SERVICE_SPECIAL_USE`,
`HIDE_OVERLAY_WINDOWS`, `RECEIVE_BOOT_COMPLETED` granted. Wi-Fi path (VirtWifi); the Ethernet framework
patch is not in this image.

| Check | Result |
|---|---|
| Turn on → lease | `leaseActive=true`, `leaseMs=1800000`, exact `ELAPSED_WAKEUP` alarm at +30 min (`dumpsys alarm`) |
| Consent screen during lease | bar hidden (`overlay=hidden-consent-visible`); window carries `HIDE_NON_SYSTEM_OVERLAY_WINDOWS`; buttons keep `setFilterTouchesWhenObscured` — `aa-3-consent-lease-on.png` (pairing address and code masked) |
| System consent dialog ("Allow wireless debugging on this network?") | our bar not drawn over it |
| Home during lease | red Layer B bar with Stop — `aa-4-home-overlay-top.png`, Japanese `aa-7-ja-home-overlay-top.png` |
| Stop on the bar | `adb_wifi_enabled=0`, alarm cancelled, service and overlay window gone, `last_end_reason=stopped` — `aa-5-after-stop-top.png` |
| Lease expiry (alarm intent delivered by root) | `adb_wifi_enabled=0`, `last_end_reason=expired` |
| Reboot during lease | after boot `adb_wifi_enabled=0`, `last_end_reason=reboot`, no overlay window |
| Readback | `adb shell dumpsys activity service network.awai.agentaccess/.LeaseOverlayService` (schema `awai.agent-lease-readback.v1`, no keys or codes) |

Not shown / open:
- `POST_NOTIFICATIONS` default grant (`default-permissions_network.awai.agentaccess.xml`) applies at first
  boot only; on this already-booted VM it was granted with `pm grant`. First-boot grant is unverified.
- The overlay bar needs the `SYSTEM_ALERT_WINDOW` app-op. A privileged app does not get it by default; it
  was set with `appops set` for this test. Without it the bar is not drawn (`overlay=unavailable-no-overlay-permission`)
  and the ongoing notification with Stop is the indicator. How the shipping image grants the app-op is open.
- Physical 7735HS acceptance (serial, ABI, image hash, physical mic, `Esc`×2 stop, audit receipt) is not done.
