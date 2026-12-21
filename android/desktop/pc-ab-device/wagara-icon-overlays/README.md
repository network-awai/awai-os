# Awai OS Wagara Mon Icon Overlays (AWAI-3595 / RC 148+)

Generated deterministically by `scripts/design/generate-wagara-icons.mts`. Do not hand-edit files in `rro/`, `vectors/`, or `patches/virtio-common-awai-wagara-icon-overlays.patch`.

## Layout

- `vectors/<appId>/`: Android Adaptive Icon `VectorDrawable` XML sets (`108dp x 108dp`) and `<adaptive-icon>` XML for all 33 inventoried default/initial/standard apps with owner-approved classical Japanese kamon motifs (pure cubic Bezier `<path>`, strict uniqueness across SVG, mono SVG, foreground VectorDrawable, and central symbol paths; Candidate H double-wave is exclusive to `network.itonami.app`).
- `rro/AwaiWagaraIconOverlay*/`: 22 Soong `runtime_resource_overlay` packages (`product_specific: true`, `android:isStatic="true"`, `android:priority="500"`).
- `wagara-icon-overlays.mk`: `PRODUCT_PACKAGES` fragment for one-line inclusion in `device-common.mk` in Awai OS RC `148+`.
- `wagara-icon-overlays.json`: machine-readable index with target packages, modes (`adaptive-layers`, `mipmap-vector`, `drawable-vector`), target names, resource files, and SHA-256 digests.

## Target Packages Overlaid by RRO (22)

| Module | Target Package | Mode / Resource | Notes |
| --- | --- | --- | --- |
| `AwaiWagaraIconOverlayAperture` | `org.lineageos.aperture` | `adaptive-layers` (bg/fg/mono) | RC 146 `[x]` |
| `AwaiWagaraIconOverlayContacts` | `com.android.contacts` | `adaptive-layers` (bg/fg/mono) | Phone/tablet target |
| `AwaiWagaraIconOverlayDeskClock` | `com.android.deskclock` | `adaptive-layers` (bg/fg/mono) | RC 146 `[x]` |
| `AwaiWagaraIconOverlayDialer` | `com.android.dialer` | `adaptive-layers` (bg/fg/mono) | Phone/tablet target |
| `AwaiWagaraIconOverlayDocumentsUI` | `com.android.documentsui` | `adaptive-layers` (bg/fg/mono) | `android:targetName="DocumentsUICustomization"` + `documentsui-overlayable-launcher-icons.patch` |
| `AwaiWagaraIconOverlayDougaka` | `network.itonami.dougaka` | `mipmap-vector` (`ic_launcher.xml`) | Upgraded to 風車紋 (kazaguruma pinwheel); replaces stock Tauri PNG |
| `AwaiWagaraIconOverlayDougakaPreview` | `network.itonami.dougaka.preview` | `mipmap-vector` (`ic_launcher.xml`) | Upgraded to 風車紋 (companion preview package) |
| `AwaiWagaraIconOverlayEtar` | `org.lineageos.etar` | `adaptive-layers` (bg/fg) | Upgraded to 三日月・朔望 (crescent & lunar phase); RC 146 `[x]` |
| `AwaiWagaraIconOverlayExactCalculator` | `com.android.calculator2` | `adaptive-layers` (bg/fg/mono) | RC 146 `[x]` |
| `AwaiWagaraIconOverlayGaka` | `network.awai.gaka` | `drawable-vector` (`gaka_icon.xml`) | Matches `AwaiStandardGaka.apk` `@drawable/gaka_icon` |
| `AwaiWagaraIconOverlayGlimpse` | `org.lineageos.glimpse` | `adaptive-layers` (bg/fg/mono) | RC 146 `[x]` |
| `AwaiWagaraIconOverlayJelly` | `org.lineageos.jelly` | `adaptive-layers` (bg/fg/mono) | RC 146 `[x]` |
| `AwaiWagaraIconOverlayKaisha` | `network.itonami.kaisha` | `mipmap-vector` (`ic_launcher.xml`) | Upgraded to 角井桁 (kaku-igeta well-curb crest) |
| `AwaiWagaraIconOverlayMessaging` | `com.android.messaging` | `adaptive-layers` (bg/fg/mono) | Phone/tablet target |
| `AwaiWagaraIconOverlayMurakumo` | `network.awai.murakumo` | `mipmap-vector` (`ic_launcher.xml`) | Distinct cloud + 3-node bus (not double-wave) |
| `AwaiWagaraIconOverlayMurakumoNet` | `network.awai.murakumo.net` | `mipmap-vector` (`ic_launcher.xml`) | Distinct cloud + transfer arrow |
| `AwaiWagaraIconOverlayRecorder` | `org.lineageos.recorder` | `adaptive-layers` (bg/fg/mono) | RC 146 `[x]` |
| `AwaiWagaraIconOverlayReuse` | `network.itonami.reuse` | `mipmap-vector` (`ic_launcher{,_round}.xml`) | Replaces plain 3-node blue icon |
| `AwaiWagaraIconOverlaySettings` | `com.android.settings` | `adaptive-layers` (bg/fg/mono) | RC 146 `[x]` |
| `AwaiWagaraIconOverlayThemePicker` | `com.android.wallpaper` | `adaptive-layers` (bg/fg) | System wallpaper/theme app |
| `AwaiWagaraIconOverlayTwelve` | `org.lineageos.twelve` | `adaptive-layers` (bg/fg/mono) | RC 146 `[x]` |
| `AwaiWagaraIconOverlayUpdater` | `org.lineageos.updater` | `adaptive-layers` (bg/fg) | RC 146 `[x]` |

## Wiring in Awai OS RC 148+

Copy `rro/AwaiWagaraIconOverlay*` into the device overlay tree (for example `device/virt/virtio-common/wagara-icon-overlays/`) and include the generated makefile fragment in `device-common.mk`:

```text
include $(COMMON_PATH)/wagara-icon-overlays/wagara-icon-overlays.mk
```

Note: Awai Home, Itonami Store, Itonami, Drive, and Agent Access are not overlaid via RRO:
- `network.awai.store` (`AwaiStandardItonamiStore.apk` vc=18) references `@android:drawable/ic_menu_today` (framework resource); adding an RRO on vc=18 would fail with `STATE_NO_IDMAP`. Its Home tile is styled directly in `android/agent-home/agent-home.css` using `assets/app-icons/network.awai.store.svg`, and the Appearance (`外観`) Home tile uses `assets/app-icons/com.android.wallpaper.svg`.
- `network.itonami.app` keeps the approved Candidate H double-wave exclusively, and `network.awai.drive` already renders its distinct three-warehouse wagara crest.
- Existing `android/store/res/`, `apps/murakumo/.../res/`, `apps/itonami/.../res/`, `android/yotei/res/`, and `otehon/branding/awai-desktop-logo.png` remain untouched so `android/tests/launcher-icons.py` stays green.

Full design specification, duplicate-package audit, and 33-app inventory: `docs/otehon/wagara-default-app-icons-20261221.md`.
