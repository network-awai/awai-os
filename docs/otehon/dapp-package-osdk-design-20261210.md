# Awai app と Itonami dapp を Tauri で包み、互換仕様で install する（OSDK 設計、2026-12-10）

[AWAI-4388](https://linear.app/kotobalabs/issue/AWAI-4388)。状態: 提案。実装はまだ無い。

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
