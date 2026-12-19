# Awai VM for Apple Silicon

Awai VM is the macOS host app that configures, starts and stops a persistent
Awai OS instance. Awai Home and Store run in the Android guest.

## Quick start

1. Install Android Emulator under `~/Library/Android/sdk`.
2. Run `android/avd/mac-launcher/build.sh` from the repository. Open the
   locally signed macOS 14+ app printed by the script.
3. Choose a storage folder (for example on an external SSD) and specify the
   [Awai ARM64 system image](../README.md) by **Web download URL** (default)
   or switch to **ローカルフォルダ** to pick an already-extracted directory.
4. Click **ダウンロードして準備** to download, verify, extract and validate the
   image, then configure Android data size, vCPU, guest memory and rendering
   mode before clicking **起動**. Restart with the same storage folder, image
   and data size to keep the instance.

## Web download workflow & safety guarantees

In **Web からダウンロード** mode (default), Awai VM first offers the
**バージョン一覧（ota.awai.network）** catalog picker:

- Default catalog URL: `https://ota.awai.network/v1/vm/arm64/builds.json`
  (editable and persisted in `@AppStorage`, fetched without blocking startup or
  on demand via **バージョン一覧を取得** / **再読込**).
- Parses the `awai-vm-arm64-builds/v1` JSON catalog (`abi == "arm64-v8a"`) and
  validates every build entry fail-closed (`id`, HTTPS `url`, 64-hex `sha256`,
  `tagId == "awai"`, `apiLevel` matching `N` or `N.M`).
- When one or more builds are published, displays a **バージョン選択** dropdown
  (`version (buildId / API <apiLevel> / channel / size)`), and selecting a
  version populates the download URL and expected SHA-256 automatically.
- When `builds` is empty (`[]`) or the catalog returns 404 / offline, shows a
  calm status message and leaves manual URL + SHA-256 entry and the
  **ローカルフォルダ** mode fully usable.

Awai VM also accepts any `https://` URL pointing to:

- A multi-version `awai-vm-arm64-builds/v1` catalog (`builds.json`).
- A direct `.zip` archive (such as `awai-arm64-avd.zip`), optionally paired
  with a manual 64-hex SHA-256 digest or a sibling `SHA256SUMS` file in the
  same directory.
- A JSON manifest/pointer (`*.json`), supporting `{ "url", "sha256", "bytes" }`,
  Awai release-manifest `files` entries (`awai.os.release-manifest.v1`), and
  OTA-feed offer arrays.
- A text manifest/pointer (`SHA256SUMS` or `url=` / `sha256=` text pointer).

Managed cache & verification behavior:

- **Storage-local cache**: Downloads stream directly to a `.part` file under
  `<storage>/Awai OS Images/.tmp/` (or `~/Library/Caches/AwaiVM/images/.tmp/`
  when no storage folder is selected yet), keeping large archives off the
  internal boot volume when an external storage folder is chosen.
- **HTTPS-only remote fetches**: Remote URLs, manifest targets, and HTTP
  redirects must use `https://`. Plain `http://` is rejected fail-closed
  (loopback `http://127.0.0.1` / `http://[::1]` / `http://localhost` is only
  permitted when explicitly enabled via `--allow-insecure-localhost` for local
  testing).
- **Fail-closed SHA-256 verification**: Whenever a SHA-256 digest is supplied
  manually, declared in a manifest, or resolved from a sibling `SHA256SUMS`,
  Awai VM computes SHA-256 while streaming and rejects mismatches before
  extraction. Awai-schema manifests (`awai.*`) require a valid SHA-256. If a
  direct `.zip` is downloaded with no digest available anywhere, Awai VM records
  it as unverified and displays an explicit warning with the computed SHA-256.
