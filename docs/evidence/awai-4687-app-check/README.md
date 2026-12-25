# Do the apps really work? 31 apps on a virtual Android device (AWAI-4687)

Date: 2026-12-24; rows of Yotei, Memo, Yoro, Chosei, Kensaku, Renrakusaki and Otegami: 2026-12-25 with their repaired builds.
Device: a throwaway Cuttlefish (Android 17, `aosp_cf_x86_64_only_phone`) on gad, deleted after each run.
How: the Action `cuttlefish-app-check` with `android/desktop/pc-ab-device/osdk/app-check-plan.json`. Raw results:
[`results.json`](results.json).

Each app was installed from the APK named by its SHA-256, started, used on its main screen, stopped by force as soon
as it showed the saved entry, and started again. "Data found" is checked only where the steps save something.

| App | versionCode | starts | main screen used | data found after a forced stop | problems |
| --- | --- | --- | --- | --- | --- |
| `network.awai.store` | 18 | yes | yes | not checked | unexpected-network, content-autofill.googleapis.com |
| `network.awai.drive` | 1000 | yes | yes | yes | unexpected-network, content-autofill.googleapis.com |
| `network.awai.hozon` | 2000 | yes | yes | yes | unexpected-network, content-autofill.googleapis.com |
| `network.itonami.yotei` | 4000 | yes | yes | yes | none |
| `network.awai.yotei` | 4000 | yes | yes | yes | none |
| `network.awai.kagitaba` | 1000 | yes | no | not checked | main-screen-step-failed, not on screen: ~鍵を追加 |
| `network.awai.burauza` | 1000 | yes | yes | not checked | none |
| `network.awai.murakumo` | 1001 | yes | yes | not checked | none |
| `network.awai.murakumo.net` | 1000 | yes | yes | not checked | none |
| `network.awai.gaka` | 1001 | yes | yes | not checked | none |
| `network.itonami.dougaka` | 1000 | yes | yes | not checked | unexpected-network, content-autofill.googleapis.com |
| `network.itonami.torihiki` | 1 | yes | yes | yes | unexpected-network, content-autofill.googleapis.com |
| `network.itonami.hiring` | 1001 | yes | yes | not checked | none |
| `network.itonami.shirohan` | 1 | yes | yes | not checked | none |
| `network.awai.kensaku` | 2000 | yes | yes | yes | none |
| `network.awai.memo` | 2000 | yes | yes | yes | none |
| `network.awai.yoro` | 2000 | yes | yes | yes | none |
| `network.awai.renrakusaki` | 2000 | yes | yes | yes | none |
| `network.awai.chosei` | 2000 | yes | yes | yes | none |
| `network.awai.ongaku` | 1000 | yes | yes | yes | none |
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
| `network.awai.otegami` | 2000 | yes | yes | yes | none |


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
apps without the INTERNET permission did not connect at all. The content of the request was not read.

One thing does stop it: a proxy override in the app. A second pair of test apps loaded `https://awai.network/` and showed
the same form. The one that sends every host except its own to a closed local port (`ProxyController` of
`androidx.webkit`, reverse bypass list) connected only to `awai.network`; the one without it also called
`content-autofill.googleapis.com`.

## What the problems mean

- `save-not-shown`: the steps ran, but the app never showed the entry. This says nothing about lost data.
  The Yotei builds of catalog r115 and an early Renrakusaki build had it; Yotei 0.4.0 (catalog r116) and the repaired
  Renrakusaki do not.
- `unexpected-network`: the app connected to the internet although its plan says it needs no connection for these steps.
  The only host seen is `content-autofill.googleapis.com`, the form service of the Android WebView.
- `no-x86-64-code`: the APK has code only for 64-bit ARM, so it cannot run on this device. This says nothing about an
  ARM phone. On an x86_64 PC the app does not work.
- `main-screen-step-failed` (Kagitaba): creating the vault needs a screen lock, which this device does not have.

## A stop right after saving loses data (AWAI-4391)

Reading the screen takes over two seconds, so the check above cannot see what happens before that. This second check
stops the app 0.7 seconds after the tap on "save". Each app ran in two builds; the fixed build shows that the tap was
handled by then. Raw results: [`stopped-early.json`](stopped-early.json).

| App | build without the fix | build with the fix |
| --- | --- | --- |
| Memo | entry lost | entry kept, network-awai/app-memo#15 |
| Yoro | entry lost | entry kept, network-awai/app-yoro#20 |
| Ongaku | entry lost | entry kept, network-awai/app-ongaku#16 |
| Chosei | entry lost | entry kept, network-awai/app-chosei#8 |
| Yotei | not measured (the published build cannot save) | entry kept, network-awai/app-yotei#35 |

An earlier version of this page said that seven apps lose saved data. That was wrong: the app was stopped at the same
moment as the tap, before it could handle it. Drive, Hozon, Torihiki and Renrakusaki were not checked at 0.7 seconds.


## The listed web apps, opened in the WebView of the device

Date: 2026-12-24. Every listed Itonami app, bot and main web site with a page was opened in a plain WebView app on the same device
(shell `883d8719…`). Raw results: [`web-results.json`](web-results.json).

| Group | opened | page loaded | something to use | only something to read | other problems |
| --- | --- | --- | --- | --- | --- |
| Itonami apps on itonami.cloud | 60 | 60 | 6 | 54 | 0 |
| Bots on aozora.app | 4 | 4 | 4 | 0 | 0 |
| Main web sites | 8 | 8 | 7 | 1 | 7 |

Seven of the eight main web sites had a problem; every page can still be read:

| Site | What the device saw |
| --- | --- |
| `awai.network` | loads a visitor counter from `static.cloudflareinsights.com`, which Cloudflare adds to the page |
| `itonami.app`, `shinshi.club`, `yataverse.com` | the same counter is added, and the page's own rule blocks it |
| `aozora.app`, `itonami.app` | still showed a loading state when the check looked |
| `murakumo.cloud` | its own `/api/v1/insight` answered 422 |
| `store.itonami.app`, `yataverse.com` | no `favicon.ico` (404) |

Six listed Itonami apps have no address, so there is nothing to open: `egov`, `hyakka-chishiki`, `kinyu-kessai`,
`soshiki`, `warifu`, `yakuwari`. `auth.awai.network` and `relay.awai.network` are services without a page. Two extra
entries (`button:…`) tap 「開く」 on an app's information page; both opened.

`nothing-to-use` means: the page opened without an error, but it has no input field and no button. These pages describe
a finished run of the business; a visitor can only read them.

## Limits

Not checked: physical devices, ARM code, sign-in, purchases, anything that needs a server, and long use. Memo, Yoro,
Ongaku, Chosei, Renrakusaki, Kensaku and Otegami are builds from their repositories that the Store does not offer yet
(installed Stores refuse a catalog with an app they do not know, network-awai/awai-os#1460); the others are the
published APKs.
