# Awai OS 初期アプリ 和柄紋ロゴ正本・統合仕様（AWAI-3595 / item:1424）

- **決定日**: 2026-12-21（オーナー指示: `setting, music, browser などの初期アプリも全て awai.network のトンマナ、和柄ロゴ生成でロゴを全て生成`）
- **関連 Issue**: `AWAI-3595`（継続 `In Progress` — RC `146+` 実機スクリーンショット確認待ち）
- **正本デザイン規則**: [`docs/otehon/itonami-brand-mon-h-20261208.md`](itonami-brand-mon-h-20261208.md)（Candidate H）および `AWAI-237`（赤・青・白・黒パレット）
- **生成器**: [`scripts/design/generate-wagara-icons.mts`](../../scripts/design/generate-wagara-icons.mts)（ゼロ外部依存・決定論的 `.mts`）
- **正本マニフェスト**: [`android/client/assets/app-icons/manifest.json`](../../android/client/assets/app-icons/manifest.json)
- **検証テスト**: [`scripts/design/wagara-icons.test.mts`](../../scripts/design/wagara-icons.test.mts)

## 1. デザイン仕様

- **キャンバス**: `120×120` フルブリード、純ベクター `<path>` のみ（ラスタ画像・`<filter>`・`<text>`・`<script>`・外部参照ゼロ）。
- **Android VectorDrawable**: 全 29 アプリ分の `108dp × 108dp`（`background` / `foreground` / `monochrome` + `<adaptive-icon>` XML）を生成。円・角丸矩形はすべて純三次ベジェ `<path>`（`M/L/H/V/C/Z`）で表現し、セーフゾーン（`66dp`）内に収める。
- **小サイズ展開（`<= 24px`）**: 地模様・丸輪を省いた `24×24` モノクロ SVG（`*.mono.svg`、`#0F172A`）を全 29 アプリに同伴出力。
- **配色**:
  - 和紙白 `#F7F7F7`（既存承認済み SVG 4 点は原画の地色 `#F7F7F7` / `#FCF4F6` / `#F4F4F3` を保持）
  - 藍色 `#1E50A2`（地模様 `opacity 0.08–0.11`、外輪 `cx=60, cy=60, r=45, stroke-width=3.1`、主線）
  - 紅点 `#BC002D`（アクセント点 `r=2.9` および焦点意匠）
  - 墨黒 `#0F172A`（モノクロおよび高コントラスト副線）
  - Candidate H 準拠副アクセント（限定使用）: `#6366F1`（indigo）、`#0284C7`（sky）

## 2. 対象 29 アプリ一覧（再利用 4 / 新規生成 25 / RRO 14）

| appId | 表示名 | 主パッケージ（別名） | 和柄 | 状態 | 統合経路 |
| --- | --- | --- | --- | --- | --- |
| `itonami` | Itonami | `network.itonami.app` (`network.itonami.client.preview`) | 青海波 (`seigaiha`) | 再利用（原画維持） | `cloud-itonami/itonami` |
| `home` | Awai Home | `network.awai.home` | 麻の葉 (`asanoha`) | 新規生成 | `android/home`（既存 `launcher-icons.py` 維持） |
| `store` | Itonami Store | `network.awai.store` | 七宝 (`shippo`) | 新規生成 | `android/store`（既存 `launcher-icons.py` 維持） |
| `murakumo` | Murakumo | `network.awai.murakumo` (`network.awai.murakumo.net`) | 青海波 (`seigaiha`) | 新規生成 | `apps/murakumo`（既存 `launcher-icons.py` 維持） |
| `agent-access` | エージェント接続 | `network.awai.agentaccess` | 亀甲 (`kikkou`) | 新規生成 | `pc-ab-device/agent-access` |
| `settings` | 設定 | `com.android.settings` | 亀甲 (`kikkou`) | 新規生成 | RRO `AwaiWagaraIconOverlaySettings` (bg/fg/mono) |
| `updater` | アップデート | `org.lineageos.updater` | 矢絣 (`yagasuri`) | 新規生成 | RRO `AwaiWagaraIconOverlayUpdater` (bg/fg) |
| `clock` | 時計 | `com.android.deskclock` | 七宝 (`shippo`) | 新規生成 | RRO `AwaiWagaraIconOverlayDeskClock` (bg/fg/mono) |
| `calculator` | 電卓 | `com.android.calculator2` | 市松 (`ichimatsu`) | 新規生成 | RRO `AwaiWagaraIconOverlayExactCalculator` (bg/fg/mono) |
| `terminal` | 端末 | `com.android.terminal` | 格子 (`koushi`) | 新規生成 | 先行生成（RC 145 未同梱） |
| `kekkai` | 結界 | `network.awai.kekkai` | 亀甲 (`kikkou`) | 新規生成 | 先行生成（RC 145 未同梱） |
| `browser` | ブラウザ | `org.lineageos.jelly` (`network.awai.burauza`, `com.android.browser`) | 青海波 (`seigaiha`) | 新規生成 | RRO `AwaiWagaraIconOverlayJelly` (bg/fg/mono) |
| `search` | 検索 | `network.awai.kensaku` | 麻の葉 (`asanoha`) | 新規生成 | `android/client` + `apps/kensaku` |
| `mailer` | おてがみ | `network.awai.otegami` | 矢絣 (`yagasuri`) | 新規生成 | `android/client` + `apps/otegami` |
| `chat` | よろ | `network.awai.yoro` (`com.android.messaging`) | 七宝 (`shippo`) | 新規生成 | RRO `AwaiWagaraIconOverlayMessaging` (bg/fg/mono) |
| `contacts` | 連絡先 | `com.android.contacts` (`network.awai.renrakusaki`) | 七宝 (`shippo`) | 新規生成 | RRO `AwaiWagaraIconOverlayContacts` (bg/fg/mono) |
| `phone` | 電話 | `com.android.dialer` | 青海波 (`seigaiha`) | 新規生成 | RRO `AwaiWagaraIconOverlayDialer` (bg/fg/mono) |
| `music` | 音楽 | `org.lineageos.twelve` (`network.awai.ongaku`, `com.android.music`) | 青海波 (`seigaiha`) | 新規生成 | RRO `AwaiWagaraIconOverlayTwelve` (bg/fg/mono) |
| `camera` | カメラ | `org.lineageos.aperture` (`com.android.camera2`) | 麻の葉 (`asanoha`) | 新規生成 | RRO `AwaiWagaraIconOverlayAperture` (bg/fg/mono) |
| `photos` | 写真 | `org.lineageos.glimpse` (`network.awai.shashin`, `com.android.gallery3d`) | 菱 (`hishi`) | 新規生成 | RRO `AwaiWagaraIconOverlayGlimpse` (bg/fg/mono) |
| `recorder` | 録音 | `org.lineageos.recorder` | 青海波 (`seigaiha`) | 新規生成 | RRO `AwaiWagaraIconOverlayRecorder` (bg/fg/mono) |
| `gaka` | Gaka | `network.awai.gaka` | 菱 (`hishi`) | 新規生成 | `network-awai/app-gaka` |
| `dougaka` | Dougaka | `network.itonami.dougaka` (`network.itonami.dougaka.preview`) | 市松 (`ichimatsu`) | 再利用（原画維持） | `network-awai/app-dougaka` |
| `files` | ファイル | `com.android.documentsui` (`network.awai.fairu`) | 格子 (`koushi`) | 新規生成 | RRO `AwaiWagaraIconOverlayDocumentsUI` (bg/fg/mono) |
| `drive` | 保存 | `network.awai.drive` (`network.awai.hozon`) | 格子 (`koushi`) | 再利用（原画維持） | `network-awai/app-hozon` |
| `notes` | メモ | `network.awai.memo` | 格子 (`koushi`) | 新規生成 | `android/client` + `apps/memo` |
| `bunsho` | 文書 | `network.awai.bunsho` | 矢絣 (`yagasuri`) | 新規生成 | `android/client` + `apps/bunsho` |
| `calendar` | 予定 | `network.itonami.yotei` (`network.awai.yotei`, `org.lineageos.etar`) | 市松 (`ichimatsu`) | 再利用（原画維持） | RRO `AwaiWagaraIconOverlayEtar` (bg/fg) |
| `chosei` | 調整 | `network.awai.chosei` | 菱 (`hishi`) | 新規生成 | `android/client` + `apps/chosei` |

