# Awai OS 初期アプリ 古典家紋・和柄紋ロゴ正本・統合仕様（AWAI-3595 / RC 148+）

- **更新日**: 2026-12-21T17:27 JST（オーナー承認: `これで ok` — 全 33 アプリを古典家紋・和柄マッピングへ刷新、RC `148+` 向け）
- **関連 Issue**: `AWAI-3595`（継続 `In Progress` — RC `148` 実機スクリーンショット確認待ち、参照: `AWAI-4591` / `AWAI-4516`）
- **正本デザイン規則**: [`docs/otehon/itonami-brand-mon-h-20261208.md`](itonami-brand-mon-h-20261208.md)（Candidate H）および `AWAI-237`（赤・青・白・黒パレット）
- **生成器**: [`scripts/design/generate-wagara-icons.mts`](../../scripts/design/generate-wagara-icons.mts)（ゼロ外部依存・決定論的 `.mts`、RRO パッチも同期生成）
- **正本マニフェスト**: [`android/client/assets/app-icons/manifest.json`](../../android/client/assets/app-icons/manifest.json)
- **検証テスト**: [`scripts/design/wagara-icons.test.mts`](../../scripts/design/wagara-icons.test.mts)（SVG/mono/VectorDrawable/シンボル完全一意性・Candidate H 二重波独占・純三次ベジェ `A/a` 禁止検査付き）

## 1. デザイン仕様

- **キャンバス**: `120×120` フルブリード、純ベクター `<path>` のみ（ラスタ画像・`<filter>`・`<text>`・`<script>`・外部参照ゼロ）。
- **Android VectorDrawable**: 全 33 アプリ分の `108dp × 108dp`（`background` / `foreground` / `monochrome` + `<adaptive-icon>` XML、および自己完結合成 `VectorDrawable`）。円・弧・花弁・巴・風車・三日月・角丸矩形はすべて純三次ベジェ `<path>`（`M/L/H/V/C/Z`、楕円弧 `A/a` ゼロ）で表現。
- **厳格一意性ルール**: 全 33 `appId` 間でフル SVG SHA-256・`24×24` モノクロ SVG SHA-256・`vectorForeground` SHA-256・中央 `glyphPaths` 署名に一切の重複を許さない。Candidate H の二重波（`≈`）は **`network.itonami.app` 専用**。
- **小サイズ展開（`<= 24px`）**: 地模様・丸輪を省いた `24×24` モノクロ SVG（`*.mono.svg`、`#0F172A`）を全 33 アプリに同伴出力。
- **配色**: 和紙白 `#F7F7F7`（継続原画 `network.awai.drive.svg` は原画地色 `#FCF4F6` 保持）、藍色 `#1E50A2`、紅点 `#BC002D`、墨黒 `#0F172A`、Candidate H 限定副アクセント（`#6366F1` / `#0284C7`）。

### 1.1 RC `148+` 継続原画と更新退避記録（SHA-256）

| 区分 | ファイル | 旧 / 継続 SHA-256 | 変更内容 / 復元手順 |
| --- | --- | --- | --- |
| 無変更継続 | `itonami.svg` | `d87147466b7fb3d1adbda7f8bb341c5bc5d9f5323f553793e9ab08c049d497d3` | Candidate H 青海波二重波（独占維持） |
| 無変更継続 | `network.awai.drive.svg` | `22ac7cfb18889d431a96979e30e2efbbd806b1149854613c4f7b40769190f142` | 三連蔵紋（原画維持） |
| 家紋更新 | `network.itonami.kaisha.svg` | `1ad45e0de2062c3577102e34547ab0a761338b9ff6f951869020215c86f76281` | 旧 四菱 → **角井桁**（復元: `git show 2d0c3f2a:android/client/assets/app-icons/network.itonami.kaisha.svg`） |
| 家紋更新 | `network.itonami.dougaka.preview.svg` | `57bddfce6743e8575402cc5f2b665cd22e1f805bc637f8a09ef2c34a37dffee2` | 旧 カチンコ → **風車紋**（復元: `git show 2d0c3f2a:android/client/assets/app-icons/network.itonami.dougaka.preview.svg`） |
| 家紋更新 | `network.itonami.yotei.svg` | `45d64cb01bb333604e3ccfe8ee44c0dfcd501112b064ef839eaa52bb1559ad59` | 旧 暦紋 → **三日月・朔望**（復元: `git show 2d0c3f2a:android/client/assets/app-icons/network.itonami.yotei.svg`） |

## 2. RC `1796450146` 実機 (`7735hs-609cbf`) スクリーンショット調査結果

`tf-1796450146.zip` と `Awai Home` (`AgentHome.tsx`) を読み取り専用で突合した実測事実:

