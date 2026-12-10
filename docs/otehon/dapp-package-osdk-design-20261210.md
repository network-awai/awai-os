# Awai app と Itonami dapp を Tauri で包み、互換仕様で install する（OSDK 設計、2026-12-10）

[AWAI-4388](https://linear.app/kotobalabs/issue/AWAI-4388)、[AWAI-4389](https://linear.app/kotobalabs/issue/AWAI-4389)。状態: 提案。

**§6 の owner 決定（2026-12-10）が §2〜§4 より優先する。** 各アプリに agent plugin を持たせる案（§2）はやめ、agent には Itonami MCP app 1 つを入れる。

owner の依頼（2026-12-10）: 「awai, itonami dapp は tauri で一つ一つ包みつつ、mcp apps, agent plugin などの互換性仕様に基づいて install などができるようにしてね」

型と action は [`android/agent-home/design/dapp-package-ontology.mts`](../../android/agent-home/design/dapp-package-ontology.mts)。
Home の build は `design/` を読まない。

## 1. 今の状態（2026-12-10 の計測）

`android/agent-home/design/dapp-compat-scan.mts` で、手元の network-awai と cloud-itonami の作業ツリーを数えた
（結果は `dapp-compat-scan-20261210.json`。読むだけで、何も書き換えない）。

| 項目 | 数 |
| --- | --- |
| Tauri アプリ（`src-tauri/tauri.conf.json`） | 65 |
| うち Itonami dapp（bot profile あり） / Awai app | 7 / 58 |
| agent-plugins.org の `plugin.json` | 1 |
| `mcp.json` | 1 |
| `.codex-plugin/plugin.json` | 1 |
| `.claude-plugin/plugin.json` | 0 |
| MCP bundle（`manifest.json`）/ MCP registry（`server.json`） | 0 / 0 |
| `ui://` 画面（MCP Apps） | 1 |
| 重複する identifier | network.itonami.browser、network.itonami.kumade、network.itonami.registry、network.itonami.torihiki.bot |
| Tauri の版 | `=3.0.0-alpha.6`、`3.0.0-alpha.6`、`=2.12.6` |

互換の形を全部持つのは `cloud-itonami/app-itonami-cloud-itonami-app` だけ（JUN-1064 の ZIP 化テストつき）。
作業ツリーを数えるので、別の branch にある checkout はその branch の内容で数える（例: awai-os の `apps/` は main にしか無い）。

## 2. 考え方

1 つの Tauri パッケージがアプリの本体。install の形は全部、次の 3 つから**生成**し、手で書かない（形どうしがずれないように）。

- `tauri.conf.json`（identifier、版、画面の web 資産）
- `kotoba.app.client-runtime.v1` の descriptor（外部操作の宣言。MCP の tool はここから作る）
- bot profile（Itonami dapp のときだけ。DID と wallet は distribution index §0 の要件）

| install の先（`InstallTarget`） | 読むもの | install する人 |
| --- | --- | --- |
| `itonami-store` | `itonami.store.bundled.v1` の署名つき catalog（実装済み） | 端末の Itonami Store |
| `mcp-server` | パッケージ内の stdio バイナリ。descriptor の宣言した操作を tool として出す | MCP host |
| `mcp-apps` | tool の `_meta.ui.resourceUri` が指す `ui://<packageId>/<画面>`。パッケージ自身の web 資産を `resources/read` で出す（ADR 0026 D12） | MCP host |
| `agent-plugin` | agent-plugins.org の `plugin.json`、`mcp.json`、skills | agent CLI |
| `codex-plugin` / `claude-plugin` | `.codex-plugin/plugin.json` / `.claude-plugin/plugin.json`（同じ内容の写し） | Codex / Claude Code |
| `mcpb` / `mcp-registry` | `manifest.json` の bundle / `server.json` | MCP bundle に対応した host / registry |

各 target の仕様の版は `InstallTarget.specVersion` に固定する。固定していない target は `unknown` とし、何も生成しない。

## 3. 同意（app-environment contract）

- install はどの target でも外部操作で、パッケージ、install 先、host、届く範囲（ファイル、通信先、宣言した操作）を名指す同意を毎回とる（`request-install` → `answer-install`）。
- `answer-install` が変えられるのは状態と同意の記録だけ。`record-install` は install した側が、host から読み戻した sha256 を記録する。
  承認されていない request に `record-install` してはいけない（型では表せないので、実装の検査で落とす）。
- agent host 自身の tool 承認は、この同意の代わりにならない。この同意は、install 後のパッケージの tool 呼び出しを承認しない。
- MCP Apps の画面は sandbox の frame で動き、CSP の通信先は descriptor の宣言から作る（ADR 0026 D12）。
  `window.openai`、業務データのサーバー保持、ChatGPT 側の承認は使わない（同 D12）。

## 4. blocker（制約理論）

`b-dapp-install-compat`（`android/desktop/pc-ab-device/osdk/blockers-7735hs.json`）。
指標は、agent plugin の manifest（`plugin.json` と `mcp.json`）を持つ Tauri アプリの割合。計測値 0.0154（65 中 1）、目標 1。

| action | 段 | owner | 効果 |
| --- | --- | --- | --- |
| 型を定義する（この PR） | redefine | 不要 | 済み |
| 生成器を 1 つ作る（cloud-itonami-app の ZIP 化テストを再利用） | subordinate | 不要 | 手書きをなくす |
| pilot: Yotei を包む（stdio server、`ui://` 画面 1 つ） | exploit | 不要 | +1/65 |
| 全アプリに展開（repo ごとに 1 PR） | exploit | 不要 | 残り |
| 重複する identifier を直す | elevate | 要 | install の同一性が変わるので owner の決定 |
| `itonami.dapp.v1` と `awai.dapp.bundle.v1` のどちらにするか（distribution index L107） | elevate | 要 | 形式を 1 つに |

## 5. 未決（owner）

- 重複する identifier 4 つをどう直すか。
- bundle の形式（`itonami.dapp.v1` か `awai.dapp.bundle.v1` か）。
- Tauri の版を `=3.0.0-alpha.6` に揃えるか（`app-itonami-itonami-registry/android/assoc` は 2.12.6）。

## 6. 決定: Awai app と Itonami MCP app（2026-12-10、AWAI-4389）

owner の原文: 「awai app は apk として個別に tauri で packされた app で, itonami app は mcp app として繋がって呼ぶ app という整理がいいかなと感じるけど、どうでしょう。awai app と agent plugin, mcp apps と繋いで、コミュニケーションするのが itonami mcp app. という整理」。
こちらの提案（下の表と用語）に「この整理で進めて」。

| | 何か | install | 例 |
| --- | --- | --- | --- |
| Awai app | 1 つずつ Tauri で包んだ APK / desktop app。自分の操作と画面を operations module で出す | Itonami Store | Yotei（`apps/yotei/operations/yotei.mts`） |
| Itonami MCP app | Awai app と agent（agent plugin、MCP Apps の host）をつなぎ、取り次ぐ。Awai app の操作を MCP tool、画面を `ui://` にする | agent に 1 回だけ（`plugin.json`・`mcp.json`・`.claude-plugin`） | `packages/itonami-mcp-app` |

- bot は Itonami MCP app の中で動く。「Itonami dapp」（bot、wallet、DID）はこちら側の呼び名にする（distribution index §0 を合わせて直す）。
- 書き込み（`readOnly` が false の操作）は、アプリ名・操作・変わる内容を示して毎回確認する（MCP の elicitation）。確認を出せない host には書き込みをさせない。
  agent host 自身の tool 承認は、この確認の代わりにならない。確認を Awai app 自身の画面（Kotoba の同意カード）に移すのは次の単位。

### pilot: Yotei（2026-12-10）

- `apps/yotei/operations/yotei.mts`: 予定を見る（読むだけ）・足す・消す（元に戻せない）。検証は app と同じ `.cljc` の core（`src/model.js`）。画面は `ui://network.itonami.yotei/agenda`（CSP `default-src 'none'`、渡されたものを描くだけ）。
- `packages/itonami-mcp-app/server.mts`: stdio、MCP 2025-11-25、依存なし。`apps.json` に並べた Awai app を読み込む。
- 確かめたこと:
  - テスト 5 件（tool と画面、許可で書き込み、拒否と確認を出せない host では何も変えない、不正な入力、manifest の一致）。Yotei 既存のテスト 13 件も通る。
  - `claude plugin validate`: 通過。
  - 実際の Claude Code（`claude -p --plugin-dir`、haiku）が `yotei_list_events` を呼んで予定 1 件を答えた。書き込みは、headless の Claude Code が確認を自動で断り、状態ファイルは変わらなかった（sha256 同じ）。
  - MCP Apps の host を模した画面で、予定画面の表示、確認つきの追加、「やめる」で何も変わらない削除を録画した（証跡は `github/workspaces/claude/awai-4389-itonami-mcp-app/`）。
- pilot の限り:
  - Itonami MCP app は Yotei の操作を同じプロセスで呼び、状態は別のファイル。端末で動いている Yotei のデータには届かない。Android は署名で守った provider（Yotei にはもう `network.itonami.yotei.agenda` がある）、desktop はローカルの IPC でつなぐのが次。
  - plugin は awai-os の checkout から動く（`apps.json` が repo 内の path を指す）。端末に入れた Awai app を見つける仕組みは、橋渡しと一緒に作る。

### blocker の再定義

`b-dapp-install-compat` の指標を「Itonami MCP app の登録（`apps.json`）が connect している Tauri アプリの割合」に変えた（history に記録）。
計測 `dapp-compat-scan-20261210b.json`: 65 中 1（Yotei）= 0.0154。生成器（各アプリの plugin.json）の action は refused。
次の action は端末への橋渡し、Awai app 側の同意カード、`cloud-itonami-app` への統合、全 Awai app への展開。

### 画面は Awai app 本体と同じ（2026-12-10、AWAI-4390）

owner: 「基本的に mcp apps と yotei app 本体の uiux を同一にしたい」。

- MCP Apps に出す画面は、Awai app 本体のビルド（同じ index.html・app.js・style・Awai UI）から作る。別の画面は作らない。
  Yotei では `apps/yotei/operations/screen.mts` が 1 ファイル（`ui://network.itonami.yotei/app`）にまとめる。
- app.js は分岐させない。替えるのは Awai Shell host の保存先だけで、MCP Apps の中では、画面専用の tool
  （`yotei_get_state`・`yotei_put_state`、`_meta.ui.visibility: ["app"]`）を通して Itonami MCP app に保存する。保存ごとに、足す・消す予定の名前を示して確認する。
- 本体の直し: 保存をフォームの送信ではなくボタン（と Enter）で行う。MCP Apps の host の iframe は `allow-forms` を持たないことがあり、送信が止まるため。本体でも見た目と操作は同じ。
- 確かめたこと: 同じ入力を本体（Web、端末の保存領域）と MCP Apps の画面に与えて並べて録画。どちらも同じ表示・同じ予定。
  MCP 側は保存の前に確認が出て、削除を「やめる」と何も変わらない（`github/workspaces/claude/awai-4390-yotei-same-ui/`）。