- **Safe ZIP extraction**: Before extraction, Awai VM parses the ZIP Central
  Directory (including ZIP64) and verifies matching Local File Headers,
  rejecting encrypted entries, Zip Slip (`..`, absolute paths, backslashes, NUL
  bytes), symlinks (`S_IFLNK`), and special files. After extraction into an
  isolated staging directory, it audits the tree with `lstat` and validates
  `source.properties` (`SystemImage.TagId=awai`, `SystemImage.Abi=arm64-v8a`,
  `AndroidVersion.ApiLevel` matching `N` or `N.M`) plus non-empty `system.img`,
  `vendor.img`, `ramdisk.img` and `kernel-ranchu`. Partial and staging files
  are removed on failure or cancellation.
- **Verified cache reuse**: Preparing the same verified archive URL and SHA-256
  reuses the extracted image from `<cache>/<key>/receipt.json` without
  re-downloading.

The Android data partition sets guest capacity. Logs and emulator overhead
consume additional host space. CPU numbers are guest vCPU counts. The GPU
picker defaults to **ホスト GPU（推奨・Vulkan / Metal）** (`-gpu host -feature Vulkan`)
for Apple Silicon hardware acceleration and guest Vulkan Compute, with
**自動選択** (`auto`) and **ソフトウェア描画** (`swiftshader_indirect`) remaining
selectable. Snapshots are disabled, so persistence checks exercise the disk.

## In-VM GPU Paravirtualization (Vulkan Compute over Metal)

Per owner decision (2026-12-06) and `AWAI-4309 v0.2`, LLM inference (Ollama /
`ggml-vulkan`) runs **inside the Awai VM**, not on a host macOS Ollama daemon.
Host-side Ollama (`:11434`) and `adb reverse` runtime bridging have been removed
from Awai VM.

- **Guest Vulkan Compute (`-gpu host -feature Vulkan`)**: When `gpu == .host`,
  Awai VM launches Android Emulator with `-gpu host -feature Vulkan`, enabling
  the guest `vulkan.ranchu.so` (`gfxstream`) Vulkan 1.3 compute driver backed by
  Apple Silicon Metal on the host.
- **Verified host Vulkan ICD selection (`ANDROID_EMU_VK_SELECT_ICD`)**:
  Defaults to `moltenvk` (`MoltenVK_icd.json` -> Apple Silicon Metal), which
  measured **34.97 ± 0.33 tok/s** (`tg51`, **94.1%** of native Apple M4 Metal
  `37.18 tok/s`) and **372.25 ± 2.27 tok/s** (`pp512`, **3.07×** faster than
  4-core guest CPU) on `gemma3-4b-it-q4_k_m.gguf` inside Android 37 ARM64.
  `kosmickrisp` (Mesa KosmicKrisp over Metal 4, **25.61 ± 0.11 tok/s** `tg51`)
  and `auto` remain selectable, with automatic fallback if an ICD file is not
  installed under `~/Library/Android/sdk/emulator/lib64/vulkan/`.
- **Read-only guest readiness diagnostics**: When the VM is running, Awai VM
  reads guest Vulkan properties (`ro.hardware.vulkan`, `android.hardware.vulkan.compute`)
  and installed Awai packages (`network.awai.*`, `network.itonami.*`) without
  opening host ports or cleartext reverse tunnels.

## Awai Drive storage integration

Awai VM enforces AWAI-4118 / JUN-1498 / JUN-1499 live-storage rules fail-closed:

- **APFS-only, no disk-image containers**: Any path inside `.sparsebundle`,
  `.sparseimage`, or `.dmg`, or backed by a non-APFS / exFAT volume, is rejected
  with an actionable Japanese error before starting the VM.
- **External APFS SSD quick-select**: When an external APFS SSD such as
  `/Volumes/261201` is mounted, the launcher offers a one-click button for
  `/Volumes/261201/archive/awai-drive-vm` (keeping `/Volumes/261201` top-level
  limited to `worktrees/` and `archive/` and never mutating storage unless
  clicked).
