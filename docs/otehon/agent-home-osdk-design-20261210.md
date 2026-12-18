# Awai Home を agent OS として OSDK で設計する

2026-12-10、[AWAI-4385](https://linear.app/kotobalabs/issue/AWAI-4385)（親 [AWAI-3770](https://linear.app/kotobalabs/issue/AWAI-3770)）。状態: **提案**。

owner の指示（2026-12-10）: Awai Home を、Codex、Itonami、Syachi のような agent OS のホームとして、OSDK で設計する。

この文書と ontology は設計で、実装ではない。Home の build（`android/agent-home/build.mts`、`src/`）は
`design/` を読まないので、RC 130 にも入らない。AWAI-3770 の「決定前に実装へ着手しない」に従う。

- 画面の正本: Figma（[agent-home-figma-20261122.md](agent-home-figma-20261122.md)、AWAI-3773）。
  ここでは画面を作り直さず、Figma の各画面が OSDK のどの type を読み、どの action を呼ぶかを決める。
  gamen-sekkei には描かない。正本を 2 つにしないため。
- 責任と権限: [home-itonami-manimani-responsibilities-20261122.md](home-itonami-manimani-responsibilities-20261122.md)。
- ontology: [`android/agent-home/design/agent-os-ontology.mts`](../../android/agent-home/design/agent-os-ontology.mts)、
  compile した [`agent-os-ontology.json`](../../android/agent-home/design/agent-os-ontology.json)。

## 1. 今の Home と、agent OS のホームとの差

確認した revision: awai-os main（2026-12-10）、`cloud-itonami/app-itonami-syachi` main `9a5c326`。

| 要素 | 今の Home（v1、RC 130） | Figma の設計（AWAI-3773） | Syachi（参考） | この設計での扱い |
| --- | --- | --- | --- | --- |
| 最初の画面 | 時計、agent のカード、次の予定、app の一覧、dock | Manimani との対話（既定）。左に営、右に従来のホーム | bot の一覧と会話の画面 | `HomePage` 3 つ、`HomeView`、`show-page` |
| agent への入力（音声、文字） | 無い。agent の app を開くだけ | 「押して話す」と文字入力 | BotChat の入力欄 | 営（Manimani）が描く。Home は枠だけ（§3） |
| 実行中の仕事、bot の様子 | 無い | 営のページ: 稼働中、待機、確認待ちの数と一覧 | AgentDashboard、作業項目、Needs you | `HomeBotStatusRead`、`HomeBotStatus`、`read-bot-status`（決定 6） |
| 操作の確認 | 無い | 操作、対象、接続先、範囲（今回だけ）、「やめる」「許可して実行」 | ActionConfirmDialog、AgentGrants | `HomeOperationRequest`、`answer-operation-request`（決定 3 待ち） |
| 接続先 | Home は持たない（営が固定の host につなぐ、責任の整理 §2.2 の 7） | 見本の値 | SSH host、MCP server | `HomeAgentEndpoint`、`set-agent-endpoint`（決定 7） |
| app の道具 | 無い | 描いていない | MCP server、plugin、capability grant | `HomeAppTool`（決定 4 待ち） |
| 会話の履歴 | 無い | JUN-1388 の画面にある | LocalSessionHistory | 営が持つ。Home の ontology に入れない |
| 通知 | 無い | 描いていない | Notifications | 対象外。Android の通知を使う（未設計） |
| 使用量 | 無い | 描いていない | AgentUsage | 対象外（未設計） |
| app の起動、Store、設定 | ある（OSDK の外の呼び出し） | 従来のホーム | — | `HomeHostRequest` と、v1 の 8 つの呼び出しに当たる action にして OSDK に入れる。端末の検索（`search-device`）は Figma にだけあり v1 に無い |

まとめ: 今の Home は「agent の一覧がついた launcher」で、agent OS の入口ではない。足りないのは、対話の枠、bot の様子、
操作の確認、接続先の 4 つ。Figma はこのうち 3 つを描いているが、OSDK には 1 つも無かった。

## 2. ontology（提案）

v1 の 4 type はそのまま import して使う。足したのは object 8、action 13、link 5。

| type | 持ち主 | 読む画面（Figma node） | 決定 |
| --- | --- | --- | --- |
| `HomePage` | Home | 全ページ、`Home / ページ位置`（917:76） | `surface` は決定 10 待ち |
| `HomeView` | Home | 全ページ | — |
| `HomeHostRequest` | Home | 従来のホーム（917:330） | — |
| `HomeBotStatusRead` | Home | 営のページ（917:260） | 決定 6（2026-12-08） |
| `HomeBotStatus` | 営が作り、Home は読むだけ | 営のページ（917:260） | 決定 6 |
| `HomeAgentEndpoint` | Home（setup と設定） | 画面なし（setup wizard） | 決定 7（2026-12-08） |
| `HomeOperationRequest` | 決定 3 待ち | 操作の確認（917:200） | 決定 3 |
| `HomeAppTool` | 各 app が宣言 | 画面なし | 決定 4 |

| action | 対象 | 何をするか |
| --- | --- | --- |
| `show-page` | `HomeView` | スワイプ、ページ位置の操作 |
| `choose-bot` | `HomeView` | PC の左の欄の bot を押す（会話の相手を変える、AWAI-4387） |
| `launch-app`、`launch-category`、`open-all-apps`、`open-store`、`open-settings`、`open-agenda`、`choose-default-home`、`link-account` | `HomeHostRequest` | v1 のボタン（`AgentHome.tsx` の `HomeActions`）。端末の中だけで済む |
| `search-device` | `HomeHostRequest` | 新規（Figma 917:330、v1 に無い）。検索の文字は保存しない |
| `read-bot-status` | `HomeBotStatusRead` | 署名つき成果物を、操作ごとの同意の後に 1 回読む。断れば何も送らない。読めなければ `unknown`。結果と digest は host が書き、呼び出し側は渡せない |
| `set-agent-endpoint` | `HomeAgentEndpoint` | 利用者が接続先を決める。決めただけでは何も送らない。origin だけ（path と認証情報を持たない）にするのはこの設計の案で、決定 7 の内容ではない |
| `answer-operation-request` | `HomeOperationRequest` | 今回の 1 回だけ許可するか、やめる。許可は次に引き継がない。変えられるのは `status` だけで、表示した操作、対象、接続先、範囲は変えられない |

link: agent → bot の様子、読んだ回 → bot の様子、agent → 接続先、agent → 操作の確認、app → 道具。

## 3. Home が持たないもの

責任の整理 §0 と §3.2 のとおり、会話の中身（音声の取得、文字の入力、推論、記憶、履歴）は Manimani、つまり営の上の
bot が持つ。Home の ontology には、会話の turn や message の type を入れていない。Home が持つのは、
Manimani のページの枠（`HomePage` の `manimani`、提供元 `network.itonami.app`）と、つながっていないときの表示
（`status` = `not-connected`）だけ。

Syachi の `SyachiSession` と `SyachiMessage` に当たるものは、営の ontology に置く。Home がそれを読む必要が出たら、
営の接点（決定 4）を通して読む。

## 4. 未決の決定と、ontology のどこが変わるか

| 決定（AWAI-3770） | 変わる所 |
| --- | --- |
| 1 Manimani を独立した APK にするか | (a) なら `HomePage` の `manimani` の `providerAppId` が Manimani の package になる |
| 3 OS の操作をどこが持つか | (b) なら `HomeOperationRequest` を Awai OS の層が作り、Home が出す。(a) なら営の中で閉じ、Home の ontology から外す |
| 4 MCP を端末でどう運ぶか | `HomeAppTool` の読み先と、道具の呼び出しの action |
| 8 macOS の位置づけ | 影響なし（Home は Android の Awai OS だけ） |
| 9 Manimani の package ID | 1 と同じ |
| 10 固定ページの作り方 | `HomePage.surface` の値（`home-drawn` か `embedded`） |
| ~~ページ送りか「会話 / アプリ」の切り替えか~~ | **決定（2026-12-10）**: スマートフォンはページ送り、PC は切り替え。`HomePage.layout` と `HomeView.layout` で表した（§7） |

## 5. 確かめたこと

- `pnpm exec maker -i design/agent-os-ontology.mts -o design/agent-os-ontology.json` が通る。
  object 12（v1 の 4 を含む）、action 13、link 5。
- Home v1 の `home-ontology.json` は変わっていない。`pnpm test` は 21 件すべて通る。
- 端末、Figma の新しい画面、実装は扱っていない。

## 6. 次の作業

1. owner が決定 3 と 10 を決める（ページ送りか切り替えかは 2026-12-10 に決定、§7）。
2. 決まった後、Figma に足りない画面（接続先の設定、通知、使用量）を足すか決める。
3. ontology を Home の `home-ontology.mts` に移し、action を host の操作につなぐ実装の課題を切る（12/12 の後の RC）。

## 7. 決定: スマートフォンは案 A、PC は案 B（2026-12-10）

owner の決定（[AWAI-3770](https://linear.app/kotobalabs/issue/AWAI-3770)、[AWAI-4386](https://linear.app/kotobalabs/issue/AWAI-4386)）:
「スマホ版は A がいい感じですね。PC は B で。responsive に。」

判断の材料は、両案を Figma に合わせた HTML の試作で再現し、同じ 4 つの作業を録画した比較（スマートフォン 411×917、PC 1280×800）。
証跡は `github/workspaces/claude/awai-4385-home-patterns/`（README、SHA256SUMS）。Android の Home の録画ではない。

| 作業 | スマホ A | スマホ B | PC A | PC B |
| --- | --- | --- | --- | --- |
| Wi-Fi の変更を頼み、許可する | 3 | 3 | 3 | 3 |
| Yotei を開いて戻る（PC は閉じる） | 3 | 3 | 2 | 3 |
| bot の様子を見る | 2 | できない | 0 | できない |
| さっきの会話に戻る | 1 | 1 | 0 | 1 |

ontology への反映:

- 1 つの Home が 2 つの並びを持つ。`HomePage.layout` が `compact`（itonami / manimani / classic）か `expanded`（chat / apps）。
- `HomeView.layout` と `widthDp` が今の並び。切り替えの幅は 840dp（Android の window size class の expanded の始まり）。
  840dp はこの設計の解釈で、owner の指示は「responsive に」まで。
- 幅をまたいでも、会話と開いている確認カードは残す（会話は営が持つので、Home は枠を差し替えるだけ）。
- `show-page` は、compact ではスワイプとページ位置、expanded では帯の「会話 / アプリ」。

未決:

- PC の画面は Figma に無い。試作の配置（左の帯と会話履歴）は案で、Figma に描くかどうかは別に決める。
- 600〜840dp（タブレット、折りたたみ）は compact 側に入る。この幅で固定ページが使いやすいかは確かめていない。

### PC の bot の様子（決定 2026-12-10、[AWAI-4387](https://linear.app/kotobalabs/issue/AWAI-4387)）

案 B には bot の様子を出す画面が無かった。owner が提案画像の案で決めた（「これで ok」）:

- PC の左の欄の上に、bot の一覧と状態（稼働中・待機・確認待ち）を常に出す。見るのに操作は要らない。
- bot を押すと、その bot が会話の相手になる（JUN-1388 の「bot を切り替え」を置き換える）。その下に会話履歴。
- 左の帯の「会話」に、確認待ちの bot の数をしるしで出す。

ontology: `HomeView.currentBotId`（会話の相手）と `needsYouCount`（しるしの数、bot の様子の読み取りから）、
action `choose-bot`（相手だけを変える）。`show-page` と `choose-bot` は、幅で決まる値と読み取りの値を変えない。
試作: `github/workspaces/claude/awai-4385-home-patterns/proto/responsive.html`、画像 `out-pc-bots/pc-bots.png`。
