# Do the apps really work? 30 apps on a virtual Android device (AWAI-4687)

Date: 2026-12-24. Device: a throwaway Cuttlefish (Android 17, `aosp_cf_x86_64_only_phone`) on gad, deleted after each run.
How: the Action `cuttlefish-app-check` with `android/desktop/pc-ab-device/osdk/app-check-plan.json`. Raw results:
[`results.json`](results.json).

Each app was installed from the APK named by its SHA-256, started, used on its main screen, stopped by force directly
after the last step, and started again. "Data found" is checked only where the steps save something.

| App | versionCode | starts | main screen used | data found after a forced stop | problems |
| --- | --- | --- | --- | --- | --- |
| `network.awai.store` | 18 | yes | yes | not checked | unexpected-network, content-autofill.googleapis.com |
| `network.awai.drive` | 1000 | yes | yes | yes | unexpected-network, content-autofill.googleapis.com |
| `network.awai.hozon` | 2000 | yes | yes | yes | unexpected-network, content-autofill.googleapis.com |
| `network.itonami.yotei` | 3000 | yes | yes | **no** | saved-data-not-found-after-forced-stop |
| `network.awai.yotei` | 3000 | yes | yes | **no** | saved-data-not-found-after-forced-stop |
| `network.awai.kagitaba` | 1000 | yes | no | not checked | main-screen-step-failed, not on screen: ~鍵を追加 |
| `network.awai.burauza` | 1000 | yes | yes | not checked | none |
| `network.awai.murakumo` | 1001 | yes | yes | not checked | none |
| `network.awai.murakumo.net` | 1000 | yes | yes | not checked | none |
| `network.awai.gaka` | 1001 | yes | yes | not checked | none |
| `network.itonami.dougaka` | 1000 | yes | yes | not checked | unexpected-network, content-autofill.googleapis.com |
| `network.itonami.torihiki` | 1 | yes | yes | yes | unexpected-network, content-autofill.googleapis.com |
| `network.itonami.hiring` | 1001 | yes | yes | not checked | none |
| `network.itonami.shirohan` | 1 | yes | yes | not checked | none |
| `network.awai.kensaku` | 1000 | yes | yes | not checked | none |
| `network.awai.memo` | 1000 | yes | yes | **no** | saved-data-not-found-after-forced-stop |
| `network.awai.yoro` | 1000 | yes | yes | **no** | saved-data-not-found-after-forced-stop |
| `network.awai.renrakusaki` | 1000 | yes | yes | **no** | saved-data-not-found-after-forced-stop |
| `network.awai.chosei` | 1000 | yes | yes | **no** | saved-data-not-found-after-forced-stop |
| `network.awai.ongaku` | 1000 | yes | yes | **no** | saved-data-not-found-after-forced-stop |
| `network.itonami.torihiki.bot` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.deai` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.registry.assoc` | 1001 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.paymentdrafts` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.securitiesdrafts` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.animeka` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.gameka` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.isco2641` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.mangaka` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |
| `network.itonami.ongakuka` | 1000 | no | – | not checked | not-in-front-after-start, no-x86-64-code |


## Who calls Google, and what does not stop it

Seven small test apps, each a WebView with a page served inside the app and the INTERNET permission, on the same device:

| Page or setting | calls `content-autofill.googleapis.com` |
| --- | --- |
| no input field | no |
| one search field, no form | yes |
| three fields with `autocomplete="off"` | yes |
| four fields and a form | yes |
| the same, `setBlockNetworkLoads(true)` | yes |
| the same, `setSaveFormData(false)` | yes |
| the same, `setImportantForAutofill(NO_EXCLUDE_DESCENDANTS)` | yes |

So the WebView asks as soon as a page has an input field, about 16 KB per start, and these settings do not stop it. The
apps without the INTERNET permission did not connect at all. Not tested yet: a proxy override in the app
(`ProxyController`). The content of the request was not read.

## What the problems mean

- `saved-data-not-found-after-forced-stop`: the app said "saved", but the entry was gone after the restart. The page
  storage of the WebView is written to disk some seconds later. The fix is AWAI-4391.
- `unexpected-network`: the app connected to the internet although its plan says it needs no connection for these steps.
  The only host seen is `content-autofill.googleapis.com`, the form service of the Android WebView.
- `no-x86-64-code`: the APK has code only for 64-bit ARM, so it cannot run on this device. This says nothing about an
  ARM phone. On an x86_64 PC the app does not work.
- `main-screen-step-failed` (Kagitaba): creating the vault needs a screen lock, which this device does not have.

## Limits

Not checked: physical devices, ARM code, sign-in, purchases, anything that needs a server, and long use. Memo, Yoro,
Ongaku, Chosei, Renrakusaki and Kensaku are debug builds from their repositories; the others are the published APKs.
