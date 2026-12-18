# AWAI-4349 item 1328: Agent access pairing code (Cuttlefish, 2026-12-18)

This record covers a **Cuttlefish VM** run only. It is not a 7735HS test and claims no acceptance on a
physical unit. No pairing code, key or address is recorded here. Codes appear only as a short hash
prefix, and addresses as `<ip>`.

## Environment

| Item | Value |
|---|---|
| Host | `gad`, own instance: `base_instance_num=5`, `vsock_guest_cid=49`, own adb server ports, files under `/dev/shm/awai4349` (deleted after the run) |
| Guest | AOSP 17 `aosp_cf_x86_64_only_phone` userdebug, the read-only AWAI-4413 image, 1920×1080 @ 160 dpi. This is **not Awai OS**: Home setup was not run on it |
| App | AwaiAgentAccess built from this PR with aapt2/javac/d8 against android-36 and hidden-API stubs. Hidden constants were checked against the `e0b6e768` tree. Signed with a throwaway key that expires in 2 days, not a release signer. Installed as a privileged system_ext app (`adb remount`, this VM only) with its privapp and hidden-API allowlists |
| Network | Wi-Fi (VirtWifi). The Ethernet framework patch is not in this image |
| Other VMs | The other sessions' Cuttlefish instances (cvd-1, cvd-2, cvd-4) were not touched |

Digests (sha256):

```
794312ee11ef15f972621bf1749e8ecb79cc8fb97eb718a45610c9faa5bb104f  AgentAccessActivity.java (as committed)
437f8d8fec08bedc0436bf8d4706511d2377c18630ab0cbf8309ba13b7d56223  AwaiAgentAccess-1328-test.apk (throwaway key)
1e610178d2dc96c371370b5d78dff7fda0b8b32717465ee69d4b1a150a58c1f6  AwaiAgentAccess-main-test.apk (origin/main 65ec9d9e, baseline)
```

## Results

| Check | Result |
|---|---|
| Baseline, `main` app, guid already set (userdebug runs adbd at boot) | The code showed. **The 7735HS failure did not reproduce here.** On Cuttlefish adbd is already running, so `persist.adb.wifi.guid` exists before Turn on |
| Fixed app, Turn on, untrusted Wi-Fi, prompt answered **after** the 20 s wait | "Allow wireless debugging on this network?" was still open at 24 s. After Allow, the screen showed the code, `Pairing address: <ip>:<port>`, `Connect address: <ip>:<port>`, `adb pair …` and `adb connect …`. Logcat: `pairing session requested`, then `_adb-tls-pairing._tcp` registered on the shown port. The first build missed this case; the fix-up commit handles it |
| Close | `Pairing failed` (cancelled), and the `_adb-tls-pairing._tcp` service was unregistered |
| Reopen while the lease is open (a new instance, like entering from Settings) | A new code (different hash) and a new pairing port showed without pressing Turn on |
| Pair with the code on screen | `adb pair 127.0.0.1:<fwd> <code>` over an adb forward to the shown pairing port printed `Successfully paired`. The screen then said "An agent paired." and showed the next code. The guest's Wi-Fi address cannot be reached from gad, so the port was forwarded over the vsock adb |
| Turn off and forget agents | `adb_wifi_enabled=0`, `lease ended (turned-off)`, pairing service unregistered, no code shown, New code hidden |

## Not shown

- **The 7735HS cause itself.** That unit is a user build with USB debugging off, so adbd starts only
  when wireless debugging turns on. adbd sets `persist.adb.wifi.guid` when its mDNS worker starts
  (`packages/modules/adb/daemon/mdns.cpp` `ReadDeviceGuid`). `AdbPairingThread` reads that property
  and does not start a pairing server without it. The fixed app starts the session only after the TLS
  port exists. A test on the unit is still needed: Ethernet path, a fresh boot with USB debugging off,
  setup step 8 → Show pairing code, the Ready row, and Settings › System › エージェントのアクセス.
- Awai Home setup (agent-home and `HostActivity.openAgentAccess`) did not run on this image. It is
  covered by the agent-home unit tests only.
- The Japanese strings were not rendered on the VM.