- **`drive-storage.json` metadata**: Inside `<storage>/Awai OS.vm/`, Awai VM
  writes and verifies `drive-storage.json` (`schema: "awai-vm-drive-storage/v1"`,
  `modelsCacheRelativePath: "Awai Drive/models"`,
  `guestSyncMode: "e2ee-yataverse-local-cache"`, backing volume filesystem and
  free GiB, `sparsebundleProhibited: true`).

## CLI & automated verification

List available ARM64 VM builds from an `awai-vm-arm64-builds/v1` catalog
(defaults to `https://ota.awai.network/v1/vm/arm64/builds.json`):

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts function script --spec awai-vm.list-catalog --binary "/path/to/Awai VM.app/Contents/MacOS/AwaiVM" -- \
  --list-catalog "https://ota.awai.network/v1/vm/arm64/builds.json"
```

Prepare and verify a specific version (or the newest build when `--version-id`
is omitted) from a catalog without launching the GUI:

```sh
node android/desktop/pc-ab-device/osdk/sign-publish.mts validate --action script --spec awai-vm.prepare-catalog --binary "/path/to/Awai VM.app/Contents/MacOS/AwaiVM" -- \
  --prepare-catalog "https://ota.awai.network/v1/vm/arm64/builds.json" \
  --version-id "awai-meiji-arm64-avd-1796540000" \
  --storage "/path/to/storage"
node android/desktop/pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
```

Prepare and verify an image from a direct URL, manifest, or catalog:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action awai-vm-prepare \
  --param 'app=/path/to/Awai VM.app/Contents/MacOS/AwaiVM' \
  --param url=https://example.invalid/awai-arm64-avd.zip \
  --param storage=/path/to/storage \
  --param sha256=SHA256_64_HEX
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

Validate an existing local extracted ARM64 image directory:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function awai-vm-check \
  --param 'app=/path/to/Awai VM.app/Contents/MacOS/AwaiVM' \
  --param mode=validate-image \
  --param 'args=["/path/to/arm64-v8a"]'
```

Probe host Metal GPU capability, Android Emulator Vulkan ICD availability,
effective launch flags (`-gpu host -feature Vulkan`), and optional read-only
guest Vulkan readiness:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function awai-vm-check \
  --param 'app=/path/to/Awai VM.app/Contents/MacOS/AwaiVM' \
  --param mode=probe-gpu \
  --param 'args=["--vulkan-icd","moltenvk"]'
node android/desktop/pc-ab-device/osdk/build-ops.mts function awai-vm-check \
  --param 'app=/path/to/Awai VM.app/Contents/MacOS/AwaiVM' \
  --param mode=probe-gpu \
  --param 'args=["--serial","emulator-5554"]'
```

Validate an APFS Awai Drive storage directory and write/verify
`Awai OS.vm/drive-storage.json`:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts function awai-vm-check \
  --param 'app=/path/to/Awai VM.app/Contents/MacOS/AwaiVM' \
  --param mode=validate-drive-storage \
  --param 'args=["/path/to/storage"]'
```

Run the automated mock-HTTP catalog, download, SHA-256, Zip Slip, symlink,
cache-reuse, HTTPS-enforcement and local-directory test suite, plus the host
GPU / Metal inference bridge / Awai Drive storage verification suite:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action awai-vm-launcher-build
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF   # its summary ends with the built app path
node android/desktop/pc-ab-device/osdk/build-ops.mts function run-tests \
  --param suite=awai-vm-launcher \
  --param 'app=/path/to/Awai VM.app'
```

Use the executable inside the app bundle to run an Awai image over SSH with
the same persistent storage configuration as the graphical launcher:

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action awai-vm-headless \
  --param 'app=/path/to/Awai VM.app/Contents/MacOS/AwaiVM' \
  --param 'args=["/path/to/arm64-v8a","/path/to/storage","6","4","4096","auto","5578"]'
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

The foreground command exits when the guest stops.

## Forecast & host measurement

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
