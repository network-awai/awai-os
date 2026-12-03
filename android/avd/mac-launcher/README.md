# Awai VM for Apple Silicon

Awai VM is the macOS host app that configures, starts and stops a persistent
Awai OS instance. Awai Home and Store run in the Android guest.

1. Install Android Emulator under `~/Library/Android/sdk` and obtain the
   [Awai ARM64 development system image](../README.md). Verify its digest
   against the build receipt and extract the image directory.
2. Run `android/avd/mac-launcher/build.sh` from the repository. Open the
   locally signed macOS 14+ app printed by the script.
3. Select the extracted image directory and a storage folder. Choose Android
   data size, vCPU, guest memory and rendering mode before starting. Restart
   with the same folder, image and data size to keep the instance.

The Android data partition sets guest capacity. Logs and emulator overhead
consume additional host space. CPU numbers are guest vCPU counts. The GPU
picker controls the emulator renderer. Snapshots are disabled, so persistence
checks exercise the disk.

Use the executable inside the app bundle to run an Awai image over SSH with
the same persistent storage configuration as the graphical launcher.

```sh
"/path/to/Awai VM.app/Contents/MacOS/AwaiVM" --headless \
  "/path/to/arm64-v8a" "/path/to/storage" 6 4 4096 auto 5578
```

The foreground command exits when the guest stops.

The launch screen displays an illustrative revenue scenario for the selected
vCPU, guest memory and disk. GPU compute and outbound network contributions
are zero pending qualification. The estimate uses the Yataverse prototype
scenario and has no connection to provider enrollment or job dispatch.

To sample host inventory and traffic without a remote speed test, run
`python3 android/avd/mac-launcher/measure.py '/chosen/folder/Awai OS.vm'` and
save stdout as JSON. The measurement can be loaded locally by the
[Awai VM forecast](https://awai.network/network/os/vm/#forecast). Traffic is
an observation of the default interface; it says nothing about sustained
or billable capacity. No addresses, volume paths or device IDs are exported.
