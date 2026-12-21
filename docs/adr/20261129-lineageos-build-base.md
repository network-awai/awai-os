# ADR — Awai OS Meiji の現行ビルド基盤は LineageOS 24.0

- 状態 **採用**（2026-11-29、オーナー確認）
- 上位方針 [Android AOSP を製品基盤にする](../otehon/aosp-platform-decision-20261117.md)
- 方針の追跡 [AWAI-3007](https://linear.app/kotobalabs/issue/AWAI-3007)

## 決定

Android AOSP を phone と PC に共通する製品基盤とする。Meiji のソースビルドは、
AOSP に基づく **LineageOS 24.0 の固定スナップショット**に Awai の製品設定と
パッチを重ねる。Android の OS ライフサイクル、アプリ API、権限、端末保護と
更新の仕組みを使い、機種ごとのデバイスツリー、カーネル、HAL、firmware は
LineageOS と各機種のソースから取り込む。

Awai は製品名、Awai Home・Store、初回設定との統合、パッケージ選定、ビルドの
入力と成果物、製品の署名・配布・復旧を管理する。各ターゲットのマニフェストに
リポジトリごとのコミットを固定し、適用した Awai パッチ、成果物のダイジェスト、
署名種別をビルド記録に残す。上流のライセンス表示とソース参照を保持し、製品名と
しては Awai OS Meiji を使う。[リポジトリの製品 OS 方針](../../AGENTS.md#product-os-direction--android-aosp-owner-decision-2026-11-17)

現行の機種対応とビルド資産を活用することで、最初の署名済み候補と実機の受入に
集中できる。AOSP を直接同期する構成は、将来の対象ハードウェアで BSP や更新・
復旧の検証経路が揃い、移行の利点を確認できた時点で別の ADR として判断する。

## 現行ターゲット

| 対象 | 現在の実装・証跡 | 次の受入 |
| --- | --- | --- |
| moto g05（`lamu`） | 現行の実機は LineageOS 24 nightly 上で Awai APK を実行。 | 固定ソースと Awai の変更を含む `lamu` イメージを作り、成果物ダイジェスト、実機起動、製品・アプリ版数を照合する。[AWAI-3850](https://linear.app/kotobalabs/issue/AWAI-3850) |
| Desktop（7735HS） | 製品ターゲットは 2026-11-25 に選定した `lineage_virtio_x86_64`。全ソース revision の固定が完了。[マニフェスト](../../android/desktop/manifest/README.md) · [AWAI-4088](https://linear.app/kotobalabs/issue/AWAI-4088) | 同じ固定入力から A/B target-files、install image、full／incremental OTA を作り、評価鍵で KVM 起動・更新を通す。[AWAI-4089](https://linear.app/kotobalabs/issue/AWAI-4089) |

現行の [moto・PC 共通ビルド](../../scripts/operator/same-build/README.md) は PC に
`Generic_x86_64` を指定している。この経路の証跡はターゲット名とともに記録する。
`lamu` と製品 PC の共通性は、両方の成果物を得て共通ソースの revision、
Awai パッチ、アプリ版数を照合した時点で判定する。カーネルや vendor の入力と
成果物は機種ごとに記録する。[AWAI-3850](https://linear.app/kotobalabs/issue/AWAI-3850)

## リリースの受入

マニフェスト固定、ソースビルド、評価鍵での VM/KVM 起動と OTA、Awai のリリース鍵
での署名、実機での永続起動と復旧、配布を別々に確認する。実機の受入には更新の
中断・ロールバックとデータ保持の確認を含める。既存 ROM 上の APK、第三者由来の
開発イメージ、RAM Live の成功は、それぞれの検証経路の証跡として記録する。
実機書き込みは既存のバックアップと復旧の受入手順に従う。
[製品イメージの受入 AWAI-3060](https://linear.app/kotobalabs/issue/AWAI-3060) ·
[ビルド・署名 AWAI-3061](https://linear.app/kotobalabs/issue/AWAI-3061) ·
[実機導入 AWAI-3063](https://linear.app/kotobalabs/issue/AWAI-3063) ·
[署名付き OTA AWAI-3064](https://linear.app/kotobalabs/issue/AWAI-3064)
