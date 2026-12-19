# KOTOBA-1000 — Awai OS の端末・搭載アプリ読み取り試作

[KOTOBA-1000](https://linear.app/kotobalabs/issue/KOTOBA-1000) と Kanji #448 の Awai OS 側。対象は現在の Android ユーザー／プロファイルと、既存 Home が版を読める明示対象 1 件。

## 既存の読み取り境界

- [HostActivity](../../shared/src/network/awai/platform/HostActivity.java) のローカル `AwaiHost` ブリッジは、アクティビティ実装の `mode()` を使う。Home の `snapshot()` は `ACTION_MAIN` / `CATEGORY_LAUNCHER` の可視アプリを列挙し、既知の `network.itonami.yotei` の版を現在のコンテキストの `PackageManager` で得る。[マニフェスト生成](../../build.py) は同パッケージを明示する。Inventory 全体への権限追加は不要。
- Store の `snapshot()` は検証済み catalog に載った ID の版を参照する。Store の可視性には非 launcher の ID もあり、Home の範囲と入れ替えると対象が広がる。
- [Soudan descriptor](../../../apps/soudan/app-descriptor.json) の `operations` は外部サービス向けの宣言と操作ごとの同意を持つ。別枠の `host-local` は列挙したアプリ固有の呼び出しに限定される。今回の読み取りは既存の OS ローカル境界に留める。共通 operation ID、descriptor の変更、ブローカーへの要求は不要。
- [AWAI-4143 設計 #400](https://github.com/network-awai/network-awai-apex/pull/400) と [fixture #402](https://github.com/network-awai/network-awai-apex/pull/402) は型検証、版とバイト列の固定、証跡形式の参考。`catalog.list` は MCP Apps / Agent Plugins のカタログ用で、端末上のインストール関係やローカル呼出元の証明を含まない。

## 試作の範囲

Kotoba の共有候補 v0.1 は固定スナップショットでの Device → Installation → AppRelease と出典の読み取り。[KOTOBA-985 #896 の固定 head](https://github.com/kotoba-lang/kotoba-lang/tree/e54169fcd0941741848be288e7d359e809e072c8) は型と出典の設計資料。候補抽出と型付き照会の設計参考は [NVIDIA Auto Ontology](https://github.com/NVIDIA/auto-ontology) と [Palantir Ontology SDK](https://www.palantir.com/docs/foundry/ontology-sdk/overview)。

ローカル入口では、ホストが所有する呼出元と現在プロファイルを基準に、対象 1 件と公開可能な項目に絞る。版の確認には既存のパッケージ情報読み取りを使う。対象不在・許可不足・判定不能は区別する。外部送信、状態書き込み、アプリ起動を伴わない。合成 JVM 検証と Android ホスト実行の証拠は別に記録する。

## ローカル認可試作の再実行

[Kotoba #1387 の固定版](https://github.com/kotoba-lang/kotoba/pull/1387) から生成済み Java を 1 ファイル用意する。配布 head は `5bde88fac1b1127baffc46d318828e8b8e8c9373`、[生成元](https://github.com/kotoba-lang/kotoba/tree/488e699af72bb9d01721dd3327393dd01242d802/examples/device-app-ontology/sdk) は `488e699af72bb9d01721dd3327393dd01242d802`。バイト列を SHA-256 `f245f2435b8de93f9142675245abc0a22b6dd635eedc30e6f110809fedf297ff` で検証する。取得手順と実行手順は分かれており、検証と照会はローカルで完結する。

取得は OSDK Action `device-ontology-sdk-fetch`（固定 head `5bde88fa` の `examples/device-app-ontology/sdk` から `DeviceAppClient.java` と `WrongType.java` を HTTPS のみで `.agent-output/sdk/` へ取得し、前者の SHA-256 を照合）、照合は gates.mts の `device-ontology-check`。

```sh
node android/desktop/pc-ab-device/osdk/device-procedures.mts validate --procedure device-ontology-sdk-fetch
node android/desktop/pc-ab-device/osdk/device-procedures.mts execute --run "$RUN_ID" --receipt "$RECEIPT" --approval "$APPROVAL_REF"
```

```sh
node android/desktop/pc-ab-device/osdk/gates.mts plan device-ontology-check -- "${ANDROID_HOME:-$HOME/Library/Android/sdk}/platforms/android-36/android.jar"
# then: node android/desktop/pc-ab-device/osdk/gates.mts run device-ontology-check --receipt <receiptDigest from plan> -- <the same arguments>
```

試作内のネイティブ入口は、実 `HostActivity` のパッケージ ID と mode、および現在のプロセスユーザーを使って認可する。許可されたときだけ明示対象の PackageManager を 1 回読む。Yotei の Provider、APK 起動、外部ネットワーク、状態書き込みへの呼び出しはない。既存の APK ソース収集範囲の外に置き、外部から到達できる IPC や WebView メソッドは追加していない。

JVM の同じ認可入口で、Home の許可（64-bit の版）、Store の拒否、別プロファイル、対象未許可・未指定、対象不在、OS 権限拒否・判定不能の 8 ケースを確認した。先行拒否の PackageManager 代役呼び出しは 0 回。すべての拒否・不在・判定不能の結果にパッケージ情報が含まれないことも確認した。Android SDK を使ったコンパイルは実 `HostActivity` と型を突き合わせる。Android フレームワーク上の結果は次節に記録する。

## 共有 v0.1 のオフライン照合

[Kotoba Draft #1386](https://github.com/kotoba-lang/kotoba/pull/1386) の [fixture 固定コミット](https://github.com/kotoba-lang/kotoba/tree/ebd59f3b500e36069f82f60e649ed0d05228f16c/examples/device-app-ontology) を使用。schema は `device-app-ontology/schema/v0.1`、fixture は `device-app-ontology/fixture/v0.1`。6 ファイルの正確なバイト列を [SHA-256 一覧](fixture-sha256.txt) と照合する。原本を手元に用意した後、照会ランナーはディスク上の合成 JSON だけを読む。

```sh
node android/desktop/pc-ab-device/osdk/gates.mts plan device-ontology-fixture -- .agent-output/kotoba-fixture
# then: node android/desktop/pc-ab-device/osdk/gates.mts run device-ontology-fixture --receipt <receiptDigest from plan> -- <the same arguments>
```

合成スナップショットの照会結果は、全レコード・順序・出典を含め manifest の期待値と比較した。4 個の snapshot/source CID はバイト列から再計算した。

| ケース | オフライン照会の観測 | Home 認可への適用 |
| --- | --- | --- |
| initial-001-personal | Notes と Reader、出典 /assertions/0 | 2 件の一括読み取りは範囲外。両 app ID とも Home の明示対象外 |
| initial-001-work | Notes、出典 /assertions/1 | work の結果は現在プロファイルの証明を持たず、Notes も明示対象外 |
| initial-002-personal | 観測済み空リスト | 明示対象の指定なし。Android 上のパッケージ不在とは別 |
| updated-001-personal | 更新版 Notes、出典 /assertions/0 | Notes は明示対象外。release CID を Android 版へ読み替えない |
| updated-001-work | Notes、出典 /assertions/1 | work の結果は現在プロファイルの証明を持たず、Notes も明示対象外 |
| updated-002-personal | 観測済み空リスト | 明示対象の指定なし。Android 上のパッケージ不在とは別 |
| unobserved-scope | unobserved | 根拠となる観測が無いため Android 不在に変換する根拠も無い |
| swapped-root | basis-mismatch | 照会拒否。Home に渡せる結果なし |
| swapped-source | provenance-mismatch | 照会拒否。Home に渡せる結果なし |

追加のローカルケースは DeviceId に release CID 文字列を入れる型誤りと、schema・mapping・vocabulary の未知版。Home のネイティブ入口は固定の OS メタデータ 2 項目だけを返す。項目選択の引数は設けていない。個別の合成 app/release と実 Android パッケージ/版の対応を証明する資料はこの fixture に含まれないため、結果を Home の読み取り権限へ変換しない。共有候補のオフライン照合は Kotoba Native 実行や実 Android ホスト実行とは独立した検証。

## 隔離 Android のホスト入口試験

JDK 17 以上、Android SDK 36、Build Tools 36.0.0、NDK 27.0.12077973 で OSDK Action `device-ontology-probe-build` を実行する（`validate --procedure device-ontology-probe-build`、続けて `execute`）。成果物は `.agent-output/ontology-probe/`。Home APK は実際の `HomeActivity` と `HostActivity`、合成の最小アセット、計測用 instrumentation を含む。Home の WebView 初期化に既存の INTERNET 宣言を使う。アセットは外部リソースを参照せず、試験では隔離 AVD の Wi-Fi とモバイル通信を無効にした。合成 Yotei APK は版コード 42 のメタデータのみを持つ。

空の Android 35 AVD を使い、接続先をその AVD のシリアルに固定する。OSDK Action `device-ontology-probe-run` は `emulator-NNNN` だけを受け付け、Wi-Fi とモバイル通信の無効化、`home.apk` の導入、`ABSENT` の instrument、`yotei-fixture.apk` の導入、`FOUND` の instrument を固定の引数で順に実行し、各 instrument の `INSTRUMENTATION_CODE: -1` を確認する。以下は `emulator-5586` を使用した実行例。

```sh
node android/desktop/pc-ab-device/osdk/device-procedures.mts validate --procedure device-ontology-probe-run --serial emulator-5586
node android/desktop/pc-ab-device/osdk/device-procedures.mts execute --run "$RUN_ID" --receipt "$RECEIPT" --approval "$APPROVAL_REF"
```

両回とも `INSTRUMENTATION_CODE: -1`。同じ入口で `ABSENT` と `FOUND`（版コード 42）、各回で `PROFILE_DENIED` と `TARGET_DENIED` を観測した。別プロファイルは存在しない UserHandle を使った拒否試験。実際の複数プロファイル、実機と製品 APK、異なる呼出元・OS 権限不足・判定不能の Android 実行は範囲外。後者の判定経路は JVM の代役で確認した。

Kotoba Native 側は [#1386 の同一 head 証跡](https://github.com/kotoba-lang/kotoba/actions/runs/46565705695/job/142364140286)（`d1e26778adad12df5ab9c4a8361b2eb988cb9aaa`）。共有 fixture は上記の別 pin のまま。[上流の三言語 SDK CI](https://github.com/kotoba-lang/kotoba/actions/runs/46575146249/job/142395644293) は固定 head で成功。

`AndroidInstalledAppRead.readOntology` は既存 Home の読み取りを先に実行する。結果が `FOUND` の場合だけ、ホストが選ぶ固定の APK 内パスで生成 `DeviceAppClient.installedApps` を呼び、成功結果を明示対象の app ID で絞る。PackageManager が返す版コードと共有 ontology の release CID は個別の値として扱う。試験用 APK には Android ARM64 の合成 wire peer を同梱した。生成 SDK の実プロセス呼び出し、wire パースと対象フィルタ、`Refusal(UNKNOWN_VERSION)` を同じ入口で観測した。不在または認可拒否では ontology 結果を返さない。descriptor と製品 APK の組み立て経路に変更はない。

型拒否は SDK 36 用コンパイルの後、`javac --release 17 -XDrawDiagnostics -cp .agent-output/device-ontology/android -d .agent-output/ontology-probe .agent-output/sdk/WrongType.java` で再実行できる。期待は ScopeId を DeviceId に渡す箇所のコンパイルエラー。ログは `.agent-output/ontology-probe/sdk-{fixture,jvm,wrong-type,absent,present}.log`。Android で実行した backend は合成 wire peer。共有9例はローカル Python と上流 Kotoba Native/SDK CI の証拠があり、Android 版 Kotoba Native での共有9例は未検証。
