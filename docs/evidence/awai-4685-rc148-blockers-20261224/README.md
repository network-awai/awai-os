# RC 148 Residual Blockers & Burauza PR #19 Verification (2026-12-24, AWAI-4685)

Parent issue: `AWAI-4683` (`item 1550`). Base commit: `2d0d4f9b9e2cbd234708f4c67d59e07731ee0b16` (`network-awai/awai-os#1409`).
Machine-readable run records, validate receipt, verdicts, and digests live in [runs.json](runs.json).
No private key material, tokens, or `store/site/` modifications are included.

## Status of the 5 Residual Blockers (+ Burauza PR #19)

| Item | Status | Fix / Finding |
| --- | --- | --- |
| 1. `AwaiShellPlugin.kt` (`put("events", null)`) | **Fixed & Verified** | Changed to `JSONObject.NULL` in `apps/yotei/.../AwaiShellPlugin.kt` (and `network-awai/app-yotei#34`, merged at `cf728c90d1c8c9399a7b90877ab143c04996a702`, also fixing the off-by-one `awai-system-bars` `srcDir` in `build.gradle.kts:41`). Verified zero sibling `put(..., null)` occurrences in `apps/`. Rebuilt x86_64 APK (`09e67eb73516a31c93f4645b487f0f6ee60a1c8ffea6e491ac285719a201f8dd`) renders clean Japanese calendar UI with zero error banner on Cuttlefish instance 8 (`10-yotei-fixed.png`). |
| 2. Store v18 expiry, `Catalog.java`, key custody, `ota.awai.network` 404 | **Unsigned v19 Staged; APK signing requires `op`** | Reconciled `Catalog.java` to support `network.awai.burauza` and 6–7 unique F-Droid catalog IDs (`drive` / `hozon` transition). Added `--refresh-catalog-keychain` to `android/build.py` (with `sign-publish.mts` support) using non-extractable `21mbp` Keychain trust keys (`awai-store-catalog-20261217`, seq-3 root `90e7742d…`, zero Touch ID). Built and staged `/Volumes/Extreme SSD/261201-development/awai-148-rc/AwaiStandardItonamiStore-v19-unsigned.apk` (`4fdf53f1307e2e7efaa2ad5adf633dd357d6e3eefbb009e3f7418d44cec12852`, rev `19`, expires `2027-01-23T13:37:52Z`). **Owner gate**: APK signer `424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5` is NOT in `delegated-sign.py` or `21mbp` Keychain (`network.itonami.syachi.store` is separate), so final signing requires 1Password Touch ID in `item 1550`. **`ota.awai.network` 404**: `deploy/ota-feed/src/fdroid-release.js:2` sets `export const FDROID_RELEASE = null;` until an `op`-signed F-Droid v2 index is produced with `deploy/fdroid/prepare-release-assets.py`. |
| 3. `compose-rc-factory` pin alignment | **Documented** | Updated `android/desktop/pc-ab-device/osdk/README.md` to direct RC 147/148+ work to `#1408`'s dynamic `compose-fleet-factory` Action while documenting `compose-rc-factory` as the historical `1796450117` (AWAI-4316) Action with immutable empty partition templates. |
| 4. `AwaiLauncher` left-rail/taskbar overlap | **Fixed & Unit-Tested** | Updated `android/desktop/mainline-generic/itonami-launcher/ItonamiTaskbar.java` so `hasFullscreenForegroundTask()` hides the left rail when visible `ACTIVITY_TYPE_HOME` is `network.awai.home` (retaining it for QuickstepLauncher/Overview) and replaced `isFullWidthFreeform` with `overlapsRailFreeform`. Verified in `test_source_appliers.py` (`20/20 OK`). Note: AOSP 17 Cuttlefish stock image uses Quickstep rather than AwaiLauncher overlay, so live rail rendering awaits the built RC 148 image. |
| 5. Rootable Cuttlefish clock-expiry QA | **Verified (with signer caveat)** | Executed `cuttlefish-store-yotei-qa.20261224135025` (validate receipt `c2aa2990e4a787bdf464f79c182405bd6a8411f9c4fd44142de6a033060ca6e5`) on rootable `aosp_cf_x86_64_only_phone:17/CP4A.261205.010/eng:userdebug/test-keys` (`uid 0`), instance 8 (`runtimeRemoved: true`, `crashLines: 0`). Store v18 dead-ended at epoch `1798416000` (`2026-12-28 UTC`) with no recovery button (`21-store-v18-expired.png`). Store v19 displayed `Signed catalog revision 19 (valid until 2027-01-23)` at current time (`22-store-v19-now.png`) and displayed `Installation paused` **with the `Check signed catalog` recovery button** at epoch `1801440000` (`2027-02-01 UTC`, `23-store-v19-expired.png`). |
| Extra: Burauza PR #19 (`b48451c2…`) | **Fixed & Verified** | Verified restaged `/Volumes/Extreme SSD/261201-development/awai-148-rc/AwaiStandardBurauza-v1000-signed.apk` (`b48451c2ed8a645007763a8a273bd7fab209ff45d2aeddd7cd975f46ae584a5f`, signer `3c60dcdb…`). Cold `ACTION_VIEW https://auth.awai.network/` resolved to `network.awai.burauza/.MainActivity`, launched in `205ms` with zero fatal crashes, and rendered the live Kotoba Cloud sign-in page (`15-burauza-auth.png`) instead of the empty `履歴` screen. |