その他の既存 10 SVG（`app.aozora.awai.preview.svg`、`network.awai.deai.dev.debug.svg`、`network.awai.physai.svg`、`network.awai.suji.svg`、`network.itonami.hiring.svg`、`network.itonami.kaisha.svg`、`network.itonami.ongakuka.preview.svg`、`network.itonami.registry.assoc.svg`、`network.itonami.shakai.svg`、`network.itonami.yataverse.preview.svg`）はすべて無変更で保持。

## 3. 統合マトリクス

1. **Web / Store / Awai Home クレスト表示（即時反映）**:
   - `android/client/client.js` の `appCrests` が全 29 アプリおよび別名パッケージ ID を `android/client/assets/app-icons/*.svg` に解決する。
2. **AOSP / LineageOS 初期アプリ（RC `146+` ビルド用 RRO）**:
   - `android/desktop/pc-ab-device/wagara-icon-overlays/rro/AwaiWagaraIconOverlay*` に 14 個の `runtime_resource_overlay`（`product_specific: true`、`isStatic="true"`、`priority="500"`）を配置。
   - 検証済み LineageOS 17 ソース（`gad:/home/gad/awai-desktop-e0b6e768/src`）の実リソース名（`drawable/ic_launcher_background`、`drawable/ic_launcher_foreground`、対応 12 アプリの `drawable/ic_launcher_monochrome`）に一致させた。
   - RC `146+` の `device-common.mk` から `wagara-icon-overlays.mk` を include するだけで有効化される。
3. **独立所有リポジトリアプリ（`docs/app-ownership.md` 準拠）**:
   - `android/desktop/pc-ab-device/wagara-icon-overlays/vectors/<appId>/` に出力済みの `VectorDrawable` XML と `<adaptive-icon>` XML を各所有リポジトリの次期 APK リリースで取り込む。
   - 既存の `android/store/res/`、`apps/murakumo/.../res/`、`apps/itonami/.../res/`、`android/yotei/res/`、`otehon/branding/awai-desktop-logo.png` は `android/tests/launcher-icons.py` の既存回帰テスト互換性を守るため本 PR では変更しない。

## 4. 設計判断スコアリング（`codex:design-decision-scoring`）

| 選択肢 | 決定論・保守性 (0.30) | 既存回帰安全性 (0.30) | RC 146+ 適用容易性 (0.25) | パレット・Vector互換 (0.15) | 合計 |
| --- | ---: | ---: | ---: | ---: | ---: |
| A: `.mts` 生成器 + Soong RRO 14 本 + 既存原画維持（採用） | 5 | 5 | 5 | 5 | **5.00** |
| B: LineageOS 各リポジトリの `packages/apps/*` へ直接パッチ | 2 | 3 | 3 | 4 | 2.85 |
| C: 手作業 SVG 追加のみ（RRO・VectorDrawable なし） | 2 | 5 | 1 | 3 | 2.80 |
