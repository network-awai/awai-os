# KOTOBA-1000 — Awai OS の端末・搭載アプリ読み取り試作

[KOTOBA-1000](https://linear.app/kotobalabs/issue/KOTOBA-1000) と [Kanji #448](https://github.com/kotoba-lang/kanji/issues/448) の Awai OS 側。対象は現在の Android ユーザー／プロファイルと、既存 Home が版を読める明示対象 1 件。

## 既存の読み取り境界

- [HostActivity](../../shared/src/network/awai/platform/HostActivity.java) のローカル `AwaiHost` ブリッジは、アクティビティ実装の `mode()` を使う。Home の `snapshot()` は `ACTION_MAIN` / `CATEGORY_LAUNCHER` の可視アプリを列挙し、既知の `network.itonami.yotei` の版を現在のコンテキストの `PackageManager` で得る。[マニフェスト生成](../../build.py) は同パッケージを明示する。Inventory 全体への権限追加は不要。
- Store の `snapshot()` は検証済み catalog に載った ID の版を参照する。Store の可視性には非 launcher の ID もあり、Home の範囲と入れ替えると対象が広がる。
- [Soudan descriptor](../../../apps/soudan/app-descriptor.json) の `operations` は外部サービス向けの宣言と操作ごとの同意を持つ。別枠の `host-local` は列挙したアプリ固有の呼び出しに限定される。今回の読み取りは既存の OS ローカル境界に留める。共通 operation ID、descriptor の変更、ブローカーへの要求は不要。
- [AWAI-4143 設計 #400](https://github.com/network-awai/network-awai-apex/pull/400) と [fixture #402](https://github.com/network-awai/network-awai-apex/pull/402) は型検証、版とバイト列の固定、証跡形式の参考。`catalog.list` は MCP Apps / Agent Plugins のカタログ用で、端末上のインストール関係やローカル呼出元の証明を含まない。

## 試作の範囲

候補は固定スナップショットでの Device → Installation → AppVersion と出典の読み取り。共有契約の型名・バージョン・エラー・fixture は Kotoba 側の固定参照が揃ってから照合する。[KOTOBA-985 #896 の固定 head](https://github.com/kotoba-lang/kotoba-lang/tree/e54169fcd0941741848be288e7d359e809e072c8) は型と出典の設計資料。候補抽出と型付き照会の設計参考は [NVIDIA Auto Ontology](https://github.com/NVIDIA/auto-ontology) と [Palantir Ontology SDK](https://www.palantir.com/docs/foundry/ontology-sdk/overview)。

ローカル入口では、ホストが所有する呼出元と現在プロファイルを基準に、対象 1 件と公開可能な項目に絞る。版の確認には既存のパッケージ情報読み取りを使う。対象不在・許可不足・判定不能は区別する。外部送信、状態書き込み、アプリ起動を伴わない。合成 JVM 検証と Android ホスト実行の証拠は別に記録する。