## Store v19 Visual Caveats (Observed in `22-store-v19-now.png`)

1. **Empty app list under throwaway test signer (expected fail-closed)**: Because `store-v19-unsigned.apk` was signed with a throwaway debug key for Cuttlefish testing, `AccountGate.store()` rejected `network.itonami.yotei` (`hostSigner != 424f814d…`). Once `item 1550` signs `AwaiStandardItonamiStore-v19-unsigned.apk` with the real `424f814d…` signer, `catalog.matchesBundledCalendar(app)` and `noDeclaredOperations(app)` hold and `Yotei` will display; **post-signature verification of Yotei visibility in Store v19 remains to run after signing**. `network.itonami.torihiki` remains intentionally hidden by `AWAI-181` (`#562`, `AccountEligibility.REVIEWED_TARGETS = Collections.emptyMap()`).
2. **English UI on Cuttlefish**: `main` added `AWAI-4258` i18n (`resolveStoreLocale(locale)`), so Store v19 follows AOSP 17's `en-US` system locale whereas RC 147 Store v18 was hard-coded Japanese.
3. **Automation label note**: `uiautomator` did not emit WebView body text nodes for `v19RecoveryButton` or `burauzaNotEmptyHistory`, so visual verification was completed directly from the captured screenshots (`10-yotei-fixed.png`, `15-burauza-auth.png`, `20-store-v18-now.png`, `21-store-v18-expired.png`, `22-store-v19-now.png`, `23-store-v19-expired.png`).

## Checks Executed

- `OnlinePinsTest`: `50/50`
- `CatalogOnlinePinsCheck`: `32/32`
- `CreatorCatalogCheck`: `28/28`
- `SoudanBengoshiCatalogCheck`: `34/34`
- `android/tests/qa-itonami-build.py`: `15/15 OK`
- `android/desktop/test_source_appliers.py`: `20/20 OK`
- `build-ops.test.mts`: `45/45 PASS`
- `app-yotei`: `test:node` `34/34`, `vitest` `65/65`
- `deploy/fdroid/test_prepare_release_assets.py`: could not run on Mac (`fdroidserver` package not installed).
- `osdk-coverage`: zero new gaps across modified files (only pre-existing `#1404` entries in untouched `docs/otehon/store-site-dns-cutover-runbook.md`).