### 2.1 除去対象
- **`AudioFX`** (`org.lineageos.audiofx`): `vendor/lineage/config/common_mobile_full.mk:23-26` が `TARGET_EXCLUDES_AUDIOFX` 未指定時に同梱していた（`SYSTEM/system_ext/priv-app/AudioFX/AudioFX.apk`, `.odex`, `.vdex`, `etc/permissions/AudioFX.xml`）。
  - RC `147+` 対策: (1) `stage-build-candidate.py` が `lineage_Generic_x86_64.mk` 継承**前**に `TARGET_EXCLUDES_AUDIOFX := true` を出力、(2) `patches/vendor-lineage-exclude-audiofx.patch` を `apply.py` と `fleet-builders.mts` に配線、(3) `build-ops.mts` `stage-target-files` に AudioFX 専用許可リスト `removeEntries` を追加（`META/filesystem_config.txt` と `META/apkcerts.txt` も整合除去）。

### 2.2 重複パッケージ・共有ロゴの原因
`AwaiHome.apk` (`AgentHome.tsx`) は `network.awai.home`、`network.itonami.app` (`role === "agent"`)、`network.awai.store` (`STORE_PACKAGE`) を除外した上でラベル順に最大 12 件 + 固定 `Store` / `外観` タイルを描画する。そのため以下が観測された:

