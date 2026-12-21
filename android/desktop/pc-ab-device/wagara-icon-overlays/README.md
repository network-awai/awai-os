# Awai OS Wagara Mon Icon Overlays (AWAI-3595 / RC 146+)

Generated deterministically by `scripts/design/generate-wagara-icons.mts`. Do not hand-edit files in `rro/` or `vectors/`.

## Layout

- `vectors/<appId>/`: Android Adaptive Icon `VectorDrawable` XML sets (`108dp x 108dp`) and `<adaptive-icon>` XML for all 29 inventoried default/initial/standard apps.
- `rro/AwaiWagaraIconOverlay*/`: 14 Soong `runtime_resource_overlay` packages (`product_specific: true`, `android:isStatic="true"`, `android:priority="500"`) targeting verified AOSP/LineageOS 17 launcher icon resources.
- `wagara-icon-overlays.mk`: `PRODUCT_PACKAGES` fragment for one-line inclusion in `device-common.mk` in Awai OS RC `146+`.
- `wagara-icon-overlays.json`: machine-readable index with target packages, resource files, and SHA-256 digests.

## Target Packages Overlaid by RRO (14)

| Module | Target Package | Monochrome |
| --- | --- | --- |
| `AwaiWagaraIconOverlayAperture` | `org.lineageos.aperture` | yes |
| `AwaiWagaraIconOverlayContacts` | `com.android.contacts` | yes |
| `AwaiWagaraIconOverlayDeskClock` | `com.android.deskclock` | yes |
| `AwaiWagaraIconOverlayDialer` | `com.android.dialer` | yes |
| `AwaiWagaraIconOverlayDocumentsUI` | `com.android.documentsui` | yes |
| `AwaiWagaraIconOverlayEtar` | `org.lineageos.etar` | no (matches upstream) |
| `AwaiWagaraIconOverlayExactCalculator` | `com.android.calculator2` | yes |
| `AwaiWagaraIconOverlayGlimpse` | `org.lineageos.glimpse` | yes |
| `AwaiWagaraIconOverlayJelly` | `org.lineageos.jelly` | yes |
| `AwaiWagaraIconOverlayMessaging` | `com.android.messaging` | yes |
| `AwaiWagaraIconOverlayRecorder` | `org.lineageos.recorder` | yes |
| `AwaiWagaraIconOverlaySettings` | `com.android.settings` | yes |
| `AwaiWagaraIconOverlayTwelve` | `org.lineageos.twelve` | yes |
| `AwaiWagaraIconOverlayUpdater` | `org.lineageos.updater` | no (matches upstream) |

## Wiring in Awai OS RC 146+

Copy `rro/AwaiWagaraIconOverlay*` into the device overlay tree (for example `device/virt/virtio-common/wagara-icon-overlays/`) and include the generated makefile fragment in `device-common.mk`:

```text
include $(COMMON_PATH)/wagara-icon-overlays/wagara-icon-overlays.mk
```

Note: Awai Home, Itonami Store, Murakumo, Itonami, Drive, Gaka, Dougaka, and Agent Access are intentionally not overlaid here so existing APK signers and `android/tests/launcher-icons.py` checks remain intact. Their generated `VectorDrawable` XMLs live under `vectors/<appId>/` for adoption in each owning repository.

Full design specification and 29-app inventory: `docs/otehon/wagara-default-app-icons-20261221.md`.
