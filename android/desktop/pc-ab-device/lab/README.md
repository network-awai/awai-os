# Lab: one OTA cycle over wireless adb

`ota_cycle.py` applies an already signed OTA ZIP to a lab device and checks the result, with no
person at the device:

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec ota-cycle -- \
  --zip Awai-Meiji-7735HS-<build>-full.zip --expect-build <build> --log run-<date>
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

It finds the device with `adb mdns services`, pushes the ZIP to `/sdcard/Download`, drives the
Updater's "Install local update" with `uiautomator dump` and `input tap`, waits for "Update pending
reboot", reboots, reconnects on the new port and checks the build, the slot change, verified boot
`green` and the boot-success mark. Every step goes to `cycle.jsonl` in the log directory. Exit code 0
means every check passed.

What it does not do:

- It makes no signature and reads no key. Signing a new build stays a separate, approved step.
- It does not enter a lock-screen credential and presses no dialog other than the Updater's own.
- It does not pair. After `/data` is wiped (a Recovery reinstall), a person sets up Wi-Fi and
  wireless debugging pairing again.

Measured on the 7735HS on 2026-12-06 (AWAI-4303): 1796450121 → 1796450121 (the Updater offers the
same build), slot `_b` → `_a`, verified boot green, 2 min 31 s from start to result, no person
involved. This is a lab tool: it is not part of a build, a gate or the customer update path.

## KVM helper

`comet-kvm.js` drives a GL.iNet Comet KVM from a browser tab that is already signed in to it:
restart the PC, pick the virtual media in the firmware boot menu, connect or disconnect the media.
The steps and the wiring are in
[the remote OTA debug guide](../../../../deploy/ota-feed/REMOTE-OTA-DEBUG.md#comet-での-install-と復旧).
It was run on a Comet (RM1V2) on 2026-12-06 and not yet on a Comet Q.

## Fleet server

`fleet-server.py devices/fleets/FLEET.json --state DIR --images DIR --listen 10.10.10.22:8777` is the
factory LAN server for the fleet installer (AWAI-4316). It registers each unit from its probe through
`gen-device-json.py` and answers plain `id=` / `address=` data, records `/report/<step>` progress per unit,
shows every unit at `/status`, and serves only the fleet image file. It writes only its own state
directory, signs nothing and reads no key.