| タイル | 表示ロゴ（RC 146） | 判明したパッケージと原因 | RC 147+ での解消 |
| --- | --- | --- | --- |
| `dougaka Studio — Itonami メデ..` | Tauri 既定 | `network.itonami.dougaka` (`AwaiStandardDougaka.apk`, `@mipmap/ic_launcher` PNG `75322a26...`) | RRO `AwaiWagaraIconOverlayDougaka` (`mipmap-vector`, 市松×カチンコ) |
| `Dougaka` | Itonami 二重波 (`≈`) | `/data/app` 上の別パッケージ（`network.itonami.dougaka.preview` 等の旧・開発版） | `AwaiWagaraIconOverlayDougakaPreview` を追加 + RC 147 で重複 `/data/app` 整理対象 |
| `Gaka` | Itonami 二重波 (`≈`) | `/data/app` 上の別パッケージ（イメージ同梱 `AwaiStandardGaka.apk` のラベルは `画家` で `@drawable/gaka_icon`） | `AwaiWagaraIconOverlayGaka` (`drawable-vector`, `gaka_icon.xml`, 菱×画筆) + 重複整理対象 |
| `Itonami` | Itonami 二重波 (`≈`) | `network.itonami.app` は除外済みのため、`/data/app` 上の第2パッケージ（`network.itonami.client.preview` / `.qa` 等） | RC 147 確認時に `network.itonami.app` のみに一本化 |
| `Murakumo` (#1) | Tauri 既定 | `network.awai.murakumo` (`AwaiStandardMurakumo.apk`, `@mipmap/ic_launcher` PNG `75322a26...`) | RRO `AwaiWagaraIconOverlayMurakumo` (`mipmap-vector`, 青海波×瑞雲推論節点紋) |
| `Murakumo` (#2) | Itonami 二重波 (`≈`) | `/data/app` 上の第2パッケージ（`network.awai.murakumo.net` / `.qa` 等） | `AwaiWagaraIconOverlayMurakumoNet`（矢絣×瑞雲配信矢紋）+ 重複整理対象 |
| `Kaisha` | Tauri 既定 | `network.itonami.kaisha` (`/data/app`) | RRO `AwaiWagaraIconOverlayKaisha`（既存承認 `network.itonami.kaisha.svg` 再利用） |
| `Reuse` | 素の青3ノード | `network.itonami.reuse` (`cloud-itonami/app-itonami-reuse`, `adaptive-icon`) | RRO `AwaiWagaraIconOverlayReuse`（麻の葉×三弧循環紋） |
| `Store` | 灰青四角＋小マスク | `AgentHome.tsx:215` 固定タイル + `AwaiStandardItonamiStore.apk` vc=18 が `@android:drawable/ic_menu_today` | `agent-home.css` で `network.awai.store.svg` を直接描画（vc=18 は RRO 非適用） |
| `外観` | 灰青四角＋歯車マスク | `AgentHome.tsx:216` 固定タイル + 同梱 `ThemePicker.apk` (`com.android.wallpaper`) | `agent-home.css` で `com.android.wallpaper.svg` + RRO `AwaiWagaraIconOverlayThemePicker` |
| `ファイル` (`DocumentsUI`) | `STATE_NO_IDMAP` | `packages/apps/DocumentsUI/res/values/overlayable.xml` が `drawable/ic_launcher_{background,foreground,monochrome}` 未列挙 + RRO に `android:targetName="DocumentsUICustomization"` 欠如 | `documentsui-overlayable-launcher-icons.patch` + `android:targetName` 追加 + `build-ops.mts` `DocumentsUI` ターゲット追加 |
| `Awai Drive` | 固有和柄紋（正常） | `network.awai.drive` (`AwaiStandardDrive.apk`) | 三連蔵紋をそのまま維持 |

> 注: `tf-1796450146.zip` の全標準アプリと `ThemePicker.apk` は `<overlayable>: <NONE>` のため、`product_specific` 静的 RRO（`priority=500`）は `idmap2` `kDefaultPolicies` で許可される。また AOSP `ResTable_config::isBetterThan` は `DENSITY_ANY` (`mipmap-anydpi-v26/*.xml`) を具体密度 PNG (`mdpi..xxxhdpi`) より常に優先する。

## 3. 対象 33 アプリ一覧（継続 2 / 新規・家紋更新 31 / RRO 22）

| appId | 表示名 | 主パッケージ（別名） | 和柄 | 承認家紋 / 状態 | 統合経路 |
| --- | --- | --- | --- | --- | --- |
| `itonami` | Itonami | `network.itonami.app` (`network.itonami.client.preview`) | 青海波 (`seigaiha`) | **青海波二重波（継続・独占）** | `cloud-itonami/itonami` |
| `home` | Awai Home | `network.awai.home` | 麻の葉 (`asanoha`) | **丸に庵（いおり）** | `android/home`（既存 `launcher-icons.py` 維持） |
| `store` | Itonami Store | `network.awai.store` | 七宝 (`shippo`) | **分銅・暖簾** | `agent-home.css` タイル（vc=18 は `@android:drawable/ic_menu_today` のため RRO 非適用） |
| `murakumo` | Murakumo | `network.awai.murakumo` | 青海波 (`seigaiha`) | **瑞雲・叢雲（継続）** | RRO `AwaiWagaraIconOverlayMurakumo` (`mipmap-vector`) |
| `murakumo-net` | Murakumo Net | `network.awai.murakumo.net` | 矢絣 (`yagasuri`) | **矢絣・瑞雲（継続）** | RRO `AwaiWagaraIconOverlayMurakumoNet` (`mipmap-vector`) |
| `kaisha` | Kaisha | `network.itonami.kaisha` | 格子 (`koushi`) | **角井桁**（旧 四菱から更新） | RRO `AwaiWagaraIconOverlayKaisha` (`mipmap-vector`) |
| `reuse` | Reuse | `network.itonami.reuse` | 麻の葉 (`asanoha`) | **三つ巴** | RRO `AwaiWagaraIconOverlayReuse` (`mipmap-vector`, round) |
| `agent-access` | エージェント接続 | `network.awai.agentaccess` | 亀甲 (`kikkou`) | **鍵紋** | `pc-ab-device/agent-access` |
| `appearance` | 外観 | `com.android.wallpaper` (`org.lineageos.customization`) | 菱 (`hishi`) | **撫子・紅葉** | RRO `AwaiWagaraIconOverlayThemePicker` (bg/fg) + `agent-home.css` タイル |
| `settings` | 設定 | `com.android.settings` | 亀甲 (`kikkou`) | **源氏車（御所車）** | RRO `AwaiWagaraIconOverlaySettings` (bg/fg/mono) |
| `updater` | アップデート | `org.lineageos.updater` | 矢絣 (`yagasuri`) | **回り矢車** | RRO `AwaiWagaraIconOverlayUpdater` (bg/fg) |
| `clock` | 時計 | `com.android.deskclock` | 七宝 (`shippo`) | **矢車時計環** | RRO `AwaiWagaraIconOverlayDeskClock` (bg/fg/mono) |
| `calculator` | 電卓 | `com.android.calculator2` | 市松 (`ichimatsu`) | **算木紋** | RRO `AwaiWagaraIconOverlayExactCalculator` (bg/fg/mono) |
| `terminal` | 端末 | `com.android.terminal` | 格子 (`koushi`) | **折れ松葉** | 先行生成 |
| `kekkai` | 結界 | `network.awai.kekkai` | 亀甲 (`kikkou`) | **亀甲** | 先行生成 |
| `browser` | ブラウザ | `org.lineageos.jelly` (`network.awai.burauza`, `com.android.browser`) | 青海波 (`seigaiha`) | **波丸・七宝** | RRO `AwaiWagaraIconOverlayJelly` (bg/fg/mono) |
| `search` | 検索 | `network.awai.kensaku` | 麻の葉 (`asanoha`) | **鷹の羽** | `android/client` + `apps/kensaku` |
| `mailer` | おてがみ | `network.awai.otegami` | 矢絣 (`yagasuri`) | **結び文** | `android/client` + `apps/otegami` |
| `chat` | よろ | `network.awai.yoro` (`com.android.messaging`) | 七宝 (`shippo`) | **合わせ貝** | RRO `AwaiWagaraIconOverlayMessaging` (bg/fg/mono) |
| `contacts` | 連絡先 | `com.android.contacts` (`network.awai.renrakusaki`) | 七宝 (`shippo`) | **結び雁金** | RRO `AwaiWagaraIconOverlayContacts` (bg/fg/mono) |
| `phone` | 電話 | `com.android.dialer` | 青海波 (`seigaiha`) | **法螺貝・対丸** | RRO `AwaiWagaraIconOverlayDialer` (bg/fg/mono) |
| `music` | 音楽 | `org.lineageos.twelve` (`network.awai.ongaku`, `com.android.music`) | 青海波 (`seigaiha`) | **鼓（つづみ）・鈴** | RRO `AwaiWagaraIconOverlayTwelve` (bg/fg/mono) |
| `camera` | カメラ | `org.lineageos.aperture` (`com.android.camera2`) | 麻の葉 (`asanoha`) | **八重菊（絞り菊）** | RRO `AwaiWagaraIconOverlayAperture` (bg/fg/mono) |
| `photos` | 写真 | `org.lineageos.glimpse` (`network.awai.shashin`, `com.android.gallery3d`) | 菱 (`hishi`) | **菱花・月見富士** | RRO `AwaiWagaraIconOverlayGlimpse` (bg/fg/mono) |
| `recorder` | 録音 | `org.lineageos.recorder` | 青海波 (`seigaiha`) | **鳴子** | RRO `AwaiWagaraIconOverlayRecorder` (bg/fg/mono) |
| `gaka` | Gaka | `network.awai.gaka` | 菱 (`hishi`) | **梅鉢・彩筆** | RRO `AwaiWagaraIconOverlayGaka` (`drawable/gaka_icon.xml`) |
| `dougaka` | Dougaka / dougaka Studio | `network.itonami.dougaka` (`network.itonami.dougaka.preview`) | 市松 (`ichimatsu`) | **風車紋**（旧 カチンコから更新） | RRO `AwaiWagaraIconOverlayDougaka` + `AwaiWagaraIconOverlayDougakaPreview` (`mipmap-vector`) |
| `files` | ファイル | `com.android.documentsui` (`network.awai.fairu`) | 格子 (`koushi`) | **三つ入れ枡** | RRO `AwaiWagaraIconOverlayDocumentsUI` (`targetName=DocumentsUICustomization`) |
| `drive` | 保存 | `network.awai.drive` (`network.awai.hozon`) | 格子 (`koushi`) | **三連蔵紋（継続）** | `network-awai/app-hozon` |
| `notes` | メモ | `network.awai.memo` | 格子 (`koushi`) | **短冊** | `android/client` + `apps/memo` |
| `bunsho` | 文書 | `network.awai.bunsho` | 矢絣 (`yagasuri`) | **扇** | `android/client` + `apps/bunsho` |
| `calendar` | 予定 | `network.itonami.yotei` (`network.awai.yotei`, `org.lineageos.etar`) | 市松 (`ichimatsu`) | **三日月・朔望**（旧 暦紋から更新） | RRO `AwaiWagaraIconOverlayEtar` (bg/fg) |
| `chosei` | 調整 | `network.awai.chosei` | 菱 (`hishi`) | **輪違い** | `android/client` + `apps/chosei` |

その他の既存 9 SVG（`app.aozora.awai.preview.svg`、`network.awai.deai.dev.debug.svg`、`network.awai.physai.svg`、`network.awai.suji.svg`、`network.itonami.hiring.svg`、`network.itonami.ongakuka.preview.svg`、`network.itonami.registry.assoc.svg`、`network.itonami.shakai.svg`、`network.itonami.yataverse.preview.svg`）はすべて無変更で保持。

## 4. 設計判断スコアリング（`codex:design-decision-scoring`）

| 選択肢 | 決定論・一意性保証 (0.30) | 既存署名・回帰安全性 (0.30) | RC 148+ 意味的識別性 (0.25) | 保守・互換性 (0.15) | 合計 |
| --- | ---: | ---: | ---: | ---: | ---: |
| A: 全 33 アプリを純三次ベジェ古典家紋へ刷新（`itonami` / `drive` 無変更継続、22 RRO 同期再生成）（採用） | 5 | 5 | 5 | 5 | **5.00** |
| B: 既存 5 原画（`kaisha` / `dougaka` / `calendar` 含む）を温存し残り 28 のみ家紋化 | 5 | 5 | 3 | 4 | 4.35 |
| C: 外部アイコンフォント／ラスタ PNG へ切替 | 2 | 2 | 3 | 1 | 2.10 |
